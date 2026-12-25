const { now, addMissingColumns } = require("./db");
const { MarketError } = require("./market");
const { checkText } = require("./moderation");

/**
 * Ban appeals. Someone banned from Fbay (which keeps them off both sites) or from Formhire only can
 * ask the admins to take the ban back, once per ban. the admin panel handles appeals of Fbay
 * bans and Formhire's handles appeals of Formhire bans. Accepting lifts the ban; declining keeps
 * it, with a note the person sees. Either way they get a notification.
 *
 * Someone banned from Fbay can't sign in, so they appeal from the sign-in page: signing in with
 * Formbar still proves who they are, and the server remembers that for a while (see routes.js).
 */

const SITES = { fbay: "Fbay", formhire: "Formhire" };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS ban_appeals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    site TEXT NOT NULL,
    ban_created_at TEXT NOT NULL,
    ban_reason TEXT NOT NULL DEFAULT '',
    ban_expires_at TEXT,
    ban_until_paid INTEGER NOT NULL DEFAULT 0,
    message TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    note TEXT NOT NULL DEFAULT '',
    handled_by INTEGER,
    handled_at TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (user_id, site, ban_created_at)
);
CREATE INDEX IF NOT EXISTS idx_ban_appeals_status ON ban_appeals (site, status);
`;

class Appeals {
    /**
     * @param {Object} opts
     * @param {import("./market").Market} opts.market
     * @param {import("./admin").Admin} opts.admin
     */
    constructor({ market, admin }) {
        this.market = market;
        this.admin = admin;
        this.db = market.db;
        this.db.exec(SCHEMA);
        addMissingColumns(this.db, "ban_appeals", { ban_until_paid: "INTEGER NOT NULL DEFAULT 0" });
    }

    site(site) {
        if (!Object.hasOwn(SITES, site)) throw new MarketError("Which ban are you appealing?");
        return site;
    }

    banOf(userId, site) {
        return site === "fbay" ? this.admin.banOf(userId) : this.admin.formhireBanOf(userId);
    }

    /** The person's ban on this site, and their appeal of it (if any). */
    mine(userId, site) {
        this.site(site);
        const ban = this.banOf(userId, site);
        if (!ban) return { ban: null, appeal: null, canAppeal: false };
        const row = this.db.prepare("SELECT * FROM ban_appeals WHERE user_id = ? AND site = ? AND ban_created_at = ?").get(userId, site, ban.createdAt);
        return { ban: { reason: ban.reason, createdAt: ban.createdAt, expiresAt: ban.expiresAt, untilPaid: Boolean(ban.untilPaid) }, appeal: row ? this.present(row, false) : null, canAppeal: !row };
    }

    /**
     * Appeal a ban.
     * @param {{id: number, displayName?: string}} who
     * @param {string} site - "fbay" or "formhire".
     * @param {string} message - Why the ban should be lifted.
     */
    create(who, site, message) {
        this.site(site);
        const ban = this.banOf(who.id, site);
        if (!ban) throw new MarketError(`You aren't banned from ${SITES[site]}.`);
        const text = String(message ?? "").trim();
        if (text.length < 10) throw new MarketError("Tell the admins a bit more about why the ban should be lifted.");
        if (text.length > 1000) throw new MarketError("Keep your appeal under 1000 characters.");
        const check = checkText(text);
        if (!check.ok) throw new MarketError(check.inappropriate ? "Your appeal has something inappropriate in it. Take it out and try again." : check.message);
        if (this.db.prepare("SELECT 1 FROM ban_appeals WHERE user_id = ? AND site = ? AND ban_created_at = ?").get(who.id, site, ban.createdAt)) {
            throw new MarketError("You already appealed this ban. You can only appeal each ban once.");
        }
        if (who.displayName) this.market.rememberUser(who.id, who.displayName);
        this.db
            .prepare("INSERT INTO ban_appeals (user_id, site, ban_created_at, ban_reason, ban_expires_at, ban_until_paid, message, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
            .run(who.id, site, ban.createdAt, ban.reason, ban.expiresAt, ban.untilPaid ? 1 : 0, text, now());
        return this.mine(who.id, site);
    }

    /** Appeals for the admin panel: of one site's bans, or both (null). */
    adminList(site = null, status = "open") {
        if (site) this.site(site);
        const rows = this.db
            .prepare(`SELECT * FROM ban_appeals WHERE (?1 IS NULL OR site = ?1) ${status === "all" ? "" : "AND status = 'open'"} ORDER BY id DESC LIMIT 100`)
            .all(site);
        const open = this.db.prepare("SELECT COUNT(*) AS n FROM ban_appeals WHERE (?1 IS NULL OR site = ?1) AND status = 'open'").get(site).n;
        return { appeals: rows.map((r) => this.present(r, true)), open };
    }

    present(r, forAdmin) {
        const ban = forAdmin ? this.banOf(r.user_id, r.site) : null;
        return {
            id: r.id,
            site: r.site,
            message: r.message,
            status: r.status,
            note: r.note,
            createdAt: r.created_at,
            handledAt: r.handled_at,
            ban: { reason: r.ban_reason, createdAt: r.ban_created_at, expiresAt: r.ban_expires_at, untilPaid: Boolean(r.ban_until_paid) },
            ...(forAdmin
                ? {
                      user: { id: r.user_id, displayName: this.market.userName(r.user_id) },
                      stillBanned: Boolean(ban && ban.createdAt === r.ban_created_at),
                      handledBy: r.handled_by == null ? null : this.admin.bannerOf(r.handled_by),
                  }
                : {}),
        };
    }

    /**
     * An admin accepts (lifts the ban) or declines (keeps it) an appeal.
     * @param {import("./market").Actor} actor
     * @param {number} appealId
     * @param {boolean} accept
     * @param {string} [note] - Shown to the person.
     */
    decide(actor, appealId, accept, note = "") {
        const row = this.db.prepare("SELECT * FROM ban_appeals WHERE id = ?").get(Number(appealId));
        if (!row) throw new MarketError("That appeal doesn't exist.", 404);
        if (row.status !== "open") throw new MarketError("That appeal was already answered.");
        const text = String(note ?? "").trim().slice(0, 500);
        const site = SITES[row.site];
        const ban = this.banOf(row.user_id, row.site);
        if (accept && ban && ban.createdAt === row.ban_created_at) {
            if (row.site === "fbay") this.admin.unban(actor, row.user_id);
            else this.admin.unbanFromFormhire(actor, row.user_id);
        }
        this.db.prepare("UPDATE ban_appeals SET status = ?, note = ?, handled_by = ?, handled_at = ? WHERE id = ?").run(accept ? "accepted" : "declined", text, actor.id, now(), row.id);
        this.admin.log(actor, accept ? "appeal_accept" : "appeal_decline", { targetUserId: row.user_id, detail: `${site} ban appeal #${row.id}${text ? `: ${text}` : ""}` });
        this.market.notify(
            row.user_id,
            "appeal",
            accept ? `Your appeal was accepted, so your ${site} ban is lifted.${text ? ` Note from the admins: ${text}` : ""}` : `Your appeal of your ${site} ban was declined.${text ? ` Note from the admins: ${text}` : ""}`
        );
        return { ok: true, status: accept ? "accepted" : "declined" };
    }
}

module.exports = { Appeals, APPEAL_SITES: SITES };
