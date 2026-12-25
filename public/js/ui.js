// Shared UI helpers: escaping, formatting, item art, Wii-style dialogs, PIN pad, toasts.
import { play, phoneKey } from "./sfx.js";
import { mascotReact } from "./mascot.js";

/**
 * Escape text for safe use inside HTML.
 * @param {*} value
 * @returns {string}
 */
export function esc(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

/**
 * Escape a link for an href, keeping only http(s) links so a stored "javascript:" URL can't run.
 * @param {*} url
 * @returns {string}
 */
export function safeHref(url) {
    try {
        const parsed = new URL(String(url ?? ""), location.href);
        return parsed.protocol === "http:" || parsed.protocol === "https:" ? esc(parsed.href) : "#";
    } catch {
        return "#";
    }
}

/**
 * @param {number} n
 * @returns {string} e.g. "1,500"
 */
export function fmt(n) {
    return Number(n || 0).toLocaleString("en-US");
}

/**
 * @param {number} n
 * @returns {string} e.g. "1,500 Digipogs"
 */
export function pogs(n) {
    return `${fmt(n)} Digipog${Number(n) === 1 ? "" : "s"}`;
}

/**
 * Time left until an ISO date, short form.
 * @param {string} iso
 * @returns {string}
 */
export function timeLeft(iso) {
    const ms = new Date(iso).getTime() - Date.now();
    if (ms <= 0) return "Ended";
    const s = Math.floor(ms / 1000);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${String(sec).padStart(2, "0")}s`;
    return `${sec}s`;
}

/**
 * "5 min ago" style.
 * @param {string} iso
 * @returns {string}
 */
export function ago(iso) {
    const s = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} hr ago`;
    return new Date(iso).toLocaleDateString();
}

/**
 * Stable hash of a string, for picking colours.
 * @param {string} str
 * @returns {number}
 */
function hash(str) {
    let h = 2166136261;
    for (const ch of String(str)) {
        h ^= ch.codePointAt(0);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

const ICONS = {
    check: '<path d="M4.5 12.5l5 5 10-11"/>',
    pog: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4"/>',
    cart: '<path d="M2.5 4h2.6l2.3 10.5h10.3l2.1-7.5H6.4"/><circle cx="9.5" cy="19" r="1.6"/><circle cx="16.5" cy="19" r="1.6"/>',
    gavel: '<path d="M13.5 3.5l6.5 6.5-2.8 2.8-6.5-6.5z"/><path d="M9.6 7.4l6.5 6.5"/><path d="M12.2 10.6L4 18.8"/><path d="M3 21.2h8.5"/>',
    swap: '<path d="M4 8h14"/><path d="M14 4l4 4-4 4"/><path d="M20 16H6"/><path d="M10 12l-4 4 4 4"/>',
    tag: '<path d="M3 12.2V3h9.2l8.8 8.8-9.2 9.2z"/><circle cx="7.6" cy="7.6" r="1.5"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.2 3.6-6.5 8-6.5s8 2.3 8 6.5"/>',
    viewList: '<rect x="3" y="4" width="5" height="4" rx="1"/><rect x="3" y="10" width="5" height="4" rx="1"/><rect x="3" y="16" width="5" height="4" rx="1"/><path d="M11.5 6H21"/><path d="M11.5 12H21"/><path d="M11.5 18H21"/>',
    viewGrid: '<rect x="3.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="3.5" width="7" height="7" rx="1.5"/><rect x="3.5" y="13.5" width="7" height="7" rx="1.5"/><rect x="13.5" y="13.5" width="7" height="7" rx="1.5"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M20.5 20.5l-5.3-5.3"/>',
    box: '<path d="M3 7.5l9-4 9 4v9l-9 4-9-4z"/><path d="M3 7.5l9 4 9-4"/><path d="M12 11.5v9"/>',
    inbox: '<path d="M3 13.5h5l1.6 2.8h4.8l1.6-2.8h5"/><path d="M5.5 4.5h13l2.5 9v6H3v-6z"/>',
    warning: '<path d="M12 3.5l9.5 17H2.5z"/><path d="M12 10v5"/><path d="M12 17.6v.4"/>',
    speaker: '<path d="M4 9.2h4l5-4.2v14l-5-4.2H4z"/><path d="M16.2 9.2a4 4 0 010 5.6"/><path d="M18.8 6.6a7.6 7.6 0 010 10.8"/>',
    mute: '<path d="M4 9.2h4l5-4.2v14l-5-4.2H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
    star: '<path d="M12 3.2l2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-2.9-5.4 2.9 1.1-6-4.5-4.2 6.1-.8z"/>',
    starOutline: '<path d="M12 3.2l2.7 5.6 6.1.8-4.5 4.2 1.1 6-5.4-2.9-5.4 2.9 1.1-6-4.5-4.2 6.1-.8z"/>',
    back: '<path d="M21 6H8.5L3 12l5.5 6H21z"/><path d="M11 9.5l5 5M16 9.5l-5 5"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 018 0v3"/>',
    picture: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.8"/><path d="M21 16l-5-5-9 8"/>',
    shield: '<path d="M12 3l8 3v6c0 4.6-3.4 8.2-8 9-4.6-.8-8-4.4-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
};

/**
 * Simple line icon as inline SVG (no emoji anywhere in Fbay).
 * @param {keyof ICONS} name
 * @param {{size?: number, filled?: boolean}} [opts]
 * @returns {string}
 */
export function icon(name, opts = {}) {
    const size = opts.size || 24;
    const filled = opts.filled || name === "star";
    return `<svg class="svg-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="${filled ? "currentColor" : "none"}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ""}</svg>`;
}

/**
 * Box-art style picture for an item. Uses the item's image when Formbar has one, otherwise
 * a coloured tile with the item's initials.
 * @param {{name: string, image?: string, image_url?: string}} item
 * @param {{big?: boolean, qty?: number}} [opts]
 * @returns {string} HTML
 */
export function art(item, opts = {}) {
    const name = item?.name || "Item";
    const image = item?.image || item?.image_url || "";
    const h = hash(name);
    const hue = h % 360;
    const bg = `linear-gradient(135deg, hsl(${hue} 80% 62%), hsl(${(hue + 40) % 360} 75% 42%))`;
    const words = name.replace(/[^\p{L}\p{N}\s]/gu, "").split(/\s+/).filter(Boolean);
    const initials = (words.length > 1 ? words[0][0] + words[1][0] : (words[0] || "?").slice(0, 2)).toUpperCase();
    const safeImage = /^(https?:\/\/|\/|data:image\/)/i.test(image) ? image : "";
    // A GIF stays still (see freezeGifs) unless opts.animate, as on its listing page.
    const still = item?.gif && !opts.animate ? " data-still" : "";
    const inner = safeImage ? `<img src="${esc(safeImage)}" alt="" loading="lazy"${still}>` : `<span class="glyph">${esc(initials)}</span>`;
    const qty = opts.qty > 1 ? `<span class="qty">x${fmt(opts.qty)}</span>` : "";
    return `<div class="art${opts.big ? " big" : ""}" style="--art-bg:${bg}">${inner}${qty}</div>`;
}

/**
 * Round profile picture, or coloured initials when the user hasn't chosen one.
 * @param {string} name
 * @param {{small?: boolean, large?: boolean, url?: string|null, animate?: boolean}} [opts]
 * @returns {string}
 */
/**
 * Keep GIFs still until hovered. A browser can't pause a GIF, so each <img data-still> gets a
 * canvas on top showing its first frame, with a small "GIF" badge. Hovering the picture (or the
 * card it's in) hides the canvas, so the GIF underneath plays. Watches the page, so pictures
 * added later are covered too.
 */
export function freezeGifs() {
    const freeze = (img) => {
        if (img.dataset.frozen) return;
        img.dataset.frozen = "1";
        const draw = () => {
            if (!img.isConnected || !img.naturalWidth) return;
            const canvas = document.createElement("canvas");
            canvas.width = img.naturalWidth;
            canvas.height = img.naturalHeight;
            try {
                canvas.getContext("2d").drawImage(img, 0, 0);
            } catch {
                return;
            }
            canvas.className = "gif-still";
            canvas.setAttribute("aria-hidden", "true");
            const badge = document.createElement("span");
            badge.className = "gif-badge";
            badge.textContent = "GIF";
            img.parentElement.classList.add("gif-host");
            img.after(canvas, badge);
            img.classList.add("gif-ready");
        };
        if (img.complete && img.naturalWidth) draw();
        else img.addEventListener("load", draw, { once: true });
    };
    const scan = (root) => root.querySelectorAll?.("img[data-still]:not([data-frozen])").forEach(freeze);
    scan(document);
    new MutationObserver((changes) => {
        for (const change of changes) for (const node of change.addedNodes) if (node.nodeType === 1) node.matches("img[data-still]") ? freeze(node) : scan(node);
    }).observe(document.body, { childList: true, subtree: true });
}

export function avatar(name, opts = {}) {
    const size = opts.small ? " sm" : opts.large ? " lg" : "";
    // Profile pictures are symbol-and-color designs the server draws as SVG data URLs, photos
    // from the stock photo library, or GIFs from Tenor or GIPHY.
    if (opts.url && /^(data:image\/svg\+xml,|https:\/\/(api\.openverse\.org|images\.unsplash\.com|plus\.unsplash\.com)\/)/.test(opts.url)) {
        return `<span class="avatar${size}"><img src="${esc(opts.url)}" alt="${esc(name)}"></span>`;
    }
    if (opts.url && isGifAvatar(opts.url)) {
        // A GIF plays on its owner's profile and settings (opts.animate); elsewhere it stays still
        // until hovered, like GIFs on listing cards.
        return `<span class="avatar${size}"><img src="${esc(opts.url)}" alt="${esc(name)}"${opts.animate ? "" : " data-still"}></span>`;
    }
    const initials = String(name || "?")
        .split(/\s+/)
        .map((w) => w[0])
        .join("")
        .slice(0, 2)
        .toUpperCase();
    const hue = hash(name) % 360;
    return `<span class="avatar${size}" style="background:hsl(${hue} 70% 55%)">${esc(initials)}</span>`;
}

/**
 * Five stars, filled in up to the given rating (half and partial stars included).
 * @param {number} value - 0 to 5.
 * @param {number} [size]
 * @returns {string}
 */
export function starRating(value, size = 16) {
    const pct = Math.max(0, Math.min(100, (Number(value) / 5) * 100));
    const five = icon("star", { size }).repeat(5);
    return `<span class="star-rating" role="img" aria-label="${Number(value).toFixed(1)} out of 5 stars"><span class="star-empty">${five}</span><span class="star-full" style="width:${pct}%">${five}</span></span>`;
}

/**
 * Whether a profile picture URL is a GIF on Tenor's or GIPHY's GIF servers.
 * @param {string} url
 * @returns {boolean}
 */
function isGifAvatar(url) {
    return /^https:\/\/(media[0-4]?\.giphy\.com|i\.giphy\.com|media1?\.tenor\.com|c\.tenor\.com)\/[^?#]*\.gif$/i.test(url);
}

/**
 * Amazon-style "stars 4.6 (12)" rating badge.
 * @param {{average: number|null, count: number, unpaid?: number}} fb
 * @returns {string}
 */
export function feedbackBadge(fb) {
    if (!fb) return "";
    const unpaid = fb.unpaid ? ` <span style="color:var(--bad);font-size:.85em">${fb.unpaid} unpaid</span>` : "";
    if (!fb.count) return `<span class="rating-badge muted">${starRating(0, 13)} No ratings yet</span>${unpaid}`;
    return `<span class="rating-badge" title="${fb.average} out of 5 stars from ${fb.count} rating${fb.count === 1 ? "" : "s"}">${starRating(fb.average, 13)} <b>${fb.average.toFixed(1)}</b> <span class="muted">(${fb.count})</span></span>${unpaid}`;
}

/**
 * Amazon-style breakdown: one bar per star level with its share of the ratings.
 * @param {{average: number|null, count: number, breakdown: Record<number, number>}} fb
 * @returns {string}
 */
export function ratingBreakdown(fb) {
    if (!fb?.count) return `<div class="rating-summary"><div class="muted">No ratings yet.</div></div>`;
    const rows = [5, 4, 3, 2, 1]
        .map((n) => {
            const pct = Math.round(((fb.breakdown[n] || 0) / fb.count) * 100);
            return `<div class="rating-bar-row"><span>${n} star</span><span class="rating-bar"><span style="width:${pct}%"></span></span><span class="muted">${pct}%</span></div>`;
        })
        .join("");
    return `<div class="rating-summary"><div class="row" style="align-items:center;gap:8px">${starRating(fb.average, 22)} <b style="font-size:18px">${fb.average.toFixed(1)} out of 5</b></div>
        <div class="muted" style="margin:4px 0 8px">${fb.count} rating${fb.count === 1 ? "" : "s"}</div>${rows}</div>`;
}

/**
 * Ratings someone got, on Fbay and Formhire: the same list on both profiles, and on a
 * service's page. Each shows who gave it, their stars, which site it's from and what it was for.
 * @param {Object[]} list - From Market.reviewsFor (or a service's reviews).
 * @param {{site?: boolean, empty?: string}} [opts] - site: show which site each rating is from.
 * @returns {string}
 */
export function reviewList(list, { site = true, empty = "No ratings yet." } = {}) {
    if (!list?.length) return `<div class="empty">${esc(empty)}</div>`;
    return `<div class="review-list">${list
        .map((r) => {
            const where = site && r.site ? `<span class="site-chip" title="${r.site === "formhire" ? "On Formhire" : "On Fbay"}"><img src="/img/${r.site === "formhire" ? "formhire" : "fbay"}-logo.svg" alt="${r.site === "formhire" ? "Formhire" : "Fbay"}"></span>` : "";
            const about = r.title ? `<div class="muted review-about">on ${r.href ? `<a href="${esc(r.href)}">${esc(r.title)}</a>` : esc(r.title)}</div>` : "";
            const from = r.from?.id ? `<a href="#/user/${r.from.id}"><b>${esc(r.from.displayName)}</b></a>` : `<b>${esc(r.from?.displayName || "")}</b>`;
            return `<div class="review${r.auto ? " penalty-row" : ""}">
                <div class="review-head">${avatar(r.from?.displayName || "?", { small: true, url: r.from?.avatar })}${from}${starRating(r.stars, 14)}${r.auto ? `<span class="penalty-pill">Penalty</span>` : ""}${where}<span class="muted review-when">${ago(r.createdAt)}</span></div>
                ${r.comment ? `<p>${esc(r.comment)}</p>` : ""}${about}
            </div>`;
        })
        .join("")}</div>`;
}

/**
 * The top of someone's profile, the same on Fbay and Formhire: picture, name, rating, what they
 * do on both sites, the Fbay / Formhire switch, and the star breakdown.
 * @param {Object} p - From Market.profile.
 * @param {"fbay"|"formhire"} site - Which profile this is.
 * @param {{canReport?: boolean}} [opts]
 * @returns {string}
 */
export function profileHeader(p, site, { canReport = false } = {}) {
    const plural = (n, one, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;
    const stats = [
        `<a href="#/user/${p.id}">${plural(p.itemsSold, "item")} sold · ${fmt(p.activeListings)} for sale</a>`,
        `<a href="#/formhire/user/${p.id}">${plural(p.jobsDone ?? 0, "job")} done · ${plural(p.services ?? 0, "service")}</a>`,
    ];
    return `<div class="panel profile-head">
        <div class="profile-top">
            ${avatar(p.displayName, { large: true, url: p.avatar, animate: true })}
            <div class="profile-name">
                <h2>${esc(p.displayName)}</h2>
                <div>${feedbackBadge(p.summary)}</div>
                <div class="muted profile-stats">${stats.join(`<span class="dot">·</span>`)}</div>
            </div>
            <div class="profile-actions">
                <div class="profile-switch" role="tablist" aria-label="Profile">
                    <a role="tab" class="${site === "fbay" ? "active" : ""}" href="#/user/${p.id}" aria-selected="${site === "fbay"}"><img src="/img/fbay-logo.svg" alt="Fbay"></a>
                    <a role="tab" class="${site === "formhire" ? "active" : ""}" href="#/formhire/user/${p.id}" aria-selected="${site === "formhire"}"><img src="/img/formhire-logo.svg" alt="Formhire"></a>
                </div>
                ${canReport ? `<button class="btn small" id="report-user">${icon("warning", { size: 16 })} Report</button>` : ""}
            </div>
        </div>
        ${ratingBreakdown(p.summary)}
        ${colorShowcase(p.colors)}
    </div>`;
}

/**
 * Someone's Color Shop collection, to show off on their profile: their mascot in the color they
 * have on, and every color they own. The pictures are painted by paintShowcase (colors.js).
 * @param {Object} [c] - From ColorShop.showcase.
 * @returns {string}
 */
function colorShowcase(c) {
    if (!c) return "";
    const mascot = c.site === "formhire" ? "gigi" : "market";
    const name = c.site === "formhire" ? "Gigi" : "Market";
    const pic = (turn, cls, label) => `<img class="${cls}" data-showcase="${mascot}" data-turn="${esc(String(turn))}" alt="${esc(`${name} in ${label}`)}">`;
    const chips = c.mascot
        .map((m) => `<li class="showcase-item${m.tier === "legendary" ? " legendary" : ""}" title="${esc(m.label)}">${pic(m.turn, "showcase-pic", m.label)}<span>${esc(m.label)}</span></li>`)
        .join("");
    const accents = c.accent.map((a) => `<li class="showcase-accent" title="${esc(a.label)} accent"><i style="background:${esc(a.swatch)}"></i><span>${esc(a.label)}</span></li>`).join("");
    return `<div class="color-showcase">
        <div class="showcase-wearing">
            ${pic(c.wearing.turn, "showcase-hero", c.wearing.label)}
            <div><div class="muted">Wearing</div><b>${esc(c.wearing.label)}</b><div class="muted showcase-count">${fmt(c.owned)} of ${fmt(c.total)} colors collected</div></div>
        </div>
        ${chips || accents ? `<div class="showcase-lists">${chips ? `<ul class="showcase-grid">${chips}</ul>` : ""}${accents ? `<ul class="showcase-accents">${accents}</ul>` : ""}</div>` : `<div class="muted showcase-empty">No colors collected yet.</div>`}
    </div>`;
}

/**
 * Five star buttons for picking a rating, plus a hidden-until-picked value.
 * @returns {string}
 */
export function starPicker() {
    return `<span class="star-picker" data-stars="0" role="radiogroup" aria-label="Your rating">${[1, 2, 3, 4, 5]
        .map((n) => `<button type="button" class="star-pick" data-star="${n}" role="radio" aria-checked="false" aria-label="${n} star${n === 1 ? "" : "s"}">${icon("star", { size: 30 })}</button>`)
        .join("")}</span>`;
}

/**
 * Wire up every star picker inside a container: hover previews, click picks.
 * @param {ParentNode} root
 * @param {(stars: number, picker: HTMLElement) => void} [onPick]
 */
export function bindStarPickers(root, onPick) {
    root.querySelectorAll(".star-picker").forEach((picker) => {
        const buttons = [...picker.querySelectorAll("[data-star]")];
        const paint = (n) => buttons.forEach((b) => b.classList.toggle("on", Number(b.dataset.star) <= n));
        buttons.forEach((b) => {
            b.onmouseenter = () => paint(Number(b.dataset.star));
            b.onclick = () => {
                picker.dataset.stars = b.dataset.star;
                buttons.forEach((x) => x.setAttribute("aria-checked", String(x === b)));
                paint(Number(b.dataset.star));
                onPick?.(Number(b.dataset.star), picker);
            };
        });
        picker.onmouseleave = () => paint(Number(picker.dataset.stars));
    });
}

function shuffledDigits() {
    const digits = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
    const random = new Uint32Array(1);
    for (let i = digits.length - 1; i > 0; i--) {
        const range = i + 1;
        const limit = Math.floor(0x100000000 / range) * range;
        let value;
        do {
            crypto.getRandomValues(random);
            value = random[0];
        } while (value >= limit);
        const j = value % range;
        [digits[i], digits[j]] = [digits[j], digits[i]];
    }
    return digits;
}

/**
 * Show a toast in the corner.
 * @param {string} title
 * @param {string} [text]
 * @param {{error?: boolean, sound?: boolean}} [opts]
 */
export function toast(title, text = "", opts = {}) {
    const el = document.createElement("div");
    el.className = `toast${opts.error ? " error" : ""}`;
    el.innerHTML = `<b>${esc(title)}</b>${esc(text)}`;
    document.getElementById("toasts").appendChild(el);
    if (opts.sound !== false) play(opts.error ? "error" : "notify");
    setTimeout(() => {
        el.style.transition = "opacity .4s";
        el.style.opacity = "0";
        setTimeout(() => el.remove(), 400);
    }, 5200);
}

/**
 * Open a Wii-style dialog. Resolves with the clicked action's value (null when dismissed).
 * @param {Object} opts
 * @param {string} [opts.title]
 * @param {string} [opts.body] - HTML.
 * @param {{label: string, value: any, primary?: boolean, danger?: boolean}[]} [opts.actions]
 * @param {boolean} [opts.left] - Left-align the content (forms).
 * @param {string} [opts.className] - Extra class for the dialog box.
 * @param {(root: HTMLElement, close: (v: any) => void) => void} [opts.onMount]
 * @param {boolean} [opts.dismissable]
 * @param {string} [opts.sound]
 * @returns {Promise<any>}
 */
export function dialog({ title = "", body = "", actions = [{ label: "OK", value: true, primary: true }], left = false, className = "", onMount, dismissable = true, sound = "open" }) {
    return new Promise((resolve) => {
        const overlay = document.createElement("div");
        overlay.className = "overlay";
        overlay.innerHTML = `
            <div class="dialog${left ? " left" : ""}${className ? ` ${className}` : ""}" role="dialog" aria-modal="true">
                ${title ? `<h2>${esc(title)}</h2>` : ""}
                <div class="dialog-body">${body}</div>
                ${actions.length ? `<div class="actions">${actions.map((a, i) => `<button class="btn${a.primary ? " primary" : ""}${a.danger ? " danger" : ""}" data-i="${i}">${esc(a.label)}</button>`).join("")}</div>` : ""}
            </div>`;
        let closed = false;
        const close = (value) => {
            if (closed) return;
            closed = true;
            play("close");
            overlay.remove();
            document.removeEventListener("keydown", onKey);
            resolve(value);
        };
        const onKey = (e) => {
            if (e.key === "Escape" && dismissable) close(null);
        };
        overlay.addEventListener("click", (e) => {
            const btn = e.target.closest("[data-i]");
            if (btn && btn.closest(".actions")?.parentElement === overlay.firstElementChild) {
                close(actions[Number(btn.dataset.i)].value);
            } else if (e.target === overlay && dismissable) {
                close(null);
            }
        });
        document.addEventListener("keydown", onKey);
        document.body.appendChild(overlay);
        if (sound) play(sound);
        onMount?.(overlay.querySelector(".dialog"), close);
        overlay.querySelector("input, textarea, .actions .btn.primary")?.focus();
    });
}

/**
 * Two-button "Is this OK?" question.
 * @param {string} title
 * @param {string} bodyHtml
 * @param {string} [yes]
 * @param {string} [no]
 * @returns {Promise<boolean>}
 */
export async function confirm(title, bodyHtml, yes = "Yes", no = "No") {
    const v = await dialog({
        title,
        body: bodyHtml,
        actions: [
            { label: no, value: false },
            { label: yes, value: true, primary: true },
        ],
    });
    return v === true;
}

/**
 * A six-digit error code, like the Wii Shop Channel's: the HTTP status (000 when Fbay couldn't be
 * reached, 999 for a problem in the page itself) and three digits from the message, so the same
 * problem always shows the same code and people can tell an admin which one they saw.
 * @param {number|undefined} status
 * @param {string} message
 * @returns {string}
 */
export function errorCode(status, message) {
    const s = status === undefined || status === null ? 999 : Math.min(Math.max(Math.trunc(Number(status)) || 0, 0), 999);
    return String(s).padStart(3, "0") + String(hash(message) % 1000).padStart(3, "0");
}

/**
 * Show an error popup in red, like the Wii Shop Channel's. Pass the Error itself (from api())
 * to show its error code too; a plain message (like "Enter a bid") shows without one.
 * @param {Error|string} error
 * @param {string} [title]
 * @returns {Promise<void>}
 */
export async function errorDialog(error, title = "") {
    const message = typeof error === "string" ? error : error?.message || "Something went wrong.";
    const code = typeof error === "string" ? "" : errorCode(error?.status, message);
    play("errorPopup");
    mascotReact("error");
    await dialog({
        title,
        className: "error-dialog",
        body: `${code ? `<p class="error-code">Error Code: ${code}</p>` : ""}<p class="error-text">${esc(message)}</p>`,
        actions: [{ label: "OK", value: true }],
        sound: null,
    });
}

/**
 * On-screen number pad for the Formbar PIN. The PIN goes straight to Formbar and is never saved.
 * @param {string} [subtitle]
 * @returns {Promise<string|null>}
 */
export function pinPad(subtitle = "Enter your Formbar PIN to confirm.") {
    let pin = "";
    const digits = shuffledDigits();
    const keys = [...digits.slice(0, 9), "clear", digits[9], "back"];
    return dialog({
        title: "Enter PIN",
        body: `<p class="muted">${esc(subtitle)}</p>
            <div class="pin-display">${"<span></span>".repeat(4)}${'<span class="optional"></span>'.repeat(2)}</div>
            <p class="muted pin-hint">Formbar PINs are 4 to 6 digits.</p>
            <div class="keypad">${keys
                .map((k) => `<button class="btn" data-k="${k}" data-sfx="none">${k === "back" ? icon("back", { size: 28 }) : k === "clear" ? "C" : k}</button>`)
                .join("")}</div>`,
        actions: [
            { label: "Cancel", value: null },
            { label: "OK", value: "__ok", primary: true },
        ],
        onMount(root, close) {
            const slots = [...root.querySelectorAll(".pin-display span")];
            const okBtn = root.querySelector(".actions .btn.primary");
            const render = () => {
                slots.forEach((s, i) => s.classList.toggle("filled", i < pin.length));
                okBtn.disabled = pin.length < 4;
            };
            const press = (k) => {
                if (k === "back") {
                    pin = pin.slice(0, -1);
                    play("keyBack");
                } else if (k === "clear") {
                    pin = "";
                    play("keyBack");
                } else if (pin.length < 6) {
                    pin += k;
                    phoneKey();
                }
                render();
            };
            root.querySelector(".keypad").addEventListener("click", (e) => {
                const b = e.target.closest("[data-k]");
                if (b) press(b.dataset.k);
            });
            okBtn.addEventListener("click", (e) => {
                if (pin.length >= 4) {
                    e.stopPropagation();
                    close(pin);
                }
            });
            // The keyboard works too: digits (top row or number pad), Backspace, Delete to clear,
            // and Enter for OK. The matching on-screen key lights up.
            const flash = (k) => {
                const b = root.querySelector(`.keypad [data-k="${k}"]`);
                if (!b) return;
                b.classList.add("pressed");
                setTimeout(() => b.classList.remove("pressed"), 120);
            };
            const onKey = (e) => {
                if (!root.isConnected) return document.removeEventListener("keydown", onKey);
                if (e.ctrlKey || e.metaKey || e.altKey) return;
                const k = /^\d$/.test(e.key) ? e.key : e.key === "Backspace" ? "back" : e.key === "Delete" ? "clear" : null;
                if (k) {
                    e.preventDefault();
                    press(k);
                    flash(k);
                } else if (e.key === "Enter") {
                    // Don't let Enter also "click" whichever keypad button has focus.
                    e.preventDefault();
                    if (pin.length >= 4) close(pin);
                }
            };
            document.addEventListener("keydown", onKey);
            render();
        },
    }).then((v) => (v === "__ok" ? (pin.length >= 4 ? pin : null) : v));
}

/**
 * Wii Shop style "Please wait..." screen with a spinner and a bar. Formbar doesn't say how far
 * along a payment is, so the bar shows moving stripes (working, no fake percentage) until it
 * really finishes. Call finish() or close() on the returned handle.
 * @param {string} title
 * @param {string} [text]
 * @returns {{finish: () => Promise<void>, close: () => void}}
 */
export function progress(title, text = "Please wait...") {
    const overlay = document.createElement("div");
    overlay.className = "overlay";
    const dots = Array.from({ length: 8 }, (_, i) => `<i style="transform:rotate(${i * 45}deg);animation-delay:${(i - 8) * 0.12}s"></i>`).join("");
    overlay.innerHTML = `<div class="dialog"><h2>${esc(title)}</h2><p class="muted">${esc(text)}</p>
        <div class="wii-spinner">${dots}</div><div class="progress waiting"><div></div></div></div>`;
    document.body.appendChild(overlay);
    return {
        async finish() {
            overlay.querySelector(".progress").classList.remove("waiting");
            overlay.querySelector(".progress div").style.width = "100%";
            // Just long enough to see it finish.
            await new Promise((r) => setTimeout(r, 380));
            overlay.remove();
        },
        close() {
            overlay.remove();
        },
    };
}

/**
 * Summarise an escrow payload like {"0": 50, "4": 1}.
 * @param {Record<string, number>} payload
 * @param {Record<string, string>} [names] - Item ID to name.
 * @returns {string}
 */
export function payloadText(payload, names = {}) {
    return Object.entries(payload || {})
        .map(([k, v]) => (k === "0" ? pogs(v) : `${fmt(v)}x ${names[k] || `Item #${k}`}`))
        .join(" + ");
}

// While a dialog is open, the page behind it doesn't scroll, so there is only ever one scroll bar.
new MutationObserver(() => {
    document.documentElement.classList.toggle("modal-open", Boolean(document.querySelector("body > .overlay")));
}).observe(document.body, { childList: true });

/**
 * The summary at the top of My Fbay and My Formhire: who you are, then a row of numbers that link
 * to where they're listed. Numbers marked todo are things waiting on you.
 * @param {{who: string, stats: {n: number, label: string, href: string, todo?: boolean}[]}} opts - who is HTML.
 */
export function dashHeader({ who, stats }) {
    return `<div class="panel dash-head">
        <div class="dash-who">${who}</div>
        <div class="dash-stats">${stats
            .map((s) => `<a class="dash-stat${s.todo && s.n ? " todo" : ""}" href="${esc(s.href)}"><b>${fmt(s.n)}</b><span>${esc(s.label)}</span></a>`)
            .join("")}</div>
    </div>`;
}

/**
 * Tabs sorted into labelled groups (Buying, Selling, ...). Each tab is [label, count]; a count
 * shows as a badge when it's more than 0.
 * @param {[string, Record<string, [string, number?]>][]} groups
 * @param {string} active
 * @param {(key: string) => string} hrefFor
 */
export function groupedTabs(groups, active, hrefFor) {
    return `<div class="tab-groups">${groups
        .map(
            ([label, tabs]) => `<div class="tab-group"><div class="tab-group-label">${esc(label)}</div><div class="tabs">${Object.entries(tabs)
                .map(([k, [name, n]]) => `<a class="tab${k === active ? " active" : ""}" href="${esc(hrefFor(k))}">${esc(name)}${n ? `<span class="tab-badge">${fmt(n)}</span>` : ""}</a>`)
                .join("")}</div></div>`
        )
        .join("")}</div>`;
}

/** A titled part of a page, left out when it has nothing in it. */
export const section = (title, html, count) => (html ? `<div class="section-title">${esc(title)}${count != null ? ` <span class="section-count">${fmt(count)}</span>` : ""}</div>${html}` : "");
