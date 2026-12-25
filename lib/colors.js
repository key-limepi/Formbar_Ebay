const { now, addMissingColumns } = require("./db");
const { MarketError } = require("./market");
const { accentSwatch } = require("./accent");
const { Achievements, ACHIEVEMENTS } = require("./achievements");

/**
 * The Color Shop: people buy colors for the mascot (Market on Fbay, Gigi on Formhire) and for the
 * site's accent color with digipogs, then wear whichever ones they own. Purple is Fbay's own color,
 * so it's free for both.
 *
 * The shop is in tiers, cheapest first:
 * - free: purple.
 * - custom: "Any Color", a color wheel. Buy it once and pick any hue you like, as often as you like.
 * - special: Shadow and Ghost, which aren't hues at all.
 * - animated: colors that keep moving. These cost the most.
 * - achievement: never sold; each is unlocked by an achievement (lib/achievements.js).
 *
 * - Mascot colors are made in the browser from ryan's drawings (public/js/colors.js): plain hues
 *   turn every pixel's hue by `turn` degrees, keeping its saturation and lightness; the named
 *   ones are effects. The pictures themselves are never redrawn or resized.
 * - Accent colors turn every purple in Fbay's stylesheets to `hue` (an OKLCH hue), keeping each
 *   color's lightness, so text stays as readable as it is in purple (see lib/accent.js). Named
 *   hues are moving accents.
 * - Paying works like ads: straight to the Formbar pool (poolId in config.js), with the buyer's PIN.
 *   Fbay never holds the digipogs. Each color is bought once and kept for good.
 */

/** The order the tiers show in. */
const TIERS = ["free", "custom", "special", "animated", "legendary", "achievement"];

/** Mascot colors. `turn` is how far (in degrees) every pixel's hue turns from Market's purple (HSL 270). */
const MASCOT_COLORS = {
    purple: { label: "Purple", turn: 0, tier: "free" },
    custom: { label: "Any Color", turn: "custom", tier: "custom", price: 10 },
    // Not hue turns: every pixel goes grey, dark (Shadow) or light (Ghost). On Ghost her white face turns black.
    black: { label: "Shadow", turn: "black", tier: "special", price: 30 },
    white: { label: "Ghost", turn: "white", tier: "special", price: 30 },
    // More looks that aren't a single hue (public/js/colors.js STILLS).
    pastel: { label: "Pastel", turn: "pastel", tier: "special", price: 30 },
    neon: { label: "Neon", turn: "neon", tier: "special", price: 30 },
    sepia: { label: "Vintage", turn: "sepia", tier: "special", price: 30 },
    negative: { label: "Negative", turn: "negative", tier: "special", price: 30 },
    duotone: { label: "Cotton Candy", turn: "duotone", tier: "special", price: 40 },
    silver: { label: "Chrome", turn: "silver", tier: "special", price: 40 },
    rainbow: { label: "Rainbow", turn: "rainbow", tier: "animated", price: 60 },
    lava: { label: "Lava", turn: "lava", tier: "animated", price: 75 },
    ocean: { label: "Ocean", turn: "ocean", tier: "animated", price: 75 },
    galaxy: { label: "Galaxy", turn: "galaxy", tier: "animated", price: 100 },
    // The one to save up for: cut diamond, with rainbow sparkles flashing across its facets.
    ember: { label: "Ember", turn: "ember", tier: "animated", price: 90 },
    frost: { label: "Frost", turn: "frost", tier: "animated", price: 90 },
    sakura: { label: "Sakura", turn: "sakura", tier: "animated", price: 90 },
    plasma: { label: "Plasma", turn: "plasma", tier: "animated", price: 100 },
    diamond: { label: "Diamond", turn: "diamond", tier: "legendary", price: 2000 },
    gold24k: { label: "Solid Gold", turn: "gold", tier: "achievement", unlock: "first_buy" },
    aurora: { label: "Aurora", turn: "aurora", tier: "achievement", unlock: "first_gig" },
    holo: { label: "Holo", turn: "holo", tier: "achievement", unlock: "well_rated" },
    storm: { label: "Thunderstorm", turn: "storm", tier: "achievement", unlock: "auction_win" },
    pearl: { label: "Pearl", turn: "pearl", tier: "achievement", unlock: "five_stars" },
    copper: { label: "Copper", turn: "copper", tier: "achievement", unlock: "big_spender" },
    toxic: { label: "Radioactive", turn: "toxic", tier: "achievement", unlock: "gig_master" },
};

/** Accent colors. `hue` is the OKLCH hue Fbay's purples turn to (Fbay purple is 303). */
const ACCENT_COLORS = {
    purple: { label: "Purple", hue: 303, tier: "free" },
    custom: { label: "Any Color", hue: "custom", tier: "custom", price: 10 },
    // These keep moving (lib/accent.js): Rainbow goes all the way round, the rest sweep back and forth.
    ocean: { label: "Ocean", hue: "ocean", tier: "animated", price: 75 },
    candy: { label: "Candy", hue: "candy", tier: "animated", price: 75 },
    lagoon: { label: "Lagoon", hue: "lagoon", tier: "animated", price: 75 },
    berry: { label: "Berry", hue: "berry", tier: "animated", price: 75 },
    mint: { label: "Mint", hue: "mint", tier: "animated", price: 75 },
    flame: { label: "Flame", hue: "flame", tier: "animated", price: 90 },
    rainbow: { label: "Rainbow", hue: "rainbow", tier: "animated", price: 100 },
    aurora: { label: "Aurora", hue: "aurora", tier: "achievement", unlock: "first_sale" },
    sunset: { label: "Sunset", hue: "sunset", tier: "achievement", unlock: "seller_pro" },
    jade: { label: "Jade", hue: "jade", tier: "achievement", unlock: "open_shop" },
    citrus: { label: "Citrus", hue: "citrus", tier: "achievement", unlock: "ask_away" },
    royal: { label: "Royal", hue: "royal", tier: "achievement", unlock: "trader" },
    twilight: { label: "Twilight", hue: "twilight", tier: "achievement", unlock: "critic" },
};

/**
 * The plain colors the shop used to sell, and the hue each one was. Anyone who bought one owns
 * the color wheel instead, and anyone wearing one wears that hue from it.
 */
const OLD_COLORS = {
    mascot: { pink: 325, red: 5, orange: 35, gold: 60, green: 120, teal: 170, sky: 195, blue: 225 },
    accent: { pink: 345, red: 22, orange: 50, green: 145, teal: 185, cyan: 225, blue: 262 },
};

const KINDS = { mascot: MASCOT_COLORS, accent: ACCENT_COLORS };
const FREE = "purple";
/** Market's purple, as an HSL hue; the color wheel's mascot hues are measured the same way. */
const MASCOT_HUE = 270;
/** How many color wheel hues each person can save, for each kind. */
const MAX_SAVED = 12;

/** The wheel's starting point when nobody has picked a hue yet. */
const DEFAULT_HUE = { mascot: 195, accent: 225 };

/** @param {*} pin */
function pinValue(pin) {
    const p = String(pin ?? "");
    if (!/^\d{4,6}$/.test(p)) throw new MarketError("Enter a 4-6 digit PIN.");
    return p;
}

/** @param {*} hue - A hue from the color wheel, in degrees. */
function hueValue(hue) {
    const h = Number(hue);
    if (!Number.isFinite(h)) throw new MarketError("Pick a color on the wheel.");
    return ((Math.round(h) % 360) + 360) % 360;
}

/**
 * @param {string} kind
 * @param {string} id
 */
function color(kind, id) {
    const list = Object.hasOwn(KINDS, kind) ? KINDS[kind] : null;
    if (!list) throw new MarketError("Pick the mascot's color or the accent color.");
    if (!Object.hasOwn(list, id)) throw new MarketError("That color isn't in the shop.", 404);
    return list[id];
}

/** The OKLCH hue Fbay's purples turn to at Formhire with its free accent: green (like the shop's green). */
const FORMHIRE_HUE = 145;

/** Formhire's own colors, which its free "purple" stands for: his green, and its green accent. */
const FORMHIRE_SWATCH = { mascot: "#5cf08f", accent: accentSwatch(FORMHIRE_HUE) };

/** An HSL hue (80% saturation, 60% lightness, like Market's purple) as a hex color. */
function hslHex(h) {
    const [s, l] = [0.8, 0.6];
    const k = (n) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1));
    return `#${[f(0), f(8), f(4)].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}`;
}

const NAMED_SWATCHES = {
    custom: "conic-gradient(#eb4747, #ebeb47, #47eb47, #47ebeb, #4747eb, #eb47eb, #eb4747)",
    rainbow: "conic-gradient(#eb4747, #ebeb47, #47eb47, #47ebeb, #4747eb, #eb47eb, #eb4747)",
    black: "#3a3a3a",
    white: "#f2f2f2",
    pastel: "linear-gradient(135deg, #f7c6e0, #c9b8f5, #b8e3f5)",
    neon: "radial-gradient(circle, #fff 0 18%, #19f0ff 45%, #ff2bd6)",
    sepia: "linear-gradient(135deg, #f1dfc0, #b8864d, #5c3d1e)",
    negative: "linear-gradient(135deg, #b4ff8c, #2a7a10)",
    duotone: "linear-gradient(180deg, #ff6fcf, #6fb8ff)",
    silver: "linear-gradient(135deg, #5d6470, #e8edf5 45%, #9aa3b2 60%, #3c424c)",
    gold: "linear-gradient(135deg, #7a4f00, #f5c400 40%, #fff3b0 55%, #d99a00 75%, #7a4f00)",
    aurora: "linear-gradient(160deg, #31e8a0, #22c7d8, #5b7cff, #b25cff)",
    holo: "linear-gradient(135deg, #8d96a5 0 30%, #ff7ad9 38%, #ffe86b 44%, #6bffb5 50%, #6bc4ff 56%, #b38dff 62%, #c9d0db 70%, #8d96a5)",
    storm: "linear-gradient(160deg, #2b3245 0 40%, #fff6a8 45%, #2b3245 50%, #1a1f2e)",
    pearl: "radial-gradient(circle at 35% 30%, #fff 0 14%, #f7f1ea 35%, #efe0e6 65%, #d8cfe0)",
    copper: "linear-gradient(135deg, #5a2410, #c8642e 40%, #ffc49a 55%, #b0521f 75%, #5a2410)",
    toxic: "radial-gradient(circle at 35% 65%, #eaffb0 0 7%, transparent 10%), radial-gradient(circle at 65% 30%, #eaffb0 0 5%, transparent 8%), linear-gradient(160deg, #b6ff3b, #3fd62a 50%, #13661b)",
    lava: "linear-gradient(160deg, #ffd23f, #ff7a1a, #e0261b, #7a0d0d)",
    diamond: "conic-gradient(from 30deg, #e8fbff, #9fe3ff, #ffffff, #c9b8ff, #e8fbff, #a6f5ff, #ffffff, #ffd6f5, #e8fbff)",
    ember: "radial-gradient(circle at 30% 70%, #ffb347 0 6%, transparent 9%), radial-gradient(circle at 70% 35%, #ff6a1a 0 5%, transparent 8%), linear-gradient(160deg, #3a1a12, #1c0d0a)",
    frost: "radial-gradient(circle at 30% 30%, #fff 0 4%, transparent 6%), linear-gradient(160deg, #f2fbff, #a8dcf5, #5fa8d8)",
    sakura: "radial-gradient(ellipse at 30% 30%, #fff 0 6%, transparent 8%), linear-gradient(160deg, #ffe4ef, #ffaacb, #f07aa8)",
    plasma: "linear-gradient(135deg, #2bf0ff, #7b3bff 45%, #ff3bd4)",
    ocean: "linear-gradient(160deg, #7ff6ff, #1fb3e0, #1d5fd6, #0c2a7a)",
    galaxy: "radial-gradient(circle at 30% 30%, #fff 0 4%, transparent 5%), radial-gradient(circle at 70% 60%, #fff 0 3%, transparent 4%), linear-gradient(160deg, #1a0b3d, #4b1d8f, #12305e)",
};

/** @param {number|string} turn */
function mascotSwatch(turn) {
    if (typeof turn === "string") return NAMED_SWATCHES[turn];
    return hslHex((((MASCOT_HUE + turn) % 360) + 360) % 360);
}

/** The two Color Shops: each site has its own colors on, but a color bought in one is owned in both. */
const SITES = { fbay: "color_wearing", formhire: "color_wearing_formhire" };

/** @param {*} site @returns {"fbay"|"formhire"} */
function siteOf(site) {
    return site === "formhire" ? "formhire" : "fbay";
}

/**
 * The accent hue someone is wearing at a site, for lib/accent.js.
 * @param {string} id
 * @param {"fbay"|"formhire"} [site]
 * @param {number|null} [customHue] - Their color wheel hue, when id is "custom".
 * @returns {number|string}
 */
function accentHue(id, site = "fbay", customHue = null) {
    if (id === "custom") return Number.isInteger(customHue) ? customHue : DEFAULT_HUE.accent;
    if (!Object.hasOwn(ACCENT_COLORS, id) || id === FREE) return siteOf(site) === "formhire" ? FORMHIRE_HUE : ACCENT_COLORS[FREE].hue;
    return ACCENT_COLORS[id].hue;
}

class ColorShop {
    /**
     * @param {Object} opts
     * @param {import("./market").Market} opts.market
     * @param {import("./formbar").FormbarClient} opts.formbar
     * @param {{allColors?: number[]}} [opts.prices] - colorShop from config.js: the user IDs that own
     *   every color. (Prices are in the color lists above.)
     */
    constructor({ market, formbar, prices = {} }) {
        this.market = market;
        this.formbar = formbar;
        this.db = market.db;
        this.achievements = new Achievements({ db: this.db, market });
        // People who own every color (config.js colorShop.allColors).
        this.allColors = new Set((Array.isArray(prices.allColors) ? prices.allColors : []).map(Number));
        // The hue each person picked on the color wheel, at each site.
        for (const table of Object.values(SITES)) addMissingColumns(this.db, table, { mascot_hue: "INTEGER", accent_hue: "INTEGER" });
        // Color wheel hues people saved to come back to.
        this.db.exec(`CREATE TABLE IF NOT EXISTS color_saved (
            user_id INTEGER NOT NULL,
            kind TEXT NOT NULL,
            hue INTEGER NOT NULL,
            saved_at TEXT NOT NULL,
            PRIMARY KEY (user_id, kind, hue)
        )`);
    }

    /** @param {string} kind @param {string} id */
    price(kind, id) {
        return KINDS[kind][id]?.price ?? 0;
    }

    /**
     * The colors someone has on at a site (purple, the free colors, when signed out).
     * mascotTurn is how far the mascot's hue turns, or the name of an effect ("rainbow" and so on).
     * accentHue is the OKLCH hue (or moving accent) the site's purples turn to. mascotHue and
     * customAccent are the color wheel hues they last picked. At Formhire the free purple means
     * Formhire's own green.
     * @param {number|null} userId
     * @param {"fbay"|"formhire"} [site]
     */
    wearing(userId, site = "fbay") {
        site = siteOf(site);
        const row = userId ? this.db.prepare(`SELECT mascot, accent, mascot_hue, accent_hue FROM ${SITES[site]} WHERE user_id = ?`).get(userId) : null;
        let mascot = row?.mascot ?? FREE;
        let accent = row?.accent ?? FREE;
        let mascotHue = Number.isInteger(row?.mascot_hue) ? row.mascot_hue : null;
        let customAccent = Number.isInteger(row?.accent_hue) ? row.accent_hue : null;
        // Someone still wearing one of the old plain colors wears that hue from the wheel.
        if (Object.hasOwn(OLD_COLORS.mascot, mascot)) [mascot, mascotHue] = ["custom", mascotHue ?? OLD_COLORS.mascot[mascot]];
        if (Object.hasOwn(OLD_COLORS.accent, accent)) [accent, customAccent] = ["custom", customAccent ?? OLD_COLORS.accent[accent]];
        if (!Object.hasOwn(MASCOT_COLORS, mascot)) mascot = FREE;
        if (!Object.hasOwn(ACCENT_COLORS, accent)) accent = FREE;
        // A color only shows while it's owned: one put on during a purchase that then failed (the
        // color is recorded before the payment) goes back to the free color.
        if (mascot !== FREE && !this.owns(userId, "mascot", mascot)) mascot = FREE;
        if (accent !== FREE && !this.owns(userId, "accent", accent)) accent = FREE;
        mascotHue ??= DEFAULT_HUE.mascot;
        customAccent ??= DEFAULT_HUE.accent;
        const mascotTurn = mascot === "custom" ? mascotHue - MASCOT_HUE : MASCOT_COLORS[mascot].turn;
        return { mascot, accent, mascotTurn, mascotHue, customAccent, accentHue: accentHue(accent, site, customAccent) };
    }

    /** @param {number} userId @param {string} kind @param {string} id */
    owns(userId, kind, id) {
        if (userId && this.allColors.has(Number(userId))) return true;
        const c = KINDS[kind]?.[id];
        if (c?.unlock) return this.achievements.has(userId, c.unlock);
        if (this.price(kind, id) === 0) return true;
        if (!userId) return false;
        if (this.db.prepare("SELECT 1 FROM color_owned WHERE user_id = ? AND kind = ? AND color = ?").get(userId, kind, id)) return true;
        // Anyone who bought one of the old plain colors owns the color wheel.
        if (id === "custom") {
            const old = Object.keys(OLD_COLORS[kind]);
            return Boolean(this.db.prepare(`SELECT 1 FROM color_owned WHERE user_id = ? AND kind = ? AND color IN (${old.map(() => "?").join(", ")})`).get(userId, kind, ...old));
        }
        return false;
    }

    /**
     * Everything in a site's shop, and (when signed in) what this person owns and wears there.
     * At Formhire the free colors are Formhire's own green.
     * @param {number|null} userId
     * @param {"fbay"|"formhire"} [site]
     */
    catalog(userId, site = "fbay") {
        site = siteOf(site);
        this.achievements.check(userId);
        const list = (kind) =>
            Object.entries(KINDS[kind]).map(([id, c]) => ({
                id,
                ...c,
                ...(c.unlock ? { unlock: { id: c.unlock, label: ACHIEVEMENTS[c.unlock].label, text: ACHIEVEMENTS[c.unlock].text } } : {}),
                ...(site === "formhire" && id === FREE ? { label: "Formhire Green" } : {}),
                swatch: site === "formhire" && id === FREE ? FORMHIRE_SWATCH[kind] : kind === "accent" ? (id === "custom" ? NAMED_SWATCHES.custom : accentSwatch(c.hue)) : mascotSwatch(c.turn),
                price: this.price(kind, id),
                owned: userId ? this.owns(userId, kind, id) : id === FREE,
            }));
        return { site, tiers: TIERS, mascot: list("mascot"), accent: list("accent"), wearing: this.wearing(userId, site), saved: this.saved(userId), maxSaved: MAX_SAVED };
    }

    /**
     * What someone shows off on their profile: the mascot color they have on at that site, and every
     * color they own (the free one left out), Fbay and Formhire both, since colors are shared.
     * @param {number|string} userId
     * @param {"fbay"|"formhire"} [site]
     */
    showcase(userId, site = "fbay") {
        userId = Number(userId);
        site = siteOf(site);
        const w = this.wearing(userId, site);
        const pick = (kind) =>
            Object.entries(KINDS[kind])
                .filter(([id]) => id !== FREE && this.owns(userId, kind, id))
                .map(([id, c]) => {
                    const turn = id === "custom" ? w.mascotHue - MASCOT_HUE : c.turn;
                    return {
                        id,
                        label: id === "custom" ? "Color Wheel" : c.label,
                        tier: c.tier,
                        ...(kind === "mascot" ? { turn } : {}),
                        swatch: kind === "accent" ? (id === "custom" ? accentSwatch(w.customAccent) : accentSwatch(c.hue)) : mascotSwatch(turn),
                    };
                });
        const wearingLabel = w.mascot === FREE ? (site === "formhire" ? "Formhire Green" : "Purple") : w.mascot === "custom" ? "Color Wheel" : MASCOT_COLORS[w.mascot].label;
        const mascot = pick("mascot");
        const accent = pick("accent");
        const total = Object.keys(MASCOT_COLORS).length + Object.keys(ACCENT_COLORS).length - 2;
        return { site, wearing: { id: w.mascot, label: wearingLabel, turn: w.mascotTurn }, mascot, accent, owned: mascot.length + accent.length, total };
    }

    /**
     * The color wheel hues someone saved, oldest first.
     * @param {number|null} userId
     * @returns {{mascot: number[], accent: number[]}}
     */
    saved(userId) {
        const out = { mascot: [], accent: [] };
        if (!userId) return out;
        for (const r of this.db.prepare("SELECT kind, hue FROM color_saved WHERE user_id = ? ORDER BY saved_at, hue").all(userId)) out[r.kind]?.push(r.hue);
        return out;
    }

    /**
     * Save a color wheel hue to come back to. Needs the wheel.
     * @param {number} userId
     * @param {string} kind
     * @param {*} hue
     * @param {"fbay"|"formhire"} [site] - Which shop to answer with.
     */
    saveHue(userId, kind, hue, site = "fbay") {
        color(kind, "custom");
        if (!this.owns(userId, kind, "custom")) throw new MarketError("Buy the Color Wheel first.", 403);
        const h = hueValue(hue);
        const have = this.saved(userId)[kind];
        if (!have.includes(h) && have.length >= MAX_SAVED) throw new MarketError(`You can save up to ${MAX_SAVED} colors. Remove one first.`);
        this.db.prepare("INSERT OR IGNORE INTO color_saved (user_id, kind, hue, saved_at) VALUES (?, ?, ?, ?)").run(userId, kind, h, now());
        return this.catalog(userId, site);
    }

    /**
     * Remove a saved color wheel hue.
     * @param {number} userId
     * @param {string} kind
     * @param {*} hue
     * @param {"fbay"|"formhire"} [site]
     */
    forgetHue(userId, kind, hue, site = "fbay") {
        color(kind, "custom");
        this.db.prepare("DELETE FROM color_saved WHERE user_id = ? AND kind = ? AND hue = ?").run(userId, kind, hueValue(hue));
        return this.catalog(userId, site);
    }

    /**
     * Buy a color (with the buyer's PIN) and put it on right away at the site it was bought from.
     * It's then owned at both sites.
     * @param {import("./market").Actor} actor
     * @param {string} kind - "mascot" or "accent".
     * @param {string} id
     * @param {string} pin
     * @param {"fbay"|"formhire"} [site]
     * @param {*} [hue] - For the color wheel: the hue to put on.
     */
    async buy(actor, kind, id, pin, site = "fbay", hue = undefined) {
        const c = color(kind, id);
        const price = this.price(kind, id);
        if (id === "custom" && hue !== undefined && hue !== null) hueValue(hue);
        const p = price ? pinValue(pin) : null;
        await this.market.withLock(`colors:${actor.id}`, async () => {
            if (this.owns(actor.id, kind, id)) return;
            if (c.unlock) throw new MarketError(`${c.label} can't be bought. Earn the ${ACHIEVEMENTS[c.unlock].label} achievement to unlock it.`, 403);
            const poolId = this.market.taxPoolId;
            if (!poolId) throw new MarketError("The Color Shop is closed: no pool is set up (poolId in config.js).", 503);
            const balance = await this.formbar.balance(actor.auth, actor.id);
            if (balance < price) throw new MarketError(`${c.label} costs ${price} digipogs, but you only have ${balance}.`);
            // Record the color first, so nobody can pay without getting it; it's taken back if the
            // payment doesn't go through.
            this.db
                .prepare("INSERT OR IGNORE INTO color_owned (user_id, kind, color, price, exchange_id, bought_at) VALUES (?, ?, ?, ?, NULL, ?)")
                .run(actor.id, kind, id, price, now());
            let exchangeId;
            try {
                exchangeId = await this.formbar.transfer({
                    auth: actor.auth,
                    fromId: actor.id,
                    pin: p,
                    toId: poolId,
                    toType: "pool",
                    offer: { 0: price },
                    reason: `Fbay Color Shop: ${c.label} ${kind === "mascot" ? "for the mascot" : "accent color"}`,
                });
            } catch (err) {
                this.db.prepare("DELETE FROM color_owned WHERE user_id = ? AND kind = ? AND color = ?").run(actor.id, kind, id);
                throw err;
            }
            this.db.prepare("UPDATE color_owned SET exchange_id = ? WHERE user_id = ? AND kind = ? AND color = ?").run(exchangeId ?? null, actor.id, kind, id);
        });
        return this.wear(actor.id, kind, id, site, hue);
    }

    /**
     * Put on a color this person owns, at one site.
     * @param {number} userId
     * @param {string} kind
     * @param {string} id
     * @param {"fbay"|"formhire"} [site]
     * @param {*} [hue] - For the color wheel: the hue to put on (the last one picked when left out).
     */
    wear(userId, kind, id, site = "fbay", hue = undefined) {
        site = siteOf(site);
        color(kind, id);
        if (!this.owns(userId, kind, id)) {
            const unlock = KINDS[kind][id].unlock;
            throw new MarketError(unlock ? `Earn the ${ACHIEVEMENTS[unlock].label} achievement to unlock this color.` : "Buy this color first.", 403);
        }
        const now_ = this.wearing(userId, site);
        const next = { mascot: now_.mascot, accent: now_.accent, mascot_hue: now_.mascotHue, accent_hue: now_.customAccent, [kind]: id };
        if (id === "custom" && hue !== undefined && hue !== null) next[`${kind}_hue`] = hueValue(hue);
        this.db
            .prepare(
                `INSERT INTO ${SITES[site]} (user_id, mascot, accent, mascot_hue, accent_hue, updated_at) VALUES (?, ?, ?, ?, ?, ?)
                 ON CONFLICT (user_id) DO UPDATE SET mascot = excluded.mascot, accent = excluded.accent, mascot_hue = excluded.mascot_hue, accent_hue = excluded.accent_hue, updated_at = excluded.updated_at`
            )
            .run(userId, next.mascot, next.accent, next.mascot_hue, next.accent_hue, now());
        return this.catalog(userId, site);
    }
}

module.exports = { ColorShop, MASCOT_COLORS, ACCENT_COLORS, TIERS, accentHue };
