const { now } = require("./db");
const { emitMarket } = require("./events");
const { MarketError } = require("./market");

/**
 * Fbay admin tools: topping up the tax pool, banning users, removing listings and refunding sales.
 *
 * Who is an admin: the user IDs in FBAY_ADMIN_IDS (default 90, 91 and 102), plus any Formbar
 * account at teacher level or above (Formbar permission level 4 = teacher, 5 = manager).
 *
 * Every admin action is written to the admin_actions table so other admins can see who did what.
 */

const TEACHER_PERMISSIONS = 4;
const LISTING_STATUSES = ["active", "awaiting_payment", "sold", "traded", "canceled", "ended", "unpaid", "removed", "refunded"];

/**
 * @param {*} value
 * @param {string} name
 * @param {number} min
 * @param {number} [max]
 * @returns {number}
 */
function int(value, name, min, max = Number.MAX_SAFE_INTEGER) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) throw new MarketError(`${name} must be a whole number of at least ${min}${max < Number.MAX_SAFE_INTEGER ? ` and at most ${max}` : ""}.`);
    return n;
}

/**
 * @param {*} pin
 * @returns {string}
 */
function pinValue(pin) {
    const p = String(pin ?? "");
    if (!/^\d{4,6}$/.test(p)) throw new MarketError("Enter a 4-6 digit PIN.");
    return p;
}

/**
 * Smallest amount to send so the recipient gets at least `amount` after Formbar's 10% transfer tax.
 * @param {number} amount
 * @returns {number}
 */
function grossUp(amount) {
    let send = Math.ceil((amount * 10) / 9);
    while (Math.floor((send * 9) / 10) < amount) send += 1;
    return send;
}

class Admin {
    /**
     * @param {Object} opts
     * @param {import("./market").Market} opts.market
     * @param {import("./formbar").FormbarClient} opts.formbar
     * @param {number[]} [opts.adminIds]
     */
    constructor({ market, formbar, adminIds = [90, 91, 102] }) {
        this.market = market;
        this.formbar = formbar;
        this.db = market.db;
        this.adminIds = new Set(adminIds.map(Number).filter((n) => Number.isInteger(n) && n > 0));
    }

    /**
     * @param {number} userId
     * @param {number} [permissions] - Formbar permission level. Falls back to the last one seen at sign-in.
     * @returns {boolean}
     */
    isAdmin(userId, permissions) {
        if (this.adminIds.has(Number(userId))) return true;
        const level = permissions ?? this.db.prepare("SELECT permissions FROM users WHERE id = ?").get(userId)?.permissions ?? 0;
        return Number(level) >= TEACHER_PERMISSIONS;
    }

    /**
     * Remember a user's Formbar permission level, so admins can't be banned.
     * @param {number} userId
     * @param {number} permissions
     */
    rememberPermissions(userId, permissions) {
        this.db.prepare("UPDATE users SET permissions = ? WHERE id = ?").run(Number(permissions) || 0, userId);
    }

    /**
     * @param {number} userId
     * @returns {{reason: string, createdAt: string}|null}
     */
    banOf(userId) {
        const row = this.db.prepare("SELECT reason, created_at FROM bans WHERE user_id = ?").get(userId);
        return row ? { reason: row.reason, createdAt: row.created_at } : null;
    }

    /**
     * @param {import("./market").Actor} actor
     * @param {string} action
     * @param {Object} [details]
     */
    log(actor, action, { targetUserId = null, listingId = null, amount = null, detail = "" } = {}) {
        this.db
            .prepare("INSERT INTO admin_actions (admin_id, action, target_user_id, listing_id, amount, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .run(actor.id, action, targetUserId, listingId, amount, String(detail).slice(0, 300), now());
    }

    /**
     * Numbers and recent history for the admin panel's front page.
     * @returns {Object}
     */
    overview() {
        const count = (sql, ...params) => this.db.prepare(sql).get(...params).n;
        const actions = this.db
            .prepare("SELECT * FROM admin_actions ORDER BY id DESC LIMIT 50")
            .all()
            .map((a) => ({
                id: a.id,
                action: a.action,
                admin: { id: a.admin_id, displayName: this.market.userName(a.admin_id) },
                target: a.target_user_id ? { id: a.target_user_id, displayName: this.market.userName(a.target_user_id) } : null,
                listingId: a.listing_id,
                amount: a.amount,
                detail: a.detail,
                createdAt: a.created_at,
            }));
        return {
            taxPoolId: this.market.taxPoolId,
            taxPercent: this.market.taxPercent,
            stats: {
                activeListings: count("SELECT COUNT(*) AS n FROM listings WHERE status = 'active'"),
                awaitingPayment: count("SELECT COUNT(*) AS n FROM listings WHERE status = 'awaiting_payment'"),
                sold: count("SELECT COUNT(*) AS n FROM listings WHERE status IN ('sold', 'traded', 'refunded')"),
                users: count("SELECT COUNT(*) AS n FROM users"),
                banned: count("SELECT COUNT(*) AS n FROM bans"),
                taxCollected: count("SELECT COALESCE(SUM(amount), 0) AS n FROM taxes WHERE status = 'paid'"),
                taxFailed: count("SELECT COALESCE(SUM(amount), 0) AS n FROM taxes WHERE status = 'failed'"),
                poolDeposits: count("SELECT COALESCE(SUM(amount), 0) AS n FROM admin_actions WHERE action = 'pool_deposit'"),
                failedDeliveries: count("SELECT COUNT(*) AS n FROM payouts WHERE status = 'failed'"),
            },
            actions,
        };
    }

    /**
     * Search every listing, whatever its status.
     * @param {Object} q
     * @returns {{listings: Object[], total: number, page: number, pages: number}}
     */
    listings(q) {
        const where = [];
        const params = [];
        if (q.status && LISTING_STATUSES.includes(q.status)) {
            where.push("l.status = ?");
            params.push(q.status);
        }
        const search = String(q.search || "").trim().slice(0, 100);
        if (search) {
            const like = `%${search}%`;
            const asId = /^\d+$/.test(search) ? Number(search) : -1;
            where.push("(l.title LIKE ? OR l.item_name LIKE ? OR u.display_name LIKE ? OR l.id = ? OR l.seller_id = ? OR l.winner_id = ?)");
            params.push(like, like, like, asId, asId, asId);
        }
        const sql = `FROM listings l LEFT JOIN users u ON u.id = l.seller_id ${where.length ? `WHERE ${where.join(" AND ")}` : ""}`;
        const pageSize = 25;
        const total = this.db.prepare(`SELECT COUNT(*) AS n ${sql}`).get(...params).n;
        const pages = Math.max(1, Math.ceil(total / pageSize));
        const page = Math.min(pages, Math.max(1, Number(q.page) || 1));
        const rows = this.db.prepare(`SELECT l.* ${sql} ORDER BY l.updated_at DESC LIMIT ? OFFSET ?`).all(...params, pageSize, (page - 1) * pageSize);
        return { listings: rows.map((r) => this.presentListing(r)), total, page, pages };
    }

    /**
     * A listing plus what an admin may do with it.
     * @param {Object} row
     * @returns {Object}
     */
    presentListing(row) {
        return {
            ...this.market.present(row),
            canRemove: ["active", "awaiting_payment"].includes(row.status),
            canRefund: ["sold", "traded"].includes(row.status) && row.final_price > 0,
        };
    }

    /**
     * Search users Fbay has seen.
     * @param {Object} q
     * @returns {{users: Object[], banned: Object[]}}
     */
    users(q) {
        const search = String(q.search || "").trim().slice(0, 100);
        const params = [];
        let where = "";
        if (search) {
            where = "WHERE u.display_name LIKE ? OR u.id = ?";
            params.push(`%${search}%`, /^\d+$/.test(search) ? Number(search) : -1);
        }
        const rows = this.db
            .prepare(
                `SELECT u.id, u.display_name, u.permissions, b.reason AS ban_reason, b.created_at AS banned_at, b.banned_by,
                    (SELECT COUNT(*) FROM listings l WHERE l.seller_id = u.id AND l.status = 'active') AS active_listings
                 FROM users u LEFT JOIN bans b ON b.user_id = u.id ${where}
                 ORDER BY u.display_name COLLATE NOCASE LIMIT 100`
            )
            .all(...params);
        const shape = (r) => ({
            id: r.id,
            displayName: r.display_name ?? this.market.userName(r.id),
            isAdmin: this.isAdmin(r.id, r.permissions),
            isEscrow: r.id === this.formbar.escrowId,
            activeListings: r.active_listings ?? 0,
            ban: r.banned_at ? { reason: r.ban_reason, createdAt: r.banned_at, by: { id: r.banned_by, displayName: this.market.userName(r.banned_by) } } : null,
        });
        const banned = this.db
            .prepare(
                `SELECT b.user_id AS id, u.display_name, u.permissions, b.reason AS ban_reason, b.created_at AS banned_at, b.banned_by, 0 AS active_listings
                 FROM bans b LEFT JOIN users u ON u.id = b.user_id ORDER BY b.created_at DESC`
            )
            .all();
        return { users: rows.map(shape), banned: banned.map(shape) };
    }

    /**
     * Put digipogs from the admin's own Formbar account into the Fbay tax pool.
     * @param {import("./market").Actor} actor
     * @param {Object} input
     * @param {number} input.amount
     * @param {string} input.pin
     * @returns {Promise<{sent: number, poolReceives: number, poolId: number}>}
     */
    async addToPool(actor, input) {
        const poolId = this.market.taxPoolId;
        if (!poolId) throw new MarketError("No tax pool is set up (FBAY_TAX_POOL_ID).", 503);
        const amount = int(input.amount, "Amount", 1, 10_000_000);
        const pin = pinValue(input.pin);
        const balance = await this.formbar.balance(actor.auth, actor.id);
        if (balance < amount) throw new MarketError(`You need ${amount} digipogs but only have ${balance}.`);
        const exchangeId = await this.formbar.transfer({
            auth: actor.auth,
            fromId: actor.id,
            pin,
            toId: poolId,
            toType: "pool",
            offer: { 0: amount },
            reason: `Fbay: admin deposit to pool #${poolId}`,
        });
        const poolReceives = Math.floor(amount * 0.9) > 1 ? Math.floor(amount * 0.9) : 1;
        this.log(actor, "pool_deposit", { amount, detail: `Pool #${poolId}, Formbar exchange ${exchangeId ?? "?"}` });
        return { sent: amount, poolReceives, poolId };
    }

    /**
     * End a listing on an admin's say-so: return the item to the seller and any offered items to
     * their owners. Works on active listings and on sales still waiting for payment.
     * Call while holding the listing's lock.
     * @param {Object} row
     * @param {string} reason - Shown to the seller and buyer.
     */
    endListing(row, reason) {
        const t = now();
        this.db.prepare("UPDATE listings SET status = 'removed', removed_reason = ?, updated_at = ? WHERE id = ?").run(reason, t, row.id);
        this.market.queuePayout(row.seller_id, { [row.item_id]: row.quantity }, `Fbay: listing removed by an admin (${row.title})`, row.id);
        if (row.status === "awaiting_payment" && row.accepted_offer_id) {
            const offer = this.db.prepare("SELECT * FROM offers WHERE id = ?").get(row.accepted_offer_id);
            if (offer) this.market.closeOffer(row, offer, "canceled", "An Fbay admin removed the listing.");
        }
        this.market.closeOtherOffers(row, null, "An Fbay admin removed the listing.");
        this.db.prepare("DELETE FROM cart_items WHERE listing_id = ?").run(row.id);
        const why = reason ? ` Reason: ${reason}` : "";
        this.market.notify(row.seller_id, "removed", `An Fbay admin removed your listing ${row.title}. The item is on its way back to you.${why}`, row.id);
        if (row.status === "awaiting_payment" && row.winner_id) {
            this.market.notify(row.winner_id, "removed", `An Fbay admin removed ${row.title}, so you no longer need to pay for it.${why}`, row.id);
        }
        emitMarket(row.id, "removed");
    }

    /**
     * Remove a listing.
     * @param {import("./market").Actor} actor
     * @param {number} listingId
     * @param {string} [reason]
     * @returns {Promise<Object>}
     */
    async removeListing(actor, listingId, reason) {
        const id = int(listingId, "Listing ID", 1);
        const why = String(reason ?? "").trim().slice(0, 200);
        return this.market.withLock(`listing:${id}`, async () => {
            const row = this.market.getRow(id);
            if (!["active", "awaiting_payment"].includes(row.status)) throw new MarketError("Only active listings and sales waiting for payment can be removed.");
            this.endListing(row, why);
            this.log(actor, "remove_listing", { targetUserId: row.seller_id, listingId: row.id, detail: why || row.title });
            return this.presentListing(this.market.getRow(id));
        });
    }

    /**
     * Refund the buyer of a finished sale. Fbay never holds digipogs, so the refund is paid by the
     * admin, either from their own account or from the tax pool (with the pool's PIN). Enough is sent
     * that the buyer receives the full amount after Formbar's 10% transfer tax.
     * @param {import("./market").Actor} actor
     * @param {number} listingId
     * @param {Object} input
     * @param {number} [input.amount] - What the buyer should receive. Defaults to what they paid.
     * @param {"self"|"pool"} [input.source]
     * @param {string} input.pin - The admin's PIN, or the pool's PIN when paying from the pool.
     * @param {string} [input.reason]
     * @returns {Promise<Object>}
     */
    async refundListing(actor, listingId, input) {
        const id = int(listingId, "Listing ID", 1);
        const pin = pinValue(input.pin);
        const source = input.source === "pool" ? "pool" : "self";
        const why = String(input.reason ?? "").trim().slice(0, 200);
        return this.market.withLock(`listing:${id}`, async () => {
            const row = this.market.getRow(id);
            if (!["sold", "traded"].includes(row.status) || !(row.final_price > 0)) throw new MarketError("Only sales that were paid for in digipogs can be refunded.");
            const amount = input.amount == null || input.amount === "" ? row.final_price : int(input.amount, "Refund", 1, row.final_price);
            const send = grossUp(amount);
            if (source === "self") {
                const balance = await this.formbar.balance(actor.auth, actor.id);
                if (balance < send) throw new MarketError(`This refund costs ${send} digipogs (including Formbar's 10% transfer tax) but you only have ${balance}.`);
            } else if (!this.market.taxPoolId) {
                throw new MarketError("No tax pool is set up (FBAY_TAX_POOL_ID).", 503);
            }
            const exchangeId = await this.formbar.transfer({
                auth: actor.auth,
                fromId: source === "pool" ? this.market.taxPoolId : actor.id,
                fromType: source === "pool" ? "pool" : "user",
                pin,
                toId: row.winner_id,
                offer: { 0: send },
                reason: `Fbay: refund for ${row.title}`,
            });
            const t = now();
            this.db
                .prepare("UPDATE listings SET status = 'refunded', refunded_amount = ?, refunded_by = ?, refunded_at = ?, updated_at = ? WHERE id = ?")
                .run(amount, actor.id, t, t, row.id);
            const reasonText = why ? ` Reason: ${why}` : "";
            this.market.notify(row.winner_id, "refund", `You were refunded ${amount} digipogs for ${row.title}.${reasonText}`, row.id);
            this.market.notify(row.seller_id, "refund", `An Fbay admin refunded the buyer of ${row.title}.${reasonText}`, row.id);
            this.log(actor, "refund", {
                targetUserId: row.winner_id,
                listingId: row.id,
                amount,
                detail: `${source === "pool" ? `From pool #${this.market.taxPoolId}` : "From admin's account"}, sent ${send}, exchange ${exchangeId ?? "?"}${why ? `. ${why}` : ""}`,
            });
            emitMarket(row.id, "refunded");
            return { ...this.presentListing(this.market.getRow(id)), sent: send };
        });
    }

    /**
     * Ban a user from Fbay. They are signed out and can't sign back in. Their active listings are
     * removed (items returned to them), their pending offers are withdrawn (items returned), their
     * bids on running auctions are dropped, and any sale they won but haven't paid is called off.
     * @param {import("./market").Actor} actor
     * @param {number} userId
     * @param {string} [reason]
     * @returns {Promise<{removedListings: number, withdrawnOffers: number}>}
     */
    async ban(actor, userId, reason) {
        const id = int(userId, "User ID", 1);
        const why = String(reason ?? "").trim().slice(0, 200);
        if (id === actor.id) throw new MarketError("You can't ban yourself.");
        if (id === this.formbar.escrowId) throw new MarketError("The escrow account can't be banned.");
        if (this.banOf(id)) throw new MarketError("That user is already banned.");
        // Check the user's current Formbar level too, in case a teacher hasn't used Fbay yet.
        try {
            const user = await this.formbar.getUser(actor.auth, id);
            this.market.rememberUser(user.id, user.displayName);
            this.rememberPermissions(user.id, user.permissions);
        } catch (err) {
            if (err.status === 404) throw new MarketError(`There is no Formbar user #${id}.`, 404);
        }
        if (this.isAdmin(id)) throw new MarketError("Admins and teachers can't be banned.", 403);

        this.db.prepare("INSERT INTO bans (user_id, reason, banned_by, created_at) VALUES (?, ?, ?, ?)").run(id, why, actor.id, now());
        this.db.prepare("DELETE FROM cart_items WHERE user_id = ?").run(id);
        this.db.prepare("DELETE FROM watchlist WHERE user_id = ?").run(id);

        const banText = `The seller was banned from Fbay${why ? ` (${why})` : ""}.`;
        let removedListings = 0;
        const selling = this.db.prepare("SELECT id FROM listings WHERE seller_id = ? AND status = 'active'").all(id);
        for (const { id: listingId } of selling) {
            await this.market.withLock(`listing:${listingId}`, async () => {
                const row = this.market.getRow(listingId);
                if (row.status !== "active") return;
                this.endListing(row, banText);
                removedListings += 1;
            });
        }

        const owing = this.db.prepare("SELECT id FROM listings WHERE winner_id = ? AND status = 'awaiting_payment'").all(id);
        for (const { id: listingId } of owing) {
            await this.market.withLock(`listing:${listingId}`, async () => {
                const row = this.market.getRow(listingId);
                if (row.status !== "awaiting_payment" || row.winner_id !== id) return;
                this.endListing(row, "The buyer was banned from Fbay.");
            });
        }

        let withdrawnOffers = 0;
        const offers = this.db.prepare("SELECT id, listing_id FROM offers WHERE buyer_id = ? AND status = 'pending'").all(id);
        for (const o of offers) {
            await this.market.withLock(`listing:${o.listing_id}`, async () => {
                const offer = this.db.prepare("SELECT * FROM offers WHERE id = ?").get(o.id);
                if (offer.status !== "pending") return;
                this.market.closeOffer(this.market.getRow(o.listing_id), offer, "withdrawn", "");
                withdrawnOffers += 1;
                emitMarket(o.listing_id, "offer");
            });
        }

        const auctions = this.db.prepare("SELECT DISTINCT listing_id FROM bids WHERE bidder_id = ?").all(id);
        for (const { listing_id: listingId } of auctions) {
            await this.market.withLock(`listing:${listingId}`, async () => {
                const row = this.market.getRow(listingId);
                if (row.status !== "active") return;
                this.db.prepare("DELETE FROM bids WHERE listing_id = ? AND bidder_id = ?").run(listingId, id);
                const top = this.db.prepare("SELECT bidder_id, amount FROM bids WHERE listing_id = ? ORDER BY amount DESC, id ASC LIMIT 1").get(listingId);
                const left = this.db.prepare("SELECT COUNT(*) AS n FROM bids WHERE listing_id = ?").get(listingId).n;
                this.db
                    .prepare("UPDATE listings SET current_bid = ?, high_bidder_id = ?, bid_count = ?, updated_at = ? WHERE id = ?")
                    .run(top?.amount ?? null, top?.bidder_id ?? null, left, now(), listingId);
                emitMarket(listingId, "bid");
            });
        }

        this.log(actor, "ban", { targetUserId: id, detail: why });
        return { removedListings, withdrawnOffers };
    }

    /**
     * @param {import("./market").Actor} actor
     * @param {number} userId
     */
    unban(actor, userId) {
        const id = int(userId, "User ID", 1);
        if (!this.banOf(id)) throw new MarketError("That user isn't banned.");
        this.db.prepare("DELETE FROM bans WHERE user_id = ?").run(id);
        this.log(actor, "unban", { targetUserId: id });
    }
}

module.exports = { Admin, grossUp, TEACHER_PERMISSIONS };
