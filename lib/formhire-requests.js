"use strict";

/**
 * Formhire requests: someone posts a task they want done ("Sprites for my game!") with a reward
 * in digipogs. Anyone can send in an entry (a note and a link to their work) until the deadline.
 * The poster picks the entry they like best and the reward goes to whoever made it.
 *
 * Like Formhire orders, the reward isn't held anywhere: Formbar takes 10% of every digipog
 * transfer, so holding it would tax it twice. Posting checks the poster's PIN and balance, and
 * the reward is paid from their account when they pick a winner, minus Fbay's sales tax (which
 * goes to the tax pool, like any sale). A poster who doesn't pick a winner within PICK_DAYS of
 * the deadline, while there are entries, gets an unpaid mark on their Formhire profile.
 */

const { MarketError } = require("./market");
const { parseDesignId, designImage } = require("./designs");
const { checkStockIds, stockPhotosFor } = require("./stock");

const LIMITS = {
    title: 80,
    details: 1500,
    entry: 1000,
    link: 300,
    minReward: 5,
    maxReward: 100000,
    maxDays: 30,
    maxOpen: 5,
    maxEntries: 50,
};
/** Days the poster has after the deadline to pick a winner. */
const PICK_DAYS = 3;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS formhire_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    poster_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL,
    reward INTEGER NOT NULL,
    picture TEXT NOT NULL,
    photos TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'open',
    ends_at TEXT NOT NULL,
    winner_entry_id INTEGER,
    tax INTEGER,
    completed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_formhire_requests_poster ON formhire_requests (poster_id);
CREATE TABLE IF NOT EXISTS formhire_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    request_id INTEGER NOT NULL,
    author_id INTEGER NOT NULL,
    text TEXT NOT NULL DEFAULT '',
    link TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (request_id, author_id)
);
CREATE INDEX IF NOT EXISTS idx_formhire_entries_request ON formhire_entries (request_id);
`;

const STATUS_LABELS = {
    open: "Taking entries",
    choosing: "Picking a winner",
    completed: "Winner picked",
    closed: "Closed",
    unpaid: "Not paid",
};

const now = () => new Date().toISOString();
const addDays = (days) => new Date(Date.now() + days * 86400 * 1000).toISOString();

/** @param {*} value @param {string} name @param {number} max @param {{required?: boolean}} [opts] */
function text(value, name, max, { required = false } = {}) {
    const t = String(value ?? "").replace(/\r\n/g, "\n").trim();
    if (required && !t) throw new MarketError(`${name} can't be empty.`);
    if (t.length > max) throw new MarketError(`${name} can be at most ${max} characters.`);
    return t;
}

/** @param {*} value @param {string} name @param {number} min @param {number} max */
function whole(value, name, min, max) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) throw new MarketError(`${name} must be a whole number from ${min} to ${max}.`);
    return n;
}

/** @param {*} pin */
function pinValue(pin) {
    const p = String(pin ?? "");
    if (!/^\d{4,6}$/.test(p)) throw new MarketError("Enter a 4-6 digit PIN.");
    return p;
}

/** A link to someone's work: http(s) only. */
function linkValue(value) {
    const raw = String(value ?? "").trim();
    if (!raw) return null;
    if (raw.length > LIMITS.link) throw new MarketError(`Links can be at most ${LIMITS.link} characters.`);
    let url;
    try {
        url = new URL(raw);
    } catch {
        throw new MarketError("That link isn't a web address.");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") throw new MarketError("Links have to start with https://.");
    return url.href;
}

class FormhireRequests {
    /**
     * @param {Object} opts
     * @param {import("./market").Market} opts.market
     * @param {import("./formbar").FormbarClient} opts.formbar
     * @param {import("./moderation").Moderation} [opts.moderation]
     * @param {Record<string, string>} opts.categories - Formhire's categories.
     */
    constructor({ market, formbar, moderation = null, files = null, categories, onUnpaid = null, onPaid = null }) {
        this.market = market;
        /** Pictures sent with entries (see lib/formhire-files.js). */
        this.files = files;
        /** Called with (posterId, requestId, title) when a request turns unpaid. */
        this.onUnpaid = onUnpaid;
        /** Called with (posterId) after they pay a reward, to lift a ban for not paying. */
        this.onPaid = onPaid;
        this.formbar = formbar;
        this.moderation = moderation;
        this.categories = categories;
        this.db = market.db;
        this.db.exec(SCHEMA);
    }

    async screen(actor, texts, place) {
        if (this.moderation) await this.moderation.screen(actor, texts, `Formhire ${place}`);
    }

    /** Move requests along once their deadline (and the time to pick a winner) has passed. */
    sweep() {
        const t = now();
        const due = this.db.prepare("SELECT * FROM formhire_requests WHERE status IN ('open', 'choosing') AND ends_at <= ?").all(t);
        for (const r of due) {
            const entries = this.entryCount(r.id);
            const pickBy = new Date(new Date(r.ends_at).getTime() + PICK_DAYS * 86400 * 1000).toISOString();
            if (!entries) this.setStatus(r, "closed");
            else if (r.status === "open") {
                this.setStatus(r, "choosing");
                this.market.notify(r.poster_id, "formhire_request", `Formhire: "${r.title}" got ${entries} entr${entries === 1 ? "y" : "ies"}. Pick a winner within ${PICK_DAYS} days.`);
            } else if (pickBy <= t) {
                this.setStatus(r, "unpaid");
                this.market.notify(r.poster_id, "formhire_request", `Formhire: you didn't pick a winner for "${r.title}" in time, so it's marked unpaid on your profile. You can still pick one.`);
                this.onUnpaid?.(r.poster_id, r.id, r.title);
            }
        }
    }

    setStatus(row, status, extra = {}) {
        const cols = { status, updated_at: now(), ...extra };
        const keys = Object.keys(cols);
        this.db.prepare(`UPDATE formhire_requests SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...keys.map((k) => cols[k]), row.id);
    }

    entryCount(requestId) {
        return this.db.prepare("SELECT COUNT(*) AS n FROM formhire_entries WHERE request_id = ?").get(requestId).n;
    }

    row(id) {
        const r = this.db.prepare("SELECT * FROM formhire_requests WHERE id = ?").get(Number(id));
        if (!r) throw new MarketError("That request doesn't exist.", 404);
        return r;
    }

    photosOf(row) {
        let ids = [];
        try {
            ids = JSON.parse(row.photos || "[]");
        } catch {
            ids = [];
        }
        return stockPhotosFor(this.db, Array.isArray(ids) ? ids : []);
    }

    present(row, viewerId = null) {
        const photos = this.photosOf(row);
        const d = parseDesignId(row.picture) || { symbol: "star", color: "green" };
        const winner = row.winner_entry_id ? this.db.prepare("SELECT author_id FROM formhire_entries WHERE id = ?").get(row.winner_entry_id) : null;
        const mine = viewerId != null && row.poster_id === viewerId;
        return {
            id: row.id,
            title: row.title,
            details: row.details,
            category: row.category,
            categoryLabel: this.categories[row.category] || this.categories.other,
            reward: row.reward,
            tax: this.market.taxFor(row.reward),
            photos,
            image: photos[0]?.thumb || designImage(d.symbol, d.color),
            gif: Boolean(photos[0]?.gif),
            status: row.status,
            statusLabel: STATUS_LABELS[row.status] || row.status,
            endsAt: row.ends_at,
            maxExtendDays: this.maxExtendDays(row),
            pickBy: new Date(new Date(row.ends_at).getTime() + PICK_DAYS * 86400 * 1000).toISOString(),
            entries: this.entryCount(row.id),
            poster: { id: row.poster_id, displayName: this.market.userName(row.poster_id), avatar: this.market.userAvatar(row.poster_id) },
            winner: winner ? { entryId: row.winner_entry_id, id: winner.author_id, displayName: this.market.userName(winner.author_id) } : null,
            mine,
            completedAt: row.completed_at,
            createdAt: row.created_at,
        };
    }

    /**
     * The request board.
     * @param {{q?: string, category?: string, status?: string}} [query]
     */
    list(query = {}, viewerId = null) {
        this.sweep();
        const where = [];
        const args = [];
        if (query.status === "done") where.push("status IN ('completed')");
        else where.push("status IN ('open')");
        if (query.category && Object.hasOwn(this.categories, query.category)) {
            where.push("category = ?");
            args.push(query.category);
        }
        const q = String(query.q || "").trim().slice(0, 60);
        if (q) {
            where.push("(title LIKE ? OR details LIKE ?)");
            args.push(`%${q}%`, `%${q}%`);
        }
        const order = query.sort === "reward" ? "reward DESC" : query.sort === "ending" ? "ends_at ASC" : "id DESC";
        const rows = this.db.prepare(`SELECT * FROM formhire_requests WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT 100`).all(...args);
        return { requests: rows.map((r) => this.present(r, viewerId)), categories: this.categories };
    }

    /** One request with its entries. Entries' work is only shown to the poster and the entry's author until a winner is picked. */
    detail(id, viewerId = null) {
        this.sweep();
        const row = this.row(id);
        const mine = viewerId === row.poster_id;
        const done = row.status === "completed";
        const entries = this.db
            .prepare("SELECT * FROM formhire_entries WHERE request_id = ? ORDER BY id")
            .all(row.id)
            .map((e) => {
                const own = e.author_id === viewerId;
                const show = mine || own || done;
                return {
                    id: e.id,
                    author: { id: e.author_id, displayName: this.market.userName(e.author_id), avatar: this.market.userAvatar(e.author_id) },
                    text: show ? e.text : null,
                    link: show ? e.link : null,
                    files: show ? this.files?.ofEntry(e.id) ?? [] : [],
                    hidden: !show,
                    mine: own,
                    winner: row.winner_entry_id === e.id,
                    createdAt: e.created_at,
                    updatedAt: e.updated_at,
                };
            });
        return { request: this.present(row, viewerId), entries, pickDays: PICK_DAYS };
    }

    /** Post a request. Checks the poster's PIN and that they have the reward; nothing is paid yet. */
    async create(actor, input = {}) {
        const title = text(input.title, "The title", LIMITS.title, { required: true });
        const details = text(input.details, "The details", LIMITS.details, { required: true });
        const category = String(input.category ?? "");
        if (!Object.hasOwn(this.categories, category)) throw new MarketError("Pick a category.");
        const reward = whole(input.reward, "The reward", LIMITS.minReward, LIMITS.maxReward);
        const days = whole(input.days, "The deadline", 1, LIMITS.maxDays);
        const picture = parseDesignId(input.picture) ? String(input.picture) : "design:star:green";
        const photos = JSON.stringify(checkStockIds(this.db, input.photos));
        const pin = pinValue(input.pin);
        await this.screen(actor, [title, details], "request");
        this.sweep();
        const open = this.db.prepare("SELECT COUNT(*) AS n FROM formhire_requests WHERE poster_id = ? AND status IN ('open', 'choosing', 'unpaid')").get(actor.id).n;
        if (open >= LIMITS.maxOpen) throw new MarketError(`You have ${open} requests going already. Pick a winner or close one first.`);
        await this.market.checkCanPay(actor, pin, reward);
        this.market.rememberUser(actor.id, actor.displayName);
        const t = now();
        const result = this.db
            .prepare("INSERT INTO formhire_requests (poster_id, title, details, category, reward, picture, photos, status, ends_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)")
            .run(actor.id, title, details, category, reward, picture, photos, addDays(days), t, t);
        return this.detail(Number(result.lastInsertRowid), actor.id).request;
    }

    /** The poster closes a request that has no entries yet. */
    close(actor, id) {
        const row = this.row(id);
        if (row.poster_id !== actor.id) throw new MarketError("Only the person who posted this can close it.", 403);
        if (!["open", "choosing"].includes(row.status)) throw new MarketError("This request is already finished.");
        if (this.entryCount(row.id)) throw new MarketError("People have already sent in entries, so pick a winner instead.");
        this.setStatus(row, "closed");
        return this.detail(row.id, actor.id);
    }

    /** Days that can still be added: a request can run at most LIMITS.maxDays from when it was posted. */
    maxExtendDays(row) {
        const length = Math.round((new Date(row.ends_at).getTime() - new Date(row.created_at).getTime()) / (86400 * 1000));
        return Math.max(0, LIMITS.maxDays - length);
    }

    /** The poster gives an open request more time. The deadline only moves later. */
    extend(actor, id, input = {}) {
        this.sweep();
        const row = this.row(id);
        if (row.poster_id !== actor.id) throw new MarketError("Only the person who posted this can extend it.", 403);
        if (row.status !== "open") throw new MarketError("Only a request that's still taking entries can be extended.");
        const max = this.maxExtendDays(row);
        if (!max) throw new MarketError(`A request can run for at most ${LIMITS.maxDays} days, and this one already does.`);
        const days = whole(input.days, "The extra days", 1, max);
        this.setStatus(row, "open", { ends_at: new Date(new Date(row.ends_at).getTime() + days * 86400 * 1000).toISOString() });
        for (const e of this.db.prepare("SELECT author_id FROM formhire_entries WHERE request_id = ?").all(row.id)) {
            this.market.notify(e.author_id, "formhire_request", `Formhire: "${row.title}" is open ${days} more day${days === 1 ? "" : "s"}. You can still change your entry.`);
        }
        return this.detail(row.id, actor.id);
    }

    /** Send in (or change) an entry: a note, pictures and a link to the work. Pictures can go without a note. */
    async enter(actor, id, input = {}) {
        this.sweep();
        const row = this.row(id);
        if (row.poster_id === actor.id) throw new MarketError("You can't enter your own request.");
        if (row.status !== "open") throw new MarketError("This request isn't taking entries anymore.");
        const mine = () => this.db.prepare("SELECT id FROM formhire_entries WHERE request_id = ? AND author_id = ?").get(row.id, actor.id);
        const files = this.files?.check(actor.id, input.files, mine()?.id) ?? [];
        const body = text(input.text, "Your entry", LIMITS.entry, { required: !files.length });
        const link = linkValue(input.link);
        await this.screen(actor, [body], `entry for request #${row.id}`);
        this.market.rememberUser(actor.id, actor.displayName);
        const existing = mine();
        let entryId = existing?.id;
        const t = now();
        if (existing) {
            this.db.prepare("UPDATE formhire_entries SET text = ?, link = ?, updated_at = ? WHERE id = ?").run(body, link, t, existing.id);
        } else {
            if (this.entryCount(row.id) >= LIMITS.maxEntries) throw new MarketError("This request has all the entries it can take.");
            entryId = Number(this.db.prepare("INSERT INTO formhire_entries (request_id, author_id, text, link, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(row.id, actor.id, body, link, t, t).lastInsertRowid);
            this.market.notify(row.poster_id, "formhire_request", `Formhire: ${actor.displayName} sent in an entry for "${row.title}".`);
        }
        this.files?.attachToEntry(files, entryId);
        return this.detail(row.id, actor.id);
    }

    /** Take back your entry while the request is still open. */
    withdraw(actor, id) {
        const row = this.row(id);
        if (row.status !== "open") throw new MarketError("Entries can only be taken back while the request is open.");
        const r = this.db.prepare("DELETE FROM formhire_entries WHERE request_id = ? AND author_id = ?").run(row.id, actor.id);
        if (!r.changes) throw new MarketError("You haven't sent in an entry.");
        return this.detail(row.id, actor.id);
    }

    /**
     * The poster picks the winning entry and pays the reward: the winner gets it minus Fbay's
     * sales tax, and the tax goes to the pool.
     */
    async pick(actor, id, input = {}) {
        const pin = pinValue(input.pin);
        return this.market.withPayer(actor.id, () => this.market.withLock(`formhire-request:${Number(id)}`, async () => {
            this.sweep();
            const row = this.row(id);
            if (row.poster_id !== actor.id) throw new MarketError("Only the person who posted this can pick a winner.", 403);
            if (!["open", "choosing", "unpaid"].includes(row.status)) throw new MarketError("A winner can't be picked for this request.");
            const entry = this.db.prepare("SELECT * FROM formhire_entries WHERE id = ? AND request_id = ?").get(Number(input.entryId), row.id);
            if (!entry) throw new MarketError("Pick one of the entries.");
            const tax = this.market.taxFor(row.reward);
            await this.market.assertCanCover(actor, row.reward);
            await this.formbar.transfer({ auth: actor.auth, fromId: actor.id, pin, toId: entry.author_id, offer: { 0: row.reward - tax }, reason: `Formhire request: ${row.title}` });
            // The winner is paid. Record that before anything else can fail.
            this.setStatus(row, "completed", { winner_entry_id: entry.id, tax, completed_at: now() });
            // Retried, and kept as owed if it still fails (see market.payTax).
            await this.market.payTax(actor, pin, [{ listingId: 0, tax, note: `formhire request ${row.id}` }], `Fbay sales tax: Formhire request ${row.title}`);
            this.market.notify(entry.author_id, "formhire_won", `Formhire: you won "${row.title}"! ${actor.displayName} paid you ${row.reward - tax} digipogs.`);
            const others = this.db.prepare("SELECT author_id FROM formhire_entries WHERE request_id = ? AND id != ?").all(row.id, entry.id);
            for (const o of others) this.market.notify(o.author_id, "formhire_request", `Formhire: ${actor.displayName} picked a winner for "${row.title}". Thanks for your entry!`);
            this.onPaid?.(actor.id);
            return this.detail(row.id, actor.id);
        }));
    }

    /** Requests someone posted and ones they entered, for My Formhire. */
    mine(actor) {
        this.sweep();
        const posted = this.db.prepare("SELECT * FROM formhire_requests WHERE poster_id = ? ORDER BY updated_at DESC LIMIT 100").all(actor.id).map((r) => this.present(r, actor.id));
        const entered = this.db
            .prepare("SELECT r.*, e.id AS my_entry FROM formhire_entries e JOIN formhire_requests r ON r.id = e.request_id WHERE e.author_id = ? ORDER BY r.updated_at DESC LIMIT 100")
            .all(actor.id)
            .map((r) => ({ ...this.present(r, actor.id), won: r.winner_entry_id === r.my_entry }));
        return { posted, entered, todo: posted.filter((r) => ["choosing", "unpaid"].includes(r.status)).length };
    }

    /**
     * A ban (see Formhire.undoForBan): their requests still taking entries are closed, and their
     * entries on requests still taking entries are taken back.
     * @param {number} userId
     * @param {string} note
     */
    undoForBan(userId, note = "", { keepCommitments = false } = {}) {
        for (const r of this.db.prepare("SELECT * FROM formhire_requests WHERE poster_id = ? AND status = 'open'").all(userId)) {
            // A poster can't close a request that has entries (they've seen the work), so the short
            // automatic ban doesn't close it for them either.
            if (keepCommitments && this.entryCount(r.id)) continue;
            this.setStatus(r, "closed");
            for (const e of this.db.prepare("SELECT author_id FROM formhire_entries WHERE request_id = ?").all(r.id)) {
                this.market.notify(e.author_id, "formhire_request", `Formhire: "${r.title}" was closed because the person who posted it was banned${note}.`);
            }
        }
        this.db.prepare("DELETE FROM formhire_entries WHERE author_id = ? AND request_id IN (SELECT id FROM formhire_requests WHERE status = 'open')").run(userId);
    }

    /** An admin closes a request (see Formhire.adminCloseRequest). Nothing is paid. */
    adminClose(id, why = "") {
        const row = this.row(id);
        if (!["open", "choosing"].includes(row.status)) throw new MarketError("Only a request taking entries or waiting for a winner can be closed.");
        this.setStatus(row, "closed");
        const text = `Formhire: an admin closed the request "${row.title}"${why ? `: ${why}` : "."}`;
        this.market.notify(row.poster_id, "formhire_request", text);
        for (const e of this.db.prepare("SELECT author_id FROM formhire_entries WHERE request_id = ?").all(row.id)) this.market.notify(e.author_id, "formhire_request", text);
        return this.present(this.row(row.id));
    }

    /** Unpaid requests count against a poster's Formhire profile, like unpaid orders. */
    unpaidCount(userId) {
        return this.db.prepare("SELECT COUNT(*) AS n FROM formhire_requests WHERE poster_id = ? AND status = 'unpaid'").get(userId).n;
    }
}

module.exports = { FormhireRequests, REQUEST_LIMITS: LIMITS, REQUEST_PICK_DAYS: PICK_DAYS };
