// Formhire requests: someone posts a task ("Sprites for my game!") with a reward, people send in
// entries, and the poster picks a winner who gets the reward. See lib/formhire-requests.js.

import * as sfx from "./sfx.js";
import { fileGallery, mountFilePicker } from "./formhire-files.js";
import { esc, safeHref, fmt, pogs, ago, timeLeft, icon, avatar, art, toast, dialog, confirm, errorDialog, pinPad, progress } from "./ui.js";

const $ = (sel) => document.querySelector(sel);

/** @type {Object} The helpers formhire.js was set up with (api, chrome, state, view, ...). */
let app;
let photoStrip;
let reportUserFlow;
let categorySymbols;

/** @param {Object} helpers @param {{photoStrip: Function, reportUserFlow: Function}} shared */
export function setupRequests(helpers, shared) {
    app = helpers;
    ({ photoStrip, reportUserFlow, categorySymbols } = shared);
}

const IDEAS = ["Sprites for my game!", "A logo for my Formbar game", "Fix the jumping in my platformer", "Draw my OC as a knight", "8-bit music for my title screen"];

const statusPill = (r) => `<span class="fv-status rq-${r.status}">${esc(r.statusLabel)}</span>`;

/** When a request ends, or how it ended. */
function whenText(r) {
    if (r.status === "open") return `<span class="countdown" data-ends="${esc(r.endsAt)}">${timeLeft(r.endsAt)}</span> left`;
    if (r.status === "choosing") return "Picking a winner";
    if (r.status === "completed") return r.winner ? `Won by ${esc(r.winner.displayName)}` : "Winner picked";
    if (r.status === "unpaid") return "Winner not picked in time";
    return "Closed";
}

/** A request, drawn like an Fbay listing card, with its reward where the price goes. */
export function requestCard(r) {
    return `<a class="card hoverable listing-card rq-card" href="#/formhire/request/${r.id}">
        ${art({ name: r.title, image: r.image, gif: r.gif })}
        <div class="info">
            <div class="title">${esc(r.title)}</div>
            <div class="meta">
                <div class="seller">Posted by ${esc(r.poster.displayName)}</div>
                <div><span class="type-chip">${esc(r.categoryLabel)}</span> ${r.status !== "open" ? statusPill(r) : ""} <span class="muted">${r.entries} entr${r.entries === 1 ? "y" : "ies"} · ${whenText(r)}</span></div>
            </div>
            <div class="bottom-row"><span class="muted"></span><span class="price rq-reward">${icon("star", { size: 16 })} Reward <b>${fmt(r.reward)}</b> Digipogs</span></div>
        </div>
    </a>`;
}

const grid = (list, empty) => (list.length ? `<div class="listing-list">${list.map(requestCard).join("")}</div>` : `<div class="empty">${empty}</div>`);

/** #/formhire/requests: the request board. */
export async function renderRequests(params) {
    const q = params.get("q") || "";
    const category = params.get("category") || "";
    const sort = params.get("sort") || "new";
    const status = params.get("status") || "";
    const data = await app.api("GET", `/formhire/requests?${new URLSearchParams({ q, category, sort, status })}`);
    app.chrome({ title: "Requests", back: "#/formhire", backLabel: "Home", right: app.state.user ? `<a class="btn primary" href="#/formhire/requests/new">Post a Request</a>` : "" });
    app.view.innerHTML = `<div class="panel rq-intro">
            <span class="rq-intro-icon">${icon("star", { size: 30, filled: true })}</span>
            <div><b>Need something made?</b> Post a request with a reward. Anyone can send in their work before the deadline, and you pick the one you like best. The winner gets the reward.</div>
        </div>
        <div class="tabs rq-tabs"><a class="tab${status ? "" : " active"}" href="#/formhire/requests">Taking entries</a><a class="tab${status === "done" ? " active" : ""}" href="#/formhire/requests?status=done">Finished</a></div>
        <form class="filters" id="rq-filters">
            <div class="search-box"><input class="field" name="q" value="${esc(q)}" placeholder="Search requests..." aria-label="Search requests"><button class="btn" type="submit">${icon("search", { size: 18 })} Search</button></div>
            <select class="field" name="category" aria-label="Category"><option value="">All categories</option>${Object.entries(data.categories)
                .map(([k, l]) => `<option value="${k}"${k === category ? " selected" : ""}>${esc(l)}</option>`)
                .join("")}</select>
            <select class="field" name="sort" aria-label="Sort"><option value="new">Newest</option><option value="reward"${sort === "reward" ? " selected" : ""}>Biggest reward</option><option value="ending"${sort === "ending" ? " selected" : ""}>Ending soonest</option></select>
        </form>
        ${grid(data.requests, status ? "No finished requests yet." : `No requests right now.${app.state.user ? `<br><a href="#/formhire/requests/new">Post the first one</a>` : ""}`)}`;
    const form = $("#rq-filters");
    const go = () => {
        const f = new FormData(form);
        const next = new URLSearchParams({ ...Object.fromEntries(f), ...(status ? { status } : {}) });
        for (const [k, v] of [...next]) if (!v || (k === "sort" && v === "new")) next.delete(k);
        location.hash = `#/formhire/requests${next.toString() ? `?${next}` : ""}`;
    };
    form.onsubmit = (e) => {
        e.preventDefault();
        go();
    };
    form.querySelectorAll("select").forEach((s) => (s.onchange = go));
}

/** #/formhire/requests/new */
export async function renderRequestForm() {
    if (!app.requireLogin()) return;
    const cats = (await app.api("GET", "/formhire/requests?category=none")).categories;
    app.chrome({ title: "Post a Request", back: "#/formhire/requests", right: `<button class="btn primary" id="rq-save">Post Request</button>` });
    const idea = IDEAS[Math.floor(Math.random() * IDEAS.length)];
    app.view.innerHTML = `<form class="fv-form" id="rq-form">
        <div class="panel">
            <label>What do you need?<input class="field" name="title" maxlength="80" required placeholder="${esc(idea)}"></label>
            <label>Category<select class="field" name="category">${Object.entries(cats).map(([k, l]) => `<option value="${k}"${k === "sprites" ? " selected" : ""}>${esc(l)}</option>`).join("")}</select></label>
            <label>Details<textarea class="field" name="details" rows="6" maxlength="1500" required placeholder="What it's for, sizes, colors, examples you like, and how you want the work sent in (a link to a picture, a shared doc...)."></textarea></label>
            <div class="fv-form-row">
                <label>Reward (digipogs)<input class="field" name="reward" type="number" min="5" max="100000" value="100" required></label>
                <label>Entries close in (days)<input class="field" name="days" type="number" min="1" max="30" value="5" required></label>
            </div>
            <p class="muted" style="font-size:14px;margin:0">Nothing is paid now. When you pick a winner, they get the reward minus Fbay's ${app.state.config.taxPercent ?? 10}% sales tax. Once entries close you have 3 days to pick one, or it shows as unpaid on your profile.</p>
        </div>
        <div class="section-title">Pictures</div>
        <div class="panel"><div class="photos-label">Show what you mean: up to 4 photos, symbols and colors, or GIFs. The first one is the cover. <span class="muted">(optional)</span></div><div class="photo-strip" id="rq-photo-strip"></div></div>
    </form>`;
    const form = $("#rq-form");
    const photos = photoStrip($("#rq-photo-strip"), [], () => form.elements.title.value.trim() || cats[form.elements.category.value] || "");
    $("#rq-save").onclick = async () => {
        if (!form.reportValidity()) return;
        const f = Object.fromEntries(new FormData(form));
        const pin = await pinPad(`Enter your Formbar PIN. Nothing is paid until you pick a winner; this checks you have ${fmt(Number(f.reward))} digipogs.`);
        if (!pin) return;
        const wait = progress("Posting your request...", "Checking with Formbar.");
        try {
            const symbol = categorySymbols[f.category] || "star";
            const { request } = await app.api("POST", "/formhire/requests", { ...f, reward: Number(f.reward), days: Number(f.days), photos: photos.map((p) => p.id), picture: `design:${symbol}:green`, pin });
            await wait.finish();
            sfx.play("success");
            toast("Your request is up!", "People can send in entries now.");
            location.hash = `#/formhire/request/${request.id}`;
        } catch (err) {
            wait.close();
            errorDialog(err);
        }
    };
}

function entryItem(e, d) {
    const r = d.request;
    const canPick = r.mine && ["open", "choosing", "unpaid"].includes(r.status);
    return `<div class="panel rq-entry${e.winner ? " winner" : ""}${e.mine ? " mine" : ""}">
        <div class="rq-entry-head">${avatar(e.author.displayName, { small: true, url: e.author.avatar })}<a href="#/formhire/user/${e.author.id}"><b>${esc(e.author.displayName)}</b></a>
            ${e.winner ? `<span class="rq-win">${icon("star", { size: 14, filled: true })} Winner</span>` : ""}${e.mine ? `<span class="fv-tier-pill">Your entry</span>` : ""}
            <span class="muted">${ago(e.updatedAt)}</span></div>
        ${
            e.hidden
                ? `<div class="muted rq-hidden">${icon("lock", { size: 16 })} Only ${esc(r.poster.displayName)} can see entries until a winner is picked.</div>`
                : `${e.text ? `<div class="rq-entry-text">${esc(e.text)}</div>` : ""}${fileGallery(e.files)}`
        }
        ${(e.link && !e.hidden) || canPick ? `<div class="rq-entry-foot">${e.link && !e.hidden ? `<a class="btn small" href="${safeHref(e.link)}" target="_blank" rel="noopener noreferrer">${icon("box", { size: 16 })} Open their work</a>` : "<span></span>"}${canPick ? `<button class="btn primary small" data-pick="${e.id}">${icon("star", { size: 16 })} Pick as winner</button>` : ""}</div>` : ""}
    </div>`;
}

/** #/formhire/request/<id> */
export async function renderRequest(id) {
    const d = await app.api("GET", `/formhire/requests/${id}`);
    const r = d.request;
    const me = app.state.user;
    const myEntry = d.entries.find((e) => e.mine);
    app.chrome({ title: r.title, back: () => (history.length > 1 ? history.back() : (location.hash = "#/formhire/requests")) });
    let action = "";
    if (!me) action = `<a class="btn primary big wide" href="#/login?next=${encodeURIComponent(location.hash)}">Sign in to send in an entry</a>`;
    else if (r.mine) {
        if (r.status === "open") action = `<p class="muted">${r.entries ? "Pick the entry you like best below. You can pick one any time." : "No entries yet."}</p>${r.entries ? "" : `<button class="btn wide danger" id="rq-close">Close request</button>`}${r.maxExtendDays ? `<button class="btn wide" id="rq-extend">Extend deadline</button>` : ""}`;
        else if (r.status === "choosing" || r.status === "unpaid") action = `<p><b>Entries are closed.</b> Pick a winner below${r.status === "choosing" ? ` within <span class="countdown" data-ends="${esc(r.pickBy)}">${timeLeft(r.pickBy)}</span>` : ""}.</p>`;
    } else if (r.status === "open") {
        action = myEntry
            ? `<button class="btn primary wide" id="rq-enter">Change my entry</button><button class="btn wide" id="rq-withdraw">Take back my entry</button>`
            : `<button class="btn primary wide fv-order-btn" id="rq-enter">Send in an entry</button>`;
    }
    if (me && !r.mine) action += `<button class="btn small fv-report" id="rq-report">${icon("warning", { size: 16 })} Report ${esc(r.poster.displayName)}</button>`;
    app.view.innerHTML = `<div class="fv-gig">
        <div class="fv-gig-main">
            <div class="fv-gig-cat"><a href="#/formhire/requests?category=${esc(r.category)}">${esc(r.categoryLabel)}</a> · Request</div>
            <a class="fv-gig-seller" href="#/formhire/user/${r.poster.id}">${avatar(r.poster.displayName, { url: r.poster.avatar })}<span><b>${esc(r.poster.displayName)}</b><br><span class="muted">posted ${ago(r.createdAt)}</span></span></a>
            ${r.photos.length ? `<div class="fv-gig-pic" id="rq-main"><img src="${esc(r.photos[0].url)}" alt=""></div>${r.photos.length > 1 ? `<div class="gallery-thumbs">${r.photos.map((p, i) => `<button class="gallery-thumb${i === 0 ? " active" : ""}" data-photo="${i}" aria-label="Picture ${i + 1}"><img src="${esc(p.thumb)}" alt=""></button>`).join("")}</div>` : ""}` : ""}
            <div class="section-title">What they need</div>
            <div class="panel fv-desc">${esc(r.details)}</div>
            <div class="section-title">Entries <span class="section-count">${d.entries.length}</span></div>
            ${d.entries.length ? d.entries.map((e) => entryItem(e, d)).join("") : `<div class="empty">No entries yet.${r.status === "open" && !r.mine ? " Be the first!" : ""}</div>`}
        </div>
        <aside class="fv-gig-side">
            <div class="panel fv-buybox rq-box">
                <div class="rq-box-label">${icon("star", { size: 18, filled: true })} Reward</div>
                <div class="fv-buybox-price">${fmt(r.reward)} <small>Digipogs</small></div>
                <ul class="fv-facts">
                    <li>${icon("lock", { size: 18 })} ${statusPill(r)}</li>
                    <li>${icon("box", { size: 18 })} ${r.status === "open" ? `Entries close in <b><span class="countdown" data-ends="${esc(r.endsAt)}">${timeLeft(r.endsAt)}</span></b>` : whenText(r)}</li>
                    <li>${icon("user", { size: 18 })} ${r.entries} entr${r.entries === 1 ? "y" : "ies"}${r.status === "open" ? " so far" : ""}</li>
                    <li>${icon("check", { size: 18 })} ${r.status === "completed" && r.winner ? `${esc(r.winner.displayName)} got` : "The winner gets"} ${pogs(r.reward - r.tax)} after Fbay's sales tax</li>
                </ul>
                ${action}
            </div>
        </aside>
    </div>`;
    const reload = () => renderRequest(id);
    app.view.querySelectorAll("[data-photo]").forEach(
        (b) =>
            (b.onclick = () => {
                $("#rq-main").innerHTML = `<img src="${esc(r.photos[Number(b.dataset.photo)].url)}" alt="">`;
                app.view.querySelectorAll("[data-photo]").forEach((x) => x.classList.toggle("active", x === b));
            })
    );
    $("#rq-report") && ($("#rq-report").onclick = () => reportUserFlow(r.poster, `Formhire request #${r.id}`));
    $("#rq-close") &&
        ($("#rq-close").onclick = async () => {
            if (!(await confirm("Close this request?", "<p>Nobody has sent anything in, so nothing is paid.</p>", "Close it", "Keep it"))) return;
            try {
                await app.api("POST", `/formhire/requests/${r.id}/close`);
                reload();
            } catch (err) {
                errorDialog(err);
            }
        });
    $("#rq-extend") &&
        ($("#rq-extend").onclick = async () => {
            const values = await app.formDialog({ title: "Extend deadline", body: `<p>Give people more time to send in entries. You can add up to ${r.maxExtendDays} day${r.maxExtendDays === 1 ? "" : "s"}.</p><label>Days to add<input class="field" name="days" type="number" min="1" max="${r.maxExtendDays}" step="1" value="1"></label>`, ok: "Extend" });
            if (!values) return;
            try {
                await app.api("POST", `/formhire/requests/${r.id}/extend`, { days: Number(values.days) });
                sfx.play("success");
                toast("Deadline extended", "Entries stay open longer.");
                reload();
            } catch (err) {
                errorDialog(err);
            }
        });
    $("#rq-withdraw") &&
        ($("#rq-withdraw").onclick = async () => {
            if (!(await confirm("Take back your entry?", "<p>You can send in a new one while the request is open.</p>", "Take it back", "Keep it"))) return;
            try {
                await app.api("POST", `/formhire/requests/${r.id}/withdraw`);
                reload();
            } catch (err) {
                errorDialog(err);
            }
        });
    $("#rq-enter") &&
        ($("#rq-enter").onclick = async () => {
            let body = myEntry?.text || "";
            let link = myEntry?.link || "";
            let picker;
            const go = await dialog({
                title: myEntry ? "Change your entry" : "Send in an entry",
                className: "fv-dialog",
                body: `<p>Show ${esc(r.poster.displayName)} your work. Add pictures of it, or a link if it isn't a picture, and a note if you like. Only they can see it until they pick a winner.</p>
                    <div id="rq-files"></div>
                    <textarea class="field" id="rq-text" rows="4" maxlength="1000" placeholder="Here's what I made...">${esc(body)}</textarea>
                    <input class="field" id="rq-link" type="url" maxlength="300" placeholder="https://... (link, optional)" value="${esc(link)}">`,
                actions: [
                    { label: "Cancel", value: null },
                    { label: myEntry ? "Save" : "Send it in", value: "send", primary: true },
                ],
                onMount: (el) => {
                    picker = mountFilePicker(el.querySelector("#rq-files"), myEntry?.files);
                    el.querySelector("#rq-text").oninput = (e) => (body = e.target.value);
                    el.querySelector("#rq-link").oninput = (e) => (link = e.target.value);
                },
            });
            if (go !== "send") return;
            const wait = progress("Sending your entry...", "Your pictures are uploading. Please don't close this page.");
            try {
                const files = await picker.ids();
                await app.api("POST", `/formhire/requests/${r.id}/entry`, { text: body, link, files });
                await wait.finish();
                sfx.play("success");
                toast(myEntry ? "Entry saved" : "Entry sent in!", `${r.poster.displayName} can see it now.`);
                reload();
            } catch (err) {
                wait.close();
                await errorDialog(err);
                if (/banned/.test(err.message)) location.reload();
            }
        });
    app.view.querySelectorAll("[data-pick]").forEach(
        (b) =>
            (b.onclick = async () => {
                const entry = d.entries.find((e) => e.id === Number(b.dataset.pick));
                if (!(await confirm(`Pick ${entry.author.displayName}?`, `<p>${esc(entry.author.displayName)} gets <b>${pogs(r.reward - r.tax)}</b> and ${pogs(r.tax)} go to the Fbay pool as sales tax. This can't be undone.</p>`, "Pick & pay", "Not yet"))) return;
                const pin = await pinPad(`Enter your Formbar PIN to pay the ${fmt(r.reward)} digipog reward.`);
                if (!pin) return;
                const wait = progress("Paying the reward...", "Talking to Formbar. Please don't close this page.");
                try {
                    await app.api("POST", `/formhire/requests/${r.id}/pick`, { entryId: entry.id, pin });
                    await wait.finish();
                    sfx.play("purchaseComplete");
                    app.refreshMe().catch(() => {});
                    toast("Winner picked!", `${entry.author.displayName} got the reward.`);
                    reload();
                } catch (err) {
                    wait.close();
                    errorDialog(err);
                }
            })
    );
}

/** The Requests tab of My Formhire. */
export async function myRequestsBody(section, rows) {
    const data = await app.api("GET", "/formhire/requests/mine");
    const is = (...s) => (r) => s.includes(r.status);
    if (!data.posted.length && !data.entered.length)
        return { data, html: `<div class="empty"><span class="ico">${icon("star", { size: 44 })}</span>You haven't posted or entered any requests.<br><a href="#/formhire/requests/new">Post a request</a> or <a href="#/formhire/requests">see what people need</a></div>` };
    const html = [
        section("Pick a winner", rows(data.posted.filter(is("choosing", "unpaid")))),
        section("Your requests taking entries", rows(data.posted.filter(is("open")))),
        section("Requests you entered", rows(data.entered.filter((r) => !r.won && r.status !== "completed"))),
        section("You won", rows(data.entered.filter((r) => r.won))),
        section("Finished", rows([...data.posted.filter(is("completed", "closed")), ...data.entered.filter((r) => r.status === "completed" && !r.won)])),
    ].join("");
    return { data, html };
}
