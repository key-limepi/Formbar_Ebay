const { now } = require("./db");
const { emitMarket, emitUser } = require("./events");
const { checkStockIds, stockPhotosFor } = require("./stock");
const { parseDesignId, designImage } = require("./designs");

/**
 * Fbay marketplace rules.
 *
 * Items: when a seller lists an item it moves from their Formbar inventory into the Fbay escrow
 * account, and items offered in trades move there too. When a deal finishes or is called off,
 * Fbay queues deliveries out of escrow. Deliveries retry until Formbar accepts them, so a Formbar
 * hiccup never loses anyone's items.
 *
 * Digipogs: Formbar RC takes a 10% tax on every digipog transfer, so Fbay never holds digipogs.
 * Bids and offers are checked (PIN and balance) but not charged. When a deal is made the buyer
 * pays once: the price minus the Fbay sales tax goes to the seller, and the Fbay sales tax goes to
 * the Fbay tax pool on Formbar (poolId in config.js, default pool 77).
 */

class MarketError extends Error {
    /**
     * @param {string} message
     * @param {number} [status]
     */
    constructor(message, status = 400) {
        super(message);
        this.name = "MarketError";
        this.status = status;
    }
}

const CATEGORIES = ["collectibles", "passes", "powerups", "shares", "cosmetics", "food", "other"];
const LISTING_TYPES = ["sale", "auction", "trade"];
const MIN_AUCTION_MINUTES = 2;
const MAX_AUCTION_MINUTES = 7 * 24 * 60;
const SNIPE_WINDOW_MS = 30 * 1000;
const MAX_PAYOUT_ATTEMPTS = 12;
const MAX_CART_ITEMS = 20;

/**
 * @typedef {Object} Actor
 * @property {number} id - Formbar user ID.
 * @property {string} displayName
 * @property {import("./formbar").TokenAuth} auth - The user's Formbar login tokens (kept on the server only).
 */

/**
 * Parse an integer and check its bounds.
 * @param {*} value
 * @param {string} name - Used in the error message.
 * @param {number} min
 * @param {number} [max]
 * @returns {number}
 */
function int(value, name, min, max = Number.MAX_SAFE_INTEGER) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) {
        throw new MarketError(`${name} must be a whole number${max < Number.MAX_SAFE_INTEGER ? ` from ${min} to ${max}` : ` of at least ${min}`}.`);
    }
    return n;
}

/**
 * Trim a string and enforce a maximum length.
 * @param {*} value
 * @param {number} max
 * @returns {string}
 */
function text(value, max) {
    return String(value ?? "")
        .trim()
        .slice(0, max);
}

/**
 * Check a PIN looks like a Formbar PIN (4-6 digits) before sending it on.
 * @param {*} pin
 * @returns {string}
 */
function pinValue(pin) {
    const p = String(pin ?? "");
    if (!/^\d{4,6}$/.test(p)) throw new MarketError("Enter your 4-6 digit Formbar PIN.");
    return p;
}

function currentPrice(row) {
    if (row.price == null) return null;
    const discount = row.type === "sale" ? Number(row.discount_percent) || 0 : 0;
    return Math.floor((row.price * (100 - discount)) / 100);
}

class Market {
    /**
     * @param {Object} opts
     * @param {import("node:sqlite").DatabaseSync} opts.db
     * @param {import("./formbar").FormbarClient} opts.formbar
     * @param {number} [opts.taxPercent] - Fbay sales tax on every purchase.
     * @param {number} [opts.taxPoolId] - Formbar digipog pool that receives the sales tax.
     * @param {number} [opts.paymentHours] - How long a winner has to pay before the seller may cancel.
     */
    constructor({ db, formbar, taxPercent = 10, taxPoolId = 77, paymentHours = 24 }) {
        this.db = db;
        this.formbar = formbar;
        this.taxPercent = Math.max(0, Math.min(50, Number(taxPercent) || 0));
        this.taxPoolId = Number(taxPoolId) || null;
        this.paymentHours = Math.max(1, Number(paymentHours) || 24);
        /** @type {Map<string, Promise<any>>} */
        this.locks = new Map();
        this.processingPayouts = false;
        db.exec(`CREATE TABLE IF NOT EXISTS taxes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            listing_id INTEGER NOT NULL,
            payer_id INTEGER NOT NULL,
            amount INTEGER NOT NULL,
            status TEXT NOT NULL,
            exchange_id INTEGER,
            error TEXT,
            created_at TEXT NOT NULL
        )`);
    }

    /**
     * Run fn with an exclusive lock on key, so two requests can never sell the same listing twice.
     * @template T
     * @param {string} key
     * @param {() => Promise<T>} fn
     * @returns {Promise<T>}
     */
    async withLock(key, fn) {
        const previous = this.locks.get(key) || Promise.resolve();
        let release;
        const current = new Promise((resolve) => (release = resolve));
        const chained = previous.then(() => current);
        this.locks.set(key, chained);
        await previous;
        try {
            return await fn();
        } finally {
            release();
            if (this.locks.get(key) === chained) this.locks.delete(key);
        }
    }

    /**
     * Run fn holding several locks at once. Locks are always taken in the same (sorted) order,
     * so two checkouts sharing listings can never wait on each other forever.
     * @template T
     * @param {string[]} keys
     * @param {() => Promise<T>} fn
     * @returns {Promise<T>}
     */
    async withLocks(keys, fn) {
        const sorted = [...new Set(keys)].sort();
        const run = (i) => (i >= sorted.length ? fn() : this.withLock(sorted[i], () => run(i + 1)));
        return run(0);
    }

    /**
     * Cache a user's display name so listings can show it without calling Formbar.
     * @param {number} id
     * @param {string} displayName
     */
    rememberUser(id, displayName) {
        this.db
            .prepare(
                `INSERT INTO users (id, display_name, updated_at) VALUES (?, ?, ?)
                 ON CONFLICT (id) DO UPDATE SET display_name = excluded.display_name, updated_at = excluded.updated_at`
            )
            .run(id, displayName, now());
    }

    /**
     * @param {number} id
     * @returns {string}
     */
    userName(id) {
        if (id == null) return null;
        const row = this.db.prepare("SELECT display_name FROM users WHERE id = ?").get(id);
        return row ? row.display_name : `User #${id}`;
    }

    /**
     * A user's profile picture URL, or null.
     * @param {number} id
     * @returns {string|null}
     */
    userAvatar(id) {
        if (id == null) return null;
        // Profile pictures are built-in symbol and colour designs or stock library photos. Anything
        // else (such as an old uploaded picture) is not shown.
        const value = this.db.prepare("SELECT avatar FROM users WHERE id = ?").get(id)?.avatar;
        const d = parseDesignId(value);
        if (d) return designImage(d.symbol, d.color);
        if (/^(unsplash|openverse):/.test(String(value || ""))) return stockPhotosFor(this.db, [value])[0]?.thumb || null;
        return null;
    }

    /**
     * Set or clear a user's profile picture.
     * @param {number} userId
     * @param {string|null} design - A design ID such as "design:star:purple", a stock photo ID from a
     *     photo search, or null to remove it.
     * @returns {string|null} The new picture's URL.
     */
    setAvatar(userId, design) {
        if (design !== null && !parseDesignId(design)) {
            try {
                if (!/^(unsplash|openverse):/.test(design)) throw new Error("not a stock photo");
                checkStockIds(this.db, [design]);
            } catch {
                throw new MarketError("Pick a photo from the photo library, or a symbol and color.");
            }
        }
        const row = this.db.prepare("SELECT id FROM users WHERE id = ?").get(userId);
        if (!row) throw new MarketError("Sign in again first.", 401);
        this.db.prepare("UPDATE users SET avatar = ? WHERE id = ?").run(design, userId);
        return this.userAvatar(userId);
    }

    /**
     * Fbay sales tax on a purchase.
     * @param {number} amount
     * @returns {number}
     */
    taxFor(amount) {
        if (!this.taxPoolId || !this.taxPercent) return 0;
        return Math.floor((amount * this.taxPercent) / 100);
    }

    /**
     * Charge the buyer for a purchase: the price minus tax to the seller, the tax to the tax pool.
     * Checks the balance first so both transfers go through together.
     * @param {Actor} actor - Buyer.
     * @param {string} pin
     * @param {Object} row - Listing row.
     * @param {number} amount - Full price.
     * @returns {Promise<{tax: number}>}
     */
    async collectPayment(actor, pin, row, amount) {
        const balance = await this.formbar.balance(actor.auth, actor.id);
        if (balance < amount) throw new MarketError(`You need ${amount} digipogs but only have ${balance}.`);
        const tax = this.taxFor(amount);
        await this.formbar.transfer({
            auth: actor.auth,
            fromId: actor.id,
            pin,
            toId: row.seller_id,
            offer: { 0: amount - tax },
            reason: `Fbay: bought ${row.title}`,
        });
        await this.payTax(actor, pin, [{ listingId: row.id, tax }], `Fbay sales tax: ${row.title}`);
        return { tax };
    }

    /**
     * Send the Fbay sales tax for one or more purchases as a single transfer, and record it per listing.
     * The sellers are already paid when this runs, so a failure here never undoes a sale; it is
     * recorded for follow-up instead.
     * @param {Actor} actor - Buyer.
     * @param {string} pin
     * @param {{listingId: number, tax: number}[]} parts
     * @param {string} reason
     * @returns {Promise<void>}
     */
    async payTax(actor, pin, parts, reason) {
        const owed = parts.filter((p) => p.tax > 0);
        const total = owed.reduce((sum, p) => sum + p.tax, 0);
        if (total <= 0) return;
        let exchangeId = null;
        let status = "paid";
        let error = null;
        try {
            exchangeId = await this.formbar.transfer({ auth: actor.auth, fromId: actor.id, pin, toId: this.taxPoolId, toType: "pool", offer: { 0: total }, reason });
        } catch (err) {
            status = "failed";
            error = String(err.message).slice(0, 500);
            console.warn(`[fbay] sales tax of ${total} from user ${actor.id} for listing(s) ${owed.map((p) => p.listingId).join(", ")} failed: ${err.message}`);
        }
        const insert = this.db.prepare("INSERT INTO taxes (listing_id, payer_id, amount, status, exchange_id, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
        for (const p of owed) insert.run(p.listingId, actor.id, p.tax, status, exchangeId, error, now());
    }

    /**
     * Check a bidder or offerer can back up what they promise, without charging them.
     * @param {Actor} actor
     * @param {string} pin
     * @param {number} amount
     * @returns {Promise<void>}
     */
    async checkCanPay(actor, pin, amount) {
        await this.formbar.verifyPin(actor.auth, actor.id, pin);
        if (amount > 0) {
            const balance = await this.formbar.balance(actor.auth, actor.id);
            if (balance < amount) throw new MarketError(`You only have ${balance} digipogs.`);
        }
    }

    /**
     * eBay-style feedback score for a user.
     * @param {number} userId
     * @returns {{score: number, positive: number, neutral: number, negative: number, percent: number|null, unpaid: number}}
     */
    feedbackSummary(userId) {
        const row = this.db
            .prepare(
                `SELECT
                    COALESCE(SUM(CASE WHEN rating = 1 THEN 1 ELSE 0 END), 0) AS positive,
                    COALESCE(SUM(CASE WHEN rating = 0 THEN 1 ELSE 0 END), 0) AS neutral,
                    COALESCE(SUM(CASE WHEN rating = -1 THEN 1 ELSE 0 END), 0) AS negative
                 FROM feedback WHERE to_id = ?`
            )
            .get(userId);
        const unpaid = this.db.prepare("SELECT COUNT(*) AS n FROM listings WHERE winner_id = ? AND status = 'unpaid'").get(userId).n;
        const rated = row.positive + row.negative;
        return {
            score: row.positive - row.negative,
            positive: row.positive,
            neutral: row.neutral,
            negative: row.negative,
            percent: rated ? Math.round((row.positive / rated) * 1000) / 10 : null,
            unpaid,
        };
    }

    /**
     * Store a notification and push it to the user's live stream.
     * @param {number} userId
     * @param {string} type
     * @param {string} message
     * @param {number} [listingId]
     */
    notify(userId, type, message, listingId = null) {
        if (userId == null || userId === this.formbar.escrowId) return;
        const result = this.db
            .prepare("INSERT INTO notifications (user_id, type, text, listing_id, created_at) VALUES (?, ?, ?, ?, ?)")
            .run(userId, type, message, listingId, now());
        emitUser(userId, { type: "notification", id: Number(result.lastInsertRowid), kind: type, text: message, listingId });
    }

    /**
     * Queue a delivery of items from escrow. Processed by processPayouts().
     * @param {number} toUserId
     * @param {Record<string, number>} payload - {"<itemId>": quantity}
     * @param {string} reason
     * @param {number} [listingId]
     */
    queuePayout(toUserId, payload, reason, listingId = null) {
        const clean = {};
        for (const [key, value] of Object.entries(payload)) {
            if (key !== "0" && Number(value) > 0) clean[key] = Number(value);
        }
        if (Object.keys(clean).length === 0) return;
        const t = now();
        this.db
            .prepare(
                `INSERT INTO payouts (to_user_id, payload, reason, listing_id, status, next_attempt_at, created_at, updated_at)
                 VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`
            )
            .run(toUserId, JSON.stringify(clean), reason, listingId, t, t, t);
        setImmediate(() => this.processPayouts());
    }

    /**
     * Deliver every due payout from escrow, one at a time. Failed payouts back off and retry.
     * @returns {Promise<void>}
     */
    async processPayouts() {
        if (this.processingPayouts || !this.formbar.escrowId) return;
        this.processingPayouts = true;
        try {
            for (;;) {
                const payout = this.db
                    .prepare("SELECT * FROM payouts WHERE status = 'pending' AND next_attempt_at <= ? ORDER BY id LIMIT 1")
                    .get(now());
                if (!payout) break;
                try {
                    const exchangeId = await this.formbar.sendFromEscrow(payout.to_user_id, JSON.parse(payout.payload), payout.reason);
                    this.db
                        .prepare("UPDATE payouts SET status = 'done', exchange_id = ?, attempts = attempts + 1, last_error = NULL, updated_at = ? WHERE id = ?")
                        .run(exchangeId, now(), payout.id);
                    emitUser(payout.to_user_id, { type: "balance" });
                } catch (err) {
                    const attempts = payout.attempts + 1;
                    const delayMs = Math.min(10 * 60 * 1000, 5000 * 2 ** attempts);
                    const status = attempts >= MAX_PAYOUT_ATTEMPTS ? "failed" : "pending";
                    this.db
                        .prepare("UPDATE payouts SET status = ?, attempts = ?, last_error = ?, next_attempt_at = ?, updated_at = ? WHERE id = ?")
                        .run(status, attempts, String(err.message).slice(0, 500), new Date(Date.now() + delayMs).toISOString(), now(), payout.id);
                    console.warn(`[fbay] delivery #${payout.id} to user ${payout.to_user_id} failed (attempt ${attempts}): ${err.message}`);
                    if (status === "failed") {
                        this.notify(payout.to_user_id, "payout_failed", `A delivery from Fbay failed: ${payout.reason}. You can retry it from My Fbay.`, payout.listing_id);
                    }
                }
            }
        } finally {
            this.processingPayouts = false;
        }
    }

    /**
     * Let a user put a failed delivery back in the queue.
     * @param {Actor} actor
     * @param {number} payoutId
     */
    retryPayout(actor, payoutId) {
        const payout = this.db.prepare("SELECT * FROM payouts WHERE id = ?").get(int(payoutId, "Delivery ID", 1));
        if (!payout || payout.to_user_id !== actor.id) throw new MarketError("Delivery not found.", 404);
        if (payout.status !== "failed") throw new MarketError("Only failed deliveries can be retried.");
        this.db.prepare("UPDATE payouts SET status = 'pending', attempts = 0, next_attempt_at = ?, updated_at = ? WHERE id = ?").run(now(), now(), payout.id);
        setImmediate(() => this.processPayouts());
    }

    /**
     * Load a listing row or throw 404.
     * @param {number} listingId
     * @returns {Object}
     */
    getRow(listingId) {
        const row = this.db.prepare("SELECT * FROM listings WHERE id = ?").get(int(listingId, "Listing ID", 1));
        if (!row) throw new MarketError("Listing not found.", 404);
        return row;
    }

    /**
     * Shape a listing row for the API.
     * @param {Object} row
     * @param {number} [viewerId]
     * @returns {Object}
     */
    present(row, viewerId) {
        const watchers = this.db.prepare("SELECT COUNT(*) AS n FROM watchlist WHERE listing_id = ?").get(row.id).n;
        const watching = viewerId ? Boolean(this.db.prepare("SELECT 1 FROM watchlist WHERE listing_id = ? AND user_id = ?").get(row.id, viewerId)) : false;
        const pendingOffers = this.db.prepare("SELECT COUNT(*) AS n FROM offers WHERE listing_id = ? AND status = 'pending'").get(row.id).n;
        return {
            id: row.id,
            type: row.type,
            title: row.title,
            description: row.description,
            category: row.category,
            item: { id: row.item_id, name: row.item_name, description: row.item_description, image: row.item_image },
            photos: stockPhotosFor(this.db, JSON.parse(row.photos || "[]")),
            quantity: row.quantity,
            price: currentPrice(row),
            originalPrice: row.price,
            discountPercent: row.type === "sale" ? Number(row.discount_percent) || 0 : 0,
            acceptOffers: Boolean(row.accept_offers),
            startPrice: row.start_price,
            minIncrement: row.min_increment,
            currentBid: row.current_bid,
            nextMinBid: row.type === "auction" ? this.nextMinBid(row) : null,
            highBidder: row.high_bidder_id ? { id: row.high_bidder_id, displayName: this.userName(row.high_bidder_id) } : null,
            bidCount: row.bid_count,
            endsAt: row.ends_at,
            tradeWants: row.trade_wants,
            status: row.status,
            winner: row.winner_id ? { id: row.winner_id, displayName: this.userName(row.winner_id) } : null,
            finalPrice: row.final_price,
            payBy: row.pay_by,
            refundedAmount: row.refunded_amount ?? null,
            refundedAt: row.refunded_at ?? null,
            removedReason: row.removed_reason ?? null,
            views: row.views,
            watchers,
            watching,
            pendingOffers,
            seller: {
                id: row.seller_id,
                displayName: this.userName(row.seller_id),
                avatar: this.userAvatar(row.seller_id),
                feedback: this.feedbackSummary(row.seller_id),
            },
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        };
    }

    /**
     * Lowest bid the auction will accept right now.
     * @param {Object} row
     * @returns {number}
     */
    /**
     * Each bidder's max on an auction, highest first; on a tie, whoever set it first comes first.
     * A bid from before max bids existed counts as that bidder's max.
     * @param {number} listingId
     * @param {number|null} [leaderId] - The bidder winning so far: they set their max before anyone
     *   who ties them now, so they win a tie even within the same millisecond.
     * @returns {{bidderId: number, max: number, at: string}[]}
     */
    maxBids(listingId, leaderId = null) {
        const byBidder = new Map();
        for (const b of this.db.prepare("SELECT bidder_id, MAX(amount) AS max, MIN(created_at) AS at FROM bids WHERE listing_id = ? GROUP BY bidder_id").all(listingId)) {
            byBidder.set(b.bidder_id, { bidderId: b.bidder_id, max: Number(b.max), at: b.at });
        }
        for (const m of this.db.prepare("SELECT bidder_id, max_amount, updated_at FROM max_bids WHERE listing_id = ?").all(listingId)) {
            const prev = byBidder.get(m.bidder_id);
            if (!prev || m.max_amount >= prev.max) byBidder.set(m.bidder_id, { bidderId: m.bidder_id, max: Number(m.max_amount), at: m.updated_at });
        }
        return [...byBidder.values()].sort(
            (a, b) => b.max - a.max || (a.bidderId === leaderId ? -1 : b.bidderId === leaderId ? 1 : 0) || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)
        );
    }

    /**
     * What an auction's price should be from its max bids: the starting price with one bidder;
     * otherwise the runner-up's max plus one increment, but never more than the leader's max.
     * @param {Object} row - Listing row.
     * @param {{max: number}[]} standings - From maxBids().
     * @returns {number|null}
     */
    priceFromMaxBids(row, standings) {
        if (!standings.length) return null;
        if (standings.length === 1) return Math.min(row.start_price, standings[0].max);
        return Math.min(standings[0].max, standings[1].max + row.min_increment);
    }

    nextMinBid(row) {
        return row.current_bid == null ? row.start_price : row.current_bid + row.min_increment;
    }

    /**
     * Browse active listings.
     * @param {Object} q
     * @param {string} [q.search]
     * @param {string} [q.type]
     * @param {string} [q.category]
     * @param {string} [q.sort] - newest | ending | price_low | price_high | popular
     * @param {number} [q.page]
     * @param {number} [q.pageSize]
     * @param {number} [q.sellerId]
     * @param {number} [viewerId]
     * @returns {{listings: Object[], total: number, page: number, pages: number}}
     */
    browse(q, viewerId) {
        const where = ["status = 'active'"];
        const params = [];
        if (q.search) {
            where.push("(title LIKE ? OR item_name LIKE ? OR description LIKE ?)");
            const like = `%${text(q.search, 100)}%`;
            params.push(like, like, like);
        }
        if (q.type && LISTING_TYPES.includes(q.type)) {
            where.push("type = ?");
            params.push(q.type);
        }
        if (q.category && CATEGORIES.includes(q.category)) {
            where.push("category = ?");
            params.push(q.category);
        }
        if (q.sellerId) {
            where.push("seller_id = ?");
            params.push(Number(q.sellerId));
        }
        const priceExpr = "COALESCE(CASE WHEN type = 'auction' THEN COALESCE(current_bid, start_price) WHEN type = 'sale' THEN (price * (100 - discount_percent)) / 100 ELSE price END, 0)";
        const sorts = {
            newest: "created_at DESC",
            ending: "CASE WHEN ends_at IS NULL THEN 1 ELSE 0 END, ends_at ASC, created_at DESC",
            price_low: `${priceExpr} ASC, created_at DESC`,
            price_high: `${priceExpr} DESC, created_at DESC`,
            popular: "(views + bid_count * 5) DESC, created_at DESC",
        };
        const order = sorts[q.sort] || sorts.newest;
        const pageSize = Math.min(50, Math.max(1, Number(q.pageSize) || 5));
        const total = this.db.prepare(`SELECT COUNT(*) AS n FROM listings WHERE ${where.join(" AND ")}`).get(...params).n;
        const pages = Math.max(1, Math.ceil(total / pageSize));
        const page = Math.min(pages, Math.max(1, Number(q.page) || 1));
        const rows = this.db
            .prepare(`SELECT * FROM listings WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ? OFFSET ?`)
            .all(...params, pageSize, (page - 1) * pageSize);
        return { listings: rows.map((r) => this.present(r, viewerId)), total, page, pages };
    }

    /**
     * Full listing detail, including bid history and the offers this viewer may see.
     * @param {number} listingId
     * @param {number} [viewerId]
     * @param {{countView?: boolean}} [opts]
     * @returns {Object}
     */
    detail(listingId, viewerId, { countView = false } = {}) {
        let row = this.getRow(listingId);
        if (countView && viewerId !== row.seller_id) {
            this.db.prepare("UPDATE listings SET views = views + 1 WHERE id = ?").run(row.id);
            row = this.getRow(listingId);
        }
        const listing = this.present(row, viewerId);
        listing.bids = this.db
            .prepare("SELECT id, bidder_id, amount, auto, created_at FROM bids WHERE listing_id = ? ORDER BY amount DESC, id DESC LIMIT 25")
            .all(row.id)
            .map((b) => ({ id: b.id, amount: b.amount, auto: Boolean(b.auto), createdAt: b.created_at, bidder: { id: b.bidder_id, displayName: this.userName(b.bidder_id) } }));
        // Only the bidder ever sees their own max.
        if (viewerId && row.type === "auction") listing.myMaxBid = this.maxBids(row.id).find((b) => b.bidderId === viewerId)?.max ?? null;
        const isSeller = viewerId === row.seller_id;
        const offerRows = isSeller
            ? this.db.prepare("SELECT * FROM offers WHERE listing_id = ? ORDER BY id DESC").all(row.id)
            : viewerId
              ? this.db.prepare("SELECT * FROM offers WHERE listing_id = ? AND buyer_id = ? ORDER BY id DESC").all(row.id, viewerId)
              : [];
        listing.offers = offerRows.map((o) => this.presentOffer(o));
        listing.isSeller = isSeller;
        listing.isWinner = Boolean(viewerId && viewerId === row.winner_id);
        listing.inCart = viewerId ? Boolean(this.db.prepare("SELECT 1 FROM cart_items WHERE user_id = ? AND listing_id = ?").get(viewerId, row.id)) : false;
        listing.canLeaveFeedback = this.canLeaveFeedback(row, viewerId);
        listing.canCancelUnpaid = isSeller && row.status === "awaiting_payment" && new Date(row.pay_by).getTime() <= Date.now();
        if (row.status === "awaiting_payment") {
            listing.tax = this.taxFor(row.final_price);
        } else if (listing.price != null && viewerId) {
            listing.tax = this.taxFor(listing.price);
        }
        return listing;
    }

    /**
     * @param {Object} o - Offer row.
     * @returns {Object}
     */
    presentOffer(o) {
        return {
            id: o.id,
            listingId: o.listing_id,
            buyer: { id: o.buyer_id, displayName: this.userName(o.buyer_id), avatar: this.userAvatar(o.buyer_id), feedback: this.feedbackSummary(o.buyer_id) },
            pogs: o.pogs,
            items: JSON.parse(o.items),
            message: o.message,
            status: o.status,
            createdAt: o.created_at,
        };
    }

    /**
     * Put inventory items up for sale, auction or trade. Moves them into escrow first.
     * @param {Actor} actor
     * @param {Object} input
     * @returns {Promise<Object>} The new listing.
     */
    async createListing(actor, input) {
        this.assertEscrowReady();
        const type = String(input.type);
        if (!LISTING_TYPES.includes(type)) throw new MarketError("Listing type must be sale, auction or trade.");
        const itemId = int(input.itemId, "Item", 1);
        const quantity = int(input.quantity ?? 1, "Quantity", 1, 100000);
        const category = CATEGORIES.includes(input.category) ? input.category : "other";
        const description = text(input.description, 2000);
        const pin = pinValue(input.pin);
        const photos = checkStockIds(this.db, input.photos);

        let price = null;
        let acceptOffers = 0;
        let startPrice = null;
        let minIncrement = null;
        let endsAt = null;
        let tradeWants = "";

        if (type === "sale") {
            price = int(input.price, "Price", 1, 10_000_000);
            acceptOffers = input.acceptOffers ? 1 : 0;
        } else if (type === "auction") {
            startPrice = int(input.startPrice, "Starting bid", 1, 10_000_000);
            minIncrement = int(input.minIncrement ?? 1, "Bid increment", 1, 1_000_000);
            const minutes = int(input.durationMinutes, "Auction length (minutes)", MIN_AUCTION_MINUTES, MAX_AUCTION_MINUTES);
            endsAt = new Date(Date.now() + minutes * 60 * 1000).toISOString();
            if (input.buyNowPrice !== undefined && input.buyNowPrice !== null && input.buyNowPrice !== "") {
                price = int(input.buyNowPrice, "Buy It Now price", startPrice + 1, 10_000_000);
            }
        } else {
            tradeWants = text(input.tradeWants, 300);
            if (!tradeWants) throw new MarketError("Say what you would like in trade.");
        }

        const inventory = await this.formbar.inventory(actor.auth, actor.id);
        const item = inventory.find((i) => i.id === itemId);
        if (!item) throw new MarketError("That item is not in your inventory.");
        if (item.quantity < quantity) throw new MarketError(`You only have ${item.quantity} of ${item.name}.`);

        const title = text(input.title, 80) || (quantity > 1 ? `${item.name} x${quantity}` : item.name);

        const exchangeId = await this.formbar.sendToEscrow({
            auth: actor.auth,
            fromId: actor.id,
            pin,
            offer: { [itemId]: quantity },
            reason: `Fbay: listing ${title}`,
        });

        const t = now();
        const result = this.db
            .prepare(
                `INSERT INTO listings (seller_id, type, title, description, category, item_id, item_name, item_description, item_image,
                    quantity, price, accept_offers, start_price, min_increment, ends_at, trade_wants, status, escrow_exchange_id, photos, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`
            )
            .run(
                actor.id, type, title, description, category, itemId, item.name, item.description || "", item.image_url || "",
                quantity, price, acceptOffers, startPrice, minIncrement, endsAt, tradeWants, exchangeId, JSON.stringify(photos), t, t
            );
        const listingId = Number(result.lastInsertRowid);
        emitMarket(listingId, "new");
        return this.detail(listingId, actor.id);
    }

    /**
     * Finish a deal whose digipogs (if any) are paid: deliver the listing's item to the buyer and
     * any traded items to the seller, and close out every other offer.
     * @param {Object} row - Listing row (current).
     * @param {number} buyerId
     * @param {number} pogs - Digipogs the buyer paid the seller.
     * @param {Object|null} offer - Accepted offer row, if the deal came from an offer.
     */
    complete(row, buyerId, pogs, offer = null) {
        const status = row.type === "trade" ? "traded" : "sold";
        const t = now();
        this.db
            .prepare("UPDATE listings SET status = ?, winner_id = ?, final_price = ?, accepted_offer_id = ?, updated_at = ? WHERE id = ?")
            .run(status, buyerId, pogs, offer ? offer.id : null, t, row.id);

        this.queuePayout(buyerId, { [row.item_id]: row.quantity }, `Fbay: you got ${row.title}`, row.id);
        if (offer) {
            this.db.prepare("UPDATE offers SET status = 'accepted', updated_at = ? WHERE id = ?").run(t, offer.id);
            const items = {};
            for (const it of JSON.parse(offer.items)) items[it.itemId] = (items[it.itemId] || 0) + it.quantity;
            this.queuePayout(row.seller_id, items, `Fbay: traded items for ${row.title}`, row.id);
        }
        this.closeOtherOffers(row, offer?.id, "The listing has ended.");

        const buyerName = this.userName(buyerId);
        const what = row.type === "trade" ? "traded" : "sold";
        this.notify(row.seller_id, "sold", `${row.title} ${what} to ${buyerName}${pogs ? ` for ${pogs} digipogs` : ""}!`, row.id);
        this.notify(buyerId, "won", `You got ${row.title}! It is being delivered to your Formbar inventory.`, row.id);
        emitMarket(row.id, status);
    }

    /**
     * Decline every other pending offer, returning any items they put in escrow.
     * @param {Object} row
     * @param {number|null|undefined} keepOfferId
     * @param {string} why
     */
    closeOtherOffers(row, keepOfferId, why) {
        const pending = this.db.prepare("SELECT * FROM offers WHERE listing_id = ? AND status = 'pending'").all(row.id);
        for (const offer of pending) {
            if (offer.id !== keepOfferId) this.closeOffer(row, offer, "declined", why);
        }
    }

    /**
     * Close an offer and return any items it put in escrow.
     * @param {Object} row - Listing row.
     * @param {Object} offer - Offer row.
     * @param {string} status - New offer status.
     * @param {string} why
     */
    closeOffer(row, offer, status, why) {
        this.db.prepare("UPDATE offers SET status = ?, updated_at = ? WHERE id = ?").run(status, now(), offer.id);
        const items = {};
        for (const it of JSON.parse(offer.items)) items[it.itemId] = (items[it.itemId] || 0) + it.quantity;
        const hasItems = Object.keys(items).length > 0;
        this.queuePayout(offer.buyer_id, items, `Fbay: offer items returned (${row.title})`, row.id);
        if (status !== "withdrawn") {
            this.notify(offer.buyer_id, "offer_" + status, `Your offer on ${row.title} was ${status}. ${why}${hasItems ? " Your items are on their way back." : ""}`.trim(), row.id);
        }
    }

    /**
     * Wait for the winner to pay. Used for auction wins and accepted offers that include digipogs.
     * @param {Object} row
     * @param {number} winnerId
     * @param {number} amount
     * @param {Object|null} offer
     */
    awaitPayment(row, winnerId, amount, offer = null) {
        const payBy = new Date(Date.now() + this.paymentHours * 3600 * 1000).toISOString();
        this.db
            .prepare("UPDATE listings SET status = 'awaiting_payment', winner_id = ?, final_price = ?, accepted_offer_id = ?, pay_by = ?, updated_at = ? WHERE id = ?")
            .run(winnerId, amount, offer ? offer.id : null, payBy, now(), row.id);
        if (offer) this.db.prepare("UPDATE offers SET status = 'accepted', updated_at = ? WHERE id = ?").run(now(), offer.id);
        this.closeOtherOffers(row, offer?.id, "The seller accepted another offer.");
        this.notify(winnerId, "pay", `You won ${row.title}! Pay ${amount} digipogs within ${this.paymentHours} hours to get it.`, row.id);
        this.notify(row.seller_id, "awaiting_payment", `${this.userName(winnerId)} won ${row.title} for ${amount} digipogs. Waiting for them to pay.`, row.id);
        emitMarket(row.id, "awaiting_payment");
    }

    /**
     * Buy a sale listing, or an auction's Buy It Now before anyone has bid.
     * @param {Actor} actor
     * @param {number} listingId
     * @param {string} pin
     * @returns {Promise<Object>}
     */
    async buyNow(actor, listingId, pin) {
        this.assertEscrowReady();
        const p = pinValue(pin);
        return this.withLock(`listing:${listingId}`, async () => {
            const row = this.getRow(listingId);
            const why = this.buyBlocker(row, actor.id);
            if (why) throw new MarketError(why);

            const price = currentPrice(row);
            await this.collectPayment(actor, p, row, price);
            this.complete(row, actor.id, price);
            this.db.prepare("DELETE FROM cart_items WHERE user_id = ? AND listing_id = ?").run(actor.id, row.id);
            return this.detail(row.id, actor.id);
        });
    }

    /**
     * Why this buyer can't use Buy It Now on a listing right now, or null if they can.
     * @param {Object} row - Listing row.
     * @param {number} buyerId
     * @returns {string|null}
     */
    buyBlocker(row, buyerId) {
        if (row.status !== "active") return "This listing has ended.";
        if (row.type === "auction" && new Date(row.ends_at).getTime() <= Date.now()) return "This auction has ended.";
        if (row.seller_id === buyerId) return "You cannot buy your own listing.";
        if (row.type === "trade") return "Trade listings take offers, not purchases.";
        if (row.price == null) return "This listing has no Buy It Now price.";
        if (row.type === "auction" && row.bid_count > 0) return "Buy It Now is gone once bidding starts.";
        return null;
    }

    /**
     * The user's shopping cart. Listings that can no longer be bought stay in the cart, marked
     * unavailable, so the user sees what happened; they are left out of the total.
     * @param {Actor} actor
     * @returns {{items: Object[], count: number, total: number, tax: number}}
     */
    cart(actor) {
        const rows = this.db
            .prepare("SELECT l.* FROM cart_items c JOIN listings l ON l.id = c.listing_id WHERE c.user_id = ? ORDER BY c.created_at, c.listing_id")
            .all(actor.id);
        const items = rows.map((row) => {
            const why = this.buyBlocker(row, actor.id);
            const listing = this.present(row, actor.id);
            return { ...listing, available: !why, unavailableReason: why, tax: why ? 0 : this.taxFor(listing.price) };
        });
        const ready = items.filter((i) => i.available);
        return {
            items,
            count: items.length,
            total: ready.reduce((sum, i) => sum + i.price, 0),
            tax: ready.reduce((sum, i) => sum + i.tax, 0),
        };
    }

    /**
     * @param {Actor} actor
     * @returns {number}
     */
    cartCount(actor) {
        return this.db.prepare("SELECT COUNT(*) AS n FROM cart_items WHERE user_id = ?").get(actor.id).n;
    }

    /**
     * Put a Buy It Now listing in the user's cart.
     * @param {Actor} actor
     * @param {number} listingId
     * @returns {Object} The cart.
     */
    addToCart(actor, listingId) {
        const row = this.getRow(listingId);
        const why = this.buyBlocker(row, actor.id);
        if (why) throw new MarketError(why);
        const already = this.db.prepare("SELECT 1 FROM cart_items WHERE user_id = ? AND listing_id = ?").get(actor.id, row.id);
        if (!already && this.cartCount(actor) >= MAX_CART_ITEMS) throw new MarketError(`Your cart is full. It holds up to ${MAX_CART_ITEMS} listings.`);
        this.db.prepare("INSERT OR IGNORE INTO cart_items (user_id, listing_id, created_at) VALUES (?, ?, ?)").run(actor.id, row.id, now());
        return this.cart(actor);
    }

    /**
     * @param {Actor} actor
     * @param {number} listingId
     * @returns {Object} The cart.
     */
    removeFromCart(actor, listingId) {
        this.db.prepare("DELETE FROM cart_items WHERE user_id = ? AND listing_id = ?").run(actor.id, int(listingId, "Listing ID", 1));
        return this.cart(actor);
    }

    /**
     * Buy several listings from the cart with one PIN. The buyer must confirm the total they saw,
     * so a seller changing a price mid-checkout can never surprise them. Everything is checked
     * (listings, PIN, balance) before any digipogs move. Then each seller is paid once for all of
     * their listings, and the Fbay sales tax goes out as one transfer for the whole order.
     * If paying one seller fails, that seller's listings stay in the cart and the rest still go through.
     * @param {Actor} actor
     * @param {Object} input
     * @param {number[]} input.listingIds
     * @param {number} input.expectedTotal - Total the buyer agreed to.
     * @param {string} input.pin
     * @returns {Promise<{bought: Object[], failed: Object[], paid: number, cart: Object}>}
     */
    async checkout(actor, input) {
        this.assertEscrowReady();
        const p = pinValue(input.pin);
        const raw = Array.isArray(input.listingIds) ? input.listingIds : [];
        const ids = [...new Set(raw.map((id) => int(id, "Listing ID", 1)))];
        if (!ids.length) throw new MarketError("Your cart is empty.");
        if (ids.length > MAX_CART_ITEMS) throw new MarketError(`You can buy up to ${MAX_CART_ITEMS} listings at once.`);
        const expected = int(input.expectedTotal, "Total", 0);

        return this.withLocks(
            ids.map((id) => `listing:${id}`),
            async () => {
                const rows = ids.map((id) => this.getRow(id));
                const inCart = this.db.prepare("SELECT 1 FROM cart_items WHERE user_id = ? AND listing_id = ?");
                for (const row of rows) {
                    if (!inCart.get(actor.id, row.id)) throw new MarketError(`${row.title} is not in your cart.`, 409);
                    const why = this.buyBlocker(row, actor.id);
                    if (why) throw new MarketError(`${row.title} can't be bought any more. ${why}`, 409);
                }
                const priced = rows.map((row) => {
                    const price = currentPrice(row);
                    return { row, price, tax: this.taxFor(price) };
                });
                const total = priced.reduce((sum, x) => sum + x.price, 0);
                if (total !== expected) throw new MarketError("Prices in your cart changed. Check your cart and try again.", 409);

                await this.formbar.verifyPin(actor.auth, actor.id, p);
                const balance = await this.formbar.balance(actor.auth, actor.id);
                if (balance < total) throw new MarketError(`You need ${total} digipogs but only have ${balance}.`);

                const bySeller = new Map();
                for (const x of priced) {
                    if (!bySeller.has(x.row.seller_id)) bySeller.set(x.row.seller_id, []);
                    bySeller.get(x.row.seller_id).push(x);
                }

                const bought = [];
                const failed = [];
                let firstError = null;
                for (const [sellerId, group] of bySeller) {
                    const amount = group.reduce((sum, x) => sum + x.price - x.tax, 0);
                    const reason = group.length === 1 ? `Fbay: bought ${group[0].row.title}` : `Fbay: bought ${group.length} items from your listings`;
                    try {
                        await this.formbar.transfer({ auth: actor.auth, fromId: actor.id, pin: p, toId: sellerId, offer: { 0: amount }, reason });
                    } catch (err) {
                        firstError ??= err;
                        console.warn(`[fbay] cart payment of ${amount} from user ${actor.id} to seller ${sellerId} failed: ${err.message}`);
                        for (const x of group) failed.push({ id: x.row.id, title: x.row.title, price: x.price, error: err.message });
                        continue;
                    }
                    for (const x of group) {
                        this.complete(x.row, actor.id, x.price);
                        this.db.prepare("DELETE FROM cart_items WHERE user_id = ? AND listing_id = ?").run(actor.id, x.row.id);
                        bought.push(x);
                    }
                }
                if (!bought.length) throw firstError;

                await this.payTax(
                    actor,
                    p,
                    bought.map((x) => ({ listingId: x.row.id, tax: x.tax })),
                    bought.length === 1 ? `Fbay sales tax: ${bought[0].row.title}` : `Fbay sales tax: ${bought.length} items`
                );
                return {
                    bought: bought.map((x) => ({ id: x.row.id, title: x.row.title, price: x.price })),
                    failed,
                    paid: bought.reduce((sum, x) => sum + x.price, 0),
                    cart: this.cart(actor),
                };
            }
        );
    }

    /**
     * Set or clear a percentage discount on an active fixed-price listing.
     * @param {Actor} actor
     * @param {number} listingId
     * @param {number} discountPercent
     * @returns {Promise<Object>}
     */
    async setDiscount(actor, listingId, discountPercent) {
        const percent = int(discountPercent, "Discount", 0, 99);
        return this.withLock(`listing:${listingId}`, async () => {
            const row = this.getRow(listingId);
            if (row.seller_id !== actor.id) throw new MarketError("Only the seller can discount this listing.", 403);
            this.assertActive(row);
            if (row.type !== "sale") throw new MarketError("Only active fixed-price listings can have a discount.");
            const price = Math.floor((row.price * (100 - percent)) / 100);
            if (price < 1) throw new MarketError("That discount would make the price less than 1 digipog.");
            this.db.prepare("UPDATE listings SET discount_percent = ?, updated_at = ? WHERE id = ?").run(percent, now(), row.id);
            emitMarket(row.id, "discount");
            return this.detail(row.id, actor.id);
        });
    }

    /**
     * Pay for an auction win or an accepted offer.
     * @param {Actor} actor
     * @param {number} listingId
     * @param {string} pin
     * @returns {Promise<Object>}
     */
    async pay(actor, listingId, pin) {
        const p = pinValue(pin);
        return this.withLock(`listing:${listingId}`, async () => {
            const row = this.getRow(listingId);
            if (row.status !== "awaiting_payment") throw new MarketError("There is nothing to pay on this listing.");
            if (row.winner_id !== actor.id) throw new MarketError("Only the winner can pay for this listing.", 403);
            await this.collectPayment(actor, p, row, row.final_price);
            const offer = row.accepted_offer_id ? this.db.prepare("SELECT * FROM offers WHERE id = ?").get(row.accepted_offer_id) : null;
            this.complete(row, actor.id, row.final_price, offer);
            return this.detail(row.id, actor.id);
        });
    }

    /**
     * Seller calls off a sale the winner did not pay for in time. The item goes back to the seller,
     * any items the buyer offered go back to the buyer, and the buyer gets an unpaid mark.
     * @param {Actor} actor
     * @param {number} listingId
     * @returns {Promise<Object>}
     */
    async cancelUnpaid(actor, listingId) {
        return this.withLock(`listing:${listingId}`, async () => {
            const row = this.getRow(listingId);
            if (row.seller_id !== actor.id) throw new MarketError("Only the seller can do this.", 403);
            if (row.status !== "awaiting_payment") throw new MarketError("This listing is not waiting for payment.");
            if (new Date(row.pay_by).getTime() > Date.now()) throw new MarketError("The buyer still has time to pay.");
            this.db.prepare("UPDATE listings SET status = 'unpaid', updated_at = ? WHERE id = ?").run(now(), row.id);
            this.queuePayout(row.seller_id, { [row.item_id]: row.quantity }, `Fbay: unpaid item returned (${row.title})`, row.id);
            const offer = row.accepted_offer_id ? this.db.prepare("SELECT * FROM offers WHERE id = ?").get(row.accepted_offer_id) : null;
            if (offer) this.closeOffer(row, offer, "canceled", "It was not paid for in time.");
            this.notify(row.winner_id, "unpaid", `You did not pay for ${row.title} in time, so the seller canceled the sale.`, row.id);
            emitMarket(row.id, "unpaid");
            return this.detail(row.id, actor.id);
        });
    }

    /**
     * Bid on an auction, eBay style: the bidder says the most they'll pay (their max), and Fbay
     * bids for them, only as much as it takes to keep them on top, up to that max. Nobody else
     * sees the max. Nothing is charged now: Fbay checks the PIN and that the bidder could pay their
     * whole max, and the winner pays the final price when the auction ends. Bids in the last 30
     * seconds push the end back.
     *
     * - The leader can raise their max at any time; the price doesn't change.
     * - Anyone else's max must be at least the next minimum bid. If it beats the leader's max they
     *   take the lead at the leader's max plus one increment (or their own max, if that's less);
     *   if it doesn't, the leader's max bids back automatically just above it.
     * @param {Actor} actor
     * @param {number} listingId
     * @param {number} amount - The bidder's max.
     * @param {string} pin
     * @returns {Promise<Object>}
     */
    async placeBid(actor, listingId, amount, pin) {
        this.assertEscrowReady();
        const p = pinValue(pin);
        const max = int(amount, "Max bid", 1, 10_000_000);
        return this.withLock(`listing:${listingId}`, async () => {
            const row = this.getRow(listingId);
            this.assertActive(row);
            if (row.type !== "auction") throw new MarketError("Only auctions take bids.");
            if (row.seller_id === actor.id) throw new MarketError("You cannot bid on your own auction.");
            const before = this.maxBids(row.id);
            const leading = row.high_bidder_id === actor.id;
            if (leading) {
                const mine = before.find((b) => b.bidderId === actor.id)?.max ?? row.current_bid;
                if (max <= mine) throw new MarketError(`You're already winning, with a max of ${mine} digipogs. To raise it, enter more than that.`);
            } else {
                const minBid = this.nextMinBid(row);
                if (max < minBid) throw new MarketError(`Your max bid must be at least ${minBid} digipogs.`);
            }
            await this.checkCanPay(actor, p, max);

            const t = now();
            this.db
                .prepare(
                    `INSERT INTO max_bids (listing_id, bidder_id, max_amount, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
                     ON CONFLICT (listing_id, bidder_id) DO UPDATE SET max_amount = excluded.max_amount, updated_at = excluded.updated_at`
                )
                .run(row.id, actor.id, max, t, t);

            let endsAt = row.ends_at;
            if (new Date(endsAt).getTime() - Date.now() < SNIPE_WINDOW_MS) {
                endsAt = new Date(Date.now() + SNIPE_WINDOW_MS).toISOString();
            }
            // The leader raising their own max changes nothing anyone else can see.
            if (leading) {
                this.db.prepare("UPDATE listings SET ends_at = ?, updated_at = ? WHERE id = ?").run(endsAt, t, row.id);
                return this.detail(row.id, actor.id);
            }

            const standings = this.maxBids(row.id, row.high_bidder_id);
            const leader = standings[0];
            const price = Math.max(this.priceFromMaxBids(row, standings), Math.min(row.current_bid ?? 0, leader.max));
            const addBid = this.db.prepare("INSERT INTO bids (listing_id, bidder_id, amount, auto, created_at) VALUES (?, ?, ?, ?, ?)");
            let added = 0;
            const previousLeader = row.high_bidder_id;
            if (leader.bidderId === actor.id) {
                // They beat the old leader, whose max bid all the way up first.
                const oldMax = before.find((b) => b.bidderId === previousLeader)?.max;
                if (previousLeader && oldMax > (row.current_bid ?? 0) && oldMax < price) {
                    addBid.run(row.id, previousLeader, oldMax, 1, t);
                    added++;
                }
                addBid.run(row.id, actor.id, price, 0, t);
                added++;
            } else {
                // Their max wasn't enough: the leader's max bids back, just above it.
                addBid.run(row.id, actor.id, max, 0, t);
                addBid.run(row.id, leader.bidderId, price, 1, t);
                added += 2;
            }
            this.db
                .prepare("UPDATE listings SET current_bid = ?, high_bidder_id = ?, bid_count = bid_count + ?, ends_at = ?, updated_at = ? WHERE id = ?")
                .run(price, leader.bidderId, added, endsAt, t, row.id);

            if (previousLeader && previousLeader !== leader.bidderId) {
                this.notify(previousLeader, "outbid", `You were outbid on ${row.title}. The bid is now ${price} digipogs. Raise your max bid to get back on top.`, row.id);
            }
            this.notify(row.seller_id, "bid", `The bid on ${row.title} is now ${price} digipogs.`, row.id);
            emitMarket(row.id, "bid");
            return this.detail(row.id, actor.id);
        });
    }

    /**
     * Make an offer: digipogs on a sale that accepts offers, or items and/or digipogs on a trade.
     * Offered items go into escrow now and come back if the offer is declined or withdrawn.
     * Offered digipogs are only checked now and are paid if the seller accepts.
     * @param {Actor} actor
     * @param {number} listingId
     * @param {Object} input
     * @param {number} [input.pogs]
     * @param {Array<{itemId: number, quantity: number}>} [input.items]
     * @param {string} [input.message]
     * @param {string} input.pin
     * @returns {Promise<Object>}
     */
    async makeOffer(actor, listingId, input) {
        this.assertEscrowReady();
        const p = pinValue(input.pin);
        const pogs = int(input.pogs || 0, "Digipogs", 0, 10_000_000);
        const message = text(input.message, 300);
        const rawItems = Array.isArray(input.items) ? input.items : [];

        return this.withLock(`listing:${listingId}`, async () => {
            const row = this.getRow(listingId);
            this.assertActive(row);
            if (row.seller_id === actor.id) throw new MarketError("You cannot make an offer on your own listing.");
            if (row.type === "auction") throw new MarketError("Auctions take bids, not offers.");
            if (row.type === "sale") {
                if (!row.accept_offers) throw new MarketError("This seller is not taking offers.");
                if (rawItems.length) throw new MarketError("Offers on items for sale are digipogs only.");
                if (pogs < 1) throw new MarketError("Offer at least 1 digipog.");
                const price = currentPrice(row);
                if (pogs >= price) throw new MarketError(`That is the full price. Just use Buy It Now for ${price} digipogs.`);
            }
            const existing = this.db.prepare("SELECT id FROM offers WHERE listing_id = ? AND buyer_id = ? AND status = 'pending'").get(row.id, actor.id);
            if (existing) throw new MarketError("You already have an offer waiting on this listing. Withdraw it first to make a new one.");

            const items = [];
            if (rawItems.length) {
                const inventory = await this.formbar.inventory(actor.auth, actor.id);
                const merged = new Map();
                for (const entry of rawItems.slice(0, 10)) {
                    const id = int(entry.itemId, "Item", 1);
                    merged.set(id, (merged.get(id) || 0) + int(entry.quantity, "Quantity", 1, 100000));
                }
                for (const [id, qty] of merged) {
                    const inv = inventory.find((i) => i.id === id);
                    if (!inv) throw new MarketError("One of those items is not in your inventory.");
                    if (inv.quantity < qty) throw new MarketError(`You only have ${inv.quantity} of ${inv.name}.`);
                    items.push({ itemId: id, quantity: qty, name: inv.name, image: inv.image_url || "" });
                }
            }
            if (pogs === 0 && items.length === 0) throw new MarketError("Offer some digipogs, some items, or both.");

            if (items.length) {
                if (pogs > 0) {
                    const balance = await this.formbar.balance(actor.auth, actor.id);
                    if (balance < pogs) throw new MarketError(`You only have ${balance} digipogs.`);
                }
                const payload = {};
                for (const it of items) payload[it.itemId] = it.quantity;
                await this.formbar.sendToEscrow({ auth: actor.auth, fromId: actor.id, pin: p, offer: payload, reason: `Fbay: offer on ${row.title}` });
            } else {
                await this.checkCanPay(actor, p, pogs);
            }

            const t = now();
            this.db
                .prepare("INSERT INTO offers (listing_id, buyer_id, pogs, items, message, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)")
                .run(row.id, actor.id, pogs, JSON.stringify(items), message, t, t);
            const summary = [pogs ? `${pogs} digipogs` : null, ...items.map((i) => `${i.quantity}x ${i.name}`)].filter(Boolean).join(" + ");
            this.notify(row.seller_id, "offer", `${actor.displayName} offered ${summary} for ${row.title}.`, row.id);
            emitMarket(row.id, "offer");
            return this.detail(row.id, actor.id);
        });
    }

    /**
     * Seller accepts or declines an offer. Accepting an item-only trade finishes it right away;
     * accepting an offer with digipogs waits for the buyer to pay.
     * @param {Actor} actor
     * @param {number} offerId
     * @param {"accept"|"reject"} action
     * @returns {Promise<Object>}
     */
    async respondToOffer(actor, offerId, action) {
        const offer0 = this.db.prepare("SELECT * FROM offers WHERE id = ?").get(int(offerId, "Offer ID", 1));
        if (!offer0) throw new MarketError("Offer not found.", 404);
        return this.withLock(`listing:${offer0.listing_id}`, async () => {
            const offer = this.db.prepare("SELECT * FROM offers WHERE id = ?").get(offer0.id);
            const row = this.getRow(offer.listing_id);
            if (row.seller_id !== actor.id) throw new MarketError("Only the seller can answer offers.", 403);
            if (offer.status !== "pending") throw new MarketError("That offer is no longer waiting.");
            if (action === "accept") {
                this.assertActive(row);
                if (offer.pogs > 0) this.awaitPayment(row, offer.buyer_id, offer.pogs, offer);
                else this.complete(row, offer.buyer_id, 0, offer);
            } else if (action === "reject") {
                this.closeOffer(row, offer, "declined", "");
                emitMarket(row.id, "offer");
            } else {
                throw new MarketError("Action must be accept or reject.");
            }
            return this.detail(row.id, actor.id);
        });
    }

    /**
     * Buyer takes back a pending offer.
     * @param {Actor} actor
     * @param {number} offerId
     * @returns {Promise<Object>}
     */
    async withdrawOffer(actor, offerId) {
        const offer0 = this.db.prepare("SELECT * FROM offers WHERE id = ?").get(int(offerId, "Offer ID", 1));
        if (!offer0 || offer0.buyer_id !== actor.id) throw new MarketError("Offer not found.", 404);
        return this.withLock(`listing:${offer0.listing_id}`, async () => {
            const offer = this.db.prepare("SELECT * FROM offers WHERE id = ?").get(offer0.id);
            if (offer.status !== "pending") throw new MarketError("That offer is no longer waiting.");
            const row = this.getRow(offer.listing_id);
            this.closeOffer(row, offer, "withdrawn", "");
            emitMarket(row.id, "offer");
            return this.detail(row.id, actor.id);
        });
    }

    /**
     * Seller ends a listing early. Auctions can only be cancelled before the first bid.
     * @param {Actor} actor
     * @param {number} listingId
     * @returns {Promise<Object>}
     */
    async cancelListing(actor, listingId) {
        return this.withLock(`listing:${listingId}`, async () => {
            const row = this.getRow(listingId);
            if (row.seller_id !== actor.id) throw new MarketError("Only the seller can end this listing.", 403);
            this.assertActive(row);
            if (row.type === "auction" && row.bid_count > 0) throw new MarketError("You cannot cancel an auction after bidding has started.");
            this.db.prepare("UPDATE listings SET status = 'canceled', updated_at = ? WHERE id = ?").run(now(), row.id);
            this.queuePayout(row.seller_id, { [row.item_id]: row.quantity }, `Fbay: listing returned (${row.title})`, row.id);
            this.closeOtherOffers(row, null, "The seller ended the listing.");
            emitMarket(row.id, "canceled");
            return this.detail(row.id, actor.id);
        });
    }

    /**
     * Close every auction whose time is up. Called on a timer.
     * @returns {Promise<void>}
     */
    async closeExpiredAuctions() {
        const due = this.db.prepare("SELECT id FROM listings WHERE type = 'auction' AND status = 'active' AND ends_at <= ?").all(now());
        for (const { id } of due) {
            await this.withLock(`listing:${id}`, async () => {
                const row = this.getRow(id);
                if (row.status !== "active" || new Date(row.ends_at).getTime() > Date.now()) return;
                if (row.high_bidder_id) {
                    this.awaitPayment(row, row.high_bidder_id, row.current_bid);
                } else {
                    this.db.prepare("UPDATE listings SET status = 'ended', updated_at = ? WHERE id = ?").run(now(), row.id);
                    this.queuePayout(row.seller_id, { [row.item_id]: row.quantity }, `Fbay: unsold auction returned (${row.title})`, row.id);
                    this.notify(row.seller_id, "ended", `Your auction for ${row.title} ended with no bids. The item is on its way back to you.`, row.id);
                    emitMarket(row.id, "ended");
                }
            });
        }
    }

    /**
     * Trading needs the escrow account; refuse clearly when it is not configured.
     */
    assertEscrowReady() {
        if (!this.formbar.escrowId) {
            throw new MarketError("Fbay's escrow account isn't set up yet, so buying, selling and trading are switched off. Ask the Fbay admin to finish setup.", 503);
        }
    }

    /**
     * @param {Object} row
     */
    assertActive(row) {
        if (row.status !== "active") throw new MarketError("This listing has ended.");
        if (row.type === "auction" && new Date(row.ends_at).getTime() <= Date.now()) throw new MarketError("This auction has ended.");
    }

    /**
     * Add or remove a listing from the user's watchlist.
     * @param {Actor} actor
     * @param {number} listingId
     * @param {boolean} on
     * @returns {{watching: boolean}}
     */
    setWatch(actor, listingId, on) {
        const row = this.getRow(listingId);
        if (on) {
            this.db.prepare("INSERT OR IGNORE INTO watchlist (user_id, listing_id, created_at) VALUES (?, ?, ?)").run(actor.id, row.id, now());
        } else {
            this.db.prepare("DELETE FROM watchlist WHERE user_id = ? AND listing_id = ?").run(actor.id, row.id);
        }
        return { watching: on };
    }

    /**
     * @param {Object} row - Listing row.
     * @param {number} [userId]
     * @returns {boolean}
     */
    canLeaveFeedback(row, userId) {
        if (!userId || !["sold", "traded"].includes(row.status)) return false;
        if (userId !== row.seller_id && userId !== row.winner_id) return false;
        return !this.db.prepare("SELECT 1 FROM feedback WHERE listing_id = ? AND from_id = ?").get(row.id, userId);
    }

    /**
     * Leave eBay-style feedback for the other side of a finished sale.
     * @param {Actor} actor
     * @param {number} listingId
     * @param {number} rating - 1 positive, 0 neutral, -1 negative.
     * @param {string} comment
     */
    leaveFeedback(actor, listingId, rating, comment) {
        const row = this.getRow(listingId);
        if (!this.canLeaveFeedback(row, actor.id)) throw new MarketError("You cannot leave feedback on this listing.");
        const r = Number(rating);
        if (![1, 0, -1].includes(r)) throw new MarketError("Rating must be positive, neutral or negative.");
        const toId = actor.id === row.seller_id ? row.winner_id : row.seller_id;
        this.db
            .prepare("INSERT INTO feedback (listing_id, from_id, to_id, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?)")
            .run(row.id, actor.id, toId, r, text(comment, 200), now());
        const word = r === 1 ? "positive" : r === 0 ? "neutral" : "negative";
        this.notify(toId, "feedback", `${actor.displayName} left you ${word} feedback for ${row.title}.`, row.id);
    }

    /**
     * Public seller/buyer profile.
     * @param {number} userId
     * @returns {Object}
     */
    profile(userId) {
        const id = int(userId, "User", 1);
        const feedback = this.db
            .prepare("SELECT f.*, l.title FROM feedback f JOIN listings l ON l.id = f.listing_id WHERE f.to_id = ? ORDER BY f.id DESC LIMIT 30")
            .all(id)
            .map((f) => ({
                rating: f.rating,
                comment: f.comment,
                listingTitle: f.title,
                from: { id: f.from_id, displayName: this.userName(f.from_id) },
                createdAt: f.created_at,
            }));
        const stats = this.db
            .prepare(
                `SELECT
                    SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
                    SUM(CASE WHEN status IN ('sold', 'traded') THEN 1 ELSE 0 END) AS sold
                 FROM listings WHERE seller_id = ?`
            )
            .get(id);
        return {
            id,
            displayName: this.userName(id),
            avatar: this.userAvatar(id),
            summary: this.feedbackSummary(id),
            activeListings: stats.active || 0,
            itemsSold: stats.sold || 0,
            feedback,
        };
    }

    /**
     * Everything for the "My Fbay" screen.
     * @param {Actor} actor
     * @returns {Object}
     */
    myFbay(actor) {
        const id = actor.id;
        const selling = this.db
            .prepare("SELECT * FROM listings WHERE seller_id = ? ORDER BY CASE status WHEN 'awaiting_payment' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, updated_at DESC LIMIT 100")
            .all(id);
        const won = this.db.prepare("SELECT * FROM listings WHERE winner_id = ? AND status != 'awaiting_payment' ORDER BY updated_at DESC LIMIT 100").all(id);
        const toPay = this.db.prepare("SELECT * FROM listings WHERE winner_id = ? AND status = 'awaiting_payment' ORDER BY pay_by ASC").all(id);
        const bidding = this.db
            .prepare(
                `SELECT l.* FROM listings l WHERE l.id IN (SELECT DISTINCT listing_id FROM bids WHERE bidder_id = ?)
                 AND l.status = 'active' ORDER BY l.ends_at ASC`
            )
            .all(id);
        const watching = this.db
            .prepare("SELECT l.* FROM watchlist w JOIN listings l ON l.id = w.listing_id WHERE w.user_id = ? ORDER BY w.created_at DESC")
            .all(id);
        const myOffers = this.db
            .prepare("SELECT o.*, l.title FROM offers o JOIN listings l ON l.id = o.listing_id WHERE o.buyer_id = ? ORDER BY o.id DESC LIMIT 50")
            .all(id)
            .map((o) => ({ ...this.presentOffer(o), listingTitle: o.title }));
        const offersReceived = this.db
            .prepare(
                `SELECT o.*, l.title FROM offers o JOIN listings l ON l.id = o.listing_id
                 WHERE l.seller_id = ? AND o.status = 'pending' ORDER BY o.id DESC`
            )
            .all(id)
            .map((o) => ({ ...this.presentOffer(o), listingTitle: o.title }));
        const deliveries = this.db
            .prepare("SELECT * FROM payouts WHERE to_user_id = ? ORDER BY id DESC LIMIT 50")
            .all(id)
            .map((p) => ({ id: p.id, reason: p.reason, payload: JSON.parse(p.payload), status: p.status, lastError: p.last_error, listingId: p.listing_id, createdAt: p.created_at }));
        const itemNames = Object.fromEntries(this.db.prepare("SELECT DISTINCT item_id, item_name FROM listings").all().map((r) => [r.item_id, r.item_name]));
        for (const o of [...myOffers, ...offersReceived]) for (const it of o.items) itemNames[it.itemId] ??= it.name;
        return {
            itemNames,
            toPay: toPay.map((r) => this.present(r, id)),
            selling: selling.map((r) => this.present(r, id)),
            won: won.map((r) => ({ ...this.present(r, id), canLeaveFeedback: this.canLeaveFeedback(r, id) })),
            bidding: bidding.map((r) => this.present(r, id)),
            watching: watching.map((r) => this.present(r, id)),
            myOffers,
            offersReceived,
            deliveries,
            feedbackToLeave: [...selling, ...won].filter((r) => this.canLeaveFeedback(r, id)).map((r) => ({ id: r.id, title: r.title })),
            profile: this.profile(id),
        };
    }

    /**
     * @param {Actor} actor
     * @returns {{notifications: Object[], unread: number, toPay: number}}
     */
    notifications(actor) {
        const list = this.db
            .prepare("SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 40")
            .all(actor.id)
            .map((n) => ({ id: n.id, type: n.type, text: n.text, listingId: n.listing_id, read: Boolean(n.read), createdAt: n.created_at }));
        const unread = this.db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read = 0").get(actor.id).n;
        const toPay = this.db.prepare("SELECT COUNT(*) AS n FROM listings WHERE winner_id = ? AND status = 'awaiting_payment'").get(actor.id).n;
        return { notifications: list, unread, toPay };
    }

    /**
     * @param {Actor} actor
     */
    markNotificationsRead(actor) {
        this.db.prepare("UPDATE notifications SET read = 1 WHERE user_id = ?").run(actor.id);
    }
}

module.exports = { Market, MarketError, CATEGORIES };
