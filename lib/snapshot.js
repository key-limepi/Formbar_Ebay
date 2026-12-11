const fs = require("node:fs");
const path = require("node:path");

/**
 * A plain JSON copy of everything Fbay knows (listings, bids, offers, deliveries, feedback, users,
 * bans and so on), saved every minute next to the database, so a server update can never wipe the
 * listings. If Fbay starts with an empty database and the JSON file is there, everything is
 * restored from it.
 *
 * Sign-ins (sessions and Formbar tokens) are left out on purpose: they are secrets, and people can
 * simply sign in again.
 */

const SKIP_TABLES = new Set(["sessions", "auth_tokens"]);
const VERSION = 1;

/** @param {import("node:sqlite").DatabaseSync} db @returns {string[]} */
function dataTables(db) {
    return db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all()
        .map((r) => r.name)
        .filter((name) => !SKIP_TABLES.has(name));
}

/**
 * Every row of every data table.
 * @param {import("node:sqlite").DatabaseSync} db
 * @returns {Record<string, Object[]>}
 */
function exportTables(db) {
    const tables = {};
    for (const name of dataTables(db)) tables[name] = db.prepare(`SELECT * FROM "${name}"`).all();
    return tables;
}

class JsonSnapshot {
    /**
     * @param {import("node:sqlite").DatabaseSync} db
     * @param {string} file - Where the JSON copy goes.
     */
    constructor(db, file) {
        this.db = db;
        this.file = file;
        this.lastContent = null;
    }

    /**
     * Write the JSON copy if anything changed since the last one. The file is replaced in one step,
     * so a crash mid-write can't leave a half-written copy.
     * @returns {boolean} True if the file was written.
     */
    save() {
        const content = JSON.stringify(exportTables(this.db));
        if (content === this.lastContent && fs.existsSync(this.file)) return false;
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        const tmp = `${this.file}.tmp`;
        fs.writeFileSync(tmp, `{"version":${VERSION},"savedAt":${JSON.stringify(new Date().toISOString())},"tables":${content}}`);
        fs.renameSync(tmp, this.file);
        this.lastContent = content;
        return true;
    }

    /**
     * If the database has no listings and the JSON copy has some, put everything back.
     * Columns are matched by name, so a copy from an older Fbay still loads.
     * @returns {number} How many listings were restored (0 if nothing was done).
     */
    restoreIfEmpty() {
        if (!fs.existsSync(this.file)) return 0;
        if (this.db.prepare("SELECT COUNT(*) AS n FROM listings").get().n > 0) return 0;
        const data = JSON.parse(fs.readFileSync(this.file, "utf8"));
        const tables = data?.tables || {};
        if (!Array.isArray(tables.listings) || tables.listings.length === 0) return 0;

        const existing = new Set(dataTables(this.db));
        this.db.exec("BEGIN");
        try {
            for (const [name, rows] of Object.entries(tables)) {
                if (!existing.has(name) || !Array.isArray(rows) || rows.length === 0) continue;
                const cols = new Set(this.db.prepare(`PRAGMA table_info("${name}")`).all().map((c) => c.name));
                for (const row of rows) {
                    const keys = Object.keys(row).filter((k) => cols.has(k));
                    if (!keys.length) continue;
                    this.db
                        .prepare(`INSERT OR IGNORE INTO "${name}" (${keys.map((k) => `"${k}"`).join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`)
                        .run(...keys.map((k) => row[k]));
                }
            }
            this.db.exec("COMMIT");
        } catch (err) {
            this.db.exec("ROLLBACK");
            throw err;
        }
        return tables.listings.length;
    }
}

/**
 * Add the rows from an Fbay data file (the JSON copy, or an export from another Fbay site) that this
 * database doesn't have yet. Rows are matched by their ID: anything already here is kept as it is,
 * and nothing is ever deleted or overwritten. Unknown tables and columns are skipped.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {unknown} data - { tables: { listings: [...], bids: [...], ... } }
 * @returns {Record<string, {added: number, skipped: number}>}
 */
function importData(db, data) {
    const tables = data && typeof data === "object" && !Array.isArray(data) ? data.tables : null;
    if (!tables || typeof tables !== "object" || Array.isArray(tables)) {
        const err = new Error("That isn't an Fbay data file (it has no tables).");
        err.status = 400;
        throw err;
    }
    const existing = new Set(dataTables(db));
    const result = {};
    db.exec("BEGIN");
    try {
        for (const [name, rows] of Object.entries(tables)) {
            if (!existing.has(name) || !Array.isArray(rows)) continue;
            const cols = new Set(db.prepare(`PRAGMA table_info("${name}")`).all().map((c) => c.name));
            const counts = { added: 0, skipped: 0 };
            const stmts = new Map();
            for (const row of rows) {
                if (!row || typeof row !== "object" || Array.isArray(row)) {
                    counts.skipped++;
                    continue;
                }
                const keys = Object.keys(row).filter((k) => cols.has(k));
                if (!keys.length) {
                    counts.skipped++;
                    continue;
                }
                const sig = keys.join(",");
                let stmt = stmts.get(sig);
                if (!stmt) {
                    stmt = db.prepare(`INSERT OR IGNORE INTO "${name}" (${keys.map((k) => `"${k}"`).join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`);
                    stmts.set(sig, stmt);
                }
                const values = keys.map((k) => {
                    const v = row[k];
                    return v === undefined ? null : typeof v === "object" && v !== null ? JSON.stringify(v) : v;
                });
                try {
                    const changes = Number(stmt.run(...values).changes);
                    if (changes) counts.added++;
                    else counts.skipped++;
                } catch {
                    counts.skipped++;
                }
            }
            result[name] = counts;
        }
        db.exec("COMMIT");
    } catch (err) {
        db.exec("ROLLBACK");
        throw err;
    }
    return result;
}

module.exports = { JsonSnapshot, exportTables, importData };
