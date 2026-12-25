// Formhire's own admin panel (#/formhire/admin), separate from Fbay's (#/admin) and laid out the
// same way: tabs along the top, then tables with search, a status filter and pages. The logo switch
// in the top-left corner moves between the two panels.

import * as sfx from "./sfx.js";
import { drawAdminAppeals } from "./appeals.js";
import { esc, fmt, pogs, ago, icon, toast, confirm, errorDialog } from "./ui.js";

const $ = (sel) => document.querySelector(sel);

/** @type {Object} The helpers formhire.js was set up with (api, chrome, state, view, formDialog, ...). */
let app;

/** @param {Object} helpers */
export function setupFormhireAdmin(helpers) {
    app = helpers;
}

const TABS = { overview: "Overview", services: "Services", orders: "Orders", requests: "Requests", pictures: "Pictures", reports: "Reports", appeals: "Appeals", users: "Users" };
const KIND_NAMES = { services: "services", orders: "orders", requests: "requests" };
const BAN_LENGTHS = { 1: "1 hour", 24: "1 day", 72: "3 days", 168: "1 week", 720: "30 days", 0: "Permanent (until unbanned)" };

const shell = (tab, body) =>
    `<div class="filters"><div class="tabs">${Object.entries(TABS)
        .map(([k, v]) => `<a class="tab${k === tab ? " active" : ""}" href="#/formhire/admin/${k}">${v}</a>`)
        .join("")}</div></div>${body}`;
const stat = (label, value, href, note = "Right now") => `<a class="panel admin-stat" href="${href}"><span>${label}</span><b>${app.adminNumber(value)}</b><small>${note}</small></a>`;
const pill = (st, label) => `<span class="status-pill ${esc(st)}">${esc(label || st)}</span>`;
const who = (u) => (u ? `<a href="#/formhire/user/${u.id}">${esc(u.displayName)}</a>` : "");

/**
 * #/formhire/admin/<tab>
 * @param {string} tab
 * @param {URLSearchParams} params
 */
export async function renderFormhireAdmin(tab = "overview", params = new URLSearchParams()) {
    if (!app.requireLogin()) return;
    if (!app.state.user.admin) throw Object.assign(new Error("Only Fbay admins can open the Formhire admin panel."), { status: 403 });
    if (!TABS[tab]) tab = "overview";
    app.chrome({ title: "Formhire Admin", back: null });
    const reload = () => renderFormhireAdmin(tab, params);
    if (tab === "overview") return drawOverview();
    if (KIND_NAMES[tab]) return drawTable(tab, params, reload);
    if (tab === "pictures") return drawPictures(params, reload);
    if (tab === "reports") return drawReports(params, reload);
    if (tab === "appeals") {
        // Appeals of Formhire-only bans (Fbay bans are appealed on Fbay's panel). See public/js/appeals.js.
        return drawAdminAppeals({ site: "formhire", params, api: app.api, formDialog: app.formDialog, hashBase: "#/formhire/admin/appeals", userLink: who, reload, show: (body) => (app.view.innerHTML = shell(tab, body)) });
    }
    return drawUsers(params, reload);
}

async function drawOverview() {
    const [data, reports, appeals] = await Promise.all([app.api("GET", "/admin/formhire?kind=services"), app.api("GET", "/admin/reports?site=formhire"), app.api("GET", "/admin/appeals?site=formhire")]);
    const c = data.counts;
    const n = (t, st) => st.reduce((sum, k) => sum + (c[t][k] || 0), 0);
    app.view.innerHTML = shell(
        "overview",
        `<div class="admin-page">
        <div class="admin-intro"><div><div class="muted">Formhire operations</div><h2>Services overview</h2><p class="muted">Services, orders and requests on Formhire. Fbay's listings, ads and refunds are on the <a href="#/admin">Fbay admin panel</a>.</p></div><span class="type-chip status">Admin · #${app.state.user.id}</span></div>
        <div class="admin-stat-grid">
            ${stat("Live services", n("formhire_gigs", ["active"]), "#/formhire/admin/services?status=active")}
            ${stat("Paused services", n("formhire_gigs", ["paused"]), "#/formhire/admin/services?status=paused")}
            ${stat("Orders going", n("formhire_orders", ["requested", "active", "delivered"]), "#/formhire/admin/orders")}
            ${stat("Orders done", n("formhire_orders", ["completed"]), "#/formhire/admin/orders?status=completed", "All time")}
            ${stat("Overdue orders", data.overdue, "#/formhire/admin/orders?status=overdue")}
            ${stat("Unpaid orders", n("formhire_orders", ["unpaid"]), "#/formhire/admin/orders?status=unpaid")}
            ${stat("Open requests", n("formhire_requests", ["open", "choosing"]), "#/formhire/admin/requests?status=open")}
            ${stat("Unpaid requests", n("formhire_requests", ["unpaid"]), "#/formhire/admin/requests?status=unpaid")}
            ${stat("Open reports", reports.open, "#/formhire/admin/reports")}
            ${stat("Open appeals", appeals.open, "#/formhire/admin/appeals")}
            ${stat("Banned from Formhire", data.bans, "#/formhire/admin/users")}
        </div>
    </div>`
    );
}

/** Services, orders or requests: the same kind of table as Fbay's Listings tab. */
async function drawTable(kind, params, reload) {
    const search = params.get("search") || "";
    const status = params.get("status") || "";
    const page = Number(params.get("page") || 1);
    const data = await app.api("GET", `/admin/formhire?${new URLSearchParams({ kind, search, status, page })}`);
    const link = (changes) => `#/formhire/admin/${kind}?${new URLSearchParams({ search, status, page: 1, ...changes })}`;
    const rows = {
        services: (g) => `<tr><td class="muted">${g.id}</td><td><a href="#/formhire/gig/${g.id}"><b>${esc(g.title)}</b></a><div class="muted" style="font-size:13px">${esc(g.categoryLabel)} · ${g.orders} done</div></td>
            <td>${who(g.seller)}</td><td>${g.tiers?.length > 1 ? "From " : ""}${pogs(g.price)}</td><td>${pill(g.status)}</td>
            <td class="actions-cell">${g.canRemove ? `<button class="btn small danger" data-remove="${g.id}">Remove</button>` : ""}</td></tr>`,
        orders: (o) => `<tr><td class="muted">${o.id}</td><td><a href="#/formhire/gig/${o.gigId}"><b>${esc(o.title)}</b></a><div class="muted" style="font-size:13px">${o.tier?.name ? `${esc(o.tier.name)} · ` : ""}${ago(o.createdAt)}</div></td>
            <td>${who(o.seller)}</td><td>${who(o.buyer)}</td><td>${esc(o.priceText || "")}</td><td>${pill(o.status, o.statusLabel)}</td>
            <td class="actions-cell">${o.canCancel ? `<button class="btn small danger" data-cancel="${o.id}">Cancel</button>` : ""}</td></tr>`,
        requests: (r) => `<tr><td class="muted">${r.id}</td><td><a href="#/formhire/request/${r.id}"><b>${esc(r.title)}</b></a><div class="muted" style="font-size:13px">${esc(r.categoryLabel)} · ${r.entries} entr${r.entries === 1 ? "y" : "ies"}</div></td>
            <td>${who(r.poster)}</td><td>${r.winner ? who(r.winner) : ""}</td><td>${pogs(r.reward)}</td><td>${pill(r.status, r.statusLabel)}</td>
            <td class="actions-cell">${r.canClose ? `<button class="btn small danger" data-close="${r.id}">Close</button>` : ""}</td></tr>`,
    }[kind];
    const head = {
        services: "<th>#</th><th>Service</th><th>Seller</th><th>Price</th><th>Status</th><th></th>",
        orders: "<th>#</th><th>Order</th><th>Seller</th><th>Buyer</th><th>Price</th><th>Status</th><th></th>",
        requests: "<th>#</th><th>Request</th><th>Posted by</th><th>Winner</th><th>Reward</th><th>Status</th><th></th>",
    }[kind];
    app.view.innerHTML = shell(
        kind,
        `<form class="filters" id="admin-search">
            <input class="field search" name="search" type="search" placeholder="Title, person, or ID" value="${esc(search)}" style="flex:1;min-width:220px">
            <select class="field" name="status"><option value="">Any status</option>${data.statuses.map((st) => `<option value="${st}"${st === status ? " selected" : ""}>${st}</option>`).join("")}</select>
            <button class="btn" type="submit">${icon("search", { size: 20 })} Search</button>
        </form>
        ${
            data.items.length
                ? `<table class="simple admin-table"><tr>${head}</tr>${data.items.map(rows).join("")}</table>
                <div class="row" style="justify-content:center;margin-top:12px">
                    <button class="btn small" id="admin-prev" ${data.page <= 1 ? "disabled" : ""}>Previous</button>
                    <span class="muted">Page ${data.page} of ${data.pages} · ${fmt(data.total)} ${KIND_NAMES[kind]}</span>
                    <button class="btn small" id="admin-next" ${data.page >= data.pages ? "disabled" : ""}>Next</button>
                </div>`
                : `<div class="empty">No ${KIND_NAMES[kind]} match.</div>`
        }`
    );
    $("#admin-search").onsubmit = (e) => {
        e.preventDefault();
        const f = new FormData(e.target);
        location.hash = link({ search: String(f.get("search")).trim(), status: f.get("status") });
    };
    $("#admin-prev") && ($("#admin-prev").onclick = () => (location.hash = link({ page: data.page - 1 })));
    $("#admin-next") && ($("#admin-next").onclick = () => (location.hash = link({ page: data.page + 1 })));
    const find = (id) => data.items.find((x) => x.id === Number(id));
    const act = async (item, { title, text, ok, path, done }) => {
        const values = await app.formDialog({ title, body: `<p><b>${esc(item.title)}</b>. ${text}</p><label>Reason (shown to them)<input class="field" name="reason" maxlength="200" placeholder="Optional"></label>`, ok, danger: true });
        if (!values) return;
        try {
            await app.api("POST", path, { reason: values.reason });
            sfx.play("reverb");
            toast(done, item.title, { sound: false });
            reload();
        } catch (err) {
            errorDialog(err);
        }
    };
    const on = (attr, fn) => app.view.querySelectorAll(`[data-${attr}]`).forEach((b) => (b.onclick = () => fn(b.dataset[attr], find(b.dataset[attr]))));
    on("remove", (id, g) => act(g, { title: "Remove this service?", text: "Nobody can order it any more. Orders already placed carry on.", ok: "Remove Service", path: `/admin/formhire/services/${id}/remove`, done: "Service removed" }));
    on("cancel", (id, o) => act(o, { title: "Cancel this order?", text: "It hasn't been delivered, so nothing was charged. The buyer and seller are told.", ok: "Cancel Order", path: `/admin/formhire/orders/${id}/cancel`, done: "Order cancelled" }));
    on("close", (id, r) => act(r, { title: "Close this request?", text: "No winner is paid. The poster and everyone who entered are told.", ok: "Close Request", path: `/admin/formhire/requests/${id}/close`, done: "Request closed" }));
}

/** Every picture sent with a delivery or an entry, newest first, to check reports and remove bad ones. */
async function drawPictures(params, reload) {
    const data = await app.api("GET", `/admin/formhire/files?page=${Number(params.get("page")) || 1}`);
    const place = (f) => (f.requestId ? `<a href="#/formhire/request/${f.requestId}">Request #${f.requestId}</a>` : `Order #${f.orderId}`);
    app.view.innerHTML = shell(
        "pictures",
        `<p class="muted" style="font-size:14px">Artwork people sent with orders and request entries. Everyone else only sees pictures sent to them.</p>
        ${
            data.files.length
                ? `<div class="fv-files admin">${data.files
                      .map(
                          (f) => `<figure class="fv-file"><a class="fv-file-pic" href="${esc(f.url)}" target="_blank" rel="noopener" title="Open full size"><img src="${esc(f.url)}" alt="${esc(f.name)}" loading="lazy"></a>
                    <figcaption><span class="fv-file-name" title="${esc(f.name)}">${esc(f.name)}</span><span>${who(f.user)} · ${place(f)}</span><span class="muted">${ago(f.createdAt)}</span><button class="btn small danger" data-remove-file="${f.id}">Remove</button></figcaption></figure>`
                      )
                      .join("")}</div>`
                : `<div class="empty">No pictures have been sent yet.</div>`
        }
        ${data.pages > 1 ? `<div class="row"><a class="btn small${data.page > 1 ? "" : " hidden"}" href="#/formhire/admin/pictures?page=${data.page - 1}">Newer</a><span class="muted">Page ${data.page} of ${data.pages}</span><a class="btn small${data.page < data.pages ? "" : " hidden"}" href="#/formhire/admin/pictures?page=${data.page + 1}">Older</a></div>` : ""}`
    );
    app.view.querySelectorAll("[data-remove-file]").forEach(
        (b) =>
            (b.onclick = async () => {
                const f = data.files.find((x) => x.id === b.dataset.removeFile);
                const values = await app.formDialog({ title: "Remove this picture?", body: `<p><b>${esc(f.name)}</b> by ${esc(f.user.displayName)} is deleted for everyone. This can't be undone.</p><label>Reason (shown to them)<input class="field" name="reason" maxlength="200" placeholder="Optional"></label>`, ok: "Remove", danger: true });
                if (!values) return;
                try {
                    await app.api("POST", `/admin/formhire/files/${f.id}/remove`, { reason: values.reason });
                    toast("Picture removed", f.name);
                    reload();
                } catch (err) {
                    errorDialog(err);
                }
            })
    );
}

/** Reports from Formhire (profiles, services, orders, requests), and what the filter caught there. */
async function drawReports(params, reload) {
    const status = params.get("status") === "all" ? "all" : "open";
    const data = await app.api("GET", `/admin/reports?${new URLSearchParams({ status, site: "formhire" })}`);
    app.view.innerHTML = shell(
        "reports",
        `<form class="filters" id="admin-search">
            <select class="field" name="status"><option value="open"${status === "open" ? " selected" : ""}>Open reports (${data.open})</option><option value="all"${status === "all" ? " selected" : ""}>All reports</option></select>
        </form>
        ${
            data.reports.length
                ? `<table class="simple admin-table"><tr><th>Reported</th><th>Why</th><th>By</th><th>Status</th><th></th></tr>${data.reports
                      .map(
                          (r) => `<tr><td>${who(r.user)}<div class="muted" style="font-size:12px">${r.user.reports} report${r.user.reports === 1 ? "" : "s"} in all${r.user.formhireBan ? " · banned from Formhire" : ""}${r.user.ban ? " · banned" : ""}</div></td>
                        <td><b>${esc(r.reason)}</b>${r.details ? `<div>${esc(r.details)}</div>` : ""}<div class="muted" style="font-size:12px">${esc(r.place)}${r.place ? " · " : ""}${ago(r.createdAt)}</div></td>
                        <td>${esc(r.reporter.displayName)}</td><td><span class="status-pill ${r.status === "open" ? "pending" : "done"}">${r.status}</span></td>
                        <td class="actions-cell">${r.status === "open" ? `<button class="btn small danger" data-ban-report="${r.id}">Ban</button><button class="btn small" data-close-report="${r.id}">Close</button>` : ""}</td></tr>`
                      )
                      .join("")}</table>`
                : `<div class="empty">No ${status === "open" ? "open " : ""}reports from Formhire.</div>`
        }
        <div class="section-title">Caught by the message filter on Formhire</div>
        ${
            data.flags.length
                ? `<table class="simple admin-table"><tr><th>Who</th><th>What they wrote</th><th>Where</th><th></th></tr>${data.flags
                      .map(
                          (f) => `<tr><td>${who(f.user)}<div class="muted" style="font-size:12px">${ago(f.createdAt)}</div></td>
                        <td><span class="muted">[${esc(f.kind)}]</span> ${esc(f.text)}</td><td>${esc(f.place)}</td><td>${f.banned ? `<span class="status-pill failed">banned 2h</span>` : `<span class="status-pill">blocked</span>`}</td></tr>`
                      )
                      .join("")}</table>`
                : `<div class="empty">Nothing caught yet.</div>`
        }`
    );
    $("#admin-search [name=status]").onchange = (e) => (location.hash = `#/formhire/admin/reports?status=${e.target.value}`);
    const find = (id) => data.reports.find((r) => r.id === Number(id));
    const closeReport = (id) => app.api("POST", `/admin/reports/${id}/close`);
    app.view.querySelectorAll("[data-close-report]").forEach(
        (b) =>
            (b.onclick = async () => {
                try {
                    await closeReport(b.dataset.closeReport);
                    reload();
                } catch (err) {
                    errorDialog(err);
                }
            })
    );
    app.view.querySelectorAll("[data-ban-report]").forEach(
        (b) =>
            (b.onclick = () => {
                const r = find(b.dataset.banReport);
                banFlow({ ...r.user, formhireBan: r.user.formhireBan }, async () => {
                    await closeReport(r.id).catch(() => {});
                    reload();
                });
            })
    );
}

/** Who's banned from Formhire, and anyone to ban. Fbay-wide bans are on Fbay's admin panel. */
async function drawUsers(params, reload) {
    const search = params.get("search") || "";
    const data = await app.api("GET", `/admin/users?${new URLSearchParams({ search })}`);
    const banned = data.banned.filter((u) => u.formhireBan);
    const row = (u) => {
        let action = "";
        if (!(u.isEscrow || u.isProtected || u.id === app.state.user.id)) {
            if (u.formhireBan) action += `<button class="btn small" data-unban="${u.id}">Unban</button>`;
            if (!u.formhireBan || u.formhireBan.expiresAt || u.formhireBan.untilPaid) action += `<button class="btn small danger" data-ban="${u.id}">${u.formhireBan ? "Change Ban" : "Ban"}</button>`;
        }
        const b = u.formhireBan;
        return `<tr><td class="muted">#${u.id}</td><td>${who(u)} ${u.isAdmin ? `<span class="status-pill admin">admin</span>` : ""}${b ? `<span class="status-pill banned">banned</span>` : ""}${u.ban ? ` <a class="status-pill banned" href="#/admin/users" title="Banned from Fbay too: managed on Fbay's admin panel">banned from Fbay</a>` : ""}
            ${b ? `<div class="muted" style="font-size:13px">Banned by ${esc(b.by.displayName)} ${ago(b.createdAt)}${b.untilPaid ? ", until they pay what they owe" : b.expiresAt ? `, until ${esc(new Date(b.expiresAt).toLocaleString())}` : ""}${b.reason ? `: “${esc(b.reason)}”` : ""}</div>` : ""}</td>
            <td class="actions-cell">${action}</td></tr>`;
    };
    app.view.innerHTML = shell(
        "users",
        `<form class="filters" id="admin-search">
            <input class="field search" name="search" type="search" placeholder="Name or user ID" value="${esc(search)}" style="flex:1;min-width:220px">
            <button class="btn" type="submit">${icon("search", { size: 20 })} Search</button>
            <button class="btn danger" type="button" id="ban-by-id">Ban by ID</button>
        </form>
        <p class="muted" style="font-size:14px">A Formhire ban keeps someone off Formhire only: they can still use Fbay, and they can still pay what they owe here. To ban someone from both, use the <a href="#/admin/users">Fbay admin panel</a>.</p>
        ${banned.length ? `<div class="section-title">Banned from Formhire</div><table class="simple admin-table">${banned.map(row).join("")}</table>` : ""}
        <div class="section-title">Users</div>
        ${data.users.length ? `<table class="simple admin-table">${data.users.map(row).join("")}</table>` : `<div class="empty">No users match.</div>`}`
    );
    const all = [...data.banned, ...data.users];
    $("#admin-search").onsubmit = (e) => {
        e.preventDefault();
        location.hash = `#/formhire/admin/users?${new URLSearchParams({ search: String(new FormData(e.target).get("search")).trim() })}`;
    };
    app.view.querySelectorAll("[data-ban]").forEach((b) => (b.onclick = () => banFlow(all.find((u) => u.id === Number(b.dataset.ban)), reload)));
    app.view.querySelectorAll("[data-unban]").forEach((b) => (b.onclick = () => unbanFlow(all.find((u) => u.id === Number(b.dataset.unban)), reload)));
    $("#ban-by-id").onclick = async () => {
        const v = await app.formDialog({ title: "Ban by user ID", body: `<label>Formbar user ID<input class="field" name="id" type="number" min="1" step="1"></label>`, ok: "Next" });
        if (!v) return;
        const id = Number(v.id);
        if (!Number.isInteger(id) || id < 1) return errorDialog("Enter a Formbar user ID.");
        banFlow(all.find((u) => u.id === id) || { id, displayName: `User #${id}` }, reload);
    };
}

/** Ban someone from Formhire, the same dialog as an Fbay ban. */
async function banFlow(user, after) {
    const fb = user.formhireBan;
    const current = fb?.untilPaid
        ? `<p class="muted">They're already banned from Formhire until they pay what they owe. This replaces it, so paying won't lift it any more.</p>`
        : fb?.expiresAt
          ? `<p class="muted">They already have a Formhire ban that ends ${esc(new Date(fb.expiresAt).toLocaleString())}. This replaces it.</p>`
          : "";
    const values = await app.formDialog({
        title: `Ban ${user.displayName} from Formhire?`,
        body: `${current}<p>They can't use Formhire until the ban ends or they're unbanned, but they can still use Fbay and pay what they owe here. Their services are paused, orders that haven't been delivered are cancelled and their open requests are closed.</p>
            <label>How long<select class="field" name="hours">${Object.entries(BAN_LENGTHS)
                .sort(([a], [b]) => (Number(a) || Infinity) - (Number(b) || Infinity))
                .map(([h, label]) => `<option value="${h}"${h === "24" ? " selected" : ""}>${label}</option>`)
                .join("")}</select></label>
            <label>Reason (shown to them)<input class="field" name="reason" maxlength="200" placeholder="Optional"></label>`,
        ok: "Ban",
        danger: true,
    });
    if (!values) return;
    try {
        const r = await app.api("POST", `/admin/users/${user.id}/formhire-ban`, { reason: values.reason, hours: Number(values.hours) || null });
        sfx.play("reverb");
        toast("Banned from Formhire", `${user.displayName} is banned from Formhire${r.expiresAt ? ` until ${new Date(r.expiresAt).toLocaleString()}` : " until unbanned"}.`, { sound: false });
        after?.();
    } catch (err) {
        errorDialog(err);
    }
}

async function unbanFlow(user, after) {
    if (!(await confirm(`Unban ${user.displayName} from Formhire?`, "<p>They will be able to use Formhire again.</p>", "Unban", "Cancel"))) return;
    try {
        await app.api("POST", `/admin/users/${user.id}/formhire-unban`);
        sfx.play("reverb");
        toast("Unbanned from Formhire", user.displayName, { sound: false });
        after?.();
    } catch (err) {
        errorDialog(err);
    }
}
