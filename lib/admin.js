const { now } = require("./db");
const { emitMarket, bus } = require("./events");
const { MarketError } = require("./market");

/**
 * Fbay admin tools: topping up the tax pool, banning users, removing listings and refunding sales.
 *
 * Who is an admin: the user IDs in adminFormbarIds (config.js), who are the owners, plus anyone an
 * owner made an admin from the admin panel by their Formbar ID (the admins table). Only owners can
 * add or remove admins, and owners can't be removed. Teacher-level Formbar accounts (permission
 * level 4 or higher) are not admins, but they can't be banned.
 *
 * Every admin action is written to admin_actions (for totals) and to the searchable activity log.
 * This file also builds the dashboard metrics.
 */

/** admin_actions name -> [activity log action, summary] */
const ACTIVITY = {
    pool_deposit: ["admin.pool_contribution", (poolId) => `Contributed digipogs to pool #${poolId}`],
    remove_listing: ["admin.listing_removed", () => "Removed a listing"],
    refund: ["admin.refund", () => "Refunded a sale"],
    ban: ["admin.ban", () => "Banned a user"],
    unban: ["admin.unban", () => "Unbanned a user"],
    auto_ban: ["admin.auto_ban", () => "Banned a user for shill bidding (not paying for an auction they won)"],
    paid_unban: ["admin.paid_unban", () => "Lifted a shill bidding ban because the user paid for the auction they won"],
    formhire_ban: ["admin.formhire_ban", () => "Banned a user from Formhire"],
    formhire_remove_service: ["admin.formhire_remove_service", () => "Removed a Formhire service"],
    formhire_cancel_order: ["admin.formhire_cancel_order", () => "Cancelled a Formhire order"],
    formhire_close_request: ["admin.formhire_close_request", () => "Closed a Formhire request"],
    formhire_unban: ["admin.formhire_unban", () => "Unbanned a user from Formhire"],
    formhire_remove_file: ["admin.formhire_file_removed", () => "Removed a picture from Formhire"],
    formhire_auto_ban: ["admin.formhire_auto_ban", () => "Banned a user from Formhire until they pay what they owe"],
    formhire_paid_unban: ["admin.formhire_paid_unban", () => "Lifted a Formhire ban because the user paid what they owed"],
    announce: ["admin.announcement", () => "Sent an announcement"],
    banner: ["admin.banner", () => "Put up a scrolling banner"],
    end_banner: ["admin.banner_ended", () => "Took down the scrolling banner"],
    import: ["admin.import", () => "Imported Fbay data"],
    run: ["admin.run", () => "Did the Thing"],
    decline_refund: ["admin.refund_declined", () => "Declined a refund request"],
    restart_hunt: ["admin.code_hunt_restarted", () => "Restarted the code hunt"],
    approve_ad: ["admin.ad_approved", () => "Approved an ad"],
    decline_ad: ["admin.ad_declined", () => "Declined an ad"],
    stop_ad: ["admin.ad_stopped", () => "Stopped an ad"],
    tag_listing: ["admin.listing_tagged", () => "Changed a listing's tags"],
    appeal_accept: ["admin.appeal_accepted", () => "Accepted a ban appeal"],
    appeal_decline: ["admin.appeal_declined", () => "Declined a ban appeal"],
    grant_admin: ["admin.admin_granted", () => "Made a user an admin"],
    remove_admin: ["admin.admin_removed", () => "Took away a user's admin"],
};

const ANNOUNCEMENT_MAX = 500;
const BANNER_MAX = 200;
/** How long a scrolling banner can stay up: from 1 minute to 30 days. */
const BANNER_MIN_MINUTES = 1;
const BANNER_MAX_MINUTES = 30 * 24 * 60;
const REFUND_REASON_MAX = 500;

const TEACHER_PERMISSIONS = 4;
/** How long a shill bidder has, once banned, to pay for what they won. */
const SHILL_PAY_MS = 7 * 24 * 60 * 60 * 1000;
/** Fbay itself, as the actor of the bans it gives out on its own. */
const SYSTEM_ACTOR = { id: 0, displayName: "Fbay" };
/** Longest ban an admin can give that still ends by itself: a year. */
const MAX_BAN_HOURS = 365 * 24;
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
    constructor({ market, formbar, adminIds = [] }) {
        this.market = market;
        this.formbar = formbar;
        this.db = market.db;
        this.adminIds = new Set(adminIds.map(Number).filter((n) => Number.isInteger(n) && n > 0));
        /**
         * Called with (userId, reason) when someone is banned from Formhire, or from Fbay (which
         * keeps them off Formhire too): Formhire undoes what they have going there.
         * @type {Array<(userId: number, reason: string) => void>}
         */
        this.formhireBanHooks = [];
    }

    /**
     * @param {number} userId
     * @returns {boolean}
     */
    isAdmin(userId) {
        const id = Number(userId);
        if (this.adminIds.has(id)) return true;
        return Boolean(this.db.prepare("SELECT 1 FROM admins WHERE user_id = ?").get(id));
    }

    /**
     * Owners are the admins listed in config.js. Only they can add or remove admins.
     * @param {number} userId
     * @returns {boolean}
     */
    isOwner(userId) {
        return this.adminIds.has(Number(userId));
    }

    /** Every admin's Formbar ID: the owners from config.js, then the ones added on the admin panel. */
    allAdminIds() {
        const added = this.db.prepare("SELECT user_id FROM admins ORDER BY created_at").all().map((r) => Number(r.user_id));
        return [...new Set([...this.adminIds, ...added])];
    }

    /**
     * Everyone who can open the admin panel, for the Users tab.
     * @returns {Array<{id: number, displayName: string, owner: boolean, grantedBy: Object|null, grantedAt: string|null}>}
     */
    adminList() {
        const added = new Map(this.db.prepare("SELECT user_id, granted_by, created_at FROM admins").all().map((r) => [Number(r.user_id), r]));
        return this.allAdminIds().map((id) => {
            const row = this.isOwner(id) ? null : added.get(id);
            return {
                id,
                displayName: this.market.userName(id),
                owner: this.isOwner(id),
                grantedBy: row ? this.bannerOf(Number(row.granted_by)) : null,
                grantedAt: row?.created_at ?? null,
            };
        });
    }

    /**
     * Make someone an admin by their Formbar user ID. They don't need to have used Fbay yet.
     * @param {import("./market").Actor} actor - Must be an owner.
     * @param {number} userId
     */
    grantAdmin(actor, userId) {
        if (!this.isOwner(actor.id)) throw new MarketError("Only Fbay's owners (the admins listed in config.js) can add admins.");
        const id = int(userId, "Formbar user ID", 1);
        if (id === this.formbar.escrowId) throw new MarketError("That's Fbay's escrow account. It can't be an admin.");
        if (this.isAdmin(id)) throw new MarketError(`${this.market.userName(id)} is already an admin.`);
        if (this.banOf(id)) throw new MarketError("That user is banned. Unban them first.");
        this.db.prepare("INSERT INTO admins (user_id, granted_by, created_at) VALUES (?, ?, ?)").run(id, actor.id, now());
        this.log(actor, "grant_admin", { targetUserId: id, detail: `#${id}` });
        this.market.notify(id, "admin_granted", `${actor.displayName} made you an Fbay admin. The Admin panel is in your menu.`);
        return { id, displayName: this.market.userName(id) };
    }

    /**
     * Take away admin from someone an owner added. Owners (config.js) can't be removed here.
     * @param {import("./market").Actor} actor - Must be an owner.
     * @param {number} userId
     */
    removeAdmin(actor, userId) {
        if (!this.isOwner(actor.id)) throw new MarketError("Only Fbay's owners (the admins listed in config.js) can remove admins.");
        const id = int(userId, "Formbar user ID", 1);
        if (this.isOwner(id)) throw new MarketError("That admin is an owner, listed in config.js. Remove them there instead.");
        if (!this.db.prepare("SELECT 1 FROM admins WHERE user_id = ?").get(id)) throw new MarketError("That user isn't an admin.");
        this.db.prepare("DELETE FROM admins WHERE user_id = ?").run(id);
        this.log(actor, "remove_admin", { targetUserId: id, detail: `#${id}` });
        this.market.notify(id, "admin_removed", "You're no longer an Fbay admin.");
        return { ok: true };
    }

    /**
     * Admins and teacher-level Formbar accounts can't be banned.
     * @param {number} userId
     * @param {number} [permissions] - Formbar permission level. Falls back to the last one seen.
     * @returns {boolean}
     */
    isProtected(userId, permissions) {
        if (this.isAdmin(userId)) return true;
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
     * @returns {{reason: string, createdAt: string, expiresAt: string|null}|null}
     */
    banOf(userId) {
        this.liftExpiredBans();
        const row = this.db.prepare("SELECT reason, created_at, expires_at, until_paid FROM bans WHERE user_id = ?").get(userId);
        return row ? { reason: row.reason, createdAt: row.created_at, expiresAt: row.expires_at ?? null, untilPaid: Boolean(row.until_paid) } : null;
    }

    /**
     * Auctions a shill bidder won and can still pay for: held for them for a week after the ban
     * (SHILL_PAY_MS), and paying lifts the ban (liftPaidBan).
     * @param {number} userId
     * @returns {Array<{id: number, title: string, price: number, payBy: string}>}
     */
    shillOwed(userId) {
        return this.db
            .prepare(
                `SELECT l.id, l.title, l.final_price, l.pay_by FROM listings l
                 JOIN auto_ratings a ON a.kind = 'shill' AND a.ref_id = l.id
                 WHERE l.winner_id = ? AND l.status = 'awaiting_payment' AND l.pay_by > ? ORDER BY l.pay_by`
            )
            .all(userId, now())
            .map((r) => ({ id: r.id, title: r.title, price: r.final_price, payBy: r.pay_by }));
    }

    /**
     * A shill bidder paid for what they won. Once nothing is left to pay, their ban lifts.
     * @param {number} userId
     * @returns {boolean} Whether the ban was lifted.
     */
    liftPaidBan(userId) {
        const row = this.db.prepare("SELECT until_paid FROM bans WHERE user_id = ?").get(userId);
        if (!row?.until_paid || this.shillOwed(userId).length) return false;
        this.db.prepare("DELETE FROM bans WHERE user_id = ? AND until_paid = 1").run(userId);
        this.log(SYSTEM_ACTOR, "paid_unban", { targetUserId: userId });
        this.market.notify(userId, "unbanned", "You paid for what you won, so your Fbay ban is lifted. Welcome back!");
        return true;
    }

    /**
     * A ban from Formhire only (an Fbay ban keeps people off both).
     * @param {number} userId
     * untilPaid: the ban for not paying, which lifts by itself once they've paid what they owe.
     * @returns {{reason: string, createdAt: string, expiresAt: string|null, untilPaid: boolean, by: {id: number, displayName: string}}|null}
     */
    formhireBanOf(userId) {
        this.liftExpiredBans();
        const row = this.db.prepare("SELECT * FROM formhire_bans WHERE user_id = ?").get(userId);
        return row ? { reason: row.reason, createdAt: row.created_at, expiresAt: row.expires_at ?? null, untilPaid: Boolean(row.until_paid), by: this.bannerOf(row.banned_by) } : null;
    }

    /** @param {number} id - Who gave a ban: an admin, or 0 for Fbay itself. */
    bannerOf(id) {
        return { id, displayName: id === SYSTEM_ACTOR.id ? SYSTEM_ACTOR.displayName : this.market.userName(id) };
    }

    /** Remove bans whose time is up, such as the 2-hour ban the word filter gives. */
    liftExpiredBans() {
        this.db.prepare("DELETE FROM bans WHERE expires_at IS NOT NULL AND expires_at <= ?").run(now());
        this.db.prepare("DELETE FROM formhire_bans WHERE expires_at IS NOT NULL AND expires_at <= ?").run(now());
    }

    /**
     * @param {import("./market").Actor} actor
     * @param {string} action
     * @param {Object} [details]
     */
    /**
     * Send a pop-up announcement to everyone on Fbay. People with Fbay open see it at once; others
     * see it the next time they open Fbay (within a week).
     * @param {{id: number, displayName: string}} actor
     * @param {unknown} message
     * @returns {{id: number, message: string, from: {id: number, displayName: string}, createdAt: string}}
     */
    announce(actor, message) {
        const text = String(message ?? "").replace(/\r\n?/g, "\n").trim();
        if (!text) throw new MarketError("Type an announcement first.");
        if (text.length > ANNOUNCEMENT_MAX) throw new MarketError(`Announcements can be ${ANNOUNCEMENT_MAX} characters at most.`);
        const createdAt = now();
        const id = Number(this.db.prepare("INSERT INTO announcements (admin_id, admin_name, message, created_at) VALUES (?, ?, ?, ?)").run(actor.id, actor.displayName, text, createdAt).lastInsertRowid);
        this.log(actor, "announce", { detail: text });
        const announcement = { id, message: text, from: { id: actor.id, displayName: actor.displayName }, createdAt };
        bus.emit("market", { type: "announcement", ...announcement });
        return announcement;
    }

    /**
     * Put a scrolling text banner across the top of every Fbay page for a set time. It replaces any
     * banner already up. Everyone's open pages show it at once and drop it when its time is up.
     * @param {{id: number, displayName: string}} actor
     * @param {unknown} message
     * @param {unknown} minutes - How long it stays up.
     * @returns {{id: number, message: string, from: {id: number, displayName: string}, createdAt: string, endsAt: string}}
     */
    postBanner(actor, message, minutes) {
        const text = String(message ?? "").replace(/\s+/g, " ").trim();
        if (!text) throw new MarketError("Type the banner's text first.");
        if (text.length > BANNER_MAX) throw new MarketError(`Banners can be ${BANNER_MAX} characters at most.`);
        const mins = int(minutes, "How long it lasts (in minutes)", BANNER_MIN_MINUTES, BANNER_MAX_MINUTES);
        const createdAt = now();
        const endsAt = new Date(Date.now() + mins * 60_000).toISOString();
        // Only one banner at a time: a new one takes the old one's place.
        this.db.prepare("UPDATE banners SET ended_at = ? WHERE ended_at IS NULL AND ends_at > ?").run(createdAt, createdAt);
        this.db.prepare("INSERT INTO banners (admin_id, admin_name, message, created_at, ends_at) VALUES (?, ?, ?, ?, ?)").run(actor.id, actor.displayName, text, createdAt, endsAt);
        this.log(actor, "banner", { detail: `${text} (${mins} min)` });
        const banner = this.currentBanner();
        bus.emit("market", { type: "banner", banner });
        return banner;
    }

    /**
     * Take the scrolling banner down before its time is up.
     * @param {{id: number, displayName: string}} actor
     * @returns {{ok: true}}
     */
    endBanner(actor) {
        const banner = this.currentBanner();
        if (!banner) throw new MarketError("There's no banner up right now.", 404);
        this.db.prepare("UPDATE banners SET ended_at = ? WHERE id = ?").run(now(), banner.id);
        this.log(actor, "end_banner", { detail: banner.message });
        bus.emit("market", { type: "banner", banner: null });
        return { ok: true };
    }

    /**
     * The scrolling banner up right now, or null.
     * @returns {{id: number, message: string, from: {id: number, displayName: string}, createdAt: string, endsAt: string}|null}
     */
    currentBanner() {
        const r = this.db
            .prepare("SELECT id, admin_id, admin_name, message, created_at, ends_at FROM banners WHERE ended_at IS NULL AND ends_at > ? ORDER BY id DESC LIMIT 1")
            .get(now());
        return r ? { id: Number(r.id), message: r.message, from: { id: Number(r.admin_id), displayName: r.admin_name }, createdAt: r.created_at, endsAt: r.ends_at } : null;
    }

    /**
     * A buyer asks the Fbay admins for their digipogs back on something they bought. Every admin
     * is notified, and the request waits in the admin panel's Refund Requests tab. Approving it
     * means sending the refund (refundListing); an admin can also decline it. One request per sale.
     * @param {{id: number, displayName: string}} actor
     * @param {number} listingId
     * @param {unknown} reason
     * @returns {Object} The request, as refundRequestFor returns it.
     */
    requestRefund(actor, listingId, reason) {
        const why = String(reason ?? "").replace(/\r\n?/g, "\n").trim();
        if (!why) throw new MarketError("Tell the admins why you want a refund.");
        if (why.length > REFUND_REASON_MAX) throw new MarketError(`Keep it to ${REFUND_REASON_MAX} characters.`);
        const row = this.market.getRow(listingId);
        if (row.winner_id !== actor.id) throw new MarketError("Only the buyer can ask for a refund.", 403);
        if (!["sold", "traded"].includes(row.status) || !(row.final_price > 0)) throw new MarketError("Only purchases paid for in digipogs can be refunded.");
        const existing = this.refundRequestFor(row.id);
        if (existing) {
            throw new MarketError(existing.status === "declined" ? "An admin already said no to a refund for this." : "You already asked for a refund on this.", 409);
        }
        this.db.prepare("INSERT INTO refund_requests (listing_id, buyer_id, reason, created_at) VALUES (?, ?, ?, ?)").run(row.id, actor.id, why, now());
        for (const adminId of this.allAdminIds()) {
            if (adminId !== actor.id) this.market.notify(adminId, "refund_request", `${actor.displayName} asked for a refund on ${row.title}.`, row.id);
        }
        return this.refundRequestFor(row.id);
    }

    /**
     * The refund request on a listing, if there is one.
     * @param {number} listingId
     * @returns {{id: number, status: "pending"|"approved"|"declined", reason: string, response: string, createdAt: string, resolvedAt: string|null}|null}
     */
    refundRequestFor(listingId) {
        const r = this.db.prepare("SELECT * FROM refund_requests WHERE listing_id = ?").get(listingId);
        return r ? { id: Number(r.id), status: r.status, reason: r.reason, response: r.response, createdAt: r.created_at, resolvedAt: r.resolved_at ?? null } : null;
    }

    /**
     * Refund requests for the admin panel, newest first, with their listings.
     * @param {{status?: string}} q - "pending" (default) or "all".
     */
    refundRequests(q = {}) {
        const all = q.status === "all";
        const rows = this.db
            .prepare(`SELECT * FROM refund_requests ${all ? "" : "WHERE status = 'pending'"} ORDER BY id DESC LIMIT 200`)
            .all();
        const pending = this.db.prepare("SELECT COUNT(*) AS n FROM refund_requests WHERE status = 'pending'").get().n;
        return {
            pending: Number(pending),
            requests: rows.map((r) => ({
                ...this.refundRequestFor(r.listing_id),
                resolvedBy: r.resolved_by ? { id: Number(r.resolved_by), displayName: this.market.userName(r.resolved_by) } : null,
                listing: this.presentListing(this.market.getRow(r.listing_id)),
            })),
        };
    }

    /**
     * Say no to a refund request. The buyer is told, with the admin's reason if they gave one.
     * @param {{id: number, displayName: string}} actor
     * @param {number} requestId
     * @param {unknown} response
     */
    declineRefund(actor, requestId, response) {
        const id = int(requestId, "Request ID", 1);
        const why = String(response ?? "").trim().slice(0, 200);
        const r = this.db.prepare("SELECT * FROM refund_requests WHERE id = ?").get(id);
        if (!r) throw new MarketError("Refund request not found.", 404);
        if (r.status !== "pending") throw new MarketError("This request was already handled.", 409);
        this.db.prepare("UPDATE refund_requests SET status = 'declined', response = ?, resolved_by = ?, resolved_at = ? WHERE id = ?").run(why, actor.id, now(), id);
        const row = this.market.getRow(r.listing_id);
        this.market.notify(r.buyer_id, "refund_declined", `An Fbay admin declined your refund request for ${row.title}.${why ? ` Reason: ${why}` : ""}`, row.id);
        this.log(actor, "decline_refund", { targetUserId: r.buyer_id, listingId: row.id, detail: why || row.title });
        return this.refundRequestFor(row.id);
    }

    /**
     * Do the Thing: the run-cycle character runs across the screen of everyone who has Fbay open.
     * @param {{id: number, displayName: string}} actor
     */
    doTheThing(actor) {
        this.log(actor, "run");
        bus.emit("market", { type: "run" });
        return { ok: true };
    }

    /**
     * Add the listings (and everything else) from an Fbay data file that this server doesn't have.
     * Nothing already here is deleted or changed.
     * @param {{id: number, displayName: string}} actor
     * @param {unknown} data
     * @returns {Record<string, {added: number, skipped: number}>}
     */
    importData(actor, data) {
        // A data file can add rows to any table, the admins table included, so only owners may use it.
        if (!this.isOwner(actor.id)) throw new MarketError("Only Fbay's owners (the admins listed in config.js) can add data from a file.", 403);
        const { importData } = require("./snapshot");
        const result = importData(this.db, data);
        const added = Object.entries(result)
            .filter(([, c]) => c.added)
            .map(([table, c]) => `${c.added} ${table}`)
            .join(", ");
        this.log(actor, "import", { detail: added ? `Added ${added}` : "Nothing new to add" });
        bus.emit("market", { type: "listing", listingId: 0, kind: "import" });
        return result;
    }

    /**
     * Announcements from the last week, newest first.
     * @param {number} [limit]
     */
    recentAnnouncements(limit = 5) {
        const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
        return this.db
            .prepare("SELECT id, admin_id, admin_name, message, created_at FROM announcements WHERE created_at >= ? ORDER BY id DESC LIMIT ?")
            .all(since, limit)
            .map((r) => ({ id: Number(r.id), message: r.message, from: { id: Number(r.admin_id), displayName: r.admin_name }, createdAt: r.created_at }));
    }

    log(actor, action, { targetUserId = null, listingId = null, amount = null, detail = "" } = {}) {
        this.db
            .prepare("INSERT INTO admin_actions (admin_id, action, target_user_id, listing_id, amount, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .run(actor.id, action, targetUserId, listingId, amount, String(detail).slice(0, 300), now());
        const [name, summary] = ACTIVITY[action];
        recordActivity(this.db, {
            actorId: actor.id,
            actorName: actor.displayName,
            action: name,
            summary: summary(this.market.taxPoolId),
            details: { targetUserId, listingId, amount, ...(action === "pool_deposit" ? { poolId: this.market.taxPoolId } : {}) },
        });
    }

    /**
     * Numbers and recent history for the admin panel's front page.
     * @returns {Object}
     */
    overview() {
        const count = (sql, ...params) => this.db.prepare(sql).get(...params).n;
        this.liftExpiredBans();
        const actions = this.db
            .prepare("SELECT * FROM admin_actions ORDER BY id DESC LIMIT 50")
            .all()
            .map((a) => ({
                id: a.id,
                action: a.action,
                admin: { id: a.admin_id, displayName: a.admin_id === SYSTEM_ACTOR.id ? SYSTEM_ACTOR.displayName : this.market.userName(a.admin_id) },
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
        this.liftExpiredBans();
        const search = String(q.search || "").trim().slice(0, 100);
        const params = [];
        let where = "";
        if (search) {
            where = "WHERE u.display_name LIKE ? OR u.id = ?";
            params.push(`%${search}%`, /^\d+$/.test(search) ? Number(search) : -1);
        }
        const rows = this.db
            .prepare(
                `SELECT u.id, u.display_name, u.permissions, b.reason AS ban_reason, b.created_at AS banned_at, b.banned_by, b.expires_at AS ban_expires_at,
                    (SELECT COUNT(*) FROM listings l WHERE l.seller_id = u.id AND l.status = 'active') AS active_listings
                 FROM users u LEFT JOIN bans b ON b.user_id = u.id ${where}
                 ORDER BY u.display_name COLLATE NOCASE LIMIT 100`
            )
            .all(...params);
        const shape = (r) => ({
            id: r.id,
            displayName: r.display_name ?? this.market.userName(r.id),
            isAdmin: this.isAdmin(r.id),
            isOwner: this.isOwner(r.id),
            isProtected: this.isProtected(r.id, r.permissions),
            isEscrow: r.id === this.formbar.escrowId,
            activeListings: r.active_listings ?? 0,
            ban: r.banned_at
                ? {
                      reason: r.ban_reason,
                      createdAt: r.banned_at,
                      expiresAt: r.ban_expires_at ?? null,
                      by: this.bannerOf(r.banned_by),
                  }
                : null,
            formhireBan: this.formhireBanOf(r.id),
        });
        // Everyone banned from Fbay, or from Formhire only.
        const banned = this.db
            .prepare(
                `SELECT x.id, u.display_name, u.permissions, b.reason AS ban_reason, b.created_at AS banned_at, b.banned_by, b.expires_at AS ban_expires_at, 0 AS active_listings
                 FROM (SELECT user_id AS id, created_at FROM bans UNION SELECT user_id, created_at FROM formhire_bans) x
                 LEFT JOIN users u ON u.id = x.id LEFT JOIN bans b ON b.user_id = x.id
                 GROUP BY x.id ORDER BY MAX(x.created_at) DESC`
            )
            .all();
        return { users: rows.map(shape), banned: banned.map(shape), admins: this.adminList() };
    }

    /**
     * Put digipogs from the admin's own Formbar account into the Fbay tax pool.
     * @param {import("./market").Actor} actor
     * @param {Object} input
     * @param {number} input.amount
     * @param {string} input.pin
     * @returns {Promise<{amount: number, poolReceives: number, poolId: number, exchangeId: number|null}>}
     */
    async addToPool(actor, input) {
        const poolId = this.market.taxPoolId;
        if (!poolId) throw new MarketError("No tax pool is set up (poolId in config.js).", 503);
        const amount = int(input.amount, "Amount", 1, 1_000_000);
        const pin = pinValue(input.pin);
        const balance = await this.formbar.balance(actor.auth, actor.id);
        if (balance < amount) throw new MarketError(`You need ${amount} digipogs but only have ${balance}.`);
        const exchangeId = await this.formbar.transferToPool({
            auth: actor.auth,
            fromId: actor.id,
            pin,
            poolId,
            amount,
            reason: `Fbay admin contribution to pool #${poolId}`,
        });
        const poolReceives = Math.floor(amount * 0.9) > 1 ? Math.floor(amount * 0.9) : 1;
        this.log(actor, "pool_deposit", { amount, detail: `Pool #${poolId}, Formbar exchange ${exchangeId ?? "?"}` });
        return { amount, poolReceives, poolId, exchangeId };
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
                throw new MarketError("No tax pool is set up (poolId in config.js).", 503);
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
                .prepare("UPDATE listings SET status = 'refunded', refunded_amount = ?, refunded_by = ?, refunded_at = ? WHERE id = ?")
                .run(amount, actor.id, t, row.id);
            this.db
                .prepare("UPDATE refund_requests SET status = 'approved', resolved_by = ?, resolved_at = ? WHERE listing_id = ? AND status = 'pending'")
                .run(actor.id, t, row.id);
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
     * Ban a user from Fbay, for good or for a while. They are signed out and can't sign back in until it ends. Their active listings are
     * removed (items returned to them), their pending offers are withdrawn (items returned), their
     * bids on running auctions are dropped, and any sale they won but haven't paid is called off.
     * @param {import("./market").Actor} actor
     * @param {number} userId
     * @param {string} [reason]
     * @param {number|null} [hours] - How long the ban lasts. Leave out (or 0) for a permanent ban.
     * @returns {Promise<{removedListings: number, withdrawnOffers: number, expiresAt: string|null}>}
     */
    async ban(actor, userId, reason, hours = null) {
        const id = int(userId, "User ID", 1);
        const why = String(reason ?? "").trim().slice(0, 200);
        const banHours = hours == null || hours === "" || Number(hours) === 0 ? null : int(hours, "Ban length (hours)", 1, MAX_BAN_HOURS);
        if (id === actor.id) throw new MarketError("You can't ban yourself.");
        if (id === this.formbar.escrowId) throw new MarketError("The escrow account can't be banned.");
        // A ban that ends by itself can be replaced, to make it longer, shorter or permanent.
        if (this.banOf(id) && !this.banOf(id).expiresAt) throw new MarketError("That user is already banned.");
        // Check the user's current Formbar level too, in case a teacher hasn't used Fbay yet.
        try {
            const user = await this.formbar.getUser(actor.auth, id);
            this.market.rememberUser(user.id, user.displayName);
            this.rememberPermissions(user.id, user.permissions);
        } catch (err) {
            if (err.status === 404) throw new MarketError(`There is no Formbar user #${id}.`, 404);
        }
        if (this.isProtected(id)) throw new MarketError("Admins and teachers can't be banned.", 403);

        const expiresAt = banHours ? new Date(Date.now() + banHours * 3600 * 1000).toISOString() : null;
        const result = await this.applyBan(id, why, actor.id, expiresAt);
        const length = banHours ? `For ${banHours} hour${banHours === 1 ? "" : "s"}` : "Permanent";
        this.log(actor, "ban", { targetUserId: id, detail: why ? `${length}: ${why}` : length });
        return { ...result, expiresAt };
    }

    /**
     * Ban a user and undo what they have going on Fbay: see ban(). Replaces any ban they already have.
     * @param {number} id
     * @param {string} why
     * @param {number} bannedBy - The admin's ID, or 0 for Fbay itself.
     * @param {string|null} expiresAt - When the ban ends by itself, or null to last until unbanned.
     * @param {boolean} [untilPaid]
     * @param {{keepCommitments?: boolean}} [opts] - For the short automatic ban someone can bring on
     *   themselves (by writing something inappropriate): what other people are counting on stays.
     *   Auctions of theirs that have bids keep running, their own bids stand, what they won still
     *   has to be paid for, and delivered Formhire work still has to be paid for. Otherwise the ban
     *   would be a way out of a bid or a payment with no unpaid rating.
     * @returns {Promise<{removedListings: number, withdrawnOffers: number}>}
     */
    async applyBan(id, why, bannedBy, expiresAt, untilPaid = false, { keepCommitments = false } = {}) {
        this.db
            .prepare("INSERT OR REPLACE INTO bans (user_id, reason, banned_by, created_at, expires_at, until_paid) VALUES (?, ?, ?, ?, ?, ?)")
            .run(id, why, bannedBy, now(), expiresAt, untilPaid ? 1 : 0);
        this.db.prepare("DELETE FROM cart_items WHERE user_id = ?").run(id);
        this.db.prepare("DELETE FROM watchlist WHERE user_id = ?").run(id);
        for (const hook of this.formhireBanHooks) hook(id, why, { keepCommitments });

        const banText = `The seller was banned from Fbay${why ? ` (${why})` : ""}.`;
        let removedListings = 0;
        const selling = this.db.prepare("SELECT id FROM listings WHERE seller_id = ? AND status = 'active'").all(id);
        for (const { id: listingId } of selling) {
            await this.market.withLock(`listing:${listingId}`, async () => {
                const row = this.market.getRow(listingId);
                if (row.status !== "active") return;
                if (keepCommitments && row.type === "auction" && row.bid_count > 0) return;
                this.endListing(row, banText);
                removedListings += 1;
            });
        }

        const owing = keepCommitments ? [] : this.db.prepare("SELECT id FROM listings WHERE winner_id = ? AND status = 'awaiting_payment'").all(id);
        for (const { id: listingId } of owing) {
            await this.market.withLock(`listing:${listingId}`, async () => {
                const row = this.market.getRow(listingId);
                if (row.status !== "awaiting_payment" || row.winner_id !== id) return;
                // A shill bidder's win stays held for them to pay for (see banUnpaidWinners).
                if (untilPaid && this.shillOwed(id).some((o) => o.id === row.id)) return;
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

        const auctions = keepCommitments ? [] : this.db.prepare("SELECT DISTINCT listing_id FROM bids WHERE bidder_id = ?").all(id);
        for (const { listing_id: listingId } of auctions) {
            await this.market.withLock(`listing:${listingId}`, async () => {
                const row = this.market.getRow(listingId);
                if (row.status !== "active") return;
                this.db.prepare("DELETE FROM bids WHERE listing_id = ? AND bidder_id = ?").run(listingId, id);
                this.db.prepare("DELETE FROM max_bids WHERE listing_id = ? AND bidder_id = ?").run(listingId, id);
                // Work the price out again from the max bids that are left.
                const standings = this.market.maxBids(listingId, row.high_bidder_id === id ? null : row.high_bidder_id);
                const left = this.db.prepare("SELECT COUNT(*) AS n FROM bids WHERE listing_id = ?").get(listingId).n;
                this.db
                    .prepare("UPDATE listings SET current_bid = ?, high_bidder_id = ?, bid_count = ?, updated_at = ? WHERE id = ?")
                    .run(this.market.priceFromMaxBids(row, standings), standings[0]?.bidderId ?? null, left, now(), listingId);
                emitMarket(listingId, "bid");
            });
        }

        return { removedListings, withdrawnOffers };
    }

    /**
     * Deal with auction winners whose time to pay has run out (shill bidding). Called on a timer.
     * - First time: a 1-star rating, and they're banned from Fbay. The item stays held for them for
     *   a week (SHILL_PAY_MS): they can pay for it from the sign-in page, and paying lifts the ban.
     * - If the week runs out: the sale is called off, the item goes back to the seller, and the ban
     *   stays until an admin accepts their appeal or unbans them.
     * Admins and teachers can't be banned, so for them the sale is just called off.
     * @returns {Promise<number>} How many users were banned.
     */
    async banUnpaidWinners() {
        const due = this.db
            .prepare("SELECT id FROM listings WHERE type = 'auction' AND status = 'awaiting_payment' AND pay_by <= ?")
            .all(now());
        let banned = 0;
        for (const { id: listingId } of due) {
            let row = null;
            let held = false;
            await this.market.withLock(`listing:${listingId}`, async () => {
                const r = this.market.getRow(listingId);
                if (r.status !== "awaiting_payment" || new Date(r.pay_by).getTime() > Date.now()) return;
                const winnerId = r.winner_id;
                const current = this.banOf(winnerId);
                const canBan = !this.isProtected(winnerId) && winnerId !== this.formbar.escrowId && !(current && !current.expiresAt && !current.untilPaid);
                const firstTime = !this.db.prepare("SELECT 1 FROM auto_ratings WHERE kind = 'shill' AND ref_id = ?").get(r.id);
                if (canBan && firstTime) {
                    // Hold the item for a week so they can still pay for it.
                    this.market.penalties.rate(winnerId, "shill", r.id, r.title);
                    const payBy = new Date(Date.now() + SHILL_PAY_MS).toISOString();
                    this.db.prepare("UPDATE listings SET pay_by = ?, updated_at = ? WHERE id = ?").run(payBy, now(), r.id);
                    this.market.notify(r.seller_id, "unpaid", `${this.market.userName(winnerId)} did not pay for ${r.title} in time and is banned for shill bidding. They have a week to pay for it. If they don't, the sale is canceled and the item comes back to you.`, r.id);
                    held = true;
                } else {
                    const late = firstTime ? `within ${this.market.paymentHours} hours` : "within a week of being banned";
                    this.market.markUnpaid(r, `You did not pay for ${r.title} ${late}, so the sale was canceled.`);
                    this.market.notify(r.seller_id, "unpaid", `${this.market.userName(winnerId)} did not pay for ${r.title} in time, so the sale was canceled. The item is on its way back to you.`, r.id);
                    if (!firstTime) this.db.prepare("UPDATE bans SET until_paid = 0 WHERE user_id = ? AND until_paid = 1").run(winnerId);
                }
                row = r;
            });
            if (!row || !held) continue;
            const winnerId = row.winner_id;
            if (this.banOf(winnerId)?.untilPaid) continue; // Already banned until they pay: the same ban covers this one.
            const why = `Shill bidding: won ${row.title} and didn't pay within ${this.market.paymentHours} hours.`.slice(0, 120);
            await this.applyBan(winnerId, why, SYSTEM_ACTOR.id, null, true);
            this.market.notify(winnerId, "banned", `You are banned from Fbay for shill bidding, because you won ${row.title} and did not pay for it in time. You have a week to pay for it: sign in to pay, and the ban lifts. After that, only an accepted appeal lifts it.`, row.id);
            this.log(SYSTEM_ACTOR, "auto_ban", { targetUserId: winnerId, listingId: row.id, detail: why });
            banned += 1;
        }
        return banned;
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

    /**
     * Ban a user from Formhire only, for good or for a while: the same as ban(), but they can still
     * use Fbay. Their services are paused, orders that haven't been delivered are cancelled, their
     * open requests are closed and their entries are taken back (see Formhire.undoForBan).
     * @param {import("./market").Actor} actor
     * @param {number} userId
     * @param {string} [reason]
     * @param {number|null} [hours] - How long the ban lasts. Leave out (or 0) for a permanent ban.
     * @returns {Promise<{expiresAt: string|null}>}
     */
    async banFromFormhire(actor, userId, reason, hours = null) {
        const id = int(userId, "User ID", 1);
        const why = String(reason ?? "").trim().slice(0, 200);
        const banHours = hours == null || hours === "" || Number(hours) === 0 ? null : int(hours, "Ban length (hours)", 1, MAX_BAN_HOURS);
        if (id === actor.id) throw new MarketError("You can't ban yourself.");
        if (id === this.formbar.escrowId) throw new MarketError("The escrow account can't be banned.");
        const current = this.formhireBanOf(id);
        if (current && !current.expiresAt && !current.untilPaid) throw new MarketError("That user is already banned from Formhire.");
        try {
            const user = await this.formbar.getUser(actor.auth, id);
            this.market.rememberUser(user.id, user.displayName);
            this.rememberPermissions(user.id, user.permissions);
        } catch (err) {
            if (err.status === 404) throw new MarketError(`There is no Formbar user #${id}.`, 404);
        }
        if (this.isProtected(id)) throw new MarketError("Admins and teachers can't be banned.", 403);
        const expiresAt = banHours ? new Date(Date.now() + banHours * 3600 * 1000).toISOString() : null;
        this.applyFormhireBan(id, why, actor.id, expiresAt);
        const length = banHours ? `For ${banHours} hour${banHours === 1 ? "" : "s"}` : "Permanent";
        this.log(actor, "formhire_ban", { targetUserId: id, detail: why ? `${length}: ${why}` : length });
        return { expiresAt };
    }

    /**
     * Store a Formhire ban (replacing any they have) and undo what they have going on Formhire.
     * @param {number} id
     * @param {string} why
     * @param {number} bannedBy - The admin's ID, or 0 for Fbay itself.
     * @param {string|null} expiresAt
     * @param {boolean} [untilPaid] - The ban for not paying: lifts once they've paid what they owe.
     */
    applyFormhireBan(id, why, bannedBy, expiresAt, untilPaid = false) {
        this.db
            .prepare("INSERT OR REPLACE INTO formhire_bans (user_id, reason, banned_by, created_at, expires_at, until_paid) VALUES (?, ?, ?, ?, ?, ?)")
            .run(id, why, bannedBy, now(), expiresAt, untilPaid ? 1 : 0);
        // The automatic ban for not paying keeps their other commitments (see applyBan).
        for (const hook of this.formhireBanHooks) hook(id, why, { keepCommitments: untilPaid });
    }

    /**
     * Not paying on Formhire: banned from it until they pay what they owe (see liftPaidFormhireBan),
     * or until an admin unbans them or accepts their appeal. Admins and teachers can't be banned,
     * and a permanent ban from an admin is left as it is.
     * @param {number} id
     * @param {string} why
     * @returns {boolean} Whether they're now banned until they pay.
     */
    autoBanFromFormhire(id, why) {
        const current = this.formhireBanOf(id);
        if (this.isProtected(id) || id === this.formbar.escrowId) return false;
        // Already banned until they pay: keep that ban (and any appeal of it) as it is.
        if (current?.untilPaid) return true;
        if (current && !current.expiresAt) return false;
        this.applyFormhireBan(id, why.slice(0, 200), SYSTEM_ACTOR.id, null, true);
        this.log(SYSTEM_ACTOR, "formhire_auto_ban", { targetUserId: id, detail: why });
        return true;
    }

    /**
     * Someone banned for not paying on Formhire has paid: once they owe nothing overdue, the ban lifts.
     * @param {number} id
     * @param {number} stillUnpaid - How many unpaid orders and requests they still have.
     * @returns {boolean} Whether the ban was lifted.
     */
    liftPaidFormhireBan(id, stillUnpaid) {
        if (stillUnpaid > 0 || !this.formhireBanOf(id)?.untilPaid) return false;
        this.db.prepare("DELETE FROM formhire_bans WHERE user_id = ? AND until_paid = 1").run(id);
        this.log(SYSTEM_ACTOR, "formhire_paid_unban", { targetUserId: id });
        return true;
    }

    /**
     * @param {import("./market").Actor} actor
     * @param {number} userId
     */
    unbanFromFormhire(actor, userId) {
        const id = int(userId, "User ID", 1);
        if (!this.formhireBanOf(id)) throw new MarketError("That user isn't banned from Formhire.");
        this.db.prepare("DELETE FROM formhire_bans WHERE user_id = ?").run(id);
        this.log(actor, "formhire_unban", { targetUserId: id });
    }
}

const VALID_RANGES = new Set([7, 30, 90, 365]);

/** Add a searchable audit event. Never pass credentials, PINs, tokens, or raw bodies. */
function recordActivity(db, { actorId, actorName, action, summary, details = {} }) {
    if (!Number.isSafeInteger(Number(actorId)) || !action || !summary) return;
    const safeDetails = {};
    for (const key of ["targetUserId", "listingId", "offerId", "payoutId", "listingCount", "rating", "amount", "poolId", "exchangeId", "status"]) {
        const value = details[key];
        if (value !== undefined && value !== null && String(value).length <= 80) safeDetails[key] = value;
    }
    db.prepare(`INSERT INTO activity_logs (actor_id, actor_name, action, summary, details_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`)
        .run(Number(actorId), String(actorName || `User #${actorId}`).slice(0, 100), String(action).slice(0, 80), String(summary).slice(0, 240), JSON.stringify(safeDetails), now());
}

function count(db, sql, params = []) {
    return Number(db.prepare(sql).get(...params)?.value) || 0;
}

/** Return marketplace metrics derived only from persisted Fbay records. */
function getAdminSummary(db, requestedRange = 30) {
    const range = VALID_RANGES.has(Number(requestedRange)) ? Number(requestedRange) : 30;
    const today = new Date();
    const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    const start = new Date(todayUtc - (range - 1) * 86_400_000);
    const since = start.toISOString();
    const todayIso = new Date(todayUtc).toISOString();

    const sold = db.prepare(`SELECT COUNT(*) AS sales, COALESCE(SUM(final_price - COALESCE(refunded_amount, 0)), 0) AS volume,
            COALESCE(AVG(final_price - COALESCE(refunded_amount, 0)), 0) AS average
        FROM listings WHERE (status = 'sold' OR (status = 'refunded' AND type != 'trade' AND refunded_amount < final_price)) AND updated_at >= ?`).get(since);

    const summary = {
        range,
        totals: {
            users: count(db, "SELECT COUNT(*) AS value FROM users"),
            listings: count(db, "SELECT COUNT(*) AS value FROM listings"),
            activeListings: count(db, "SELECT COUNT(*) AS value FROM listings WHERE status = 'active'"),
            auctions: count(db, "SELECT COUNT(*) AS value FROM listings WHERE type = 'auction' AND status = 'active'"),
            bids: count(db, "SELECT COUNT(*) AS value FROM bids"),
            offers: count(db, "SELECT COUNT(*) AS value FROM offers"),
        },
        period: {
            newListings: count(db, "SELECT COUNT(*) AS value FROM listings WHERE created_at >= ?", [since]),
            sales: Number(sold.sales) || 0,
            volume: Number(sold.volume) || 0,
            averageSale: Math.round(Number(sold.average) || 0),
            bids: count(db, "SELECT COUNT(*) AS value FROM bids WHERE created_at >= ?", [since]),
            offers: count(db, "SELECT COUNT(*) AS value FROM offers WHERE created_at >= ?", [since]),
        },
        today: {
            listings: count(db, "SELECT COUNT(*) AS value FROM listings WHERE created_at >= ?", [todayIso]),
            sales: count(db, "SELECT COUNT(*) AS value FROM listings WHERE (status = 'sold' OR (status = 'refunded' AND type != 'trade' AND refunded_amount < final_price)) AND updated_at >= ?", [todayIso]),
            bids: count(db, "SELECT COUNT(*) AS value FROM bids WHERE created_at >= ?", [todayIso]),
        },
    };

    const daily = new Map();
    const addRows = (sql, key) => {
        for (const row of db.prepare(sql).all(since)) {
            const bucket = daily.get(row.day) || { day: row.day, newListings: 0, sales: 0, volume: 0, bids: 0, offers: 0 };
            bucket[key] = Number(row.value) || 0;
            daily.set(row.day, bucket);
        }
    };
    addRows("SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS value FROM listings WHERE created_at >= ? GROUP BY day", "newListings");
    addRows("SELECT substr(updated_at, 1, 10) AS day, COUNT(*) AS value FROM listings WHERE (status = 'sold' OR (status = 'refunded' AND type != 'trade' AND refunded_amount < final_price)) AND updated_at >= ? GROUP BY day", "sales");
    addRows("SELECT substr(updated_at, 1, 10) AS day, COALESCE(SUM(final_price - COALESCE(refunded_amount, 0)), 0) AS value FROM listings WHERE (status = 'sold' OR (status = 'refunded' AND type != 'trade' AND refunded_amount < final_price)) AND updated_at >= ? GROUP BY day", "volume");
    addRows("SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS value FROM bids WHERE created_at >= ? GROUP BY day", "bids");
    addRows("SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS value FROM offers WHERE created_at >= ? GROUP BY day", "offers");

    summary.daily = [];
    for (let i = 0; i < range; i += 1) {
        const date = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()) + i * 86_400_000).toISOString().slice(0, 10);
        summary.daily.push(daily.get(date) || { day: date, newListings: 0, sales: 0, volume: 0, bids: 0, offers: 0 });
    }

    summary.topSpenders = db.prepare(`SELECT l.winner_id AS userId,
            COALESCE(u.display_name, 'User #' || l.winner_id) AS displayName,
            COUNT(*) AS purchases, SUM(l.final_price - COALESCE(l.refunded_amount, 0)) AS spent
        FROM listings l LEFT JOIN users u ON u.id = l.winner_id
        WHERE l.status IN ('sold', 'traded', 'refunded') AND l.final_price - COALESCE(l.refunded_amount, 0) > 0 AND l.updated_at >= ? AND l.winner_id IS NOT NULL
        GROUP BY l.winner_id ORDER BY spent DESC, purchases DESC LIMIT 10`).all(since).map((row) => ({
        userId: Number(row.userId),
        displayName: row.displayName,
        purchases: Number(row.purchases) || 0,
        spent: Number(row.spent) || 0,
    }));

    const daysWithData = range;
    summary.estimates = {
        dailyAverageVolume: Math.round(summary.period.volume / daysWithData),
        projected30DayVolume: Math.round((summary.period.volume / daysWithData) * 30),
        dailyAverageSales: Number((summary.period.sales / daysWithData).toFixed(2)),
        projected30DaySales: Math.round((summary.period.sales / daysWithData) * 30),
        basedOnDays: range,
    };
    return summary;
}

/** Search and paginate audit events. Search is parameterized and capped. */
function listActivity(db, { query = "", page = 1, pageSize = 25 } = {}) {
    const q = String(query).trim().slice(0, 100);
    const safePage = Math.max(1, Math.min(10_000, Number(page) || 1));
    const safePageSize = Math.max(10, Math.min(50, Number(pageSize) || 25));
    const where = q ? `WHERE instr(lower(actor_name), lower(?)) > 0
        OR instr(lower(action), lower(?)) > 0 OR instr(lower(summary), lower(?)) > 0
        OR instr(lower(details_json), lower(?)) > 0` : "";
    const params = q ? [q, q, q, q] : [];
    const total = count(db, `SELECT COUNT(*) AS value FROM activity_logs ${where}`, params);
    const rows = db.prepare(`SELECT id, actor_id AS actorId, actor_name AS actorName,
            action, summary, details_json AS detailsJson, created_at AS createdAt
        FROM activity_logs ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
        .all(...params, safePageSize, (safePage - 1) * safePageSize)
        .map((row) => ({
            id: Number(row.id),
            actorId: Number(row.actorId),
            actorName: row.actorName,
            action: row.action,
            summary: row.summary,
            details: JSON.parse(row.detailsJson || "{}"),
            createdAt: row.createdAt,
        }));
    return { rows, total, page: safePage, pageSize: safePageSize, pages: Math.ceil(total / safePageSize) };
}

module.exports = { Admin, grossUp, TEACHER_PERMISSIONS, getAdminSummary, listActivity, recordActivity };
