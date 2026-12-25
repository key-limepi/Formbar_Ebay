// The admin panel's Formhire tabs (services, orders, requests, pictures) and Formhire's numbers on
// its overview. The panel itself, with everything Fbay and Formhire share, is renderAdmin in app.js.

import * as sfx from "./sfx.js";
import { esc, fmt, pogs, ago, icon, toast, errorDialog } from "./ui.js";

const $ = (sel) => document.querySelector(sel);

/** @type {Object} The helpers formhire.js was set up with (api, view, formDialog, ...). */
let app;

/** @param {Object} helpers */
export function setupFormhireAdmin(helpers) {
    app = helpers;
}

/** Tab names, in the shape ui.js groupedTabs takes. */
export const FORMHIRE_ADMIN_TABS = { services: ["Services"], orders: ["Orders"], requests: ["Requests"], pictures: ["Pictures"] };

const pill = (st, label) => `<span class="status-pill ${esc(st)}">${esc(label || st)}</span>`;
const who = (u) => (u ? `<a href="#/formhire/user/${u.id}">${esc(u.displayName)}</a>` : "");

/**
 * Draw one of the Formhire tabs.
 * @param {string} tab - A key of FORMHIRE_ADMIN_TABS.
 * @param {URLSearchParams} params
 * @param {{show: (body: string) => void, reload: () => void}} panel - show puts the tab's HTML in the panel.
 */
export function drawFormhireAdminTab(tab, params, panel) {
    return tab === "pictures" ? drawPictures(params, panel) : drawTable(tab, params, panel);
}

/** Formhire's numbers for the overview, each linking to its list. */
export async function formhireAdminStats() {
    const data = await app.api("GET", "/admin/formhire?kind=services");
    const n = (table, statuses) => statuses.reduce((sum, st) => sum + (data.counts[table][st] || 0), 0);
    const stat = (label, value, tab, note = "Right now") => app.adminStatLink(label, value, `#/admin/${tab}`, note);
    return `<div class="admin-stat-grid">
        ${stat("Live services", n("formhire_gigs", ["active"]), "services?status=active")}
        ${stat("Paused services", n("formhire_gigs", ["paused"]), "services?status=paused")}
        ${stat("Orders going", n("formhire_orders", ["requested", "active", "delivered"]), "orders")}
        ${stat("Orders done", n("formhire_orders", ["completed"]), "orders?status=completed", "All time")}
        ${stat("Overdue orders", data.overdue, "orders?status=overdue")}
        ${stat("Unpaid orders", n("formhire_orders", ["unpaid"]), "orders?status=unpaid")}
        ${stat("Open requests", n("formhire_requests", ["open", "choosing"]), "requests?status=open")}
        ${stat("Unpaid requests", n("formhire_requests", ["unpaid"]), "requests?status=unpaid")}
        ${stat("Banned from Formhire", data.bans, "users")}
    </div>`;
}

/** Services, orders or requests: the same kind of table as Fbay's Listings tab. */
async function drawTable(kind, params, { show, reload }) {
    const search = params.get("search") || "";
    const status = params.get("status") || "";
    const page = Number(params.get("page") || 1);
    const data = await app.api("GET", `/admin/formhire?${new URLSearchParams({ kind, search, status, page })}`);
    const link = (changes) => `#/admin/${kind}?${new URLSearchParams({ search, status, page: 1, ...changes })}`;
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
    show(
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
                    <span class="muted">Page ${data.page} of ${data.pages} · ${fmt(data.total)} ${kind}</span>
                    <button class="btn small" id="admin-next" ${data.page >= data.pages ? "disabled" : ""}>Next</button>
                </div>`
                : `<div class="empty">No ${kind} match.</div>`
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
async function drawPictures(params, { show, reload }) {
    const data = await app.api("GET", `/admin/formhire/files?page=${Number(params.get("page")) || 1}`);
    const place = (f) => (f.requestId ? `<a href="#/formhire/request/${f.requestId}">Request #${f.requestId}</a>` : `Order #${f.orderId}`);
    show(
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
        ${data.pages > 1 ? `<div class="row"><a class="btn small${data.page > 1 ? "" : " hidden"}" href="#/admin/pictures?page=${data.page - 1}">Newer</a><span class="muted">Page ${data.page} of ${data.pages}</span><a class="btn small${data.page < data.pages ? "" : " hidden"}" href="#/admin/pictures?page=${data.page + 1}">Older</a></div>` : ""}`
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
