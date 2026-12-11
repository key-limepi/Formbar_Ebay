const crypto = require("node:crypto");

/**
 * The hidden code box in Settings (unlocked by catching the runner during Do the Thing).
 *
 * The codes are never written down: the server only knows their SHA-256 hashes, and checks a
 * typed code by hashing it. The real code's hash is built in (BUILT_IN_CODE_HASHES), so it works
 * wherever Fbay is hosted; FBAY_SECRET_CODE_HASHES in .env (comma separated) can add more.
 * Codes are exact: capitals, symbols and all.
 *
 * The hidden spot between Home and Shop shows the real code, so the server also keeps it
 * scrambled (HIDDEN_CODE, never as plain text) and unscrambles it only to hand it out there.
 */

/** SHA-256 hashes of the codes every Fbay server accepts. */
const BUILT_IN_CODE_HASHES = ["a7f18707a0d46493a898cab5e5ca69145064461748864b143c6777dfcdbc5417"];

/** The real code, scrambled: base64 of its bytes XOR'd with HIDDEN_CODE_KEY. */
const HIDDEN_CODE = "NQ0nLHQOPioGM34BXX8xOiZEETA8Ky05WQ==";
const HIDDEN_CODE_KEY = "elux-waits-in-between";

/**
 * Unscramble the real code (for the hidden spot). Checked against its built-in hash.
 * @returns {string}
 */
function hiddenCode() {
    const key = Buffer.from(HIDDEN_CODE_KEY);
    const code = Buffer.from(Buffer.from(HIDDEN_CODE, "base64").map((b, i) => b ^ key[i % key.length])).toString("utf8");
    if (hashCode(code) !== BUILT_IN_CODE_HASHES[0]) throw new Error("The hidden code doesn't match its hash.");
    return code;
}

/**
 * Read code hashes from an environment value, plus the built-in ones.
 * @param {string|undefined} value - Comma separated SHA-256 hex hashes.
 * @param {{builtIn?: boolean}} [opts] - builtIn: false leaves the built-in hashes out (for tests).
 * @returns {Buffer[]}
 */
function parseCodeHashes(value, { builtIn = true } = {}) {
    return [...(builtIn ? BUILT_IN_CODE_HASHES : []), ...String(value || "").split(",")]
        .map((h) => h.trim().toLowerCase())
        .filter((h) => /^[0-9a-f]{64}$/.test(h))
        .map((h) => Buffer.from(h, "hex"));
}

/**
 * The SHA-256 hash of a code, as hex (what goes in FBAY_SECRET_CODE_HASHES).
 * @param {string} code
 * @returns {string}
 */
function hashCode(code) {
    return crypto.createHash("sha256").update(String(code)).digest("hex");
}

/**
 * Whether a typed code is one of the hidden codes.
 * @param {unknown} input
 * @param {Buffer[]} hashes - From parseCodeHashes.
 * @returns {boolean}
 */
function codeMatches(input, hashes) {
    const code = String(input ?? "").trim().slice(0, 64);
    if (!code) return false;
    const digest = crypto.createHash("sha256").update(code).digest();
    return hashes.some((h) => crypto.timingSafeEqual(h, digest));
}

/** What anyone hears once the code has been found. */
const DEED_DONE = "The deed is done. There is nothing you can do to stop it now.";

/**
 * The hunt for the code, in rounds. The first person to enter it ends the round for everyone:
 * after that, nobody can enter it again. An admin restart (restart()) or a new codeTriesReset in
 * config.js starts a new round: everyone's tries come back, and people have to catch the runner
 * again to unlock the code box.
 */
class CodeHunt {
    /**
     * @param {import("node:sqlite").DatabaseSync} db
     * @param {string|number} base - codeTriesReset from config.js.
     * @param {Buffer[]} hashes - From parseCodeHashes.
     */
    constructor(db, base, hashes) {
        this.db = db;
        this.base = String(base);
        this.hashes = hashes;
    }

    /** How many times admins have restarted the hunt. */
    restarts() {
        return Number(this.db.prepare("SELECT value FROM secret_state WHERE key = 'hunt_restarts'").get()?.value) || 0;
    }

    /** The current round: codeTriesReset, plus "-<n>" after n admin restarts (e.g. "2", "2-1"). */
    get round() {
        const n = this.restarts();
        return n ? `${this.base}-${n}` : this.base;
    }

    /**
     * Start a new round.
     * @returns {string} The new round.
     */
    restart() {
        this.db
            .prepare("INSERT INTO secret_state (key, value) VALUES ('hunt_restarts', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
            .run(String(this.restarts() + 1));
        return this.round;
    }

    /**
     * Where the hunt stands, for the admin panel.
     * @returns {{round: string, found: {at: string, by: number|null}|null}}
     */
    status() {
        const row = this.db.prepare("SELECT found_at, found_by FROM secret_events WHERE round = ?").get(this.round);
        return { round: this.round, found: row ? { at: row.found_at, by: row.found_by ?? null } : null };
    }

    /** Whether someone has found the code this round. */
    found() {
        return Boolean(this.db.prepare("SELECT 1 FROM secret_events WHERE round = ?").get(this.round));
    }

    /**
     * Try a code. Only the very first right code counts as finding it (`first`); once it has been
     * found, every try gets `done` instead.
     * @param {unknown} code
     * @param {number|null} [userId]
     * @returns {{ok: boolean, done?: boolean, first?: boolean}}
     */
    attempt(code, userId = null) {
        if (this.found()) return { ok: false, done: true };
        if (!codeMatches(code, this.hashes)) return { ok: false };
        const inserted = this.db
            .prepare("INSERT OR IGNORE INTO secret_events (round, found_at, found_by) VALUES (?, ?, ?)")
            .run(this.round, new Date().toISOString(), userId);
        return inserted.changes ? { ok: true, first: true } : { ok: false, done: true };
    }
}

module.exports = { parseCodeHashes, hashCode, codeMatches, hiddenCode, CodeHunt, DEED_DONE };
