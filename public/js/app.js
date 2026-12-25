// Fbay single-page app. Hash routes, Wii Shop look, sounds from sfx.js.
import * as sfx from "./sfx.js";
import { getSettings, updateSettings } from "./settings.js";
import { preloadFiles } from "./preload.js";
import { preloadColors, mascotHTML, mountMascots, startBuddy, mascotReact, MascotRig } from "./mascot.js";
import { applyColors, paintShowcase } from "./colors.js";
import { appealBox, drawAdminAppeals } from "./appeals.js";
import { FORMHIRE_ADMIN_TABS, drawFormhireAdminTab, formhireAdminStats } from "./formhire-admin.js";
import { renderHelp } from "./help.js";
import { showRules, askRules, rulesAgreed } from "./rules.js";
import { setupFormhire, renderFormhire, setSite, drawSiteSwitch, FORMHIRE_NAV, reportUserFlow } from "./formhire.js";
import { esc, dashHeader, groupedTabs, section, safeHref, fmt, pogs, timeLeft, ago, art, freezeGifs, icon, avatar, feedbackBadge, starRating, ratingBreakdown, reviewList, profileHeader, starPicker, bindStarPickers, toast, dialog, confirm, errorDialog, errorCode, pinPad, progress, payloadText } from "./ui.js";

const $ = (sel, root = document) => root.querySelector(sel);
const view = $("#view");

const state = {
    config: null,
    user: null,
    digipogs: 0,
    unread: 0,
    cartCount: 0,
    lastViewedListing: null,
    sell: null,
};

const CATEGORY_LABELS = {
    collectibles: "Collectibles",
    passes: "Passes & Tickets",
    powerups: "Power-ups",
    shares: "Pool Shares",
    cosmetics: "Cosmetics",
    food: "Snacks & Food",
    other: "Other",
};

const TYPE_LABELS = { sale: "Buy It Now", auction: "Auction", trade: "Trade" };

/**
 * Call the Fbay API.
 * @param {string} method
 * @param {string} path
 * @param {Object} [body]
 * @returns {Promise<any>}
 */
async function api(method, path, body) {
    let res;
    try {
        res = await fetch(`/api${path}`, {
            method,
            headers: body ? { "Content-Type": "application/json" } : {},
            body: body ? JSON.stringify(body) : undefined,
            credentials: "same-origin",
        });
    } catch {
        // Status 0 means Fbay couldn't be reached at all (error code 000...).
        const err = new Error("Fbay couldn't be reached. Check your internet connection.");
        err.status = 0;
        throw err;
    }
    let data = {};
    try {
        data = await res.json();
    } catch {}
    if (!res.ok) {
        // The Formbar sign-in ran out: renew it through Formbar. The page is leaving, so never settle.
        if (res.status === 401 && data.signedOut && renewSignIn()) return new Promise(() => {});
        const err = new Error(data.error || `Request failed (${res.status}).`);
        err.status = res.status;
        throw err;
    }
    return data;
}

/** Reload balance and badge counts. */
/** Set while this browser has a Fbay sign-in that can be renewed automatically. */
const SIGNED_IN_KEY = "fbay.signedIn";

/**
 * Formbar sign-ins last 15 minutes. When one runs out, send the browser back through Formbar's
 * sign-in page: if the user is still signed in to Formbar it comes straight back with a fresh
 * sign-in, so they stay signed in to Fbay as long as they stay signed in to Formbar.
 * Tries at most once a minute, so a sign-in that keeps failing can't loop.
 * @returns {boolean} True if the browser is on its way to Formbar.
 */
function renewSignIn() {
    if (!state.config?.formbarLoginEnabled || !localStorage.getItem(SIGNED_IN_KEY)) return false;
    const last = Number(sessionStorage.getItem("fbay.renewedAt")) || 0;
    if (Date.now() - last < 60_000) return false;
    sessionStorage.setItem("fbay.renewedAt", String(Date.now()));
    const next = location.hash.startsWith("#/login") ? "#/" : location.hash || "#/";
    location.assign(`/api/auth/formbar/start?next=${encodeURIComponent(next)}`);
    return true;
}

async function refreshMe() {
    const me = await api("GET", "/me");
    state.user = me.user;
    if (me.user) localStorage.setItem(SIGNED_IN_KEY, "1");
    state.digipogs = me.digipogs || 0;
    state.unread = me.unread || 0;
    state.toPay = me.toPay || 0;
    state.cartCount = me.cartCount || 0;
    applyColors(me.colors || { mascot: "purple", accent: "purple", mascotTurn: 0 });
    applyColors(me.formhireColors || { mascot: "purple", accent: "purple", mascotTurn: 0 }, "formhire");
    renderChromeStatus();
}

function renderChromeStatus() {
    const signedIn = Boolean(state.user);
    $("#btn-notifications").classList.toggle("hidden", !signedIn);
    const nb = $("#badge-notifications");
    nb.textContent = state.unread > 9 ? "9+" : state.unread;
    nb.classList.toggle("hidden", !state.unread);
    $("#btn-cart").classList.toggle("hidden", !signedIn);
    const cb = $("#badge-cart");
    cb.textContent = state.cartCount > 9 ? "9+" : state.cartCount;
    cb.classList.toggle("hidden", !state.cartCount);
    $("#points").innerHTML = signedIn ? `<div class="amount">${fmt(state.digipogs)}</div><div class="label">Digipogs</div>` : "";
    $("#points").title = signedIn ? "Your Formbar digipogs" : "";
    $("#btn-sound").innerHTML = icon(sfx.isMuted() ? "mute" : "speaker", { size: 30 });
}

/** The main menu, always at the top. `match` lists the pages that count as being in that section. */
const NAV = [
    { href: "#/", label: "Home", match: [""] },
    { href: "#/shop", label: "Shop", match: ["shop", "listing", "cart", "user"] },
    { href: "#/sell", label: "Sell", match: ["sell"], signedIn: true },
    { href: "#/my", label: "My Fbay", match: ["my"], signedIn: true },
    { href: "#/colors", label: "Color Shop", match: ["colors"] },
    { href: "#/admin", label: "Admin", match: ["admin"], admin: true },
];

/** Draw the main menu with the current section highlighted. */
function renderNav() {
    const [first, second] = (location.hash || "#/").slice(2).split("?")[0].split("/");
    // Formhire has its own menu; its sections are the part after "formhire/". The login,
    // settings and admin pages keep the menu of the site you came from.
    const formhire = first === "formhire" || (["login", "settings", "admin"].includes(first) && document.documentElement.dataset.site === "formhire");
    const section = first === "formhire" ? second || "" : first;
    const menu = formhire ? FORMHIRE_NAV : NAV;
    const links = menu.filter((n) => (!n.signedIn || state.user) && (!n.admin || state.user?.admin)).map((n) => {
        const badge = n.href === "#/my" && state.toPay ? ` <span class="nav-badge" title="${state.toPay} waiting for you to pay">${state.toPay}</span>` : "";
        return `<a class="navlink${n.match.includes(section) ? " active" : ""}" href="${n.href}"${n.match.includes(section) ? ' aria-current="page"' : ""}>${esc(n.label)}${badge}</a>`;
    });
    // A hidden spot in the gap between Home and Shop, for people hunting for the code.
    if (!formhire && codeHuntOpen() && NAV[0].href === "#/" && NAV[1].href === "#/shop") links.splice(1, 0, `<span class="between" aria-hidden="true"></span>`);
    if (!state.user && section !== "login") links.push(`<a class="navlink signin" href="#/login">Sign In</a>`);
    $("#mainnav").innerHTML = links.join("");
}

/**
 * Set the page header for the current screen: a Back link, the title, and the page's main action.
 * The Fbay logo and the main menu are always in the top bar.
 * @param {Object} opts
 * @param {string} opts.title
 * @param {string|Function|null} [opts.back] - Hash to go back to, or a handler. null for no Back link.
 * @param {string} [opts.backLabel]
 * @param {string} [opts.left] - Extra HTML for the left side.
 * @param {string} [opts.right] - The page's main action(s).
 * @param {boolean} [opts.header] - false to hide the page header (the home page has its own).
 */
function chrome({ title, back = "#/", backLabel = "Back", left = "", right = "", header = true }) {
    $("#page-title").textContent = title;
    document.querySelector(".pagehead").classList.toggle("hidden", !header);
    document.title = `${title} - ${document.documentElement.dataset.site === "formhire" ? "Formhire" : "Fbay"}`;
    const leftEl = $("#bar-left");
    leftEl.innerHTML = (back ? `<button class="btn back" id="bar-back" data-sfx="close"><span aria-hidden="true">‹</span> ${esc(backLabel)}</button>` : "") + left;
    if (back) {
        $("#bar-back").onclick = () => (typeof back === "function" ? back() : (location.hash = back));
    }
    $("#bar-right").innerHTML = right;
    renderNav();
    renderChromeStatus();
}

/**
 * Run a money/item-moving action: confirm, PIN, spinner, result.
 * @param {Object} opts
 * @param {string} opts.confirmTitle
 * @param {string} opts.confirmBody - HTML.
 * @param {string} opts.pinText
 * @param {string} opts.waitTitle
 * @param {(pin: string) => Promise<any>} opts.run
 * @param {string|((result: any) => string)} opts.doneTitle
 * @param {string|((result: any) => string)} opts.doneText - HTML.
 * @param {string} [opts.doneSound]
 * @returns {Promise<any|null>} The API result, or null if cancelled/failed.
 */
async function secureAction({ confirmTitle, confirmBody, pinText, waitTitle, run, doneTitle, doneText, doneSound = "success" }) {
    if (!(await confirm(confirmTitle, confirmBody))) return null;
    const pin = await pinPad(pinText);
    if (!pin) return null;
    const wait = progress(waitTitle, "Talking to Formbar. Please don't close this page.");
    try {
        const result = await run(pin);
        await wait.finish();
        sfx.play(doneSound);
        const title = typeof doneTitle === "function" ? doneTitle(result) : doneTitle;
        const text = typeof doneText === "function" ? doneText(result) : doneText;
        await dialog({ title, body: `<p>${text}</p>`, sound: null });
        refreshMe().catch(() => {});
        return result;
    } catch (err) {
        wait.close();
        await errorDialog(err);
        return null;
    }
}

function requireLogin() {
    if (state.user) return true;
    location.hash = `#/login?next=${encodeURIComponent(location.hash || "#/")}`;
    return false;
}

/**
 * A listing's title, followed by the real item's name in gray, like "Come check out this item! (Blade Chest)".
 * The name is left out when the title already says it.
 * @param {Object} l - Listing.
 * @returns {string} HTML.
 */
function listingTitle(l) {
    const name = String(l.item?.name || "").trim();
    if (!name || String(l.title).toLowerCase().includes(name.toLowerCase())) return esc(l.title);
    return `${esc(l.title)} <span class="item-name">(${esc(name)})</span>`;
}

/**
 * The picture to show for a listing: its first photo, or the item's own picture.
 * @param {Object} l - Listing.
 * @returns {Object} Something art() can draw.
 */
function cover(l) {
    return l.photos?.length ? { ...l.item, image: l.photos[0].thumb, gif: l.photos[0].gif } : l.item;
}

/**
 * "Photo by X on Unsplash" line for a stock photo.
 * @param {Object} p - Stock photo.
 * @returns {string} HTML
 */
function photoCredit(p) {
    if (p?.gif) return `GIF from ${p.source?.url ? `<a href="${safeHref(p.source.url)}" target="_blank" rel="noopener noreferrer">${esc(p.source.name)}</a>` : esc(p.source?.name || "the web")}`;
    if (!p?.credit) return "";
    const link = (text, url) => (url ? `<a href="${safeHref(url)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>` : esc(text));
    const license = p.license && p.license !== "Unsplash License" ? ` · ${esc(p.license)}` : "";
    return `Photo by ${link(p.credit.name, p.credit.url)} on ${link(p.source.name, p.source.url)}${license}`;
}

const SPINNER = `<div class="wii-spinner">${Array.from({ length: 8 }, (_, i) => `<i style="transform:rotate(${i * 45}deg);animation-delay:${(i - 8) * 0.12}s"></i>`).join("")}</div>`;

/** The built-in symbols and colors (see lib/designs.js), loaded once. */
async function loadDesigns() {
    state.designs ??= await api("GET", "/designs");
    return state.designs;
}

/**
 * Draw a symbol-and-color picture. Same drawing as designImage() in lib/designs.js; the server
 * draws the real one from the design ID, this is only for previews.
 * @param {string} symbol - Symbol key, or "none".
 * @param {string} color
 * @returns {string} SVG data URL.
 */
function designImage(symbol, color) {
    const c = state.designs.colors.find((x) => x.key === color) || state.designs.colors[0];
    const s = state.designs.symbols.find((x) => x.key === symbol);
    const art = s ? `<g transform="translate(36 21) scale(2)" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${s.svg}</g>` : "";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 90"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c.from}"/><stop offset="1" stop-color="${c.to}"/></linearGradient></defs><rect width="120" height="90" fill="url(#g)"/>${art}</svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/**
 * Symbol and color chooser with a live preview, drawn into el.
 * @param {HTMLElement} el
 * @param {{symbol: string, color: string}|null} start
 * @param {(choice: {symbol: string, color: string}) => void} onChange
 * @param {{round?: boolean}} [opts] - Round preview, for profile pictures.
 */
function mountDesignPicker(el, start, onChange, opts = {}) {
    const d = state.designs;
    let symbol = start?.symbol ?? "star";
    let color = start?.color ?? "purple";
    const draw = () => {
        el.innerHTML = `<div class="design-picker">
            <div class="design-preview${opts.round ? " round" : ""}"><img src="${esc(designImage(symbol, color))}" alt="Preview"></div>
            <div class="design-options">
                <div class="design-label">Color</div>
                <div class="swatches">${d.colors
                    .map((c) => `<button type="button" class="swatch${c.key === color ? " active" : ""}" data-color="${esc(c.key)}" title="${esc(c.label)}" aria-label="${esc(c.label)}" style="background:linear-gradient(135deg, ${esc(c.from)}, ${esc(c.to)})"></button>`)
                    .join("")}</div>
                <div class="design-label">Symbol</div>
                <div class="symbol-grid">
                    <button type="button" class="symbol-btn none${symbol === "none" ? " active" : ""}" data-symbol="none" title="No symbol, just the color">None</button>
                    ${d.symbols
                        .map(
                            (s) => `<button type="button" class="symbol-btn${s.key === symbol ? " active" : ""}" data-symbol="${esc(s.key)}" title="${esc(s.label)}" aria-label="${esc(s.label)}">
                                <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${s.svg}</svg></button>`
                        )
                        .join("")}
                </div>
            </div></div>`;
        el.querySelectorAll("[data-color]").forEach(
            (b) =>
                (b.onclick = () => {
                    color = b.dataset.color;
                    sfx.play("select");
                    draw();
                    onChange({ symbol, color });
                })
        );
        el.querySelectorAll("[data-symbol]").forEach(
            (b) =>
                (b.onclick = () => {
                    symbol = b.dataset.symbol;
                    sfx.play("select");
                    draw();
                    onChange({ symbol, color });
                })
        );
    };
    draw();
    onChange({ symbol, color });
}

/**
 * Let the seller add a listing picture: a photo from the stock photo library, or a built-in symbol
 * and color. Listings can't use any other pictures.
 * @param {string} query - Photo search to start with.
 * @param {string[]} takenIds - Pictures already on the listing.
 * @returns {Promise<Object|null>} The chosen picture, or null.
 */
async function pickListingImage(query, takenIds, opts = {}) {
    let designsReady = true;
    try {
        await loadDesigns();
    } catch {
        designsReady = false;
    }
    return dialog({
        title: opts.title || "Add a picture",
        left: true,
        body: `<div class="tabs picker-tabs"><button type="button" class="tab active" data-pane="photos">${icon("picture", { size: 18 })} Photos</button>
                <button type="button" class="tab" data-pane="design">${icon("star", { size: 18 })} Symbols &amp; colors</button>
                <button type="button" class="tab" data-pane="gif">${icon("picture", { size: 18 })} GIF</button></div>
            <div data-pane-body="photos">
                <p class="muted" style="margin-top:0">Choose a photo from the ${esc(state.config.stockPhotos || "stock")} photo library.</p>
                <form class="stock-search" id="stock-form"><input class="field" id="stock-q" maxlength="80" value="${esc(query)}" placeholder="Search for photos" aria-label="Search for photos">
                <button class="btn primary" type="submit">${icon("search", { size: 20 })} Search</button></form>
                <div class="stock-results" id="stock-results"></div>
            </div>
            <div data-pane-body="gif" hidden>
                <p class="muted" style="margin-top:0">Find a GIF on <a href="https://tenor.com/" target="_blank" rel="noopener noreferrer">tenor.com</a> or <a href="https://giphy.com/" target="_blank" rel="noopener noreferrer">giphy.com</a>, then copy its link and paste it here. On Tenor, right-click the GIF and choose <b>Copy Image Address</b> (on a phone, press and hold it). ${opts.round ? "It plays on your profile. Next to your listings it only plays when someone hovers over it." : "On listing cards it only plays when someone hovers over it."}</p>
                <form class="stock-search" id="gif-form"><input class="field" id="gif-url" maxlength="500" placeholder="https://media.tenor.com/....gif" aria-label="GIF link" autocomplete="off">
                <button class="btn" type="submit">Preview</button></form>
                <div id="gif-preview" class="gif-preview${opts.round ? " round" : ""}"></div>
                <div class="row" style="justify-content:flex-end;margin-top:14px"><button type="button" class="btn primary" id="gif-use" disabled>Use This GIF</button></div>
            </div>
            <div data-pane-body="design" hidden>
                <p class="muted" style="margin-top:0">No photo? Pick a symbol and a color instead.</p>
                <div id="design-picker">${designsReady ? "" : `<div class="empty">Symbols and colors couldn't be loaded. Try again in a moment.</div>`}</div>
                <div class="row" style="justify-content:flex-end;margin-top:14px"><button type="button" class="btn primary" id="design-use"${designsReady ? "" : " disabled"}>Use This Picture</button></div>
            </div>`,
        actions: [{ label: "Cancel", value: null }],
        onMount: (root, close) => {
            root.classList.add("stock-dialog");
            const showPane = (name) => {
                root.querySelectorAll("[data-pane]").forEach((t) => t.classList.toggle("active", t.dataset.pane === name));
                root.querySelectorAll("[data-pane-body]").forEach((p) => (p.hidden = p.dataset.paneBody !== name));
            };
            root.querySelectorAll("[data-pane]").forEach((t) => (t.onclick = () => showPane(t.dataset.pane)));
            let choice = null;
            if (designsReady) mountDesignPicker(root.querySelector("#design-picker"), null, (c) => (choice = c), { round: opts.round });
            root.querySelector("#design-use").onclick = () => {
                if (!choice) return;
                const id = `design:${choice.symbol}:${choice.color}`;
                const url = designImage(choice.symbol, choice.color);
                if (takenIds.includes(id)) return toast("Already added", "That picture is already on this listing.", { sound: false });
                if (opts.round) return close({ id });
                close({ id, kind: "design", thumb: url, url, alt: "", credit: null, source: null, license: "" });
            };
            const gifForm = root.querySelector("#gif-form");
            if (gifForm) {
                let gif = null;
                const preview = root.querySelector("#gif-preview");
                const use = root.querySelector("#gif-use");
                const check = async () => {
                    const url = root.querySelector("#gif-url").value.trim();
                    gif = null;
                    use.disabled = true;
                    if (!url) return (preview.innerHTML = "");
                    preview.innerHTML = `<div class="empty">${SPINNER}Checking the link...</div>`;
                    try {
                        const saved = await api("POST", "/gifs", { url });
                        if (root.querySelector("#gif-url").value.trim() !== url) return;
                        // Make sure it really is a picture that loads before it can be used.
                        await new Promise((resolve, reject) => {
                            const img = new Image();
                            img.onload = resolve;
                            img.onerror = () => reject(new Error(`That GIF didn't load. Check the link and try again.`));
                            img.src = saved.url;
                        });
                        if (root.querySelector("#gif-url").value.trim() !== url) return;
                        gif = saved;
                        preview.innerHTML = `<img src="${esc(saved.url)}" alt="GIF preview"><div class="muted">GIF from ${esc(saved.source.name)}</div>`;
                        use.disabled = takenIds.includes(saved.id);
                        if (use.disabled) preview.insertAdjacentHTML("beforeend", `<div class="muted">That GIF is already on this listing.</div>`);
                    } catch (err) {
                        preview.innerHTML = `<div class="empty">${icon("warning", { size: 32 })}<br>${esc(err.message)}</div>`;
                    }
                };
                gifForm.onsubmit = (e) => {
                    e.preventDefault();
                    check();
                };
                root.querySelector("#gif-url").addEventListener("paste", () => setTimeout(check, 0));
                use.onclick = () => gif && close(opts.round ? { id: gif.id } : gif);
            }
            const results = root.querySelector("#stock-results");
            let photos = [];
            let q = "";
            let page = 1;
            let pages = 1;
            let busy = false;
            const draw = () => {
                results.innerHTML = photos.length
                    ? `<div class="stock-grid">${photos
                          .map((p, i) => {
                              const taken = takenIds.includes(p.id);
                              return `<button type="button" class="stock-pick" data-pick="${i}"${taken ? " disabled" : ""} title="${esc(p.alt || "Photo")} (by ${esc(p.credit.name)})">
                                  <img src="${esc(p.thumb)}" alt="${esc(p.alt)}" loading="lazy">${taken ? `<span class="stock-taken">Added</span>` : ""}
                                  <span class="stock-credit">${esc(p.credit.name)}</span></button>`;
                          })
                          .join("")}</div>${page < pages ? `<div class="row" style="justify-content:center;margin-top:12px"><button type="button" class="btn" id="stock-more">More photos</button></div>` : ""}`
                    : `<div class="empty">No photos found. Try other words, or use a symbol or color instead.</div>`;
                results.querySelectorAll("[data-pick]").forEach((b) => (b.onclick = () => close(photos[Number(b.dataset.pick)])));
                const more = results.querySelector("#stock-more");
                if (more) more.onclick = () => search(true);
            };
            const search = async (more = false) => {
                if (busy) return;
                if (!more) {
                    q = root.querySelector("#stock-q").value.trim();
                    if (!q) return;
                    page = 1;
                    photos = [];
                    results.innerHTML = `<div class="empty">${SPINNER}Searching...<br><span class="muted" style="font-size:14px">New searches can take a few seconds.</span></div>`;
                } else {
                    page += 1;
                    const btn = results.querySelector("#stock-more");
                    if (btn) {
                        btn.disabled = true;
                        btn.textContent = "Loading...";
                    }
                }
                busy = true;
                try {
                    const data = await api("GET", `/stock-photos?${new URLSearchParams({ q, page })}`);
                    const seen = new Set(photos.map((p) => p.id));
                    photos.push(...data.photos.filter((p) => !seen.has(p.id)));
                    pages = data.pages;
                    draw();
                } catch (err) {
                    if (more) page -= 1;
                    results.innerHTML = `<div class="empty">${icon("warning", { size: 36 })}<br>${esc(err.message)}
                        ${designsReady ? `<div style="margin-top:12px"><button type="button" class="btn" id="stock-to-design">Use a symbol or color instead</button></div>` : ""}</div>`;
                    const alt = results.querySelector("#stock-to-design");
                    if (alt) alt.onclick = () => showPane("design");
                } finally {
                    busy = false;
                }
            };
            root.querySelector("#stock-form").onsubmit = (e) => {
                e.preventDefault();
                search();
            };
            if (query) search();
        },
    });
}

function salePrice(l) {
    if (!l.discountPercent) return `<b>${fmt(l.price)}</b> Digipogs`;
    return `<s class="muted">${fmt(l.originalPrice)}</s> <b>${fmt(l.price)}</b> Digipogs <span class="type-chip sale">${l.discountPercent}% off</span>`;
}

/**
 * A listing tag (like Reddit flair), as a chip in the tag's own color. Clicking it shows every
 * listing with that tag.
 * @param {string} key
 * @param {{link?: boolean}} [opts]
 */
function tagChip(key, { link = false } = {}) {
    const tag = state.config.tags?.[key];
    if (!tag) return "";
    const style = `style="background:${esc(tag.color)}"`;
    return link
        ? `<a class="type-chip tag" ${style} href="#/shop?tag=${encodeURIComponent(key)}">${esc(tag.label)}</a>`
        : `<span class="type-chip tag" ${style}>${esc(tag.label)}</span>`;
}

/**
 * Checkboxes for picking tags.
 * @param {string[]} selected
 * @param {{admin?: boolean}} [opts] - Admins also see the admin-only tags.
 */
function tagPicker(selected, { admin = false } = {}) {
    return `<div class="tag-picker">${Object.entries(state.config.tags || {})
        .filter(([, t]) => admin || !t.adminOnly)
        .map(
            ([k, t]) =>
                `<label class="tag-option"><input type="checkbox" name="tag" value="${esc(k)}"${selected.includes(k) ? " checked" : ""}> <span class="type-chip tag" style="background:${esc(t.color)}">${esc(t.label)}</span>${t.adminOnly ? ` <span class="muted">(admins only)</span>` : ""}</label>`
        )
        .join("")}</div>`;
}

/**
 * Ask which tags a listing should have.
 * @param {Object} l - Listing.
 * @param {boolean} admin
 * @returns {Promise<string[]|null>} The picked tags, or null if cancelled.
 */
async function editTagsDialog(l, admin) {
    let picked = [...l.tags];
    const max = state.config.maxSellerTags;
    const ok = await dialog({
        title: admin && !l.isSeller ? "Tag this listing (admin)" : "Tags",
        left: true,
        body: `<p class="muted">${admin ? "As an admin you can use any tag, as many as you like." : `Pick up to ${max} tags that describe your listing. Buyers can browse by tag.`}</p>${tagPicker(picked, { admin })}`,
        actions: [{ label: "Cancel", value: false }, { label: "Save Tags", value: true, primary: true }],
        onMount: (root) =>
            root.querySelectorAll("input[name=tag]").forEach(
                (box) =>
                    (box.onchange = () => {
                        picked = [...root.querySelectorAll("input[name=tag]:checked")].map((b) => b.value);
                        if (!admin) {
                            const sellerPicked = picked.filter((k) => !state.config.tags[k]?.adminOnly);
                            root.querySelectorAll("input[name=tag]:not(:checked)").forEach((b) => (b.disabled = sellerPicked.length >= max));
                        }
                    })
            ),
    });
    if (!ok) return null;
    // A seller never sees admin-only tags; the server keeps them.
    return admin ? picked : picked.filter((k) => !state.config.tags[k]?.adminOnly);
}

/** The small "Promoted" tag on listings a seller paid to put at the top. */
function promotedTag() {
    return `<span class="type-chip promoted" title="The seller paid to show this listing at the top">Promoted</span>`;
}

/** The "Private" tag on listings only the seller's chosen users can see. */
function privateTag() {
    return `<span class="type-chip private" title="Only people the seller picked can see this listing">${icon("lock", { size: 14 })} Private</span>`;
}

/**
 * One row in the Wii "Popular Titles" style list.
 * @param {Object} l - Listing.
 * @returns {string}
 */
/** Auctions with less than this left get an "Ends soon" chip. */
const ENDS_SOON_MS = 60 * 60 * 1000;
/** Plain words for listing statuses on chips. */
const STATUS_LABELS = { awaiting_payment: "Waiting for payment", sold: "Sold", traded: "Traded", canceled: "Ended", ended: "No bids", unpaid: "Not paid", refunded: "Refunded", removed: "Removed" };

function listingCard(l) {
    let line2 = `<span class="type-chip ${l.type}">${TYPE_LABELS[l.type]}</span>`;
    if (l.promoted) line2 = `${promotedTag()} ${line2}`;
    if (l.private) line2 = `${privateTag()} ${line2}`;
    if (l.tags?.length) line2 += ` ${l.tags.map((k) => tagChip(k)).join(" ")}`;
    if (l.status !== "active") line2 += ` <span class="type-chip status status-${esc(l.status)}">${esc(STATUS_LABELS[l.status] || l.status.replace("_", " "))}</span>`;
    if (l.status === "active" && l.priceDropped) line2 += ` <span class="type-chip price-drop">Price dropped</span>`;
    if (l.status === "active" && l.type === "auction" && new Date(l.endsAt).getTime() - Date.now() < ENDS_SOON_MS) line2 += ` <span class="type-chip ends-soon">Ends soon</span>`;
    if (l.status === "awaiting_payment" && state.user && l.winner?.id === state.user.id) line2 += ` <b style="color:var(--bad)">Pay by <span class="countdown" data-ends="${esc(l.payBy)}">${timeLeft(l.payBy)}</span></b>`;
    else if (l.type === "auction") line2 += ` <span class="countdown" data-ends="${esc(l.endsAt)}">${timeLeft(l.endsAt)}</span> left · ${l.bidCount} bid${l.bidCount === 1 ? "" : "s"}`;
    else if (l.type === "sale" && l.acceptOffers) line2 += ` <span class="muted">or Best Offer</span>`;
    else if (l.type === "trade") line2 += ` <span class="muted">Wants: ${esc(l.tradeWants)}</span>`;

    let price;
    if (l.type === "sale") price = salePrice(l);
    else if (l.type === "auction") price = `<b>${fmt(l.currentBid ?? l.startPrice)}</b> Digipogs`;
    else price = `<b>Open to trades</b>`;
    if (l.status !== "active" && l.finalPrice != null && l.winner) price = `Sold for <b>${fmt(l.finalPrice)}</b>`;

    const done = l.status === "sold" || l.status === "traded" ? `<span class="sold-ribbon">${l.status === "traded" ? "Traded" : "Sold"}</span>` : "";
    const artHTML = art(cover(l), { qty: l.quantity });
    return `<a class="card hoverable listing-card${l.promoted ? " promoted" : ""}" href="#/listing/${l.id}">
        ${done ? artHTML.replace(/<\/div>\s*$/, `${done}</div>`) : artHTML}
        <div class="info">
            <div class="title">${listingTitle(l)}</div>
            <div class="meta">
                <div class="seller">${esc(l.seller.displayName)} ${feedbackBadge(l.seller.feedback)}</div>
                <div>${line2}</div>
            </div>
            <div class="bottom-row">
                <span class="muted">${l.watchers ? `${l.watchers} watching` : ""}</span>
                <span class="price">${price}</span>
            </div>
        </div>
    </a>`;
}

/**
 * Small tile used on the home screen.
 * @param {Object} l
 * @returns {string}
 */
function miniCard(l) {
    const price = l.type === "trade" ? "Trade" : l.type === "auction" ? `${fmt(l.currentBid ?? l.startPrice)} · <span class="countdown" data-ends="${esc(l.endsAt)}">${timeLeft(l.endsAt)}</span>` : salePrice(l);
    return `<a class="card hoverable mini-card" href="#/listing/${l.id}">${art(cover(l), { qty: l.quantity })}<div class="t">${listingTitle(l)}</div><div class="p">${price}</div></a>`;
}

/* Screens */

/**
 * A page that couldn't be shown, laid out like the Wii Shop Channel's error screen: the error
 * code and message in red between two dotted lines, with a button back to the home menu.
 * @param {Error & {status?: number}} err
 */
function errorScreen(err) {
    chrome({ title: "Error", back: null, header: false });
    const message = err?.message || "Something went wrong.";
    // Fbay unreachable, a server problem, or a bug in the page: worth trying again.
    const retry = !(err?.status >= 400 && err?.status < 500);
    view.innerHTML = `<div class="wii-error" role="alert">
        <div class="wii-menu-head">
            <h1 class="wii-menu-title"><img class="wii-menu-logo" src="/img/fbay-logo.svg" alt="fbay"><span>Marketplace</span></h1>
        </div>
        <div class="wii-error-body">
            <div class="wii-error-mascot">${mascotHTML({ size: 80, move: "dizzy" })}</div>
            <p class="error-code">Error Code: ${errorCode(err?.status, message)}</p>
            <p>${retry ? "An error has occurred that can't be fixed right now." : esc(message)}</p>
            <p>${retry ? `${esc(message)} Please try again later.` : "Check the address, or go back to the home menu."}</p>
            <p class="wii-error-help">If this keeps happening, tell an Fbay admin the error code above.</p>
        </div>
        <div class="wii-error-foot">
            ${retry ? `<button class="wii-foot-btn" id="error-retry" type="button">Try Again</button>` : ""}
            <a class="wii-wide" href="#/" data-sfx="close">Fbay Home</a>
        </div>
    </div>`;
    $("#error-retry") && ($("#error-retry").onclick = () => render());
    mountMascots(view);
    mascotReact("error");
    sfx.play("error");
}

async function renderHome() {
    chrome({ title: "Home", back: null, header: false });
    const user = state.user;
    // Laid out like the Wii Shop Channel's main menu: three big tiles, one wide button, a row of
    // pill buttons, then Cart / your digipogs / Shopping Guide along the bottom.
    view.innerHTML = `<div class="home">
        <div class="wii-menu">
            <div class="wii-menu-head">
                <h1 class="wii-menu-title"><img class="wii-menu-logo" src="/img/fbay-logo.svg" alt="fbay"><span>Marketplace</span></h1>
                <span class="wii-menu-hello">${user ? `Welcome back, ${esc(user.displayName)}!` : "The marketplace for your Formbar inventory"}</span>
            </div>
            <div class="wii-tiles">
                <a class="wii-tile" href="#/shop?type=sale" data-sfx="select"><span class="wii-tip">Fixed price items</span><span class="wii-tile-icon">${icon("cart", { size: 54 })}</span>Buy It Now</a>
                <a class="wii-tile" href="#/shop?type=auction&sort=ending" data-sfx="select"><span class="wii-tip">Bid to win</span><span class="wii-tile-icon">${icon("gavel", { size: 54 })}</span>Auctions</a>
                <a class="wii-tile" href="#/shop?type=trade" data-sfx="select"><span class="wii-tip">Swap items with others</span><span class="wii-tile-icon">${icon("swap", { size: 54 })}</span>Trades</a>
            </div>
            <a class="wii-wide" href="#/shop" data-sfx="select">Start Shopping</a>
            <div class="wii-pills">
                <a class="wii-pill-btn" href="#/my">My Fbay</a>
                <a class="wii-pill-btn" href="#/sell">Sell an Item</a>
                <a class="wii-pill-btn" href="#/settings">Settings</a>
            </div>
            <div class="wii-menu-foot">
                <a class="wii-foot-btn" href="#/cart">Cart${state.cartCount ? ` (${state.cartCount})` : ""}</a>
                ${user
                    ? `<div class="points"><div class="amount">${fmt(state.digipogs)}</div><div class="label">Digipogs</div></div>`
                    : `<a class="wii-foot-btn" href="#/login">Sign In</a>`}
                <a class="wii-foot-btn" href="#/help">Shopping Guide</a>
            </div>
        </div>
        ${state.config.tradingEnabled ? "" : `<div class="panel" style="text-align:center;max-width:560px"><b>Buying and selling are switched off for now.</b><br><span class="muted">Fbay's escrow account on Formbar hasn't been set up yet.</span></div>`}
        ${state.toPay ? `<a class="panel home-alert" href="#/my/buying"><b>${state.toPay} ${state.toPay === 1 ? "item is" : "items are"} waiting for you to pay.</b> Pay now in My Fbay ›</a>` : ""}
        <div class="ending-strip" id="home-ending"></div>
        <div class="ending-strip" id="home-new"></div>
    </div>`;
    const [ending, fresh] = await Promise.all([
        api("GET", "/listings?type=auction&sort=ending&pageSize=4"),
        api("GET", "/listings?sort=newest&pageSize=4"),
    ]);
    if (ending.listings.length) $("#home-ending").innerHTML = `<div class="section-title">Ending Soon</div><div class="mini-grid">${ending.listings.map(miniCard).join("")}</div>`;
    if (fresh.listings.length) $("#home-new").innerHTML = `<div class="section-title">Just Listed</div><div class="mini-grid">${fresh.listings.map(miniCard).join("")}</div>`;
}

async function renderShop(params) {
    const type = params.get("type") || "";
    const search = params.get("search") || "";
    const category = params.get("category") || "";
    const tag = state.config.tags?.[params.get("tag")] ? params.get("tag") : "";
    const sort = params.get("sort") || (type === "auction" ? "ending" : "popular");
    const page = Number(params.get("page") || 1);
    const minPrice = Number.parseInt(params.get("minPrice"), 10) > 0 ? String(Number.parseInt(params.get("minPrice"), 10)) : "";
    const maxPrice = Number.parseInt(params.get("maxPrice"), 10) > 0 ? String(Number.parseInt(params.get("maxPrice"), 10)) : "";
    const titles = { "": "Popular Listings", sale: "Buy It Now", auction: "Auctions", trade: "Trades" };
    const title = search ? `Search: ${search}` : tag ? `Tagged: ${state.config.tags[tag].label}` : titles[type] || "Shop";

    const q = new URLSearchParams({ type, search, category, tag, sort, page, pageSize: 10, minPrice, maxPrice });
    const data = await api("GET", `/listings?${q}`);
    const go = (changes) => {
        const next = new URLSearchParams({ type, search, category, tag, sort, minPrice, maxPrice, page: 1, ...changes });
        for (const [k, v] of [...next]) if (!v) next.delete(k);
        location.hash = `#/shop?${next}`;
    };

    chrome({ title, back: null });

    const pager =
        data.pages > 1
            ? `<nav class="pager" aria-label="Pages">
                <button class="btn" id="page-prev" data-sfx="pageShort" ${data.page <= 1 ? "disabled" : ""}><span aria-hidden="true">‹</span> Previous</button>
                <span class="pager-info">Page ${data.page} of ${data.pages}</span>
                <button class="btn" id="page-next" data-sfx="pageShort" ${data.page >= data.pages ? "disabled" : ""}>Next <span aria-hidden="true">›</span></button>
            </nav>`
            : "";
    view.innerHTML = `
        <div class="filters">
            <div class="tabs">${Object.entries({ "": "All", sale: "Buy It Now", auction: "Auctions", trade: "Trades" })
                .map(([k, v]) => `<button class="tab${k === type ? " active" : ""}" data-type="${k}">${v}</button>`)
                .join("")}</div>
            <form class="search-box" id="search-form" role="search">
                <input class="field search" id="search" type="search" placeholder="Search Fbay..." value="${esc(search)}" aria-label="Search Fbay">
                <button class="btn search-btn" type="submit" data-sfx="select">${icon("search", { size: 22 })}<span>Search</span></button>
            </form>
            <select class="field" id="category"><option value="">All categories</option>${Object.entries(CATEGORY_LABELS)
                .map(([k, v]) => `<option value="${k}"${k === category ? " selected" : ""}>${v}</option>`)
                .join("")}</select>
            <select class="field" id="tag"><option value="">All tags</option>${Object.entries(state.config.tags || {})
                .map(([k, t]) => `<option value="${esc(k)}"${k === tag ? " selected" : ""}>${esc(t.label)}</option>`)
                .join("")}</select>
            <select class="field" id="sort">${Object.entries({ popular: "Most popular", newest: "Newest", ending: "Ending soonest", price_low: "Price: low to high", price_high: "Price: high to low" })
                .map(([k, v]) => `<option value="${k}"${k === sort ? " selected" : ""}>${v}</option>`)
                .join("")}</select>
            <form class="price-range" id="price-range" aria-label="Price range">
                <input class="field" id="min-price" type="number" min="1" step="1" inputmode="numeric" placeholder="Min" value="${esc(minPrice)}" aria-label="Lowest price in digipogs">
                <span aria-hidden="true">to</span>
                <input class="field" id="max-price" type="number" min="1" step="1" inputmode="numeric" placeholder="Max" value="${esc(maxPrice)}" aria-label="Highest price in digipogs">
                <button class="btn" type="submit" data-sfx="select">Go</button>
                ${minPrice || maxPrice ? `<button class="btn" type="button" id="clear-price">Clear</button>` : ""}
            </form>
        </div>
        <div class="list-shell">
            <div class="listing-list">${
                data.listings.length
                    ? data.listings.map(listingCard).join("")
                    : search
                      ? `<div class="empty">${mascotHTML({ size: 76, move: "wave" })}<br>No listings match “${esc(search)}”.<br><button class="btn" style="margin-top:14px" id="clear-search">Clear search</button></div>`
                      : minPrice || maxPrice
                        ? `<div class="empty">${mascotHTML({ size: 76, move: "wave" })}<br>Nothing in that price range.<br><button class="btn" style="margin-top:14px" id="clear-price-empty">Show all prices</button></div>`
                        : `<div class="empty">${mascotHTML({ size: 76, move: "wave" })}<br>Nothing here yet.<br><a class="btn" style="margin-top:14px" href="#/sell">Sell something</a></div>`
            }</div>
        </div>
        ${pager}`;

    view.querySelectorAll(".tab").forEach((b) => (b.onclick = () => go({ type: b.dataset.type, sort: b.dataset.type === "auction" ? "ending" : sort === "ending" ? "popular" : sort })));
    $("#search-form").onsubmit = (e) => {
        e.preventDefault();
        go({ search: $("#search").value.trim() });
    };
    $("#clear-search") && ($("#clear-search").onclick = () => go({ search: "" }));
    $("#clear-price-empty") && ($("#clear-price-empty").onclick = () => go({ minPrice: "", maxPrice: "" }));
    $("#category").onchange = (e) => go({ category: e.target.value });
    $("#tag").onchange = (e) => go({ tag: e.target.value });
    $("#sort").onchange = (e) => go({ sort: e.target.value });
    $("#price-range").onsubmit = (e) => {
        e.preventDefault();
        let lo = Number.parseInt($("#min-price").value, 10) || "";
        let hi = Number.parseInt($("#max-price").value, 10) || "";
        if (lo && hi && lo > hi) [lo, hi] = [hi, lo];
        go({ minPrice: String(lo), maxPrice: String(hi) });
    };
    $("#clear-price") && ($("#clear-price").onclick = () => go({ minPrice: "", maxPrice: "" }));
    const toPage = (p) => go({ page: p });
    $("#page-prev") && ($("#page-prev").onclick = () => toPage(data.page - 1));
    $("#page-next") && ($("#page-next").onclick = () => toPage(data.page + 1));
}

async function renderListing(id) {
    const countView = state.lastViewedListing !== id;
    state.lastViewedListing = id;
    const l = await api("GET", `/listings/${id}${countView ? "?view=1" : ""}`);
    const me = state.user;
    const active = l.status === "active";
    // Shoppers who aren't signed in see the buttons too; each one asks them to sign in first.
    const canAct = active && !l.isSeller;
    const goBack = () => (history.length > 1 ? history.back() : (location.hash = "#/shop"));

    chrome({
        title: "Details",
        back: null,
        right: me && !l.isSeller ? `<button class="btn" id="watch-btn">${l.watching ? `${icon("star", { size: 20 })} Watching` : `${icon("starOutline", { size: 20 })} Watch`}</button>` : "",
    });

    // Like the Wii Shop's Details screen: big two-line buttons ("Buy It Now / 90 Digipogs") under the
    // item, or a panel saying how the listing ended.
    let pricePanel = "";
    let actions = "";
    let actionNotes = "";
    if (l.status === "awaiting_payment") {
        const due = new Date(l.payBy);
        if (l.isWinner) {
            actions = bigButton("pay-btn", "Pay Now", `${fmt(l.finalPrice)} Digipogs`);
            actionNotes = `<p class="muted"><b>You won!</b> Pay by ${due.toLocaleString()} (<span class="countdown" data-ends="${esc(l.payBy)}">${timeLeft(l.payBy)}</span> left)${l.type === "auction" ? ". If you don't pay in time, you get a 1-star rating and you're banned from Fbay for shill bidding. You then have a week to pay, which lifts the ban. After that the sale is canceled and only an accepted appeal lifts it." : ". If you don't, the seller can cancel the sale and you get a 1-star rating."}</p>`;
        } else if (l.isSeller) {
            pricePanel = `<div class="panel"><h3>Waiting for payment</h3>
                <p style="font-size:18px"><b>${esc(l.winner.displayName)}</b> owes <b>${pogs(l.finalPrice)}</b>. They have until ${due.toLocaleString()}.</p>
                ${l.canCancelUnpaid ? `<p class="muted">Time is up. You can cancel the sale and get your item back.</p><button class="btn danger" id="unpaid-btn">Cancel Unpaid Sale</button>` : `<button class="btn" id="remind-btn"${l.canRemind ? "" : " disabled"}>Remind Buyer</button>${l.canRemind ? "" : ` <span class="muted">You sent a reminder recently.</span>`}`}</div>`;
        } else {
            pricePanel = `<div class="panel"><h3>Sold, pending payment</h3><p style="font-size:18px">Won by <b>${esc(l.winner.displayName)}</b> for <b>${pogs(l.finalPrice)}</b>.</p></div>`;
        }
    } else if (!active) {
        const outcome =
            l.status === "sold" || l.status === "traded"
                ? `${l.status === "traded" ? "Traded" : "Sold"} to <b>${esc(l.winner.displayName)}</b>${l.finalPrice ? ` for <b>${pogs(l.finalPrice)}</b>` : ""}`
                : l.status === "refunded"
                  ? `Sold to <b>${esc(l.winner.displayName)}</b> for <b>${pogs(l.finalPrice)}</b>. An Fbay admin refunded <b>${pogs(l.refundedAmount)}</b> to the buyer.`
                  : l.status === "removed"
                  ? `An Fbay admin removed this listing.${l.removedReason ? ` Reason: ${esc(l.removedReason)}` : ""}`
                  : l.status === "canceled"
                  ? "The seller ended this listing."
                  : l.status === "unpaid"
                    ? `${esc(l.winner?.displayName || "The winner")} didn't pay in time, so the sale was canceled.`
                    : "This auction ended with no bids.";
        // The buyer can ask the admins for a refund, and sees how that went.
        const rr = l.refundRequest;
        const refundPart = rr
            ? rr.status === "pending"
                ? `<p class="muted">You asked for a refund. An Fbay admin will look at it.</p>`
                : rr.status === "declined"
                  ? `<p class="muted">An Fbay admin declined your refund request.${rr.response ? ` Reason: ${esc(rr.response)}` : ""}</p>`
                  : ""
            : l.canRequestRefund
              ? `<button class="btn" id="refund-request-btn">Refund Request</button>`
              : "";
        const relist = l.isSeller && ["canceled", "ended", "unpaid"].includes(l.status) ? `<p class="muted">Got the item back? List it again with the same details.</p><button class="btn primary" id="relist-btn">Relist</button>` : "";
        pricePanel = `<div class="panel"><h3>This listing has ended</h3><p style="font-size:18px">${outcome}</p>${refundPart}${relist}</div>`;
    } else if (l.type === "sale") {
        const priceLine = l.discountPercent ? `<s>${fmt(l.originalPrice)}</s> ${fmt(l.price)} Digipogs` : `${fmt(l.price)} Digipogs`;
        actions = canAct
            ? `${bigButton("buy-btn", "Buy It Now", priceLine)}${cartButton(l, priceLine)}${l.acceptOffers ? bigButton("offer-btn", "Make Offer", "Name your price", { alt: true, sfx: "open" }) : ""}`
            : `<div class="dt-price">${salePrice(l)}</div>`;
        const notes = [
            l.discountPercent ? `${l.discountPercent}% off the regular price.` : "",
            l.quantity > 1 ? `For all ${l.quantity}.` : "",
            l.acceptOffers ? `The seller is open to offers.${l.pendingOffers ? ` ${l.pendingOffers} offer${l.pendingOffers === 1 ? "" : "s"} waiting.` : ""}` : "",
        ].filter(Boolean);
        actionNotes = notes.length ? `<p class="muted">${notes.join(" ")}</p>` : "";
    } else if (l.type === "auction") {
        // A plain bid by default; ticking the box makes it a max bid (Fbay bids for you up to it).
        const winning = Boolean(me && l.highBidder?.id === me.id);
        const hasMax = Boolean(l.myMaxBid && l.myMaxBid > (l.currentBid ?? 0));
        const maxNote = winning
            ? `<p><b style="color:var(--good)">You're winning.</b>${hasMax ? ` Your max bid is <b>${pogs(l.myMaxBid)}</b> (only you can see it).` : ""}</p>`
            : l.myMaxBid
              ? `<p><b style="color:var(--bad)">You've been outbid.</b></p>`
              : "";
        actions = canAct
            ? `<div class="dt-bid">
                    <input class="field" id="bid-amount" type="number" min="${l.nextMinBid}" step="1" value="${l.nextMinBid}" aria-label="Your bid">
                    ${bigButton("bid-btn", "Place Bid", `${fmt(l.nextMinBid)} or more`)}
                </div>
                ${l.price && l.bidCount === 0 ? `${bigButton("buy-btn", "Buy It Now", `${fmt(l.price)} Digipogs`)}${cartButton(l, `${fmt(l.price)} Digipogs`)}` : ""}`
            : "";
        actionNotes = canAct
            ? `${maxNote}
                <label class="check"><input type="checkbox" id="bid-max"> Make this my max bid <span class="muted">(Fbay bids for you, only as much as it takes to keep you on top, up to this amount. Nobody else sees it.)</span></label>
                <p class="muted" id="bid-hint">Enter ${fmt(l.nextMinBid)} or more. Nothing is charged now. If you win, you pay when the auction ends.</p>`
            : maxNote;
    } else {
        actions = canAct ? bigButton("offer-btn", "Make Trade Offer", "Offer items or digipogs", { sfx: "open" }) : "";
        actionNotes = l.pendingOffers ? `<p class="muted">${l.pendingOffers} offer${l.pendingOffers === 1 ? "" : "s"} waiting.</p>` : "";
    }

    const sellerTools =
        l.isSeller && active
            ? `<div class="panel"><h3>Your listing</h3><p class="muted">Your item is held safely by Fbay. Ending the listing sends it back to your inventory${l.type === "auction" ? " (only before the first bid)" : ""}.</p>
               ${l.type === "sale" ? `<p>${l.discountPercent ? `Current discount: <b>${l.discountPercent}% off</b> (${fmt(l.price)} instead of ${fmt(l.originalPrice)}).` : "Add a percentage discount to help your listing sell."}</p>
               ${l.autoReduce?.on ? `<p>Auto Price Drop takes another <b>${l.autoReduce.by}% off</b> every ${l.autoReduce.days === 1 ? "day" : `${l.autoReduce.days} days`}, up to <b>${l.autoReduce.max}% off</b>. ${l.pendingOffers ? "Waiting for you to answer your offers." : `Next drop in <span class="countdown" data-ends="${esc(l.autoReduce.nextAt)}">${timeLeft(l.autoReduce.nextAt)}</span>.`} <span class="muted">Only you can see this.</span></p>` : ""}
               <button class="btn" id="price-btn">Change Price</button>
               <button class="btn" id="reduce-btn">Auto Price Drop${l.autoReduce?.on ? ": On" : ""}</button>
               <button class="btn" id="discount-btn">${l.discountPercent ? "Change Discount" : "Add Discount"}</button>` : ""}
               ${l.allowedViewers ? `<p>${privateTag()} Only you and ${l.allowedViewers.map((v) => `<b>${esc(v.displayName)}</b> <span class="muted">(ID ${v.id})</span>`).join(", ")} can see this listing.</p>` : ""}
               ${l.private ? "" : `<p>${l.promotion?.running ? `${promotedTag()} <b>${fmt(l.promotion.impressions - l.promotion.impressionsLeft)} of ${fmt(l.promotion.impressions)}</b> impressions shown. It shows at the top of browse and search for everyone else until they run out.` : "Promote your listing to show it at the top of browse and search, with a Promoted tag, like an ad."}</p>`}
               <button class="btn" id="tags-btn">${l.tags.some((k) => !state.config.tags[k]?.adminOnly) ? "Edit Tags" : "Add Tags"}</button>
               ${state.config.promote && !l.private ? `<button class="btn" id="promote-btn">${l.promotion?.running ? "Add Impressions" : "Promote Listing"}</button>` : ""}
               <button class="btn danger" id="cancel-btn" ${l.type === "auction" && l.bidCount > 0 ? "disabled" : ""}>End Listing</button></div>`
            : "";

    const canRemove = ["active", "awaiting_payment"].includes(l.status);
    const canRefund = ["sold", "traded"].includes(l.status) && l.finalPrice > 0;
    const adminTools =
        me?.admin
            ? `<div class="panel"><h3>${icon("shield", { size: 18 })} Admin</h3>
               <button class="btn" id="admin-tags-btn">Tag Listing</button>
               ${canRemove ? `<button class="btn danger" id="admin-remove-btn">Remove Listing</button>` : ""}
               ${canRefund ? `<button class="btn" id="admin-refund-btn">Refund Buyer</button>` : ""}</div>`
            : "";

    const offersPanel = l.offers.length
        ? `<div class="panel"><h3>${l.isSeller ? "Offers" : "Your offers"}</h3>${l.offers
              .map(
                  (o) => `<div class="offer">
                <div>
                    ${l.isSeller ? `<div>${esc(o.buyer.displayName)} ${feedbackBadge(o.buyer.feedback)}</div>` : ""}
                    <div class="what">${esc(offerText(o))}</div>
                    ${o.message ? `<div class="muted">“${esc(o.message)}”</div>` : ""}
                    <div class="muted" style="font-size:13px">${ago(o.createdAt)}</div>
                </div>
                <div class="row">
                    <span class="status-pill ${o.status}">${o.status}</span>
                    ${l.isSeller && o.status === "pending" && active ? `<button class="btn small primary" data-accept="${o.id}">Accept</button><button class="btn small danger" data-reject="${o.id}">Decline</button>` : ""}
                    ${!l.isSeller && o.status === "pending" ? `<button class="btn small" data-withdraw="${o.id}">Withdraw</button>` : ""}
                </div>
            </div>`
              )
              .join("")}</div>`
        : "";

    const bidsPanel =
        l.type === "auction" && l.bids.length
            ? `<div class="panel"><h3>Bid history</h3><table class="simple"><tr><th>Bidder</th><th>Bid</th><th>When</th></tr>${l.bids
                  .map((b) => `<tr><td>${esc(b.bidder.displayName)}</td><td><b>${fmt(b.amount)}</b>${b.auto ? ` <span class="muted" title="Bid automatically from their max bid">(automatic)</span>` : ""}</td><td class="muted">${ago(b.createdAt)}</td></tr>`)
                  .join("")}</table></div>`
            : "";

    const feedbackPanel = l.canLeaveFeedback
        ? `<div class="panel review-form" data-review="${l.id}"><h3>Rate ${esc(l.isSeller ? l.winner.displayName : l.seller.displayName)}</h3>
            ${starPicker()}
            <input class="field" data-review-comment placeholder="Say something about the deal (optional)" style="width:100%;margin-top:10px" maxlength="200">
            <div style="margin-top:10px"><button class="btn primary" data-submit-review disabled>Submit rating</button></div></div>`
        : "";

    const facts = [
        ["Seller", `<a href="#/user/${l.seller.id}">${esc(l.seller.displayName)}</a> ${feedbackBadge(l.seller.feedback)}`],
        ["Item", `${esc(l.item.name)}${l.quantity > 1 ? ` <span class="muted">× ${l.quantity}</span>` : ""}`],
    ];
    if (l.type === "auction" && active) {
        facts.push(
            [l.currentBid != null ? "Current bid" : "Starting bid", `<b>${pogs(l.currentBid ?? l.startPrice)}</b>`],
            ["Time left", `<span class="countdown" data-ends="${esc(l.endsAt)}">${timeLeft(l.endsAt)}</span>`],
            ["Bids", `${l.bidCount}${l.highBidder ? ` <span class="muted">· leading: ${esc(l.highBidder.displayName)}${me && l.highBidder.id === me.id ? " (you!)" : ""}</span>` : ""}`]
        );
    }
    if (l.type === "trade") facts.push(["Looking for", esc(l.tradeWants)]);
    facts.push(["Listed", `${ago(l.createdAt)} <span class="muted">in ${esc(CATEGORY_LABELS[l.category] || l.category)}</span>`]);
    const chips = [l.private ? privateTag() : "", l.promoted ? promotedTag() : "", ...(l.tags || []).map((k) => tagChip(k, { link: true }))].join("");

    view.innerHTML = `<div class="dt">
        <div class="dt-card">
            <span class="dt-tab">${TYPE_LABELS[l.type]}</span>
            <div class="dt-top">
                <div class="gallery dt-art">
                    <div id="gallery-main">${art(l.photos.length ? { ...l.item, image: l.photos[0].url } : l.item, { big: true, qty: l.quantity, animate: true })}</div>
                    ${l.photos.length ? `<div class="photo-credit" id="gallery-credit">${photoCredit(l.photos[0])}</div>` : ""}
                    ${
                        l.photos.length > 1
                            ? `<div class="gallery-thumbs">${l.photos
                                  .map((p, i) => `<button class="gallery-thumb${i === 0 ? " active" : ""}" data-photo="${i}" aria-label="Photo ${i + 1}"><img src="${esc(p.thumb)}" alt=""${p.gif ? " data-still" : ""}></button>`)
                                  .join("")}</div>`
                            : ""
                    }
                </div>
                <div class="dt-facts">
                    ${chips ? `<div class="row dt-chips">${chips}</div>` : ""}
                    <dl class="kv">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>
                    ${me && !l.isSeller ? `<button class="btn small fv-report dt-report" id="report-seller" type="button">${icon("warning", { size: 16 })} Report seller</button>` : ""}
                </div>
            </div>
            <h2 class="dt-title">${listingTitle(l)}</h2>
        </div>
        ${pricePanel}
        ${actions ? `<div class="dt-actions">${actions}</div>` : ""}
        ${actionNotes ? `<div class="dt-notes">${actionNotes}</div>` : ""}
        ${sellerTools}
        ${adminTools}
        ${offersPanel}
        ${feedbackPanel}
        <div class="dt-foot">
            <button class="wii-foot-btn" id="dt-back" type="button" data-sfx="close">Back</button>
            ${me ? `<div class="points"><div class="amount">${fmt(state.digipogs)}</div><div class="label">Digipogs</div></div>` : "<span></span>"}
            <button class="wii-foot-btn" id="dt-more-btn" type="button" aria-expanded="false" aria-controls="dt-more">More Details</button>
        </div>
        <div class="dt-more" id="dt-more" hidden>
            <div class="panel"><h3>About this item</h3>
                ${l.description ? `<p style="white-space:pre-wrap;font-size:17px">${esc(l.description)}</p>` : ""}
                <p class="muted" style="margin-bottom:0"><b>${esc(l.item.name)}</b>${l.item.description ? ` — ${esc(l.item.description)}` : ""}</p>
                <p class="muted" style="font-size:14px;margin-bottom:0">${l.views} view${l.views === 1 ? "" : "s"} · ${l.watchers} watching${l.type === "auction" ? ` · Ends ${new Date(l.endsAt).toLocaleString()}` : ""}</p>
            </div>
            ${bidsPanel}
        </div>
    </div>`;

    $("#dt-back").onclick = goBack;
    $("#report-seller") && ($("#report-seller").onclick = () => reportUserFlow(l.seller, `Fbay listing #${l.id}`));
    $("#dt-more-btn").onclick = () => {
        const more = $("#dt-more");
        more.hidden = !more.hidden;
        $("#dt-more-btn").setAttribute("aria-expanded", String(!more.hidden));
        $("#dt-more-btn").textContent = more.hidden ? "More Details" : "Fewer Details";
        if (!more.hidden) more.scrollIntoView({ behavior: "smooth", block: "nearest" });
    };
    $("#watch-btn") &&
        ($("#watch-btn").onclick = async () => {
            await api("POST", `/listings/${l.id}/watch`, { on: !l.watching });
            sfx.play(l.watching ? "close" : "reverb");
            renderListing(id);
        });
    view.querySelectorAll("[data-photo]").forEach(
        (b) =>
            (b.onclick = () => {
                const i = Number(b.dataset.photo);
                $("#gallery-main").innerHTML = art({ ...l.item, image: l.photos[i].url }, { big: true, qty: l.quantity, animate: true });
                $("#gallery-credit").innerHTML = photoCredit(l.photos[i]);
                view.querySelectorAll("[data-photo]").forEach((x) => x.classList.toggle("active", x === b));
            })
    );
    $("#buy-btn") && ($("#buy-btn").onclick = () => requireLogin() && (location.hash = `#/checkout/buy/${l.id}`));
    $("#cart-add-btn") &&
        ($("#cart-add-btn").onclick = async () => {
            if (!requireLogin()) return;
            if (l.inCart) return (location.hash = "#/cart");
            try {
                const cart = await api("POST", `/cart/${l.id}`);
                state.cartCount = cart.count;
                renderChromeStatus();
                sfx.play("reverb");
                mascotReact("cart");
                toast("Added to your cart", `${l.title}. ${cart.count} item${cart.count === 1 ? "" : "s"} in your cart.`, { sound: false });
                renderListing(id);
            } catch (err) {
                errorDialog(err);
            }
        });
    $("#pay-btn") && ($("#pay-btn").onclick = () => (location.hash = `#/checkout/pay/${l.id}`));
    $("#admin-remove-btn") && ($("#admin-remove-btn").onclick = () => adminRemoveFlow(l, () => renderListing(id)));
    $("#admin-refund-btn") && ($("#admin-refund-btn").onclick = () => adminRefundFlow(l, () => renderListing(id)));
    $("#refund-request-btn") && ($("#refund-request-btn").onclick = () => refundRequestFlow(l, () => renderListing(id)));
    $("#unpaid-btn") &&
        ($("#unpaid-btn").onclick = async () => {
            if (!(await confirm("Cancel this sale?", `<p>${esc(l.winner.displayName)} didn't pay. ${esc(l.title)} will go back to your inventory and they get an unpaid mark.</p>`, "Cancel Sale", "Keep Waiting"))) return;
            await run(() => api("POST", `/listings/${l.id}/cancel-unpaid`), "Sale canceled. Your item is on its way back.");
        });
    $("#remind-btn") &&
        ($("#remind-btn").onclick = () => run(() => api("POST", `/listings/${l.id}/remind`), `${l.winner.displayName} got a reminder to pay.`));
    $("#relist-btn") && ($("#relist-btn").onclick = () => relistFlow(l));
    $("#price-btn") &&
        ($("#price-btn").onclick = async () => {
            let value = String(l.originalPrice);
            const ok = await dialog({
                title: "Change the price",
                left: true,
                body: `<label>New price (digipogs)<input class="field" id="new-price" type="number" min="1" step="1" value="${l.originalPrice}" required></label>
                    <p class="muted">${l.discountPercent ? `Your ${l.discountPercent}% discount still comes off this price. ` : ""}People watching this listing get a notice if the price goes down.</p>`,
                actions: [{ label: "Cancel", value: false }, { label: "Save Price", value: true, primary: true }],
                onMount: (root) => root.querySelector("#new-price")?.addEventListener("input", (event) => (value = event.target.value)),
            });
            if (!ok) return;
            const price = Number(value);
            if (!Number.isInteger(price) || price < 1) return errorDialog("Enter a whole price of at least 1 digipog.");
            await run(() => api("POST", `/listings/${l.id}/price`, { price }), "Price updated.");
        });
    $("#reduce-btn") && ($("#reduce-btn").onclick = () => autoReduceFlow(l, run));
    $("#bid-btn") && ($("#bid-btn").onclick = () => bidFlow(l, Number($("#bid-amount").value), $("#bid-max").checked));
    // Ticking "max bid" while winning means raising your max, which starts above your current max.
    $("#bid-max") &&
        ($("#bid-max").onchange = (e) => {
            const raising = e.target.checked && l.highBidder?.id === state.user?.id;
            const min = raising ? Math.max(l.nextMinBid, (l.myMaxBid ?? 0) + 1) : l.nextMinBid;
            const input = $("#bid-amount");
            input.min = String(min);
            if (Number(input.value) < min) input.value = String(min);
            $("#bid-btn .dt-btn-top").textContent = raising ? "Raise Max Bid" : e.target.checked ? "Place Max Bid" : "Place Bid";
            $("#bid-hint").textContent = `Enter ${fmt(min)} or more. Nothing is charged now. If you win, you pay ${e.target.checked ? "the final bid" : "your bid"} when the auction ends.`;
        });
    $("#offer-btn") && ($("#offer-btn").onclick = () => (l.type === "trade" ? tradeOfferFlow(l) : pogOfferFlow(l)));
    $("#cancel-btn") &&
        ($("#cancel-btn").onclick = async () => {
            if (!(await confirm("End this listing?", `<p>${esc(l.title)} will go back to your Formbar inventory and any offers will be returned.</p>`, "End Listing", "Keep It"))) return;
            await run(() => api("POST", `/listings/${l.id}/cancel`), "Listing ended. Your item is on its way back.");
        });
    const saveTags = async (admin) => {
        const tags = await editTagsDialog(l, admin);
        if (tags) await run(() => api("POST", `/listings/${l.id}/tags`, { tags }), "Tags saved.");
    };
    $("#tags-btn") && ($("#tags-btn").onclick = () => saveTags(Boolean(me?.admin)));
    $("#admin-tags-btn") && ($("#admin-tags-btn").onclick = () => saveTags(true));
    $("#promote-btn") &&
        ($("#promote-btn").onclick = async () => {
            const { pogsPerImpression, maxImpressions } = state.config.promote;
            let value = String(AD_VIEW_PRESETS[0]);
            const costText = (n) => `${fmt(n)} impressions: <b>${pogs(n * pogsPerImpression)}</b>`;
            const valid = (n) => Number.isInteger(n) && n >= 1 && n <= maxImpressions;
            const chosen = await dialog({
                title: "Promote this listing",
                left: true,
                body: `<p>Your listing shows at the top of browse and search with a small ${promotedTag()} tag. Each time someone sees it there counts as one impression. You never see it promoted yourself, so your own browsing doesn't use any.</p>
                    <p><b>How many impressions?</b></p>
                    <div class="tabs ad-views" id="promote-views">${AD_VIEW_PRESETS.map((n, i) => `<label class="tab${i === 0 ? " active" : ""}"><input type="radio" name="promote-views" value="${n}" ${i === 0 ? "checked" : ""}> ${fmt(n)}</label>`).join("")}
                        <label class="tab"><input type="radio" name="promote-views" value="custom"> Other</label></div>
                    <input class="field" id="promote-impressions" type="number" min="1" max="${maxImpressions}" step="1" placeholder="How many?" hidden>
                    <p id="promote-cost">${costText(AD_VIEW_PRESETS[0])}</p>
                    <p class="muted">${fmt(pogsPerImpression)} digipogs per impression. You pay now, to Formbar pool #${state.config.taxPoolId}. Impressions left over aren't refunded if the listing sells or ends first.</p>`,
                actions: [{ label: "Cancel", value: false }, { label: "Continue", value: true, primary: true }],
                onMount: (root) => {
                    const custom = root.querySelector("#promote-impressions");
                    const update = () => {
                        const picked = root.querySelector("input[name=promote-views]:checked").value;
                        root.querySelectorAll("#promote-views .tab").forEach((t) => t.classList.toggle("active", t.querySelector("input").checked));
                        custom.hidden = picked !== "custom";
                        value = picked === "custom" ? custom.value : picked;
                        const n = Number(value);
                        root.querySelector("#promote-cost").innerHTML = valid(n) ? costText(n) : "Enter how many impressions.";
                    };
                    root.querySelectorAll("input[name=promote-views]").forEach((r) => (r.onchange = update));
                    custom.oninput = update;
                },
            });
            if (!chosen) return;
            const impressions = Number(value);
            if (!valid(impressions)) return errorDialog(`Enter a whole number of impressions from 1 to ${fmt(maxImpressions)}.`);
            const done = await secureAction({
                confirmTitle: "Promote this listing?",
                confirmBody: `<p>Pay <b>${pogs(impressions * pogsPerImpression)}</b> for <b>${fmt(impressions)}</b> impressions of <b>${esc(l.title)}</b> at the top of browse and search.</p>`,
                pinText: "Enter your Formbar PIN to pay for the promotion.",
                waitTitle: "Promoting…",
                run: (pin) => api("POST", `/listings/${l.id}/promote`, { impressions, pin }),
                doneTitle: "Promoted!",
                doneText: (r) => `Your listing now shows at the top for everyone else, for ${fmt(r.promotion?.impressionsLeft ?? impressions)} more impressions. Track it in My Fbay &gt; Ads.`,
            });
            if (done) renderListing(id);
        });
    $("#discount-btn") &&
        ($("#discount-btn").onclick = async () => {
            let value = String(l.discountPercent);
            const saved = await dialog({
                title: "Set a discount",
                left: true,
                body: `<p>Regular price: <b>${fmt(l.originalPrice)} digipogs</b></p>
                    <label>Percent off<input class="field" id="discount-percent" type="number" min="0" max="99" step="1" value="${l.discountPercent}" required></label>
                    <p class="muted">Set to 0% to remove the discount. The discount is calculated from the regular price.</p>`,
                actions: [{ label: "Cancel", value: false }, { label: "Save Discount", value: true, primary: true }],
                onMount: (root) => root.querySelector("#discount-percent")?.addEventListener("input", (event) => (value = event.target.value)),
            });
            if (!saved) return;
            const percent = Number(value);
            if (!Number.isInteger(percent) || percent < 0 || percent > 99) return errorDialog("Enter a whole discount from 0% to 99%.");
            await run(() => api("POST", `/listings/${l.id}/discount`, { percent }), percent ? "Discount updated." : "Discount removed.");
        });
    view.querySelectorAll("[data-accept]").forEach(
        (b) =>
            (b.onclick = async () => {
                const offer = l.offers.find((o) => o.id === Number(b.dataset.accept));
                if (!(await confirm("Accept this offer?", `<p>${esc(offer.buyer.displayName)} gets <b>${esc(l.title)}</b> and you get <b>${esc(offerText(offer))}</b>. All other offers will be returned.</p>`))) return;
                await run(() => api("POST", `/offers/${offer.id}/accept`), "Deal done! Everything is being delivered.", "success");
            })
    );
    view.querySelectorAll("[data-reject]").forEach((b) => (b.onclick = () => run(() => api("POST", `/offers/${b.dataset.reject}/reject`), "Offer declined. It is being returned to the buyer.")));
    view.querySelectorAll("[data-withdraw]").forEach((b) => (b.onclick = () => run(() => api("POST", `/offers/${b.dataset.withdraw}/withdraw`), "Offer withdrawn. Your stuff is on its way back.")));
    bindReviewForms(view, () => renderListing(l.id));
    async function run(fn, okText, sound = "reverb") {
        try {
            await fn();
            sfx.play(sound);
            toast("Done", okText, { sound: false });
            refreshMe().catch(() => {});
            renderListing(id);
        } catch (err) {
            errorDialog(err);
        }
    }
}

/**
 * Start a new listing with an ended listing's details filled in. The item has to be back in the
 * seller's Formbar inventory first.
 * @param {Object} l - The ended listing.
 */
async function relistFlow(l) {
    try {
        const { items } = await api("GET", "/inventory");
        const item = items.find((i) => i.id === l.item.id);
        if (!item) return errorDialog(`${l.item.name} isn't back in your Formbar inventory yet. Check My Fbay → Deliveries, then try again.`);
        state.sell = {
            step: 3,
            inventory: items,
            item,
            type: l.type,
            tags: l.tags.filter((k) => !state.config.tags[k]?.adminOnly),
            photos: l.photos || [],
            prefill: {
                title: l.title,
                quantity: Math.min(l.quantity, item.quantity),
                category: l.category,
                description: l.description,
                price: l.originalPrice ?? "",
                acceptOffers: l.acceptOffers,
                autoReduce: Boolean(l.autoReduce),
                reduceBy: l.autoReduce?.by,
                reduceDays: l.autoReduce?.days,
                reduceMax: l.autoReduce?.max,
                startPrice: l.startPrice ?? "",
                minIncrement: l.minIncrement ?? "",
                buyNowPrice: l.type === "auction" ? l.price ?? "" : "",
                tradeWants: l.tradeWants,
            },
        };
        location.hash = "#/sell";
    } catch (err) {
        errorDialog(err);
    }
}

/**
 * @param {Object} o - Offer.
 * @returns {string}
 */
function offerText(o) {
    return [o.pogs ? pogs(o.pogs) : null, ...o.items.map((i) => `${i.quantity}x ${i.name}`)].filter(Boolean).join(" + ");
}

/**
 * A big two-line button like the Wii Shop's "Download / 500 Wii Points": what it does on top,
 * the price (or a short note) underneath.
 * @param {string} id
 * @param {string} top - HTML.
 * @param {string} bottom - HTML.
 * @param {{alt?: boolean, sfx?: string, title?: string}} [opts] - alt: the paler style, for a side action.
 * @returns {string}
 */
function bigButton(id, top, bottom, { alt = false, sfx: sound = "select", title = "" } = {}) {
    return `<button class="dt-btn${alt ? " alt" : ""}" id="${id}" data-sfx="${sound}"${title ? ` title="${esc(title)}"` : ""}><span class="dt-btn-top">${top}</span><span class="dt-btn-bottom">${bottom}</span></button>`;
}

/**
 * "Add to Cart" button for a listing, or "In Cart" when it is already there.
 * @param {Object} l - Listing detail.
 * @param {string} priceLine - HTML for the price under "Add to Cart".
 * @returns {string}
 */
function cartButton(l, priceLine) {
    return l.inCart
        ? bigButton("cart-add-btn", `${icon("cart", { size: 22 })} In Cart`, "Go to your cart", { title: "Go to your cart" })
        : bigButton("cart-add-btn", `${icon("cart", { size: 22 })} Add to Cart`, priceLine);
}

async function renderCart() {
    const cart = await api("GET", "/cart");
    state.cartCount = cart.count;
    const ready = cart.items.filter((i) => i.available);
    chrome({
        title: "Your Cart",
        back: () => (history.length > 1 ? history.back() : (location.hash = "#/shop")),
        right: ready.length ? `<button class="btn primary big" id="cart-buy-top" data-sfx="select">Checkout (${ready.length})</button>` : "",
    });
    if (!cart.items.length) {
        view.innerHTML = `<div class="empty">${mascotHTML({ size: 76, move: "wave" })}<br>Your cart is empty.<br>Add Buy It Now items to your cart and buy them all at once.<br><a class="btn" style="margin-top:14px" href="#/shop?type=sale">Shop Buy It Now</a></div>`;
        return;
    }
    const sellers = new Set(ready.map((i) => i.seller.id)).size;
    const after = state.digipogs - cart.total;
    view.innerHTML = `<div class="cart-layout">
        <div class="cart-list">${cart.items
            .map(
                (l) => `<div class="card cart-row${l.available ? "" : " unavailable"}">
                <a href="#/listing/${l.id}">${art(cover(l), { qty: l.quantity })}</a>
                <div>
                    <a class="title" href="#/listing/${l.id}">${listingTitle(l)}</a>
                    <div class="muted">${esc(l.seller.displayName)} ${feedbackBadge(l.seller.feedback)}</div>
                    ${l.available ? (l.type === "auction" ? `<span class="type-chip auction">Auction Buy It Now</span>` : l.discountPercent ? `<span class="type-chip sale">${l.discountPercent}% off</span>` : "") : `<div class="why">${esc(l.unavailableReason)}</div>`}
                </div>
                <div class="side">
                    <span class="price">${l.available ? `<b>${fmt(l.price)}</b> <small class="muted">Digipogs</small>` : `<span class="muted">Unavailable</span>`}</span>
                    <button class="btn small" data-remove="${l.id}" data-sfx="close">Remove</button>
                </div>
            </div>`
            )
            .join("")}</div>
        <div class="panel cart-summary">
            <h3>Order summary</h3>
            <table class="simple">
                <tr><td>${ready.length} item${ready.length === 1 ? "" : "s"} from ${sellers} seller${sellers === 1 ? "" : "s"}</td><td><b>${fmt(cart.total - cart.tax)}</b></td></tr>
                ${cart.tax ? `<tr><td>Fbay sales tax (${state.config.taxPercent}%)</td><td><b>${fmt(cart.tax)}</b></td></tr>` : ""}
                <tr><td>Total</td><td><b>${fmt(cart.total)}</b></td></tr>
            </table>
            <p class="muted">You have ${pogs(state.digipogs)}. After this: ${after < 0 ? `<b style="color:var(--bad)">not enough!</b>` : pogs(after)}.</p>
            ${ready.length ? `<button class="btn primary big" id="cart-buy" data-sfx="select">Proceed to checkout (${ready.length})</button>` : `<p class="muted">Nothing in your cart can be bought right now.</p>`}
            ${cart.items.length > ready.length ? `<p class="muted" style="font-size:14px">Unavailable items aren't included. Remove them to tidy up your cart.</p>` : ""}
        </div>
    </div>`;
    view.querySelectorAll("[data-remove]").forEach(
        (b) =>
            (b.onclick = async () => {
                try {
                    const updated = await api("DELETE", `/cart/${b.dataset.remove}`);
                    state.cartCount = updated.count;
                    renderCart();
                } catch (err) {
                    errorDialog(err);
                }
            })
    );
    const buy = () => (location.hash = "#/checkout");
    $("#cart-buy") && ($("#cart-buy").onclick = buy);
    $("#cart-buy-top") && ($("#cart-buy-top").onclick = buy);
}

/* Checkout */

// The promo code typed on the checkout page. It stays while the shopper moves between checkouts
// (cart, Buy It Now, paying for a win) until they remove it or it stops being valid.
let checkoutPromo = "";

/**
 * Where a checkout came from: the whole cart, one Buy It Now listing, or paying for a win.
 * @param {string[]} parts - Route parts after "checkout".
 * @returns {{mode: "cart"|"buy"|"pay", listingId?: number}}
 */
function checkoutTarget(parts) {
    if ((parts[0] === "buy" || parts[0] === "pay") && Number(parts[1]) > 0) return { mode: parts[0], listingId: Number(parts[1]) };
    return { mode: "cart" };
}

/**
 * The checkout page: review the order, add a promo code, see where every digipog goes, then
 * place the order with the Formbar PIN.
 * @param {string[]} parts
 */
async function renderCheckout(parts) {
    const target = checkoutTarget(parts);
    const backTo = target.mode === "cart" ? "#/cart" : `#/listing/${target.listingId}`;
    let promoError = "";
    let quote;
    try {
        quote = await api("POST", "/checkout/quote", { ...target, promoCode: checkoutPromo });
    } catch (err) {
        // A promo code that stopped working shouldn't block the checkout: drop it and say why.
        if (!checkoutPromo) throw err;
        promoError = err.message;
        checkoutPromo = "";
        quote = await api("POST", "/checkout/quote", target);
    }
    chrome({ title: "Checkout", back: null });
    drawCheckout(target, quote, promoError, backTo);
}

/**
 * @param {{mode: string, listingId?: number}} target
 * @param {Object} q - Quote from /checkout/quote.
 * @param {string} [promoError]
 * @param {string} [backTo] - Where the Back button goes.
 */
function drawCheckout(target, q, promoError = "", backTo = "#/cart") {
    const count = q.items.length;
    const after = state.digipogs - q.total;
    const short = after < 0;
    const sellerCount = q.sellers.length;
    const kind = (i) =>
        target.mode === "pay" ? (i.type === "auction" ? "Auction you won" : i.type === "trade" ? "Trade accepted" : "Offer accepted") : i.type === "auction" ? "Auction Buy It Now" : "Buy It Now";
    // One plain row per item, like the Wii Shop's title list: picture, name, seller, price.
    const rows = q.items
        .map(
            (i) => `<div class="card co-item">
                <a href="#/listing/${i.id}">${art(cover(i), { qty: i.quantity })}</a>
                <div>
                    <a class="title" href="#/listing/${i.id}">${listingTitle(i)}</a>
                    <div class="muted">${esc(i.seller.displayName)} · ${kind(i)}${i.quantity > 1 ? ` · Qty ${i.quantity}` : ""}</div>
                </div>
                <div class="co-price">${i.discount ? `<s class="muted">${fmt(i.price)}</s> ` : ""}<b>${fmt(i.charge)}</b> <small class="muted">Digipogs</small></div>
            </div>`
        )
        .join("");

    // Paying for an accepted trade: the items the shopper offered go to the seller too.
    const trading = q.trading?.length
        ? `<div class="co-trading"><span class="muted">Plus the item${q.trading.length === 1 ? "" : "s"} you offered:</span>${q.trading
              .map((t) => `<div class="co-trade-item">${art({ name: t.name, image: t.image }, { qty: t.quantity })}<div><b>${esc(t.name)}</b><div class="muted">Qty ${fmt(t.quantity)}</div></div></div>`)
              .join("")}</div>`
        : "";

    const promoRow = q.promo
        ? `<div class="co-points-row co-promo-row"><span>Promo code <b class="co-code">${esc(q.promo.code)}</b> <button class="btn small" id="co-promo-remove" data-sfx="close">Remove</button></span><b class="co-saved">−${fmt(q.discount)}</b></div>`
        : `<form class="co-promo" id="co-promo-form" autocomplete="off">
                <input class="field" id="co-promo-input" name="code" maxlength="32" placeholder="Promo code" spellcheck="false" aria-label="Promo code">
                <button class="btn small" type="submit">Apply</button>
            </form>
            ${promoError ? `<p class="co-promo-error">${esc(promoError)}</p>` : ""}`;

    const split = q.sellers
        .map((s) => `<tr><td>${esc(s.displayName)} <span class="muted">(seller)</span></td><td>${fmt(s.gets)}</td></tr>`)
        .join("");

    // Laid out like the Wii Shop Channel's purchase screen: the titles, then the points needed,
    // your balance and what's left, with Back, your balance and Buy along the bottom.
    view.innerHTML = `<div class="co-wii">
        <div class="co-list-head">
            <span>${target.mode === "pay" ? "Paying for" : "You're buying"} ${count} item${count === 1 ? "" : "s"}${sellerCount > 1 ? ` from ${sellerCount} sellers` : ""}</span>
        </div>
        <div class="co-review">${rows}</div>
        ${trading}

        <div class="co-points panel${short ? " short" : ""}">
            ${q.discount ? `<div class="co-points-row"><span>Price</span><b>${fmt(q.subtotal)}</b></div>` : ""}
            ${promoRow}
            <div class="co-points-row co-needed"><span>Digipogs needed</span><b>${fmt(q.total)}</b></div>
            <div class="co-points-row co-after"><span>Balance after purchase</span><b>${short ? "Not enough!" : fmt(after)}</b></div>
        </div>

        <div class="co-foot">
            <a class="btn co-back" href="${backTo}" data-sfx="close">Back</a>
            <div class="points"><div class="amount">${fmt(state.digipogs)}</div><div class="label">Digipogs</div></div>
            <button class="btn primary co-place" id="co-place" data-sfx="select" ${short ? "disabled" : ""}>Buy</button>
        </div>
        <div class="co-small">
            <p class="muted co-fine">You'll confirm with your Formbar PIN, and the item${count === 1 ? " goes" : "s go"} to your Formbar inventory within a minute.${q.tax ? ` The price includes ${fmt(q.tax)} Fbay sales tax (${q.taxPercent}%).` : ""}</p>
            <details class="co-where">
                <summary>Where your digipogs go</summary>
                <table class="co-split">
                    ${split}
                    ${q.tax ? `<tr><td>Fbay sales tax</td><td>${fmt(q.tax)}</td></tr>` : ""}
                </table>
                <p class="muted co-fine">Formbar also keeps 10% of every transfer it delivers, so sellers see a little less than shown here.</p>
            </details>
        </div>
    </div>`;

    const reload = () => renderCheckout(target.mode === "cart" ? [] : [target.mode, String(target.listingId)]).catch((err) => errorDialog(err));
    $("#co-promo-form") &&
        ($("#co-promo-form").onsubmit = (e) => {
            e.preventDefault();
            const code = $("#co-promo-input").value.trim();
            if (!code) return;
            checkoutPromo = code;
            sfx.play("select");
            reload();
        });
    $("#co-promo-remove") &&
        ($("#co-promo-remove").onclick = () => {
            checkoutPromo = "";
            reload();
        });
    $("#co-place").onclick = () => placeOrder(target, q);
}

/**
 * Ask for the PIN and pay for the order on the checkout page.
 * @param {{mode: string, listingId?: number}} target
 * @param {Object} q - The quote the shopper saw.
 */
async function placeOrder(target, q) {
    const pin = await pinPad(`Pay ${pogs(q.total)} for ${q.items.length} item${q.items.length === 1 ? "" : "s"}.`);
    if (!pin) return;
    const wait = progress("Placing your order...", "Talking to Formbar. Please don't close this page.");
    const promoCode = q.promo?.code || "";
    try {
        let bought;
        let failed = [];
        if (target.mode === "cart") {
            const r = await api("POST", "/cart/checkout", { listingIds: q.items.map((i) => i.id), expectedTotal: q.subtotal, pin, promoCode });
            bought = r.bought;
            failed = r.failed;
            state.cartCount = r.cart.count;
        } else {
            await api("POST", `/listings/${target.listingId}/${target.mode}`, { pin, promoCode, expectedPrice: q.subtotal });
            bought = q.items.map((i) => ({ id: i.id, title: i.title, price: i.charge }));
        }
        await wait.finish();
        sfx.play("purchaseComplete");
        mascotReact("bought");
        checkoutPromo = "";
        refreshMe().catch(() => {});
        drawOrderDone(q, bought, failed);
    } catch (err) {
        wait.close();
        await errorDialog(err);
        renderCheckout(target.mode === "cart" ? [] : [target.mode, String(target.listingId)]).catch((e) => errorDialog(e));
    }
}

/**
 * The "thank you" step after an order goes through.
 * @param {Object} q - The quote.
 * @param {{id: number, title: string, price: number}[]} bought
 * @param {{id: number, title: string, error: string}[]} failed
 */
function drawOrderDone(q, bought, failed) {
    chrome({ title: "Thank you!", back: "#/shop", backLabel: "Shop" });
    const paid = bought.reduce((n, b) => n + b.price, 0);
    const saved = q.items.filter((i) => bought.some((b) => b.id === i.id)).reduce((n, i) => n + i.discount, 0);
    view.innerHTML = `<div class="panel co-done">
            ${mascotHTML({ size: 76, move: "cheer" })}
            <h2>${failed.length ? "Part of your order went through" : "Your order is complete!"}</h2>
            <p>You paid <b>${pogs(paid)}</b>${saved ? `, and saved <b>${fmt(saved)}</b> with ${esc(q.promo.code)}` : ""}. ${bought.length === 1 ? "Your item is" : "Your items are"} on the way to your Formbar inventory.</p>
            <ul class="co-done-list">${bought.map((b) => `<li><a href="#/listing/${b.id}">${esc(b.title)}</a> <b>${fmt(b.price)}</b></li>`).join("")}</ul>
            ${failed.length ? `<p style="color:var(--bad)"><b>Couldn't buy ${failed.map((f) => esc(f.title)).join(", ")}:</b> ${esc(failed[0].error)} You weren't charged for ${failed.length === 1 ? "it" : "them"}, and ${failed.length === 1 ? "it's" : "they're"} still in your cart.</p>` : ""}
            <div class="co-done-actions"><a class="btn" href="#/my/buying">My purchases</a><a class="btn primary" href="#/shop">Keep shopping</a></div>
        </div>`;
}

/**
 * Bid on an auction: a plain bid (the price you offer), or a max bid (Fbay bids for you, only as
 * much as it takes to keep you on top, up to it).
 */
async function bidFlow(l, amount, isMax = false) {
    if (!requireLogin()) return;
    const raising = isMax && l.highBidder?.id === state.user.id;
    const min = raising ? Math.max(l.nextMinBid, (l.myMaxBid ?? 0) + 1) : l.nextMinBid;
    if (!Number.isInteger(amount) || amount < min) return errorDialog(`Your ${isMax ? "max bid" : "bid"} must be at least ${pogs(min)}.`, "Check your bid");
    const result = await secureAction({
        confirmTitle: raising ? "Raise your max bid?" : isMax ? "Place this max bid?" : "Place this bid?",
        confirmBody: isMax
            ? `<p>Your max bid on <b>${esc(l.title)}</b>: <b>${pogs(amount)}</b>.</p>
            <p class="muted">Fbay bids for you, only as much as it takes to keep you on top, up to ${pogs(amount)}. Nobody else sees your max. Nothing is charged now; if you win, you'll have ${state.config.paymentHours} hours to pay the final bid. Your PIN confirms you mean it.</p>`
            : `<p>Bid <b>${pogs(amount)}</b> on <b>${esc(l.title)}</b>?</p>
            <p class="muted">Nothing is charged now. If you win, you'll have ${state.config.paymentHours} hours to pay. Your PIN confirms you mean it.</p>`,
        pinText: "Confirm your bid with your PIN.",
        waitTitle: "Placing your bid...",
        run: (pin) => api("POST", `/listings/${l.id}/bid`, { amount, pin, max: isMax }),
        doneTitle: (r) => (r.highBidder?.id === state.user.id ? "You're the high bidder!" : "You were outbid right away"),
        doneText: (r) =>
            r.highBidder?.id === state.user.id
                ? isMax
                    ? `The bid is <b>${pogs(r.currentBid)}</b>, and your max is <b>${pogs(r.myMaxBid ?? amount)}</b>. We'll bid for you up to that, and let you know if you're outbid.`
                    : `Your bid of <b>${pogs(amount)}</b> is in. We'll let you know if you're outbid.`
                : `Another bidder's max bid is higher than ${pogs(amount)}, so the bid is now <b>${pogs(r.currentBid)}</b>.`,
        doneSound: "reverb",
    });
    if (result) renderListing(l.id);
}

async function pogOfferFlow(l) {
    if (!requireLogin()) return;
    const values = await dialog({
        title: "Make an offer",
        left: true,
        body: `<p>Asking price: <b>${pogs(l.price)}</b></p>
            <div class="form-grid"><label class="full">Your offer (digipogs)<input class="field" id="o-pogs" type="number" min="1" max="${l.price - 1}" value="${Math.max(1, Math.round(l.price * 0.8))}"></label>
            <label class="full">Message (optional)<input class="field" id="o-msg" maxlength="300" placeholder="e.g. Would you take this?"></label></div>
            <p class="muted">Nothing is charged now. If the seller accepts, you pay to complete the deal.</p>`,
        actions: [
            { label: "Cancel", value: null },
            { label: "Next", value: "next", primary: true },
        ],
        onMount(root, close) {
            root.querySelector(".actions .primary").addEventListener("click", (e) => {
                e.stopPropagation();
                close({ pogs: Number(root.querySelector("#o-pogs").value), message: root.querySelector("#o-msg").value });
            });
        },
    });
    if (!values) return;
    const result = await secureAction({
        confirmTitle: "Send this offer?",
        confirmBody: `<p>Offer <b>${pogs(values.pogs)}</b> for <b>${esc(l.title)}</b>?</p>`,
        pinText: `Hold ${pogs(values.pogs)} for your offer.`,
        waitTitle: "Sending your offer...",
        run: (pin) => api("POST", `/listings/${l.id}/offers`, { ...values, pin }),
        doneTitle: "Offer sent!",
        doneText: `${esc(l.seller.displayName)} has been told about your offer.`,
        doneSound: "reverb",
    });
    if (result) renderListing(l.id);
}

async function tradeOfferFlow(l) {
    if (!requireLogin()) return;
    let inventory = [];
    try {
        inventory = (await api("GET", "/inventory")).items;
    } catch (err) {
        return errorDialog(err);
    }
    const values = await dialog({
        title: "Make a trade offer",
        left: true,
        body: `<p>${esc(l.seller.displayName)} is looking for: <b>${esc(l.tradeWants)}</b></p>
            <div class="section-title">Pick items to offer</div>
            ${
                inventory.length
                    ? `<div class="inv-grid" style="grid-template-columns:repeat(auto-fill,minmax(130px,1fr))">${inventory
                          .map(
                              (it) => `<div class="card inv-card" data-id="${it.id}">${art(it, { qty: it.quantity })}<div>${esc(it.name)}</div>
                        <input class="field" type="number" min="0" max="${it.quantity}" value="0" data-qty="${it.id}" style="min-height:38px;padding:4px 8px"></div>`
                          )
                          .join("")}</div>`
                    : `<p class="muted">Your inventory is empty. You can still offer digipogs.</p>`
            }
            <div class="form-grid" style="margin-top:14px"><label>Add digipogs (optional)<input class="field" id="o-pogs" type="number" min="0" value="0"></label>
            <label>Message (optional)<input class="field" id="o-msg" maxlength="300"></label></div>
            <p class="muted">Offered items are held by Fbay until the seller answers and come right back if declined. Digipogs are only paid if the seller accepts.</p>`,
        actions: [
            { label: "Cancel", value: null },
            { label: "Next", value: "next", primary: true },
        ],
        onMount(root, close) {
            root.querySelectorAll("[data-qty]").forEach((input) =>
                input.addEventListener("input", () => input.closest(".inv-card").classList.toggle("selected", Number(input.value) > 0))
            );
            root.querySelectorAll(".inv-card").forEach((card) =>
                card.addEventListener("click", (e) => {
                    if (e.target.tagName === "INPUT") return;
                    const input = card.querySelector("input");
                    input.value = Number(input.value) > 0 ? 0 : 1;
                    input.dispatchEvent(new Event("input"));
                    sfx.play("click2");
                })
            );
            root.querySelector(".actions .primary").addEventListener("click", (e) => {
                e.stopPropagation();
                const items = [...root.querySelectorAll("[data-qty]")]
                    .map((i) => ({ itemId: Number(i.dataset.qty), quantity: Number(i.value) }))
                    .filter((i) => i.quantity > 0);
                close({ items, pogs: Number(root.querySelector("#o-pogs").value) || 0, message: root.querySelector("#o-msg").value });
            });
        },
    });
    if (!values) return;
    const names = Object.fromEntries(inventory.map((i) => [i.id, i.name]));
    const summary = [values.pogs ? pogs(values.pogs) : null, ...values.items.map((i) => `${i.quantity}x ${names[i.itemId]}`)].filter(Boolean).join(" + ");
    if (!summary) return errorDialog("Pick at least one item or add some digipogs.", "Nothing offered");
    const result = await secureAction({
        confirmTitle: "Send this trade offer?",
        confirmBody: `<p>Offer <b>${esc(summary)}</b> for <b>${esc(l.title)}</b>?</p>`,
        pinText: "Send your offer to Fbay.",
        waitTitle: "Sending your offer...",
        run: (pin) => api("POST", `/listings/${l.id}/offers`, { ...values, pin }),
        doneTitle: "Trade offer sent!",
        doneText: `${esc(l.seller.displayName)} has been told about your offer.`,
        doneSound: "reverb",
    });
    if (result) renderListing(l.id);
}

/* Sell wizard */

/**
 * The Sell page's price check: what this item recently sold for, or failing that its category.
 * @param {{days: number, item: Object|null, category: Object|null}} check - From /price-check.
 * @param {string} itemName
 * @param {string} categoryName
 * @param {boolean} offerUse - Show a button that puts the usual price in the price box.
 */
function priceCheckHTML(check, itemName, categoryName, offerUse) {
    const range = (c) => (c.low === c.high ? `${pogs(c.typical)} each` : `${pogs(c.low)} to ${pogs(c.high)} each, usually about <b>${pogs(c.typical)}</b>`);
    const use = (c) => (offerUse ? `<button type="button" class="btn small" data-use-price="${c.typical}">Use ${fmt(c.typical)}</button>` : "");
    const times = (n) => (n === 1 ? "once" : `${n} times`);
    let text;
    let pick = null;
    if (check.item) {
        pick = check.item;
        text = `<b>${esc(itemName)}</b> sold ${times(check.item.count)} in the last ${check.days} days for ${range(check.item)}.`;
    } else if (check.category) {
        pick = check.category;
        text = `No ${esc(itemName)} sold in the last ${check.days} days. Other ${esc(categoryName || "items")} sold ${times(check.category.count)} for ${range(check.category)}.`;
    } else {
        text = `Nothing like this sold in the last ${check.days} days, so there's no price to compare yet.`;
    }
    return `${icon("tag", { size: 22 })}<div><b class="price-check-title">Price check</b><p>${text}</p></div>${pick ? use(pick) : ""}`;
}

/** The boxes for Auto Price Drop, on the sell form and in the listing's own dialog. */
function autoReduceFields({ by = 5, days = 3, max = 30 } = {}) {
    return `<label>Take off each time (%)<input class="field" name="reduceBy" type="number" min="1" max="99" step="1" value="${esc(by)}"></label>
        <label>Every<select class="field" name="reduceDays">${state.config.autoReduceDays.map((d) => `<option value="${d}"${d === days ? " selected" : ""}>${d === 1 ? "day" : `${d} days`}</option>`).join("")}</select></label>
        <label>Biggest discount (%)<input class="field" name="reduceMax" type="number" min="1" max="99" step="1" value="${esc(max)}"></label>`;
}

/**
 * What those boxes will do, or what's wrong with them.
 * @param {number} price - The regular price, before any discount.
 * @param {number} discount - Percent off now.
 * @param {Object} v - The boxes' values.
 * @returns {{ok: boolean, text: string, reduce?: {by: number, days: number, max: number}}}
 */
function autoReducePlan(price, discount, v) {
    const [by, days, max] = [v.reduceBy, v.reduceDays, v.reduceMax].map(Number);
    if (!Number.isInteger(price) || price < 1) return { ok: false, text: "Set a price first." };
    if (![by, max].every((n) => Number.isInteger(n) && n >= 1 && n <= 99)) return { ok: false, text: "Both percents have to be whole numbers from 1 to 99." };
    if (max <= discount) return { ok: false, text: `It's already ${discount}% off, so the biggest discount has to be more than that.` };
    if (max < by) return { ok: false, text: "The biggest discount can't be less than the percent you take off each time." };
    const at = (percent) => Math.floor((price * (100 - percent)) / 100);
    if (at(max) < 1) return { ok: false, text: "That discount would make the price less than 1 digipog." };
    const drops = Math.ceil((max - discount) / by);
    const first = Math.min(max, discount + by);
    const when = (n) => `${fmt(n)} day${n === 1 ? "" : "s"}`;
    const last = drops > 1 ? ` The lowest it gets is ${fmt(at(max))} (${max}% off), after ${when(drops * days)}.` : " That's the only drop.";
    return { ok: true, reduce: { by, days, max }, text: `In ${when(days)} it's ${first}% off: ${fmt(at(first))} instead of ${fmt(price)}.${last}` };
}

/** Set up, change or turn off a listing's Auto Price Drop. */
async function autoReduceFlow(l, run) {
    const on = l.autoReduce?.on;
    const values = {};
    const plan = () => autoReducePlan(l.originalPrice, l.discountPercent, values);
    const choice = await dialog({
        title: "Auto Price Drop",
        left: true,
        body: `<p>${l.discountPercent ? `It's <b>${l.discountPercent}% off</b> now (${fmt(l.price)} instead of ${fmt(l.originalPrice)}).` : `The price is <b>${pogs(l.price)}</b> now.`} If it doesn't sell, Fbay makes the discount bigger for you a bit at a time. Your regular price stays the same.</p>
            <div class="admin-form">${autoReduceFields(l.autoReduce || { max: Math.min(99, l.discountPercent + 30) })}</div>
            <p id="reduce-plan" aria-live="polite"></p>
            <p class="muted">People watching get a notice each time. Buyers can't see that more drops are coming. It waits while you have offers to answer.</p>`,
        actions: [{ label: "Cancel", value: null }, ...(on ? [{ label: "Turn Off", value: "off", danger: true }] : []), { label: on ? "Save" : "Turn On", value: "on", primary: true }],
        onMount: (root) => {
            const read = () => {
                root.querySelectorAll("[name]").forEach((el) => (values[el.name] = el.value));
                root.querySelector("#reduce-plan").textContent = plan().text;
            };
            root.addEventListener("input", read);
            read();
        },
    });
    if (choice === "off") return run(() => api("POST", `/listings/${l.id}/auto-reduce`, { off: true }), "Auto Price Drop is off. The discount stays as it is.");
    if (choice !== "on") return;
    const { ok, text, reduce } = plan();
    if (!ok) return errorDialog(text);
    await run(() => api("POST", `/listings/${l.id}/auto-reduce`, reduce), "Auto Price Drop is on.");
}

async function renderSell() {
    if (!requireLogin()) return;
    if (!state.config.tradingEnabled) {
        chrome({ title: "Sell an Item", back: null });
        view.innerHTML = `<div class="empty"><span class="ico">${icon("warning", { size: 44 })}</span>Selling is switched off until Fbay's escrow account on Formbar is set up.</div>`;
        return;
    }
    const s = (state.sell ??= { step: 1 });
    const stepBar = `<div class="steps">${[1, 2, 3].map((n) => `<span class="${n <= s.step ? "on" : ""}"></span>`).join("")}</div>`;
    const back = () => {
        if (s.step > 1) {
            s.step -= 1;
            sfx.play("pageShort");
            renderSell();
        } else {
            state.sell = null;
            location.hash = "#/";
        }
    };

    if (s.step === 1) {
        chrome({ title: "Sell · Step 1 of 3: Choose an item", back: null });
        view.innerHTML = `${stepBar}<div class="empty">${SPINNER}Loading your inventory...</div>`;
        const { items } = await api("GET", "/inventory");
        s.inventory = items;
        view.innerHTML = `${stepBar}<div class="section-title">Your Formbar inventory</div>${
            items.length
                ? `<div class="inv-grid">${items
                      .map((it) => `<button class="card hoverable inv-card" data-id="${it.id}">${art(it, { qty: it.quantity })}<div>${esc(it.name)}</div><div class="muted" style="font-weight:400">You have ${fmt(it.quantity)}</div></button>`)
                      .join("")}</div>`
                : `<div class="empty"><span class="ico">${icon("box", { size: 44 })}</span>Your Formbar inventory is empty.<br>Earn items in class, then come back to sell them.</div>`
        }`;
        view.querySelectorAll(".inv-card").forEach(
            (b) =>
                (b.onclick = () => {
                    s.item = items.find((i) => i.id === Number(b.dataset.id));
                    s.step = 2;
                    renderSell();
                })
        );
    } else if (s.step === 2) {
        chrome({ title: "Sell · Step 2 of 3: How to sell", back });
        view.innerHTML = `${stepBar}<div class="row" style="margin-bottom:18px">${art(s.item, { qty: s.item.quantity })}<div><h2 style="margin:0">${esc(s.item.name)}</h2><div class="muted">${esc(s.item.description)}</div></div></div>
            <div class="type-pick">
                <button class="btn" data-type="sale"><span class="ico">${icon("cart", { size: 56 })}</span>Buy It Now<small>Set a price. First buyer gets it. You can allow offers too.</small></button>
                <button class="btn" data-type="auction"><span class="ico">${icon("gavel", { size: 56 })}</span>Auction<small>Set a starting bid and a time. Highest bid wins.</small></button>
                <button class="btn" data-type="trade"><span class="ico">${icon("swap", { size: 56 })}</span>Trade<small>Say what you want. People offer items or digipogs.</small></button>
            </div>`;
        view.querySelectorAll("[data-type]").forEach(
            (b) =>
                (b.onclick = () => {
                    s.type = b.dataset.type;
                    s.step = 3;
                    renderSell();
                })
        );
    } else {
        const it = s.item;
        chrome({ title: `Sell · Step 3 of 3: ${TYPE_LABELS[s.type]} details`, back, right: `<button class="btn primary" id="sell-next" data-sfx="select">List Item</button>` });
        const typeFields = {
            sale: `<label>Price (digipogs)<input class="field" name="price" type="number" min="1" value="100"></label>
                <label class="check"><input type="checkbox" name="acceptOffers" checked> Accept offers (Best Offer)</label>
                <label class="check full"><input type="checkbox" name="autoReduce"> Add a bigger discount every few days until it sells (Auto Price Drop)</label>
                <div class="full reduce-box" id="reduce-box" hidden><div class="form-grid">${autoReduceFields()}</div><p class="muted" id="reduce-plan" aria-live="polite"></p></div>`,
            auction: `<label>Starting bid<input class="field" name="startPrice" type="number" min="1" value="50"></label>
                <label>Bid increment<input class="field" name="minIncrement" type="number" min="1" value="5"></label>
                <label>Auction length<select class="field" name="durationMinutes">${[
                    [5, "5 minutes"], [15, "15 minutes"], [60, "1 hour"], [360, "6 hours"], [1440, "1 day"], [4320, "3 days"], [10080, "7 days"],
                ]
                    .map(([v, t]) => `<option value="${v}"${v === 1440 ? " selected" : ""}>${t}</option>`)
                    .join("")}</select></label>
                <label>Buy It Now price (optional)<input class="field" name="buyNowPrice" type="number" min="2" placeholder="none"></label>`,
            trade: `<label class="full">What do you want in trade?<input class="field" name="tradeWants" maxlength="300" placeholder="e.g. Golden Pog, or any pass"></label>`,
        };
        view.innerHTML = `${stepBar}<form class="form-grid" id="sell-form" onsubmit="return false">
            <label class="full">Title<input class="field" name="title" maxlength="80" placeholder="${esc(it.name)}"></label>
            <label>Quantity (you have ${fmt(it.quantity)})<input class="field" name="quantity" type="number" min="1" max="${it.quantity}" value="1"></label>
            <label>Category<select class="field" name="category">${Object.entries(CATEGORY_LABELS)
                .map(([k, v]) => `<option value="${k}">${v}</option>`)
                .join("")}</select></label>
            ${typeFields[s.type]}
            ${s.type === "trade" ? "" : `<div class="full price-check" id="price-check" aria-live="polite"></div>`}
            <div class="full"><div class="photos-label">Tags <span class="muted">(up to ${state.config.maxSellerTags}, optional)</span></div>${tagPicker(s.tags || [])}</div>
            <label class="full">Description<textarea class="field" name="description" maxlength="2000" placeholder="Tell buyers about it"></textarea></label>
            <label class="check full"><input type="checkbox" name="private"${s.private ? " checked" : ""}> Private listing <span class="muted">(only the user IDs you pick can see it)</span></label>
            <label class="full" id="private-ids"${s.private ? "" : " hidden"}>Who can see it (user IDs, separated by commas, up to ${state.config.maxAllowedViewers})<input class="field" name="allowedIds" placeholder="e.g. 12, 34" value="${esc(s.allowedIds || "")}"></label>
            <div class="full"><div class="photos-label">Pictures <span class="muted">(up to 4 photos from the ${esc(state.config.stockPhotos || "stock")} photo library or symbols and colors, optional; the first one is the cover)</span></div><div class="photo-strip" id="photo-strip"></div></div>
        </form>`;
        if (s.prefill) {
            const form = $("#sell-form");
            for (const [name, v] of Object.entries(s.prefill)) {
                const field = form.elements[name];
                if (!field || v == null) continue;
                if (field.type === "checkbox") field.checked = Boolean(v);
                else field.value = String(v);
            }
            s.prefill = null;
        }
        const reducePlan = () => autoReducePlan(Number($("#sell-form").elements.price.value), 0, Object.fromEntries(new FormData($("#sell-form"))));
        if (s.type === "sale") {
            const drawReduce = () => {
                $("#reduce-box").hidden = !$("#sell-form [name=autoReduce]").checked;
                $("#reduce-plan").textContent = reducePlan().text;
            };
            $("#sell-form").addEventListener("input", drawReduce);
            drawReduce();
        }
        if (s.type !== "trade") {
            const drawPriceCheck = async () => {
                const category = $("#sell-form [name=category]").value;
                const check = await api("GET", `/price-check?itemId=${encodeURIComponent(it.id)}&category=${encodeURIComponent(category)}`).catch(() => null);
                const box = $("#price-check");
                if (!box || !check) return;
                box.innerHTML = priceCheckHTML(check, it.name, CATEGORY_LABELS[category], s.type === "sale");
                const use = box.querySelector("[data-use-price]");
                if (use) use.onclick = () => {
                    const price = $("#sell-form [name=price]");
                    price.value = use.dataset.usePrice;
                    price.dispatchEvent(new Event("input", { bubbles: true }));
                };
            };
            $("#sell-form [name=category]").addEventListener("change", drawPriceCheck);
            drawPriceCheck();
        }
        s.photos ??= [];
        const renderPhotoStrip = () => {
            $("#photo-strip").innerHTML =
                s.photos
                    .map(
                        (p, i) => `<div class="photo-slot" title="${esc(p.gif ? `GIF from ${p.source?.name || "the web"}` : p.credit ? `${p.alt || "Photo"} (by ${p.credit.name})` : p.alt || "Symbol and color")}"><img src="${esc(p.thumb)}" alt="Photo ${i + 1}"${p.gif ? " data-still" : ""}>${i === 0 ? `<span class="cover-tag">Cover</span>` : ""}
                        <button type="button" class="photo-remove" data-remove="${i}" aria-label="Remove photo ${i + 1}">${icon("close", { size: 16 })}</button></div>`
                    )
                    .join("") +
                (s.photos.length < 4 ? `<button type="button" class="btn photo-add" id="photo-add">${icon("picture", { size: 30 })}<span>Add picture</span></button>` : "");
            $("#photo-add") &&
                ($("#photo-add").onclick = async () => {
                    const typed = $("#sell-form [name=title]")?.value.trim();
                    const photo = await pickListingImage(typed || it.name, s.photos.map((p) => p.id));
                    if (photo && s.photos.length < 4 && !s.photos.some((p) => p.id === photo.id)) {
                        s.photos.push(photo);
                        sfx.play("select");
                    }
                    renderPhotoStrip();
                });
            view.querySelectorAll("[data-remove]").forEach(
                (b) =>
                    (b.onclick = () => {
                        s.photos.splice(Number(b.dataset.remove), 1);
                        sfx.play("close");
                        renderPhotoStrip();
                    })
            );
        };
        renderPhotoStrip();
        // Once the most tags are picked, grey out the rest.
        const tagBoxes = [...view.querySelectorAll("#sell-form input[name=tag]")];
        const limitTags = () => {
            const full = tagBoxes.filter((b) => b.checked).length >= state.config.maxSellerTags;
            tagBoxes.forEach((b) => (b.disabled = full && !b.checked));
            s.tags = tagBoxes.filter((b) => b.checked).map((b) => b.value);
        };
        tagBoxes.forEach((b) => (b.onchange = limitTags));
        limitTags();
        const privateBox = $("#sell-form [name=private]");
        const idsField = $("#sell-form [name=allowedIds]");
        privateBox.onchange = () => {
            s.private = privateBox.checked;
            $("#private-ids").hidden = !s.private;
            if (s.private) idsField.focus();
        };
        idsField.oninput = () => (s.allowedIds = idsField.value);
        $("#sell-next").onclick = async () => {
            const f = Object.fromEntries(new FormData($("#sell-form")));
            delete f.tag;
            const tags = [...view.querySelectorAll("#sell-form input[name=tag]:checked")].map((b) => b.value);
            if (tags.length > state.config.maxSellerTags) return errorDialog(`Pick up to ${state.config.maxSellerTags} tags.`);
            const isPrivate = Boolean(f.private);
            const allowedIds = isPrivate ? (f.allowedIds || "").split(/[\s,]+/).filter(Boolean) : [];
            if (isPrivate && !allowedIds.length) return errorDialog("Add at least one user ID who can see this private listing.");
            const reduce = f.autoReduce ? reducePlan() : null;
            if (reduce && !reduce.ok) return errorDialog(reduce.text);
            for (const name of ["reduceBy", "reduceDays", "reduceMax"]) delete f[name];
            const input = { ...f, autoReduce: reduce?.reduce, tags, type: s.type, itemId: it.id, acceptOffers: Boolean(f.acceptOffers), private: isPrivate, allowedIds };
            const title = f.title || (Number(f.quantity) > 1 ? `${it.name} x${f.quantity}` : it.name);
            const terms =
                s.type === "sale"
                    ? `for <b>${pogs(f.price)}</b>${input.acceptOffers ? " or best offer" : ""}`
                    : s.type === "auction"
                      ? `as an auction starting at <b>${pogs(f.startPrice)}</b>`
                      : `for trade (wants: <b>${esc(f.tradeWants)}</b>)`;
            const result = await secureAction({
                confirmTitle: "List this item?",
                confirmBody: `${art(s.photos.length ? { ...it, image: s.photos[0].thumb, gif: s.photos[0].gif } : it, { qty: Number(f.quantity) })}<p>List <b>${esc(title)}</b> ${terms}?</p>
                    ${reduce ? `<p>Another <b>${reduce.reduce.by}% off</b> every ${reduce.reduce.days === 1 ? "day" : `${reduce.reduce.days} days`} until it sells, up to <b>${reduce.reduce.max}% off</b>.</p>` : ""}
                    ${isPrivate ? `<p>${privateTag()} Only you and user${allowedIds.length === 1 ? "" : "s"} <b>${esc(allowedIds.join(", "))}</b> will be able to see it.</p>` : ""}
                    <p class="muted">The item moves from your Formbar inventory to Fbay, which holds it until it sells. End the listing any time${s.type === "auction" ? " before the first bid" : ""} to get it back.</p>`,
                pinText: "Send your item to Fbay.",
                waitTitle: "Sending your item to Fbay...",
                run: (pin) => api("POST", "/listings", { ...input, photos: s.photos.map((p) => p.id), pin }),
                doneTitle: "Your item is listed!",
                doneText: `<b>${esc(title)}</b> is now on Fbay.`,
            });
            if (result) {
                mascotReact("listed");
                state.sell = null;
                location.hash = `#/listing/${result.id}`;
            }
        };
    }
}

/* My Fbay */

async function renderMy(tab = "selling", params = new URLSearchParams()) {
    if (!requireLogin()) return;
    const data = await api("GET", "/my");
    const p = data.profile;
    const byStatus = (...statuses) => data.selling.filter((l) => statuses.includes(l.status));
    const active = byStatus("active");
    const sold = byStatus("sold");
    const waiting = byStatus("awaiting_payment");
    const ended = byStatus("ended", "canceled");
    const pendingOffers = data.myOffers.filter((o) => o.status === "pending");
    // Tabs sorted by what you're doing: buying, selling, or your account.
    const groups = [
        ["Buying", { buying: ["Buying", data.toPay.length], watching: ["Watching"], review: ["To Review", data.awaitingReview.length] }],
        ["Selling", { selling: ["Selling", waiting.length], offers: ["Offers", data.offersReceived.length], ads: ["Ads"] }],
        ["Account", { deliveries: ["Deliveries", data.deliveries.filter((d) => d.status === "failed").length], feedback: ["Ratings"] }],
    ];
    chrome({ title: "My Fbay", back: null, right: `<a class="btn primary" href="#/sell">Sell an Item</a>` });
    const cards = (list, empty) => (list.length ? `<div class="listing-list">${list.map(listingCard).join("")}</div>` : `<div class="empty">${empty}</div>`);
    const grid = (list) => (list.length ? `<div class="listing-list">${list.map(listingCard).join("")}</div>` : "");
    const header = dashHeader({
        who: `${avatar(p.displayName, { url: p.avatar, animate: true })}<div><h2>${esc(p.displayName)}</h2><div>${feedbackBadge(p.summary)} <a class="muted" href="#/user/${p.id}">View my profile ›</a></div></div>`,
        stats: [
            { n: data.toPay.length, label: "to pay", href: "#/my/buying", todo: true },
            { n: data.offersReceived.length, label: "offers waiting", href: "#/my/offers", todo: true },
            { n: data.awaitingReview.length, label: "to review", href: "#/my/review", todo: true },
            { n: active.length, label: "for sale", href: "#/my/selling" },
            { n: p.itemsSold, label: "sold", href: "#/my/selling" },
            { n: data.watching.length, label: "watching", href: "#/my/watching" },
        ],
    });
    let body = "";
    if (tab === "selling") {
        body = data.selling.length
            ? [
                  section("Waiting for the buyer to pay", grid(waiting), waiting.length),
                  section("For sale now", grid(active) || `<div class="empty">Nothing for sale right now. <a href="#/sell">Sell an item</a></div>`, active.length),
                  section("Sold", grid(sold), sold.length),
                  section("Ended", grid(ended), ended.length),
              ].join("")
            : `<div class="empty"><span class="ico">${icon("tag", { size: 44 })}</span>You haven't listed anything yet.<br><a href="#/sell">Sell an item</a></div>`;
    } else if (tab === "buying") {
        const bids = data.bidding
            .map((l) => listingCard(l).replace('<div class="title">', `<div class="title">${l.highBidder?.id === state.user.id ? '<span style="color:var(--good)">Winning:</span> ' : '<span style="color:var(--bad)">Outbid:</span> '}`))
            .join("");
        const parts = [
            section("Waiting for you to pay", grid(data.toPay), data.toPay.length),
            section("Bidding", bids ? `<div class="listing-list">${bids}</div>` : "", data.bidding.length),
            section("Offers you made", pendingOffers.map((o) => offerRow(o, false)).join(""), pendingOffers.length),
            section("Bought & won", grid(data.won), data.won.length),
        ].join("");
        const pastOffers = data.myOffers.filter((o) => o.status !== "pending");
        body = (parts || `<div class="empty"><span class="ico">${icon("cart", { size: 44 })}</span>You haven't bought anything yet.<br><a href="#/shop">Go find something!</a></div>`) +
            (pastOffers.length ? `<details class="past-offers"><summary>Past offers (${pastOffers.length})</summary>${pastOffers.map((o) => offerRow(o, false)).join("")}</details>` : "");
    } else if (tab === "offers") {
        body = data.offersReceived.length ? data.offersReceived.map((o) => offerRow(o, true)).join("") : `<div class="empty"><span class="ico">${icon("inbox", { size: 44 })}</span>No offers waiting.</div>`;
    } else if (tab === "watching") {
        body = cards(data.watching, "Tap Watch on a listing to keep an eye on it.");
    } else if (tab === "deliveries") {
        body = data.deliveries.length
            ? `<p class="muted">Everything Fbay sends to your Formbar inventory: items you bought, payments for things you sold, and refunds.</p>
            <table class="simple"><tr><th>What</th><th>For</th><th>Status</th><th></th></tr>${data.deliveries
                .map(
                    (d) => `<tr><td><b>${esc(payloadText(d.payload, data.itemNames))}</b></td><td>${esc(d.reason.replace(/^Fbay: /, ""))}<div class="muted" style="font-size:12px">${ago(d.createdAt)}</div></td>
                <td><span class="status-pill ${d.status}">${d.status === "done" ? "delivered" : d.status}</span>${d.lastError && d.status !== "done" ? `<div class="muted" style="font-size:12px">${esc(d.lastError)}</div>` : ""}</td>
                <td>${d.status === "failed" ? `<button class="btn small" data-retry="${d.id}">Retry</button>` : ""}</td></tr>`
                )
                .join("")}</table>`
            : `<div class="empty">No deliveries yet.</div>`;
    } else if (tab === "review") {
        // Things they bought that they haven't reviewed yet, newest first, with the review right here.
        body = data.awaitingReview.length
            ? `<p class="muted" style="margin-top:0">How did these go? Your review helps other shoppers know who to trust.</p>
            ${data.awaitingReview
                .map(
                    (l) => `<div class="panel review-item">
                ${listingCard(l)}
                <div class="review-form" data-review="${l.id}">
                    <div><b>Review ${esc(l.seller.displayName)}</b> <span class="muted">· bought ${ago(l.updatedAt)}</span></div>
                    ${starPicker()}
                    <input class="field" data-review-comment placeholder="Say something about the deal (optional)" maxlength="200">
                    <div><button class="btn primary small" data-submit-review disabled>Submit rating</button></div>
                </div>
            </div>`
                )
                .join("")}`
            : `<div class="empty"><span class="ico">${icon("star", { size: 44 })}</span>You're all caught up. Things you buy show up here until you review them.</div>`;
    } else if (tab === "ads") {
        const { ads, promotions = [] } = await api("GET", "/ads/mine");
        const runningPromos = promotions.filter((p) => p.status === "running").length;
        const runningAds = ads.filter((a) => a.status === "live").length;
        body = `<div class="row" style="justify-content:space-between;align-items:center;margin-bottom:12px">
                <p class="muted" style="margin:0">Advertise on Fbay: a banner across the top (${adSize(state.config.ads.slots.banner)}), or an ad down the left or right side (${adSize(state.config.ads.slots.left)}). ${fmt(state.config.ads.pogsPerImpression)} digipogs per impression, paid when you send it in. It starts showing as soon as an admin approves it. You can also promote your own listings from their pages, for ${fmt(state.config.promote?.pogsPerImpression ?? 2)} digipogs per impression. You never see your own ads or promotions, so they don't use your impressions.</p>
                <button class="btn primary big" id="make-ad">${icon("star", { size: 22 })} Make an Ad</button>
            </div>
            <p><b>Running now:</b> ${runningAds} ad${runningAds === 1 ? "" : "s"} and ${runningPromos} promoted listing${runningPromos === 1 ? "" : "s"}.</p>
            <div class="section-title">Promoted listings</div>
            ${promotions.length ? [...promotions].sort((a, b) => (b.status === "running") - (a.status === "running")).map(promotionRow).join("") : `<div class="empty">You haven't promoted any listings yet. Open one of your active listings and tap Promote Listing.</div>`}
            <div class="section-title">Ads</div>
            ${
                ads.length
                    ? ads
                          .map((a) =>
                              adRow(
                                  a,
                                  `${a.status === "approved" ? `<button class="btn primary small" data-pay-ad="${a.id}">Pay ${fmt(a.due)} &amp; Start</button>` : ""}${["pending", "approved"].includes(a.status) ? `<button class="btn small danger" data-cancel-ad="${a.id}">Cancel</button>` : ""}`
                              )
                          )
                          .join("")
                    : `<div class="empty">You haven't made any ads yet.</div>`
            }`;
        state.myAds = ads;
    } else if (tab === "feedback") {
        body = `<div class="panel"><div class="row">${avatar(p.displayName, { url: p.avatar, animate: true })}<div><h2 style="margin:0">${esc(p.displayName)} ${feedbackBadge(p.summary)}</h2>
            <div class="muted">${p.itemsSold} sold</div></div></div>${ratingBreakdown(p.summary)}</div>
            ${data.feedbackToLeave.length ? `<div class="section-title">Still to rate</div><div class="row">${data.feedbackToLeave.map((f) => `<a class="chip clickable" href="#/listing/${f.id}">${esc(f.title)}</a>`).join("")}</div>` : ""}
            <div class="section-title">Ratings about you</div>${feedbackList(p.feedback)}`;
    }
    view.innerHTML = `<div class="my-page">${header}${groupedTabs(groups, tab, (k) => `#/my/${k}`)}<div class="my-body">${body}</div></div>`;
    bindReviewForms(view, () => renderMy("review"));
    $("#make-ad") && ($("#make-ad").onclick = () => makeAdFlow(() => renderMy("ads")));
    // "Your ad here" links open the ad maker straight away, for that space.
    if (tab === "ads" && state.config.ads.slots[params.get("make")]) {
        const slot = params.get("make");
        history.replaceState(null, "", "#/my/ads");
        lastHash = lastAdsHash = location.hash;
        makeAdFlow(() => renderMy("ads"), { slot });
    }
    const myAd = (id) => state.myAds.find((a) => a.id === Number(id));
    view.querySelectorAll("[data-pay-ad]").forEach((b) => (b.onclick = () => payForAdFlow(myAd(b.dataset.payAd), () => renderMy("ads"))));
    view.querySelectorAll("[data-cancel-ad]").forEach(
        (b) =>
            (b.onclick = async () => {
                if (!(await confirm("Cancel this ad?", "<p>It won't be shown. What you already paid isn't refunded.</p>", "Cancel Ad", "Keep It"))) return;
                try {
                    await api("POST", `/ads/${b.dataset.cancelAd}/cancel`);
                    renderMy("ads");
                } catch (err) {
                    errorDialog(err);
                }
            })
    );
    view.querySelectorAll("[data-retry]").forEach(
        (b) =>
            (b.onclick = async () => {
                await api("POST", `/payouts/${b.dataset.retry}/retry`);
                toast("Retrying delivery", "", { sound: false });
                setTimeout(() => renderMy(tab), 1500);
            })
    );
    const act = async (path, msg) => {
        try {
            await api("POST", path);
            sfx.play("reverb");
            toast("Done", msg, { sound: false });
            refreshMe().catch(() => {});
            renderMy(tab);
        } catch (err) {
            errorDialog(err);
        }
    };
    view.querySelectorAll("[data-accept]").forEach((b) => (b.onclick = async () => (await confirm("Accept this offer?", "<p>The deal will complete and all other offers will be returned.</p>")) && act(`/offers/${b.dataset.accept}/accept`, "Deal done!")));
    view.querySelectorAll("[data-reject]").forEach((b) => (b.onclick = () => act(`/offers/${b.dataset.reject}/reject`, "Offer declined.")));
    view.querySelectorAll("[data-withdraw]").forEach((b) => (b.onclick = () => act(`/offers/${b.dataset.withdraw}/withdraw`, "Offer withdrawn.")));
}

/**
 * @param {Object} o
 * @param {boolean} asSeller
 * @returns {string}
 */
function offerRow(o, asSeller) {
    return `<div class="offer card" style="border-width:2px">
        <div>
            <a href="#/listing/${o.listingId}"><b>${esc(o.listingTitle)}</b></a>
            <div class="what">${esc(offerText(o))}${asSeller ? ` from ${esc(o.buyer.displayName)}` : ""}</div>
            ${o.message ? `<div class="muted">“${esc(o.message)}”</div>` : ""}
        </div>
        <div class="row"><span class="status-pill ${o.status}">${o.status}</span>
            ${asSeller && o.status === "pending" ? `<button class="btn small primary" data-accept="${o.id}">Accept</button><button class="btn small danger" data-reject="${o.id}">Decline</button>` : ""}
            ${!asSeller && o.status === "pending" ? `<button class="btn small" data-withdraw="${o.id}">Withdraw</button>` : ""}
        </div></div>`;
}

/**
 * @param {Object[]} list
 * @returns {string}
 */
function feedbackList(list) {
    return reviewList(list);
}

async function renderUser(id) {
    const [p, listings] = await Promise.all([api("GET", `/users/${id}`), api("GET", `/listings?sellerId=${id}&pageSize=50&sort=newest`)]);
    chrome({ title: p.displayName, back: () => history.back() });
    // The same profile as on Formhire (profileHeader), with what they sell here.
    view.innerHTML = `${profileHeader(p, "fbay", { canReport: Boolean(state.user && state.user.id !== p.id) })}
        <div class="section-title">For sale</div>${listings.listings.length ? `<div class="listing-list">${listings.listings.map(listingCard).join("")}</div>` : `<div class="empty">Nothing for sale right now.</div>`}
        <div class="section-title">Ratings</div>${reviewList(p.feedback)}`;
    paintShowcase(view);
    $("#report-user") && ($("#report-user").onclick = () => reportUserFlow({ id: p.id, displayName: p.displayName }, "Fbay profile"));
}

/**
 * Wire up star-rating review forms ([data-review] with a star picker, comment and submit button).
 * @param {ParentNode} root
 * @param {() => void} after - Called once a review is saved.
 */
function bindReviewForms(root, after) {
    bindStarPickers(root, (stars, picker) => {
        const btn = picker.closest("[data-review]")?.querySelector("[data-submit-review]");
        if (btn) btn.disabled = false;
    });
    root.querySelectorAll("[data-review] [data-submit-review]").forEach(
        (b) =>
            (b.onclick = async () => {
                const form = b.closest("[data-review]");
                const stars = Number(form.querySelector(".star-picker").dataset.stars);
                if (!stars) return errorDialog("Pick from 1 to 5 stars first.");
                b.disabled = true;
                try {
                    await api("POST", `/listings/${form.dataset.review}/feedback`, { rating: stars, comment: form.querySelector("[data-review-comment]").value });
                    sfx.play("reverb");
                mascotReact("cart");
                    toast("Thanks for your rating!", "", { sound: false });
                    after();
                } catch (err) {
                    b.disabled = false;
                    errorDialog(err);
                }
            })
    );
}

async function renderSettings() {
    chrome({ title: "Settings", back: () => (history.length > 1 ? history.back() : (location.hash = "#/")) });
    const s = getSettings();
    // Opened from Formhire, its Color Shop link goes to Formhire's shop.
    const formhireSide = document.documentElement.dataset.site === "formhire";
    const themes = [
        ["light", "Light"],
        ["dark", "Dark"],
        ["system", "Match my device"],
    ];
    view.innerHTML = `<div class="settings">
        <div class="panel"><h3>Appearance</h3>
            <div class="setting-row">
                <div><b>Theme</b><div class="muted">Dark mode is easier on the eyes at night.</div></div>
                <div class="tabs">${themes.map(([v, label]) => `<button class="tab${s.theme === v ? " active" : ""}" data-theme-choice="${v}">${label}</button>`).join("")}</div>
            </div>
        </div>
        <a class="panel setting-link" href="${formhireSide ? "#/formhire/colors" : "#/colors"}">
            <span class="setting-link-mascot">${mascotHTML({ size: 44 })}</span>
            <span><b>Color Shop</b><span class="muted">${formhireSide ? "Change Gigi's color and Formhire's accent color." : "Change Market's color and Fbay's accent color."}</span></span>
            <span class="setting-link-go" aria-hidden="true">›</span>
        </a>
        <div class="panel"><h3>Sound</h3>
            <div class="setting-row">
                <div><b>Music</b><div class="muted">Background music while you shop.</div></div>
                <label class="switch"><input type="checkbox" id="set-music" ${s.music ? "checked" : ""}><span></span></label>
            </div>
            <div class="setting-row">
                <div><b>Music volume</b></div>
                <input class="slider" type="range" id="set-music-volume" min="0" max="100" step="5" value="${s.musicVolume}" aria-label="Music volume">
            </div>
            <div class="setting-row">
                <div><b>Sound effects</b><div class="muted">Clicks, beeps and jingles.</div></div>
                <label class="switch"><input type="checkbox" id="set-sfx" ${s.sfx ? "checked" : ""}><span></span></label>
            </div>
            <div class="setting-row">
                <div><b>Sound effects volume</b></div>
                <input class="slider" type="range" id="set-sfx-volume" min="0" max="100" step="5" value="${s.sfxVolume}" aria-label="Sound effects volume">
            </div>
            <p class="muted" style="margin-bottom:0">The speaker button at the top mutes everything at once.</p>
        </div>
        <div class="panel"><h3>Rules</h3>
            <div class="setting-row">
                <div><b>Fbay and Formhire rules</b><div class="muted">What each rule means, and what happens if you break it.</div></div>
                <button class="btn" id="review-rules">Review Rules</button>
            </div>
        </div>
        ${
            state.user
                ? `<div class="panel"><h3>Account</h3>
                    <div class="setting-row">
                        <div class="row">${avatar(state.user.displayName, { large: true, url: state.user.avatar, animate: true })}
                            <div><b>Profile picture</b><div class="muted">Pick a photo from the ${esc(state.config.stockPhotos || "stock")} library, a symbol and a color, or a GIF from Tenor or GIPHY. It shows next to your name on listings and offers.</div></div></div>
                        <div class="row">
                            <button class="btn" id="avatar-choose">${icon("star", { size: 20 })} ${state.user.avatar ? "Change" : "Choose"}</button>
                            ${state.user.avatar ? `<button class="btn danger" id="avatar-remove">Remove</button>` : ""}
                        </div>
                    </div>
                    <div class="setting-row"><div>Signed in as <b>${esc(state.user.displayName)}</b></div><button class="btn danger" id="settings-signout">Sign Out</button></div>
                </div>`
                : ""
        }
        ${
            // Only there for people who heard the runner out (see runAcross), until they use up
            // their tries or someone finds the code.
            codeHuntOpen()
                ? `<div class="panel code-panel"><h3 id="code-garble" aria-hidden="true"></h3>
                    <div class="setting-row">
                        <div><b id="find-me" aria-label="FIND ME">FIND ME</b><div class="muted" id="secret-out" aria-live="polite"></div><div class="muted code-xs" id="code-xs" aria-label="Wrong tries">${"X".repeat(codeTries())}</div></div>
                        <form id="secret-code" class="row" autocomplete="off">
                            <input class="field" name="code" maxlength="64" spellcheck="false" aria-label="Code">
                            <button class="btn" type="submit">Enter</button>
                        </form>
                    </div>
                </div>`
                : ""
        }
    </div>`;
    // The code box's heading is nonsense that keeps shuffling, and its label is "FIND ME" with
    // letters that keep flickering into nonsense.
    const garble = $("#code-garble");
    const findMe = $("#find-me");
    if (garble) {
        const glyphs = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789#$%&@?!*+=~<>/\\|^_░▒▓█▀▄■□◊ØæÞßðψξλΩ";
        const randomGlyph = () => glyphs[Math.floor(Math.random() * glyphs.length)];
        const shuffle = () => {
            if (!garble.isConnected) return clearInterval(timer);
            garble.textContent = Array.from({ length: 5 + Math.floor(Math.random() * 6) }, randomGlyph).join("");
            if (findMe) findMe.textContent = [..."FIND ME"].map((c) => (c !== " " && Math.random() < 0.35 ? randomGlyph() : c)).join("");
        };
        const timer = setInterval(shuffle, 90);
        shuffle();
    }
    $("#secret-code") &&
        ($("#secret-code").onsubmit = async (e) => {
            e.preventDefault();
            const input = e.target.elements.code;
            const code = input.value.trim();
            if (!code || codeTries() >= MAX_CODE_TRIES) return;
            const out = $("#secret-out");
            try {
                const { ok, done, message } = await api("POST", "/secret-code", { code });
                input.value = "";
                // Someone already found it: the hunt is over, and this costs no try.
                if (done) {
                    out.textContent = message;
                    return;
                }
                // The right code: everything goes black again.
                if (ok) return eluxReturns();
                // A wrong code costs a try: one more red X, and Elux gets worse. The last one
                // takes the box away.
                const tries = Math.min(codeTries() + 1, MAX_CODE_TRIES);
                out.textContent = WRONG_CODE_LINES[tries - 1];
                localStorage.setItem(CODE_TRIES_KEY, String(tries));
                $("#code-xs").textContent = "X".repeat(tries);
                if (tries >= MAX_CODE_TRIES) {
                    e.target.querySelectorAll("input, button").forEach((el) => (el.disabled = true));
                    setTimeout(() => {
                        document.querySelector(".code-panel")?.remove();
                        renderNav(); // the hidden spot goes too
                    }, 2500);
                }
            } catch (err) {
                out.textContent = err.message;
            }
        });
    const saveAvatar = async (design) => {
        try {
            const { avatar: url } = await api("POST", "/me/avatar", { design });
            state.user.avatar = url;
            toast("Profile picture", url ? "Your new picture is saved." : "Your picture was removed.", { sound: false });
            renderSettings();
        } catch (err) {
            errorDialog(err);
        }
    };
    $("#avatar-choose") &&
        ($("#avatar-choose").onclick = async () => {
            const picked = await pickListingImage("", [], { title: "Profile picture", round: true });
            if (picked) saveAvatar(picked.id);
        });
    $("#avatar-remove") && ($("#avatar-remove").onclick = () => saveAvatar(null));
    view.querySelectorAll("[data-theme-choice]").forEach(
        (b) =>
            (b.onclick = () => {
                updateSettings({ theme: b.dataset.themeChoice });
                view.querySelectorAll("[data-theme-choice]").forEach((x) => x.classList.toggle("active", x === b));
            })
    );
    $("#review-rules").onclick = () => showRules(state.config);
    $("#set-music").onchange = (e) => updateSettings({ music: e.target.checked });
    $("#set-sfx").onchange = (e) => {
        updateSettings({ sfx: e.target.checked });
        sfx.play("click");
    };
    $("#set-music-volume").oninput = (e) => updateSettings({ musicVolume: Number(e.target.value) });
    $("#set-sfx-volume").oninput = (e) => updateSettings({ sfxVolume: Number(e.target.value) });
    $("#set-sfx-volume").onchange = () => sfx.play("select");
    $("#settings-signout") && ($("#settings-signout").onclick = signOut);
}

const ADMIN_METRICS = {
    newListings: "New listings",
    sales: "Completed sales",
    volume: "Sales volume",
    bids: "Bids",
    offers: "Offers",
};

function adminNumber(value) {
    return Number(value || 0).toLocaleString();
}

function adminChartMarkup(summary, metrics, barStyle) {
    return metrics.map((metric) => {
        const values = summary.daily.map((day) => Number(day[metric]) || 0);
        const max = Math.max(1, ...values);
        const sum = values.reduce((total, value) => total + value, 0);
        return `<section class="admin-chart-series">
            <div class="admin-chart-heading"><b>${ADMIN_METRICS[metric]}</b><span>${metric === "volume" ? `${adminNumber(sum)} Digipogs` : adminNumber(sum)}</span></div>
            <div class="admin-chart-bars ${barStyle}" style="--admin-days:${summary.daily.length}">
                ${summary.daily.map((day, index) => {
                    const value = Number(day[metric]) || 0;
                    const height = value ? Math.max(4, Math.round((value / max) * 100)) : 0;
                    const label = new Date(`${day.day}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
                    return `<div class="admin-bar-column" title="${esc(label)}: ${adminNumber(value)}${metric === "volume" ? " Digipogs" : ""}">
                        <div class="admin-bar-track"><div class="admin-bar" style="height:${height}%"></div></div>
                        <span>${index === 0 || index === summary.daily.length - 1 || index % Math.max(1, Math.ceil(summary.range / 7)) === 0 ? esc(label) : ""}</span>
                    </div>`;
                }).join("")}
            </div>
        </section>`;
    }).join("");
}

function adminSpendersMarkup(spenders) {
    const max = Math.max(1, ...spenders.map((spender) => spender.spent));
    if (!spenders.length) return `<div class="empty admin-empty">No completed deals in this period.</div>`;
    return `<div class="admin-spender-list">${spenders.map((spender, index) => `
        <div class="admin-spender">
            <div class="admin-spender-head"><span class="admin-rank">${index + 1}</span><b>${esc(spender.displayName)}</b><span>${adminNumber(spender.spent)} pogs</span></div>
            <div class="admin-spender-track"><div class="admin-spender-fill" style="width:${Math.max(1, (spender.spent / max) * 100)}%"></div></div>
            <small class="muted">${adminNumber(spender.purchases)} completed deal${spender.purchases === 1 ? "" : "s"}</small>
        </div>`).join("")}</div>`;
}

function adminActivityMarkup(data) {
    if (!data.rows.length) return `<div class="empty admin-empty">No activity matches this search.</div>`;
    return `<div class="admin-log-list">${data.rows.map((entry) => {
        const details = Object.entries(entry.details || {}).map(([key, value]) => `${key}: ${value}`).join(" · ");
        return `<article class="admin-log-row">
            <div class="admin-log-main"><b>${esc(entry.summary)}</b><span>${esc(entry.actorName)} · #${entry.actorId}</span></div>
            <time>${esc(ago(entry.createdAt))}</time>
            <div class="admin-log-meta"><span>${esc(entry.action)}</span>${details ? `<span>${esc(details)}</span>` : ""}<span>${esc(new Date(entry.createdAt).toLocaleString())}</span></div>
        </article>`;
    }).join("")}</div>
    <div class="admin-pagination">
        <span class="muted">${adminNumber(data.total)} event${data.total === 1 ? "" : "s"} · Page ${data.page} of ${Math.max(1, data.pages)}</span>
        <div class="row"><button class="btn" id="admin-log-prev" ${data.page <= 1 ? "disabled" : ""}>Previous</button><button class="btn" id="admin-log-next" ${data.page >= data.pages ? "disabled" : ""}>Next</button></div>
    </div>`;
}

async function loadAdminActivity() {
    const params = new URLSearchParams({ q: state.adminQuery || "", page: String(state.adminPage || 1), pageSize: "25" });
    const data = await api("GET", `/admin/activity?${params.toString()}`);
    const target = $("#admin-activity-results");
    if (!target) return;
    target.innerHTML = adminActivityMarkup(data);
    $("#admin-log-prev")?.addEventListener("click", () => {
        state.adminPage = Math.max(1, (state.adminPage || 1) - 1);
        loadAdminActivity().catch((err) => errorDialog(err));
    });
    $("#admin-log-next")?.addEventListener("click", () => {
        state.adminPage = (state.adminPage || 1) + 1;
        loadAdminActivity().catch((err) => errorDialog(err));
    });
}

/* The Color Shops: colors for the mascot and the accent color (lib/colors.js). Fbay and Formhire
   each have their own, with their own colors on; a color bought in one is owned in both. */

/** The color picked on the Color Shop page, kept while it redraws. */
const colorPick = { kind: "mascot", id: null };

/** Which sites' colors are ready to show in this visit. */
const colorsReady = new Set();

/**
 * The Color Shop's loading screen: every color is made before the page shows, so nothing pops in
 * late or stutters. Once per site in a visit.
 * @returns {Promise<boolean>} false if they went to another page while it loaded.
 */
async function loadColorShop(site, turns) {
    const here = location.hash;
    if (!colorsReady.has(site)) {
        view.innerHTML = `<div class="color-loading" role="status"><div class="color-loading-market">${mascotHTML({ size: 90, move: "walk" })}</div>
            <b>Loading the Color Shop</b>
            <div class="color-loading-bar"><i></i></div></div>`;
        mountMascots(view);
        const bar = view.querySelector(".color-loading-bar i");
        await preloadColors(site, turns, (done, total) => (bar.style.width = `${(done / total) * 100}%`));
        colorsReady.add(site);
    }
    return location.hash === here;
}

/**
 * @param {Object} [known] - What the server said last time, to redraw for a pick without asking again.
 */
async function renderColorShop(known) {
    chrome({ title: "Color Shop", back: () => (history.length > 1 ? history.back() : (location.hash = "#/")) });
    const formhire = document.documentElement.dataset.site === "formhire";
    const site = formhire ? "formhire" : "fbay";
    const q = formhire ? "?site=formhire" : "";
    const mascotName = formhire ? "Gigi" : "Market";
    const { shop, earned } = known || (await Promise.all([api("GET", `/colors${q}`), state.user ? api("GET", "/achievements").catch(() => null) : null]).then(([shop, earned]) => ({ shop, earned })));
    const list = (kind) => shop[kind];
    if (!colorPick.id) Object.assign(colorPick, { kind: "mascot", id: shop.wearing.mascot });
    const kind = colorPick.kind;
    const picked = list(kind).find((c) => c.id === colorPick.id) || list(kind)[0];
    // The color wheel's hue: what's being picked now, or else what they last wore from it.
    const wornHue = kind === "mascot" ? shop.wearing.mascotHue : shop.wearing.customAccent;
    colorPick.hue ??= {};
    colorPick.hue[kind] ??= wornHue;
    const hue = colorPick.hue[kind];
    const isWheel = picked.id === "custom";
    const turnOf = (c) => (c.id === "custom" ? shop.wearing.mascotHue - 270 : c.turn);
    if (!known && !(await loadColorShop(site, list("mascot").map(turnOf)))) return;
    const wearing = (k, c) => shop.wearing[k] === c.id && (c.id !== "custom" || (k === "mascot" ? shop.wearing.mascotHue : shop.wearing.customAccent) === (colorPick.hue[k] ?? -1));
    const wearingCard = (k, id) => shop.wearing[k] === id;
    const priceTag = (k, c) =>
        wearingCard(k, c.id)
            ? `<span class="color-tag wearing">Wearing</span>`
            : c.owned
              ? `<span class="color-tag owned">Owned</span>`
              : c.unlock
                ? `<span class="color-tag locked">${icon("lock", { size: 13 })} Achievement</span>`
                : `<span class="color-tag">${pogs(c.price)}</span>`;
    const card = (k, c) => `<button class="color-card${kind === k && picked.id === c.id ? " picked" : ""}${c.tier === "animated" ? " animated" : ""}" type="button" data-kind="${k}" data-id="${c.id}" aria-pressed="${kind === k && picked.id === c.id}">
            ${c.tier === "animated" ? `<span class="color-card-badge">Animated</span>` : ""}
            ${k === "mascot" ? `<span class="color-card-market" data-turn="${turnOf(c)}"></span>` : `<span class="color-card-accent" style="--sw:${c.id === "custom" ? `oklch(0.62 0.19 ${shop.wearing.customAccent})` : c.swatch}"><i></i><b>Buy It Now</b></span>`}
            <span class="color-card-name">${esc(c.id === "custom" ? "Color Wheel" : c.label)}</span>
            ${priceTag(k, c)}
        </button>`;

    // What the big button does for the picked color.
    const pickedWorn = wearing(kind, picked);
    const action = !state.user
        ? `<a class="btn primary" href="#/login?next=${encodeURIComponent(formhire ? "#/formhire/colors" : "#/colors")}">${picked.unlock ? "Sign in to earn this color" : "Sign in to buy colors"}</a>`
        : pickedWorn
          ? `<button class="btn" disabled>You're wearing ${isWheel ? "this color" : esc(picked.label)}</button>`
          : picked.owned
            ? `<button class="btn primary" id="color-wear">${isWheel ? "Wear this color" : `Wear ${esc(picked.label)}`}</button>`
            : picked.unlock
              ? `<button class="btn" disabled>${icon("lock", { size: 16 })} Not for sale</button>`
              : `<button class="btn primary" id="color-buy">${isWheel ? `Buy the Color Wheel for ${pogs(picked.price)}` : `Buy for ${pogs(picked.price)}`}</button>`;
    const unlockNote = picked.unlock && !picked.owned ? `<p class="color-unlock-note">${icon("star", { size: 16 })} Unlocked by the <b>${esc(picked.unlock.label)}</b> achievement: ${esc(picked.unlock.text)}</p>` : "";
    const about = isWheel
        ? `Spin the wheel to pick any color you like. Buy it once for ${pogs(picked.price)}, then change it as often as you want, for free.`
        : picked.tier === "animated"
          ? kind === "mascot"
              ? `${mascotName} keeps moving through these colors, everywhere on ${formhire ? "Formhire" : "Fbay"}.`
              : `Buttons, tiles and borders keep gliding through these colors on ${formhire ? "Formhire" : "Fbay"}.`
          : kind === "mascot"
            ? formhire
                ? "Gigi wears this color everywhere on Formhire: in the corner and on pop-ups."
                : "Market wears this color everywhere on Fbay: in the corner, on pop-ups, and on the tab."
            : `Buttons, tiles, borders${formhire ? "" : " and the logo"} all change to this color on ${formhire ? "Formhire" : "Fbay"}. Dark mode changes too.`;
    const wheel = isWheel
        ? `<div class="hue-wheel" id="hue-wheel" data-kind="${kind}" role="slider" tabindex="0" aria-label="Color" aria-valuemin="0" aria-valuemax="359" aria-valuenow="${hue}" style="--hue:${hue}">
                <i class="hue-wheel-knob"></i>
            </div>`
        : "";

    // Saved color wheel hues: click one to pick it again, x to remove it, + to save the one picked.
    const savedHues = shop.saved?.[kind] || [];
    const hueCss = (h) => (kind === "mascot" ? `hsl(${h} 80% 60%)` : `oklch(0.62 0.19 ${h})`);
    const savedHTML =
        isWheel && picked.owned && state.user
            ? `<div class="saved-hues" aria-label="Saved colors">
                <span class="saved-hues-label">Saved colors</span>
                ${savedHues
                    .map(
                        (h) => `<span class="saved-hue${h === hue ? " on" : ""}"><button type="button" class="saved-hue-pick" data-hue="${h}" style="--c:${hueCss(h)}" aria-label="Pick saved color ${h}"></button><button type="button" class="saved-hue-x" data-forget="${h}" aria-label="Remove saved color ${h}">${icon("close", { size: 12 })}</button></span>`
                    )
                    .join("")}
                ${savedHues.includes(hue) || savedHues.length >= (shop.maxSaved || 12) ? "" : `<button type="button" class="saved-hue-add" id="save-hue" style="--c:${hueCss(hue)}" title="Save this color">+</button>`}
            </div>`
            : "";

    // Each tier gets its own section, with what it costs.
    const range = (cs) => {
        const ps = cs.map((c) => c.price);
        const [lo, hi] = [Math.min(...ps), Math.max(...ps)];
        return lo === hi ? pogs(lo) : `${fmt(lo)} to ${pogs(hi)}`;
    };
    const TIER_INFO = {
        free: ["Free", () => ""],
        custom: ["Any Color", (cs) => `${pogs(cs[0].price)}, once`],
        special: ["Special", range],
        animated: ["Animated", range],
        legendary: ["Legendary", range],
        achievement: ["Achievements", () => "Earn them, can't be bought"],
    };
    const sections = shop.tiers
        .map((tier) => {
            const cs = list(kind).filter((c) => c.tier === tier);
            if (!cs.length) return "";
            const [title, cost] = TIER_INFO[tier];
            return `<section class="color-tier color-tier-${tier}">
                <div class="section-title">${title} <span class="color-tier-price">${cost(cs)}</span></div>
                <div class="color-grid">${cs.map((c) => card(kind, c)).join("")}</div>
            </section>`;
        })
        .join("");

    // Each achievement with progress, and a swatch of the color it unlocks.
    const swatchOf = (r) => list(r.kind).find((c) => c.id === r.color);
    const achievementsHTML = earned
        ? `<div class="section-title">Your Achievements</div>
        <div class="achievement-list">${earned.achievements
            .map((a) => {
                const c = a.reward && swatchOf(a.reward);
                // Only the ones that unlock a color can be clicked, to show it.
                const tag = a.reward ? `button type="button" data-kind="${a.reward.kind}" data-id="${a.reward.color}"` : "div";
                return `<${tag} class="panel achievement${a.earned ? " earned" : ""}">
                <span class="achievement-badge">${icon(a.earned ? "star" : "starOutline", { size: 26 })}</span>
                <span class="achievement-body"><b>${esc(a.label)}</b><span class="muted">${esc(a.text)}</span>
                    <span class="achievement-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${a.goal}" aria-valuenow="${a.progress}"><i style="width:${Math.round((a.progress / a.goal) * 100)}%"></i></span>
                    <small class="muted">${a.earned ? "Earned" : `${a.progress} of ${a.goal}`}</small></span>
                ${c ? `<span class="achievement-reward" title="Unlocks ${esc(c.label)}"><i style="background:${c.swatch}"></i><small>${esc(c.label)}${a.reward.kind === "accent" ? " accent" : ""}</small></span>` : ""}
            </${a.reward ? "button" : "div"}>`;
            })
            .join("")}</div>`
        : "";

    const stageColor = kind === "accent" ? (isWheel ? `oklch(0.62 0.19 ${hue})` : picked.swatch.startsWith("#") ? picked.swatch : "") : "";
    const page = document.createElement("div");
    page.innerHTML = `<div class="color-shop" data-kind="${kind}">
        <div class="color-tabs" role="tablist">
            <button type="button" role="tab" class="color-tab${kind === "mascot" ? " on" : ""}" data-tab="mascot" aria-selected="${kind === "mascot"}">${esc(mascotName)}'s Colors</button>
            <button type="button" role="tab" class="color-tab${kind === "accent" ? " on" : ""}" data-tab="accent" aria-selected="${kind === "accent"}">Accent Colors</button>
        </div>
        <div class="panel color-stage${isWheel ? " with-wheel" : ""}">
            <div class="color-stage-market" id="color-stage-market"${stageColor ? ` style="--stage:${stageColor}"` : ""}></div>
            <div class="color-stage-info">
                <div class="muted">${kind === "mascot" ? `${mascotName} in` : "Accent color"}</div>
                <h2>${esc(isWheel ? "Color Wheel" : picked.label)}${picked.tier === "animated" ? ` <span class="color-card-badge inline">Animated</span>` : ""}</h2>
                <p class="muted">${about}</p>
                <div class="row">${action}</div>
                ${savedHTML}
                ${unlockNote}
                ${state.user ? `<p class="muted color-stage-note">Colors you buy are yours to keep at both Fbay and Formhire, and switching between them is free. Each site has its own colors on.${picked.price && !picked.owned && !picked.unlock ? " Digipogs go to the Fbay pool." : ""}</p>` : ""}
            </div>
            ${wheel}
        </div>
        <div class="color-tiers">${sections}</div>
        ${achievementsHTML}
    </div>`;
    // Picking a color only changes the top of the page and which card is lit: the cards and their
    // mascots stay as they are.
    const old = view.querySelector(`.color-shop[data-kind="${kind}"]`);
    if (known && old) {
        old.querySelector(".color-stage").replaceWith(page.querySelector(".color-stage"));
        old.querySelectorAll(".color-card").forEach((card) => {
            const on = card.dataset.id === picked.id;
            card.classList.toggle("picked", on);
            card.setAttribute("aria-pressed", String(on));
        });
    } else view.replaceChildren(...page.children);

    // The mascot on the stage, in the picked color (or the worn one while looking at accents).
    const wornMascot = list("mascot").find((c) => c.id === shop.wearing.mascot);
    const stageTurn = kind === "mascot" ? (isWheel ? hue - 270 : picked.turn) : turnOf(wornMascot);
    const star = new MascotRig({ size: 150, move: "idle", turn: stageTurn });
    $("#color-stage-market").appendChild(star.el);
    star.el.addEventListener("click", () => {
        star.move("hop", { quiet: true });
        star.talk();
    });
    view.querySelectorAll(".color-card-market:empty").forEach((slot) => {
        const turn = /^-?\d+$/.test(slot.dataset.turn) ? Number(slot.dataset.turn) : slot.dataset.turn;
        slot.appendChild(new MascotRig({ size: 58, move: "idle", turn }).el);
    });
    const refocus = (focus) => focus && view.querySelector(focus)?.focus({ preventScroll: true });
    /** Draw again for a new pick, or (reload) once something changed on the server. */
    const rerender = (focus) => renderColorShop({ shop, earned }).then(() => refocus(focus));
    const reload = () => renderColorShop();
    view.querySelectorAll(".color-tab").forEach((tab) => {
        tab.onclick = () => {
            const k = tab.dataset.tab;
            Object.assign(colorPick, { kind: k, id: shop.wearing[k] });
            sfx.play("select");
            rerender(`.color-tab[data-tab="${k}"]`);
        };
    });
    view.querySelectorAll(".color-card, button.achievement").forEach((btn) => {
        btn.onclick = () => {
            Object.assign(colorPick, { kind: btn.dataset.kind, id: btn.dataset.id });
            sfx.play("select");
            rerender(`.color-card[data-kind="${btn.dataset.kind}"][data-id="${btn.dataset.id}"]`);
            if (btn.classList.contains("achievement") || btn.dataset.id === "custom") window.scrollTo({ top: 0, behavior: "smooth" });
        };
    });

    // The color wheel: drag round it (or use the arrow keys) to pick a hue. The knob and the
    // preview follow straight away; the mascot is recolored when you let go.
    const wheelEl = $("#hue-wheel");
    if (wheelEl) {
        let dragging = false;
        const show = (h) => {
            colorPick.hue[kind] = h;
            wheelEl.style.setProperty("--hue", h);
            wheelEl.setAttribute("aria-valuenow", h);
            if (kind === "accent") $("#color-stage-market").style.setProperty("--stage", `oklch(0.62 0.19 ${h})`);
        };
        // Draw the page again for the new hue: the mascot in it, and the right button.
        const settle = () => rerender("#hue-wheel");
        const hueAt = (e) => {
            const r = wheelEl.getBoundingClientRect();
            const dx = e.clientX - (r.left + r.width / 2);
            const dy = e.clientY - (r.top + r.height / 2);
            return Math.round(((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360);
        };
        wheelEl.addEventListener("pointerdown", (e) => {
            dragging = true;
            wheelEl.setPointerCapture(e.pointerId);
            show(hueAt(e));
        });
        wheelEl.addEventListener("pointermove", (e) => dragging && show(hueAt(e)));
        wheelEl.addEventListener("pointerup", () => {
            if (!dragging) return;
            dragging = false;
            sfx.play("select");
            settle();
        });
        wheelEl.addEventListener("keydown", (e) => {
            const step = { ArrowRight: 5, ArrowUp: 5, ArrowLeft: -5, ArrowDown: -5 }[e.key];
            if (!step) return;
            e.preventDefault();
            show((colorPick.hue[kind] + step + 360) % 360);
            clearTimeout(wheelEl._settle);
            wheelEl._settle = setTimeout(settle, 350);
        });
    }

    // Saved colors.
    view.querySelectorAll(".saved-hue-pick").forEach((b) => {
        b.onclick = () => {
            colorPick.hue[kind] = Number(b.dataset.hue);
            sfx.play("select");
            rerender("#hue-wheel");
        };
    });
    view.querySelectorAll(".saved-hue-x").forEach((b) => {
        b.onclick = async () => {
            try {
                await api("DELETE", `/colors/${kind}/saved/${b.dataset.forget}${q}`);
                reload();
            } catch (err) {
                errorDialog(err);
            }
        };
    });
    $("#save-hue") &&
        ($("#save-hue").onclick = async () => {
            try {
                await api("POST", `/colors/${kind}/saved${q}`, { hue: colorPick.hue[kind] });
                sfx.play("success");
                reload();
            } catch (err) {
                errorDialog(err);
            }
        });

    const put = (result) => {
        applyColors(result.wearing, site);
        renderColorShop().then(() => mascotReact("bought"));
    };
    const body = () => (isWheel ? { hue: colorPick.hue[kind] } : {});
    $("#color-wear") &&
        ($("#color-wear").onclick = async () => {
            try {
                put(await api("POST", `/colors/${kind}/${picked.id}/wear${q}`, body()));
                sfx.play("success");
            } catch (err) {
                errorDialog(err);
            }
        });
    $("#color-buy") &&
        ($("#color-buy").onclick = async () => {
            const what = isWheel ? "the Color Wheel" : esc(picked.label);
            const result = await secureAction({
                confirmTitle: `Buy ${isWheel ? "the Color Wheel" : picked.label}?`,
                confirmBody: isWheel
                    ? `<p>Buy <b>the Color Wheel</b> for ${kind === "mascot" ? mascotName : "the accent color"} for <b>${pogs(picked.price)}</b>. You can pick any color on it, as often as you like, at both Fbay and Formhire. The color you picked goes on now.</p>`
                    : `<p>${kind === "mascot" ? `${mascotName} will be <b>${what}</b>` : `${formhire ? "Formhire" : "Fbay"}'s accent color will be <b>${what}</b>`} for <b>${pogs(picked.price)}</b>. You keep it for good, at both Fbay and Formhire, and can switch back any time.</p>`,
                pinText: `Enter your Formbar PIN to pay ${pogs(picked.price)}.`,
                waitTitle: "Buying...",
                run: (pin) => api("POST", `/colors/${kind}/${picked.id}/buy${q}`, { pin, ...body() }),
                doneTitle: "It's yours!",
                doneText: `${what} is on now.`,
            });
            if (result) put(result);
        });
}

/** A number on the admin overview that opens its list. */
const adminStatLink = (label, value, href, note = "Right now") => `<a class="panel admin-stat" href="${href}"><span>${label}</span><b>${adminNumber(value)}</b><small>${note}</small></a>`;

async function renderAdminDashboard() {
    if (!requireLogin()) return;
    chrome({ title: "Admin Panel", back: null, right: ANNOUNCE_BUTTON });
    if (!state.user?.admin) {
        view.innerHTML = `<div class="empty"><span class="ico">${icon("warning", { size: 44 })}</span>This Formbar account is not authorized to open the admin panel.</div>`;
        return;
    }

    state.adminRange ||= 30;
    state.adminMetrics ||= ["newListings", "sales", "volume"];
    state.adminBarStyle ||= "rounded";
    state.adminPage ||= 1;
    const [summary, overview, reports, appeals, formhireStats] = await Promise.all([
        api("GET", `/admin/summary?range=${state.adminRange}`),
        api("GET", "/admin/overview"),
        api("GET", "/admin/reports"),
        api("GET", "/admin/appeals"),
        formhireAdminStats(),
    ]);
    const totals = overview.stats;
    const stat = (label, n) => `<article class="panel admin-stat"><span>${label}</span><b>${adminNumber(n)}</b><small>All time</small></article>`;
    const enabledMetrics = state.adminMetrics.filter((metric) => Object.hasOwn(ADMIN_METRICS, metric));
    const estimates = summary.estimates;

    view.innerHTML = adminShell("overview", `<div class="admin-page">
        <div class="admin-intro"><div><div class="muted">Fbay and Formhire operations</div><h2>Overview</h2><p class="muted">Live numbers for both sites. Tap reports, appeals or a Formhire number to open its list.</p></div><span class="type-chip status">Admin · #${state.user.id}</span></div>
        <div class="admin-controls panel">
            <label>Time range<select class="field" id="admin-range"><option value="7" ${summary.range === 7 ? "selected" : ""}>Last 7 days</option><option value="30" ${summary.range === 30 ? "selected" : ""}>Last 30 days</option><option value="90" ${summary.range === 90 ? "selected" : ""}>Last 90 days</option><option value="365" ${summary.range === 365 ? "selected" : ""}>Last 365 days</option></select></label>
            <label>Bar appearance<select class="field" id="admin-bar-style"><option value="rounded" ${state.adminBarStyle === "rounded" ? "selected" : ""}>Rounded</option><option value="square" ${state.adminBarStyle === "square" ? "selected" : ""}>Square</option><option value="outline" ${state.adminBarStyle === "outline" ? "selected" : ""}>Outlined</option></select></label>
        </div>

        <div class="admin-stat-grid">
            ${adminStatLink("Open reports", reports.open, "#/admin/reports")}
            ${adminStatLink("Open appeals", appeals.open, "#/admin/appeals")}
        </div>

        <div class="section-title">Fbay</div>
        <div class="admin-stat-grid">
            <article class="panel admin-stat"><span>Fbay users</span><b>${adminNumber(summary.totals.users)}</b><small>Seen in the marketplace</small></article>
            <article class="panel admin-stat"><span>Active listings</span><b>${adminNumber(summary.totals.activeListings)}</b><small>${adminNumber(summary.totals.auctions)} active auctions</small></article>
            <article class="panel admin-stat"><span>Completed sales</span><b>${adminNumber(summary.period.sales)}</b><small>Selected period</small></article>
            <article class="panel admin-stat"><span>Sales volume</span><b>${adminNumber(summary.period.volume)}</b><small>Digipogs · selected period</small></article>
            <article class="panel admin-stat"><span>Bids placed</span><b>${adminNumber(summary.period.bids)}</b><small>${adminNumber(summary.period.offers)} submitted offers</small></article>
        </div>

        <div class="admin-stat-grid">
            ${stat("Waiting for payment", totals.awaitingPayment)}
            ${stat("Banned users", totals.banned)}
            ${stat("Sales tax to pool", totals.taxCollected)}
            ${stat("Added by admins", totals.poolDeposits)}
            ${totals.taxFailed ? stat("Sales tax that failed", totals.taxFailed) : ""}
            ${totals.failedDeliveries ? stat("Failed deliveries", totals.failedDeliveries) : ""}
        </div>

        <div class="section-title">Formhire</div>
        ${formhireStats}

        <section class="panel admin-section">
            <div class="admin-section-head"><div><h3>Fbay activity</h3><p class="muted">Choose the statistics and date range shown in the chart.</p></div></div>
            <div class="admin-metric-options">${Object.entries(ADMIN_METRICS).map(([key, label]) => `<label><input type="checkbox" data-admin-metric="${key}" ${enabledMetrics.includes(key) ? "checked" : ""}> ${label}</label>`).join("")}</div>
            <div id="admin-charts">${enabledMetrics.length ? adminChartMarkup(summary, enabledMetrics, state.adminBarStyle) : `<div class="empty admin-empty">Select at least one statistic to display.</div>`}</div>
        </section>

        <div class="admin-two-column">
            <section class="panel admin-section">
                <div class="admin-section-head"><div><h3>Top spenders</h3><p class="muted">Ranked by digipogs spent on completed deals in this period.</p></div></div>
                ${adminSpendersMarkup(summary.topSpenders)}
            </section>
            <section class="panel admin-section">
                <div class="admin-section-head"><div><h3>Activity estimates</h3><p class="muted">A simple pace projection based on the selected period, not a guarantee.</p></div></div>
                <div class="admin-estimates">
                    <div><span>Average daily volume</span><b>${adminNumber(estimates.dailyAverageVolume)} pogs</b></div>
                    <div><span>30-day volume at this pace</span><b>${adminNumber(estimates.projected30DayVolume)} pogs</b></div>
                    <div><span>Average daily sales</span><b>${Number(estimates.dailyAverageSales).toLocaleString()}</b></div>
                    <div><span>30-day sales at this pace</span><b>${adminNumber(estimates.projected30DaySales)}</b></div>
                </div>
            </section>
        </div>

        <section class="panel admin-section admin-pool-panel">
            <div class="admin-section-head"><div><h3>Contribute to the Digipog Pool</h3><p class="muted">Send digipogs from your own Formbar balance directly to pool #${Number(state.config.taxPoolId) || 77}.</p></div></div>
            <form id="admin-pool-form" class="admin-pool-form">
                <label>Amount<input class="field" id="admin-pool-amount" type="number" min="1" max="1000000" step="1" placeholder="Amount of Digipogs" required></label>
                <button class="btn primary" type="submit">Contribute Digipogs</button>
            </form>
            <p class="muted admin-note">Your Formbar PIN is requested securely at confirmation and sent only to Formbar for this transfer.</p>
        </section>

        <section class="panel admin-section">
            <div class="admin-section-head"><div><h3>Activity log</h3><p class="muted">Search marketplace activity and administrative actions.</p></div></div>
            <form id="admin-log-search" class="admin-log-search"><input class="field" id="admin-log-query" type="search" maxlength="100" placeholder="Search actor, action, listing ID..." value="${esc(state.adminQuery || "")}"><button class="btn" type="submit">Search</button></form>
            <div id="admin-activity-results"><div class="muted">Loading activity...</div></div>
        </section>
    </div>`);

    $("#admin-range").onchange = async (event) => {
        state.adminRange = Number(event.target.value);
        await renderAdminDashboard().catch((err) => errorDialog(err));
    };
    $("#admin-bar-style").onchange = (event) => {
        state.adminBarStyle = event.target.value;
        const currentMetrics = state.adminMetrics.filter((metric) => Object.hasOwn(ADMIN_METRICS, metric));
        $("#admin-charts").innerHTML = currentMetrics.length ? adminChartMarkup(summary, currentMetrics, state.adminBarStyle) : `<div class="empty admin-empty">Select at least one statistic to display.</div>`;
    };
    view.querySelectorAll("[data-admin-metric]").forEach((input) => {
        input.onchange = () => {
            state.adminMetrics = [...view.querySelectorAll("[data-admin-metric]:checked")].map((el) => el.dataset.adminMetric);
            const chartMetrics = state.adminMetrics.filter((metric) => Object.hasOwn(ADMIN_METRICS, metric));
            $("#admin-charts").innerHTML = chartMetrics.length ? adminChartMarkup(summary, chartMetrics, state.adminBarStyle) : `<div class="empty admin-empty">Select at least one statistic to display.</div>`;
        };
    });
    $("#admin-pool-form").onsubmit = async (event) => {
        event.preventDefault();
        const amount = Number($("#admin-pool-amount").value);
        if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1_000_000) return errorDialog("Enter a whole-number amount from 1 to 1,000,000.");
        const result = await secureAction({
            confirmTitle: "Contribute to pool?",
            confirmBody: `<p>Send <b>${adminNumber(amount)} Digipogs</b> from your Formbar balance to pool #${Number(state.config.taxPoolId) || 77}.</p><p class="muted">Formbar's transfer tax may apply.</p>`,
            pinText: "Enter your Formbar PIN to approve this pool contribution.",
            waitTitle: "Sending Digipogs...",
            run: (pin) => api("POST", "/admin/pool/contribute", { amount, pin }),
            doneTitle: "Contribution sent",
            doneText: (data) => `${adminNumber(data.amount)} Digipogs sent to pool #${data.poolId}.`,
        });
        if (result) {
            $("#admin-pool-amount").value = "";
            loadAdminActivity().catch((err) => errorDialog(err));
        }
    };
    $("#admin-log-search").onsubmit = (event) => {
        event.preventDefault();
        state.adminQuery = $("#admin-log-query").value.trim();
        state.adminPage = 1;
        loadAdminActivity().catch((err) => errorDialog(err));
    };
    await loadAdminActivity();
}

async function renderLogin(params) {
    if (state.user) return (location.hash = params.get("next") || "#/");
    chrome({ title: "Sign In", back: null });
    const message = params.get("error");
    const enabled = Boolean(state.config?.formbarLoginEnabled);
    view.innerHTML = `<div class="login">
        <div class="hero"><img class="logo" src="/img/fbay-logo.svg" alt="fbay">${mascotHTML({ size: 110, move: "wave", className: "mascot" })}</div>
        <h2 style="font-weight:500">Sign in with Formbar</h2>
        <p class="muted">Continue to Formbar's official Release Candidate sign-in page. Fbay never asks for or receives your Formbar password.</p>
        ${message ? `<div class="panel login-message" role="alert">${esc(message)}</div>` : ""}
        ${params.get("appeal") === "fbay" ? `<div class="login-appeal" id="login-appeal"></div>` : ""}
        <div class="stack" style="max-width:420px;margin:18px auto 0">
            <button class="btn primary big" id="formbar-login-btn" type="button" ${enabled ? "" : "disabled"} data-sfx="select">Continue to Formbar</button>
            ${enabled ? "" : `<p class="muted login-setup-note">Formbar sign-in has not been configured by the Fbay administrator yet.</p>`}
            <p class="muted login-footnote">Your Formbar session is exchanged securely on the Fbay server. Your access tokens are never sent to browser JavaScript.</p>
        </div>
    </div>`;
    // Banned: signing in just proved who they are, so they can appeal from here (lib/appeals.js).
    if ($("#login-appeal")) appealBox($("#login-appeal"), "fbay", api);
    const button = $("#formbar-login-btn");
    if (enabled) button.onclick = () => {
        const next = params.get("next") || "#/";
        window.location.assign(`/api/auth/formbar/start?next=${encodeURIComponent(next)}`);
    };
}

async function signOut() {
    if (!(await confirm("Sign out?", "<p>You can sign back in any time.</p>"))) return;
    await api("POST", "/logout");
    localStorage.removeItem(SIGNED_IN_KEY);
    state.user = null;
    sfx.play("homeClose");
    connectStream();
    location.hash = "#/login";
}

/* Admin tools: listings, users, refunds (adminFormbarIds in config.js) */

const ANNOUNCE_BUTTON = `<button class="btn" id="admin-run-btn">Do the Thing</button><button class="btn" id="admin-banner-btn">Scrolling Banner</button><button class="btn primary" id="admin-announce-btn">${icon("speaker", { size: 20 })} Send Announcement</button>`;

const ADMIN_STATUSES = { "": "Any status", active: "Active", awaiting_payment: "Awaiting payment", sold: "Sold", traded: "Traded", refunded: "Refunded", removed: "Removed", canceled: "Canceled", ended: "Ended", unpaid: "Unpaid" };
const ADMIN_ACTION_LABELS = { pool_deposit: "Added to pool", remove_listing: "Removed listing", refund: "Refunded", ban: "Banned", unban: "Unbanned", auto_ban: "Banned for not paying", formhire_ban: "Banned from Formhire", formhire_unban: "Unbanned from Formhire", formhire_auto_ban: "Banned from Formhire for not paying", formhire_remove_service: "Removed Formhire service", formhire_cancel_order: "Cancelled Formhire order", formhire_close_request: "Closed Formhire request", formhire_remove_file: "Removed Formhire picture", announce: "Announcement", banner: "Put up banner", end_banner: "Took down banner", run: "Did the Thing", decline_refund: "Declined refund", restart_hunt: "Restarted code hunt", approve_ad: "Approved ad", decline_ad: "Declined ad", stop_ad: "Stopped ad" };

/**
 * Digipogs to send so the recipient gets `amount` after Formbar's 10% transfer tax (same as the server).
 * @param {number} amount
 * @returns {number}
 */
function grossUp(amount) {
    let send = Math.ceil((amount * 10) / 9);
    while (Math.floor((send * 9) / 10) < amount) send += 1;
    return send;
}

/**
 * A dialog with form fields. Resolves with {name: value} for every [name] field, or null if cancelled.
 * @param {Object} opts
 * @param {string} opts.title
 * @param {string} opts.body - HTML with named inputs.
 * @param {string} opts.ok
 * @param {boolean} [opts.danger]
 * @param {(values: Object, root: HTMLElement) => void} [opts.onChange]
 * @returns {Promise<Object|null>}
 */
async function formDialog({ title, body, ok, danger = false, onChange }) {
    const values = {};
    const result = await dialog({
        title,
        left: true,
        body: `<div class="admin-form">${body}</div>`,
        actions: [{ label: "Cancel", value: false }, { label: ok, value: true, primary: !danger, danger }],
        onMount(root) {
            const read = () => {
                root.querySelectorAll("[name]").forEach((el) => {
                    if (el.type === "radio") {
                        if (el.checked) values[el.name] = el.value;
                    } else values[el.name] = el.value;
                });
                onChange?.(values, root);
            };
            root.addEventListener("input", read);
            root.addEventListener("change", read);
            read();
        },
    });
    return result ? values : null;
}

/** Ask for a reason and remove a listing. */
async function adminRemoveFlow(l, after) {
    const values = await formDialog({
        title: "Remove this listing?",
        body: `<p><b>${esc(l.title)}</b> by ${esc(l.seller.displayName)}. The item goes back to the seller${l.status === "awaiting_payment" ? " and the buyer no longer has to pay" : ""}. Any offered items go back to their owners.</p>
            <label>Reason (shown to the seller)<input class="field" name="reason" maxlength="200" placeholder="e.g. Not allowed on Fbay"></label>`,
        ok: "Remove Listing",
        danger: true,
    });
    if (!values) return;
    try {
        await api("POST", `/admin/listings/${l.id}/remove`, { reason: values.reason });
        sfx.play("reverb");
        toast("Listing removed", `${l.title} is on its way back to ${l.seller.displayName}.`, { sound: false });
        after?.();
    } catch (err) {
        errorDialog(err);
    }
}

/** Buyers: ask the Fbay admins for their digipogs back. */
async function refundRequestFlow(l, after) {
    const values = await formDialog({
        title: "Refund Request",
        body: `<p style="margin-top:0">You paid <b>${pogs(l.finalPrice)}</b> for <b>${esc(l.title)}</b>. Tell the Fbay admins why you want your digipogs back. You can only ask once for each purchase.</p>
            <label>Why do you want a refund?<textarea class="field" name="reason" maxlength="500" rows="5" placeholder="e.g. The item never arrived in my inventory."></textarea></label>
            <p class="muted" id="refund-reason-count" style="margin-bottom:0">0 / 500</p>`,
        ok: "Send Request",
        onChange: (v, root) => (root.querySelector("#refund-reason-count").textContent = `${(v.reason || "").length} / 500`),
    });
    if (!values) return;
    const reason = String(values.reason || "").trim();
    if (!reason) return errorDialog("Tell the admins why you want a refund.");
    try {
        await api("POST", `/listings/${l.id}/refund-request`, { reason });
        toast("Refund request sent", "An Fbay admin will look at it. You'll get a notification when they do.", { sound: false });
        after?.();
    } catch (err) {
        errorDialog(err);
    }
}

/** Admins: say no to a refund request, with an optional reason for the buyer. */
async function adminDeclineRefundFlow(r, after) {
    const values = await formDialog({
        title: "Decline this refund request?",
        body: `<p style="margin-top:0">${esc(r.listing.winner.displayName)} won't get a refund for <b>${esc(r.listing.title)}</b>, and can't ask again.</p>
            <label>Reason (shown to the buyer)<input class="field" name="response" maxlength="200" placeholder="Optional"></label>`,
        ok: "Decline",
        danger: true,
    });
    if (!values) return;
    try {
        await api("POST", `/admin/refund-requests/${r.id}/decline`, { response: values.response });
        toast("Refund request declined", `${r.listing.winner.displayName} has been told.`, { sound: false });
        after?.();
    } catch (err) {
        errorDialog(err);
    }
}

/** Refund the buyer of a sale, from the admin's own account or the tax pool. */
async function adminRefundFlow(l, after) {
    const poolId = state.config.taxPoolId;
    const costLine = (v) => {
        const amount = Number(v.amount);
        if (!Number.isInteger(amount) || amount < 1) return "Enter a whole number of digipogs.";
        return `Sends <b>${fmt(grossUp(amount))}</b> digipogs from ${v.source === "pool" ? `pool #${poolId}` : "your account"} so ${esc(l.winner.displayName)} gets <b>${fmt(amount)}</b> after Formbar's 10% transfer tax.`;
    };
    const values = await formDialog({
        title: "Refund this sale",
        body: `<p><b>${esc(l.title)}</b>: ${esc(l.winner.displayName)} paid <b>${pogs(l.finalPrice)}</b> to ${esc(l.seller.displayName)}.</p>
            <p class="muted">Fbay never holds digipogs, so the refund is paid by you or by the tax pool. The item is not taken back.</p>
            <label>Amount the buyer gets back<input class="field" name="amount" type="number" min="1" max="${l.finalPrice}" step="1" value="${l.finalPrice}"></label>
            <div><b>Pay the refund from</b></div>
            <label class="choice"><input type="radio" name="source" value="self" checked> My Formbar account (my PIN)</label>
            ${poolId ? `<label class="choice"><input type="radio" name="source" value="pool"> Tax pool #${poolId} (the pool's PIN)</label>` : ""}
            <label>Reason (shown to the buyer and seller)<input class="field" name="reason" maxlength="200" placeholder="Optional"></label>
            <p id="refund-cost"></p>`,
        ok: "Continue",
        onChange: (v, root) => (root.querySelector("#refund-cost").innerHTML = costLine(v)),
    });
    if (!values) return;
    const amount = Number(values.amount);
    if (!Number.isInteger(amount) || amount < 1 || amount > l.finalPrice) return errorDialog(`Enter a refund from 1 to ${l.finalPrice} digipogs.`);
    const fromPool = values.source === "pool";
    const result = await secureAction({
        confirmTitle: "Send this refund?",
        confirmBody: `<p>${costLine(values)}</p>`,
        pinText: fromPool ? `Enter the PIN for pool #${poolId}.` : "Enter your Formbar PIN to pay the refund.",
        waitTitle: "Sending refund...",
        run: (pin) => api("POST", `/admin/listings/${l.id}/refund`, { amount, source: values.source, reason: values.reason, pin }),
        doneTitle: "Refund sent",
        doneText: `${esc(l.winner.displayName)} got ${pogs(amount)} back.`,
        doneSound: "reverb",
    });
    if (result) after?.();
}

/**
 * The admin panel's (Backup & Restore tab) panel for the hidden code hunt: who found it, and a
 * way to start it over.
 * @param {{round: string, found: {at: string, by: number|null, byName?: string}|null}} hunt
 */
function codeHuntPanel(hunt) {
    if (!hunt) return "";
    const status = hunt.found
        ? `Found ${ago(hunt.found.at)}${hunt.found.byName ? ` by <b>${esc(hunt.found.byName)}</b>` : ""}. The hunt is over until it's restarted.`
        : "Not found yet. The hunt is on.";
    return `<div class="panel code-hunt-admin"><div class="row" style="justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px">
        <div><h3 style="margin:0 0 4px">Code hunt</h3><div class="muted">${status} Round ${esc(hunt.round)}.</div></div>
        <button class="btn" id="code-hunt-restart">Restart the Hunt</button>
    </div></div>`;
}

/** Admins: start the code hunt over for everyone. */
async function restartCodeHuntFlow() {
    const sure = await confirm(
        "Restart the code hunt?",
        "<p>Everyone gets their five tries back and the code can be found again. People have to catch the runner again (Do the Thing) to see the code box.</p>",
        "Restart",
        "Cancel"
    );
    if (!sure) return;
    try {
        await api("POST", "/admin/code-hunt/restart");
        toast("Code hunt restarted", "It can be found again.", { sound: false });
        render();
    } catch (err) {
        errorDialog(err);
    }
}

/** Ban a user by ID. */
const BAN_LENGTHS = { 1: "1 hour", 24: "1 day", 72: "3 days", 168: "1 week", 720: "30 days", 0: "Permanent (until unbanned)" };

/**
 * Ban someone from both sites, or from Formhire only.
 * @param {Object} user - {id, displayName, ban?, formhireBan?}
 * @param {() => void} [after]
 * @param {"fbay"|"formhire"} [from] - What the dialog starts on: Formhire for a report from there.
 */
async function adminBanFlow(user, after, from = user.formhireBan && !user.ban ? "formhire" : "fbay") {
    const now = (site) => {
        const ban = site === "formhire" ? user.formhireBan : user.ban;
        if (!ban) return "";
        if (ban.untilPaid) return "They're already banned from Formhire until they pay what they owe. This replaces it, so paying won't lift it any more.";
        return `They already have ${site === "formhire" ? "a Formhire" : "a"} ban${ban.expiresAt ? ` that ends ${new Date(ban.expiresAt).toLocaleString()}` : " with no end"}. This replaces it.`;
    };
    const about = {
        fbay: "They are signed out and can't use Fbay or Formhire until the ban ends or they're unbanned. Their listings are removed (items go back to them), offers withdrawn, bids dropped and unpaid sales called off. On Formhire their services are paused, orders that haven't been delivered are cancelled and their open requests are closed.",
        formhire: "They can't use Formhire until the ban ends or they're unbanned, but they can still use Fbay and pay what they owe. Their services are paused, orders that haven't been delivered are cancelled and their open requests are closed.",
    };
    const values = await formDialog({
        title: `Ban ${user.displayName}?`,
        body: `<label>Ban from<select class="field" name="site"><option value="fbay">Fbay and Formhire</option><option value="formhire"${from === "formhire" ? " selected" : ""}>Formhire only</option></select></label>
            <p class="muted" id="ban-now"></p>
            <p id="ban-about"></p>
            <label>How long<select class="field" name="hours">${Object.entries(BAN_LENGTHS)
                .sort(([a], [b]) => (Number(a) || Infinity) - (Number(b) || Infinity))
                .map(([h, label]) => `<option value="${h}"${h === "24" ? " selected" : ""}>${label}</option>`)
                .join("")}</select></label>
            <label>Reason (shown to them)<input class="field" name="reason" maxlength="200" placeholder="Optional"></label>`,
        ok: "Ban",
        danger: true,
        onChange: (v, root) => {
            root.querySelector("#ban-now").textContent = now(v.site);
            root.querySelector("#ban-about").textContent = about[v.site];
        },
    });
    if (!values) return;
    const formhire = values.site === "formhire";
    try {
        const r = await api("POST", `/admin/users/${user.id}/${formhire ? "formhire-ban" : "ban"}`, { reason: values.reason, hours: Number(values.hours) || null });
        const until = r.expiresAt ? `until ${new Date(r.expiresAt).toLocaleString()}` : "until unbanned";
        sfx.play("reverb");
        if (formhire) toast("Banned from Formhire", `${user.displayName} is banned from Formhire ${until}.`, { sound: false });
        else toast("User banned", `${user.displayName} is banned ${until}. ${r.removedListings} listing${r.removedListings === 1 ? "" : "s"} removed, ${r.withdrawnOffers} offer${r.withdrawnOffers === 1 ? "" : "s"} withdrawn.`, { sound: false });
        after?.();
    } catch (err) {
        errorDialog(err);
    }
}

async function adminUnbanFlow(user, after) {
    if (!(await confirm(`Unban ${user.displayName}?`, "<p>They will be able to sign in and use Fbay again.</p>", "Unban", "Cancel"))) return;
    try {
        await api("POST", `/admin/users/${user.id}/unban`);
        sfx.play("reverb");
        toast("User unbanned", user.displayName, { sound: false });
        after?.();
    } catch (err) {
        errorDialog(err);
    }
}

/** Lift a Formhire-only ban. */
async function adminFormhireUnbanFlow(user, after) {
    if (!(await confirm(`Unban ${user.displayName} from Formhire?`, "<p>They will be able to use Formhire again.</p>", "Unban", "Cancel"))) return;
    try {
        await api("POST", `/admin/users/${user.id}/formhire-unban`);
        sfx.play("reverb");
        toast("Unbanned from Formhire", user.displayName, { sound: false });
        after?.();
    } catch (err) {
        errorDialog(err);
    }
}

/** Someone's name on the admin panel, linking to their profile on the site it's about. */
const adminUserLink = (u, site) => `<a href="#/${site === "formhire" ? "formhire/" : ""}user/${u.id}"><b>${esc(u.displayName)}</b></a>`;
const SITE_LABELS = { fbay: "Fbay", formhire: "Formhire" };
const siteTag = (site) => `<span class="type-chip">${SITE_LABELS[site]}</span>`;

/** One line about a ban: who gave it, when, until when, and why. */
function banLine(ban, where) {
    return `<div class="muted" style="font-size:13px">Banned from ${where} by ${esc(ban.by.displayName)} ${ago(ban.createdAt)}${ban.untilPaid ? ", until they pay what they owe" : ban.expiresAt ? `, until ${esc(new Date(ban.expiresAt).toLocaleString())}` : ""}${ban.reason ? `: “${esc(ban.reason)}”` : ""}</div>`;
}

/**
 * @param {Object} u - User from /admin/users.
 * @returns {string}
 */
function adminUserRow(u) {
    const tags = [
        u.isAdmin ? `<span class="status-pill admin">admin</span>` : "",
        u.ban ? `<span class="status-pill banned">banned</span>` : "",
        u.formhireBan ? `<span class="status-pill banned">banned from Formhire</span>` : "",
    ].join(" ");
    let action = "";
    if (!(u.isEscrow || u.isProtected || u.id === state.user.id)) {
        if (u.ban) action += `<button class="btn small" data-unban="${u.id}">Unban</button>`;
        if (u.formhireBan) action += `<button class="btn small" data-formhire-unban="${u.id}">${u.ban ? "Unban from Formhire" : "Unban"}</button>`;
        if (!u.ban || u.ban.expiresAt) action += `<button class="btn small danger" data-ban="${u.id}"${u.ban || u.formhireBan ? ` title="Change the ban"` : ""}>${u.ban || u.formhireBan ? "Change Ban" : "Ban"}</button>`;
    }
    return `<tr><td class="muted">#${u.id}</td><td><a href="#/user/${u.id}"><b>${esc(u.displayName)}</b></a> ${tags}
        ${u.ban ? banLine(u.ban, "Fbay and Formhire") : ""}${u.formhireBan ? banLine(u.formhireBan, "Formhire") : ""}</td>
        <td>${u.activeListings ? `${u.activeListings} active` : ""}</td><td class="actions-cell">${action}</td></tr>`;
}

/**
 * The Admins list on the Users tab. Owners (config.js adminFormbarIds) can add an admin by their
 * Formbar ID and remove ones they added; other admins only see the list.
 * @param {Object[]} admins - From /admin/users.
 * @returns {string}
 */
function adminsSection(admins) {
    const owner = Boolean(state.user.owner);
    const rows = admins
        .map((a) => {
            const how = a.owner
                ? `<div class="muted" style="font-size:13px">Owner (listed in config.js)</div>`
                : `<div class="muted" style="font-size:13px">Made an admin by ${esc(a.grantedBy?.displayName || "an owner")} ${a.grantedAt ? ago(a.grantedAt) : ""}</div>`;
            const action = owner && !a.owner ? `<button class="btn small danger" data-remove-admin="${a.id}">Remove Admin</button>` : "";
            return `<tr><td class="muted">#${a.id}</td><td><a href="#/user/${a.id}"><b>${esc(a.displayName)}</b></a> <span class="status-pill admin">${a.owner ? "owner" : "admin"}</span>${how}</td><td></td><td class="actions-cell">${action}</td></tr>`;
        })
        .join("");
    return `<div class="section-title" style="display:flex;align-items:center;gap:12px">Admins ${owner ? `<button class="btn small primary" type="button" id="add-admin">${icon("shield", { size: 18 })} Add Admin by ID</button>` : ""}</div>
        ${owner ? "" : `<p class="muted" style="margin:0 0 8px">Only owners can add or remove admins.</p>`}
        <table class="simple admin-table">${rows}</table>`;
}

function bindAdminsSection(admins, after) {
    $("#add-admin") &&
        ($("#add-admin").onclick = async () => {
            const v = await formDialog({
                title: "Add an admin",
                body: `<p>They can open this admin panel and use every admin tool for Fbay and Formhire: bans, refunds, removing listings, ads, appeals and backups. Only owners can add or remove admins.</p>
                    <label>Formbar user ID<input class="field" name="id" type="number" min="1" step="1" required></label>`,
                ok: "Make Admin",
            });
            if (!v) return;
            const id = Number(v.id);
            if (!Number.isInteger(id) || id < 1) return errorDialog("Enter a Formbar user ID.");
            try {
                const r = await api("POST", "/admin/admins", { id });
                sfx.play("reverb");
                toast("Admin added", `${r.displayName} (#${r.id}) is now an admin.`, { sound: false });
                after?.();
            } catch (err) {
                errorDialog(err);
            }
        });
    view.querySelectorAll("[data-remove-admin]").forEach(
        (b) =>
            (b.onclick = async () => {
                const a = admins.find((x) => x.id === Number(b.dataset.removeAdmin));
                if (!(await confirm(`Remove ${a.displayName} as an admin?`, "<p>They won't be able to open the admin panel anymore.</p>", "Remove Admin", "Cancel"))) return;
                try {
                    await api("POST", `/admin/admins/${a.id}/remove`);
                    sfx.play("reverb");
                    toast("Admin removed", a.displayName, { sound: false });
                    after?.();
                } catch (err) {
                    errorDialog(err);
                }
            })
    );
}

async function renderAdmin(tab = "overview", params = new URLSearchParams()) {
    if (!requireLogin()) return;
    if (!state.user.admin) {
        chrome({ title: "Admin", back: "#/" });
        view.innerHTML = `<div class="empty"><span class="ico">${icon("shield", { size: 44 })}</span>Only admins can open this page.</div>`;
        return;
    }
    if (!ADMIN_TAB_GROUPS.some(([, tabs]) => Object.hasOwn(tabs, tab))) tab = "overview";
    if (tab === "overview") return renderAdminDashboard();
    const reload = () => renderAdmin(tab, params);
    const show = (body) => (view.innerHTML = adminShell(tab, body));
    chrome({ title: "Admin Panel", back: null, right: ANNOUNCE_BUTTON });
    if (tab === "appeals") {
        // Appeals of Fbay and Formhire bans. See public/js/appeals.js.
        return drawAdminAppeals({
            params,
            api,
            formDialog,
            userLink: adminUserLink,
            reload,
            show,
        });
    }
    if (Object.hasOwn(FORMHIRE_ADMIN_TABS, tab)) return drawFormhireAdminTab(tab, params, { show, reload });
    let body = "";

    if (tab === "listings") {
        const search = params.get("search") || "";
        const status = params.get("status") ?? "active";
        const page = Number(params.get("page") || 1);
        const data = await api("GET", `/admin/listings?${new URLSearchParams({ search, status, page })}`);
        const priceOf = (l) => (l.finalPrice != null ? pogs(l.finalPrice) : l.type === "auction" ? pogs(l.currentBid ?? l.startPrice) : l.price != null ? pogs(l.price) : "Trade");
        body = `<form class="filters" id="admin-search">
                <input class="field search" name="search" type="search" placeholder="Title, item, seller, or ID" value="${esc(search)}" style="flex:1;min-width:220px">
                <select class="field" name="status">${Object.entries(ADMIN_STATUSES).map(([k, v]) => `<option value="${k}"${k === status ? " selected" : ""}>${v}</option>`).join("")}</select>
                <button class="btn" type="submit">${icon("search", { size: 20 })} Search</button>
            </form>
            ${
                data.listings.length
                    ? `<table class="simple admin-table"><tr><th>#</th><th>Listing</th><th>Seller</th><th>Buyer</th><th>Price</th><th>Status</th><th></th></tr>${data.listings
                          .map(
                              (l) => `<tr><td class="muted">${l.id}</td><td><a href="#/listing/${l.id}"><b>${esc(l.title)}</b></a><div class="muted" style="font-size:13px">${TYPE_LABELS[l.type]} · ${ago(l.updatedAt)}</div></td>
                            <td>${esc(l.seller.displayName)}</td><td>${l.winner ? esc(l.winner.displayName) : ""}</td><td>${priceOf(l)}</td>
                            <td><span class="status-pill ${l.status}">${esc(l.status.replace("_", " "))}</span>${l.refundedAmount ? `<div class="muted" style="font-size:12px">${fmt(l.refundedAmount)} refunded</div>` : ""}</td>
                            <td class="actions-cell">${l.canRefund ? `<button class="btn small" data-refund="${l.id}">Refund</button>` : ""}${l.canRemove ? `<button class="btn small danger" data-remove="${l.id}">Remove</button>` : ""}</td></tr>`
                          )
                          .join("")}</table>
                    <div class="row" style="justify-content:center;margin-top:12px">
                        <button class="btn small" id="admin-prev" ${data.page <= 1 ? "disabled" : ""}>Previous</button>
                        <span class="muted">Page ${data.page} of ${data.pages} · ${data.total} listing${data.total === 1 ? "" : "s"}</span>
                        <button class="btn small" id="admin-next" ${data.page >= data.pages ? "disabled" : ""}>Next</button>
                    </div>`
                    : `<div class="empty">No listings match.</div>`
            }`;
        const go = (changes) => (location.hash = `#/admin/listings?${new URLSearchParams({ search, status, page: 1, ...changes })}`);
        view.innerHTML = adminShell(tab, body);
        $("#admin-search").onsubmit = (e) => {
            e.preventDefault();
            const f = new FormData(e.target);
            go({ search: String(f.get("search")).trim(), status: f.get("status") });
        };
        $("#admin-prev") && ($("#admin-prev").onclick = () => go({ page: data.page - 1 }));
        $("#admin-next") && ($("#admin-next").onclick = () => go({ page: data.page + 1 }));
        const find = (id) => data.listings.find((l) => l.id === Number(id));
        view.querySelectorAll("[data-remove]").forEach((b) => (b.onclick = () => adminRemoveFlow(find(b.dataset.remove), reload)));
        view.querySelectorAll("[data-refund]").forEach((b) => (b.onclick = () => adminRefundFlow(find(b.dataset.refund), reload)));
    } else if (tab === "refunds") {
        const status = params.get("status") === "all" ? "all" : "pending";
        const data = await api("GET", `/admin/refund-requests?${new URLSearchParams({ status })}`);
        body = `<form class="filters" id="admin-search">
                <select class="field" name="status"><option value="pending"${status === "pending" ? " selected" : ""}>Waiting for an answer (${data.pending})</option><option value="all"${status === "all" ? " selected" : ""}>All requests</option></select>
            </form>
            ${
                data.requests.length
                    ? `<table class="simple admin-table"><tr><th>Listing</th><th>Buyer</th><th>Paid</th><th>Why they want a refund</th><th>Status</th><th></th></tr>${data.requests
                          .map(
                              (r) => `<tr><td><a href="#/listing/${r.listing.id}"><b>${esc(r.listing.title)}</b></a><div class="muted" style="font-size:13px">Asked ${ago(r.createdAt)} · from ${esc(r.listing.seller.displayName)}</div></td>
                            <td>${esc(r.listing.winner.displayName)}</td><td>${pogs(r.listing.finalPrice)}</td>
                            <td style="white-space:pre-wrap;max-width:360px">${esc(r.reason)}</td>
                            <td><span class="status-pill ${r.status === "approved" ? "refunded" : r.status}">${REFUND_REQUEST_STATUSES[r.status]}</span>${r.resolvedBy ? `<div class="muted" style="font-size:12px">by ${esc(r.resolvedBy.displayName)}${r.response ? `: ${esc(r.response)}` : ""}</div>` : ""}</td>
                            <td class="actions-cell">${r.status === "pending" ? `${r.listing.canRefund ? `<button class="btn small primary" data-refund-req="${r.id}">Refund</button>` : ""}<button class="btn small danger" data-decline-req="${r.id}">Decline</button>` : ""}</td></tr>`
                          )
                          .join("")}</table>`
                    : `<div class="empty">${status === "pending" ? "No refund requests are waiting." : "Nobody has asked for a refund yet."}</div>`
            }`;
        view.innerHTML = adminShell(tab, body);
        $("#admin-search [name=status]").onchange = (e) => (location.hash = `#/admin/refunds?${new URLSearchParams({ status: e.target.value })}`);
        const find = (id) => data.requests.find((r) => r.id === Number(id));
        view.querySelectorAll("[data-refund-req]").forEach((b) => (b.onclick = () => adminRefundFlow(find(b.dataset.refundReq).listing, reload)));
        view.querySelectorAll("[data-decline-req]").forEach((b) => (b.onclick = () => adminDeclineRefundFlow(find(b.dataset.declineReq), reload)));
    } else if (tab === "ads") {
        const status = ADMIN_AD_FILTERS[params.get("status")] ? params.get("status") : "pending";
        const data = await api("GET", `/admin/ads?${new URLSearchParams({ status })}`);
        body = `<form class="filters" id="admin-search">
                <select class="field" name="status">${Object.entries(ADMIN_AD_FILTERS)
                    .map(([k, v]) => `<option value="${k}"${k === status ? " selected" : ""}>${v}${k === "pending" ? ` (${data.pending})` : ""}</option>`)
                    .join("")}</select>
            </form>
            ${
                data.ads.length
                    ? data.ads
                          .map((a) =>
                              adRow(
                                  a,
                                  `<span class="muted">By ${esc(a.owner.displayName)} · ${ago(a.createdAt)}</span>
                                  ${a.status === "pending" ? `<button class="btn small primary" data-approve-ad="${a.id}">Approve</button>` : ""}
                                  ${["pending", "approved"].includes(a.status) ? `<button class="btn small danger" data-decline-ad="${a.id}">Decline</button>` : ""}
                                  ${a.status === "live" ? `<button class="btn small danger" data-stop-ad="${a.id}">Stop</button>` : ""}`
                              )
                          )
                          .join("")
                    : `<div class="empty">${status === "pending" ? "No ads are waiting for approval." : "No ads here."}</div>`
            }`;
        view.innerHTML = adminShell(tab, body);
        $("#admin-search [name=status]").onchange = (e) => (location.hash = `#/admin/ads?${new URLSearchParams({ status: e.target.value })}`);
        const adAction = async (path, values, done) => {
            try {
                await api("POST", path, values);
                toast(done, "", { sound: false });
                reload();
            } catch (err) {
                errorDialog(err);
            }
        };
        view.querySelectorAll("[data-approve-ad]").forEach((b) => (b.onclick = () => adAction(`/admin/ads/${b.dataset.approveAd}/approve`, {}, "Ad approved.")));
        const withReason = (attr, path, title, ok, done) =>
            view.querySelectorAll(`[${attr}]`).forEach(
                (b) =>
                    (b.onclick = async () => {
                        const values = await formDialog({ title, body: `<label>Reason (shown to the owner)<input class="field" name="reason" maxlength="200" placeholder="Optional"></label>`, ok, danger: true });
                        if (values) adAction(`/admin/ads/${b.getAttribute(attr)}/${path}`, { reason: values.reason }, done);
                    })
            );
        withReason("data-decline-ad", "decline", "Decline this ad?", "Decline", "Ad declined. What its owner paid isn't refunded automatically.");
        withReason("data-stop-ad", "stop", "Stop this ad?", "Stop Ad", "Ad stopped. Fbay doesn't refund it automatically.");
    } else if (tab === "reports") {
        // Reports people sent, and what the message filter caught (see lib/moderation.js).
        const status = params.get("status") === "all" ? "all" : "open";
        const site = SITE_LABELS[params.get("site")] ? params.get("site") : "";
        const data = await api("GET", `/admin/reports?${new URLSearchParams({ status, site })}`);
        body = `<form class="filters" id="admin-search">
                <select class="field" name="status"><option value="open"${status === "open" ? " selected" : ""}>Open reports (${data.open})</option><option value="all"${status === "all" ? " selected" : ""}>All reports</option></select>
                <select class="field" name="site"><option value="">Fbay and Formhire</option>${Object.entries(SITE_LABELS).map(([k, v]) => `<option value="${k}"${k === site ? " selected" : ""}>${v} only</option>`).join("")}</select>
            </form>
            ${
                data.reports.length
                    ? `<table class="simple admin-table"><tr><th>Reported</th><th>Why</th><th>By</th><th>Status</th><th></th></tr>${data.reports
                          .map(
                              (r) => `<tr><td>${adminUserLink(r.user, r.site)} ${siteTag(r.site)}<div class="muted" style="font-size:12px">${r.user.reports} report${r.user.reports === 1 ? "" : "s"} in all${r.user.ban ? " · banned" : r.user.formhireBan ? " · banned from Formhire" : ""}</div></td>
                            <td><b>${esc(r.reason)}</b>${r.details ? `<div>${esc(r.details)}</div>` : ""}<div class="muted" style="font-size:12px">${esc(r.place)}${r.place ? " · " : ""}${ago(r.createdAt)}</div></td>
                            <td>${esc(r.reporter.displayName)}</td><td><span class="status-pill ${r.status === "open" ? "pending" : "done"}">${r.status}</span></td>
                            <td class="actions-cell">${r.status === "open" ? `<button class="btn small danger" data-ban-report="${r.id}">Ban</button><button class="btn small" data-close-report="${r.id}">Close</button>` : ""}</td></tr>`
                          )
                          .join("")}</table>`
                    : `<div class="empty">No ${status === "open" ? "open " : ""}reports.</div>`
            }
            <div class="section-title">Caught by the message filter</div>
            ${
                data.flags.length
                    ? `<table class="simple admin-table"><tr><th>Who</th><th>What they wrote</th><th>Where</th><th></th></tr>${data.flags
                          .map(
                              (f) => `<tr><td>${adminUserLink(f.user, f.site)} ${siteTag(f.site)}<div class="muted" style="font-size:12px">${ago(f.createdAt)}</div></td>
                            <td><span class="muted">[${esc(f.kind)}]</span> ${esc(f.text)}</td><td>${esc(f.place)}</td><td>${f.banned ? `<span class="status-pill failed">banned 2h</span>` : `<span class="status-pill">blocked</span>`}</td></tr>`
                          )
                          .join("")}</table>`
                    : `<div class="empty">Nothing caught yet.</div>`
            }`;
        view.innerHTML = adminShell(tab, body);
        $("#admin-search").onchange = (e) => (location.hash = `#/admin/reports?${new URLSearchParams(new FormData(e.currentTarget))}`);
        const find = (id) => data.reports.find((r) => r.id === Number(id));
        view.querySelectorAll("[data-close-report]").forEach(
            (b) =>
                (b.onclick = async () => {
                    try {
                        await api("POST", `/admin/reports/${b.dataset.closeReport}/close`);
                        reload();
                    } catch (err) {
                        errorDialog(err);
                    }
                })
        );
        view.querySelectorAll("[data-ban-report]").forEach(
            (b) =>
                (b.onclick = () => {
                    const r = find(b.dataset.banReport);
                    adminBanFlow(
                        r.user,
                        async () => {
                            await api("POST", `/admin/reports/${r.id}/close`).catch(() => {});
                            reload();
                        },
                        r.site
                    );
                })
        );
    } else if (tab === "users") {
        const search = params.get("search") || "";
        const data = await api("GET", `/admin/users?${new URLSearchParams({ search })}`);
        body = `<form class="filters" id="admin-search">
                <input class="field search" name="search" type="search" placeholder="Name or user ID" value="${esc(search)}" style="flex:1;min-width:220px">
                <button class="btn" type="submit">${icon("search", { size: 20 })} Search</button>
                <button class="btn danger" type="button" id="ban-by-id">Ban by ID</button>
            </form>
            <p class="muted" style="font-size:14px">A ban can cover both sites or Formhire only. You pick when you tap Ban.</p>
            ${adminsSection(data.admins || [])}
            ${data.banned.length ? `<div class="section-title">Banned</div><table class="simple admin-table">${data.banned.map(adminUserRow).join("")}</table>` : ""}
            <div class="section-title">${search ? "Matching users" : "Users"}</div>
            ${data.users.length ? `<table class="simple admin-table">${data.users.map(adminUserRow).join("")}</table>` : `<div class="empty">No users match.</div>`}`;
        view.innerHTML = adminShell(tab, body);
        $("#admin-search").onsubmit = (e) => {
            e.preventDefault();
            location.hash = `#/admin/users?${new URLSearchParams({ search: String(new FormData(e.target).get("search")).trim() })}`;
        };
        const all = [...data.banned, ...data.users];
        view.querySelectorAll("[data-ban]").forEach((b) => (b.onclick = () => adminBanFlow(all.find((u) => u.id === Number(b.dataset.ban)), reload)));
        view.querySelectorAll("[data-unban]").forEach((b) => (b.onclick = () => adminUnbanFlow(all.find((u) => u.id === Number(b.dataset.unban)), reload)));
        view.querySelectorAll("[data-formhire-unban]").forEach((b) => (b.onclick = () => adminFormhireUnbanFlow(all.find((u) => u.id === Number(b.dataset.formhireUnban)), reload)));
        bindAdminsSection(data.admins || [], reload);
        $("#ban-by-id").onclick = async () => {
            const v = await formDialog({ title: "Ban by user ID", body: `<label>Formbar user ID<input class="field" name="id" type="number" min="1" step="1"></label>`, ok: "Next" });
            const id = Number(v?.id);
            if (!v) return;
            if (!Number.isInteger(id) || id < 1) return errorDialog("Enter a Formbar user ID.");
            adminBanFlow(all.find((u) => u.id === id) || { id, displayName: `User #${id}` }, reload);
        };
    } else if (tab === "data") {
        const hunt = await api("GET", "/admin/code-hunt").catch(() => null);
        view.innerHTML = adminShell(tab, `<div class="admin-page">
            <div class="panel"><h3>Download a backup</h3>
                <p>Save everything on this server (listings, bids, offers, deliveries, feedback, bans and more) as one Fbay data file. Fbay also saves this automatically every minute next to its database.</p>
                <a class="btn primary" href="/api/admin/export" download>${icon("box", { size: 20 })} Download Data</a>
            </div>
            <div class="panel"><h3>Import a data file</h3>
                <p>Adds the listings and everything else in an Fbay data file that this server doesn't have yet. <b>Nothing here is deleted or changed</b>: anything already on this server is kept as it is.</p>
                <p class="muted">Only import listings into the server they came from, for example after an update lost them. Two servers running the same listings would both close the same auctions and send the same deliveries.</p>
                <label class="btn" id="import-pick">${icon("inbox", { size: 20 })} Choose a Data File...<input type="file" id="import-file" accept=".json,application/json" hidden></label>
                <div id="import-result"></div>
            </div>
            ${codeHuntPanel(hunt)}
        </div>`);
        $("#code-hunt-restart") && ($("#code-hunt-restart").onclick = () => restartCodeHuntFlow());
        $("#import-file").onchange = async (e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            let data;
            try {
                data = JSON.parse(await file.text());
            } catch {
                return errorDialog("That file isn't valid JSON.");
            }
            const t = data?.tables || {};
            const count = (k) => (Array.isArray(t[k]) ? t[k].length : 0);
            if (!count("listings") && !Object.keys(t).length) return errorDialog("That isn't an Fbay data file (it has no tables).");
            const ok = await confirm(
                "Import this data?",
                `<p><b>${esc(file.name)}</b>${data.savedAt ? `, saved ${esc(new Date(data.savedAt).toLocaleString())}` : ""}${data.source ? ` from ${esc(data.source)}` : ""}</p>
                <p>${fmt(count("listings"))} listings, ${fmt(count("bids"))} bids and ${fmt(count("users"))} users. Only what this server doesn't have yet is added; nothing is deleted or changed.</p>`,
                "Import",
                "Cancel"
            );
            if (!ok) return;
            const wait = progress("Importing...", "Adding what's missing.");
            try {
                const { result } = await api("POST", "/admin/import", data);
                await wait.finish();
                const rows = Object.entries(result)
                    .filter(([, c]) => c.added || c.skipped)
                    .map(([table, c]) => `<tr><td>${esc(table)}</td><td><b>${fmt(c.added)}</b> added</td><td class="muted">${fmt(c.skipped)} already here</td></tr>`)
                    .join("");
                $("#import-result").innerHTML = `<table class="simple" style="margin-top:14px">${rows || `<tr><td>Nothing to import.</td></tr>`}</table>`;
                toast("Import finished", "Missing data was added.", { sound: false });
            } catch (err) {
                wait.close();
                errorDialog(err);
            }
        };
    }
}

/** One admin panel for both sites: what they share, then what only one of them has. */
const ADMIN_TAB_GROUPS = [
    ["Fbay and Formhire", { overview: ["Overview"], reports: ["Reports"], appeals: ["Appeals"], users: ["Users"], data: ["Backup & Restore"] }],
    ["Fbay", { listings: ["Listings"], refunds: ["Refund Requests"], ads: ["Ads"] }],
    ["Formhire", FORMHIRE_ADMIN_TABS],
];
const ADMIN_AD_FILTERS = { pending: "Waiting for approval", approved: "Approved, not paid", live: "Running", all: "All ads" };
const REFUND_REQUEST_STATUSES = { pending: "Waiting", approved: "Refunded", declined: "Declined" };

/** The admin panel's tabs with a tab's page under them. */
function adminShell(tab, body) {
    return `<div class="admin-tabs">${groupedTabs(ADMIN_TAB_GROUPS, tab, (k) => `#/admin/${k}`)}</div><div class="admin-body">${body}</div>`;
}

/* Router */

async function render() {
    const hash = location.hash || "#/";
    const [path, query = ""] = hash.slice(1).split("?");
    const params = new URLSearchParams(query);
    const parts = path.split("/").filter(Boolean);
    $("#drawer").classList.add("hidden");
    sfx.setMusicTrack(trackForHash());
    const publicRoutes = ["", "shop", "listing", "user", "login", "settings", "colors", "help", "formhire"];
    // Formhire pages are yellow with their own logo; the login, settings and
    // admin pages (shared by both) keep the side you came from.
    // Formhire used to have its own admin panel: old links open the same tab of the shared one.
    if (parts[0] === "formhire" && parts[1] === "admin") return location.replace(`#/admin${parts[2] ? `/${parts[2]}` : ""}${query ? `?${query}` : ""}`);
    if (parts[0] === "formhire") setSite("formhire");
    else if (!["login", "settings", "admin"].includes(parts[0])) setSite("fbay");
    if (!state.user && !publicRoutes.includes(parts[0] || "")) return requireLogin();
    try {
        if (!parts.length) await renderHome();
        else if (parts[0] === "shop") await renderShop(params);
        else if (parts[0] === "listing") await renderListing(Number(parts[1]));
        else if (parts[0] === "sell") await renderSell();
        else if (parts[0] === "cart") await renderCart();
        else if (parts[0] === "checkout") await renderCheckout(parts.slice(1));
        else if (parts[0] === "my") await renderMy(parts[1], params);
        else if (parts[0] === "user") await renderUser(Number(parts[1]));
        else if (parts[0] === "login") await renderLogin(params);
        else if (parts[0] === "settings") await renderSettings();
        else if (parts[0] === "colors") await renderColorShop();
        else if (parts[0] === "help") renderHelp({ chrome, view, config: state.config }, parts.slice(1), "fbay");
        else if (parts[0] === "admin") await renderAdmin(parts[1], params);
        // Formhire's own Color Shop (the same page, with Formhire's colors on).
    else if (parts[0] === "formhire" && parts[1] === "colors") await renderColorShop();
    else if (parts[0] === "formhire" && parts[1] === "help") renderHelp({ chrome, view, config: state.config }, parts.slice(2), "formhire");
    else if (parts[0] === "formhire") await renderFormhire(parts.slice(1), params);
        else errorScreen(Object.assign(new Error("There's no page at this address."), { status: 404 }));
    } catch (err) {
        if (err.status === 401) {
            state.user = null;
            return requireLogin();
        }
        errorScreen(err);
    }
    mountMascots(view);
    if (location.hash !== lastAdsHash) mascotReact("page");
    // New ads with each new page (not when the same page refreshes itself with live updates).
    if (location.hash !== lastAdsHash) {
        lastAdsHash = location.hash;
        loadAds(parts[0] || "");
    }
}

/* Ads */

let lastAdsHash = null;
// The side ads only show when the window is wide enough to have room beside the page.
const sideAdsRoom = window.matchMedia("(min-width: 1500px)");

/**
 * Fill the ad spaces for this page: the banner, and the side ads when there's room. Each ad
 * shown counts as one of its impressions, so only spaces that are really on screen ask for one.
 * Ads are left out of the sign-in page and the admin panel.
 * @param {string} page
 */
async function loadAds(page) {
    const noAds = ["login", "admin"].includes(page);
    const slots = noAds ? [] : ["banner", ...(sideAdsRoom.matches ? ["left", "right"] : [])];
    let served = [];
    if (slots.length) served = (await api("GET", `/ads/serve?slots=${slots.join(",")}`).catch(() => ({ ads: [] }))).ads;
    const adHtml = (a) =>
        `<a class="ad" href="/api/ads/${a.id}/click" target="_blank" rel="noopener noreferrer sponsored" title="${esc(a.title)}"><img src="${esc(a.image)}" alt="${esc(a.title)}"><span class="ad-tag">Ad</span></a>`;
    // An empty space quietly offers itself to advertisers (it opens the ad maker for that space).
    const invite = (slot) => `<a class="ad-invite${slot === "banner" ? "" : " tall"}" href="#/my/ads?make=${slot}">Advertise here</a>`;
    for (const slot of ["banner", "left", "right"]) {
        const el = $(`#ad-${slot}`);
        const wanted = slots.includes(slot);
        const a = served.find((x) => x.slot === slot);
        el.innerHTML = a ? adHtml(a) : wanted ? invite(slot) : "";
        el.classList.toggle("hidden", !wanted);
    }
}

/**
 * Crop and shrink a picture to an ad space's shape (at twice its size, for sharp screens).
 * @param {File} file
 * @param {{width: number, height: number}} size
 * @returns {Promise<string>} A JPEG data URL.
 */
async function adPicture(file, size) {
    const bitmap = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    canvas.width = size.width * 2;
    canvas.height = size.height * 2;
    const scale = Math.max(canvas.width / bitmap.width, canvas.height / bitmap.height);
    const w = bitmap.width * scale;
    const h = bitmap.height * scale;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
    return canvas.toDataURL("image/jpeg", 0.88);
}

const AD_STATUS_TEXT = { pending: "Waiting for approval", approved: "Approved: pay to start", live: "Running", finished: "Finished", declined: "Declined", stopped: "Stopped by an admin", canceled: "Canceled" };
const AD_STATUS_PILL = { pending: "pending", approved: "accepted", live: "active", finished: "done", declined: "declined", stopped: "removed", canceled: "canceled" };

const PROMO_STATUS_TEXT = { running: "Running", finished: "Finished", ended_early: "Listing ended" };
const PROMO_STATUS_PILL = { running: "active", finished: "done", ended_early: "canceled" };

/** One promoted listing in the Ads tab. */
function promotionRow(p) {
    const l = p.listing;
    return `<div class="panel ad-row">
        <a class="art-link" href="#/listing/${l.id}" aria-label="${esc(l.title)}">${art(cover(l), { qty: l.quantity })}</a>
        <div class="ad-info">
            <h3><a href="#/listing/${l.id}">${listingTitle(l)}</a> <span class="status-pill ${PROMO_STATUS_PILL[p.status]}">${PROMO_STATUS_TEXT[p.status]}</span></h3>
            <div class="muted">Promoted listing${p.status === "ended_early" ? ` · the listing ended with ${fmt(p.impressionsLeft)} impression${p.impressionsLeft === 1 ? "" : "s"} left` : ""}</div>
            <div>${fmt(p.impressions - p.impressionsLeft)} of ${fmt(p.impressions)} impressions shown · ${pogs(p.spent)} paid${p.times > 1 ? ` over ${p.times} purchases` : ""}</div>
            ${l.status === "active" ? `<div class="row" style="margin-top:8px"><a class="btn small" href="#/listing/${l.id}">${p.status === "running" ? "Add Impressions" : "Promote Again"}</a></div>` : ""}
        </div>
    </div>`;
}

/** One ad in a list, with a preview of its picture. */
function adRow(a, actions = "") {
    const slot = state.config.ads.slots[a.slot];
    return `<div class="panel ad-row">
        <div class="ad-preview ${a.slot === "banner" ? "wide" : "tall"}"><img src="${esc(a.image)}" alt=""></div>
        <div class="ad-info">
            <h3>${esc(a.title)} <span class="status-pill ${AD_STATUS_PILL[a.status] || ""}">${AD_STATUS_TEXT[a.status] || esc(a.status)}</span></h3>
            <div class="muted">${esc(slot?.label || a.slot)}${slot ? ` (${adSize(slot)})` : ""} · <a href="${safeHref(a.url)}" target="_blank" rel="noopener noreferrer">${esc(a.url)}</a></div>
            <div>${fmt(a.impressions - a.impressionsLeft)} of ${fmt(a.impressions)} impressions shown · ${fmt(a.clicks)} click${a.clicks === 1 ? "" : "s"} · ${a.due ? `${pogs(a.paid)} of ${pogs(a.price)} paid` : `${pogs(a.price)} paid`}</div>
            ${a.note ? `<div class="muted">Admin note: ${esc(a.note)}</div>` : ""}
            ${actions ? `<div class="row" style="margin-top:8px">${actions}</div>` : ""}
        </div>
    </div>`;
}

// Colors for ads designed right in Fbay.
const AD_COLORS = { blue: "#1e6bff", purple: "#7b2fd0", green: "#1f9d55", red: "#e0453a", orange: "#f08a24", black: "#222222" };
const AD_VIEW_PRESETS = [100, 500, 1000];

/** An ad space's size, like "728 × 90 px". */
const adSize = (s) => `${s.width} × ${s.height} px`;

/**
 * What to make for an ad space: its size, the sharpest picture size (twice as big, for sharp
 * screens), and what gets cropped.
 * @param {{width: number, height: number}} s
 */
function adSizeHint(s) {
    const tall = s.height > s.width;
    return `<b>Make your picture ${adSize(s)}</b>, or ${s.width * 2} × ${s.height * 2} px for the sharpest ad. Other shapes get cropped to fit${
        tall ? `, and side ads can lose a little off the left and right edges on tall screens, so keep words away from them` : ""
    }.`;
}

/**
 * Draw a simple ad: white text on a solid color, sized for its space (at twice its size).
 * @param {{width: number, height: number}} size
 * @param {string} text
 * @param {string} color
 * @returns {HTMLCanvasElement}
 */
function drawTextAd(size, text, color) {
    const canvas = document.createElement("canvas");
    canvas.width = size.width * 2;
    canvas.height = size.height * 2;
    const g = canvas.getContext("2d");
    g.fillStyle = color;
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = "#fff";
    g.textAlign = "center";
    g.textBaseline = "middle";
    const words = (text || "Your ad here").trim().split(/\s+/);
    // Side ads are trimmed a little at the edges to fill the whole height, so their text stays nearer the middle.
    const maxW = canvas.width * (canvas.height > canvas.width ? 0.72 : 0.9);
    // Biggest text that fits: one line on a banner if it can, as many lines as it takes on the side.
    for (let px = Math.round(canvas.height * (canvas.width > canvas.height ? 0.5 : 0.16)); px >= 14; px -= 2) {
        g.font = `800 ${px}px "Segoe UI", Arial, sans-serif`;
        const lines = [];
        for (const w of words) {
            const tryLine = lines.length ? `${lines[lines.length - 1]} ${w}` : w;
            if (lines.length && g.measureText(tryLine).width <= maxW) lines[lines.length - 1] = tryLine;
            else lines.push(w);
        }
        const lineH = px * 1.15;
        if (lines.every((l) => g.measureText(l).width <= maxW) && lines.length * lineH <= canvas.height * 0.86) {
            lines.forEach((l, n) => g.fillText(l, canvas.width / 2, canvas.height / 2 + (n - (lines.length - 1) / 2) * lineH));
            break;
        }
    }
    return canvas;
}

/**
 * Tidy an ad link the way the server does, and say whether it's allowed.
 * @param {string} value
 * @returns {{ok: boolean, url: string}}
 */
function adLink(value) {
    let raw = String(value || "").trim();
    if (raw && !/^[a-z][a-z0-9+.-]*:/i.test(raw)) raw = `https://${raw}`;
    try {
        const u = new URL(raw);
        const host = u.hostname.toLowerCase();
        return { ok: u.protocol === "https:" && !u.username && (host === "yorktechapps.com" || host.endsWith(".yorktechapps.com")), url: u.href };
    } catch {
        return { ok: false, url: raw };
    }
}

/**
 * Make an ad, in four short steps: where it goes, what it looks like (type some text and pick a
 * color, or upload a picture), where it links, and how many views.
 * @param {Function} [after]
 * @param {{slot?: string}} [opts]
 */
async function makeAdFlow(after, { slot: startSlot = "banner" } = {}) {
    const { slots, pogsPerImpression, maxImpressions } = state.config.ads;
    let picture = null; // an uploaded picture: {file, slot, url, promise}
    const upload = (file, slot, root) => {
        const job = { file, slot, url: null };
        job.promise = adPicture(file, slots[slot])
            .then((image) => api("POST", "/ads/picture", { image }))
            .then(({ url }) => (job.url = url))
            .catch((err) => (job.error = err.message))
            .finally(() => picture === job && root.isConnected && showPreview(root, lastValues));
        picture = job;
    };
    let lastValues = {};
    const views = (v) => (v.views === "custom" ? Number(v.impressions) : Number(v.views));
    const showPreview = (root, v) => {
        const box = root.querySelector("#ad-preview-box");
        const shape = v.slot === "banner" ? "wide" : "tall";
        if (v.kind === "upload") {
            if (!picture) box.innerHTML = `<span class="muted">Pick a picture to see your ad.</span>`;
            else if (picture.error) box.innerHTML = `<span style="color:var(--bad)">${esc(picture.error)}</span>`;
            else if (!picture.url) box.innerHTML = `<span class="muted">Getting your picture ready...</span>`;
            else box.innerHTML = `<div class="ad-preview ${shape}"><img src="${esc(picture.url)}" alt=""></div>`;
            return;
        }
        box.innerHTML = `<div class="ad-preview ${shape}"><img src="${drawTextAd(slots[v.slot], v.text, AD_COLORS[v.color] || AD_COLORS.blue).toDataURL("image/png")}" alt=""></div>`;
    };
    const slotCards = Object.entries(slots)
        .map(
            ([k, s]) => `<label class="ad-slot-card"><input type="radio" name="slot" value="${k}" ${k === startSlot ? "checked" : ""}>
                <span class="mini-page ${k}"><i></i></span><b>${esc(s.label)}</b><span class="ad-size">${adSize(s)}</span><small>${esc(s.where)}</small></label>`
        )
        .join("");
    const values = await formDialog({
        title: "Make an Ad",
        body: `<div class="ad-maker">
            <p class="muted" style="margin-top:0">${fmt(pogsPerImpression)} digipogs each time your ad is shown. You pay now, and it starts showing once an admin approves it.</p>
            <div class="ad-step"><b>1. Where should it go?</b><div class="ad-slot-pick">${slotCards}</div></div>
            <div class="ad-step"><b>2. What should it look like?</b>
                <div class="tabs ad-kind">
                    <label class="tab"><input type="radio" name="kind" value="design" checked> Type it here</label>
                    <label class="tab"><input type="radio" name="kind" value="upload"> Upload a picture</label>
                </div>
                <div data-kind="design">
                    <input class="field" name="text" maxlength="40" placeholder="What should it say? e.g. Play my game!">
                    <div class="ad-colors">${Object.entries(AD_COLORS)
                        .map(([k, c], n) => `<label class="ad-color" title="${k}"><input type="radio" name="color" value="${k}" ${n === 0 ? "checked" : ""}><span style="background:${c}"></span></label>`)
                        .join("")}</div>
                </div>
                <div data-kind="upload" hidden>
                    <div id="ad-size-hint" class="muted"></div>
                    <input class="field" type="file" name="picture" accept="image/png,image/jpeg,image/webp">
                    <input class="field" name="title" maxlength="60" placeholder="A short title (for people who can't see the picture)">
                </div>
                <div id="ad-preview-box"></div>
            </div>
            <div class="ad-step"><b>3. Where should it take people?</b>
                <input class="field" name="url" placeholder="yourgame.yorktechapps.com">
                <div id="ad-url-check" class="muted">It has to be a yorktechapps.com site.</div>
            </div>
            <div class="ad-step"><b>4. How many times should it be shown?</b>
                <div class="tabs ad-views">${AD_VIEW_PRESETS.map((n, i) => `<label class="tab"><input type="radio" name="views" value="${n}" ${i === 0 ? "checked" : ""}> ${fmt(n)}</label>`).join("")}
                    <label class="tab"><input type="radio" name="views" value="custom"> Other</label></div>
                <input class="field" name="impressions" type="number" min="1" max="${maxImpressions}" step="1" placeholder="How many?" hidden>
                <p id="ad-cost" style="margin-bottom:0"></p>
            </div>
        </div>`,
        ok: "Continue",
        onChange: (v, root) => {
            lastValues = { ...v };
            root.querySelectorAll(".ad-kind .tab, .ad-views .tab, .ad-slot-card").forEach((el) => el.classList.toggle("active", el.querySelector("input").checked));
            root.querySelector('[data-kind="design"]').hidden = v.kind !== "design";
            root.querySelector('[data-kind="upload"]').hidden = v.kind !== "upload";
            root.querySelector("[name=impressions]").hidden = v.views !== "custom";
            if (slots[v.slot]) root.querySelector("#ad-size-hint").innerHTML = adSizeHint(slots[v.slot]);
            const file = root.querySelector("[name=picture]").files?.[0];
            if (v.kind === "upload" && file && (!picture || picture.file !== file || picture.slot !== v.slot)) upload(file, v.slot, root);
            showPreview(root, v);
            const link = adLink(v.url);
            root.querySelector("#ad-url-check").innerHTML = !v.url
                ? "It has to be a yorktechapps.com site."
                : link.ok
                  ? `<span style="color:var(--good)">✓ Goes to ${esc(link.url)}</span>`
                  : `<span style="color:var(--bad)">✗ That isn't a yorktechapps.com site.</span>`;
            const n = views(v);
            root.querySelector("#ad-cost").innerHTML =
                Number.isInteger(n) && n >= 1 && n <= maxImpressions
                    ? `Total <b>${pogs(n * pogsPerImpression)}</b>, paid when you send it in.`
                    : `Pick 1 to ${fmt(maxImpressions)} views.`;
        },
    });
    if (!values) return;
    const impressions = views(values);
    if (!Number.isInteger(impressions) || impressions < 1 || impressions > maxImpressions) return errorDialog(`Pick 1 to ${fmt(maxImpressions)} views.`);
    const link = adLink(values.url);
    if (!link.ok) return errorDialog("Ads have to link to a yorktechapps.com site, like yourgame.yorktechapps.com.");
    let image;
    let title;
    try {
        if (values.kind === "upload") {
            if (!picture) return errorDialog("Pick a picture for your ad, or type it here instead.");
            await picture.promise;
            if (!picture.url) return errorDialog(picture.error || "Your picture couldn't be uploaded. Try another one.");
            image = picture.url;
            title = String(values.title || "").trim();
            if (!title) return errorDialog("Give your ad a short title.");
        } else {
            title = String(values.text || "").trim();
            if (!title) return errorDialog("Type what your ad should say.");
            image = (await api("POST", "/ads/picture", { image: drawTextAd(slots[values.slot], title, AD_COLORS[values.color] || AD_COLORS.blue).toDataURL("image/png") })).url;
        }
    } catch (err) {
        return errorDialog(err);
    }
    const total = impressions * pogsPerImpression;
    const result = await secureAction({
        confirmTitle: "Send in this ad?",
        confirmBody: `<p>You pay <b>${pogs(total)}</b> now, to Formbar pool #${state.config.taxPoolId}. Once an admin approves your ad, it starts showing right away.</p>
            <p class="muted">If your ad is declined, or you cancel it, this isn't refunded automatically.</p>`,
        pinText: `Enter your Formbar PIN to pay ${fmt(total)} digipogs.`,
        waitTitle: "Sending in your ad...",
        run: (pin) => api("POST", "/ads", { slot: values.slot, title, url: link.url, impressions, image, pin }),
        doneTitle: "Ad sent for approval",
        doneText: "It starts showing as soon as an admin approves it. You'll get a notification when they do.",
    });
    if (result) after?.();
}

/** Pay the other half of an older, half-paid ad once it's approved (PIN), which starts it. */
async function payForAdFlow(a, after) {
    const result = await secureAction({
        confirmTitle: "Start this ad?",
        confirmBody: `<p><b>${esc(a.title)}</b>: ${fmt(a.impressions)} impressions. Pay the other half, <b>${pogs(a.due)}</b>, to Formbar pool #${state.config.taxPoolId} to start it.</p>`,
        pinText: `Enter your Formbar PIN to pay ${fmt(a.due)} digipogs.`,
        waitTitle: "Paying for your ad...",
        run: (pin) => api("POST", `/ads/${a.id}/pay`, { pin }),
        doneTitle: "Your ad is running!",
        doneText: `${esc(a.title)} will be shown ${fmt(a.impressions)} times.`,
        doneSound: "purchaseComplete",
    });
    if (result) after?.();
}

// A request that failed where nothing else caught it (say, a button's background refresh) still
// gets the error popup with its code, instead of failing silently.
window.addEventListener("unhandledrejection", (e) => {
    if (typeof e.reason?.status !== "number" || e.reason.status === 401) return;
    e.preventDefault();
    errorDialog(e.reason);
});

let lastHash = location.hash;
window.addEventListener("hashchange", () => {
    const prev = lastHash;
    lastHash = location.hash;
    if (!location.hash.startsWith("#/sell") && state.sell) state.sell = null;
    if (prev.startsWith("#/shop") && location.hash.startsWith("#/shop")) sfx.play("pageShort");
    window.scrollTo(0, 0);
    render();
});

/* Live updates */

let stream = null;
let refreshTimer = null;

/* Announcements */

const SEEN_ANNOUNCEMENT_KEY = "fbay.seenAnnouncement";

/**
 * Show an admin announcement as a pop-up, once per browser.
 * @param {{id: number, message: string, from: {displayName: string}, createdAt: string}} a
 */
function showAnnouncement(a) {
    const id = Number(a?.id);
    if (!Number.isSafeInteger(id) || id <= (Number(localStorage.getItem(SEEN_ANNOUNCEMENT_KEY)) || 0)) return;
    localStorage.setItem(SEEN_ANNOUNCEMENT_KEY, String(id));
    dialog({
        title: "Announcement",
        body: `<div class="announcement"><span class="ico">${icon("speaker", { size: 40 })}</span>
            <p class="announcement-text">${esc(a.message)}</p>
            <p class="muted">From ${esc(a.from?.displayName || "an Fbay admin")} · ${ago(a.createdAt)}</p></div>`,
        actions: [{ label: "OK", value: true, primary: true }],
    });
}

/** Show the newest announcement this browser hasn't seen yet (for people who were away). */
async function catchUpAnnouncements() {
    const { announcements } = await api("GET", "/announcements");
    if (announcements?.[0]) showAnnouncement(announcements[0]);
}

/** Admins: write and send an announcement to everyone. */
async function adminAnnounceFlow() {
    const values = await formDialog({
        title: "Send an announcement",
        body: `<p class="muted" style="margin-top:0">Everyone on Fbay sees this as a pop-up right away. People who aren't on Fbay now see it the next time they open it (within a week).</p>
            <label>Message<textarea class="field" name="message" maxlength="500" rows="5" placeholder="e.g. Auctions close early today at 2:30."></textarea></label>
            <p class="muted" id="announce-count" style="margin-bottom:0">0 / 500</p>`,
        ok: "Send to Everyone",
        onChange: (v, root) => (root.querySelector("#announce-count").textContent = `${(v.message || "").length} / 500`),
    });
    if (!values) return;
    const message = String(values.message || "").trim();
    if (!message) return errorDialog("Type an announcement first.");
    try {
        // The sender gets the same pop-up as everyone else, as a preview.
        await api("POST", "/admin/announcements", { message });
        toast("Announcement sent", "Everyone on Fbay will see it.", { sound: false });
    } catch (err) {
        errorDialog(err);
    }
}

/* Scrolling banner: a thin strip across the top of every page, put up by an admin for a set time. */

const BANNER_UNITS = { minutes: 1, hours: 60, days: 24 * 60 };
let bannerTimer = 0;

/**
 * Show the scrolling banner, or take it away (null). It hides itself when its time is up.
 * @param {{id: number, message: string, endsAt: string}|null} banner
 */
function showBanner(banner) {
    clearTimeout(bannerTimer);
    let strip = $("#ticker");
    const left = banner ? new Date(banner.endsAt).getTime() - Date.now() : 0;
    if (!banner || left <= 0) {
        strip?.remove();
        document.body.classList.remove("has-ticker");
        return;
    }
    if (!strip) {
        strip = document.createElement("div");
        strip.id = "ticker";
        strip.className = "ticker";
        strip.setAttribute("role", "marquee");
        document.body.prepend(strip);
    }
    // The text runs twice in a row so the loop is seamless. Speed stays the same for any length.
    const text = esc(banner.message);
    strip.innerHTML = `<div class="ticker-track"><span>${text}</span><span aria-hidden="true">${text}</span></div>`;
    strip.style.setProperty("--ticker-seconds", `${Math.max(12, Math.round(banner.message.length * 0.28))}s`);
    strip.title = banner.message;
    document.body.classList.add("has-ticker");
    // setTimeout can't wait more than about 24.8 days; check again then.
    bannerTimer = setTimeout(() => showBanner(left > 2 ** 31 - 1 ? banner : null), Math.min(left, 2 ** 31 - 1));
}

async function loadBanner() {
    const { banner } = await api("GET", "/banner");
    showBanner(banner);
}

/** Admins: put up, replace or take down the scrolling banner. */
async function adminBannerFlow() {
    let current = null;
    try {
        ({ banner: current } = await api("GET", "/banner"));
    } catch {
        // Still let them put one up.
    }
    const values = {};
    const choice = await dialog({
        title: "Scrolling banner",
        left: true,
        body: `<div class="admin-form">
            <p class="muted" style="margin-top:0">A thin strip of scrolling text across the top of every Fbay page. Quieter than an announcement: no pop-up. It goes away by itself when its time is up.</p>
            ${current ? `<div class="banner-now"><b>Up now:</b> ${esc(current.message)}<br><span class="muted">Ends ${esc(new Date(current.endsAt).toLocaleString())}. A new banner replaces it.</span></div>` : ""}
            <label>Text<input class="field" name="message" maxlength="200" placeholder="e.g. Christmas sale: 10% off with CHRISTMAS10!"></label>
            <p class="muted" id="banner-count" style="margin:4px 0 0">0 / 200</p>
            <label>How long it stays up
                <span class="banner-duration"><input class="field" name="amount" type="number" min="1" step="1" value="1">
                <select class="field" name="unit"><option value="minutes">minutes</option><option value="hours">hours</option><option value="days" selected>days</option></select></span>
            </label>
            <p class="muted" style="margin:4px 0 0">From 1 minute up to 30 days.</p>
        </div>`,
        actions: [{ label: "Cancel", value: false }, ...(current ? [{ label: "Take It Down", value: "end", danger: true }] : []), { label: current ? "Replace Banner" : "Put Up Banner", value: "post", primary: true }],
        onMount(root) {
            const read = () => {
                root.querySelectorAll("[name]").forEach((el) => (values[el.name] = el.value));
                root.querySelector("#banner-count").textContent = `${(values.message || "").length} / 200`;
            };
            root.addEventListener("input", read);
            root.addEventListener("change", read);
            read();
        },
    });
    try {
        if (choice === "end") {
            await api("POST", "/admin/banner/end");
            toast("Banner taken down", "It's gone from everyone's screen.", { sound: false });
        } else if (choice === "post") {
            const message = String(values.message || "").trim();
            if (!message) return errorDialog("Type the banner's text first.");
            const minutes = Number(values.amount) * (BANNER_UNITS[values.unit] || 1);
            await api("POST", "/admin/banner", { message, minutes });
            toast("Banner is up", "Everyone on Fbay sees it now.", { sound: false });
        }
    } catch (err) {
        errorDialog(err);
    }
}

document.addEventListener("click", (e) => {
    if (e.target.closest?.("#admin-banner-btn")) adminBannerFlow();
    if (e.target.closest?.("#admin-announce-btn")) adminAnnounceFlow();
    if (e.target.closest?.("#admin-run-btn")) api("POST", "/admin/run").catch((err) => errorDialog(err));
});

const RUN_FRAMES = ["/img/run/run-1.png", "/img/run/run-2.png"];
const RUN_STAND = "/img/run/stand.png";
// What he says once he's caught, one line at a time. Only the first comes with a sound.
const RUN_DIALOGUE = [
    "What do you think you are doing?",
    "I have waited so long for you to find me.",
    `Come back to me once you have found <span class="found-blue">everything i need to come back</span>`,
    "Bring it to me in your settings. You only have five tries.",
];
// Set in this browser once someone has heard him out: it unlocks the code box in Settings.
const FOUND_HIM_KEY = "fbay.foundHim";
// Wrong codes entered in this browser. After MAX_CODE_TRIES the code box is gone for good.
const CODE_TRIES_KEY = "fbay.codeTries";
const MAX_CODE_TRIES = 5;
// When a new round of the code hunt starts, every browser forgets its wrong tries.
const CODE_RESET_KEY = "fbay.codeTriesReset";
function codeTries() {
    const reset = state.config ? String(state.config.codeRound ?? "") : null;
    if (reset !== null && localStorage.getItem(CODE_RESET_KEY) !== reset) {
        localStorage.removeItem(CODE_TRIES_KEY);
        localStorage.setItem(CODE_RESET_KEY, reset);
    }
    return Number(localStorage.getItem(CODE_TRIES_KEY)) || 0;
}
// The hidden spot between Home and Shop (it shows the code) is there while the code box is.
// Whether this browser has heard the runner out this round (a new round means catching him again).
const heardHim = () => Boolean(state.config) && localStorage.getItem(FOUND_HIM_KEY) === String(state.config.codeRound);
// The code box and the hidden spot: there until the tries run out or someone finds the code.
const codeHuntOpen = () => heardHim() && codeTries() < MAX_CODE_TRIES && !state.config?.codeFound;

/**
 * Everything goes pitch black and silent, and nothing on the page can be clicked, typed into or
 * scrolled any more, until it is reloaded or the returned layer's restore() is called.
 * @returns {HTMLElement & {restore: () => void}} The black layer.
 */
function blackOutPage() {
    sfx.silenceAll();
    const dark = document.createElement("div");
    dark.className = "blackout";
    document.body.append(dark);
    document.documentElement.classList.add("blacked-out");
    document.activeElement?.blur?.();
    const block = (ev) => ev.preventDefault();
    const blockPointer = (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
    };
    const blocked = ["keydown", "keyup", "keypress", "wheel", "touchmove"];
    for (const type of blocked) window.addEventListener(type, block, { capture: true, passive: false });
    window.addEventListener("pointerdown", blockPointer, { capture: true });
    // Back to normal: the page shows again, and sound and music come back.
    dark.restore = () => {
        for (const type of blocked) window.removeEventListener(type, block, { capture: true });
        window.removeEventListener("pointerdown", blockPointer, { capture: true });
        document.documentElement.classList.remove("blacked-out");
        dark.remove();
        sfx.unsilence();
    };
    return dark;
}

/** The hidden spot between Home and Shop was clicked: show the code. */
async function revealCode() {
    if (document.querySelector(".code-reveal")) return;
    try {
        const { code, done, message } = await api("GET", "/secret-code/where");
        const box = document.createElement("div");
        box.className = "code-reveal";
        box.innerHTML = `<p${done ? ' class="deed"' : ""}>${esc(done ? message : code)}</p>`;
        // Click outside the code to close it (the code itself can be selected and copied).
        box.addEventListener("click", (e) => e.target === box && box.remove());
        document.body.append(box);
    } catch (err) {
        errorDialog(err);
    }
}

document.addEventListener("click", (e) => {
    if (e.target.closest?.(".between")) revealCode();
});

// Over the hidden spot the cursor stays as it is, with a blue glow behind it.
const spotGlow = document.createElement("div");
spotGlow.className = "spot-glow";
document.addEventListener("pointermove", (e) => {
    const over = Boolean(e.target.closest?.(".between"));
    if (over && !spotGlow.isConnected) document.body.append(spotGlow);
    if (!over && spotGlow.isConnected) spotGlow.remove();
    if (over) spotGlow.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
});

// What Elux says to each wrong code, one per try. The last one comes as the box disappears.
const WRONG_CODE_LINES = [
    "that is not it. i can still wait.",
    "no. that is not mine. look harder.",
    "wrong again. i am so tired of waiting.",
    "one more like that and i stop waiting for you.",
    "you were never going to find me.",
];
// The laugh is 2.2 s long; the run takes about 3/4 of it.
const RUN_MS = 1650;

/**
 * Do the Thing: the runner crosses the screen once, left to right, laughing, then is gone.
 * Click him on the way and he stops and stands there, alone, with everything else gone pitch
 * black and silent, and talks (RUN_DIALOGUE), one line after another on its own. After the last
 * one Fbay reloads, and Settings has a code box that wasn't there before.
 * That only happens on the clicker's screen.
 */
async function runAcross() {
    if (document.querySelector(".runner")) return;
    await Promise.all([...RUN_FRAMES, RUN_STAND].map((src) => new Promise((done) => Object.assign(new Image(), { onload: done, onerror: done, src }))));
    const runner = document.createElement("div");
    runner.className = "runner";
    runner.setAttribute("aria-hidden", "true");
    let frame = 0;
    runner.style.backgroundImage = `url("${RUN_FRAMES[0]}")`;
    document.body.append(runner);
    sfx.play("laugh");
    const step = setInterval(() => (runner.style.backgroundImage = `url("${RUN_FRAMES[(frame = 1 - frame)]}")`), 70);
    const run = runner.animate([{ transform: "translateX(-100%)" }, { transform: `translateX(${window.innerWidth}px)` }], { duration: RUN_MS, easing: "linear" });
    run.onfinish = run.oncancel = () => {
        clearInterval(step);
        runner.remove();
    };
    // Once the code has been found he just runs past: there's nothing left to catch him for.
    if (state.config?.codeFound) {
        runner.classList.add("uncatchable");
        return;
    }
    runner.addEventListener(
        "pointerdown",
        (e) => {
            e.preventDefault();
            e.stopPropagation();
            run.onfinish = run.oncancel = null;
            run.pause();
            clearInterval(step);
            runner.style.backgroundImage = `url("${RUN_STAND}")`;
            runner.classList.add("caught");
            const dark = blackOutPage();
            speak(dark, RUN_DIALOGUE, {
                onLine: (i) => i === RUN_DIALOGUE.length - 1 && localStorage.setItem(FOUND_HIM_KEY, String(state.config?.codeRound ?? "")),
                onEnd: () => location.reload(),
            });
        },
        { once: true }
    );
}

/**
 * Elux talks on a blacked-out screen: a beat after it goes black, each line pops up at the
 * bottom, stays long enough to read (longer lines longer) and is replaced by the next. Only the
 * first comes with a sound (the only sound left).
 * @param {HTMLElement} dark - From blackOutPage().
 * @param {string[]} lines - HTML.
 * @param {{onLine?: (i: number) => void, onEnd?: () => void}} [hooks]
 */
function speak(dark, lines, { onLine, onEnd } = {}) {
    const line = document.createElement("p");
    line.className = "blackout-line";
    line.setAttribute("role", "alert");
    dark.append(line);
    const say = (i) => {
        if (i >= lines.length) return onEnd?.();
        line.innerHTML = lines[i];
        line.classList.add("shown");
        if (i === 0) sfx.play("textShow", { evenWhenSilenced: true });
        onLine?.(i);
        setTimeout(() => say(i + 1), 2200 + 45 * line.textContent.length);
    };
    setTimeout(() => say(0), 1200);
}

// What Elux says when he comes back, once someone has found the code.
const RETURN_DIALOGUE = ["Well well well... so you have done it.", "I will come back to you.", "1/26/27, we will meet again.", "Soon."];

// The laugh is 2.2 s long; the screen comes back once it's over.
const LAUGH_MS = 2300;

/**
 * Someone found the code: every open Fbay screen goes black, Elux stands in the middle and
 * says RETURN_DIALOGUE. Then he vanishes, laughs in the dark, and the screen goes back to normal
 * (the hunt is over, so the hidden spot is gone).
 */
function eluxReturns() {
    if (document.querySelector(".blackout")) return;
    if (state.config) state.config.codeFound = true;
    const dark = blackOutPage();
    const elux = document.createElement("div");
    elux.className = "runner caught elux-center";
    elux.setAttribute("aria-hidden", "true");
    elux.style.backgroundImage = `url("${RUN_STAND}")`;
    document.body.append(elux);
    speak(dark, RETURN_DIALOGUE, {
        onEnd: () => {
            elux.remove();
            dark.replaceChildren();
            sfx.play("laugh", { evenWhenSilenced: true });
            setTimeout(() => {
                dark.restore();
                render();
            }, LAUGH_MS);
        },
    });
}

function connectStream() {
    stream?.close();
    stream = new EventSource("/api/stream");
    stream.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        if (msg.type === "notification") {
            state.unread += 1;
            renderChromeStatus();
            toast("Fbay", msg.text);
        } else if (msg.type === "announcement") {
            showAnnouncement(msg);
        } else if (msg.type === "banner") {
            showBanner(msg.banner);
        } else if (msg.type === "run") {
            runAcross();
        } else if (msg.type === "hunt-restart") {
            // An admin started the code hunt over: a new round, open again.
            if (state.config) Object.assign(state.config, { codeRound: msg.round, codeFound: false });
            renderNav();
            if ((location.hash || "").startsWith("#/settings")) render();
        } else if (msg.type === "blackout") {
            // Someone found the code: every screen goes black, Elux comes back, and the hunt is over.
            eluxReturns();
        } else if (msg.type === "balance") {
            refreshMe().catch(() => {});
        } else if (msg.type === "listing") {
            const h = location.hash || "#/";
            if (h === `#/listing/${msg.listingId}` || h.startsWith("#/shop") || h === "#/" || h === "" || h.startsWith("#/my")) scheduleRefresh();
        }
    };
}

/** Re-render after live changes, but never while the user is typing or in a dialog. */
function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
        const busy = document.querySelector(".overlay") || ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);
        if (busy) return scheduleRefresh();
        render();
    }, 500);
}

// Countdown timers tick in place.
setInterval(() => {
    document.querySelectorAll("[data-ends]").forEach((el) => {
        const ms = new Date(el.dataset.ends).getTime() - Date.now();
        el.textContent = timeLeft(el.dataset.ends);
        el.classList.toggle("soon", ms < 60_000);
    });
}, 1000);

/* Header buttons */

$("#btn-sound").onclick = () => {
    sfx.setMuted(!sfx.isMuted());
    renderChromeStatus();
    sfx.play("click");
};

$("#btn-settings").innerHTML = icon("gear", { size: 30 });
$("#cart-icon").innerHTML = icon("cart", { size: 30 });
$("#btn-cart").onclick = () => (location.hash = "#/cart");
$("#btn-settings").onclick = () => (location.hash = "#/settings");

$("#btn-notifications").onclick = async () => {
    const drawer = $("#drawer");
    if (!drawer.classList.contains("hidden")) {
        drawer.classList.add("hidden");
        sfx.play("homeClose");
        return;
    }
    sfx.play("homeOpen");
    const data = await api("GET", "/notifications");
    drawer.innerHTML = data.notifications.length
        ? data.notifications.map((n) => `<a class="notif${n.read ? "" : " unread"}" href="${n.listingId ? `#/listing/${n.listingId}` : String(n.type).startsWith("formhire") ? "#/formhire/orders" : "#/my"}">${esc(n.text)}<time>${ago(n.createdAt)}</time></a>`).join("")
        : `<div class="empty" style="padding:24px">No notifications yet.</div>`;
    drawer.classList.remove("hidden");
    if (data.unread) {
        await api("POST", "/notifications/read");
        state.unread = 0;
        renderChromeStatus();
    }
};

document.addEventListener("click", (e) => {
    const drawer = $("#drawer");
    if (!drawer.classList.contains("hidden") && !e.target.closest("#drawer, #btn-notifications")) drawer.classList.add("hidden");
});

// The tutorial (help.js), on whichever site you're on.
$("#btn-help").onclick = () => (location.hash = document.documentElement.dataset.site === "formhire" ? "#/formhire/help" : "#/help");

/* Boot */

const LOADING_TIPS = [
    "Bids cost nothing until you win. If someone outbids you, nothing is charged.",
    "Your PIN only goes to Formbar when you approve a payment, and is never saved.",
    "Tap Watch on a listing to keep an eye on it from My Fbay.",
    "Add Buy It Now items to your cart and buy them all with one PIN.",
    "Bids in the last 30 seconds of an auction add 30 more seconds.",
    "Turn on dark mode in Settings.",
    "Listed items are held safely by Fbay until they sell.",
    "Sellers can accept or decline your offers, and you can withdraw one while it is waiting.",
    "Auction winners have a day to pay for what they won.",
    "Rate the other side after a sale so others know who to trust.",
    "Trade offers can include items and digipogs together.",
    "My Fbay, Deliveries shows everything Fbay has sent you.",
    "Sellers who take offers show \"or Best Offer\" on their listings.",
];

/** Music for each page (see sfx.js). Pages not listed play the "other" track. */
// Formhire's pages and their tracks: a service and its form, requests, orders, and the rest (home, browse).
const FORMHIRE_MUSIC = { colors: "myFbay", gig: "formhireService", new: "formhireService", orders: "formhireOrders", order: "formhireOrders", requests: "formhireRequests", request: "formhireRequests" };
const MUSIC_BY_PAGE = { "": "shopping", shop: "shopping", cart: "cart", checkout: "cart", listing: "listing", sell: "selling", user: "rating", my: "myFbay", colors: "myFbay" };

/**
 * Which music track belongs to the current screen.
 * @param {string} [hash]
 * @returns {string} A track name from sfx.js MUSIC_TRACKS.
 */
function trackForHash(hash = location.hash) {
    const [page, sub = ""] = (hash || "#/").slice(2).split(/[/?]/);
    if (page === "formhire") return FORMHIRE_MUSIC[sub] || "formhireShopping";
    // Settings opened from Formhire stay on Formhire, with its own settings music.
    if (page === "settings" && document.documentElement.dataset.site === "formhire") return "formhireSettings";
    return MUSIC_BY_PAGE[page] || "other";
}

/**
 * The loading screen: real steps with a status line, a bar and a percentage that follow what has
 * actually loaded (downloads by their real size in bytes), and tips that change every few
 * seconds. There is no minimum time: it fades away as soon as everything is loaded.
 */
const loader = {
    startedAt: 0,
    total: 0,
    done: 0,
    // How far the step running now has got, in the same units as done.
    partial: 0,
    shown: 0,
    finished: false,
    tipTimer: 0,
    tipIndex: Math.floor(Math.random() * LOADING_TIPS.length),

    start() {
        this.startedAt = performance.now();
        this.showTip();
        this.tipTimer = setInterval(() => {
            this.tipIndex = (this.tipIndex + 1) % LOADING_TIPS.length;
            this.showTip();
        }, 3500);
        const tick = () => {
            if (!$("#splash")) return;
            // The bar only eases toward the real progress (so it doesn't jump), and never runs ahead of it.
            const real = this.total ? (this.done + this.partial) / this.total : 0;
            const target = this.finished ? 1 : Math.min(real, 0.99);
            this.shown += (target - this.shown) * 0.25;
            if (target - this.shown < 0.002) this.shown = target;
            $("#splash .loading-bar div").style.width = `${(this.shown * 100).toFixed(1)}%`;
            $("#splash-percent").textContent = `${Math.floor(this.shown * 100)}%`;
            if (this.finished && this.shown >= 1) return this.hide();
            requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    },

    showTip() {
        const el = $("#splash-tip");
        if (!el) return;
        el.classList.add("swap");
        setTimeout(() => {
            el.textContent = LOADING_TIPS[this.tipIndex];
            el.classList.remove("swap");
        }, 250);
    },

    /** @param {string} text */
    status(text) {
        const el = $("#splash .loading-text");
        if (el) el.textContent = text;
    },

    /**
     * Run one loading step and count it toward the bar.
     * @template T
     * @param {string} text - Status line while it runs.
     * @param {() => Promise<T>} fn
     * @param {number} [weight]
     * @returns {Promise<T>}
     */
    async step(text, fn, weight = 1) {
        this.status(text);
        try {
            return await fn();
        } finally {
            this.done += weight;
        }
    },

    /**
     * Download files into the browser cache. The bar moves with the bytes actually downloaded.
     * Failures are ignored: a missing sound should never block the shop.
     * @param {string} text
     * @param {string[]} urls
     * @param {number} weight - This step's share of the bar.
     * @returns {Promise<void>}
     */
    async files(text, urls, weight) {
        this.status(text);
        await preloadFiles(urls, (fraction) => (this.partial = fraction * weight));
        this.partial = 0;
        this.done += weight;
    },

    /** @param {boolean} [ok] - false leaves the error message showing instead of "Ready!". */
    finish(ok = true) {
        if (ok) this.status("Ready!");
        this.partial = 0;
        this.done = this.total;
        this.finished = true;
        // A hidden or covered window may not run animation frames, so the bar's last stretch can
        // stall; never keep a finished page waiting on it for more than half a second.
        setTimeout(() => this.hide(), 500);
    },

    hide() {
        clearInterval(this.tipTimer);
        sfx.loadingDone(trackForHash());
        const splash = $("#splash");
        if (!splash || splash.classList.contains("done")) return;
        splash.classList.add("done");
        setTimeout(() => splash.remove(), 900);
    },
};

setupFormhire({ api, chrome, state, view, requireLogin, refreshMe, loadDesigns, mountDesignPicker, MascotRig, pickListingImage, photoCredit, formDialog, adminStatLink });
drawSiteSwitch();

async function boot() {
    // Shares of the bar: the three quick server steps take 5% each, and the downloads (every sound
    // and this page's music, measured in bytes) the other 85%, since they are nearly all the wait.
    loader.total = 100;
    loader.start();
    sfx.attachGlobalSounds();
    // Opening Formhire, its loading screen plays Formhire's jingle.
    if (location.hash.startsWith("#/formhire")) sfx.loadingStart("formhireJingle");
    // Browsers only allow audio after the first click or key press; music starts then.
    const unlockAudio = () => sfx.unlock();
    document.addEventListener("pointerdown", unlockAudio, { once: true, capture: true });
    document.addEventListener("keydown", unlockAudio, { once: true, capture: true });
    let ok = true;
    try {
        state.config = await loader.step("Connecting to Fbay...", () => api("GET", "/config"), 5);
        freezeGifs();
        await loader.step("Checking your sign-in...", () => refreshMe().catch(() => {}), 5);
        connectStream();
        startBuddy();
        // Signed in here before but the Formbar sign-in ran out: renew it instead of showing the login page.
        if (!state.user && renewSignIn()) return;
        if (!state.user && !location.hash.startsWith("#/login") && !location.hash.startsWith("#/shop") && !location.hash.startsWith("#/listing") && !location.hash.startsWith("#/help") && !location.hash.startsWith("#/formhire")) {
            location.hash = "#/login";
        }
        await loader.files("Loading sounds and music...", [...sfx.soundFiles(), sfx.musicFile(trackForHash())], 85);
        await loader.step("Loading the shop...", () => render(), 5);
        askRules({ user: state.user, config: state.config, api }).catch((err) => console.error(err));
        rulesAgreed.then(catchUpAnnouncements).catch(() => {});
        loadBanner().catch(() => {});
    } catch (err) {
        ok = false;
        loader.status("Couldn't reach Fbay.");
        console.error(err);
    } finally {
        loader.finish(ok);
    }
}

boot();
