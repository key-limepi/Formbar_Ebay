// Shared UI helpers: escaping, formatting, item art, Wii-style dialogs, PIN pad, toasts.
import { play, phoneKey } from "./sfx.js";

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
    cart: '<path d="M2.5 4h2.6l2.3 10.5h10.3l2.1-7.5H6.4"/><circle cx="9.5" cy="19" r="1.6"/><circle cx="16.5" cy="19" r="1.6"/>',
    gavel: '<path d="M13.5 3.5l6.5 6.5-2.8 2.8-6.5-6.5z"/><path d="M9.6 7.4l6.5 6.5"/><path d="M12.2 10.6L4 18.8"/><path d="M3 21.2h8.5"/>',
    swap: '<path d="M4 8h14"/><path d="M14 4l4 4-4 4"/><path d="M20 16H6"/><path d="M10 12l-4 4 4 4"/>',
    tag: '<path d="M3 12.2V3h9.2l8.8 8.8-9.2 9.2z"/><circle cx="7.6" cy="7.6" r="1.5"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.2 3.6-6.5 8-6.5s8 2.3 8 6.5"/>',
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
    const inner = safeImage ? `<img src="${esc(safeImage)}" alt="" loading="lazy">` : `<span class="glyph">${esc(initials)}</span>`;
    const qty = opts.qty > 1 ? `<span class="qty">x${fmt(opts.qty)}</span>` : "";
    return `<div class="art${opts.big ? " big" : ""}" style="--art-bg:${bg}">${inner}${qty}</div>`;
}

/**
 * Round profile picture, or coloured initials when the user hasn't chosen one.
 * @param {string} name
 * @param {{small?: boolean, large?: boolean, url?: string|null}} [opts]
 * @returns {string}
 */
export function avatar(name, opts = {}) {
    const size = opts.small ? " sm" : opts.large ? " lg" : "";
    // Profile pictures are symbol-and-color designs the server draws as SVG data URLs, or photos
    // from the stock photo library.
    if (opts.url && /^(data:image\/svg\+xml,|https:\/\/(api\.openverse\.org|images\.unsplash\.com|plus\.unsplash\.com)\/)/.test(opts.url)) {
        return `<span class="avatar${size}"><img src="${esc(opts.url)}" alt="${esc(name)}"></span>`;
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
 * eBay-style "(12 star 98%)" feedback badge.
 * @param {{score: number, percent: number|null}} fb
 * @returns {string}
 */
export function feedbackBadge(fb) {
    if (!fb) return "";
    const pct = fb.percent == null ? "New" : `${fb.percent}%`;
    const unpaid = fb.unpaid ? ` <span style="color:var(--bad);font-size:.85em">${fb.unpaid} unpaid</span>` : "";
    return `<span class="stars">(${fb.score} ${icon("star", { size: 13 })})</span> <span class="muted">${pct}</span>${unpaid}`;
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
 * @param {(root: HTMLElement, close: (v: any) => void) => void} [opts.onMount]
 * @param {boolean} [opts.dismissable]
 * @param {string} [opts.sound]
 * @returns {Promise<any>}
 */
export function dialog({ title = "", body = "", actions = [{ label: "OK", value: true, primary: true }], left = false, onMount, dismissable = true, sound = "open" }) {
    return new Promise((resolve) => {
        const overlay = document.createElement("div");
        overlay.className = "overlay";
        overlay.innerHTML = `
            <div class="dialog${left ? " left" : ""}" role="dialog" aria-modal="true">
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
 * Show an error dialog.
 * @param {string} message
 * @param {string} [title]
 * @returns {Promise<void>}
 */
export async function errorDialog(message, title = "An error has occurred.") {
    play("errorPopup");
    await dialog({ title, body: `<p>${esc(message)}</p>`, actions: [{ label: "OK", value: true, primary: true }], sound: null });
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
            const onKey = (e) => {
                if (!root.isConnected) return document.removeEventListener("keydown", onKey);
                if (e.key === "Backspace") press("back");
                else if (e.key === "Enter" && pin.length >= 4) close(pin);
            };
            document.addEventListener("keydown", onKey);
            render();
        },
    }).then((v) => (v === "__ok" ? (pin.length >= 4 ? pin : null) : v));
}

/**
 * Wii Shop style "Please wait..." screen with a spinner and a filling bar.
 * Call done(), fail() or close() on the returned handle.
 * @param {string} title
 * @param {string} [text]
 * @returns {{close: () => void}}
 */
export function progress(title, text = "Please wait...") {
    const overlay = document.createElement("div");
    overlay.className = "overlay";
    const dots = Array.from({ length: 8 }, (_, i) => `<i style="transform:rotate(${i * 45}deg);animation-delay:${(i - 8) * 0.12}s"></i>`).join("");
    overlay.innerHTML = `<div class="dialog"><h2>${esc(title)}</h2><p class="muted">${esc(text)}</p>
        <div class="wii-spinner">${dots}</div><div class="progress"><div></div></div></div>`;
    document.body.appendChild(overlay);
    const bar = overlay.querySelector(".progress div");
    let pct = 0;
    const timer = setInterval(() => {
        pct = Math.min(92, pct + (95 - pct) * 0.18);
        bar.style.width = `${pct}%`;
    }, 180);
    return {
        async finish() {
            clearInterval(timer);
            bar.style.width = "100%";
            await new Promise((r) => setTimeout(r, 380));
            overlay.remove();
        },
        close() {
            clearInterval(timer);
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
