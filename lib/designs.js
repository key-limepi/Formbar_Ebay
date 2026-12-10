/**
 * Built-in pictures made from a symbol and a colour. Sellers can use them instead of a stock photo
 * (for example when the photo library isn't working), and they are the only profile pictures.
 *
 * A design is stored as an ID such as "design:star:purple" or "design:none:blue" (colour only).
 * Only the symbols and colours listed here exist, and the picture itself is drawn here on the
 * server, so nobody can put their own picture on Fbay this way.
 */

/** Line icons on a 24x24 grid, drawn in white. */
const SYMBOLS = {
    star: { label: "Star", svg: '<path d="M12 3.2l2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-2.9-5.4 2.9 1.1-6-4.5-4.2 6.1-.8z"/>' },
    heart: { label: "Heart", svg: '<path d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2z"/>' },
    crown: { label: "Crown", svg: '<path d="M3.5 8l4.2 3.6L12 5l4.3 6.6L20.5 8l-1.8 10H5.3z"/><path d="M5.3 18h13.4"/>' },
    gem: { label: "Gem", svg: '<path d="M6.5 4h11l3.5 5-9 11-9-11z"/><path d="M3 9h18"/><path d="M9.5 4L8 9l4 11 4-11-1.5-5"/>' },
    bolt: { label: "Lightning", svg: '<path d="M13.5 2.5L5 13.5h6.5l-1 8 8.5-11h-6.5z"/>' },
    flame: { label: "Flame", svg: '<path d="M12 21c-4 0-6.5-2.7-6.5-6.3 0-3.4 2.6-5.6 3.8-8.7 2.4 1.6 3.4 3.7 3.4 5.4 1-.8 1.6-2 1.7-3.4 2.3 2 3.6 4.4 3.6 6.8 0 3.5-2.5 6.2-6 6.2z"/>' },
    music: { label: "Music", svg: '<path d="M9 18V5.5l11-2V16"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>' },
    game: { label: "Game", svg: '<path d="M7 7.5h10a4.5 4.5 0 0 1 4.4 5.4l-.9 4.3a2.3 2.3 0 0 1-3.9 1.1L14.2 16H9.8l-2.4 2.3a2.3 2.3 0 0 1-3.9-1.1l-.9-4.3A4.5 4.5 0 0 1 7 7.5z"/><path d="M8 10.5v3M6.5 12h3"/><path d="M15.5 11v.1M17.2 13v.1"/>' },
    book: { label: "Book", svg: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5A2.5 2.5 0 0 1 6.5 18H20v3H6.5"/>' },
    pencil: { label: "Pencil", svg: '<path d="M15.5 4.5l4 4L8 20H4v-4z"/><path d="M13 7l4 4"/>' },
    rocket: { label: "Rocket", svg: '<path d="M12 2.5c3.5 2.2 5 6 4.5 10.5l-2 3h-5l-2-3C7 8.5 8.5 4.7 12 2.5z"/><circle cx="12" cy="9" r="1.8"/><path d="M7.5 13l-3 3.5 4 1M16.5 13l3 3.5-4 1"/><path d="M10.5 18.5l1.5 3 1.5-3"/>' },
    trophy: { label: "Trophy", svg: '<path d="M7.5 3.5h9v5a4.5 4.5 0 0 1-9 0z"/><path d="M7.5 5H4.5a3 3 0 0 0 3.2 4.3M16.5 5h3a3 3 0 0 1-3.2 4.3"/><path d="M12 13v4M8.5 20.5h7M9.5 20.5l.5-3.5h4l.5 3.5"/>' },
    gift: { label: "Gift", svg: '<rect x="3.5" y="8.5" width="17" height="4" rx="1"/><path d="M5 12.5v8h14v-8M12 8.5v12"/><path d="M12 8.5C10.5 5 7 4.5 7 7c0 1.5 2.5 1.5 5 1.5zM12 8.5c1.5-3.5 5-4 5-1.5 0 1.5-2.5 1.5-5 1.5z"/>' },
    key: { label: "Key", svg: '<circle cx="8" cy="15" r="4.5"/><path d="M11.2 11.8L20 3M16.5 6.5l2.5 2.5M14 9l2 2"/>' },
    sword: { label: "Sword", svg: '<path d="M20.5 3.5L19.8 7 9.5 17.3 6.7 14.5 17 4.2z"/><path d="M5.5 13.3l5.2 5.2M7.5 16.5l-3.5 3.5"/>' },
    shield: { label: "Shield", svg: '<path d="M12 3l8 3v6c0 4.6-3.4 8.2-8 9-4.6-.8-8-4.4-8-9V6z"/>' },
    leaf: { label: "Leaf", svg: '<path d="M5 19C4 11 9 4.5 20 4c.3 10.5-6 15.5-14 15z"/><path d="M5 19c3-5 6.5-8 10-10"/>' },
    moon: { label: "Moon", svg: '<path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z"/>' },
    sun: { label: "Sun", svg: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>' },
    smile: { label: "Smile", svg: '<circle cx="12" cy="12" r="9"/><path d="M8 14c1 1.6 2.4 2.4 4 2.4s3-.8 4-2.4"/><path d="M9 9.5v.5M15 9.5v.5"/>' },
    paw: { label: "Paw", svg: '<path d="M12 12.5c-3 0-5.5 3.2-5.5 5.5 0 1.7 1.5 2.5 3 2.2 1-.2 1.6-.7 2.5-.7s1.5.5 2.5.7c1.5.3 3-.5 3-2.2 0-2.3-2.5-5.5-5.5-5.5z"/><circle cx="8" cy="7.5" r="1.8"/><circle cx="16" cy="7.5" r="1.8"/><circle cx="4.8" cy="11.8" r="1.6"/><circle cx="19.2" cy="11.8" r="1.6"/>' },
    apple: { label: "Apple", svg: '<path d="M12 7.5c-1.5-1-5.5-1.5-7 2.5-1.3 3.6 1 9.5 4 10.5 1.3.4 2-.3 3-.3s1.7.7 3 .3c3-1 5.3-6.9 4-10.5-1.5-4-5.5-3.5-7-2.5z"/><path d="M12 7.5c0-2 1-3.5 3-4.5"/>' },
    coin: { label: "Coin", svg: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="5.5"/><path d="M12 9.5v5"/>' },
    flag: { label: "Flag", svg: '<path d="M5 21V4"/><path d="M5 4.5h12l-2.5 4 2.5 4H5"/>' },
    anchor: { label: "Anchor", svg: '<circle cx="12" cy="5" r="2"/><path d="M12 7v14M8 10.5h8"/><path d="M4.5 14a7.5 7 0 0 0 15 0"/>' },
    cloud: { label: "Cloud", svg: '<path d="M7 18.5a4.5 4.5 0 0 1-.6-9 6 6 0 0 1 11.5 1.6A3.8 3.8 0 0 1 17.5 18.5z"/>' },
    box: { label: "Box", svg: '<path d="M3 7.5l9-4 9 4v9l-9 4-9-4z"/><path d="M3 7.5l9 4 9-4"/><path d="M12 11.5v9"/>' },
    tag: { label: "Tag", svg: '<path d="M3 12.2V3h9.2l8.8 8.8-9.2 9.2z"/><circle cx="7.6" cy="7.6" r="1.5"/>' },
};

/** Two-tone gradients. */
const COLORS = {
    purple: { label: "Purple", from: "#b57af2", to: "#5b1aa6" },
    blue: { label: "Blue", from: "#60a5fa", to: "#1e40af" },
    sky: { label: "Sky", from: "#7dd3fc", to: "#0369a1" },
    teal: { label: "Teal", from: "#5eead4", to: "#0f766e" },
    green: { label: "Green", from: "#86efac", to: "#15803d" },
    lime: { label: "Lime", from: "#bef264", to: "#4d7c0f" },
    yellow: { label: "Yellow", from: "#fde047", to: "#a16207" },
    orange: { label: "Orange", from: "#fdba74", to: "#c2410c" },
    red: { label: "Red", from: "#fca5a5", to: "#b91c1c" },
    pink: { label: "Pink", from: "#f9a8d4", to: "#be185d" },
    brown: { label: "Brown", from: "#d4b896", to: "#6b4423" },
    gray: { label: "Gray", from: "#d1d5db", to: "#374151" },
    black: { label: "Black", from: "#6b7280", to: "#111827" },
};

const ID_PATTERN = /^design:([a-z]+):([a-z]+)$/;

/**
 * @param {unknown} id
 * @returns {{symbol: string, color: string}|null} The design, or null if it isn't one Fbay offers.
 */
function parseDesignId(id) {
    const m = ID_PATTERN.exec(String(id ?? ""));
    if (!m) return null;
    const [, symbol, color] = m;
    if (symbol !== "none" && !Object.hasOwn(SYMBOLS, symbol)) return null;
    if (!Object.hasOwn(COLORS, color)) return null;
    return { symbol, color };
}

/**
 * Draw a design as an SVG data URL (4:3, symbol centred so it also crops well to a circle).
 * Keep in step with designImage() in public/js/app.js, which draws the previews in the picker.
 * @param {string} symbol
 * @param {string} color
 * @returns {string}
 */
function designImage(symbol, color) {
    const c = COLORS[color];
    const art = symbol === "none" ? "" : `<g transform="translate(36 21) scale(2)" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${SYMBOLS[symbol].svg}</g>`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 90"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c.from}"/><stop offset="1" stop-color="${c.to}"/></linearGradient></defs><rect width="120" height="90" fill="url(#g)"/>${art}</svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/**
 * A design shaped like a stock photo, for listings.
 * @param {string} id
 * @returns {Object|null}
 */
function designPhoto(id) {
    const d = parseDesignId(id);
    if (!d) return null;
    const url = designImage(d.symbol, d.color);
    const alt = d.symbol === "none" ? COLORS[d.color].label : `${COLORS[d.color].label} ${SYMBOLS[d.symbol].label.toLowerCase()}`;
    return { id: String(id), kind: "design", thumb: url, url, alt, credit: null, source: null, license: "" };
}

/** What the picker needs to draw every option. */
function designCatalog() {
    return {
        symbols: Object.entries(SYMBOLS).map(([key, s]) => ({ key, label: s.label, svg: s.svg })),
        colors: Object.entries(COLORS).map(([key, c]) => ({ key, label: c.label, from: c.from, to: c.to })),
    };
}

module.exports = { parseDesignId, designImage, designPhoto, designCatalog };
