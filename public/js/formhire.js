// Formhire: Fbay's services marketplace. People offer a service (a "gig") and others order it for
// digipogs. Its own look (yellow) and its own logo; the switch in the top bar moves between Fbay and
// Formhire. Money works like Fbay: nothing is charged until the buyer approves the delivery.
import * as sfx from "./sfx.js";
import { appealBox } from "./appeals.js";
import { paintShowcase } from "./colors.js";
import { setupFormhireAdmin, renderFormhireAdmin } from "./formhire-admin.js";
import { setupRequests, renderRequests, renderRequestForm, renderRequest, requestCard, myRequestsBody, REQUEST_GUIDE } from "./formhire-requests.js";
import { esc, reviewList, profileHeader, dashHeader, groupedTabs, section, safeHref, fmt, pogs, ago, timeLeft, icon, avatar, art, feedbackBadge, starRating, starPicker, bindStarPickers, toast, dialog, confirm, errorDialog, pinPad, progress } from "./ui.js";

/** Filled in by setupFormhire() with app.js helpers (api, chrome, state...). */
let app = null;
const $ = (sel, root = document) => root.querySelector(sel);

/** Each category with the design symbol drawn on its tile. */
const CATEGORY_SYMBOLS = { games: "game", art: "pencil", sprites: "gem", coding: "key", music: "music", other: "gift" };

/** Ideas shown on the empty "Offer a Service" form. */
const TIER_NAMES = ["Basic", "Standard", "Premium"];
const TIER_HINTS = ["The simple version. e.g. One character, no background.", "A bit more. e.g. Two characters, colored.", "Everything. e.g. Full scene, background, 2 rounds of changes."];
const IDEAS = ["I will draw your profile picture", "I will add a level to your Formbar game", "I will fix bugs in your Formbar game", "I will draw sprites for your game", "I will make music for your game", "I will draw your OC"];

/** Formhire is new: it says BETA on its logo and on every page. */
const BETA_BADGE = `<span class="beta-badge" title="Formhire is in beta">Beta</span>`;
const BETA_NOTE = `<div class="beta-note">${BETA_BADGE}<span><b>Formhire is in beta.</b> It's new, so things might change or break. Found a problem? Tell an Fbay admin.</span></div>`;

/** Menu for the Formhire side of the top bar. */
export const FORMHIRE_NAV = [
    { href: "#/formhire", label: "Home", match: [""] },
    { href: "#/formhire/browse", label: "Browse", match: ["browse", "gig", "user"] },
    { href: "#/formhire/requests", label: "Requests", match: ["requests", "request"] },
    { href: "#/formhire/new", label: "Offer a Service", match: ["new", "edit"], signedIn: true },
    { href: "#/formhire/orders", label: "My Formhire", match: ["orders", "order"], signedIn: true },
    { href: "#/formhire/colors", label: "Color Shop", match: ["colors"] },
    { href: "#/formhire/admin", label: "Admin", match: ["admin"], admin: true },
];

/**
 * @param {Object} helpers - From app.js: api, chrome, state, view, requireLogin, refreshMe,
 *   loadDesigns, mountDesignPicker, spinner, mascotRig.
 */
export function setupFormhire(helpers) {
    app = helpers;
    setupFormhireAdmin(helpers);
    setupRequests(helpers, { photoStrip, reportUserFlow, categorySymbols: CATEGORY_SYMBOLS });
    // The beta note sits above every Formhire page (hidden on Fbay by formhire.css).
    app.view.insertAdjacentHTML("beforebegin", BETA_NOTE);
}

/* Which site is showing */

const LAST_KEY = "formhire.lastHash";

/**
 * Show Fbay or Formhire: the logo, the colors (Formhire loads Fbay's stylesheet turned gold, plus
 * formhire.css on top) and the switch in the top bar.
 * @param {"fbay"|"formhire"} site
 */
export function setSite(site) {
    const root = document.documentElement;
    if (site === "formhire") sessionStorage.setItem(LAST_KEY, location.hash);
    else sessionStorage.setItem(`${LAST_KEY}.fbay`, location.hash || "#/");
    if (root.dataset.site === site) return drawSiteSwitch();
    root.dataset.site = site;
    siteTransition(site);
    window.dispatchEvent(new CustomEvent("fbay:site", { detail: { site } }));
    $("#css-fbay").media = site === "formhire" ? "not all" : "all";
    $("#css-formhire-base").media = site === "formhire" ? "all" : "not all";
    drawSiteSwitch();
}

/**
 * A short loading screen between Fbay and Formhire: the other site's color sweeps in with its logo
 * and Market hopping over a loading bar, while the page and its colors switch underneath.
 * @param {"fbay"|"formhire"} site - The site being opened.
 */
let transitionId = 0;
function siteTransition(site) {
    // The first load has its own splash (app.js starts Formhire's jingle for it).
    if (document.querySelector("#splash:not(.done)")) return;
    document.querySelector(".site-transition")?.remove();
    const id = ++transitionId;
    const el = document.createElement("div");
    el.className = `site-transition to-${site}`;
    el.setAttribute("role", "status");
    el.setAttribute("aria-label", site === "formhire" ? "Opening Formhire" : "Opening Fbay");
    el.innerHTML = `<div class="st-card">
        <div class="st-logo"><img src="/img/${site}-logo.svg" alt="${site === "formhire" ? "Formhire" : "Fbay"}">${site === "formhire" ? BETA_BADGE : ""}</div>
        <div class="st-mascot"></div>
        <div class="st-bar"><i></i></div>
    </div>`;
    if (app?.MascotRig) {
        const rig = new app.MascotRig({ size: 70, move: "hop", quiet: true });
        el.querySelector(".st-mascot").append(rig.el);
    }
    document.body.append(el);
    sfx.play(site === "formhire" ? "slideRight" : "slideLeft");
    // The loading screen's music (Formhire's jingle when opening Formhire) plays while it shows,
    // then the new site's music comes in.
    sfx.loadingStart(site === "formhire" ? "formhireJingle" : "loading");
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    setTimeout(() => el.classList.add("out"), reduce ? 400 : 1700);
    setTimeout(() => {
        el.remove();
        // A newer switch has its own loading screen and finishes the music itself.
        if (id === transitionId) sfx.loadingDone();
    }, reduce ? 700 : 2150);
}

/** The two logos in the top-left corner. The one showing is big; tap the other to switch. */
export function drawSiteSwitch() {
    const site = document.documentElement.dataset.site === "formhire" ? "formhire" : "fbay";
    const fbayBack = sessionStorage.getItem(`${LAST_KEY}.fbay`) || "#/";
    const formhireBack = sessionStorage.getItem(LAST_KEY) || "#/formhire";
    const btn = (key, href, label, src) =>
        `<a class="site-logo ${key}${site === key ? " current" : ""}" href="${site === key ? (key === "fbay" ? "#/" : "#/formhire") : href}" data-sfx="${site === key ? "homeClose" : "select"}"
            title="${site === key ? `${label} home` : `Switch to ${label}`}"${site === key ? ' aria-current="true"' : ""}><img src="${src}" alt="${label}">${key === "formhire" ? BETA_BADGE : ""}</a>`;
    // On an admin panel, the switch goes to the other site's admin panel.
    const hash = location.hash || "#/";
    const toFbay = hash.startsWith("#/formhire/admin") ? "#/admin" : fbayBack.startsWith("#/formhire") ? "#/" : fbayBack;
    const toFormhire = hash.startsWith("#/admin") ? "#/formhire/admin" : formhireBack.startsWith("#/formhire") ? formhireBack : "#/formhire";
    $("#site-switch").innerHTML = btn("fbay", toFbay, "Fbay", "/img/fbay-logo.svg") + btn("formhire", toFormhire, "Formhire", "/img/formhire-logo.svg");
}

/* Bits */

/** A service, drawn like an Fbay listing card. */
/** "or 5 Robotics Club Share", for a service that also takes pool shares. */
const sharesLine = (g) => (g.shares ? `<span class="fv-shares-chip" title="Also takes pool shares">${icon("pog", { size: 14 })} or ${g.tiers.length > 1 ? "from " : ""}${fmt(g.shares.price)} × ${esc(g.shares.name)}</span>` : "");

/** What an order costs, in digipogs or pool shares. */
const orderPrice = (o) => (o.shares ? `<span class="fv-price">${fmt(o.shares.quantity)} <small>× ${esc(o.shares.name)}</small></span>` : `<span class="fv-price">${fmt(o.price)} <small>Digipogs</small></span>`);

function gigCard(g) {
    return `<a class="card hoverable listing-card" href="#/formhire/gig/${g.id}">
        ${art({ name: g.title, image: g.image, gif: g.gif })}
        <div class="info">
            <div class="title">${esc(g.title)}</div>
            <div class="meta">
                <div class="seller">${esc(g.seller.displayName)} ${feedbackBadge(g.seller.feedback)}</div>
                <div><span class="type-chip">${esc(g.categoryLabel)}</span>${g.status === "paused" ? ` <span class="type-chip status">paused</span>` : ""} <span class="muted">Delivered in ${g.deliveryDays} day${g.deliveryDays === 1 ? "" : "s"}</span></div>
            </div>
            <div class="bottom-row"><span class="muted">${g.orders ? `${g.orders} done` : ""}</span><span class="price">${g.tiers.length > 1 ? `<small>From</small> ` : ""}<b>${fmt(g.price)}</b> Digipogs</span></div>
            ${g.shares ? `<div class="fv-card-shares">${sharesLine(g)}</div>` : ""}
        </div>
    </a>`;
}

/** Small tile for the home screen, like Fbay's. */
const miniGig = (g) => `<a class="card hoverable mini-card" href="#/formhire/gig/${g.id}">${art({ name: g.title, image: g.image, gif: g.gif })}<div class="t">${esc(g.title)}</div><div class="p">${g.tiers.length > 1 ? "From " : ""}${fmt(g.price)} Digipogs</div></a>`;

const grid = (gigs, empty) => (gigs.length ? `<div class="listing-list">${gigs.map(gigCard).join("")}</div>` : `<div class="empty">${empty}</div>`);

/** A category's symbol, for the home menu tiles. */
function categoryIcon(key) {
    const sym = app.state.designs?.symbols.find((x) => x.key === CATEGORY_SYMBOLS[key]);
    return sym ? `<svg viewBox="0 0 24 24" width="54" height="54" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${sym.svg}</svg>` : "";
}

function statusPill(o) {
    return `<span class="fv-status ${o.status}">${esc(o.statusLabel)}</span>`;
}

function orderRow(o) {
    const who = o.role === "seller" ? `for ${esc(o.buyer.displayName)}` : `from ${esc(o.seller.displayName)}`;
    let when = `ordered ${ago(o.createdAt)}`;
    if (o.status === "active" && o.dueAt) when = `due in <span class="countdown" data-ends="${esc(o.dueAt)}">${timeLeft(o.dueAt)}</span>`;
    if (o.status === "delivered" && o.payBy) when = `delivered ${ago(o.deliveredAt)}`;
    const todo = (o.role === "seller" && ["requested", "active"].includes(o.status)) || (o.role === "buyer" && ["delivered", "unpaid"].includes(o.status));
    return `<a class="card hoverable fv-order${todo ? " todo" : ""}" href="#/formhire/order/${o.id}">
        <img class="fv-order-pic" src="${esc(o.image)}" alt="">
        <div class="fv-order-info"><div class="fv-order-title">${esc(o.title)}${o.tier && o.tier.key !== "basic" ? ` <span class="fv-tier-pill">${esc(o.tier.name)}</span>` : ""}</div><div class="muted">${who} · ${when}</div></div>
        ${statusPill(o)}
        ${orderPrice(o)}
    </a>`;
}

/**
 * Report someone to the admins: pick a reason, add details.
 * @param {{id: number, displayName: string}} user
 * @param {string} place - Where they did it, such as "Formhire order #3".
 */
export async function reportUserFlow(user, place = "") {
    if (!app.requireLogin()) return;
    let reasons;
    try {
        ({ reasons } = await app.api("GET", "/reports/reasons"));
    } catch (err) {
        return errorDialog(err);
    }
    const form = { reason: "", details: "" };
    const choice = await dialog({
        title: `Report ${user.displayName}`,
        body: `<p>Tell the Fbay admins what happened. ${esc(user.displayName)} won't see who reported them.</p>
            <div class="report-reasons">${Object.entries(reasons)
                .map(([k, l]) => `<label class="check"><input type="radio" name="report-reason" value="${k}"> ${esc(l)}</label>`)
                .join("")}</div>
            <textarea class="field" id="report-details" rows="3" maxlength="500" placeholder="What happened? (optional)" style="width:100%;margin-top:10px"></textarea>`,
        actions: [
            { label: "Cancel", value: null },
            { label: "Send Report", value: "send", danger: true },
        ],
        onMount: (el) => {
            el.querySelectorAll("[name=report-reason]").forEach((r) => (r.onchange = () => (form.reason = r.value)));
            el.querySelector("#report-details").oninput = (e) => (form.details = e.target.value);
        },
    });
    if (choice !== "send") return;
    if (!form.reason) return errorDialog(new Error("Pick a reason first."));
    try {
        await app.api("POST", `/users/${user.id}/report`, { ...form, place });
        toast("Report sent", "Thanks. The admins will look at it.");
    } catch (err) {
        errorDialog(err);
    }
}

/** Formhire's guide, the same kind as Fbay's "How Fbay works" (the top bar's ? button opens it on Formhire). */
export function showFormhireGuide() {
    const c = app.state.config || {};
    return dialog({
        title: "How Formhire works",
        left: true,
        body: `<ul class="help-list">
            <li><b>Services</b>: people offer to work on your Formbar games, draw you things, make sprites, code or music, for digipogs. Each service has a price and a delivery time.</li>
            <li><b>Ordering</b>: tap Order and tell the seller what you need. <b>Nothing is charged when you order.</b> Your PIN is only checked so the seller knows you can pay.</li>
            <li><b>The seller accepts or declines.</b> Once they accept, the delivery clock starts. Either of you can cancel before the work is delivered, and nothing is charged.</li>
            <li><b>Messages</b>: each order has its own chat, so you can share ideas and answer questions while the work is being done.</li>
            <li><b>Delivery</b>: the seller sends the finished work with a note and a link to it.</li>
            <li><b>Approve and pay, or ask for changes.</b> If you're happy, approve it and pay with your PIN. If not, ask for changes and the order goes back to the seller.</li>
            <li>Buyers have <b>${c.paymentHours ?? 24} hours</b> to pay after a delivery. After that, the seller can report it: the order shows as unpaid on the buyer's profile, the buyer gets a <b>1-star rating</b>, and they're <b>banned from Formhire until they pay</b>. The ban lifts by itself as soon as they pay what they owe, or if their appeal is accepted. The same goes for not picking a winner on your request in time.</li>
            <li>Every payment includes the <b>${c.taxPercent ?? 10}% Fbay sales tax</b>, paid into Formbar pool #${c.taxPoolId ?? 77}. Formbar also takes its own ${c.formbarTransferTaxPercent ?? 10}% on every digipog transfer.</li>
            <li><b>Rate the seller</b> when you pay, so others know who to trust.</li>
            <li><b>Keep it friendly.</b> Messages are checked. Anything inappropriate isn't sent, and the sender is banned from Fbay for 2 hours. Phone numbers and email addresses can't be sent either.</li>
            <li><b>One account, one profile.</b> Your Formhire profile is your Fbay profile: the same picture, and one star rating made from your Fbay ratings and Formhire reviews together. Switch between the two with the Fbay / Formhire buttons on any profile.</li>
            <li>Someone being rude or not doing the work? Use <b>Report</b> on their profile, service or order and the Fbay admins will look at it.</li>
            ${REQUEST_GUIDE.map((t) => `<li>${t}</li>`).join("")}
            <li>Check <b>My Formhire</b> for everything you're buying and selling, and use <b>Offer a Service</b> to start earning.</li>
        </ul>`,
    });
}

const WELCOMED_KEY = "formhire.welcomed";

/** The first time someone opens Formhire: welcome them and warn them it's in beta. */
async function welcomeOnce() {
    if (localStorage.getItem(WELCOMED_KEY)) return;
    localStorage.setItem(WELCOMED_KEY, "1");
    const pick = await dialog({
        title: "Welcome to Formhire!",
        body: `<p>${BETA_BADGE}</p>
            <p><b>Formhire is in beta testing, so be warned!</b> Things might change, break or get reset while we work on it.</p>
            <p>Here people work on your Formbar games, draw you stuff and more, for digipogs.</p>`,
        actions: [
            { label: "How It Works", value: "guide" },
            { label: "Let's Go!", value: true, primary: true },
        ],
    });
    if (pick === "guide") showFormhireGuide();
}

/* Pages */

/**
 * Draw a Formhire page.
 * @param {string[]} parts - The hash path after "formhire".
 * @param {URLSearchParams} params
 */
export async function renderFormhire(parts, params) {
    await app.loadDesigns().catch(() => null);
    // Banned from Formhire: like an Fbay ban, Formhire is off limits, except the pages to pay what they owe.
    const banned = app.state.user ? await app.api("GET", "/formhire/me/ban").catch(() => null) : null;
    if (banned?.ban && !WHILE_BANNED.includes(parts[0])) return renderBanned(banned);
    await drawPage(parts, params);
    if (banned?.ban) app.view.insertAdjacentHTML("afterbegin", `<div class="fv-ban-note">${icon("warning", { size: 22 })}<div><b>You're banned from Formhire.</b> ${banned.ban.untilPaid ? "Pay what you owe and your ban lifts by itself." : "You can only pay what you owe."}</div></div>`);
    welcomeOnce();
}

/** Pages someone banned from Formhire can still open, to pay what they owe. */
const WHILE_BANNED = ["order", "request", "orders"];

/**
 * The screen someone banned from Formhire sees, laid out like Fbay's error screen: why, how long,
 * and what they still owe (they can still pay that; a ban for not paying lifts once they have).
 * @param {{ban: {message: string}, owed: Array<{kind: string, title: string, href: string}>}} data
 */
function renderBanned({ ban, owed }) {
    app.chrome({ title: "Banned", back: null, header: false });
    app.view.innerHTML = `<div class="wii-error fv-banned" role="alert">
        <div class="wii-menu-head">
            <h1 class="wii-menu-title"><img class="wii-menu-logo" src="/img/formhire-logo.svg" alt="formhire"><span>Services</span></h1>
        </div>
        <div class="wii-error-body">
            <div class="wii-error-mascot"></div>
            <p class="error-code">Banned</p>
            <p>${esc(ban.message)}</p>
            ${
                owed.length
                    ? `<div class="panel appeal-box appeal-owed" id="fv-owed">
                        <div class="appeal-head"><b>${ban.untilPaid ? "Pay to lift your ban" : "Pay what you owe"}</b></div>
                        <p class="muted">${ban.untilPaid ? "Pay for what you owe and your ban lifts right away." : "You can still pay for work that was delivered to you."}</p>
                        ${owed
                            .map(
                                (o) => `<div class="appeal-owed-row"><div><b>${esc(o.title)}</b><div class="muted" style="font-size:13px">${o.kind === "request" ? "Your request: pick a winner and pay the reward" : "Delivered to you"}</div></div>
                                ${
                                    o.kind === "request"
                                        ? `<a class="btn primary" href="${esc(o.href)}" data-sfx="select">Pick a Winner</a>`
                                        : `<button class="btn primary" type="button" data-pay-order="${o.id}" data-sfx="select">Pay ${o.priceText ? esc(o.priceText) : `${o.price} Digipogs`}</button>`
                                }</div>`
                            )
                            .join("")}
                    </div>`
                    : ""
            }
            <div class="fv-appeal" id="fv-appeal"></div>
        </div>
        <div class="wii-error-foot">
            <a class="wii-wide" href="#/" data-sfx="close">Back to Fbay</a>
        </div>
    </div>`;
    app.view.querySelectorAll("[data-pay-order]").forEach((b) => {
        b.onclick = async () => {
            const pin = await pinPad("Enter your Formbar PIN to approve the work and pay for it.");
            if (!pin) return;
            b.disabled = true;
            try {
                await app.api("POST", `/formhire/orders/${b.dataset.payOrder}/approve`, { pin });
                const now = await app.api("GET", "/formhire/me/ban");
                // The "ban is lifted" notification pops up on its own.
                if (!now.ban) return renderFormhire([""], new URLSearchParams());
                toast("Paid", "Thanks for paying.");
                renderBanned(now);
            } catch (err) {
                b.disabled = false;
                errorDialog(err);
            }
        };
    });
    appealBox($("#fv-appeal"), "formhire", app.api);
    if (app.MascotRig) app.view.querySelector(".wii-error-mascot").append(new app.MascotRig({ size: 80, move: "dizzy", quiet: true }).el);
    sfx.play("error");
}

async function drawPage(parts, params) {
    const page = parts[0] || "";
    if (!page) return renderHome();
    if (page === "browse") return renderBrowse(params);
    if (page === "gig" && parts[2] === "edit") return renderGigForm(Number(parts[1]));
    if (page === "gig") return renderGig(Number(parts[1]));
    if (page === "new") return renderGigForm(null);
    if (page === "orders") return renderOrders(params.get("tab") || "buying");
    if (page === "order") return renderOrder(Number(parts[1]));
    if (page === "requests") return parts[1] === "new" ? renderRequestForm() : renderRequests(params);
    if (page === "request") return renderRequest(Number(parts[1]));
    if (page === "admin") return renderFormhireAdmin(parts[1], params);
    if (page === "user") return renderSeller(Number(parts[1]));
    throw Object.assign(new Error("There's no Formhire page at this address."), { status: 404 });
}

async function renderHome() {
    app.chrome({ title: "Home", back: null, header: false });
    const user = app.state.user;
    const data = await app.api("GET", "/formhire/gigs?sort=new");
    // The same main menu as Fbay's home, for services.
    const tile = (key, tip) => `<a class="wii-tile" href="#/formhire/browse?category=${key}" data-sfx="select"><span class="wii-tip">${tip}</span><span class="wii-tile-icon">${categoryIcon(key)}</span>${esc(data.categories[key])}</a>`;
    app.view.innerHTML = `<div class="home">
        <div class="wii-menu">
            <div class="wii-menu-head">
                <h1 class="wii-menu-title"><img class="wii-menu-logo" src="/img/formhire-logo.svg" alt="formhire"><span>Services</span>${BETA_BADGE}</h1>
                <span class="wii-menu-hello">${user ? `Welcome back, ${esc(user.displayName)}!` : "Get your games worked on and art drawn for you"}</span>
            </div>
            <div class="wii-tiles">
                ${tile("music", "Songs, sound effects, jingles")}
                ${tile("art", "Commissions, drawings, avatars, logos")}
                ${tile("sprites", "Characters, items, tiles")}
            </div>
            <div class="fv-wide-row">
                <a class="wii-wide" href="#/formhire/browse" data-sfx="select">Browse Services<small>Hire someone for a job</small></a>
                <a class="wii-wide rq-wide" href="#/formhire/requests" data-sfx="select">Request Board<small>Post a task with a reward</small></a>
            </div>
            <div class="wii-pills">
                <a class="wii-pill-btn" href="#/formhire/orders">My Formhire</a>
                <a class="wii-pill-btn" href="#/formhire/new">Offer a Service</a>
                <a class="wii-pill-btn" href="#/settings">Settings</a>
            </div>
            <div class="wii-menu-foot">
                <a class="wii-foot-btn" href="#/">Back to Fbay</a>
                ${user ? `<div class="points"><div class="amount">${fmt(app.state.digipogs)}</div><div class="label">Digipogs</div></div>` : `<a class="wii-foot-btn" href="#/login">Sign In</a>`}
                <button class="wii-foot-btn" id="fv-guide" type="button">How It Works</button>
            </div>
        </div>
        ${data.gigs.length ? `<div class="ending-strip"><div class="section-title">New Services</div><div class="mini-grid">${data.gigs.slice(0, 4).map(miniGig).join("")}</div></div>` : ""}
    </div>`;
    $("#fv-guide").onclick = showFormhireGuide;
}

async function renderBrowse(params) {
    const q = params.get("q") || "";
    const category = params.get("category") || "";
    const sort = params.get("sort") || "new";
    const data = await app.api("GET", `/formhire/gigs?${new URLSearchParams({ q, category, sort })}`);
    const title = category ? data.categories[category] || "Browse" : q ? `"${q}"` : "All Services";
    app.chrome({ title, back: "#/formhire", backLabel: "Home" });
    const link = (over) => `#/formhire/browse?${new URLSearchParams(Object.fromEntries(Object.entries({ q, category, sort, ...over }).filter(([, v]) => v)))}`;
    app.view.innerHTML = `<div class="filters">
            <form class="search-box" id="fv-search" role="search">
                <input class="field search" name="q" type="search" value="${esc(q)}" placeholder="Search Formhire..." aria-label="Search services">
                <button class="btn search-btn" type="submit" data-sfx="select">${icon("search", { size: 22 })}<span>Search</span></button>
            </form>
            <select class="field" name="category" form="fv-search"><option value="">All categories</option>${Object.entries(data.categories)
                .map(([k, l]) => `<option value="${k}"${k === category ? " selected" : ""}>${esc(l)}</option>`)
                .join("")}</select>
            <select class="field" name="sort" form="fv-search">${[["new", "Newest"], ["top", "Top rated"], ["cheap", "Price: low to high"], ["fast", "Fastest delivery"]]
                .map(([k, l]) => `<option value="${k}"${k === sort ? " selected" : ""}>${l}</option>`)
                .join("")}</select>
        </div>
        ${grid(data.gigs, `Nothing here yet.${app.state.user ? `<br><a href="#/formhire/new">Offer this service yourself</a>` : ""}`)}`;
    const form = $("#fv-search");
    form.onsubmit = (e) => {
        e.preventDefault();
        const f = new FormData(form);
        location.hash = link({ q: f.get("q").trim(), category: f.get("category"), sort: f.get("sort") });
    };
    app.view.querySelectorAll("select[form=fv-search]").forEach((sel) => (sel.onchange = () => form.requestSubmit()));
}

async function renderGig(id) {
    const data = await app.api("GET", `/formhire/gigs/${id}`);
    const g = data.gig;
    const s = data.seller;
    const me = app.state.user;
    app.chrome({ title: g.title, back: () => (history.length > 1 ? history.back() : (location.hash = "#/formhire/browse")) });
    let action;
    if (data.mine) {
        action = `<a class="btn wide" href="#/formhire/gig/${g.id}/edit">Edit service</a>
            <button class="btn wide" id="fv-pause">${g.status === "paused" ? "Start taking orders again" : "Pause new orders"}</button>
            <button class="btn wide danger" id="fv-remove">Remove service</button>`;
    } else if (!me) {
        action = `<a class="btn primary big wide" href="#/login?next=${encodeURIComponent(location.hash)}">Sign in to order</a>`;
    } else {
        action = `<button class="btn primary wide fv-order-btn" id="fv-order">Order</button>`;
    }
    if (me && !data.mine) action += `<button class="btn small fv-report" id="fv-report">${icon("warning", { size: 16 })} Report seller</button>`;
    app.view.innerHTML = `<div class="fv-gig">
        <div class="fv-gig-main">
            <div class="fv-gig-cat"><a href="#/formhire/browse?category=${esc(g.category)}">${esc(g.categoryLabel)}</a></div>
            <a class="fv-gig-seller" href="#/formhire/user/${s.id}">${avatar(s.displayName, { url: s.avatar })}<span><b>${esc(s.displayName)}</b><br>${feedbackBadge(s.rating)}</span></a>
            <div class="fv-gig-pic" id="fv-gig-main"><img src="${esc(g.photos[0]?.url || g.image)}" alt=""></div>
            ${g.photos.length ? `<div class="photo-credit" id="fv-gig-credit">${app.photoCredit(g.photos[0])}</div>` : ""}
            ${g.photos.length > 1 ? `<div class="gallery-thumbs">${g.photos.map((p, i) => `<button class="gallery-thumb${i === 0 ? " active" : ""}" data-photo="${i}" aria-label="Picture ${i + 1}"><img src="${esc(p.thumb)}" alt=""></button>`).join("")}</div>` : ""}
            <div class="section-title">About this service</div>
            <div class="panel fv-desc">${esc(g.description)}</div>
            <div class="section-title">Reviews ${g.rating.count ? `<span class="muted" style="font-size:16px">${starRating(g.rating.average, 16)} ${g.rating.average.toFixed(1)} (${g.rating.count})</span>` : ""}</div>
            ${reviewList(data.reviews, { site: false, empty: "No reviews yet." })}
        </div>
        <aside class="fv-gig-side">
            <div class="panel fv-buybox">
                ${g.status === "paused" ? `<div class="fv-paused-note">This service is paused. ${data.mine ? "Nobody can order it until you start it again." : ""}</div>` : ""}
                ${g.tiers.length > 1 ? `<div class="fv-tier-tabs" role="tablist">${g.tiers.map((t, i) => `<button type="button" class="fv-tier-tab${i === 0 ? " active" : ""}" data-tier="${i}" role="tab">${esc(t.name)}</button>`).join("")}</div>` : ""}
                <div id="fv-tier-body"></div>
                <ul class="fv-facts">
                    <li>${icon("lock", { size: 18 })} Pay only when you approve the work</li>
                    <li>${icon("check", { size: 18 })} ${g.orders} order${g.orders === 1 ? "" : "s"} completed</li>
                </ul>
                ${action}
            </div>
        </aside>
        ${data.moreFromSeller.length ? `<div class="fv-more"><div class="section-title">More from ${esc(s.displayName)}</div>${grid(data.moreFromSeller, "")}</div>` : ""}
    </div>`;
    // Tiers: the buy box shows one at a time, like Fiverr's packages.
    let tier = g.tiers[0];
    const drawTier = () => {
        $("#fv-tier-body").innerHTML = `<div class="fv-buybox-price">${fmt(tier.price)} <small>Digipogs</small></div>
            ${g.shares ? `<div class="fv-buybox-shares">${icon("pog", { size: 18 })} or pay <b>${fmt(tier.sharePrice)} × ${esc(g.shares.name)}</b></div>` : ""}
            ${tier.details ? `<p class="fv-tier-details">${esc(tier.details)}</p>` : ""}
            <div class="fv-tier-days">${icon("box", { size: 18 })} Delivered in ${tier.deliveryDays} day${tier.deliveryDays === 1 ? "" : "s"}</div>`;
        if ($("#fv-order")) $("#fv-order").textContent = g.tiers.length > 1 ? `Order ${tier.name}` : `Order for ${fmt(tier.price)} Digipogs`;
    };
    drawTier();
    app.view.querySelectorAll(".fv-tier-tab").forEach(
        (b) =>
            (b.onclick = () => {
                tier = g.tiers[Number(b.dataset.tier)];
                app.view.querySelectorAll(".fv-tier-tab").forEach((x) => x.classList.toggle("active", x === b));
                sfx.play("select");
                drawTier();
            })
    );
    $("#fv-order") && ($("#fv-order").onclick = () => orderFlow(g, tier));
    app.view.querySelectorAll("[data-photo]").forEach(
        (b) =>
            (b.onclick = () => {
                const p = g.photos[Number(b.dataset.photo)];
                $("#fv-gig-main").innerHTML = `<img src="${esc(p.url)}" alt="">`;
                $("#fv-gig-credit").innerHTML = app.photoCredit(p);
                app.view.querySelectorAll("[data-photo]").forEach((x) => x.classList.toggle("active", x === b));
            })
    );
    $("#fv-report") && ($("#fv-report").onclick = () => reportUserFlow(s, `Formhire service #${g.id}`));
    $("#fv-pause") &&
        ($("#fv-pause").onclick = async () => {
            try {
                await app.api("POST", `/formhire/gigs/${g.id}/status`, { status: g.status === "paused" ? "active" : "paused" });
                sfx.play("success");
                renderGig(id);
            } catch (err) {
                errorDialog(err);
            }
        });
    $("#fv-remove") &&
        ($("#fv-remove").onclick = async () => {
            if (!(await confirm("Remove this service?", "<p>It won't show on Formhire anymore. Orders already placed carry on.</p>", "Remove", "Keep it"))) return;
            try {
                await app.api("POST", `/formhire/gigs/${g.id}/status`, { status: "removed" });
                location.hash = "#/formhire/orders?tab=services";
            } catch (err) {
                errorDialog(err);
            }
        });
}

async function orderFlow(g, tier = g.tiers[0]) {
    let requirements = "";
    let payWith = "digipogs";
    const cost = () => (payWith === "shares" ? `${fmt(tier.sharePrice)} × ${esc(g.shares.name)}` : pogs(tier.price));
    const result = await dialog({
        title: g.tiers.length > 1 ? `Order ${tier.name}: "${g.title}"` : `Order "${g.title}"`,
        className: "fv-dialog",
        body: `<p>Tell ${esc(g.seller.displayName)} what you need. They'll accept the order, do the work and deliver it within ${tier.deliveryDays} day${tier.deliveryDays === 1 ? "" : "s"}.</p>
            <textarea class="field" id="fv-req" rows="5" maxlength="500" placeholder="Details, ideas, links to examples..."></textarea>
            ${g.shares ? `<div class="fv-paywith"><b>Pay with</b>
                <label><input type="radio" name="fv-pay" value="digipogs" checked> ${pogs(tier.price)}</label>
                <label><input type="radio" name="fv-pay" value="shares"> <span>${fmt(tier.sharePrice)} × ${esc(g.shares.name)}<br><small class="muted">Pool shares from your Formbar inventory. Not taxed.</small></span></label></div>` : ""}
            <p class="muted" style="font-size:14px">Nothing is charged now. You pay <b id="fv-cost">${cost()}</b> when you approve the delivery. Your PIN is checked so the seller knows you can pay.</p>`,
        actions: [
            { label: "Cancel", value: null },
            { label: "Next", value: "next", primary: true },
        ],
        onMount: (el) => {
            el.querySelector("#fv-req").oninput = (e) => (requirements = e.target.value);
            el.querySelectorAll("[name=fv-pay]").forEach((r) => (r.onchange = () => ((payWith = r.value), (el.querySelector("#fv-cost").innerHTML = cost()))));
        },
    });
    if (result !== "next") return;
    if (!requirements.trim()) return errorDialog(new Error("Tell the seller what you need first."));
    const pin = await pinPad(`Enter your Formbar PIN. Nothing is charged until you approve the work.`);
    if (!pin) return;
    const wait = progress("Placing your order...", "Checking with Formbar.");
    try {
        const { order } = await app.api("POST", `/formhire/gigs/${g.id}/order`, { requirements, pin, payWith, tier: tier.key });
        await wait.finish();
        sfx.play("success");
        location.hash = `#/formhire/order/${order.id}`;
        toast("Order placed!", `${g.seller.displayName} will see it now.`);
    } catch (err) {
        wait.close();
        errorDialog(err);
    }
}

/**
 * Up to 4 pictures, picked like an Fbay listing's (photo library, symbols and colors, GIFs).
 * @param {HTMLElement} el - Where the strip goes.
 * @param {Object[]} [start] - Pictures it already has.
 * @param {() => string} searchFor - What to search the photo library for first.
 * @returns {Object[]} The pictures (kept up to date as they change).
 */
function photoStrip(el, start, searchFor) {
    const photos = [...(start || [])];
    const draw = () => {
        el.innerHTML =
            photos
                .map(
                    (p, i) => `<div class="photo-slot" title="${esc(p.gif ? `GIF from ${p.source?.name || "the web"}` : p.credit ? `${p.alt || "Photo"} (by ${p.credit.name})` : p.alt || "Symbol and color")}"><img src="${esc(p.thumb)}" alt="Picture ${i + 1}">${i === 0 ? `<span class="cover-tag">Cover</span>` : ""}
                    <button type="button" class="photo-remove" data-remove="${i}" aria-label="Remove picture ${i + 1}">${icon("close", { size: 16 })}</button></div>`
                )
                .join("") + (photos.length < 4 ? `<button type="button" class="btn photo-add" data-photo-add>${icon("picture", { size: 30 })}<span>Add picture</span></button>` : "");
        const add = el.querySelector("[data-photo-add]");
        if (add)
            add.onclick = async () => {
                const photo = await app.pickListingImage(searchFor(), photos.map((p) => p.id));
                if (photo && photos.length < 4 && !photos.some((p) => p.id === photo.id)) {
                    photos.push(photo);
                    draw();
                }
            };
        el.querySelectorAll("[data-remove]").forEach(
            (b) =>
                (b.onclick = () => {
                    photos.splice(Number(b.dataset.remove), 1);
                    draw();
                })
        );
    };
    draw();
    return photos;
}

async function renderGigForm(id) {
    if (!app.requireLogin()) return;
    const editing = Boolean(id);
    const g = editing ? (await app.api("GET", `/formhire/gigs/${id}`)).gig : null;
    const cats = (await app.api("GET", "/formhire/gigs?category=none")).categories;
    app.chrome({
        title: editing ? "Edit Service" : "Offer a Service",
        back: editing ? `#/formhire/gig/${id}` : "#/formhire",
        right: `<button class="btn primary" id="fv-save">${editing ? "Save" : "Post Service"}</button>`,
    });
    const idea = IDEAS[Math.floor(Math.random() * IDEAS.length)];
    app.view.innerHTML = `<form class="fv-form" id="fv-form">
        <div class="panel">
            <label>Title<input class="field" name="title" maxlength="80" required value="${esc(g?.title || "")}" placeholder="${esc(idea)}"></label>
            <label>Category<select class="field" name="category">${Object.entries(cats).map(([k, l]) => `<option value="${k}"${g?.category === k ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></label>
            <label>What you'll do<textarea class="field" name="description" rows="6" maxlength="1500" required placeholder="What's included, what you need from the buyer, and anything they should know.">${esc(g?.description || "")}</textarea></label>
        </div>
        <div class="section-title">Tiers</div>
        <p class="muted" style="margin:-4px 0 10px">Offer up to 3 tiers at different prices, like a small, medium and large version of your service. Basic is required. Fbay's ${app.state.config.taxPercent ?? 10}% sales tax comes out of the price when the buyer pays, like any sale on Fbay.</p>
        <div class="fv-tier-edit-grid">${TIER_NAMES.map((name, i) => {
            const t = g?.tiers?.[i];
            const on = i === 0 || Boolean(t);
            const start = t || [{ price: 50, deliveryDays: 3 }, { price: 100, deliveryDays: 4 }, { price: 180, deliveryDays: 6 }][i];
            return `<div class="panel fv-tier-edit${on ? "" : " off"}" data-tier="${i}">
                <div class="fv-tier-edit-head"><b>${name}</b>${i ? `<label class="fv-tier-toggle"><input type="checkbox" data-tier-on="${i}"${on ? " checked" : ""}> Offer it</label>` : `<span class="muted">Required</span>`}</div>
                <label>What's included<textarea class="field" name="t${i}-details" rows="3" maxlength="300" placeholder="${esc(TIER_HINTS[i])}">${esc(t?.details || "")}</textarea></label>
                <div class="fv-form-row">
                    <label>Price (digipogs)<input class="field" name="t${i}-price" type="number" min="1" max="100000" value="${start.price}"></label>
                    <label>Days<input class="field" name="t${i}-days" type="number" min="1" max="30" value="${start.deliveryDays}"></label>
                </div>
                <label class="fv-tier-share">Price in shares<input class="field" name="t${i}-shares" type="number" min="1" max="100000" value="${t?.sharePrice ?? i + 1}"></label>
            </div>`;
        }).join("")}</div>
        <div class="section-title">Pictures</div>
        <div class="panel"><div class="photos-label">Up to 4 photos from the ${esc(app.state.config.stockPhotos || "stock")} photo library, symbols and colors, or GIFs, like an Fbay listing. The first one is the cover. <span class="muted">(optional)</span></div><div class="photo-strip" id="fv-photo-strip"></div></div>
        <div class="section-title">Pool shares</div>
        <div class="panel" id="fv-shares-panel"><p class="muted">Checking your Formbar inventory...</p></div>
    </form>`;
    // Pictures work just like an Fbay listing's, with the same picker (photos, symbols, GIFs).
    const photos = photoStrip($("#fv-photo-strip"), g?.photos, () => $("#fv-form").elements.title.value.replace(/^i will /i, "").trim() || cats[$("#fv-form").elements.category.value] || "");
    // Standard and Premium switch on and off; the share price boxes show once a pool is picked.
    const form = $("#fv-form");
    const showShares = () => form.classList.toggle("takes-shares", Boolean($("[name=shareItemId]")?.value || (!$("[name=shareItemId]") && g?.shares)));
    showShares();
    form.querySelectorAll("[data-tier-on]").forEach(
        (box) =>
            (box.onchange = () => {
                const i = Number(box.dataset.tierOn);
                // Premium needs Standard, so turning Standard off turns Premium off, and the other way round.
                if (i === 1 && !box.checked) form.querySelector("[data-tier-on='2']").checked = false;
                if (i === 2 && box.checked) form.querySelector("[data-tier-on='1']").checked = true;
                form.querySelectorAll(".fv-tier-edit").forEach((el) => el.classList.toggle("off", el.dataset.tier !== "0" && !form.querySelector(`[data-tier-on='${el.dataset.tier}']`).checked));
            })
    );
    // Buyers can also pay in shares of a pool. The seller picks which pool's shares they take.
    app.api("GET", "/formhire/my-shares")
        .then(({ shares }) => {
            const current = g?.shares;
            if (current && !shares.some((x) => x.id === current.itemId)) shares.unshift({ id: current.itemId, name: current.name, quantity: 0 });
            $("#fv-shares-panel").innerHTML = shares.length
                ? `<p style="margin-top:0">Let buyers pay in shares of a Formbar pool instead of digipogs. Pool shares aren't taxed.</p>
                <div class="fv-form-row">
                    <label>Also take<select class="field" name="shareItemId"><option value="">Digipogs only</option>${shares.map((x) => `<option value="${x.id}"${current?.itemId === x.id ? " selected" : ""}>${esc(x.name)}${x.quantity ? ` (you have ${fmt(x.quantity)})` : ""}</option>`).join("")}</select></label>
                </div><p class="muted" style="margin:8px 0 0;font-size:14px">Set each tier's price in shares above, once you pick a pool.</p>`
                : `<p class="muted" style="margin:0">To take pool shares, you need at least one share of that pool in your Formbar inventory. You don't have any right now, so this service takes digipogs only.</p>`;
            const sel = $("[name=shareItemId]");
            if (sel) {
                sel.onchange = showShares;
                showShares();
            }
        })
        .catch(() => ($("#fv-shares-panel").innerHTML = `<p class="muted" style="margin:0">Couldn't check your pool shares right now. You can add them later by editing the service.</p>`));
    $("#fv-save").onclick = async () => {
        if (!form.reportValidity()) return;
        const f = Object.fromEntries(new FormData(form));
        try {
            // With no pictures, the card shows the category's symbol.
            const picture = g?.picture || `design:${CATEGORY_SYMBOLS[f.category] || "star"}:green`;
            const takesShares = form.classList.contains("takes-shares");
            const tiers = TIER_NAMES.map((_, i) => i)
                .filter((i) => i === 0 || form.querySelector(`[data-tier-on='${i}']`).checked)
                .map((i) => ({ details: f[`t${i}-details`], price: Number(f[`t${i}-price`]), deliveryDays: Number(f[`t${i}-days`]), sharePrice: takesShares ? Number(f[`t${i}-shares`]) : null }));
            const body = { title: f.title, category: f.category, description: f.description, tiers, picture, photos: photos.map((p) => p.id), shareItemId: f.shareItemId ?? "" };
            if (!$("[name=shareItemId]") && g?.shares) body.shareItemId = g.shares.itemId;
            const { gig } = await app.api(editing ? "PUT" : "POST", editing ? `/formhire/gigs/${id}` : "/formhire/gigs", body);
            sfx.play("success");
            toast(editing ? "Saved!" : "Your service is up!", editing ? "" : "People can order it now.");
            location.hash = `#/formhire/gig/${gig.id}`;
        } catch (err) {
            errorDialog(err);
        }
    };
}

async function renderOrders(tab) {
    if (!app.requireLogin()) return;
    const data = await app.api("GET", "/formhire/orders");
    const me = app.state.user;
    app.chrome({ title: "My Formhire", back: null, right: `<a class="btn primary" href="#/formhire/new">Offer a Service</a>` });
    const is = (...statuses) => (o) => statuses.includes(o.status);
    const rows = (list) => list.map(orderRow).join("");
    const done = data.selling.filter(is("completed"));
    const header = dashHeader({
        who: `${avatar(me.displayName, { url: me.avatar })}<div><h2>${esc(me.displayName)}</h2><div><a class="muted" href="#/formhire/user/${me.id}">View my Formhire profile ›</a></div></div>`,
        stats: [
            { n: data.todo.buyer, label: "to approve", href: "#/formhire/orders?tab=buying", todo: true },
            { n: data.selling.filter(is("requested")).length, label: "new requests", href: "#/formhire/orders?tab=selling", todo: true },
            { n: data.selling.filter(is("active")).length, label: "to deliver", href: "#/formhire/orders?tab=selling", todo: true },
            { n: data.open, label: "orders going", href: `#/formhire/orders?tab=${tab}` },
            { n: data.requestTodo, label: "winners to pick", href: "#/formhire/orders?tab=requests", todo: true },
            { n: data.gigs.length, label: "services", href: "#/formhire/orders?tab=services" },
            { n: done.length, label: "jobs done", href: "#/formhire/orders?tab=selling" },
        ],
    });
    const groups = [
        ["Buying", { buying: ["My Orders", data.todo.buyer] }],
        ["Selling", { selling: ["Orders for Me", data.todo.seller], services: ["My Services"] }],
        ["Requests", { requests: ["My Requests", data.requestTodo || 0] }],
    ];
    let body;
    if (tab === "requests") {
        body = (await myRequestsBody(section, (list) => (list.length ? `<div class="listing-list">${list.map(requestCard).join("")}</div>` : ""))).html;
    } else if (tab === "selling") {
        body = data.selling.length
            ? [
                  section("New requests", rows(data.selling.filter(is("requested")))),
                  section("Working on", rows(data.selling.filter(is("active")))),
                  section("Waiting for payment", rows(data.selling.filter(is("delivered", "unpaid")))),
                  section("Done", rows(done)),
                  section("Cancelled", rows(data.selling.filter(is("cancelled", "declined")))),
              ].join("")
            : `<div class="empty"><span class="ico">${icon("inbox", { size: 44 })}</span>No orders yet. Orders for your services show up here.</div>`;
    } else if (tab === "services") {
        const live = data.gigs.filter((g) => g.status === "active");
        const paused = data.gigs.filter((g) => g.status === "paused");
        body = data.gigs.length
            ? section("Taking orders", grid(live, "None right now."), live.length) + section("Paused", paused.length ? grid(paused, "") : "", paused.length)
            : `<div class="empty"><span class="ico">${icon("star", { size: 44 })}</span>You aren't offering anything yet.<br><a href="#/formhire/new">Offer a service</a></div>`;
    } else {
        body = data.buying.length
            ? [
                  section("Ready for you to check", rows(data.buying.filter(is("delivered", "unpaid")))),
                  section("In progress", rows(data.buying.filter(is("requested", "active")))),
                  section("Done", rows(data.buying.filter(is("completed")))),
                  section("Cancelled", rows(data.buying.filter(is("cancelled", "declined")))),
              ].join("")
            : `<div class="empty"><span class="ico">${icon("cart", { size: 44 })}</span>You haven't ordered anything yet.<br><a href="#/formhire/browse">Find a service</a></div>`;
    }
    app.view.innerHTML = `<div class="my-page">${header}${groupedTabs(groups, tab, (k) => `#/formhire/orders?tab=${k}`)}<div class="fv-orders my-body">${body}</div></div>`;
}

function messageItem(m) {
    if (m.kind === "system") return `<div class="fv-msg system">${esc(m.text)} <span class="muted">· ${ago(m.createdAt)}</span></div>`;
    const label = { requirements: "Order details", delivery: "Delivery", revision: "Asked for changes" }[m.kind] || "";
    return `<div class="fv-msg ${m.kind}${m.mine ? " mine" : ""}">
        <div class="fv-msg-head">${avatar(m.author?.displayName || "?", { small: true })}<b>${esc(m.author?.displayName || "")}</b>${label ? `<span class="fv-msg-tag">${label}</span>` : ""}<span class="muted">${ago(m.createdAt)}</span></div>
        <div class="fv-msg-text">${esc(m.text)}</div>
        ${m.link ? `<a class="btn small fv-msg-link" href="${safeHref(m.link)}" target="_blank" rel="noopener noreferrer">${icon("box", { size: 16 })} Open delivery link</a>` : ""}
    </div>`;
}

async function renderOrder(id) {
    if (!app.requireLogin()) return;
    const { order: o } = await app.api("GET", `/formhire/orders/${id}`);
    const seller = o.role === "seller";
    app.chrome({ title: `Order #${o.id}`, back: `#/formhire/orders?tab=${seller ? "selling" : "buying"}`, backLabel: "My Formhire" });
    const open = !["cancelled", "declined"].includes(o.status);
    const cost = o.shares ? `${fmt(o.shares.quantity)} × ${o.shares.name}` : `${fmt(o.price)} Digipogs`;
    let panel = "";
    if (seller && o.status === "requested") {
        panel = `<p><b>${esc(o.buyer.displayName)}</b> wants this service. Accept to start the clock (${o.deliveryDays} day${o.deliveryDays === 1 ? "" : "s"}).</p>
            <div class="row"><button class="btn primary" data-act="accept">Accept order</button><button class="btn danger" data-act="decline">Decline</button></div>`;
    } else if (seller && o.status === "active") {
        panel = `<p><b>Deliver your work.</b> Write a note and add a link to the finished work (a shared doc, a picture, a file).</p>
            <textarea class="field" id="fv-deliver-text" rows="3" maxlength="1000" placeholder="Here's your finished work!"></textarea>
            <input class="field" id="fv-deliver-link" type="url" maxlength="300" placeholder="https://... (optional)">
            <div class="row"><button class="btn primary" data-act="deliver">Deliver</button><button class="btn danger" data-act="cancel">Cancel order</button></div>`;
    } else if (seller && o.status === "delivered") {
        panel = `<p>Delivered. Waiting for ${esc(o.buyer.displayName)} to approve and pay${o.payBy ? ` (pay by <span class="countdown" data-ends="${esc(o.payBy)}">${timeLeft(o.payBy)}</span>)` : ""}.</p>
            ${o.canReportUnpaid ? `<button class="btn danger" data-act="unpaid">Report not paid</button>` : ""}`;
    } else if (!seller && ["requested", "active"].includes(o.status)) {
        panel = `<p>${o.status === "requested" ? `Waiting for ${esc(o.seller.displayName)} to accept your order.` : `${esc(o.seller.displayName)} is working on it. Due in <span class="countdown" data-ends="${esc(o.dueAt)}">${timeLeft(o.dueAt)}</span>.`} Nothing has been charged.</p>
            ${o.deliveredAt ? "" : `<button class="btn danger" data-act="cancel">Cancel order</button>`}`;
    } else if (!seller && ["delivered", "unpaid"].includes(o.status)) {
        panel = `<p><b>Your work is here!</b> If you're happy with it, approve it and pay <b>${esc(cost)}</b>. If not, ask for changes.</p>
            <div class="fv-rate"><span>Rate ${esc(o.seller.displayName)}</span> ${starPicker()}</div>
            <input class="field" id="fv-review" maxlength="500" placeholder="Write a review (optional)">
            <div class="row"><button class="btn primary" data-act="approve">Approve &amp; pay</button><button class="btn" data-act="changes">Ask for changes</button></div>`;
    } else if (!seller && o.status === "completed" && !o.review) {
        panel = `<p>Paid and done. How did it go?</p><div class="fv-rate">${starPicker()}</div>
            <input class="field" id="fv-review" maxlength="500" placeholder="Write a review (optional)">
            <div class="row"><button class="btn primary" data-act="review">Leave review</button></div>`;
    } else if (o.status === "completed") {
        panel = `<p>Completed ${ago(o.completedAt)}. ${seller ? (o.shares ? `You got ${esc(cost)}.` : `You got ${pogs(o.price - o.tax)} after Fbay's sales tax.`) : ""}</p>${o.review ? `<div>${starRating(o.review.stars, 18)} ${esc(o.review.text)}</div>` : ""}`;
    } else {
        panel = `<p>This order is ${esc(o.statusLabel.toLowerCase())}. Nothing was charged.</p>`;
    }
    app.view.innerHTML = `<div class="fv-order-page">
        <div class="panel fv-order-head">
            <img class="fv-order-pic big" src="${esc(o.image)}" alt="">
            <div class="fv-order-info">
                <a class="fv-order-title" href="#/formhire/gig/${o.gigId}">${esc(o.title)}</a>${o.tier ? ` <span class="fv-tier-pill">${esc(o.tier.name)}</span>` : ""}
                <div class="muted">${seller ? `Buyer: <b>${esc(o.buyer.displayName)}</b>` : `Seller: <a href="#/formhire/user/${o.seller.id}"><b>${esc(o.seller.displayName)}</b></a>`} · ordered ${ago(o.createdAt)}</div>
            </div>
            ${statusPill(o)}
            ${orderPrice(o)}
        </div>
        <div class="fv-steps">${["requested", "active", "delivered", "completed"]
            .map((s, i, all) => {
                const at = all.indexOf(o.status === "unpaid" ? "delivered" : o.status);
                const label = { requested: "Ordered", active: "In progress", delivered: "Delivered", completed: "Paid" }[s];
                return `<span class="${at >= i ? "on" : ""}${at === i ? " now" : ""}">${label}</span>`;
            })
            .join("")}</div>
        <div class="panel fv-action">${panel}</div>
        <div class="section-title">Messages</div>
        <div class="fv-thread">${o.messages.map(messageItem).join("")}</div>
        <div class="fv-report-row"><button class="btn small fv-report" id="fv-report">${icon("warning", { size: 16 })} Report ${esc(seller ? o.buyer.displayName : o.seller.displayName)}</button></div>
        ${open ? `<form class="fv-send" id="fv-send"><input class="field" name="text" maxlength="1000" placeholder="Write a message to ${esc(seller ? o.buyer.displayName : o.seller.displayName)}" autocomplete="off"><button class="btn primary" type="submit">Send</button></form>` : ""}
    </div>`;
    bindStarPickers(app.view);
    const post = async (path, body) => {
        try {
            await app.api("POST", `/formhire/orders/${o.id}/${path}`, body);
            sfx.play("success");
            renderOrder(id);
        } catch (err) {
            await errorDialog(err);
            // Banned for what they wrote: they're signed out now.
            if (/banned/.test(err.message)) location.reload();
        }
    };
    const stars = () => Number($(".star-picker")?.dataset.stars) || null;
    const acts = {
        accept: () => post("accept"),
        decline: async () => (await confirm("Decline this order?", "<p>The buyer isn't charged anything.</p>", "Decline", "Back")) && post("decline"),
        cancel: async () => (await confirm("Cancel this order?", "<p>Nothing has been charged, so nothing needs refunding.</p>", "Cancel order", "Keep it")) && post("cancel"),
        deliver: () => post("deliver", { text: $("#fv-deliver-text").value, link: $("#fv-deliver-link").value }),
        unpaid: async () => (await confirm("Report not paid?", "<p>The order gets an unpaid mark on the buyer's Formhire profile. They can still pay it.</p>", "Report", "Back")) && post("unpaid"),
        review: () => (stars() ? post("review", { stars: stars(), review: $("#fv-review").value }) : errorDialog(new Error("Pick 1 to 5 stars first."))),
        changes: async () => {
            let text = "";
            const r = await dialog({
                title: "Ask for changes",
                body: `<p>What should ${esc(o.seller.displayName)} change?</p><textarea class="field" id="fv-changes" rows="4" maxlength="1000"></textarea>`,
                actions: [
                    { label: "Cancel", value: null },
                    { label: "Send", value: "send", primary: true },
                ],
                onMount: (el) => (el.querySelector("#fv-changes").oninput = (e) => (text = e.target.value)),
            });
            if (r === "send") post("changes", { text });
        },
        approve: async () => {
            const s = stars();
            const review = $("#fv-review").value;
            const note = o.shares
                ? `<p>${esc(o.seller.displayName)} gets <b>${esc(cost)}</b> from your Formbar inventory. Pool shares aren't taxed.</p>`
                : `<p>${esc(o.seller.displayName)} gets <b>${pogs(o.price - o.tax)}</b> and ${pogs(o.tax)} goes to the Fbay pool as sales tax.</p>`;
            if (!(await confirm(`Pay ${cost}?`, note, "Approve & pay", "Not yet"))) return;
            const pin = await pinPad(`Enter your Formbar PIN to pay ${cost}.`);
            if (!pin) return;
            const wait = progress("Paying...", "Talking to Formbar. Please don't close this page.");
            try {
                await app.api("POST", `/formhire/orders/${o.id}/approve`, { pin, stars: s, review });
                await wait.finish();
                sfx.play("success");
                app.refreshMe().catch(() => {});
                renderOrder(id);
                toast("Paid!", "Thanks for using Formhire.");
            } catch (err) {
                wait.close();
                errorDialog(err);
            }
        },
    };
    app.view.querySelectorAll("[data-act]").forEach((b) => (b.onclick = () => acts[b.dataset.act]()));
    $("#fv-report").onclick = () => reportUserFlow(seller ? o.buyer : o.seller, `Formhire order #${o.id}`);
    const send = $("#fv-send");
    if (send)
        send.onsubmit = (e) => {
            e.preventDefault();
            const text = send.text.value.trim();
            if (text) post("message", { text });
        };
    const thread = $(".fv-thread");
    thread.scrollTop = thread.scrollHeight;
}

async function renderSeller(id) {
    const data = await app.api("GET", `/formhire/users/${id}`);
    const p = data.profile;
    app.chrome({ title: p.displayName, back: () => (history.length > 1 ? history.back() : (location.hash = "#/formhire")) });
    // The same profile as on Fbay (profileHeader), with what they offer here.
    app.view.innerHTML = `${profileHeader(p, "formhire", { canReport: Boolean(app.state.user && app.state.user.id !== p.id) })}
        <div class="section-title">Services</div>
        ${grid(data.gigs, `${esc(p.displayName)} isn't offering anything right now.`)}
        <div class="section-title">Ratings</div>
        ${reviewList(p.feedback)}`;
    paintShowcase(app.view);
    $("#report-user") && ($("#report-user").onclick = () => reportUserFlow({ id: p.id, displayName: p.displayName }, "Formhire profile"));
}
