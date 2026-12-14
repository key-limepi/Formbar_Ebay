const { now } = require("./db");
const { MarketError } = require("./market");
const { grossUp } = require("./admin");

/**
 * Fbay ads: people pay digipogs for a number of impressions of a picture ad that links to a
 * yorktechapps.com site.
 *
 * - Slots: a banner across the top of pages, and an ad all the way down the left and the right
 *   side of the screen (only on screens wide enough to have room beside the page).
 * - An ad costs POGS_PER_IMPRESSION digipogs for each impression bought, paid in full when it's
 *   sent in, straight to the Formbar pool (Fbay never holds digipogs). It's then "pending", and
 *   approving it makes it "live" right away.
 * - If an admin declines an ad, its owner gets DECLINE_REFUND_PERCENT of what they paid back from
 *   the pool (the admin enters the pool's PIN; enough is sent to cover Formbar's 10% transfer tax).
 *   An ad its owner cancels isn't refunded.
 * - Ads sent in before that were paid in two halves: approving one of those makes it "approved",
 *   and its owner still pays the other half (pay()) to start it.
 * - Each time an ad is shown counts as one impression, but the same viewer seeing the same ad
 *   again within REPEAT_MS doesn't count again (so reloading can't drain someone's ad). When the
 *   impressions run out the ad is "finished".
 */

const AD_SLOTS = {
    banner: { label: "Banner", where: "across the top of every page", width: 728, height: 90 },
    left: { label: "Left side", where: "all the way down the left side of the screen", width: 160, height: 600 },
    right: { label: "Right side", where: "all the way down the right side of the screen", width: 160, height: 600 },
};
const POGS_PER_IMPRESSION = 10;
const MAX_IMPRESSIONS = 10000;
const TITLE_MAX = 60;
const MAX_WAITING_PER_USER = 5;
const REPEAT_MS = 5 * 60 * 1000;
const DECLINE_REFUND_PERCENT = 70;
const AD_STATUSES = ["pending", "approved", "live", "finished", "declined", "stopped", "canceled"];

/**
 * Check an ad's link: it must be an https link to yorktechapps.com or one of its subdomains.
 * "mygame.yorktechapps.com" on its own is fine too: https:// is added.
 * @param {unknown} value
 * @returns {string} The cleaned-up link.
 */
function checkAdUrl(value) {
    let raw = String(value ?? "").trim();
    if (raw && !/^[a-z][a-z0-9+.-]*:/i.test(raw)) raw = `https://${raw}`;
    let url;
    try {
        url = new URL(raw);
    } catch {
        throw new MarketError("Enter the full link, starting with https://");
    }
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password || !(host === "yorktechapps.com" || host.endsWith(".yorktechapps.com"))) {
        throw new MarketError("Ad links must go to a yorktechapps.com site, starting with https://");
    }
    return url.href;
}

/**
 * @param {*} value
 * @param {string} name
 * @param {number} min
 * @param {number} max
 */
function int(value, name, min, max) {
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

class Ads {
    /**
     * @param {Object} opts
     * @param {import("./market").Market} opts.market
     * @param {import("./formbar").FormbarClient} opts.formbar
     * @param {import("./admin").Admin} opts.admin
     * @param {{check: (userId: number, urls: string[]) => void, markUsed: (urls: string[]) => void}} opts.uploads
     */
    constructor({ market, formbar, admin, uploads }) {
        this.market = market;
        this.formbar = formbar;
        this.admin = admin;
        this.uploads = uploads;
        this.db = market.db;
        /** @type {Map<string, number>} "<viewer>|<ad>" -> when it last counted. */
        this.seen = new Map();
    }

    /** @param {number} id */
    row(id) {
        const row = this.db.prepare("SELECT * FROM ads WHERE id = ?").get(int(id, "Ad ID", 1, Number.MAX_SAFE_INTEGER));
        if (!row) throw new MarketError("Ad not found.", 404);
        return row;
    }

    /** An ad as the owner and admins see it. */
    present(row) {
        const price = Number(row.impressions) * POGS_PER_IMPRESSION;
        const paid = row.paid_at ? price : Number(row.deposit || 0);
        return {
            id: Number(row.id),
            slot: row.slot,
            title: row.title,
            url: row.url,
            image: row.image,
            impressions: Number(row.impressions),
            impressionsLeft: Number(row.impressions_left),
            clicks: Number(row.clicks),
            price,
            paid,
            due: price - paid,
            refunded: Number(row.refunded || 0),
            status: row.status,
            note: row.review_note || "",
            owner: { id: Number(row.owner_id), displayName: this.market.userName(row.owner_id) },
            createdAt: row.created_at,
            paidAt: row.paid_at ?? null,
        };
    }

    /**
     * Send an ad in: its owner pays for all of it now (PIN), and it waits for an admin.
     * @param {import("./market").Actor} actor
     * @param {{slot: string, title: string, url: string, image: string, impressions: number}} input
     * @param {string} pin
     */
    async create(actor, input, pin) {
        const slot = String(input.slot ?? "");
        if (!AD_SLOTS[slot]) throw new MarketError("Pick where the ad goes: banner, side top or side bottom.");
        const title = String(input.title ?? "").replace(/\s+/g, " ").trim();
        if (!title) throw new MarketError("Give your ad a short title (people who can't see the picture read this).");
        if (title.length > TITLE_MAX) throw new MarketError(`Keep the title to ${TITLE_MAX} characters.`);
        const url = checkAdUrl(input.url);
        const impressions = int(input.impressions, "Impressions", 1, MAX_IMPRESSIONS);
        const image = String(input.image ?? "");
        if (!image) throw new MarketError("Add a picture for your ad.");
        this.uploads.check(actor.id, [image]);
        const p = pinValue(pin);
        const poolId = this.market.taxPoolId;
        if (!poolId) throw new MarketError("Ads are switched off: no pool is set up (poolId in config.js).", 503);
        const deposit = impressions * POGS_PER_IMPRESSION;
        const id = await this.market.withLock(`ads:new:${actor.id}`, async () => {
            const waiting = this.db.prepare("SELECT COUNT(*) AS n FROM ads WHERE owner_id = ? AND status IN ('pending', 'approved')").get(actor.id).n;
            if (waiting >= MAX_WAITING_PER_USER) throw new MarketError(`You already have ${MAX_WAITING_PER_USER} ads waiting. Finish or cancel one first.`);
            const balance = await this.formbar.balance(actor.auth, actor.id);
            if (balance < deposit) throw new MarketError(`This ad costs ${deposit} digipogs, but you only have ${balance}.`);
            const exchangeId = await this.formbar.transfer({
                auth: actor.auth,
                fromId: actor.id,
                pin: p,
                toId: poolId,
                toType: "pool",
                offer: { 0: deposit },
                reason: `Fbay ad: ${title}`,
            });
            const t = now();
            return Number(
                this.db
                    .prepare(
                        `INSERT INTO ads (owner_id, slot, title, url, image, impressions, impressions_left, status, deposit, deposit_exchange_id, created_at, updated_at)
                         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`
                    )
                    .run(actor.id, slot, title, url, image, impressions, impressions, deposit, exchangeId ?? null, t, t).lastInsertRowid
            );
        });
        this.uploads.markUsed([image]);
        for (const adminId of this.admin.adminIds) {
            if (adminId !== actor.id) this.market.notify(adminId, "ad_review", `${actor.displayName} made an ad ("${title}") that needs approving.`);
        }
        return this.present(this.row(id));
    }

    /** @param {number} userId */
    mine(userId) {
        return this.db.prepare("SELECT * FROM ads WHERE owner_id = ? ORDER BY id DESC LIMIT 100").all(userId).map((r) => this.present(r));
    }

    /**
     * Ads for the admin panel.
     * @param {{status?: string}} q - A status, "waiting" (pending, the default) or "all".
     */
    list(q = {}) {
        const status = String(q.status || "pending");
        const where = status === "all" ? "" : AD_STATUSES.includes(status) ? "WHERE status = ?" : "WHERE status = 'pending'";
        const params = AD_STATUSES.includes(status) ? [status] : [];
        const pending = this.db.prepare("SELECT COUNT(*) AS n FROM ads WHERE status = 'pending'").get().n;
        return {
            pending: Number(pending),
            ads: this.db.prepare(`SELECT * FROM ads ${where} ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, id DESC LIMIT 200`).all(...params).map((r) => this.present(r)),
        };
    }

    /**
     * An admin approves an ad. One that's paid for in full starts showing right away; an older
     * half-paid one waits for its owner to pay the rest.
     */
    approve(actor, id) {
        const row = this.row(id);
        if (row.status !== "pending") throw new MarketError("Only ads waiting for review can be approved.", 409);
        const t = now();
        if (Number(row.deposit || 0) >= Number(row.impressions) * POGS_PER_IMPRESSION) {
            this.db
                .prepare("UPDATE ads SET status = 'live', impressions_left = impressions, paid_at = ?, exchange_id = deposit_exchange_id, reviewed_by = ?, review_note = '', updated_at = ? WHERE id = ?")
                .run(t, actor.id, t, row.id);
            this.market.notify(row.owner_id, "ad_approved", `Your ad "${row.title}" was approved and is now running!`);
        } else {
            this.db.prepare("UPDATE ads SET status = 'approved', reviewed_by = ?, review_note = '', updated_at = ? WHERE id = ?").run(actor.id, t, row.id);
            this.market.notify(row.owner_id, "ad_approved", `Your ad "${row.title}" was approved! Pay the other half in My Fbay > Ads to start showing it.`);
        }
        this.admin.log(actor, "approve_ad", { targetUserId: row.owner_id, detail: row.title });
        return this.present(this.row(row.id));
    }

    /**
     * How much the owner of an ad gets back if it's declined: DECLINE_REFUND_PERCENT of what they
     * paid, rounded down.
     * @param {Object} row
     */
    declineRefund(row) {
        const paid = row.paid_at ? Number(row.impressions) * POGS_PER_IMPRESSION : Number(row.deposit || 0);
        return Math.floor((paid * DECLINE_REFUND_PERCENT) / 100);
    }

    /**
     * An admin declines an ad that isn't running yet. Its owner gets DECLINE_REFUND_PERCENT of what
     * they paid back from the pool, so the admin enters the pool's PIN. If the refund can't be sent,
     * the ad isn't declined.
     * @param {import("./market").Actor} actor
     * @param {number} id
     * @param {string} reason
     * @param {string} [pin] - The pool's PIN (not needed when there's nothing to refund).
     */
    async decline(actor, id, reason, pin) {
        return this.market.withLock(`ad:${Number(id)}`, async () => {
            const row = this.row(id);
            if (!["pending", "approved"].includes(row.status)) throw new MarketError("Only ads that aren't running yet can be declined.", 409);
            const why = String(reason ?? "").trim().slice(0, 200);
            const refund = this.declineRefund(row);
            let exchangeId = null;
            if (refund > 0) {
                const p = pinValue(pin);
                const poolId = this.market.taxPoolId;
                if (!poolId) throw new MarketError("No pool is set up (poolId in config.js), so the refund can't be sent.", 503);
                exchangeId = await this.formbar.transfer({
                    auth: actor.auth,
                    fromId: poolId,
                    fromType: "pool",
                    pin: p,
                    toId: row.owner_id,
                    offer: { 0: grossUp(refund) },
                    reason: `Fbay: ${DECLINE_REFUND_PERCENT}% refund for declined ad ${row.title}`,
                });
            }
            this.db
                .prepare("UPDATE ads SET status = 'declined', reviewed_by = ?, review_note = ?, refunded = ?, refund_exchange_id = ?, updated_at = ? WHERE id = ?")
                .run(actor.id, why, refund, exchangeId ?? null, now(), row.id);
            const refundText = refund > 0 ? ` You got ${refund} digipogs back (${DECLINE_REFUND_PERCENT}% of what you paid).` : "";
            this.market.notify(row.owner_id, "ad_declined", `Your ad "${row.title}" was declined.${why ? ` Reason: ${why}${/[.!?]$/.test(why) ? "" : "."}` : ""}${refundText}`);
            this.admin.log(actor, "decline_ad", {
                targetUserId: row.owner_id,
                amount: refund || undefined,
                detail: `${why || row.title}${refund > 0 ? `. Refunded ${refund} from pool #${this.market.taxPoolId}, exchange ${exchangeId ?? "?"}` : ""}`,
            });
            return this.present(this.row(row.id));
        });
    }

    /** An admin takes a live ad down. Fbay holds no digipogs, so nothing is refunded here. */
    stop(actor, id, reason) {
        const row = this.row(id);
        if (row.status !== "live") throw new MarketError("Only live ads can be stopped.", 409);
        const why = String(reason ?? "").trim().slice(0, 200);
        this.db.prepare("UPDATE ads SET status = 'stopped', reviewed_by = ?, review_note = ?, updated_at = ? WHERE id = ?").run(actor.id, why, now(), row.id);
        this.market.notify(row.owner_id, "ad_stopped", `An Fbay admin stopped your ad "${row.title}".${why ? ` Reason: ${why}` : ""}`);
        this.admin.log(actor, "stop_ad", { targetUserId: row.owner_id, detail: why || row.title });
        return this.present(this.row(row.id));
    }

    /** The owner cancels an ad that isn't running yet. What they paid isn't refunded. */
    cancel(actor, id) {
        const row = this.row(id);
        if (row.owner_id !== actor.id) throw new MarketError("That isn't your ad.", 403);
        if (!["pending", "approved"].includes(row.status)) throw new MarketError("Only ads that aren't running yet can be canceled.", 409);
        this.db.prepare("UPDATE ads SET status = 'canceled', updated_at = ? WHERE id = ?").run(now(), row.id);
        return this.present(this.row(row.id));
    }

    /**
     * The owner pays the other half of an older, half-paid ad once it's approved, straight to the
     * Formbar pool. Then it goes live. (New ads are paid in full when they're sent in.)
     * @param {import("./market").Actor} actor
     * @param {number} id
     * @param {string} pin
     */
    async pay(actor, id, pin) {
        const p = pinValue(pin);
        const poolId = this.market.taxPoolId;
        if (!poolId) throw new MarketError("Ads are switched off: no pool is set up (poolId in config.js).", 503);
        return this.market.withLock(`ad:${Number(id)}`, async () => {
            const row = this.row(id);
            if (row.owner_id !== actor.id) throw new MarketError("That isn't your ad.", 403);
            if (row.status !== "approved") throw new MarketError(row.status === "pending" ? "An admin has to approve this ad before you pay the other half." : "This ad can't be paid for now.", 409);
            const price = Number(row.impressions) * POGS_PER_IMPRESSION - Number(row.deposit || 0);
            const balance = await this.formbar.balance(actor.auth, actor.id);
            if (balance < price) throw new MarketError(`The other half is ${price} digipogs, but you only have ${balance}.`);
            const exchangeId = await this.formbar.transfer({
                auth: actor.auth,
                fromId: actor.id,
                pin: p,
                toId: poolId,
                toType: "pool",
                offer: { 0: price },
                reason: `Fbay ad (second half): ${row.title} (${row.impressions} impressions)`,
            });
            const t = now();
            this.db
                .prepare("UPDATE ads SET status = 'live', impressions_left = impressions, paid_at = ?, exchange_id = ?, updated_at = ? WHERE id = ?")
                .run(t, exchangeId ?? null, t, row.id);
            return this.present(this.row(row.id));
        });
    }

    /**
     * Pick an ad for each slot a page has room for, and count the impressions.
     * @param {string[]} slots
     * @param {string} viewer - Who is looking (their IP and account), so repeats don't count.
     * @returns {{slot: string, id: number, title: string, image: string}[]}
     */
    serve(slots, viewer) {
        const nowMs = Date.now();
        if (this.seen.size > 20000) {
            for (const [key, at] of this.seen) if (nowMs - at > REPEAT_MS) this.seen.delete(key);
        }
        const out = [];
        for (const slot of [...new Set(slots)].filter((s) => AD_SLOTS[s])) {
            const ad = this.db.prepare("SELECT id, title, image FROM ads WHERE slot = ? AND status = 'live' AND impressions_left > 0 ORDER BY RANDOM() LIMIT 1").get(slot);
            if (!ad) continue;
            const key = `${viewer}|${ad.id}`;
            if (!(nowMs - (this.seen.get(key) || 0) < REPEAT_MS)) {
                this.seen.set(key, nowMs);
                this.db.prepare("UPDATE ads SET impressions_left = impressions_left - 1 WHERE id = ? AND impressions_left > 0").run(ad.id);
                const left = this.db.prepare("SELECT owner_id, title, impressions_left FROM ads WHERE id = ?").get(ad.id);
                if (left.impressions_left <= 0) {
                    this.db.prepare("UPDATE ads SET status = 'finished', updated_at = ? WHERE id = ? AND status = 'live'").run(now(), ad.id);
                    this.market.notify(left.owner_id, "ad_finished", `Your ad "${left.title}" has used all its impressions.`);
                }
            }
            out.push({ slot, id: Number(ad.id), title: ad.title, image: ad.image });
        }
        return out;
    }

    /**
     * Someone clicked an ad: count it, and send them to its (checked) link.
     * @param {number} id
     * @returns {string}
     */
    click(id) {
        const row = this.row(id);
        if (!["live", "finished"].includes(row.status)) throw new MarketError("That ad isn't running.", 404);
        this.db.prepare("UPDATE ads SET clicks = clicks + 1 WHERE id = ?").run(row.id);
        return checkAdUrl(row.url);
    }
}

module.exports = { Ads, AD_SLOTS, POGS_PER_IMPRESSION, MAX_IMPRESSIONS, DECLINE_REFUND_PERCENT, checkAdUrl };
