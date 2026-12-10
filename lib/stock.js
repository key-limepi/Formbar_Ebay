const { now } = require("./db");
const { parseDesignId, designPhoto } = require("./designs");

/**
 * Listing photos come only from a stock photo library, never from users' own files or links.
 *
 * Fbay searches the library on the server and saves every photo it gets back in the stock_photos
 * table. A listing stores only those saved IDs (like "unsplash:abc123"), so the only pictures that
 * can ever appear on a listing are ones the library itself returned.
 *
 * Libraries:
 * - Unsplash, when UNSPLASH_ACCESS_KEY is set (free key from https://unsplash.com/developers).
 *   Searches use Unsplash's strictest content filter.
 * - Openverse otherwise (no key needed): openly licensed photographs (CC0, public domain or CC BY)
 *   with mature and sensitive results left out.
 */

const MAX_PHOTOS = 4;
const PAGE_SIZE = 20; // Openverse allows at most 20 per page without a key.
const CACHE_MS = 60 * 60 * 1000;
// Openverse takes about 10 seconds to answer a search nobody has made recently (then well under
// a second), so give the library plenty of time.
const SEARCH_TIMEOUT_MS = 25_000;
const ID_PATTERN = /^(unsplash|openverse):[A-Za-z0-9_-]{1,64}$/;
const ALLOWED_HOSTS = {
    unsplash: ["images.unsplash.com", "plus.unsplash.com"],
    openverse: ["api.openverse.org"],
};
const LICENSE_NAMES = { cc0: "CC0", pdm: "Public domain", by: "CC BY" };

class StockError extends Error {
    /**
     * @param {string} message
     * @param {number} [status]
     */
    constructor(message, status = 400) {
        super(message);
        this.name = "StockError";
        this.status = status;
        this.expose = true;
    }
}

/**
 * @typedef {Object} StockPhoto
 * @property {string} id - Fbay stock ID, e.g. "unsplash:abc123".
 * @property {string} thumb - Small picture URL (for cards and the picker).
 * @property {string} url - Large picture URL (for the listing page).
 * @property {string} alt
 * @property {{name: string, url: string}} credit - The photographer.
 * @property {{name: string, url: string}} source - Where the photo lives (Unsplash, Flickr...).
 * @property {string} license
 */

/**
 * @param {string} url
 * @param {string} provider
 * @returns {boolean} True when url is an https link on one of the provider's picture hosts.
 */
function isProviderUrl(url, provider) {
    try {
        const u = new URL(url);
        return u.protocol === "https:" && ALLOWED_HOSTS[provider].includes(u.hostname);
    } catch {
        return false;
    }
}

/** @returns {string} url, or "" unless it is a normal http(s) link. */
function safeLink(url) {
    try {
        const u = new URL(String(url || ""));
        return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : "";
    } catch {
        return "";
    }
}

/**
 * @param {Object} row - stock_photos row.
 * @returns {StockPhoto}
 */
function shape(row) {
    return {
        id: row.id,
        thumb: row.thumb_url,
        url: row.full_url,
        alt: row.alt,
        credit: { name: row.credit_name, url: row.credit_url },
        source: { name: row.source_name, url: row.source_url },
        license: row.license,
    };
}

/**
 * Look up saved stock photos for display.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {string[]} ids
 * @returns {StockPhoto[]} The ones that exist, in order.
 */
function stockPhotosFor(db, ids) {
    const get = db.prepare("SELECT * FROM stock_photos WHERE id = ?");
    return ids
        .map((id) => {
            if (String(id).startsWith("design:")) return designPhoto(id);
            const row = get.get(String(id));
            return row ? shape(row) : null;
        })
        .filter(Boolean);
}

/**
 * Check photo IDs sent with a new listing. Every one must be a photo Fbay got from the library.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {unknown} input
 * @returns {string[]} Unique, valid IDs in the order given.
 */
function checkStockIds(db, input) {
    if (input === undefined || input === null) return [];
    if (!Array.isArray(input)) throw new StockError("Photos must be a list.");
    const ids = [...new Set(input.map(String))];
    if (ids.length > MAX_PHOTOS) throw new StockError(`A listing can have up to ${MAX_PHOTOS} photos.`);
    const get = db.prepare("SELECT provider, thumb_url, full_url FROM stock_photos WHERE id = ?");
    for (const id of ids) {
        if (id.startsWith("design:")) {
            if (!parseDesignId(id)) throw new StockError("That symbol or color isn't one Fbay offers.");
            continue;
        }
        const row = ID_PATTERN.test(id) && get.get(id);
        if (!row || !isProviderUrl(row.thumb_url, row.provider) || !isProviderUrl(row.full_url, row.provider)) {
            throw new StockError("Listing photos have to come from the Fbay photo library or its symbols and colors. Pick them with Add Picture.");
        }
    }
    return ids;
}

class StockPhotos {
    /**
     * @param {Object} opts
     * @param {import("node:sqlite").DatabaseSync} opts.db
     * @param {string} [opts.unsplashKey] - Unsplash access key. Without one, Openverse is used.
     * @param {typeof fetch} [opts.fetchImpl]
     */
    constructor({ db, unsplashKey = "", fetchImpl = globalThis.fetch }) {
        this.db = db;
        this.unsplashKey = String(unsplashKey || "").trim();
        this.fetch = fetchImpl;
        /** @type {Map<string, {at: number, value: Object}>} */
        this.cache = new Map();
    }

    /** @returns {"unsplash"|"openverse"} */
    get provider() {
        return this.unsplashKey ? "unsplash" : "openverse";
    }

    /** @returns {string} Name shown to users. */
    get providerName() {
        return this.provider === "unsplash" ? "Unsplash" : "Openverse";
    }

    /**
     * Search the library.
     * @param {string} query
     * @param {number} [page]
     * @returns {Promise<{photos: StockPhoto[], page: number, pages: number, provider: string}>}
     */
    async search(query, page = 1) {
        const q = String(query || "").trim().replace(/\s+/g, " ").slice(0, 80);
        if (!q) throw new StockError("Type what you're looking for.");
        const p = Math.max(1, Math.min(50, Math.floor(Number(page)) || 1));
        const key = `${this.provider}|${q.toLowerCase()}|${p}`;
        const hit = this.cache.get(key);
        if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

        const result = this.provider === "unsplash" ? await this.searchUnsplash(q, p) : await this.searchOpenverse(q, p);
        const value = { ...result, photos: this.save(result.photos), provider: this.providerName };
        this.cache.set(key, { at: Date.now(), value });
        if (this.cache.size > 500) this.cache.delete(this.cache.keys().next().value);
        return value;
    }

    /**
     * @param {string} url
     * @param {Record<string, string>} [headers]
     * @returns {Promise<any>}
     */
    async getJson(url, headers = {}) {
        let res;
        try {
            res = await this.fetch(url, { headers: { Accept: "application/json", ...headers }, signal: AbortSignal.timeout(SEARCH_TIMEOUT_MS) });
        } catch (err) {
            if (err?.name === "TimeoutError") throw new StockError(`${this.providerName} is taking too long to answer. Try the search again.`, 504);
            throw new StockError(`${this.providerName} can't be reached right now. Try again in a moment.`, 502);
        }
        if (res.status === 401) {
            throw new StockError(this.provider === "unsplash" ? "The photo library isn't set up correctly (check UNSPLASH_ACCESS_KEY)." : "The photo library refused the search. Try again later.", 503);
        }
        if (res.status === 429 || res.status === 403) throw new StockError(`Too many photo searches right now. Try again in a few minutes.`, 429);
        if (!res.ok) throw new StockError(`${this.providerName} had a problem (${res.status}). Try again in a moment.`, 502);
        return res.json();
    }

    async searchUnsplash(q, page) {
        const url = new URL("https://api.unsplash.com/search/photos");
        url.search = new URLSearchParams({ query: q, page: String(page), per_page: String(PAGE_SIZE), content_filter: "high" }).toString();
        const data = await this.getJson(url, { Authorization: `Client-ID ${this.unsplashKey}`, "Accept-Version": "v1" });
        const utm = "utm_source=fbay&utm_medium=referral";
        const withUtm = (link) => (link ? `${link}${link.includes("?") ? "&" : "?"}${utm}` : "");
        const photos = (data.results || [])
            .filter((r) => r && typeof r.id === "string" && !r.premium)
            .map((r) => ({
                id: `unsplash:${r.id}`,
                provider: "unsplash",
                thumb: r.urls?.small,
                url: r.urls?.regular,
                alt: String(r.alt_description || r.description || "").slice(0, 200),
                creditName: String(r.user?.name || "Unsplash photographer").slice(0, 100),
                creditUrl: withUtm(safeLink(r.user?.links?.html)),
                sourceName: "Unsplash",
                sourceUrl: withUtm(safeLink(r.links?.html) || "https://unsplash.com/"),
                license: "Unsplash License",
                downloadUrl: safeLink(r.links?.download_location),
            }));
        return { photos, page, pages: Math.min(50, Number(data.total_pages) || 1) };
    }

    async searchOpenverse(q, page) {
        const url = new URL("https://api.openverse.org/v1/images/");
        url.search = new URLSearchParams({
            q,
            page: String(page),
            page_size: String(PAGE_SIZE),
            license: "cc0,pdm,by",
            category: "photograph",
            mature: "false",
        }).toString();
        const data = await this.getJson(url);
        const photos = (data.results || [])
            .filter((r) => r && typeof r.id === "string" && !r.mature && !(Array.isArray(r.unstable__sensitivity) && r.unstable__sensitivity.length))
            .map((r) => {
                const thumb = `https://api.openverse.org/v1/images/${encodeURIComponent(r.id)}/thumb/`;
                const license = `${LICENSE_NAMES[r.license] || String(r.license || "").toUpperCase()}${r.license === "by" && r.license_version ? ` ${r.license_version}` : ""}`;
                return {
                    id: `openverse:${r.id}`,
                    provider: "openverse",
                    thumb,
                    url: thumb,
                    alt: String(r.title || "").slice(0, 200),
                    creditName: String(r.creator || "Unknown photographer").slice(0, 100),
                    creditUrl: safeLink(r.creator_url),
                    sourceName: String(r.source || "Openverse").replace(/^./, (c) => c.toUpperCase()).slice(0, 40),
                    sourceUrl: safeLink(r.foreign_landing_url),
                    license,
                    downloadUrl: "",
                };
            });
        return { photos, page, pages: Math.min(50, Number(data.page_count) || 1) };
    }

    /**
     * Remember photos the library returned, so listings can use them. Drops any that aren't
     * hosted where the library's pictures should be.
     * @returns {StockPhoto[]}
     */
    save(photos) {
        const insert = this.db.prepare(`INSERT INTO stock_photos (id, provider, thumb_url, full_url, alt, credit_name, credit_url, source_name, source_url, license, download_url, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET thumb_url = excluded.thumb_url, full_url = excluded.full_url, alt = excluded.alt, credit_name = excluded.credit_name,
                credit_url = excluded.credit_url, source_name = excluded.source_name, source_url = excluded.source_url, license = excluded.license, download_url = excluded.download_url`);
        const kept = [];
        for (const ph of photos) {
            if (!ID_PATTERN.test(ph.id) || !isProviderUrl(ph.thumb, ph.provider) || !isProviderUrl(ph.url, ph.provider)) continue;
            insert.run(ph.id, ph.provider, ph.thumb, ph.url, ph.alt, ph.creditName, ph.creditUrl, ph.sourceName, ph.sourceUrl, ph.license, ph.downloadUrl, now());
            kept.push({
                id: ph.id,
                thumb: ph.thumb,
                url: ph.url,
                alt: ph.alt,
                credit: { name: ph.creditName, url: ph.creditUrl },
                source: { name: ph.sourceName, url: ph.sourceUrl },
                license: ph.license,
            });
        }
        return kept;
    }

    /**
     * Tell Unsplash its photos were used (its API rules ask for this). Never throws.
     * @param {string[]} ids
     */
    reportUsed(ids) {
        if (!this.unsplashKey) return;
        for (const row of this.db.prepare(`SELECT download_url FROM stock_photos WHERE provider = 'unsplash' AND id IN (${ids.map(() => "?").join(",") || "''"})`).all(...ids)) {
            if (!row.download_url.startsWith("https://api.unsplash.com/")) continue;
            this.fetch(row.download_url, { headers: { Authorization: `Client-ID ${this.unsplashKey}`, "Accept-Version": "v1" }, signal: AbortSignal.timeout(10_000) }).catch(() => {});
        }
    }
}

module.exports = { StockPhotos, StockError, stockPhotosFor, checkStockIds, MAX_PHOTOS };
