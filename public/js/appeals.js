// Ban appeals (see lib/appeals.js), shared by Fbay and Formhire:
//  - appealBox: on Fbay's sign-in page after a banned person signs in, and on Formhire's ban screen.
//    It shows their appeal if they sent one, or a form to send one (once per ban).
//  - drawAdminAppeals: the Appeals tab of the admin panel, where admins accept (lift the ban) or
//    decline (keep it, with a note the person sees).

import { esc, ago, toast, errorDialog, pinPad } from "./ui.js";

const SITE_NAMES = { fbay: "Fbay", formhire: "Formhire" };
const STATUS_TEXT = { open: "Waiting for the admins", accepted: "Accepted", declined: "Declined" };
const STATUS_PILL = { open: "pending", accepted: "done", declined: "failed" };

/**
 * Fill `el` with the person's appeal of their ban on `site`, or a form to send one.
 * @param {HTMLElement} el
 * @param {string} site - "fbay" or "formhire".
 * @param {(method: string, path: string, body?: any) => Promise<any>} api
 */
export async function appealBox(el, site, api) {
    let data;
    try {
        data = await api("GET", `/appeals/mine?site=${site}`);
    } catch {
        el.innerHTML = "";
        return;
    }
    if (!data.ban) {
        el.innerHTML = "";
        return;
    }
    // A shill bidder can pay for what they won, for a week after the ban, and that lifts it.
    const owed = data.owed?.length
        ? `<div class="panel appeal-box appeal-owed">
            <div class="appeal-head"><b>Pay to lift your ban</b></div>
            <p class="muted">You still have time to pay for what you won. Pay for it and your ban lifts right away.</p>
            ${data.owed
                .map(
                    (o) => `<div class="appeal-owed-row"><div><b>${esc(o.title)}</b><div class="muted" style="font-size:13px">Pay by ${esc(new Date(o.payBy).toLocaleString())}</div></div>
                    <button class="btn primary" type="button" data-pay="${o.id}" data-sfx="select">Pay ${o.price} Digipogs</button></div>`
                )
                .join("")}
        </div>`
        : "";
    const wirePay = () =>
        el.querySelectorAll("[data-pay]").forEach((b) => {
            b.onclick = async () => {
                const pin = await pinPad("Enter your Formbar PIN to pay for what you won.");
                if (!pin) return;
                b.disabled = true;
                try {
                    const r = await api("POST", `/appeals/pay/${b.dataset.pay}`, { pin });
                    if (r.lifted) {
                        el.innerHTML = `<div class="panel appeal-box"><div class="appeal-head"><b>You're unbanned!</b></div><p>Thanks for paying. Your Fbay ban is lifted, so sign in again to get back to shopping.</p></div>`;
                        document.querySelector(".login-message")?.remove();
                        toast("Ban lifted", "You paid for what you won, so your Fbay ban is lifted.");
                    } else appealBox(el, site, api);
                } catch (err) {
                    b.disabled = false;
                    errorDialog(err);
                }
            };
        });
    const a = data.appeal;
    if (a) {
        el.innerHTML = `${owed}<div class="panel appeal-box">
            <div class="appeal-head"><b>Your appeal</b><span class="status-pill ${STATUS_PILL[a.status]}">${STATUS_TEXT[a.status]}</span></div>
            <p class="appeal-text">“${esc(a.message)}”</p>
            <p class="muted appeal-meta">Sent ${ago(a.createdAt)}${a.handledAt ? ` · answered ${ago(a.handledAt)}` : ""}</p>
            ${a.note ? `<p class="appeal-note"><b>Note from the admins:</b> ${esc(a.note)}</p>` : ""}
            ${a.status === "open" ? `<p class="muted">An admin will read it soon. You'll get a notification when they answer.</p>` : a.status === "declined" ? `<p class="muted">Each ban can only be appealed once.</p>` : ""}
        </div>`;
        wirePay();
        return;
    }
    el.innerHTML = `${owed}<form class="panel appeal-box" id="appeal-form">
        <div class="appeal-head"><b>Appeal this ban</b></div>
        <p class="muted">Think the ban is a mistake, or that it's too harsh? Tell the ${SITE_NAMES[site]} admins why. You can appeal each ban once.</p>
        <textarea class="field" name="message" rows="4" maxlength="1000" required placeholder="What happened, and why the ban should be lifted..."></textarea>
        <div class="appeal-actions"><span class="muted appeal-count">0 / 1000</span><button class="btn primary" type="submit" data-sfx="select">Send Appeal</button></div>
    </form>`;
    wirePay();
    const form = el.querySelector("#appeal-form");
    const box = form.querySelector("[name=message]");
    box.oninput = () => (form.querySelector(".appeal-count").textContent = `${box.value.length} / 1000`);
    form.onsubmit = async (e) => {
        e.preventDefault();
        const button = form.querySelector("button");
        button.disabled = true;
        try {
            await api("POST", "/appeals", { site, message: box.value });
            toast("Appeal sent", `The ${SITE_NAMES[site]} admins will look at it soon.`);
            appealBox(el, site, api);
        } catch (err) {
            button.disabled = false;
            errorDialog(err);
        }
    };
}

/**
 * The Appeals tab of the admin panel: appeals of Fbay and Formhire bans together.
 * @param {Object} opts
 * @param {URLSearchParams} opts.params
 * @param {Function} opts.api
 * @param {Function} opts.formDialog
 * @param {(body: string) => void} opts.show - Puts the tab's HTML in the panel.
 * @param {(user: {id: number, displayName: string}, site: string) => string} opts.userLink
 * @param {() => void} opts.reload
 */
export async function drawAdminAppeals({ params, api, formDialog, show, userLink, reload }) {
    const status = params.get("status") === "all" ? "all" : "open";
    const site = SITE_NAMES[params.get("site")] ? params.get("site") : "";
    const data = await api("GET", `/admin/appeals?${new URLSearchParams({ site, status })}`);
    const until = (b) => (b.untilPaid ? "until they pay what they owe" : b.expiresAt ? `until ${new Date(b.expiresAt).toLocaleString()}` : "permanent");
    show(`<form class="filters" id="appeal-filter">
            <select class="field" name="status"><option value="open"${status === "open" ? " selected" : ""}>Open appeals (${data.open})</option><option value="all"${status === "all" ? " selected" : ""}>All appeals</option></select>
            <select class="field" name="site"><option value="">Fbay and Formhire</option>${Object.entries(SITE_NAMES).map(([k, v]) => `<option value="${k}"${k === site ? " selected" : ""}>${v} only</option>`).join("")}</select>
        </form>
        ${
            data.appeals.length
                ? `<table class="simple admin-table appeal-table"><tr><th>Who</th><th>Their ban</th><th>Their appeal</th><th>Status</th><th></th></tr>${data.appeals
                      .map(
                          (a) => `<tr><td>${userLink(a.user, a.site)}<div class="muted" style="font-size:12px">${ago(a.createdAt)}</div></td>
                        <td><span class="type-chip">${SITE_NAMES[a.site]}</span> ${esc(a.ban.reason || "No reason given")}<div class="muted" style="font-size:12px">${until(a.ban)}${a.status === "open" && !a.stillBanned ? " · already over" : ""}</div></td>
                        <td class="appeal-msg">${esc(a.message)}${a.note ? `<div class="muted" style="font-size:12px">Note: ${esc(a.note)}</div>` : ""}</td>
                        <td><span class="status-pill ${STATUS_PILL[a.status]}">${a.status}</span>${a.handledBy ? `<div class="muted" style="font-size:12px">by ${esc(a.handledBy.displayName)}</div>` : ""}</td>
                        <td class="actions-cell">${a.status === "open" ? `<button class="btn small primary" data-accept="${a.id}">Accept</button><button class="btn small danger" data-decline="${a.id}">Decline</button>` : ""}</td></tr>`
                  )
                      .join("")}</table>`
                : `<div class="empty">No ${status === "open" ? "open " : ""}appeals${site ? ` of ${SITE_NAMES[site]} bans` : ""}.</div>`
        }`);
    document.querySelector("#appeal-filter").onchange = (e) => (location.hash = `#/admin/appeals?${new URLSearchParams(new FormData(e.currentTarget))}`);
    const find = (id) => data.appeals.find((a) => a.id === Number(id));
    const decide = async (a, accept) => {
        const values = await formDialog({
            title: accept ? "Accept appeal" : "Decline appeal",
            body: `<p>${accept ? `This lifts <b>${esc(a.user.displayName)}</b>'s ${SITE_NAMES[a.site]} ban${a.site === "fbay" ? ", which covers Formhire too" : ""}.` : `<b>${esc(a.user.displayName)}</b> stays banned and can't appeal this ban again.`}</p>
                <label>Note to them<textarea class="field" name="note" rows="3" maxlength="500" placeholder="Optional"></textarea></label>`,
            ok: accept ? "Accept and Unban" : "Decline",
            danger: !accept,
        });
        if (!values) return;
        try {
            await api("POST", `/admin/appeals/${a.id}/${accept ? "accept" : "decline"}`, { note: values.note });
            toast(accept ? "Appeal accepted" : "Appeal declined", accept ? `${a.user.displayName} is unbanned.` : `${a.user.displayName} stays banned.`, { sound: false });
            reload();
        } catch (err) {
            errorDialog(err);
        }
    };
    document.querySelectorAll("[data-accept]").forEach((b) => (b.onclick = () => decide(find(b.dataset.accept), true)));
    document.querySelectorAll("[data-decline]").forEach((b) => (b.onclick = () => decide(find(b.dataset.decline), false)));
}
