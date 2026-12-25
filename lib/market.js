const { now, addMissingColumns } = require("./db");
const { emitMarket, emitUser } = require("./events");
const { checkStockIds, stockPhotosFor } = require("./stock");
const { parseDesignId, designImage } = require("./designs");
const { Penalties } = require("./penalties");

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
/** How long to wait before trying a failed sales tax transfer again (times the try number). */
const TAX_RETRY_MS = 300;
/** How far back the Sell page's price check looks, in days. */
const PRICE_CHECK_DAYS = 90;
const MAX_PAYOUT_ATTEMPTS = 12;
const MAX_CART_ITEMS = 20;
// Promoted listings work like ads: sellers buy impressions (paid to the tax pool), and the
// listing shows at the top of browse and search, with a "Promoted" tag, until they're used up.
const PROMOTE_POGS_PER_IMPRESSION = 2;
const PROMOTE_MAX_IMPRESSIONS = 10000;
// The same viewer seeing the same promoted listing again within this long doesn't count again.
const PROMOTE_REPEAT_MS = 5 * 60 * 1000;
// The same viewer opening the same listing again within this long doesn't count as another view,
// so reloading a listing can't push it up the "popular" sort.
const VIEW_REPEAT_MS = 60 * 60 * 1000;
// Listing tags, like Reddit flair: a fixed list, nobody can make up their own. Sellers pick up to
// MAX_SELLER_TAGS of the ones that aren't adminOnly; admins can put any tag on any listing.
// First-version list: change it freely (a tag removed here just stops showing on old listings).
const LISTING_TAGS = {
    rare: { label: "Rare", color: "#c0392b" },
    limited: { label: "Limited Edition", color: "#8e44ad" },
    retired: { label: "Retired", color: "#636e72" },
    event: { label: "Event Item", color: "#e17055" },
    seasonal: { label: "Seasonal", color: "#00a8a8" },
    bundle: { label: "Bundle", color: "#2980b9" },
    bulk: { label: "Bulk Deal", color: "#6c5ce7" },
    quick_sale: { label: "Quick Sale", color: "#d35400" },
    gift: { label: "Great Gift", color: "#e84393" },
    staff_pick: { label: "Staff Pick", color: "#27ae60", adminOnly: true },
    verified: { label: "Verified", color: "#0984e3", adminOnly: true },
};
const MAX_SELLER_TAGS = 3;

/**
 * SQL for a review's 1 to 5 stars. Reviews from before star ratings only have the old
 * positive/neutral/negative rating, which counts as 5, 3 or 1 stars.
 * @param {string} [prefix] - Table alias with its dot, such as "f.".
 * @returns {string}
 */
function starsSql(prefix = "") {
    return `COALESCE(${prefix}stars, CASE ${prefix}rating WHEN 1 THEN 5 WHEN 0 THEN 3 ELSE 1 END)`;
}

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

/**
 * Check a list of tags against LISTING_TAGS.
 * @param {unknown} value - An array of tag keys.
 * @param {{admin?: boolean}} [opts] - Admins may use admin-only tags and any number of tags.
 * @returns {string[]} The tags, in LISTING_TAGS order, without repeats.
 */
function checkTags(value, { admin = false } = {}) {
    if (value === undefined || value === null || value === "") return [];
    if (!Array.isArray(value)) throw new MarketError("Tags must be a list.");
    const picked = new Set(value.map(String));
    for (const key of picked) {
        if (!Object.hasOwn(LISTING_TAGS, key)) throw new MarketError("Pick tags from the list.");
        if (LISTING_TAGS[key].adminOnly && !admin) throw new MarketError(`Only admins can add the "${LISTING_TAGS[key].label}" tag.`, 403);
    }
    const tags = Object.keys(LISTING_TAGS).filter((k) => picked.has(k));
    if (!admin && tags.length > MAX_SELLER_TAGS) throw new MarketError(`Pick up to ${MAX_SELLER_TAGS} tags.`);
    return tags;
}

/** @param {Object} row */
function rowTags(row) {
    try {
        const tags = JSON.parse(row.tags || "[]");
        return Array.isArray(tags) ? tags.filter((k) => Object.hasOwn(LISTING_TAGS, k)) : [];
    } catch {
        return [];
    }
}

// Private listings: only the seller and the user IDs they pick can see them.
const MAX_ALLOWED_VIEWERS = 50;
/** Watchers hear about an auction this many minutes before it ends. */
const ENDING_SOON_MINUTES = 15;
/** A seller can remind an unpaid buyer once every this many hours. */
const REMIND_HOURS = 6;
/** How long a listing shows "Price dropped" after its price goes down. */
const PRICE_DROP_SHOW_MS = 3 * 24 * 60 * 60 * 1000;
// Browse filter: public listings, plus private ones this viewer is the seller of or is allowed to see.
const PRIVATE_FILTER_SQL =
    "(allowed_viewers IS NULL OR seller_id IS ? OR EXISTS (SELECT 1 FROM json_each(allowed_viewers) WHERE json_each.value IS ?))";

/**
 * Check the user IDs a private listing is shared with.
 * @param {unknown} value - An array of IDs, or text with IDs separated by commas or spaces.
 * @param {number} sellerId
 * @returns {number[]} The IDs, without repeats or the seller.
 */
function checkAllowedViewers(value, sellerId) {
    const raw = Array.isArray(value) ? value : String(value ?? "").split(/[\s,]+/);
    const ids = [];
    for (const part of raw) {
        const str = String(part).trim();
        if (!str) continue;
        if (!/^\d+$/.test(str) || Number(str) < 1) throw new MarketError(`"${str.slice(0, 20)}" is not a user ID. Use numbers, like 12, 34.`);
        const id = Number(str);
        if (id !== sellerId && !ids.includes(id)) ids.push(id);
        // Stop early, so a huge list doesn't keep the server busy before it is turned down.
        if (ids.length > MAX_ALLOWED_VIEWERS) break;
    }
    if (!ids.length) throw new MarketError("Add at least one user ID who can see this private listing.");
    if (ids.length > MAX_ALLOWED_VIEWERS) throw new MarketError(`A private listing can be shared with up to ${MAX_ALLOWED_VIEWERS} users.`);
    return ids;
}

/**
 * The user IDs a private listing is shared with, or null for a public listing.
 * @param {Object} row
 * @returns {number[]|null}
 */
function allowedViewers(row) {
    if (row.allowed_viewers == null) return null;
    try {
        const ids = JSON.parse(row.allowed_viewers);
        return Array.isArray(ids) ? ids.map(Number) : [];
    } catch {
        return [];
    }
}

/**
 * Whether a listing is promoted right now: it's active and has impressions left.
 * @param {Object} row
 * @returns {boolean}
 */
function isPromoted(row) {
    return row.status === "active" && Number(row.promo_impressions_left) > 0;
}

function currentPrice(row) {
    if (row.price == null) return null;
    const discount = row.type === "sale" ? Number(row.discount_percent) || 0 : 0;
    return Math.floor((row.price * (100 - discount)) / 100);
}

/** How often a discount can grow by itself, in days. */
const AUTO_REDUCE_DAYS = [1, 3, 5, 7, 14, 30];

const daysFromNow = (days) => new Date(Date.now() + days * 86400_000).toISOString();

/**
 * Check a seller's Auto Price Drop: a discount that grows until the listing sells.
 * @param {*} input - {by, days, max}, all whole numbers: another `by`% off every `days` days, up to `max`% off.
 * @param {Object} row - The listing's price and discount_percent.
 * @returns {{by: number, days: number, max: number}}
 */
function checkAutoReduce(input, { price, discount_percent: discount = 0 }) {
    const by = int(input.by, "The percent to take off each time", 1, 99);
    const days = int(input.days, "Days between price drops", 1, 30);
    if (!AUTO_REDUCE_DAYS.includes(days)) throw new MarketError(`The price can drop every ${AUTO_REDUCE_DAYS.join(", ")} days.`);
    const max = int(input.max, "The biggest discount", 1, 99);
    if (max <= discount) throw new MarketError(`This listing is already ${discount}% off, so the biggest discount has to be more than that.`);
    if (max < by) throw new MarketError("The biggest discount can't be less than the percent you take off each time.");
    if (Math.floor((price * (100 - max)) / 100) < 1) throw new MarketError("That discount would make the price less than 1 digipog.");
    return { by, days, max };
}

class Market {
    /**
     * @param {Object} opts
     * @param {import("node:sqlite").DatabaseSync} opts.db
     * @param {import("./formbar").FormbarClient} opts.formbar
     * @param {number} [opts.taxPercent] - Fbay sales tax on every purchase.
     * @param {number} [opts.taxPoolId] - Formbar digipog pool that receives the sales tax.
     * @param {number} [opts.paymentHours] - How long a winner has to pay before the seller may cancel.
     * @param {{code: string, percent: number, label?: string}[]} [opts.promoCodes] - Codes buyers can use at checkout.
     */
    constructor({ db, formbar, taxPercent = 10, taxPoolId = 77, paymentHours = 24, promoCodes = [] }) {
        this.db = db;
        this.formbar = formbar;
        /** 1-star ratings for not paying, and Formhire bans (see lib/penalties.js). */
        this.penalties = new Penalties({ db });
        /**
         * Other sites sharing the account's rating (Formhire adds its reviews and unpaid orders).
         * @type {Array<{stars: (userId: number) => Array<{stars: number, n: number}>, unpaid: (userId: number) => number, reviews: (userId: number) => Object[]}>}
         */
        this.ratingSources = [];
        /** @type {((userId: number) => Object)|null} More for the shared profile (Formhire's numbers). */
        this.profileExtras = null;
        this.taxPercent = Math.max(0, Math.min(50, Number(taxPercent) || 0));
        this.taxPoolId = Number(taxPoolId) || null;
        this.paymentHours = Math.max(1, Number(paymentHours) || 24);
        /** @type {Map<string, {code: string, percent: number, label: string}>} */
        this.promoCodes = new Map();
        for (const p of Array.isArray(promoCodes) ? promoCodes : []) {
            const code = String(p?.code || "").trim().toUpperCase();
            const percent = Math.floor(Number(p?.percent));
            if (!/^[A-Z0-9_-]{1,32}$/.test(code) || !(percent >= 1 && percent <= 90)) continue;
            this.promoCodes.set(code, { code, percent, label: String(p.label || `${percent}% off`) });
        }
        /** Promo codes in purchases that are still being paid, as "CODE|userId". */
        this.promosInFlight = new Set();
        /** @type {Map<string, Promise<any>>} */
        this.locks = new Map();
        /** @type {Map<string, number>} "<viewer>|<listing>" -> when a promoted listing last counted an impression. */
        this.promoSeen = new Map();
        /** @type {Map<string, number>} "<viewer>|<listing>" -> when that viewer's look at a listing last counted as a view. */
        this.viewSeen = new Map();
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
        // What a tax was for when it isn't a listing (a Formhire order or request).
        addMissingColumns(db, "taxes", { note: "TEXT" });
        db.exec(`CREATE TABLE IF NOT EXISTS promo_uses (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            code TEXT NOT NULL,
            listing_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            discount INTEGER NOT NULL,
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
        key = Market.lockKey(key);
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
     * One payment at a time for each payer. Every payment checks the balance and then sends two
     * transfers (the seller's share, then the sales tax); two of them running at once would both
     * pass the balance check on the same digipogs, and the tax would be the transfer left short.
     * Always taken before any listing lock.
     * @template T
     * @param {number} userId
     * @param {() => Promise<T>} fn
     * @returns {Promise<T>}
     */
    withPayer(userId, fn) {
        return this.withLock(`payer:${Number(userId)}`, fn);
    }

    /**
     * Sales tax this person still owes from earlier purchases (transfers that failed).
     * @param {number} userId
     * @returns {number}
     */
    taxOwed(userId) {
        return Number(this.db.prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM taxes WHERE payer_id = ? AND status = 'failed'").get(userId).n);
    }

    /**
     * Throws unless the payer can cover a charge, plus any sales tax they still owe from before
     * (it's collected along with this payment's tax, see payTax).
     * @param {Actor} actor
     * @param {number} charge
     * @returns {Promise<void>}
     */
    async assertCanCover(actor, charge) {
        const balance = await this.formbar.balance(actor.auth, actor.id);
        if (balance < charge) throw new MarketError(`You need ${charge} digipogs but only have ${balance}.`);
        const owed = this.taxOwed(actor.id);
        if (owed > 0 && balance < charge + owed) {
            throw new MarketError(`You still owe ${owed} digipogs of Fbay sales tax from an earlier purchase, so you need ${charge + owed} digipogs but only have ${balance}.`);
        }
    }

    /**
     * One lock per row: listing IDs arrive straight from the URL, and "5", "05" and "5.0" all name
     * listing 5, so they must share a lock or two requests could buy the same listing at once.
     * @param {string} key
     * @returns {string}
     */
    static lockKey(key) {
        const text = String(key);
        const colon = text.indexOf(":");
        if (colon < 0) return text;
        const rest = text.slice(colon + 1);
        // Same rule as int(): anything Number() reads as a whole number ("05", "5.0", "5e0", "0x5").
        const n = rest.trim() === "" ? NaN : Number(rest);
        return Number.isInteger(n) ? `${text.slice(0, colon)}:${n}` : text;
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
        const sorted = [...new Set(keys.map(Market.lockKey))].sort();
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
     * Has this person agreed to the rules (public/js/rules.js)? Everyone is asked once.
     * @param {number} id
     * @returns {boolean}
     */
    hasAgreedToRules(id) {
        return Boolean(this.db.prepare("SELECT rules_agreed_at FROM users WHERE id = ?").get(id)?.rules_agreed_at);
    }

    /** Remember that they agreed. The first time counts. @param {Actor} actor */
    agreeToRules(actor) {
        this.rememberUser(actor.id, actor.displayName);
        this.db.prepare("UPDATE users SET rules_agreed_at = ? WHERE id = ? AND rules_agreed_at IS NULL").run(now(), actor.id);
        return { rulesAgreed: true };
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
        // Profile pictures are built-in symbol and colour designs, stock library photos or Tenor and
        // GIPHY GIFs. Anything else (such as an old uploaded picture) is not shown.
        const value = this.db.prepare("SELECT avatar FROM users WHERE id = ?").get(id)?.avatar;
        const d = parseDesignId(value);
        if (d) return designImage(d.symbol, d.color);
        if (/^(unsplash|openverse|gif):/.test(String(value || ""))) return stockPhotosFor(this.db, [value])[0]?.thumb || null;
        return null;
    }

    /**
     * Set or clear a user's profile picture.
     * @param {number} userId
     * @param {string|null} design - A design ID such as "design:star:purple", a stock photo ID from a
     *     photo search, a GIF ID from a pasted Tenor or GIPHY link, or null to remove it.
     * @returns {string|null} The new picture's URL.
     */
    setAvatar(userId, design) {
        if (design !== null && !parseDesignId(design)) {
            try {
                if (!/^(unsplash|openverse|gif):/.test(design)) throw new Error("not a stock photo");
                checkStockIds(this.db, [design]);
            } catch {
                throw new MarketError("Pick a photo from the photo library, a Tenor or GIPHY GIF, or a symbol and color.");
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
     * Look up a promo code. An empty code means no promo.
     * @param {string|null|undefined} code
     * @returns {{code: string, percent: number, label: string}|null}
     * @throws {MarketError} When the code is not one Fbay knows.
     */
    promo(code, userId = null) {
        const clean = String(code ?? "").trim().toUpperCase();
        if (!clean) return null;
        const promo = this.promoCodes.get(clean);
        if (!promo) throw new MarketError(`"${String(code).trim().slice(0, 32)}" isn't a valid promo code.`);
        if (userId != null && this.promoUsed(promo.code, userId)) throw new MarketError(`You've already used ${promo.code}. Each promo code works once per person.`);
        return promo;
    }

    /**
     * Whether this person has used up a promo code: one order each. An order still being paid
     * counts too, so two purchases sent at once can't both get the discount.
     * @param {string} code
     * @param {number} userId
     * @returns {boolean}
     */
    promoUsed(code, userId) {
        if (this.promosInFlight.has(`${code}|${userId}`)) return true;
        // A cart checkout records one row per item, so any row at all means the one use is spent.
        return Boolean(this.db.prepare("SELECT 1 FROM promo_uses WHERE code = ? AND user_id = ? LIMIT 1").get(code, userId));
    }

    /**
     * Run a purchase that uses a promo code, holding the person's use of it until it finishes.
     * @template T
     * @param {{code: string}|null} promo
     * @param {number} userId
     * @param {() => Promise<T>} fn
     * @returns {Promise<T>}
     */
    async withPromo(promo, userId, fn) {
        if (!promo) return fn();
        if (this.promoUsed(promo.code, userId)) throw new MarketError(`You've already used ${promo.code}. Each promo code works once per person.`);
        const key = `${promo.code}|${userId}`;
        this.promosInFlight.add(key);
        try {
            return await fn();
        } finally {
            this.promosInFlight.delete(key);
        }
    }

    /**
     * What one item costs with a promo: the discount comes off the price, then the sales tax and
     * the seller's share are worked out from what the buyer actually pays.
     * @param {number} price - Listed price.
     * @param {{percent: number}|null} promo
     * @returns {{price: number, discount: number, charge: number, tax: number, sellerGets: number}}
     */
    priceWithPromo(price, promo) {
        const discount = promo ? Math.floor((price * promo.percent) / 100) : 0;
        const charge = price - discount;
        const tax = this.taxFor(charge);
        return { price, discount, charge, tax, sellerGets: charge - tax };
    }

    /**
     * Remember that a promo code was used on a purchase.
     * @param {{code: string}|null} promo
     * @param {number} listingId
     * @param {number} userId
     * @param {number} discount
     */
    recordPromo(promo, listingId, userId, discount) {
        if (!promo || discount <= 0) return;
        this.db.prepare("INSERT INTO promo_uses (code, listing_id, user_id, discount, created_at) VALUES (?, ?, ?, ?, ?)").run(promo.code, listingId, userId, discount, now());
    }

    /**
     * Charge the buyer for a purchase: the price minus tax to the seller, the tax to the tax pool.
     * Checks the balance first so both transfers go through together.
     * @param {Actor} actor - Buyer.
     * @param {string} pin
     * @param {Object} row - Listing row.
     * @param {number} amount - Full price, before any promo.
     * @param {{code: string, percent: number}|null} [promo]
     * @returns {Promise<{tax: number, discount: number, charge: number}>}
     */
    async collectPayment(actor, pin, row, amount, promo = null) {
        const { discount, charge, tax, sellerGets } = this.priceWithPromo(amount, promo);
        await this.assertCanCover(actor, charge);
        await this.formbar.transfer({
            auth: actor.auth,
            fromId: actor.id,
            pin,
            toId: row.seller_id,
            offer: { 0: sellerGets },
            reason: `Fbay: bought ${row.title}${discount ? ` (promo ${promo.code})` : ""}`,
        });
        await this.payTax(actor, pin, [{ listingId: row.id, tax }], `Fbay sales tax: ${row.title}`);
        this.recordPromo(promo, row.id, actor.id, discount);
        return { tax, discount, charge };
    }

    /**
     * The checkout page's order: each item with its promo discount, the Fbay sales tax and what
     * each seller receives. Nothing is charged.
     * @param {Actor} actor
     * @param {Object} input
     * @param {"cart"|"buy"|"pay"} input.mode - The whole cart, one Buy It Now listing, or paying for a win.
     * @param {number} [input.listingId] - For "buy" and "pay".
     * @param {string} [input.promoCode]
     * @returns {Object}
     */
    quote(actor, input = {}) {
        const mode = ["cart", "buy", "pay"].includes(input.mode) ? input.mode : "cart";
        const promo = this.promo(input.promoCode, actor.id);
        let rows;
        let listedTotal;
        if (mode === "cart") {
            rows = this.db
                .prepare("SELECT l.* FROM cart_items c JOIN listings l ON l.id = c.listing_id WHERE c.user_id = ? ORDER BY c.created_at, c.listing_id")
                .all(actor.id)
                .filter((row) => !this.buyBlocker(row, actor.id));
            if (!rows.length) throw new MarketError("Nothing in your cart can be bought right now.");
        } else {
            const listingId = int(input.listingId, "Listing ID", 1);
            // A private listing must not show up in a quote for someone who can't see it.
            const row = mode === "buy" ? this.getVisibleRow(listingId, actor.id) : this.getRow(listingId);
            if (mode === "buy") {
                const why = this.buyBlocker(row, actor.id);
                if (why) throw new MarketError(why);
            } else {
                if (row.status !== "awaiting_payment") throw new MarketError("There is nothing to pay on this listing.");
                if (row.winner_id !== actor.id) throw new MarketError("Only the winner can pay for this listing.", 403);
            }
            rows = [row];
        }
        const items = rows.map((row) => {
            const listed = mode === "pay" ? row.final_price : currentPrice(row);
            const listing = this.present(row, actor.id);
            return { ...listing, ...this.priceWithPromo(listed, promo) };
        });
        listedTotal = items.reduce((sum, i) => sum + i.price, 0);
        const sellers = new Map();
        for (const i of items) {
            const s = sellers.get(i.seller.id) || { id: i.seller.id, displayName: i.seller.displayName, gets: 0, items: 0 };
            s.gets += i.sellerGets;
            s.items += 1;
            sellers.set(i.seller.id, s);
        }
        const sum = (key) => items.reduce((n, i) => n + i[key], 0);
        // Paying for an accepted trade offer: the items the buyer offered are part of the payment.
        // They are already held by Fbay and go to the seller once the digipogs are paid.
        let trading = [];
        if (mode === "pay" && rows[0].accepted_offer_id) {
            const offer = this.db.prepare("SELECT items FROM offers WHERE id = ?").get(rows[0].accepted_offer_id);
            trading = offer ? JSON.parse(offer.items).map((it) => ({ itemId: it.itemId, quantity: it.quantity, name: it.name, image: it.image || "" })) : [];
        }
        return {
            mode,
            items,
            trading,
            promo,
            subtotal: listedTotal,
            discount: sum("discount"),
            tax: sum("tax"),
            total: sum("charge"),
            taxPercent: this.taxPercent,
            sellers: [...sellers.values()],
        };
    }

    /**
     * Send the Fbay sales tax for one or more purchases as a single transfer, and record it per listing.
     * The sellers are already paid when this runs, so a failure here never undoes a sale. Instead it
     * is tried twice more, and if it still fails it's recorded as owed: the next time this person
     * pays tax, what they owe from before is collected too, so the pool always gets it in the end.
     * @param {Actor} actor - Buyer.
     * @param {string} pin
     * @param {{listingId: number, tax: number, note?: string}[]} parts - listingId 0 for Formhire,
     *   with a note saying what it was for.
     * @param {string} reason
     * @returns {Promise<boolean>} Whether this tax went through.
     */
    async payTax(actor, pin, parts, reason) {
        const owed = parts.filter((p) => p.tax > 0);
        const total = owed.reduce((sum, p) => sum + p.tax, 0);
        const earlier = this.db.prepare("SELECT id, amount FROM taxes WHERE payer_id = ? AND status = 'failed' ORDER BY id").all(actor.id);
        let paid = true;
        if (total > 0) {
            const sent = await this.sendTax(actor, pin, total, reason);
            paid = sent.ok;
            const insert = this.db.prepare("INSERT INTO taxes (listing_id, payer_id, amount, status, exchange_id, error, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
            for (const p of owed) insert.run(p.listingId, actor.id, p.tax, sent.ok ? "paid" : "failed", sent.exchangeId, sent.error, p.note ?? null, now());
            if (!sent.ok) console.warn(`[fbay] sales tax of ${total} from user ${actor.id} (${reason}) failed and is owed: ${sent.error}`);
        }
        // Tax that didn't go through before, now that a payment from them works again.
        if (paid && earlier.length) {
            const debt = earlier.reduce((sum, r) => sum + r.amount, 0);
            const sent = await this.sendTax(actor, pin, debt, "Fbay sales tax owed from earlier purchases", 1);
            if (sent.ok) {
                const mark = this.db.prepare("UPDATE taxes SET status = 'paid', exchange_id = ?, error = NULL WHERE id = ?");
                for (const r of earlier) mark.run(sent.exchangeId, r.id);
            }
        }
        return paid;
    }

    /**
     * One tax transfer to the pool, tried up to `tries` times a moment apart.
     * @returns {Promise<{ok: boolean, exchangeId: number|null, error: string|null}>}
     */
    async sendTax(actor, pin, amount, reason, tries = 3) {
        let error = null;
        for (let i = 1; i <= tries; i++) {
            try {
                const exchangeId = await this.formbar.transfer({ auth: actor.auth, fromId: actor.id, pin, toId: this.taxPoolId, toType: "pool", offer: { 0: amount }, reason });
                return { ok: true, exchangeId: exchangeId ?? null, error: null };
            } catch (err) {
                error = String(err.message).slice(0, 500);
                if (i < tries) await new Promise((r) => setTimeout(r, TAX_RETRY_MS * i));
            }
        }
        return { ok: false, exchangeId: null, error };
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
     * Amazon-style star rating for a user: the average of the 1 to 5 star reviews they got.
     * @param {number} userId
     * @returns {{average: number|null, count: number, breakdown: Record<number, number>, unpaid: number}}
     */
    feedbackSummary(userId) {
        // One rating for the whole account: Fbay ratings, Formhire reviews, and 1-star penalties.
        const rows = this.db
            .prepare(`SELECT ${starsSql()} AS stars, COUNT(*) AS n FROM feedback WHERE to_id = ? GROUP BY 1`)
            .all(userId)
            .concat(...this.ratingSources.map((src) => src.stars(userId)));
        const breakdown = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
        let count = 0;
        let total = 0;
        for (const r of rows) {
            breakdown[r.stars] += r.n;
            count += r.n;
            total += r.stars * r.n;
        }
        const unpaid = this.db.prepare("SELECT COUNT(*) AS n FROM listings WHERE winner_id = ? AND status = 'unpaid'").get(userId).n + this.ratingSources.reduce((n, src) => n + src.unpaid(userId), 0);
        // 1-star ratings for not paying, on Fbay or Formhire.
        const penalties = this.penalties.count(userId);
        breakdown[1] += penalties;
        count += penalties;
        total += penalties;
        return {
            average: count ? Math.round((total / count) * 10) / 10 : null,
            count,
            breakdown,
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
     * Tell everyone watching a listing about it (except the people in skip, who get their own notice).
     * @param {Object} row - Listing row.
     * @param {string} type
     * @param {string} message
     * @param {number[]} [skip]
     */
    notifyWatchers(row, type, message, skip = []) {
        const ids = this.db.prepare("SELECT user_id FROM watchlist WHERE listing_id = ?").all(row.id).map((r) => r.user_id);
        for (const id of ids) {
            if (id === row.seller_id || skip.includes(id)) continue;
            this.notify(id, type, message, row.id);
        }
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
        setImmediate(() => this.processPayouts().catch((err) => console.error("[fbay] payouts failed", err)));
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
        setImmediate(() => this.processPayouts().catch((err) => console.error("[fbay] payouts failed", err)));
    }

    /**
     * Whether someone may see a listing: everyone for a public listing; for a private one only the
     * seller and the user IDs the seller chose (admins too, when the caller says so).
     * @param {Object} row
     * @param {number} [viewerId]
     * @param {{admin?: boolean}} [opts]
     * @returns {boolean}
     */
    canView(row, viewerId, { admin = false } = {}) {
        const allowed = allowedViewers(row);
        if (!allowed || admin) return true;
        return viewerId != null && (viewerId === row.seller_id || allowed.includes(viewerId));
    }

    /**
     * Load a listing row this viewer may see, or throw 404 (a private listing looks like it doesn't exist).
     * @param {number} listingId
     * @param {number} [viewerId]
     * @param {{admin?: boolean}} [opts]
     * @returns {Object}
     */
    getVisibleRow(listingId, viewerId, opts = {}) {
        const row = this.getRow(listingId);
        if (!this.canView(row, viewerId, opts)) throw new MarketError("Listing not found.", 404);
        return row;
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
            // "Price dropped" chip for a few days after the seller lowers the price.
            priceDropped: Boolean(row.price_dropped_at && Date.now() - new Date(row.price_dropped_at).getTime() < PRICE_DROP_SHOW_MS),
            // Auto Price Drop is only shown to the seller, so buyers don't just wait for it.
            autoReduce:
                viewerId === row.seller_id && row.reduce_max ? { on: Boolean(row.reduce_next_at), by: row.reduce_by, days: row.reduce_days, max: row.reduce_max, nextAt: row.reduce_next_at } : null,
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
            tags: rowTags(row),
            private: Boolean(allowedViewers(row)),
            // Only the seller sees who a private listing is shared with.
            allowedViewers:
                viewerId === row.seller_id && allowedViewers(row) ? allowedViewers(row).map((id) => ({ id, displayName: this.userName(id) })) : null,
            // Sellers never see their own listing as promoted (it isn't moved up for them either),
            // so looking at it doesn't use their impressions. They see how it's going instead.
            promoted: isPromoted(row) && viewerId !== row.seller_id,
            promotion:
                viewerId === row.seller_id && Number(row.promo_impressions) > 0
                    ? { running: isPromoted(row), impressions: Number(row.promo_impressions), impressionsLeft: Number(row.promo_impressions_left) }
                    : null,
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
     * What an auction's price should be from its bids: the starting price with one bidder;
     * otherwise the runner-up's max plus one increment, but never more than the leader's max. And
     * never less than the leader's own highest plain bid, since a plain bid is a price they chose.
     * @param {Object} row - Listing row.
     * @param {{bidderId: number, max: number}[]} standings - From maxBids().
     * @returns {number|null}
     */
    priceFromMaxBids(row, standings) {
        if (!standings.length) return null;
        const [leader, runnerUp] = standings;
        const base = runnerUp ? Math.min(leader.max, runnerUp.max + row.min_increment) : Math.min(row.start_price, leader.max);
        const ownBid = this.db.prepare("SELECT MAX(amount) AS amount FROM bids WHERE listing_id = ? AND bidder_id = ? AND auto = 0").get(row.id, leader.bidderId)?.amount ?? 0;
        return Math.max(base, Math.min(Number(ownBid), leader.max));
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
    browse(q, viewerId, { viewer = null } = {}) {
        const where = ["status = 'active'", PRIVATE_FILTER_SQL];
        const params = [viewerId ?? null, viewerId ?? null];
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
        if (q.tag && Object.hasOwn(LISTING_TAGS, q.tag)) {
            where.push("tags LIKE ?");
            params.push(`%"${q.tag}"%`);
        }
        if (q.sellerId) {
            where.push("seller_id = ?");
            params.push(Number(q.sellerId));
        }
        const priceExpr = "COALESCE(CASE WHEN type = 'auction' THEN COALESCE(current_bid, start_price) WHEN type = 'sale' THEN (price * (100 - discount_percent)) / 100 ELSE price END, 0)";
        // Budget filter. Trades have no price, so a price range leaves them out.
        const minPrice = Number.parseInt(q.minPrice, 10);
        const maxPrice = Number.parseInt(q.maxPrice, 10);
        if (minPrice > 0) {
            where.push(`type != 'trade' AND ${priceExpr} >= ?`);
            params.push(minPrice);
        }
        if (maxPrice > 0) {
            where.push(`type != 'trade' AND ${priceExpr} <= ?`);
            params.push(maxPrice);
        }
        const sorts = {
            newest: "created_at DESC",
            ending: "CASE WHEN ends_at IS NULL THEN 1 ELSE 0 END, ends_at ASC, created_at DESC",
            price_low: `${priceExpr} ASC, created_at DESC`,
            price_high: `${priceExpr} DESC, created_at DESC`,
            popular: "(views + bid_count * 5) DESC, created_at DESC",
        };
        // Promoted listings come first (except on a seller's profile list, and never the viewer's
        // own), then the chosen sort.
        const promotedFirst = q.sellerId ? "" : "CASE WHEN promo_impressions_left > 0 AND seller_id IS NOT ? THEN 0 ELSE 1 END, ";
        const orderParams = q.sellerId ? [] : [viewerId ?? null];
        const order = promotedFirst + (sorts[q.sort] || sorts.newest);
        const pageSize = Math.min(50, Math.max(1, Number(q.pageSize) || 5));
        const total = this.db.prepare(`SELECT COUNT(*) AS n FROM listings WHERE ${where.join(" AND ")}`).get(...params).n;
        const pages = Math.max(1, Math.ceil(total / pageSize));
        const page = Math.min(pages, Math.max(1, Number(q.page) || 1));
        const rows = this.db
            .prepare(`SELECT * FROM listings WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ? OFFSET ?`)
            .all(...params, ...orderParams, pageSize, (page - 1) * pageSize);
        if (viewer && !q.sellerId) this.countPromoImpressions(rows, viewer, viewerId);
        return { listings: rows.map((r) => this.present(this.getRow(r.id), viewerId)), total, page, pages };
    }

    /**
     * Count an impression for each promoted listing a viewer is shown (not their own, and not again
     * within PROMOTE_REPEAT_MS, so reloading can't drain someone's promotion). When a listing's
     * impressions run out, its promotion ends and the seller is told.
     * @param {Object[]} rows - Listing rows being shown.
     * @param {string} viewer - Who is looking (IP and account).
     * @param {number} [viewerId]
     */
    countPromoImpressions(rows, viewer, viewerId) {
        const nowMs = Date.now();
        if (this.promoSeen.size > 20000) {
            for (const [key, at] of this.promoSeen) if (nowMs - at > PROMOTE_REPEAT_MS) this.promoSeen.delete(key);
        }
        for (const row of rows) {
            if (!isPromoted(row) || row.seller_id === viewerId) continue;
            const key = `${viewer}|${row.id}`;
            if (nowMs - (this.promoSeen.get(key) || 0) < PROMOTE_REPEAT_MS) continue;
            this.promoSeen.set(key, nowMs);
            this.db.prepare("UPDATE listings SET promo_impressions_left = promo_impressions_left - 1 WHERE id = ? AND promo_impressions_left > 0").run(row.id);
            if (this.getRow(row.id).promo_impressions_left <= 0) {
                this.notify(row.seller_id, "promotion_finished", `The promotion for ${row.title} has used all its impressions.`, row.id);
            }
        }
    }

    /**
     * Full listing detail, including bid history and the offers this viewer may see.
     * @param {number} listingId
     * @param {number} [viewerId]
     * @param {{countView?: boolean, admin?: boolean, viewer?: string}} [opts] - viewer is who is
     *   looking (IP and account): when given, their repeat views within VIEW_REPEAT_MS don't count.
     * @returns {Object}
     */
    detail(listingId, viewerId, { countView = false, admin = false, viewer = null } = {}) {
        let row = this.getVisibleRow(listingId, viewerId, { admin });
        if (countView && viewerId !== row.seller_id && this.firstView(viewer, row.id)) {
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
        listing.canRemind = isSeller && row.status === "awaiting_payment" && !listing.canCancelUnpaid && (!row.reminded_at || Date.now() - new Date(row.reminded_at).getTime() >= REMIND_HOURS * 3600_000);
        if (row.status === "awaiting_payment") {
            listing.tax = this.taxFor(row.final_price);
        } else if (listing.price != null && viewerId) {
            listing.tax = this.taxFor(listing.price);
        }
        return listing;
    }

    /**
     * Whether this look at a listing counts as a view: not when the same viewer already looked
     * within VIEW_REPEAT_MS. Without a viewer (tests, older callers) every look counts.
     * @param {string|null} viewer
     * @param {number} listingId
     * @returns {boolean}
     */
    firstView(viewer, listingId) {
        if (!viewer) return true;
        const nowMs = Date.now();
        if (this.viewSeen.size > 20000) {
            for (const [key, at] of this.viewSeen) if (nowMs - at > VIEW_REPEAT_MS) this.viewSeen.delete(key);
        }
        const key = `${viewer}|${listingId}`;
        if (nowMs - (this.viewSeen.get(key) || 0) < VIEW_REPEAT_MS) return false;
        this.viewSeen.set(key, nowMs);
        return true;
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
        const tags = checkTags(input.tags);
        const allowed = input.private ? checkAllowedViewers(input.allowedIds, actor.id) : null;

        let price = null;
        let reduce = null;
        let acceptOffers = 0;
        let startPrice = null;
        let minIncrement = null;
        let endsAt = null;
        let tradeWants = "";

        if (type === "sale") {
            price = int(input.price, "Price", 1, 10_000_000);
            acceptOffers = input.acceptOffers ? 1 : 0;
            if (input.autoReduce) reduce = checkAutoReduce(input.autoReduce, { price });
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
                    quantity, price, accept_offers, start_price, min_increment, ends_at, trade_wants, status, escrow_exchange_id, photos, tags, allowed_viewers, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?)`
            )
            .run(
                actor.id, type, title, description, category, itemId, item.name, item.description || "", item.image_url || "",
                quantity, price, acceptOffers, startPrice, minIncrement, endsAt, tradeWants, exchangeId, JSON.stringify(photos), JSON.stringify(tags), allowed ? JSON.stringify(allowed) : null, t, t
            );
        const listingId = Number(result.lastInsertRowid);
        if (reduce) this.saveAutoReduce(listingId, reduce);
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
        this.notifyWatchers(row, "watch_sold", `${row.title}, which you were watching, has ${what === "traded" ? "been traded" : "sold"}.`, [buyerId]);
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
        const warning = row.type === "auction" ? ` If you don't, you'll get a 1-star rating and be banned from Fbay for shill bidding. Paying within a week of the ban lifts it.` : "";
        this.notify(winnerId, "pay", `You won ${row.title}! Pay ${amount} digipogs within ${this.paymentHours} hours to get it.${warning}`, row.id);
        this.notify(row.seller_id, "awaiting_payment", `${this.userName(winnerId)} won ${row.title} for ${amount} digipogs. Waiting for them to pay.`, row.id);
        emitMarket(row.id, "awaiting_payment");
    }

    /**
     * Buy a sale listing, or an auction's Buy It Now before anyone has bid.
     * @param {Actor} actor
     * @param {number} listingId
     * @param {string} pin
     * @param {string} [promoCode]
     * @param {number|null} [expectedPrice] - The listed price the buyer saw. When given, the purchase
     *   only goes through at that price, so a seller taking a discount off mid-checkout can't
     *   charge more than the buyer agreed to.
     * @returns {Promise<Object>}
     */
    async buyNow(actor, listingId, pin, promoCode = null, expectedPrice = null) {
        this.assertEscrowReady();
        const p = pinValue(pin);
        const promo = this.promo(promoCode, actor.id);
        const expected = expectedPrice == null || expectedPrice === "" ? null : int(expectedPrice, "Price", 0);
        return this.withPayer(actor.id, () => this.withPromo(promo, actor.id, () => this.withLock(`listing:${listingId}`, async () => {
            const row = this.getVisibleRow(listingId, actor.id);
            const why = this.buyBlocker(row, actor.id);
            if (why) throw new MarketError(why);

            const price = currentPrice(row);
            if (expected != null && price !== expected) throw new MarketError(`The price of ${row.title} changed to ${price} digipogs. Check it and try again.`, 409);
            const { charge } = await this.collectPayment(actor, p, row, price, promo);
            this.complete(row, actor.id, charge);
            this.db.prepare("DELETE FROM cart_items WHERE user_id = ? AND listing_id = ?").run(actor.id, row.id);
            return this.detail(row.id, actor.id);
        })));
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
     * What the same Formbar item (and, to compare, its category) has sold for lately, per one of
     * it, for the price check on the Sell page. Only prices: never who bought or sold.
     * @param {*} itemId
     * @param {*} category
     */
    priceCheck(itemId, category) {
        const since = new Date(Date.now() - PRICE_CHECK_DAYS * 24 * 60 * 60 * 1000).toISOString();
        const sales = (column, value) =>
            this.db
                .prepare(`SELECT final_price AS price, quantity, updated_at AS at FROM listings WHERE status = 'sold' AND final_price > 0 AND quantity > 0 AND ${column} = ? AND updated_at >= ? ORDER BY updated_at DESC LIMIT 50`)
                .all(value, since);
        const summary = (list) => {
            if (!list.length) return null;
            const each = list.map((s) => Math.max(1, Math.round(s.price / s.quantity))).sort((a, b) => a - b);
            const mid = Math.floor(each.length / 2);
            return {
                count: list.length,
                low: each[0],
                high: each[each.length - 1],
                typical: each.length % 2 ? each[mid] : Math.round((each[mid - 1] + each[mid]) / 2),
                recent: list.slice(0, 5).map((s) => ({ each: Math.max(1, Math.round(s.price / s.quantity)), quantity: s.quantity, at: s.at })),
            };
        };
        const id = Number(itemId);
        return {
            days: PRICE_CHECK_DAYS,
            item: Number.isInteger(id) && id > 0 ? summary(sales("item_id", id)) : null,
            category: CATEGORIES.includes(category) ? summary(sales("category", category)) : null,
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
        const row = this.getVisibleRow(listingId, actor.id);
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
     * @param {string} [input.promoCode]
     * @returns {Promise<{bought: Object[], failed: Object[], paid: number, discount: number, cart: Object}>}
     */
    async checkout(actor, input) {
        this.assertEscrowReady();
        const p = pinValue(input.pin);
        const promo = this.promo(input.promoCode, actor.id);
        const raw = Array.isArray(input.listingIds) ? input.listingIds : [];
        const ids = [...new Set(raw.map((id) => int(id, "Listing ID", 1)))];
        if (!ids.length) throw new MarketError("Your cart is empty.");
        if (ids.length > MAX_CART_ITEMS) throw new MarketError(`You can buy up to ${MAX_CART_ITEMS} listings at once.`);
        const expected = int(input.expectedTotal, "Total", 0);

        return this.withPayer(actor.id, () => this.withPromo(promo, actor.id, () => this.withLocks(
            ids.map((id) => `listing:${id}`),
            async () => {
                const rows = ids.map((id) => this.getVisibleRow(id, actor.id));
                const inCart = this.db.prepare("SELECT 1 FROM cart_items WHERE user_id = ? AND listing_id = ?");
                for (const row of rows) {
                    if (!inCart.get(actor.id, row.id)) throw new MarketError(`${row.title} is not in your cart.`, 409);
                    const why = this.buyBlocker(row, actor.id);
                    if (why) throw new MarketError(`${row.title} can't be bought any more. ${why}`, 409);
                }
                const priced = rows.map((row) => {
                    return { row, ...this.priceWithPromo(currentPrice(row), promo) };
                });
                const total = priced.reduce((sum, x) => sum + x.price, 0);
                if (total !== expected) throw new MarketError("Prices in your cart changed. Check your cart and try again.", 409);
                const toPay = priced.reduce((sum, x) => sum + x.charge, 0);

                await this.formbar.verifyPin(actor.auth, actor.id, p);
                await this.assertCanCover(actor, toPay);

                const bySeller = new Map();
                for (const x of priced) {
                    if (!bySeller.has(x.row.seller_id)) bySeller.set(x.row.seller_id, []);
                    bySeller.get(x.row.seller_id).push(x);
                }

                const bought = [];
                const failed = [];
                let firstError = null;
                for (const [sellerId, group] of bySeller) {
                    const amount = group.reduce((sum, x) => sum + x.sellerGets, 0);
                    const promoNote = promo && group.some((x) => x.discount) ? ` (promo ${promo.code})` : "";
                    const reason = (group.length === 1 ? `Fbay: bought ${group[0].row.title}` : `Fbay: bought ${group.length} items from your listings`) + promoNote;
                    try {
                        await this.formbar.transfer({ auth: actor.auth, fromId: actor.id, pin: p, toId: sellerId, offer: { 0: amount }, reason });
                    } catch (err) {
                        firstError ??= err;
                        console.warn(`[fbay] cart payment of ${amount} from user ${actor.id} to seller ${sellerId} failed: ${err.message}`);
                        for (const x of group) failed.push({ id: x.row.id, title: x.row.title, price: x.charge, error: err.message });
                        continue;
                    }
                    for (const x of group) {
                        this.complete(x.row, actor.id, x.charge);
                        this.recordPromo(promo, x.row.id, actor.id, x.discount);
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
                    bought: bought.map((x) => ({ id: x.row.id, title: x.row.title, price: x.charge })),
                    failed,
                    paid: bought.reduce((sum, x) => sum + x.charge, 0),
                    discount: bought.reduce((sum, x) => sum + x.discount, 0),
                    cart: this.cart(actor),
                };
            }
        )));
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
            const before = Math.floor((row.price * (100 - row.discount_percent)) / 100);
            if (price < before) this.db.prepare("UPDATE listings SET price_dropped_at = ? WHERE id = ?").run(now(), row.id);
            if (price < before) this.notifyWatchers(row, "price_drop", `Price drop: ${row.title} is now ${price} digipogs (was ${before}).`);
            emitMarket(row.id, "discount");
            return this.detail(row.id, actor.id);
        });
    }

    /**
     * Seller changes the price of their active Buy It Now listing (any discount still applies on top).
     * Watchers hear about it when the price goes down.
     * @param {Actor} actor
     * @param {number} listingId
     * @param {number} newPrice
     * @returns {Promise<Object>}
     */
    async setPrice(actor, listingId, newPrice) {
        const price = int(newPrice, "Price", 1, 10_000_000);
        return this.withLock(`listing:${listingId}`, async () => {
            const row = this.getRow(listingId);
            if (row.seller_id !== actor.id) throw new MarketError("Only the seller can change the price.", 403);
            this.assertActive(row);
            if (row.type !== "sale") throw new MarketError("Only fixed-price listings can have their price changed.");
            const pending = this.db.prepare("SELECT 1 FROM offers WHERE listing_id = ? AND status = 'pending'").get(row.id);
            if (pending) throw new MarketError("Answer the offers on this listing before changing its price.");
            const shown = (p) => Math.floor((p * (100 - row.discount_percent)) / 100);
            if (shown(price) < 1) throw new MarketError("With the discount, that price would be less than 1 digipog.");
            this.db.prepare("UPDATE listings SET price = ?, updated_at = ? WHERE id = ?").run(price, now(), row.id);
            if (shown(price) < shown(row.price)) {
                this.db.prepare("UPDATE listings SET price_dropped_at = ? WHERE id = ?").run(now(), row.id);
                this.notifyWatchers(row, "price_drop", `Price drop: ${row.title} is now ${shown(price)} digipogs (was ${shown(row.price)}).`);
            }
            emitMarket(row.id, "price");
            return this.detail(row.id, actor.id);
        });
    }

    /** Start a listing's Auto Price Drop, or turn it off with null. */
    saveAutoReduce(listingId, reduce) {
        this.db
            .prepare("UPDATE listings SET reduce_by = ?, reduce_days = ?, reduce_max = ?, reduce_next_at = ? WHERE id = ?")
            .run(reduce?.by ?? null, reduce?.days ?? null, reduce?.max ?? null, reduce ? daysFromNow(reduce.days) : null, listingId);
    }

    /**
     * Seller sets up (or turns off) Auto Price Drop on their active Buy It Now listing: its
     * discount grows every few days, up to the biggest discount they allow. The price they set
     * never changes, so buyers see it crossed out.
     * @param {Actor} actor
     * @param {number} listingId
     * @param {{by: number, days: number, max: number}|null} input - null turns it off.
     * @returns {Promise<Object>}
     */
    async setAutoReduce(actor, listingId, input) {
        return this.withLock(`listing:${listingId}`, async () => {
            const row = this.getRow(listingId);
            if (row.seller_id !== actor.id) throw new MarketError("Only the seller can discount this listing.", 403);
            this.assertActive(row);
            if (row.type !== "sale") throw new MarketError("Only fixed-price listings can have Auto Price Drop.");
            this.saveAutoReduce(row.id, input && checkAutoReduce(input, row));
            return this.detail(row.id, actor.id);
        });
    }

    /**
     * Grow the discount of every listing whose Auto Price Drop is due. A listing with offers
     * waiting is left until the seller answers them, the same as changing its price by hand. If
     * Fbay was off for a while, the discount still only grows once. Called on a timer.
     */
    async reducePrices() {
        const due = this.db.prepare("SELECT id FROM listings WHERE type = 'sale' AND status = 'active' AND reduce_max IS NOT NULL AND reduce_next_at <= ?").all(now());
        for (const { id } of due) {
            await this.withLock(`listing:${id}`, async () => {
                const row = this.getRow(id);
                if (row.status !== "active" || !row.reduce_max || !row.reduce_next_at || row.reduce_next_at > now()) return;
                if (this.db.prepare("SELECT 1 FROM offers WHERE listing_id = ? AND status = 'pending'").get(id)) return;
                const discount = Number(row.discount_percent) || 0;
                const next = { ...row, discount_percent: Math.min(row.reduce_max, discount + row.reduce_by) };
                const [before, price] = [currentPrice(row), currentPrice(next)];
                // The seller may have picked a bigger discount, or a lower price, by hand since.
                const more = next.discount_percent > discount && price >= 1;
                const done = !more || next.discount_percent === row.reduce_max;
                this.db.prepare("UPDATE listings SET reduce_next_at = ? WHERE id = ?").run(done ? null : daysFromNow(row.reduce_days), id);
                if (!more) return;
                const t = now();
                this.db.prepare("UPDATE listings SET discount_percent = ?, updated_at = ? WHERE id = ?").run(next.discount_percent, t, id);
                if (price < before) {
                    this.db.prepare("UPDATE listings SET price_dropped_at = ? WHERE id = ?").run(t, id);
                    this.notifyWatchers(row, "price_drop", `Price drop: ${row.title} is now ${price} digipogs (was ${before}).`);
                }
                this.notify(row.seller_id, "price_reduced", `${row.title} is now ${next.discount_percent}% off (${price} digipogs) from Auto Price Drop.${done ? " That's your biggest discount, so it won't drop again." : ""}`, id);
                emitMarket(id, "discount");
            });
        }
    }

    /**
     * Seller nudges a buyer who hasn't paid yet. At most once every REMIND_HOURS per listing.
     * @param {Actor} actor
     * @param {number} listingId
     * @returns {Object} The listing.
     */
    remindBuyer(actor, listingId) {
        const row = this.getRow(listingId);
        if (row.seller_id !== actor.id) throw new MarketError("Only the seller can send a reminder.", 403);
        if (row.status !== "awaiting_payment") throw new MarketError("This listing is not waiting for payment.");
        const left = new Date(row.pay_by).getTime() - Date.now();
        if (left <= 0) throw new MarketError("The time to pay is over.");
        if (row.reminded_at && Date.now() - new Date(row.reminded_at).getTime() < REMIND_HOURS * 3600_000) {
            throw new MarketError(`You can send one reminder every ${REMIND_HOURS} hours.`);
        }
        const hours = Math.max(1, Math.round(left / 3600_000));
        this.db.prepare("UPDATE listings SET reminded_at = ? WHERE id = ?").run(now(), row.id);
        this.notify(row.winner_id, "pay", `Reminder from ${actor.displayName}: please pay for ${row.title}. You have about ${hours} hour${hours === 1 ? "" : "s"} left.`, row.id);
        return this.detail(row.id, actor.id);
    }

    /**
     * Timed notices: watchers hear when an auction is about to end, and sellers hear when a
     * Buy It Now or offer buyer ran out of time to pay (auctions are handled by Admin.banUnpaidWinners).
     * Called on a timer.
     */
    sendTimedNotices() {
        const soon = new Date(Date.now() + ENDING_SOON_MINUTES * 60_000).toISOString();
        const ending = this.db
            .prepare("SELECT * FROM listings WHERE type = 'auction' AND status = 'active' AND ending_soon_sent = 0 AND ends_at > ? AND ends_at <= ?")
            .all(now(), soon);
        for (const row of ending) {
            this.db.prepare("UPDATE listings SET ending_soon_sent = 1 WHERE id = ?").run(row.id);
            const bid = row.current_bid ?? row.start_price;
            this.notifyWatchers(row, "ending_soon", `${row.title} ends in under ${ENDING_SOON_MINUTES} minutes. The bid is ${bid} digipogs.`, [row.high_bidder_id]);
        }
        const late = this.db
            .prepare("SELECT * FROM listings WHERE type != 'auction' AND status = 'awaiting_payment' AND unpaid_notice_sent = 0 AND pay_by <= ?")
            .all(now());
        for (const row of late) {
            this.db.prepare("UPDATE listings SET unpaid_notice_sent = 1 WHERE id = ?").run(row.id);
            this.notify(row.seller_id, "unpaid", `${this.userName(row.winner_id)} didn't pay for ${row.title} in time. You can cancel the sale from the listing page to get the item back.`, row.id);
        }
    }

    /**
     * Change a listing's tags. The seller can change the tags on their own active listing (up to
     * MAX_SELLER_TAGS, and never the admin-only ones, which stay as an admin left them). An admin can
     * set any tags on any listing.
     * @param {Actor} actor
     * @param {number} listingId
     * @param {string[]} tags
     * @param {{admin?: boolean}} [opts]
     * @returns {Object} The listing.
     */
    setTags(actor, listingId, tags, { admin = false } = {}) {
        const row = this.getRow(listingId);
        let next;
        if (admin) {
            next = checkTags(tags, { admin: true });
        } else {
            if (row.seller_id !== actor.id) throw new MarketError("Only the seller can change this listing's tags.", 403);
            this.assertActive(row);
            const kept = rowTags(row).filter((k) => LISTING_TAGS[k].adminOnly);
            next = checkTags([...checkTags(tags), ...kept], { admin: true });
        }
        this.db.prepare("UPDATE listings SET tags = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(next), now(), row.id);
        emitMarket(row.id, "tags");
        return this.detail(row.id, actor.id);
    }

    /**
     * The seller buys impressions to promote an active listing, like an ad: it shows at the top of
     * browse and search with a "Promoted" tag until they're used up. The payment goes straight to
     * the tax pool (Fbay never holds digipogs) and isn't refunded if the listing sells or ends
     * first. Promoting again adds more impressions.
     * @param {Actor} actor
     * @param {number} listingId
     * @param {number} impressions
     * @param {string} pin
     * @returns {Promise<Object>}
     */
    async promote(actor, listingId, impressions, pin) {
        const n = int(impressions, "Impressions", 1, PROMOTE_MAX_IMPRESSIONS);
        const p = pinValue(pin);
        if (!this.taxPoolId) throw new MarketError("Promoting is switched off: no pool is set up (poolId in config.js).", 503);
        return this.withLock(`listing:${listingId}`, async () => {
            const row = this.getRow(listingId);
            if (row.seller_id !== actor.id) throw new MarketError("Only the seller can promote this listing.", 403);
            this.assertActive(row);
            if (allowedViewers(row)) throw new MarketError("Private listings can't be promoted. Only the people you picked can see them.");
            if (Number(row.promo_impressions_left) + n > PROMOTE_MAX_IMPRESSIONS) {
                throw new MarketError(`A listing can have up to ${PROMOTE_MAX_IMPRESSIONS} impressions waiting. This one has ${row.promo_impressions_left} left.`);
            }
            const cost = n * PROMOTE_POGS_PER_IMPRESSION;
            const balance = await this.formbar.balance(actor.auth, actor.id);
            if (balance < cost) throw new MarketError(`${n} impressions cost ${cost} digipogs, but you only have ${balance}.`);
            const exchangeId = await this.formbar.transfer({
                auth: actor.auth,
                fromId: actor.id,
                pin: p,
                toId: this.taxPoolId,
                toType: "pool",
                offer: { 0: cost },
                reason: `Fbay promoted listing: ${row.title} (${n} impressions)`,
            });
            const t = now();
            this.db
                .prepare("UPDATE listings SET promo_impressions = promo_impressions + ?, promo_impressions_left = promo_impressions_left + ?, updated_at = ? WHERE id = ?")
                .run(n, n, t, row.id);
            this.db.prepare("INSERT INTO promotions (listing_id, seller_id, impressions, cost, exchange_id, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(row.id, actor.id, n, cost, exchangeId ?? null, t);
            emitMarket(row.id, "promoted");
            return this.detail(row.id, actor.id);
        });
    }

    /**
     * A seller's promoted listings, for the Ads tab: each listing they've ever promoted, newest
     * first, with what they've spent on it and whether it's still running.
     * @param {number} userId
     * @returns {Object[]}
     */
    myPromotions(userId) {
        const rows = this.db
            .prepare(
                `SELECT listing_id, SUM(cost) AS spent, COUNT(*) AS times, MAX(created_at) AS last_at
                 FROM promotions WHERE seller_id = ? GROUP BY listing_id ORDER BY last_at DESC LIMIT 100`
            )
            .all(userId);
        return rows.map((p) => {
            const row = this.getRow(p.listing_id);
            const left = Number(row.promo_impressions_left);
            return {
                listing: this.present(row, userId),
                status: isPromoted(row) ? "running" : left > 0 ? "ended_early" : "finished",
                impressions: Number(row.promo_impressions),
                impressionsLeft: left,
                spent: Number(p.spent),
                times: Number(p.times),
                lastAt: p.last_at,
            };
        });
    }

    /**
     * Pay for an auction win or an accepted offer.
     * @param {Actor} actor
     * @param {number} listingId
     * @param {string} pin
     * @param {string} [promoCode]
     * @returns {Promise<Object>}
     */
    async pay(actor, listingId, pin, promoCode = null) {
        const p = pinValue(pin);
        const promo = this.promo(promoCode, actor.id);
        return this.withPayer(actor.id, () => this.withPromo(promo, actor.id, () => this.withLock(`listing:${listingId}`, async () => {
            const row = this.getRow(listingId);
            if (row.status !== "awaiting_payment") throw new MarketError("There is nothing to pay on this listing.");
            if (row.winner_id !== actor.id) throw new MarketError("Only the winner can pay for this listing.", 403);
            const { charge } = await this.collectPayment(actor, p, row, row.final_price, promo);
            const offer = row.accepted_offer_id ? this.db.prepare("SELECT * FROM offers WHERE id = ?").get(row.accepted_offer_id) : null;
            this.complete(row, actor.id, charge, offer);
            return this.detail(row.id, actor.id);
        })));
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
            this.markUnpaid(row, `You did not pay for ${row.title} in time, so the seller canceled the sale.`);
            return this.detail(row.id, actor.id);
        });
    }

    /**
     * Call off a sale the winner did not pay for: the item goes back to the seller, any items the
     * buyer offered go back to the buyer, and the buyer gets an unpaid mark. Call inside the listing's lock.
     * @param {Object} row - A listing awaiting payment.
     * @param {string} message - What to tell the winner.
     */
    markUnpaid(row, message) {
        this.db.prepare("UPDATE listings SET status = 'unpaid', updated_at = ? WHERE id = ?").run(now(), row.id);
        this.queuePayout(row.seller_id, { [row.item_id]: row.quantity }, `Fbay: unpaid item returned (${row.title})`, row.id);
        const offer = row.accepted_offer_id ? this.db.prepare("SELECT * FROM offers WHERE id = ?").get(row.accepted_offer_id) : null;
        if (offer) this.closeOffer(row, offer, "canceled", "It was not paid for in time.");
        this.notify(row.winner_id, "unpaid", message, row.id);
        // Not paying (and, for an auction, shill bidding) puts a 1-star rating on the winner's account.
        const kind = row.type === "auction" ? "shill" : "unpaid";
        if (row.winner_id !== this.formbar?.escrowId && this.penalties.rate(row.winner_id, kind, row.id, row.title)) {
            this.notify(row.winner_id, "unpaid", `You got a 1-star rating on your account for ${kind === "shill" ? "shill bidding" : "not paying"} on ${row.title}.`, row.id);
        }
        emitMarket(row.id, "unpaid");
    }

    /**
     * Bid on an auction. Two kinds of bid:
     * - A plain bid (the default) is the price the bidder offers: if it takes the lead, that's the
     *   new price.
     * - A max bid (opts.max) is the most the bidder will pay, eBay style: Fbay bids for them, only
     *   as much as it takes to keep them on top, up to that max. Nobody else sees it, and the
     *   leader can raise it without raising the price.
     * Either way, if someone else's max is higher, their max bids back automatically just above
     * the new bid. Nothing is charged now: Fbay checks the PIN and that the bidder could pay the
     * whole amount, and the winner pays the final price when the auction ends. Bids in the last 30
     * seconds push the end back.
     * @param {Actor} actor
     * @param {number} listingId
     * @param {number} amount - The bid, or the max for a max bid.
     * @param {string} pin
     * @param {{max?: boolean}} [opts]
     * @returns {Promise<Object>}
     */
    async placeBid(actor, listingId, amount, pin, { max: isMax = false } = {}) {
        this.assertEscrowReady();
        const p = pinValue(pin);
        const bid = int(amount, isMax ? "Max bid" : "Bid", 1, 10_000_000);
        return this.withLock(`listing:${listingId}`, async () => {
            const row = this.getVisibleRow(listingId, actor.id);
            this.assertActive(row);
            if (row.type !== "auction") throw new MarketError("Only auctions take bids.");
            if (row.seller_id === actor.id) throw new MarketError("You cannot bid on your own auction.");
            const before = this.maxBids(row.id, row.high_bidder_id);
            const leading = row.high_bidder_id === actor.id;
            const myMax = before.find((b) => b.bidderId === actor.id)?.max ?? 0;
            if (leading && isMax) {
                if (bid <= myMax) throw new MarketError(`You're already winning, with a max of ${myMax} digipogs. To raise it, enter more than that.`);
            } else {
                const minBid = this.nextMinBid(row);
                if (bid < minBid) throw new MarketError(`Your ${isMax ? "max bid" : "bid"} must be at least ${minBid} digipogs.`);
            }
            await this.checkCanPay(actor, p, bid);

            const t = now();
            // A bidder's max is the most they've offered, whether as a max bid or a plain bid.
            this.db
                .prepare(
                    `INSERT INTO max_bids (listing_id, bidder_id, max_amount, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
                     ON CONFLICT (listing_id, bidder_id) DO UPDATE SET max_amount = excluded.max_amount, updated_at = excluded.updated_at`
                )
                .run(row.id, actor.id, Math.max(myMax, bid), t, t);

            let endsAt = row.ends_at;
            if (new Date(endsAt).getTime() - Date.now() < SNIPE_WINDOW_MS) {
                endsAt = new Date(Date.now() + SNIPE_WINDOW_MS).toISOString();
            }
            const addBid = this.db.prepare("INSERT INTO bids (listing_id, bidder_id, amount, auto, created_at) VALUES (?, ?, ?, ?, ?)");

            if (leading) {
                // Raising your own max changes nothing anyone else can see.
                if (isMax) {
                    this.db.prepare("UPDATE listings SET ends_at = ?, updated_at = ? WHERE id = ?").run(endsAt, t, row.id);
                    return this.detail(row.id, actor.id);
                }
                // A plain bid while winning raises the price to that bid.
                addBid.run(row.id, actor.id, bid, 0, t);
                this.db.prepare("UPDATE listings SET current_bid = ?, bid_count = bid_count + 1, ends_at = ?, updated_at = ? WHERE id = ?").run(bid, endsAt, t, row.id);
                this.notify(row.seller_id, "bid", `The bid on ${row.title} is now ${bid} digipogs.`, row.id);
                emitMarket(row.id, "bid");
                return this.detail(row.id, actor.id);
            }

            const standings = this.maxBids(row.id, row.high_bidder_id);
            const leader = standings[0];
            const previousLeader = row.high_bidder_id;
            let price;
            let added = 0;
            if (leader.bidderId === actor.id) {
                // They take the lead: a plain bid at what they bid, a max bid at as little as it takes.
                price = isMax ? Math.max(this.priceFromMaxBids(row, standings), Math.min(row.current_bid ?? 0, leader.max)) : bid;
                // The old leader's max bid all the way up first.
                const oldMax = before.find((b) => b.bidderId === previousLeader)?.max;
                if (previousLeader && oldMax > (row.current_bid ?? 0) && oldMax < price) {
                    addBid.run(row.id, previousLeader, oldMax, 1, t);
                    added++;
                }
                addBid.run(row.id, actor.id, price, 0, t);
                added++;
            } else {
                // Not enough: the leader's max bids back, just above it.
                price = Math.min(leader.max, bid + row.min_increment);
                addBid.run(row.id, actor.id, bid, 0, t);
                addBid.run(row.id, leader.bidderId, price, 1, t);
                added += 2;
            }
            this.db
                .prepare("UPDATE listings SET current_bid = ?, high_bidder_id = ?, bid_count = bid_count + ?, ends_at = ?, updated_at = ? WHERE id = ?")
                .run(price, leader.bidderId, added, endsAt, t, row.id);

            if (previousLeader && previousLeader !== leader.bidderId) {
                this.notify(previousLeader, "outbid", `You were outbid on ${row.title}. The bid is now ${price} digipogs.`, row.id);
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
            const row = this.getVisibleRow(listingId, actor.id);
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
                    const id = int(entry?.itemId, "Item", 1);
                    merged.set(id, (merged.get(id) || 0) + int(entry?.quantity, "Quantity", 1, 100000));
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
        const row = this.getVisibleRow(listingId, actor.id);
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
     * Leave a 1 to 5 star review for the other side of a finished sale.
     * @param {Actor} actor
     * @param {number} listingId
     * @param {number} stars - 1 (worst) to 5 (best).
     * @param {string} comment
     */
    leaveFeedback(actor, listingId, stars, comment) {
        const row = this.getRow(listingId);
        if (!this.canLeaveFeedback(row, actor.id)) throw new MarketError("You cannot leave feedback on this listing.");
        const s = Number(stars);
        if (!Number.isInteger(s) || s < 1 || s > 5) throw new MarketError("Pick a rating from 1 to 5 stars.");
        const toId = actor.id === row.seller_id ? row.winner_id : row.seller_id;
        // The old rating column (-1/0/1) is still filled in so older copies of Fbay can read the row.
        const legacy = s >= 4 ? 1 : s === 3 ? 0 : -1;
        this.db
            .prepare("INSERT INTO feedback (listing_id, from_id, to_id, rating, stars, comment, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
            .run(row.id, actor.id, toId, legacy, s, text(comment, 200), now());
        this.notify(toId, "feedback", `${actor.displayName} gave you ${s} star${s === 1 ? "" : "s"} for ${row.title}.`, row.id);
    }

    /**
     * Public seller/buyer profile.
     * @param {number} userId
     * @returns {Object}
     */
    profile(userId) {
        const id = int(userId, "User", 1);
        const feedback = this.reviewsFor(id);
        const stats = this.db
            .prepare(
                `SELECT
                    SUM(CASE WHEN status = 'active' AND allowed_viewers IS NULL THEN 1 ELSE 0 END) AS active,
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
            ...(this.profileExtras ? this.profileExtras(id) : {}),
        };
    }

    /**
     * Every rating someone got, on Fbay and Formhire, newest first: one list for both profiles.
     * @param {number} userId
     * @returns {Array<{stars: number, comment: string, site: "fbay"|"formhire", title: string, href: string|null, from: {id: number, displayName: string, avatar: string|null}, createdAt: string, auto?: boolean}>}
     */
    reviewsFor(userId) {
        const fbay = this.db
            .prepare(`SELECT f.*, ${starsSql("f.")} AS star_rating, l.title FROM feedback f JOIN listings l ON l.id = f.listing_id WHERE f.to_id = ? ORDER BY f.id DESC LIMIT 30`)
            .all(userId)
            .map((f) => ({
                stars: f.star_rating,
                comment: f.comment,
                site: "fbay",
                title: f.title,
                href: `#/listing/${f.listing_id}`,
                listingTitle: f.title,
                from: { id: f.from_id, displayName: this.userName(f.from_id), avatar: this.userAvatar(f.from_id) },
                createdAt: f.created_at,
            }));
        const others = [
            ...this.ratingSources.flatMap((src) => src.reviews(userId)),
            ...this.penalties.list(userId).map((p) => ({
                stars: 1,
                auto: true,
                comment: p.reason,
                site: p.site,
                title: p.title,
                href: null,
                listingTitle: p.title,
                from: { id: 0, displayName: p.site === "formhire" ? "Formhire" : "Fbay", avatar: null },
                createdAt: p.createdAt,
            })),
        ];
        if (!others.length) return fbay;
        return [...fbay, ...others].sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0)).slice(0, 30);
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
            // Things they've bought (newest first) that they haven't reviewed yet.
            awaitingReview: won.filter((r) => this.canLeaveFeedback(r, id)).map((r) => this.present(r, id)),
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

module.exports = { Market, MarketError, CATEGORIES, PROMOTE_POGS_PER_IMPRESSION, PROMOTE_MAX_IMPRESSIONS, LISTING_TAGS, MAX_SELLER_TAGS, MAX_ALLOWED_VIEWERS, AUTO_REDUCE_DAYS };
