const { emitMarket } = require("./events");

/**
 * Read-only mirror of another Fbay site (FBAY_MIRROR_URL), so its listings can be seen on this
 * computer.
 *
 * The mirror copies what the site shows publicly: every listing (by ID, so sold, canceled and
 * awaiting-payment ones too), its bids, and the names of the people involved. It never acts on
 * them. A mirror runs without the escrow account or the background jobs and refuses every change,
 * because the real site already uses the same Formbar escrow account: two servers working the
 * same listings would move items and digipogs twice.
 */

const FINAL = new Set(["canceled", "ended", "removed", "traded", "refunded", "unpaid"]);

class Mirror {
    /**
     * @param {Object} opts
     * @param {import("./market").Market} opts.market
     * @param {string} opts.source - The site to copy, e.g. https://fbay.yorktechapps.com
     * @param {typeof fetch} [opts.fetchImpl]
     */
    constructor({ market, source, fetchImpl = globalThis.fetch }) {
        this.market = market;
        this.db = market.db;
        this.source = String(source).replace(/\/+$/, "");
        this.fetch = fetchImpl;
        this.lastSync = null;
        this.lastError = null;
        this.syncing = null;
    }

    async getJson(path) {
        const res = await this.fetch(`${this.source}/api${path}`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`${this.source} answered ${res.status} for ${path}`);
        return res.json();
    }

    /** Sync once (or join the sync already running). */
    sync() {
        this.syncing ??= this.syncOnce().finally(() => (this.syncing = null));
        return this.syncing;
    }

    /**
     * @returns {Promise<{listings: number, changed: number}>}
     */
    async syncOnce() {
        try {
            // Active listings tell us the newest IDs; every other listing is fetched by ID.
            const ids = new Set();
            for (let page = 1, pages = 1; page <= pages && page <= 40; page++) {
                const data = await this.getJson(`/listings?pageSize=50&page=${page}`);
                pages = Number(data?.pages) || 1;
                for (const l of data?.listings || []) ids.add(Number(l.id));
            }
            const local = this.db.prepare("SELECT id, status FROM listings").all();
            const localStatus = new Map(local.map((r) => [Number(r.id), r.status]));
            const maxId = Math.max(0, ...ids, ...localStatus.keys());
            const toFetch = [];
            for (let id = 1; id <= maxId + 10; id++) {
                // Finished listings don't change, so once copied they aren't fetched again.
                if (!FINAL.has(localStatus.get(id))) toFetch.push(id);
            }

            let changed = 0;
            let misses = 0;
            for (let i = 0; i < toFetch.length; i += 6) {
                const batch = await Promise.all(toFetch.slice(i, i + 6).map((id) => this.getJson(`/listings/${id}`).catch(() => null)));
                for (const listing of batch) {
                    if (!listing || !Number.isSafeInteger(Number(listing.id))) {
                        misses++;
                        continue;
                    }
                    if (this.save(listing)) {
                        changed++;
                        emitMarket(Number(listing.id), "update");
                    }
                }
            }
            this.lastSync = new Date().toISOString();
            this.lastError = null;
            return { listings: this.db.prepare("SELECT COUNT(*) AS n FROM listings").get().n, changed, misses };
        } catch (err) {
            this.lastError = err.message;
            throw err;
        }
    }

    /**
     * Copy one listing (and its bids). Returns true if anything changed.
     * @param {Object} l - A listing as the site's API shows it.
     */
    save(l) {
        const id = Number(l.id);
        const num = (v) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Math.trunc(Number(v)));
        const str = (v, max = 2000) => String(v ?? "").slice(0, max);
        const remember = (u) => u && Number.isSafeInteger(Number(u.id)) && this.market.rememberUser(Number(u.id), str(u.displayName, 100) || `User #${u.id}`);
        remember(l.seller);
        remember(l.winner);
        remember(l.highBidder);
        for (const b of l.bids || []) remember(b.bidder);

        const type = ["sale", "auction", "trade"].includes(l.type) ? l.type : "sale";
        const row = {
            id,
            seller_id: num(l.seller?.id) ?? 0,
            type,
            title: str(l.title, 80) || "Listing",
            description: str(l.description),
            category: str(l.category, 40) || "other",
            item_id: num(l.item?.id) ?? 0,
            item_name: str(l.item?.name, 100) || "Item",
            item_description: str(l.item?.description, 500),
            item_image: /^https?:\/\//.test(String(l.item?.image || "")) ? str(l.item.image, 500) : "",
            quantity: num(l.quantity) ?? 1,
            price: num(l.originalPrice ?? l.price),
            discount_percent: num(l.discountPercent) ?? 0,
            accept_offers: l.acceptOffers ? 1 : 0,
            start_price: num(l.startPrice),
            min_increment: num(l.minIncrement),
            current_bid: num(l.currentBid),
            high_bidder_id: num(l.highBidder?.id),
            bid_count: num(l.bidCount) ?? 0,
            ends_at: l.endsAt || null,
            trade_wants: str(l.tradeWants, 300),
            status: str(l.status, 30) || "active",
            winner_id: num(l.winner?.id),
            final_price: num(l.finalPrice),
            views: num(l.views) ?? 0,
            pay_by: l.payBy || null,
            refunded_amount: num(l.refundedAmount),
            refunded_at: l.refundedAt || null,
            removed_reason: l.removedReason ? str(l.removedReason, 300) : null,
            created_at: l.createdAt || new Date().toISOString(),
            updated_at: l.updatedAt || l.createdAt || new Date().toISOString(),
        };
        const before = this.db.prepare("SELECT updated_at, status, bid_count, current_bid, views FROM listings WHERE id = ?").get(id);
        const cols = Object.keys(row);
        this.db
            .prepare(
                `INSERT INTO listings (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})
                 ON CONFLICT(id) DO UPDATE SET ${cols.filter((c) => c !== "id").map((c) => `${c} = excluded.${c}`).join(", ")}`
            )
            .run(...cols.map((c) => row[c]));

        const bids = (l.bids || []).filter((b) => Number.isSafeInteger(Number(b.id)));
        this.db.prepare("DELETE FROM bids WHERE listing_id = ?").run(id);
        const insertBid = this.db.prepare("INSERT OR REPLACE INTO bids (id, listing_id, bidder_id, amount, created_at) VALUES (?, ?, ?, ?, ?)");
        for (const b of bids) insertBid.run(Number(b.id), id, num(b.bidder?.id) ?? 0, num(b.amount) ?? 0, b.createdAt || row.created_at);

        return !before || before.updated_at !== row.updated_at || before.status !== row.status || before.bid_count !== row.bid_count || before.current_bid !== row.current_bid || before.views !== row.views;
    }
}

module.exports = { Mirror };
