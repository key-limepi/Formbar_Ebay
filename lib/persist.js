const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const session = require("express-session");

/**
 * Keeping Fbay's data safe across server updates.
 *
 * Everything Fbay knows (listings, bids, offers, deliveries, feedback, bans, sign-ins) lives in one
 * SQLite database. It used to sit in ./data inside the app folder, so an update that re-cloned or
 * cleaned that folder deleted every listing, while the listed items were still held in escrow
 * on Formbar. The database now lives outside the app folder, is backed up regularly, and holds
 * sign-ins too, so an update or restart doesn't sign everyone out.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Work out where the database goes.
 *
 * - DATABASE_PATH, when set to anything but the old default, is used as given.
 * - Otherwise the database lives in FBAY_DATA_DIR, or ~/.fbay, outside the app folder. If there is
 *   no database there yet but the old ./data/fbay.db exists, it is copied over on start-up.
 * A read-only mirror (FBAY_MIRROR_URL) keeps its own database in a "mirror" folder there, so it never
 * mixes with this computer's own listings.
 * @param {{appDir: string, env: Record<string, string|undefined>, mirror?: boolean}} opts
 * @returns {{dbPath: string, legacyPath: string|null}}
 */
function resolveDatabasePath({ appDir, env, mirror = false }) {
    const legacyPath = path.join(appDir, "data", "fbay.db");
    const configured = String(env.DATABASE_PATH || "").trim();
    if (configured === ":memory:") return { dbPath: configured, legacyPath: null };
    if (configured && path.resolve(appDir, configured) !== legacyPath) {
        return { dbPath: path.resolve(appDir, configured), legacyPath: null };
    }
    const dataDir = env.FBAY_DATA_DIR ? path.resolve(appDir, env.FBAY_DATA_DIR) : path.join(os.homedir(), ".fbay");
    if (mirror) return { dbPath: path.join(dataDir, "mirror", "fbay.db"), legacyPath: null };
    return { dbPath: path.join(dataDir, "fbay.db"), legacyPath };
}

/** @param {string} p @returns {string} p quoted as an SQL string literal. */
const sqlString = (p) => `'${String(p).replace(/'/g, "''")}'`;

/**
 * Copy the database from the old in-folder location if the new one doesn't exist yet.
 * The old file is left where it is.
 * @param {string} dbPath
 * @param {string|null} legacyPath
 * @returns {boolean} True if a copy was made.
 */
function migrateLegacyDatabase(dbPath, legacyPath) {
    if (!legacyPath || dbPath === legacyPath || fs.existsSync(dbPath) || !fs.existsSync(legacyPath)) return false;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const old = new DatabaseSync(legacyPath);
    try {
        // VACUUM INTO writes a consistent copy, including anything still in the -wal file.
        old.exec(`VACUUM INTO ${sqlString(dbPath)}`);
    } finally {
        old.close();
    }
    return true;
}

/**
 * Save a copy of the database to <db folder>/backups and keep the newest `keep` copies.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {string} dbPath
 * @param {number} [keep]
 * @returns {string|null} The new backup's path.
 */
function backupDatabase(db, dbPath, keep = 28) {
    if (dbPath === ":memory:") return null;
    const dir = path.join(path.dirname(dbPath), "backups");
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    const file = path.join(dir, `fbay-${stamp}.db`);
    if (fs.existsSync(file)) return file;
    db.exec(`VACUUM INTO ${sqlString(file)}`);
    const old = fs
        .readdirSync(dir)
        .filter((f) => /^fbay-[\d-]+\.db$/.test(f))
        .sort()
        .reverse()
        .slice(keep);
    for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
    return file;
}

/** express-session store kept in the Fbay database, so sessions survive restarts. */
class SqliteSessionStore extends session.Store {
    /** @param {import("node:sqlite").DatabaseSync} db */
    constructor(db) {
        super();
        db.exec(`CREATE TABLE IF NOT EXISTS sessions (
            sid TEXT PRIMARY KEY,
            data TEXT NOT NULL,
            expires INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions (expires);`);
        this.getStmt = db.prepare("SELECT data, expires FROM sessions WHERE sid = ?");
        this.setStmt = db.prepare("INSERT INTO sessions (sid, data, expires) VALUES (?, ?, ?) ON CONFLICT(sid) DO UPDATE SET data = excluded.data, expires = excluded.expires");
        this.touchStmt = db.prepare("UPDATE sessions SET expires = ? WHERE sid = ?");
        this.destroyStmt = db.prepare("DELETE FROM sessions WHERE sid = ?");
        this.pruneStmt = db.prepare("DELETE FROM sessions WHERE expires < ?");
    }

    static expiresOf(sess) {
        const t = sess?.cookie?.expires ? new Date(sess.cookie.expires).getTime() : NaN;
        return Number.isFinite(t) ? t : Date.now() + DAY_MS;
    }

    get(sid, cb) {
        try {
            const row = this.getStmt.get(String(sid));
            if (!row || row.expires < Date.now()) return cb(null, null);
            cb(null, JSON.parse(row.data));
        } catch (err) {
            cb(err);
        }
    }

    set(sid, sess, cb) {
        try {
            this.setStmt.run(String(sid), JSON.stringify(sess), SqliteSessionStore.expiresOf(sess));
            cb?.(null);
        } catch (err) {
            cb?.(err);
        }
    }

    touch(sid, sess, cb) {
        try {
            this.touchStmt.run(SqliteSessionStore.expiresOf(sess), String(sid));
            cb?.(null);
        } catch (err) {
            cb?.(err);
        }
    }

    destroy(sid, cb) {
        try {
            this.destroyStmt.run(String(sid));
            cb?.(null);
        } catch (err) {
            cb?.(err);
        }
    }

    /** Delete expired sessions. */
    prune() {
        this.pruneStmt.run(Date.now());
    }
}

/**
 * Formbar sign-in tokens, kept on the server (never in the browser) and saved in the database so
 * a restart doesn't sign everyone out. Each signed-in session holds only a random ID for its entry.
 * Entries are cached in memory so concurrent requests share one object and one token refresh.
 */
class TokenStore {
    /**
     * @param {import("node:sqlite").DatabaseSync} db
     * @param {{oauthClientSecret?: string}} [opts] - Added back to OAuth sign-ins on load; never saved.
     */
    constructor(db, opts = {}) {
        db.exec(`CREATE TABLE IF NOT EXISTS auth_tokens (
            id TEXT PRIMARY KEY,
            data TEXT NOT NULL,
            last_used INTEGER NOT NULL
        );`);
        this.oauthClientSecret = opts.oauthClientSecret || "";
        this.cache = new Map();
        this.getStmt = db.prepare("SELECT data, last_used FROM auth_tokens WHERE id = ?");
        this.setStmt = db.prepare("INSERT INTO auth_tokens (id, data, last_used) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, last_used = excluded.last_used");
        this.touchStmt = db.prepare("UPDATE auth_tokens SET last_used = ? WHERE id = ?");
        this.deleteStmt = db.prepare("DELETE FROM auth_tokens WHERE id = ?");
        this.pruneStmt = db.prepare("DELETE FROM auth_tokens WHERE last_used < ?");
    }

    /** Give the auth object a hook the Formbar client calls after refreshing its tokens. */
    attach(id, auth) {
        Object.defineProperty(auth, "onChange", { value: () => this.save(id, auth), enumerable: false, configurable: true });
        this.cache.set(id, auth);
        return auth;
    }

    save(id, auth) {
        const { accessToken, refreshToken = null, oauthClientId } = auth;
        this.setStmt.run(id, JSON.stringify({ accessToken, refreshToken, ...(oauthClientId ? { oauthClientId } : {}) }), auth.lastUsed || Date.now());
    }

    /** @returns {Object|undefined} */
    get(id) {
        if (!id) return undefined;
        const cached = this.cache.get(id);
        if (cached) return cached;
        const row = this.getStmt.get(String(id));
        if (!row) return undefined;
        let data;
        try {
            data = JSON.parse(row.data);
        } catch {
            return undefined;
        }
        if (data.oauthClientId) data.oauthClientSecret = this.oauthClientSecret;
        data.lastUsed = row.last_used;
        return this.attach(String(id), data);
    }

    set(id, auth) {
        auth.lastUsed = Date.now();
        this.attach(id, auth);
        this.save(id, auth);
    }

    /** Note that a sign-in was used. Writes to the database at most every ten minutes. */
    touch(id, auth) {
        const t = Date.now();
        const stale = t - (auth.lastUsed || 0) > 10 * 60 * 1000;
        auth.lastUsed = t;
        if (stale) this.touchStmt.run(t, String(id));
    }

    delete(id) {
        if (!id) return;
        this.cache.delete(id);
        this.deleteStmt.run(String(id));
    }

    /** Forget sign-ins unused since `cutoff` (ms). */
    prune(cutoff) {
        for (const [id, auth] of this.cache) if ((auth.lastUsed || 0) < cutoff) this.cache.delete(id);
        this.pruneStmt.run(cutoff);
    }
}

module.exports = { resolveDatabasePath, migrateLegacyDatabase, backupDatabase, SqliteSessionStore, TokenStore };
