const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { now } = require("./db");
const { MarketError } = require("./market");

/**
 * Pictures sent on Formhire: finished artwork on a delivery, or on an entry for a request, so
 * nobody has to host their work somewhere else and paste a link.
 *
 * Unlike ad pictures (lib/uploads.js) these are kept exactly as they were made, at full size, and
 * they're private: only the people who could read the message or entry can open its pictures (and
 * admins, to check reports). The files sit in their own folder, which is never served directly,
 * and go out through /api/formhire/files/<id>.
 */

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PER_POST = 6;
const MAX_PER_HOUR = 40;
// The most one person can have stored in all.
const MAX_TOTAL_BYTES = 500 * 1024 * 1024;
const UNUSED_LIFETIME_MS = 24 * 60 * 60 * 1000;
const ADMIN_PAGE_SIZE = 24;

const KINDS = [
    { ext: "jpg", mime: "image/jpeg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
    { ext: "png", mime: "image/png", test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
    { ext: "webp", mime: "image/webp", test: (b) => b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP" },
    { ext: "gif", mime: "image/gif", test: (b) => /^GIF8[79]a$/.test(b.toString("latin1", 0, 6)) },
];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS formhire_files (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    ext TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    message_id INTEGER,
    entry_id INTEGER,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_formhire_files_message ON formhire_files (message_id);
CREATE INDEX IF NOT EXISTS idx_formhire_files_entry ON formhire_files (entry_id);
CREATE INDEX IF NOT EXISTS idx_formhire_files_user ON formhire_files (user_id);
`;

/** Which way up a photo is (1-8), from its Exif data. */
function exifOrientation(segment) {
    const tiff = segment.subarray(10);
    if (tiff.length < 8) return 1;
    const little = tiff.toString("latin1", 0, 2) === "II";
    const u16 = (at) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
    const u32 = (at) => (little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
    const start = u32(4);
    if (start + 2 > tiff.length) return 1;
    const count = u16(start);
    for (let i = 0; i < count; i++) {
        const at = start + 2 + i * 12;
        if (at + 12 > tiff.length) return 1;
        if (u16(at) === 0x0112) return u16(at + 8);
    }
    return 1;
}

/**
 * Take the hidden details out of a JPEG (phones save where a photo was taken), without touching
 * the picture itself. Which way up it is stays, so photos of drawings don't turn sideways.
 * @param {Buffer} bytes
 * @returns {Buffer}
 */
function stripJpegDetails(bytes) {
    const parts = [bytes.subarray(0, 2)];
    let orientation = 1;
    let at = 2;
    while (at + 4 <= bytes.length && bytes[at] === 0xff && bytes[at + 1] !== 0xda) {
        if (bytes[at + 1] === 0xff) {
            at++; // padding between segments
            continue;
        }
        const end = at + 2 + bytes.readUInt16BE(at + 2);
        if (end > bytes.length || end < at + 4) break;
        const segment = bytes.subarray(at, end);
        // APP1 holds Exif and XMP, and APP13 holds Photoshop's captions.
        if (segment[1] === 0xe1) {
            if (segment.toString("latin1", 4, 8) === "Exif") orientation = exifOrientation(segment);
        } else if (segment[1] !== 0xed) parts.push(segment);
        at = end;
    }
    if (orientation > 1 && orientation <= 8) {
        const exif = Buffer.from("ffe100224578696600004d4d002a00000008000101120003000000010000000000000000", "hex");
        exif.writeUInt16BE(orientation, 28);
        parts.splice(1, 0, exif);
    }
    parts.push(bytes.subarray(at));
    return Buffer.concat(parts);
}

/** The name a picture is downloaded with: no folders or odd characters, and the right ending. */
function cleanName(value, ext) {
    const base = String(value ?? "")
        .split(/[\\/]/)
        .pop()
        .replace(/\.[a-z0-9]{1,5}$/i, "")
        .replace(/[^\p{L}\p{N} _().-]/gu, "")
        .trim()
        .slice(0, 60);
    return `${base || "artwork"}.${ext}`;
}

class FormhireFiles {
    /**
     * @param {Object} opts
     * @param {import("./market").Market} opts.market
     * @param {string} opts.dir - Folder to keep the pictures in. Must not be served directly.
     */
    constructor({ market, dir }) {
        this.market = market;
        this.db = market.db;
        this.dir = path.resolve(dir);
        fs.mkdirSync(this.dir, { recursive: true });
        this.db.exec(SCHEMA);
    }

    pathOf(row) {
        return path.join(this.dir, `${row.id}.${row.ext}`);
    }

    present(row) {
        return { id: row.id, name: row.name, bytes: row.bytes, url: `/api/formhire/files/${row.id}` };
    }

    /**
     * Keep a picture someone is about to send. It's theirs alone until it's attached.
     * @param {number} userId
     * @param {Buffer} data
     * @param {string} name - What the file was called on their computer.
     */
    save(userId, data, name) {
        if (!Buffer.isBuffer(data) || !data.length) throw new MarketError("That picture is empty.");
        if (data.length > MAX_BYTES) throw new MarketError("That picture is too big (10 MB at most).", 413);
        const kind = KINDS.find((k) => k.test(data));
        if (!kind) throw new MarketError("That isn't a PNG, JPEG, WebP or GIF picture.");
        const hourAgo = new Date(Date.now() - 3600_000).toISOString();
        const mine = this.db.prepare("SELECT COALESCE(SUM(bytes), 0) AS bytes, COALESCE(SUM(created_at > ?), 0) AS recent FROM formhire_files WHERE user_id = ?").get(hourAgo, userId);
        if (mine.recent >= MAX_PER_HOUR) throw new MarketError("That's a lot of pictures. Try again in an hour.", 429);
        const bytes = kind.ext === "jpg" ? stripJpegDetails(data) : data;
        if (mine.bytes + bytes.length > MAX_TOTAL_BYTES) throw new MarketError("You've used all your space for pictures on Formhire. Send a link instead.");
        const row = { id: crypto.randomBytes(16).toString("hex"), name: cleanName(name, kind.ext), ext: kind.ext, bytes: bytes.length };
        fs.writeFileSync(this.pathOf(row), bytes);
        this.db.prepare("INSERT INTO formhire_files (id, user_id, name, ext, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(row.id, userId, row.name, row.ext, row.bytes, now());
        return this.present(row);
    }

    row(id) {
        return this.db.prepare("SELECT * FROM formhire_files WHERE id = ?").get(String(id));
    }

    /**
     * Check pictures someone wants to send: theirs, and not already sent with something else.
     * @param {number} userId
     * @param {*} ids
     * @param {number|null} [entryId] - The entry being changed, whose own pictures are fine.
     * @returns {string[]}
     */
    check(userId, ids, entryId = null) {
        if (ids == null) return [];
        if (!Array.isArray(ids)) throw new MarketError("Those pictures couldn't be read.");
        const list = [...new Set(ids.map(String))];
        if (list.length > MAX_PER_POST) throw new MarketError(`You can send up to ${MAX_PER_POST} pictures at a time.`);
        for (const id of list) {
            const row = this.row(id);
            const free = row && row.message_id == null && (row.entry_id == null || row.entry_id === entryId);
            if (!free || row.user_id !== userId) throw new MarketError("One of those pictures couldn't be found. Try adding it again.");
        }
        return list;
    }

    /** @param {string[]} ids - From check(). @param {number} messageId */
    attachToMessage(ids, messageId) {
        for (const id of ids) this.db.prepare("UPDATE formhire_files SET message_id = ? WHERE id = ?").run(messageId, id);
    }

    /** Set an entry's pictures. Ones taken off it are deleted. */
    attachToEntry(ids, entryId) {
        for (const row of this.db.prepare("SELECT * FROM formhire_files WHERE entry_id = ?").all(entryId)) {
            if (!ids.includes(row.id)) this.delete(row);
        }
        for (const id of ids) this.db.prepare("UPDATE formhire_files SET entry_id = ? WHERE id = ?").run(entryId, id);
    }

    ofMessage(messageId) {
        return this.db.prepare("SELECT * FROM formhire_files WHERE message_id = ? ORDER BY created_at, rowid").all(messageId).map((r) => this.present(r));
    }

    ofEntry(entryId) {
        return this.db.prepare("SELECT * FROM formhire_files WHERE entry_id = ? ORDER BY created_at, rowid").all(entryId).map((r) => this.present(r));
    }

    /** Who can open a picture: the same people who can read what it was sent with. */
    canSee(row, viewerId) {
        if (viewerId != null && row.user_id === viewerId) return true;
        if (row.message_id != null) {
            const o = this.db.prepare("SELECT o.buyer_id, o.seller_id FROM formhire_messages m JOIN formhire_orders o ON o.id = m.order_id WHERE m.id = ?").get(row.message_id);
            return Boolean(o) && viewerId != null && (o.buyer_id === viewerId || o.seller_id === viewerId);
        }
        if (row.entry_id != null) {
            const r = this.db.prepare("SELECT r.poster_id, r.status FROM formhire_entries e JOIN formhire_requests r ON r.id = e.request_id WHERE e.id = ?").get(row.entry_id);
            return Boolean(r) && (r.status === "completed" || (viewerId != null && r.poster_id === viewerId));
        }
        return false;
    }

    /**
     * A picture to send to the browser. One you can't see looks like it doesn't exist.
     * @param {string} id
     * @param {number|null} viewerId
     * @param {boolean} isAdmin
     */
    open(id, viewerId, isAdmin) {
        const row = this.row(id);
        if (!row || !(isAdmin || this.canSee(row, viewerId)) || !fs.existsSync(this.pathOf(row))) throw new MarketError("That picture doesn't exist.", 404);
        return { path: this.pathOf(row), name: row.name, mime: KINDS.find((k) => k.ext === row.ext).mime };
    }

    delete(row) {
        fs.rmSync(this.pathOf(row), { force: true });
        this.db.prepare("DELETE FROM formhire_files WHERE id = ?").run(row.id);
    }

    /** Admins: every picture that was sent, newest first. */
    adminList(q = {}) {
        const page = Math.max(1, Math.floor(Number(q.page)) || 1);
        const total = this.db.prepare("SELECT COUNT(*) AS n FROM formhire_files WHERE message_id IS NOT NULL OR entry_id IS NOT NULL").get().n;
        const files = this.db
            .prepare(
                `SELECT f.*, m.order_id, e.request_id FROM formhire_files f
                 LEFT JOIN formhire_messages m ON m.id = f.message_id LEFT JOIN formhire_entries e ON e.id = f.entry_id
                 WHERE f.message_id IS NOT NULL OR f.entry_id IS NOT NULL ORDER BY f.created_at DESC, f.rowid DESC LIMIT ? OFFSET ?`
            )
            .all(ADMIN_PAGE_SIZE, (page - 1) * ADMIN_PAGE_SIZE)
            .map((r) => ({ ...this.present(r), user: { id: r.user_id, displayName: this.market.userName(r.user_id) }, orderId: r.order_id, requestId: r.request_id, createdAt: r.created_at }));
        return { files, total, page, pages: Math.max(1, Math.ceil(total / ADMIN_PAGE_SIZE)) };
    }

    /** Delete pictures that were never sent, or whose entry was taken back. Called on a timer. */
    cleanUp() {
        const cutoff = new Date(Date.now() - UNUSED_LIFETIME_MS).toISOString();
        const stale = this.db
            .prepare("SELECT * FROM formhire_files WHERE created_at < ? AND message_id IS NULL AND (entry_id IS NULL OR entry_id NOT IN (SELECT id FROM formhire_entries))")
            .all(cutoff);
        for (const row of stale) this.delete(row);
    }
}

module.exports = { FormhireFiles, stripJpegDetails, MAX_BYTES, MAX_PER_POST };
