const { now, addMissingColumns } = require("./db");
const { MarketError } = require("./market");
const { parseDesignId, designImage } = require("./designs");
const { checkStockIds, stockPhotosFor } = require("./stock");
const { FormhireRequests } = require("./formhire-requests");

/**
 * Formhire: Fbay's services marketplace. People offer a service (a "gig"), such as working on
 * someone's Formbar game or drawing them something, and others order it for digipogs.
 *
 * Money works the Fbay way: Fbay never holds digipogs.
 * - Ordering only checks the buyer's PIN and balance. Nothing is charged.
 * - The seller does the work and sends a delivery.
 * - The buyer approves the delivery and pays with their PIN: the seller gets the price minus the
 *   Fbay sales tax, and the tax goes to the Fbay pool, the same as a Buy It Now purchase.
 * - The buyer can ask for changes instead, which sends the order back to the seller.
 * - A buyer who doesn't pay within `paymentHours` of a delivery can be reported by the seller,
 *   which puts an "unpaid" mark on the buyer's Formhire profile.
 */

const CATEGORIES = {
    games: "Formbar Games",
    art: "Commissions & Drawings",
    sprites: "Sprites & Game Art",
    coding: "Coding & Bots",
    music: "Music & Sound Design",
    other: "Other",
};

const LIMITS = {
    title: 80,
    description: 1500,
    requirements: 500,
    message: 1000,
    link: 300,
    maxPrice: 100000,
    maxDays: 30,
    maxGigs: 20,
    maxOpenOrders: 10,
    // How many times a buyer can send delivered work back for changes before they have to pay.
    maxRevisions: 5,
    tierDetails: 300,
    declineReason: 300,
};

/** A service's price tiers, cheapest first. Basic is required; Standard and Premium are optional. */
const TIERS = [
    ["basic", "Basic"],
    ["standard", "Standard"],
    ["premium", "Premium"],
];

/** How an order goes: each status and who can do what in it. */
const STATUS_LABELS = {
    requested: "Waiting for the seller",
    active: "In progress",
    delivered: "Delivered",
    completed: "Completed",
    cancelled: "Cancelled",
    declined: "Declined",
    unpaid: "Not paid",
};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS formhire_gigs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    seller_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL,
    price INTEGER NOT NULL,
    delivery_days INTEGER NOT NULL,
    picture TEXT NOT NULL,
    photos TEXT NOT NULL DEFAULT '[]',
    tiers TEXT NOT NULL DEFAULT '[]',
    share_item_id INTEGER,
    share_item_name TEXT,
    share_price INTEGER,
    status TEXT NOT NULL DEFAULT 'active',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_formhire_gigs_seller ON formhire_gigs (seller_id);

CREATE TABLE IF NOT EXISTS formhire_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    gig_id INTEGER NOT NULL,
    buyer_id INTEGER NOT NULL,
    seller_id INTEGER NOT NULL,
    title TEXT NOT NULL,
    price INTEGER NOT NULL,
    delivery_days INTEGER NOT NULL,
    requirements TEXT NOT NULL DEFAULT '',
    tier TEXT NOT NULL DEFAULT 'basic',
    tier_name TEXT NOT NULL DEFAULT 'Basic',
    pay_with TEXT NOT NULL DEFAULT 'digipogs',
    share_item_id INTEGER,
    share_item_name TEXT,
    share_qty INTEGER,
    status TEXT NOT NULL DEFAULT 'requested',
    due_at TEXT,
    delivered_at TEXT,
    pay_by TEXT,
    completed_at TEXT,
    tax INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_formhire_orders_buyer ON formhire_orders (buyer_id);
CREATE INDEX IF NOT EXISTS idx_formhire_orders_seller ON formhire_orders (seller_id);

CREATE TABLE IF NOT EXISTS formhire_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL,
    author_id INTEGER,
    kind TEXT NOT NULL DEFAULT 'message',
    text TEXT NOT NULL DEFAULT '',
    link TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_formhire_messages_order ON formhire_messages (order_id);

CREATE TABLE IF NOT EXISTS formhire_reviews (
    order_id INTEGER PRIMARY KEY,
    gig_id INTEGER NOT NULL,
    seller_id INTEGER NOT NULL,
    buyer_id INTEGER NOT NULL,
    stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
    text TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_formhire_reviews_gig ON formhire_reviews (gig_id);
`;

/** @param {*} pin */
function pinValue(pin) {
    const p = String(pin ?? "");
    if (!/^\d{4,6}$/.test(p)) throw new MarketError("Enter a 4-6 digit PIN.");
    return p;
}

/**
 * @param {*} value
 * @param {string} name
 * @param {number} max
 * @param {{required?: boolean}} [opts]
 */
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

/** A delivery link: http(s) only. */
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

/**
 * Is this Formbar item a pool share? Pool shares are the items Formbar gives out for a share of a
 * digipog pool, so their name or description says "share" or "pool".
 * @param {{name?: string, description?: string}} item
 */
function isPoolShare(item) {
    return /\b(share|shares|pool)\b/i.test(`${item.name || ""} ${item.description || ""}`);
}

/** How an order's price reads: "120 digipogs" or "5 Robotics Club Share". */
function priceText(row) {
    return row.pay_with === "shares" ? `${row.share_qty} × ${row.share_item_name}` : `${row.price} digipogs`;
}

const addHours = (hours) => new Date(Date.now() + hours * 3600 * 1000).toISOString();

class Formhire {
    /**
     * @param {Object} opts
     * @param {import("./market").Market} opts.market
     * @param {import("./formbar").FormbarClient} opts.formbar
     * @param {import("./moderation").Moderation} [opts.moderation] - Checks what people write (see lib/moderation.js).
     * @param {import("./formhire-files").FormhireFiles} [opts.files] - Pictures sent with deliveries and entries.
     */
    constructor({ market, formbar, moderation = null, files = null }) {
        this.files = files;
        this.market = market;
        this.moderation = moderation;
        this.formbar = formbar;
        this.db = market.db;
        this.db.exec(SCHEMA);
        addMissingColumns(this.db, "formhire_orders", { pay_reminder_sent: "INTEGER NOT NULL DEFAULT 0" });
        /** Requests: tasks people post with a reward (see lib/formhire-requests.js). */
        this.requests = new FormhireRequests({ market, formbar, moderation, files, categories: CATEGORIES, onUnpaid: (userId, refId, title) => punishUnpaid(market, moderation, userId, "formhire_request", refId, title), onPaid: (userId) => this.paidUp(userId) });
        // A ban from Formhire (or from Fbay, which keeps people off both) undoes what they have going here.
        moderation?.admin?.formhireBanHooks.push((userId, why, opts) => this.undoForBan(userId, why, opts));
        // Profiles are shared: the Fbay profile shows Formhire's numbers too.
        market.profileExtras = (userId) => this.profileStats(userId);
        market.ratingSources.push(this.ratingSource());
    }

    /**
     * Someone was banned: like an Fbay ban, undo what they have going on Formhire. Their services
     * are paused, orders that haven't been delivered are cancelled (nothing was paid for them),
     * their requests still taking entries are closed and their entries are taken back. Work
     * that was delivered can still be paid for, and they can still pay what they owe.
     * @param {number} userId
     * @param {string} why
     * @param {{keepCommitments?: boolean}} [opts] - For the short automatic ban (see Admin.applyBan):
     *   only what the person could have called off themselves is undone, so the ban isn't a way to
     *   keep delivered work, or the entries on a request, without paying.
     */
    undoForBan(userId, why, { keepCommitments = false } = {}) {
        const note = why ? ` (${why})` : "";
        this.db.prepare("UPDATE formhire_gigs SET status = 'paused', updated_at = ? WHERE seller_id = ? AND status = 'active'").run(now(), userId);
        const orders = this.db.prepare("SELECT * FROM formhire_orders WHERE (seller_id = ? OR buyer_id = ?) AND status IN ('requested', 'active')").all(userId, userId);
        for (const row of orders) {
            const sellerBanned = row.seller_id === userId;
            if (keepCommitments && !sellerBanned && row.delivered_at) continue;
            this.setOrder(row, "cancelled");
            this.addMessage(row.id, null, "system", `The ${sellerBanned ? "seller" : "buyer"} was banned from Formhire${note}, so this order was cancelled. Nothing was charged.`);
            const other = sellerBanned ? row.buyer_id : row.seller_id;
            this.market.notify(other, "formhire_order", `Formhire: "${row.title}" was cancelled because the ${sellerBanned ? "seller" : "buyer"} was banned. Nothing was charged.`);
        }
        this.requests.undoForBan(userId, note, { keepCommitments });
    }

    /* Admin: the Formhire tab of the admin panel, like the Listings tab. */

    /**
     * Services, orders or requests, searched and paged like Admin.listings.
     * @param {{kind?: string, search?: string, status?: string, page?: number}} q
     */
    adminList(q) {
        const kind = ["services", "orders", "requests"].includes(q.kind) ? q.kind : "services";
        const table = { services: "formhire_gigs", orders: "formhire_orders", requests: "formhire_requests" }[kind];
        const person = { services: "seller_id", orders: "seller_id", requests: "poster_id" }[kind];
        const statuses = { services: ["active", "paused", "removed"], orders: Object.keys(STATUS_LABELS), requests: ["open", "choosing", "completed", "closed", "unpaid"] }[kind];
        const where = [];
        const args = [];
        // Late orders: the seller is past the due date, or the buyer is past the time to pay.
        const overdue = (t) => `((${t}status = 'active' AND ${t}due_at < ?) OR (${t}status = 'delivered' AND ${t}pay_by < ?))`;
        if (kind === "orders") statuses.push("overdue");
        if (kind === "orders" && q.status === "overdue") {
            where.push(overdue("t."));
            args.push(now(), now());
        } else if (statuses.includes(q.status)) {
            where.push("t.status = ?");
            args.push(q.status);
        }
        const search = String(q.search || "").trim().slice(0, 100);
        if (search) {
            const like = `%${search}%`;
            const asId = /^\d+$/.test(search) ? Number(search) : -1;
            const other = kind === "orders" ? " OR t.buyer_id = ?" : "";
            where.push(`(t.title LIKE ? OR u.display_name LIKE ? OR t.id = ? OR t.${person} = ?${other})`);
            args.push(like, like, asId, asId, ...(other ? [asId] : []));
        }
        const sql = `FROM ${table} t LEFT JOIN users u ON u.id = t.${person} ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`;
        const pageSize = 25;
        const total = this.db.prepare(`SELECT COUNT(*) AS n ${sql}`).get(...args).n;
        const pages = Math.max(1, Math.ceil(total / pageSize));
        const page = Math.min(pages, Math.max(1, Number(q.page) || 1));
        const rows = this.db.prepare(`SELECT t.* ${sql} ORDER BY t.updated_at DESC LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize);
        const items = rows.map((r) => {
            if (kind === "services") return { ...this.presentGig(r), canRemove: r.status !== "removed" };
            if (kind === "orders") return { ...this.presentOrder(r, null), canCancel: ["requested", "active"].includes(r.status) };
            return { ...this.requests.present(r), canClose: ["open", "choosing"].includes(r.status) };
        });
        const counts = Object.fromEntries(
            ["formhire_gigs", "formhire_orders", "formhire_requests"].map((t) => [t, this.db.prepare(`SELECT status, COUNT(*) AS n FROM ${t} GROUP BY status`).all().reduce((o, r) => ({ ...o, [r.status]: r.n }), {})])
        );
        const late = this.db.prepare(`SELECT COUNT(*) AS n FROM formhire_orders WHERE ${overdue("")}`).get(now(), now()).n;
        return { kind, items, total, page, pages, statuses, counts, overdue: late, bans: this.db.prepare("SELECT COUNT(*) AS n FROM formhire_bans").get().n };
    }

    /** An admin takes a service down. Orders already placed carry on. */
    adminRemoveService(actor, gigId, reason = "") {
        const row = this.gigRow(gigId);
        if (row.status === "removed") throw new MarketError("That service is already removed.");
        const why = String(reason || "").trim().slice(0, 200);
        this.db.prepare("UPDATE formhire_gigs SET status = 'removed', updated_at = ? WHERE id = ?").run(now(), row.id);
        this.market.notify(row.seller_id, "formhire_order", `Formhire: an admin removed your service "${row.title}"${why ? `: ${why}` : "."}`);
        this.moderation?.admin?.log(actor, "formhire_remove_service", { targetUserId: row.seller_id, detail: `#${row.id} ${row.title}${why ? `: ${why}` : ""}` });
        return this.presentGig(this.gigRow(row.id));
    }

    /** An admin cancels an order that hasn't been delivered (nothing was charged). */
    adminCancelOrder(actor, orderId, reason = "") {
        const row = this.orderRow(orderId);
        if (!["requested", "active"].includes(row.status)) throw new MarketError("Only orders that haven't been delivered can be cancelled.");
        const why = String(reason || "").trim().slice(0, 200);
        this.setOrder(row, "cancelled");
        this.addMessage(row.id, null, "system", `An Fbay admin cancelled this order${why ? `: ${why}` : "."} Nothing was charged.`);
        for (const id of [row.buyer_id, row.seller_id]) this.market.notify(id, "formhire_order", `Formhire: an admin cancelled the order "${row.title}". Nothing was charged.`);
        this.moderation?.admin?.log(actor, "formhire_cancel_order", { targetUserId: row.seller_id, detail: `#${row.id} ${row.title}${why ? `: ${why}` : ""}` });
        return this.presentOrder(this.orderRow(row.id), null);
    }

    /** An admin deletes a picture someone sent. */
    adminRemoveFile(actor, fileId, reason = "") {
        const row = this.files?.row(fileId);
        if (!row) throw new MarketError("That picture doesn't exist.", 404);
        const why = String(reason || "").trim().slice(0, 200);
        this.files.delete(row);
        this.market.notify(row.user_id, "formhire_order", `Formhire: an admin removed your picture "${row.name}"${why ? `: ${why}` : "."}`);
        this.moderation?.admin?.log(actor, "formhire_remove_file", { targetUserId: row.user_id, detail: `${row.name}${why ? `: ${why}` : ""}` });
    }

    /** An admin closes a request that's still taking entries or waiting for a winner. */
    adminCloseRequest(actor, requestId, reason = "") {
        const why = String(reason || "").trim().slice(0, 200);
        const r = this.requests.adminClose(requestId, why);
        this.moderation?.admin?.log(actor, "formhire_close_request", { targetUserId: r.poster.id, detail: `#${r.id} ${r.title}${why ? `: ${why}` : ""}` });
        return r;
    }

    /** What someone banned from Formhire still owes: delivered work to pay for, and request winners to pick. */
    owedBy(userId) {
        const orders = this.db
            .prepare("SELECT id, title, price FROM formhire_orders WHERE buyer_id = ? AND status IN ('delivered', 'unpaid') ORDER BY id")
            .all(userId)
            .map((o) => ({ kind: "order", id: o.id, title: o.title, href: `#/formhire/order/${o.id}` }));
        const requests = this.db
            .prepare("SELECT id, title, reward FROM formhire_requests WHERE poster_id = ? AND status IN ('choosing', 'unpaid') ORDER BY id")
            .all(userId)
            .map((r) => ({ kind: "request", id: r.id, title: r.title, href: `#/formhire/request/${r.id}` }));
        return [...orders, ...requests];
    }

    /** How many orders and requests someone didn't pay in time and still hasn't paid. */
    unpaidCount(userId) {
        return this.db.prepare("SELECT COUNT(*) AS n FROM formhire_orders WHERE buyer_id = ? AND status = 'unpaid'").get(userId).n + this.requests.unpaidCount(userId);
    }

    /**
     * Someone just paid on Formhire. If they were banned for not paying and now owe nothing that's
     * overdue, the ban lifts by itself.
     */
    paidUp(userId) {
        if (this.moderation?.admin?.liftPaidFormhireBan(userId, this.unpaidCount(userId))) {
            this.market.notify(userId, "formhire_order", "Formhire: you paid what you owed, so your Formhire ban is lifted. Welcome back!");
        }
    }

    /** What the shared profile shows about someone's Formhire side. */
    profileStats(userId) {
        const done = this.db.prepare("SELECT COUNT(*) AS n FROM formhire_orders WHERE seller_id = ? AND status = 'completed'").get(userId).n;
        const services = this.db.prepare("SELECT COUNT(*) AS n FROM formhire_gigs WHERE seller_id = ? AND status = 'active'").get(userId).n;
        const requests = this.db.prepare("SELECT COUNT(*) AS n FROM formhire_requests WHERE poster_id = ? AND status = 'open'").get(userId).n;
        return { jobsDone: done, services, openRequests: requests, formhireBan: this.moderation?.admin?.formhireBanOf(userId) ?? null };
    }

    /* Gigs */

    /**
     * Stop inappropriate text before it's saved (and ban whoever wrote it, see lib/moderation.js).
     * @param {import("./market").Actor} actor
     * @param {string[]} texts
     * @param {string} place
     */
    async screen(actor, texts, place) {
        if (this.moderation) await this.moderation.screen(actor, texts, `Formhire ${place}`);
    }

    /** @param {Object} row */
    presentGig(row) {
        const rating = this.db.prepare("SELECT AVG(stars) AS avg, COUNT(*) AS n FROM formhire_reviews WHERE gig_id = ?").get(row.id);
        const photos = this.photosOf(row);
        return {
            id: row.id,
            title: row.title,
            description: row.description,
            category: row.category,
            categoryLabel: CATEGORIES[row.category] || CATEGORIES.other,
            price: row.price,
            shares: row.share_item_id ? { itemId: row.share_item_id, name: row.share_item_name, price: row.share_price } : null,
            tiers: this.tiersOf(row),
            deliveryDays: row.delivery_days,
            picture: row.picture,
            photos,
            image: this.coverOf(row, photos),
            gif: Boolean(photos[0]?.gif),
            status: row.status,
            seller: { id: row.seller_id, displayName: this.market.userName(row.seller_id), avatar: this.market.userAvatar(row.seller_id), feedback: this.market.feedbackSummary(row.seller_id) },
            rating: { average: rating.n ? Math.round(rating.avg * 10) / 10 : null, count: rating.n },
            orders: this.db.prepare("SELECT COUNT(*) AS n FROM formhire_orders WHERE gig_id = ? AND status = 'completed'").get(row.id).n,
            createdAt: row.created_at,
        };
    }

    /**
     * A service's tiers: [{key, name, details, price, deliveryDays, sharePrice}], cheapest first.
     * A service saved without tiers has one, Basic, from its price and delivery time.
     */
    tiersOf(row) {
        let list = [];
        try {
            list = JSON.parse(row?.tiers || "[]");
        } catch {
            list = [];
        }
        if (!Array.isArray(list) || !list.length) list = [{ key: "basic", name: "Basic", details: "", price: row.price, deliveryDays: row.delivery_days, sharePrice: row.share_price }];
        return list.map((t) => ({ ...t, sharePrice: row.share_item_id ? t.sharePrice ?? row.share_price : null }));
    }

    /** A service's pictures (stock photos, GIFs, symbols), like an Fbay listing's. */
    photosOf(row) {
        let ids = [];
        try {
            ids = JSON.parse(row?.photos || "[]");
        } catch {
            ids = [];
        }
        return stockPhotosFor(this.db, Array.isArray(ids) ? ids : []);
    }

    /** The first picture, or the service's symbol and color when it has none. */
    coverOf(row, photos = this.photosOf(row)) {
        if (photos.length) return photos[0].thumb;
        const d = parseDesignId(row?.picture) || { symbol: "star", color: "yellow" };
        return designImage(d.symbol, d.color);
    }

    /** @param {number} gigId */
    gigRow(gigId) {
        const row = this.db.prepare("SELECT * FROM formhire_gigs WHERE id = ?").get(Number(gigId));
        if (!row || row.status === "removed") throw new MarketError("That service doesn't exist anymore.", 404);
        return row;
    }

    /**
     * Search the services that are up.
     * @param {{q?: string, category?: string, sort?: string, sellerId?: number, maxPrice?: number|string, maxDays?: number|string}} [query]
     */
    browse(query = {}) {
        const where = ["status = 'active'"];
        const args = [];
        const q = String(query.q ?? "").trim().slice(0, 80);
        if (q) {
            where.push("(title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\')");
            const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
            args.push(like, like);
        }
        if (query.category && Object.hasOwn(CATEGORIES, query.category)) {
            where.push("category = ?");
            args.push(query.category);
        }
        if (query.sellerId) {
            where.push("seller_id = ?");
            args.push(Number(query.sellerId));
        }
        // The Basic tier's price and delivery time. Anything that isn't a number above 0 is ignored.
        for (const [column, max] of [["price", Number(query.maxPrice)], ["delivery_days", Number(query.maxDays)]]) {
            if (!(max > 0)) continue;
            where.push(`${column} <= ?`);
            args.push(max);
        }
        const order = { cheap: "price ASC, id DESC", fast: "delivery_days ASC, id DESC", new: "id DESC" }[query.sort] || "id DESC";
        const rows = this.db.prepare(`SELECT * FROM formhire_gigs WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT 120`).all(...args);
        let gigs = rows.map((r) => this.presentGig(r));
        if (query.sort === "top") gigs = gigs.sort((a, b) => (b.rating.average ?? 0) - (a.rating.average ?? 0) || b.orders - a.orders);
        return { gigs, categories: CATEGORIES };
    }

    /**
     * One service, with its reviews.
     * @param {number} gigId
     * @param {number|null} viewerId
     */
    detail(gigId, viewerId) {
        const row = this.gigRow(gigId);
        if (row.status !== "active" && row.seller_id !== viewerId) throw new MarketError("This service is paused right now.", 404);
        const reviews = this.db
            .prepare("SELECT * FROM formhire_reviews WHERE gig_id = ? ORDER BY created_at DESC LIMIT 30")
            .all(row.id)
            .map((r) => ({ stars: r.stars, comment: r.text, site: "formhire", from: { id: r.buyer_id, displayName: this.market.userName(r.buyer_id), avatar: this.market.userAvatar(r.buyer_id) }, createdAt: r.created_at }));
        const more = this.db.prepare("SELECT * FROM formhire_gigs WHERE seller_id = ? AND id != ? AND status = 'active' ORDER BY id DESC LIMIT 4").all(row.seller_id, row.id);
        return { gig: this.presentGig(row), reviews, mine: row.seller_id === viewerId, moreFromSeller: more.map((r) => this.presentGig(r)), seller: this.sellerSummary(row.seller_id) };
    }

    /** @param {number} sellerId */
    sellerSummary(sellerId) {
        // The rating is the account's: Fbay ratings, Formhire reviews and penalties together.
        const rating = this.market.feedbackSummary(sellerId);
        const done = this.db.prepare("SELECT COUNT(*) AS n FROM formhire_orders WHERE seller_id = ? AND status = 'completed'").get(sellerId).n;
        return {
            id: sellerId,
            displayName: this.market.userName(sellerId),
            avatar: this.market.userAvatar(sellerId),
            rating,
            completed: done,
            unpaid: rating.unpaid,
        };
    }

    /** Someone's Formhire page: the shared profile (the same as on Fbay), plus their services. */
    profile(userId) {
        const id = Number(userId);
        const profile = this.market.profile(id);
        return { profile, seller: this.sellerSummary(id), gigs: this.browse({ sellerId: id }).gigs, reviews: profile.feedback };
    }

    /** Formhire's part of the account's rating (see Market.ratingSources). */
    ratingSource() {
        return {
            stars: (userId) => this.db.prepare("SELECT stars, COUNT(*) AS n FROM formhire_reviews WHERE seller_id = ? GROUP BY stars").all(userId),
            unpaid: (userId) => this.unpaidCount(userId),
            reviews: (userId) =>
                this.db
                    .prepare("SELECT r.*, g.title FROM formhire_reviews r JOIN formhire_gigs g ON g.id = r.gig_id WHERE r.seller_id = ? ORDER BY r.created_at DESC LIMIT 30")
                    .all(userId)
                    .map((r) => ({
                        stars: r.stars,
                        comment: r.text,
                        site: "formhire",
                        title: r.title,
                        href: `#/formhire/gig/${r.gig_id}`,
                        listingTitle: r.title,
                        from: { id: r.buyer_id, displayName: this.market.userName(r.buyer_id), avatar: this.market.userAvatar(r.buyer_id) },
                        createdAt: r.created_at,
                    })),
        };
    }

    /**
     * @param {Object} input
     * @returns {Object} Clean gig fields.
     */
    gigFields(input) {
        const category = String(input.category ?? "");
        if (!Object.hasOwn(CATEGORIES, category)) throw new MarketError("Pick a category.");
        const picture = String(input.picture ?? "design:star:yellow");
        if (!parseDesignId(picture)) throw new MarketError("Pick a symbol and color for the picture.");
        // Tiers, like Fiverr packages. Without any, the price and delivery time make a Basic tier.
        const given = Array.isArray(input.tiers) && input.tiers.length ? input.tiers : [{ price: input.price, deliveryDays: input.deliveryDays, details: "", sharePrice: input.sharePrice }];
        if (given.length > TIERS.length) throw new MarketError(`A service can have up to ${TIERS.length} tiers.`);
        const tiers = given.map((t, i) => {
            const [key, name] = TIERS[i];
            return {
                key,
                name,
                details: text(t?.details, `${name} details`, LIMITS.tierDetails),
                price: whole(t?.price, `The ${name} price`, 1, LIMITS.maxPrice),
                deliveryDays: whole(t?.deliveryDays, `${name} delivery time`, 1, LIMITS.maxDays),
                sharePrice: t?.sharePrice == null || t.sharePrice === "" ? null : whole(t.sharePrice, `The ${name} price in shares`, 1, LIMITS.maxPrice),
            };
        });
        for (let i = 1; i < tiers.length; i++) {
            if (tiers[i].price <= tiers[i - 1].price) throw new MarketError(`${tiers[i].name} has to cost more than ${tiers[i - 1].name}.`);
        }
        if (tiers.length > 1 && tiers.some((t) => !t.details)) throw new MarketError("Say what each tier includes, so buyers can tell them apart.");
        return {
            tiers,
            title: text(input.title, "The title", LIMITS.title, { required: true }),
            description: text(input.description, "The description", LIMITS.description, { required: true }),
            category,
            price: tiers[0].price,
            delivery_days: tiers[0].deliveryDays,
            picture,
            // Same pictures as an Fbay listing: the photo library, symbols and colors, or a GIF.
            photos: JSON.stringify(checkStockIds(this.db, input.photos)),
        };
    }

    /**
     * The seller's own pool shares, the ones they can ask to be paid in.
     * @param {import("./market").Actor} actor
     */
    async myShares(actor) {
        const items = await this.formbar.inventory(actor.auth, actor.id);
        return items.filter(isPoolShare).map((i) => ({ id: i.id, name: i.name, description: i.description, quantity: i.quantity, imageUrl: i.image_url }));
    }

    /**
     * The pool-share price of a service, if the seller takes shares. The share has to be one the
     * seller owns, so we know it's a real pool share and what it's called.
     * @param {import("./market").Actor} actor
     * @param {Object} input - shareItemId and sharePrice, both empty for digipogs only.
     * @param {Object} [current] - The service as it is now, to keep its share if it didn't change.
     */
    async shareFields(actor, input, current = null) {
        const itemId = input.shareItemId == null || input.shareItemId === "" ? null : whole(input.shareItemId, "The pool share", 1, 1e9);
        if (!itemId) return { share_item_id: null, share_item_name: null, share_price: null };
        const share_price = whole(input.tiers?.[0]?.sharePrice ?? input.sharePrice, "The price in shares", 1, LIMITS.maxPrice);
        if (current && current.share_item_id === itemId) return { share_item_id: itemId, share_item_name: current.share_item_name, share_price };
        const item = (await this.myShares(actor)).find((i) => i.id === itemId);
        if (!item) throw new MarketError("Pick a pool share that's in your Formbar inventory.");
        return { share_item_id: itemId, share_item_name: item.name, share_price };
    }

    /** Every tier needs a share price when the service takes shares; then the tiers go in as JSON. */
    withTiers(f) {
        const tiers = f.tiers.map((t) => {
            if (!f.share_item_id) return { ...t, sharePrice: null };
            if (!t.sharePrice) throw new MarketError(`Give ${t.name} a price in shares too.`);
            return t;
        });
        if (f.share_item_id) f.share_price = tiers[0].sharePrice;
        return { ...f, tiers: JSON.stringify(tiers) };
    }

    /** @param {import("./market").Actor} actor @param {Object} input */
    async createGig(actor, input = {}) {
        const f = this.withTiers({ ...this.gigFields(input), ...(await this.shareFields(actor, input)) });
        await this.screen(actor, [f.title, f.description], "service");
        const count = this.db.prepare("SELECT COUNT(*) AS n FROM formhire_gigs WHERE seller_id = ? AND status != 'removed'").get(actor.id).n;
        if (count >= LIMITS.maxGigs) throw new MarketError(`You can offer up to ${LIMITS.maxGigs} services. Remove one first.`);
        this.market.rememberUser(actor.id, actor.displayName);
        const t = now();
        const result = this.db
            .prepare("INSERT INTO formhire_gigs (seller_id, title, description, category, price, delivery_days, picture, photos, tiers, share_item_id, share_item_name, share_price, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)")
            .run(actor.id, f.title, f.description, f.category, f.price, f.delivery_days, f.picture, f.photos, f.tiers, f.share_item_id, f.share_item_name, f.share_price, t, t);
        return this.presentGig(this.gigRow(Number(result.lastInsertRowid)));
    }

    /** Only the seller can change their own service. */
    ownGig(actor, gigId) {
        const row = this.gigRow(gigId);
        if (row.seller_id !== actor.id) throw new MarketError("Only the seller can change this service.", 403);
        return row;
    }

    /** @param {import("./market").Actor} actor @param {number} gigId @param {Object} input */
    async updateGig(actor, gigId, input = {}) {
        const row = this.ownGig(actor, gigId);
        const f = this.withTiers({ ...this.gigFields(input), ...(await this.shareFields(actor, input, row)) });
        await this.screen(actor, [f.title, f.description], `service #${row.id}`);
        this.db
            .prepare("UPDATE formhire_gigs SET title = ?, description = ?, category = ?, price = ?, delivery_days = ?, picture = ?, photos = ?, tiers = ?, share_item_id = ?, share_item_name = ?, share_price = ?, updated_at = ? WHERE id = ?")
            .run(f.title, f.description, f.category, f.price, f.delivery_days, f.picture, f.photos, f.tiers, f.share_item_id, f.share_item_name, f.share_price, now(), row.id);
        return this.presentGig(this.gigRow(row.id));
    }

    /**
     * Pause, restart or remove a service. Orders already placed carry on either way.
     * @param {import("./market").Actor} actor
     * @param {number} gigId
     * @param {"active"|"paused"|"removed"} status
     */
    setGigStatus(actor, gigId, status) {
        if (!["active", "paused", "removed"].includes(status)) throw new MarketError("Unknown status.");
        const row = this.ownGig(actor, gigId);
        this.db.prepare("UPDATE formhire_gigs SET status = ?, updated_at = ? WHERE id = ?").run(status, now(), row.id);
        return { ok: true, status };
    }

    /* Orders */

    /** @param {number} orderId */
    orderRow(orderId) {
        const row = this.db.prepare("SELECT * FROM formhire_orders WHERE id = ?").get(Number(orderId));
        if (!row) throw new MarketError("That order doesn't exist.", 404);
        return row;
    }

    /** The buyer or seller of an order, or a 403. */
    partyOrder(actor, orderId) {
        const row = this.orderRow(orderId);
        if (row.buyer_id !== actor.id && row.seller_id !== actor.id) throw new MarketError("This isn't your order.", 403);
        return row;
    }

    /** How many times the buyer has sent an order back for changes. */
    revisionsUsed(orderId) {
        return this.db.prepare("SELECT COUNT(*) AS n FROM formhire_messages WHERE order_id = ? AND kind = 'revision'").get(orderId).n;
    }

    /** @param {Object} row @param {number} viewerId */
    presentOrder(row, viewerId, { withMessages = false } = {}) {
        const gig = this.db.prepare("SELECT picture, photos FROM formhire_gigs WHERE id = ?").get(row.gig_id);
        const review = this.db.prepare("SELECT stars, text FROM formhire_reviews WHERE order_id = ?").get(row.id);
        const out = {
            id: row.id,
            gigId: row.gig_id,
            title: row.title,
            image: this.coverOf(gig),
            price: row.price,
            tier: { key: row.tier, name: row.tier_name },
            payWith: row.pay_with,
            shares: row.pay_with === "shares" ? { itemId: row.share_item_id, name: row.share_item_name, quantity: row.share_qty } : null,
            priceText: priceText(row),
            // Pool shares are Formbar items: no digipogs move, so there's no sales tax on them.
            tax: row.pay_with === "shares" ? 0 : this.market.taxFor(row.price),
            deliveryDays: row.delivery_days,
            requirements: row.requirements,
            status: row.status,
            statusLabel: STATUS_LABELS[row.status] || row.status,
            role: row.seller_id === viewerId ? "seller" : "buyer",
            buyer: { id: row.buyer_id, displayName: this.market.userName(row.buyer_id) },
            seller: { id: row.seller_id, displayName: this.market.userName(row.seller_id) },
            dueAt: row.due_at,
            deliveredAt: row.delivered_at,
            payBy: row.pay_by,
            completedAt: row.completed_at,
            createdAt: row.created_at,
            revisionsUsed: this.revisionsUsed(row.id),
            revisionsLeft: Math.max(0, LIMITS.maxRevisions - this.revisionsUsed(row.id)),
            review: review ? { stars: review.stars, text: review.text } : null,
            canReportUnpaid: row.seller_id === viewerId && row.status === "delivered" && row.pay_by && row.pay_by < now(),
        };
        if (withMessages) {
            out.messages = this.db
                .prepare("SELECT * FROM formhire_messages WHERE order_id = ? ORDER BY id")
                .all(row.id)
                .map((m) => ({ id: m.id, kind: m.kind, text: m.text, link: m.link, files: this.files?.ofMessage(m.id) ?? [], author: m.author_id ? { id: m.author_id, displayName: this.market.userName(m.author_id) } : null, mine: m.author_id === viewerId, createdAt: m.created_at }));
        }
        return out;
    }

    /** @param {number} orderId @param {number|null} authorId @param {string} kind @param {string} body @param {string|null} [link] */
    addMessage(orderId, authorId, kind, body, link = null) {
        const result = this.db.prepare("INSERT INTO formhire_messages (order_id, author_id, kind, text, link, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(orderId, authorId, kind, body, link, now());
        return Number(result.lastInsertRowid);
    }

    /** @param {Object} row @param {string} status @param {Object} [extra] - More columns to set. */
    setOrder(row, status, extra = {}) {
        const cols = { status, updated_at: now(), ...extra };
        const keys = Object.keys(cols);
        this.db.prepare(`UPDATE formhire_orders SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...keys.map((k) => cols[k]), row.id);
        return this.orderRow(row.id);
    }

    /** My orders, as a buyer and as a seller. */
    myOrders(actor) {
        const list = (col) => this.db.prepare(`SELECT * FROM formhire_orders WHERE ${col} = ? ORDER BY updated_at DESC LIMIT 100`).all(actor.id).map((r) => this.presentOrder(r, actor.id));
        const gigs = this.db
            .prepare("SELECT * FROM formhire_gigs WHERE seller_id = ? AND status != 'removed' ORDER BY id DESC")
            .all(actor.id)
            .map((r) => this.presentGig(r));
        const buying = list("buyer_id");
        const selling = list("seller_id");
        const open = (o) => ["requested", "active", "delivered"].includes(o.status);
        return {
            buying,
            selling,
            gigs,
            todo: {
                buyer: buying.filter((o) => o.status === "delivered").length,
                seller: selling.filter((o) => o.status === "requested" || o.status === "active").length,
            },
            open: buying.filter(open).length + selling.filter(open).length,
            requestTodo: this.requests.mine(actor).todo,
        };
    }

    /** @param {import("./market").Actor} actor @param {number} orderId */
    order(actor, orderId) {
        return this.presentOrder(this.partyOrder(actor, orderId), actor.id, { withMessages: true });
    }

    /**
     * Order a service. Checks the buyer's PIN and balance; nothing is charged until the buyer
     * approves the delivery.
     * @param {import("./market").Actor} actor
     * @param {number} gigId
     * @param {{requirements?: string, pin?: string}} input
     */
    async placeOrder(actor, gigId, input = {}) {
        const row = this.gigRow(gigId);
        if (row.status !== "active") throw new MarketError("This service is paused right now.");
        if (row.seller_id === actor.id) throw new MarketError("You can't order your own service.");
        const requirements = text(input.requirements, "What you need", LIMITS.requirements, { required: true });
        const pin = pinValue(input.pin);
        await this.screen(actor, [requirements], `order for service #${row.id}`);
        const open = this.db.prepare("SELECT COUNT(*) AS n FROM formhire_orders WHERE buyer_id = ? AND status IN ('requested', 'active', 'delivered')").get(actor.id).n;
        if (open >= LIMITS.maxOpenOrders) throw new MarketError(`You have ${open} orders going already. Finish one first.`);
        const tiers = this.tiersOf(row);
        const tier = tiers.find((x) => x.key === (input.tier || "basic"));
        if (!tier) throw new MarketError("Pick one of this service's tiers.");
        const payWith = input.payWith === "shares" ? "shares" : "digipogs";
        if (payWith === "shares") {
            if (!row.share_item_id) throw new MarketError("This seller only takes digipogs.");
            await this.market.checkCanPay(actor, pin, 0);
            await this.checkHasShares(actor, row.share_item_id, tier.sharePrice, row.share_item_name);
        } else {
            await this.market.checkCanPay(actor, pin, tier.price);
        }
        this.market.rememberUser(actor.id, actor.displayName);
        const t = now();
        const shares = payWith === "shares" ? [row.share_item_id, row.share_item_name, tier.sharePrice] : [null, null, null];
        const result = this.db
            .prepare("INSERT INTO formhire_orders (gig_id, buyer_id, seller_id, title, price, delivery_days, requirements, tier, tier_name, pay_with, share_item_id, share_item_name, share_qty, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?)")
            .run(row.id, actor.id, row.seller_id, row.title, tier.price, tier.deliveryDays, requirements, tier.key, tier.name, payWith, ...shares, t, t);
        const id = Number(result.lastInsertRowid);
        this.addMessage(id, actor.id, "requirements", requirements);
        this.market.notify(row.seller_id, "formhire_order", `Formhire: ${actor.displayName} ordered "${row.title}" (${tier.name}) for ${priceText(this.orderRow(id))}.`);
        return this.order(actor, id);
    }

    /** Throws unless the buyer has enough of a pool share in their Formbar inventory. */
    async checkHasShares(actor, itemId, quantity, name) {
        const have = (await this.formbar.inventory(actor.auth, actor.id)).find((i) => i.id === itemId)?.quantity || 0;
        if (have < quantity) throw new MarketError(`You need ${quantity} × ${name} but only have ${have}.`);
    }

    /**
     * The seller accepts or declines a new order.
     * @param {import("./market").Actor} actor
     * @param {number} orderId
     * @param {"accept"|"decline"} action
     * @param {string} [why] - The seller's reason for declining, already checked (see decline).
     */
    respond(actor, orderId, action, why = "") {
        const row = this.partyOrder(actor, orderId);
        if (row.seller_id !== actor.id) throw new MarketError("Only the seller can accept or decline an order.", 403);
        if (row.status !== "requested") throw new MarketError("This order has already been answered.");
        if (action === "accept") {
            this.setOrder(row, "active", { due_at: addHours(row.delivery_days * 24) });
            this.addMessage(row.id, null, "system", `${actor.displayName} started the order. Delivery is due in ${row.delivery_days} day${row.delivery_days === 1 ? "" : "s"}.`);
            this.market.notify(row.buyer_id, "formhire_order", `Formhire: ${actor.displayName} started working on "${row.title}".`);
        } else if (action === "decline") {
            this.setOrder(row, "declined");
            const reason = why ? ` Reason: ${why}` : "";
            this.addMessage(row.id, null, "system", `${actor.displayName} declined the order. Nothing was charged.${reason}`);
            this.market.notify(row.buyer_id, "formhire_order", `Formhire: ${actor.displayName} declined your order for "${row.title}". Nothing was charged.${reason}`);
        } else throw new MarketError("Accept or decline.");
        return this.order(actor, row.id);
    }

    /** The seller declines a new order, optionally saying why. The buyer sees the reason. */
    async decline(actor, orderId, reason = "") {
        const why = text(reason, "The reason", LIMITS.declineReason);
        const row = this.partyOrder(actor, orderId);
        if (why && row.seller_id === actor.id) await this.screen(actor, [why], `order #${row.id}`);
        return this.respond(actor, row.id, "decline", why);
    }

    /**
     * Remind buyers once when the time to pay for delivered work is nearly up: with 12 hours left,
     * or a quarter of the time to pay if that's shorter. Run on a timer (see server.js).
     */
    sendPayReminders() {
        const hours = Math.min(12, this.market.paymentHours / 4);
        const rows = this.db.prepare("SELECT * FROM formhire_orders WHERE status = 'delivered' AND pay_reminder_sent = 0 AND pay_by > ? AND pay_by <= ?").all(now(), addHours(hours));
        for (const row of rows) {
            this.db.prepare("UPDATE formhire_orders SET pay_reminder_sent = 1 WHERE id = ?").run(row.id);
            const left = Math.max(1, Math.round((new Date(row.pay_by).getTime() - Date.now()) / 3600000));
            this.market.notify(row.buyer_id, "formhire_order", `Formhire: reminder, you have about ${left} hour${left === 1 ? "" : "s"} left to check "${row.title}" and pay ${priceText(row)}.`);
        }
    }

    /**
     * Either side cancels before anything is delivered. Nothing was charged, so nothing is refunded.
     */
    cancel(actor, orderId) {
        const row = this.partyOrder(actor, orderId);
        if (!["requested", "active"].includes(row.status)) throw new MarketError("Only an order that hasn't been delivered can be cancelled.");
        // Once the buyer has the work, asking for changes puts the order back in progress: they can't
        // then cancel it and keep what was delivered without paying. The seller still can.
        if (actor.id === row.buyer_id && row.delivered_at) throw new MarketError("The work on this order was already delivered to you, so you can't cancel it. Pay for it, or ask the seller to cancel.");
        this.setOrder(row, "cancelled");
        this.addMessage(row.id, null, "system", `${actor.displayName} cancelled the order. Nothing was charged.`);
        const other = actor.id === row.buyer_id ? row.seller_id : row.buyer_id;
        this.market.notify(other, "formhire_order", `Formhire: ${actor.displayName} cancelled the order for "${row.title}".`);
        return this.order(actor, row.id);
    }

    /** A chat message on an open order. */
    async message(actor, orderId, body) {
        const row = this.partyOrder(actor, orderId);
        const t = text(body, "Your message", LIMITS.message, { required: true });
        if (["cancelled", "declined"].includes(row.status)) throw new MarketError("This order is closed.");
        await this.screen(actor, [t], `order #${row.id}`);
        this.addMessage(row.id, actor.id, "message", t);
        this.db.prepare("UPDATE formhire_orders SET updated_at = ? WHERE id = ?").run(now(), row.id);
        const other = actor.id === row.buyer_id ? row.seller_id : row.buyer_id;
        this.market.notify(other, "formhire_message", `Formhire: ${actor.displayName} sent a message about "${row.title}".`);
        return this.order(actor, row.id);
    }

    /** The seller sends the finished work: a note, pictures and a link. Pictures can go without a note. */
    async deliver(actor, orderId, input = {}) {
        const row = this.partyOrder(actor, orderId);
        if (row.seller_id !== actor.id) throw new MarketError("Only the seller can deliver.", 403);
        if (row.status !== "active") throw new MarketError("This order isn't in progress.");
        const files = this.files?.check(actor.id, input.files) ?? [];
        const note = text(input.text, "The delivery note", LIMITS.message, { required: !files.length });
        const link = linkValue(input.link);
        await this.screen(actor, [note, link || ""], `order #${row.id}`);
        const messageId = this.addMessage(row.id, actor.id, "delivery", note, link);
        this.files?.attachToMessage(files, messageId);
        this.setOrder(row, "delivered", { delivered_at: now(), pay_by: addHours(this.market.paymentHours), pay_reminder_sent: 0 });
        this.market.notify(row.buyer_id, "formhire_order", `Formhire: "${row.title}" was delivered! Check it and pay ${priceText(row)}.`);
        return this.order(actor, row.id);
    }

    /** The buyer wants changes: back to the seller. */
    async askForChanges(actor, orderId, body) {
        const row = this.partyOrder(actor, orderId);
        if (row.buyer_id !== actor.id) throw new MarketError("Only the buyer can ask for changes.", 403);
        if (row.status !== "delivered") throw new MarketError("You can ask for changes once the work is delivered.");
        const t = text(body, "What to change", LIMITS.message, { required: true });
        // Each request for changes stops the time to pay, so without a limit a buyer could put off paying forever.
        const asked = this.revisionsUsed(row.id);
        if (asked >= LIMITS.maxRevisions) throw new MarketError(`You've asked for changes ${LIMITS.maxRevisions} times, which is the most an order allows. Please pay for the work now.`);
        await this.screen(actor, [t], `order #${row.id}`);
        this.addMessage(row.id, actor.id, "revision", t);
        this.setOrder(row, "active", { pay_by: null });
        this.market.notify(row.seller_id, "formhire_order", `Formhire: ${actor.displayName} asked for changes on "${row.title}".`);
        return this.order(actor, row.id);
    }

    /**
     * The buyer approves the delivery and pays: the seller gets the price minus the Fbay sales tax,
     * the tax goes to the pool. A review (1-5 stars) is optional.
     */
    async approve(actor, orderId, input = {}) {
        const pin = pinValue(input.pin);
        const stars = input.stars == null || input.stars === "" ? null : whole(input.stars, "Stars", 1, 5);
        const review = text(input.review, "Your review", 500);
        await this.screen(actor, [review], `review on order #${orderId}`);
        return this.market.withPayer(actor.id, () => this.market.withLock(`formhire-order:${Number(orderId)}`, async () => {
            const row = this.partyOrder(actor, orderId);
            if (row.buyer_id !== actor.id) throw new MarketError("Only the buyer can approve and pay.", 403);
            if (row.status !== "delivered" && row.status !== "unpaid") throw new MarketError("There's nothing to pay on this order.");
            const byShares = row.pay_with === "shares";
            const tax = byShares ? 0 : this.market.taxFor(row.price);
            if (byShares) {
                await this.checkHasShares(actor, row.share_item_id, row.share_qty, row.share_item_name);
            } else {
                await this.market.assertCanCover(actor, row.price);
            }
            await this.formbar.transfer({
                auth: actor.auth,
                fromId: actor.id,
                pin,
                toId: row.seller_id,
                offer: byShares ? { [row.share_item_id]: row.share_qty } : { 0: row.price - tax },
                reason: `Formhire: ${row.title}`,
            });
            // The seller is paid. Record that before anything else can fail.
            this.setOrder(row, "completed", { completed_at: now(), tax });
            // Retried, and kept as owed if it still fails (see market.payTax).
            await this.market.payTax(actor, pin, [{ listingId: 0, tax, note: `formhire order ${row.id}` }], `Fbay sales tax: Formhire ${row.title}`);
            if (stars) {
                this.db
                    .prepare("INSERT OR REPLACE INTO formhire_reviews (order_id, gig_id, seller_id, buyer_id, stars, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
                    .run(row.id, row.gig_id, row.seller_id, row.buyer_id, stars, review, now());
            }
            this.addMessage(row.id, null, "system", `${actor.displayName} approved the delivery and paid ${priceText(row)}.`);
            this.market.notify(row.seller_id, "formhire_paid", `Formhire: ${actor.displayName} approved "${row.title}" and paid you ${byShares ? priceText(row) : `${row.price - tax} digipogs`}!`);
            this.paidUp(actor.id);
            return this.order(actor, row.id);
        }));
    }

    /** The buyer leaves (or changes) a review after paying. */
    async review(actor, orderId, input = {}) {
        const row = this.partyOrder(actor, orderId);
        if (row.buyer_id !== actor.id) throw new MarketError("Only the buyer can review.", 403);
        if (row.status !== "completed") throw new MarketError("You can review once the order is paid.");
        const stars = whole(input.stars, "Stars", 1, 5);
        const body = text(input.review, "Your review", 500);
        await this.screen(actor, [body], `review on order #${row.id}`);
        this.db
            .prepare("INSERT OR REPLACE INTO formhire_reviews (order_id, gig_id, seller_id, buyer_id, stars, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .run(row.id, row.gig_id, row.seller_id, row.buyer_id, stars, body, now());
        return this.order(actor, row.id);
    }

    /** The seller reports a buyer who didn't pay in time. */
    reportUnpaid(actor, orderId) {
        const row = this.partyOrder(actor, orderId);
        if (row.seller_id !== actor.id) throw new MarketError("Only the seller can report this.", 403);
        if (row.status !== "delivered") throw new MarketError("Only a delivered order can be reported.");
        if (!row.pay_by || row.pay_by > now()) throw new MarketError("The buyer still has time to pay.");
        this.setOrder(row, "unpaid");
        this.addMessage(row.id, null, "system", `${actor.displayName} reported that this order wasn't paid. The buyer can still pay it.`);
        this.market.notify(row.buyer_id, "formhire_order", `Formhire: you didn't pay for "${row.title}" in time, so it's marked unpaid on your profile. You can still pay it.`);
        punishUnpaid(this.market, this.moderation, row.buyer_id, "formhire_order", row.id, row.title);
        return this.order(actor, row.id);
    }
}

/**
 * Not paying on Formhire: a 1-star rating on the account, and a Formhire ban that lasts until they pay
 * what they owe or their appeal is accepted (admins and teachers can't be banned, so they only get
 * the rating).
 */
function punishUnpaid(market, moderation, userId, kind, refId, title) {
    if (!market.penalties.rate(userId, kind, refId, title)) return;
    const because = kind === "formhire_request" ? `you didn't pick a winner and pay the reward for "${title}"` : `you didn't pay for "${title}"`;
    if (!moderation?.admin || moderation.admin.isProtected(userId)) {
        market.notify(userId, "formhire_order", `Formhire: you got a 1-star rating on your account because ${because} in time.`);
        return;
    }
    const why = kind === "formhire_request" ? `Didn't pay the reward for "${title}".` : `Didn't pay for "${title}".`;
    if (!moderation.admin.autoBanFromFormhire(userId, why)) {
        market.notify(userId, "formhire_order", `Formhire: you got a 1-star rating on your account because ${because} in time.`);
        return;
    }
    market.notify(userId, "banned", `Formhire: you got a 1-star rating and are banned from Formhire until you pay what you owe, because ${because} in time. The ban lifts as soon as you pay, or if your appeal is accepted.`);
}

module.exports = { punishUnpaid, Formhire, FORMHIRE_CATEGORIES: CATEGORIES, FORMHIRE_LIMITS: LIMITS, FORMHIRE_TIERS: TIERS };
