const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../lib/db");
const { MockFormbar } = require("./fake-formbar");
const { Market } = require("../lib/market");
const { Admin } = require("../lib/admin");
const { Appeals } = require("../lib/appeals");

async function setup() {
    const db = openDatabase(":memory:");
    const formbar = new MockFormbar(db);
    await formbar.init();
    const market = new Market({ db, formbar, taxPercent: 10, taxPoolId: 77 });
    const admin = new Admin({ market, formbar, adminIds: [90] });
    const appeals = new Appeals({ market, admin });
    const users = {};
    for (const u of formbar.listDemoUsers()) {
        market.rememberUser(u.id, u.displayName);
        users[u.id] = { id: u.id, displayName: u.displayName, auth: `demo-${u.id}` };
    }
    const adminActor = { id: 90, displayName: "Admin" };
    return { db, admin, appeals, users, adminActor };
}

test("a banned person can appeal once, and an accepted appeal lifts the ban", async () => {
    const { admin, appeals, users, adminActor, db } = await setup();
    assert.throws(() => appeals.create(users[3], "fbay", "please unban me, it was a mistake"), /aren't banned/);
    await admin.ban(adminActor, 3, "Spamming", 24);
    assert.equal(appeals.mine(3, "fbay").canAppeal, true);
    assert.throws(() => appeals.create(users[3], "fbay", "pls"), /bit more/);
    assert.throws(() => appeals.create(users[3], "fbay", "this ban is sh1t, unban me"), /inappropriate/);
    appeals.create(users[3], "fbay", "I only posted twice, it was a mistake.");
    assert.throws(() => appeals.create(users[3], "fbay", "Another appeal for the same ban"), /once/);
    const mine = appeals.mine(3, "fbay");
    assert.equal(mine.canAppeal, false);
    assert.equal(mine.appeal.status, "open");
    // Each site's panel only sees its own appeals.
    assert.equal(appeals.adminList("formhire").appeals.length, 0);
    const list = appeals.adminList("fbay");
    assert.equal(list.open, 1);
    assert.equal(list.appeals[0].stillBanned, true);
    appeals.decide(adminActor, list.appeals[0].id, true, "Sorry about that!");
    assert.equal(admin.banOf(3), null);
    assert.equal(appeals.adminList("fbay").open, 0);
    assert.equal(appeals.adminList(null, "all").appeals.length, 1); // both sites together
    assert.throws(() => appeals.decide(adminActor, list.appeals[0].id, false), /already answered/);
    const note = db.prepare("SELECT text FROM notifications WHERE user_id = 3 AND type = 'appeal'").get();
    assert.match(note.text, /accepted.*Sorry about that/);
});

test("a declined appeal keeps the ban, and Formhire bans are appealed separately", async () => {
    const { admin, appeals, users, adminActor } = await setup();
    await admin.banFromFormhire(adminActor, 4, "Didn't deliver", 168);
    appeals.create(users[4], "formhire", "I delivered it on time, check the order.");
    const [a] = appeals.adminList("formhire").appeals;
    appeals.decide(adminActor, a.id, false, "The order was 3 days late.");
    assert.ok(admin.formhireBanOf(4));
    const mine = appeals.mine(4, "formhire");
    assert.equal(mine.appeal.status, "declined");
    assert.equal(mine.appeal.note, "The order was 3 days late.");
    assert.equal(mine.canAppeal, false);
    // A new ban can be appealed again.
    admin.unbanFromFormhire(adminActor, 4);
    await new Promise((r) => setTimeout(r, 5));
    await admin.banFromFormhire(adminActor, 4, "Again", 24);
    assert.equal(appeals.mine(4, "formhire").canAppeal, true);
});

test("a ban for not paying on Formhire lasts until they pay, or until their appeal is accepted", async () => {
    const { admin, appeals, users, adminActor } = await setup();
    assert.equal(admin.autoBanFromFormhire(3, `Didn't pay for "Logo".`), true);
    const ban = admin.formhireBanOf(3);
    assert.equal(ban.untilPaid, true);
    assert.equal(ban.expiresAt, null);
    // A second unpaid item keeps the same ban, so an appeal of it still counts.
    appeals.create(users[3], "formhire", "I forgot, I'll pay it today, sorry about that.");
    assert.equal(admin.autoBanFromFormhire(3, `Didn't pay for "Song".`), true);
    assert.equal(admin.formhireBanOf(3).createdAt, ban.createdAt);
    assert.equal(appeals.adminList("formhire").appeals[0].ban.untilPaid, true);
    // Paying lifts it only once nothing is left unpaid.
    assert.equal(admin.liftPaidFormhireBan(3, 1), false);
    assert.ok(admin.formhireBanOf(3));
    // An accepted appeal lifts it even though they still owe.
    appeals.decide(adminActor, appeals.adminList("formhire").appeals[0].id, true);
    assert.equal(admin.formhireBanOf(3), null);
});

test("paying doesn't lift a Formhire ban an admin gave", async () => {
    const { admin, users, adminActor } = await setup();
    await admin.banFromFormhire(adminActor, 4, "Spam", 24);
    assert.equal(admin.liftPaidFormhireBan(4, 0), false);
    assert.ok(admin.formhireBanOf(4));
    // An admin's ban gets replaced by a ban for not paying only if it ends by itself.
    assert.equal(admin.autoBanFromFormhire(4, "Didn't pay."), true);
    assert.equal(admin.formhireBanOf(4).untilPaid, true);
    // Admins can still change a ban for not paying into one of theirs.
    await admin.banFromFormhire(adminActor, 4, "Spam", 0);
    assert.equal(admin.formhireBanOf(4).untilPaid, false);
    assert.equal(admin.autoBanFromFormhire(4, "Didn't pay again."), false, "a permanent ban stays");
    assert.equal(admin.liftPaidFormhireBan(4, 0), false);
    void users;
});

test("a shill bidding ban has no end date, and an accepted appeal lifts it", async () => {
    const { admin, appeals, users, adminActor, db } = await setup();
    await admin.applyBan(5, "Shill bidding: won Golden Pog and didn't pay within 24 hours.", 0, null);
    assert.equal(admin.banOf(5).expiresAt, null);
    appeals.create(users[5], "fbay", "My PIN didn't work, I really meant to pay for it.");
    appeals.decide(adminActor, appeals.adminList("fbay").appeals[0].id, true);
    assert.equal(admin.banOf(5), null);
    void db;
});
