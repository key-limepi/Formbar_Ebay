const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../lib/db");
const { MockFormbar } = require("./fake-formbar");
const { Market } = require("../lib/market");
const { Formhire } = require("../lib/formhire");
const { Admin } = require("../lib/admin");
const { Moderation } = require("../lib/moderation");

async function setup() {
    const db = openDatabase(":memory:");
    const formbar = new MockFormbar(db);
    await formbar.init();
    const market = new Market({ db, formbar, taxPercent: 10, taxPoolId: 77, paymentHours: 24 });
    const admin = new Admin({ market, formbar, adminIds: [1] });
    const fh = new Formhire({ market, formbar, moderation: new Moderation({ market, admin }) });
    const users = {};
    for (const u of formbar.listDemoUsers()) {
        market.rememberUser(u.id, u.displayName);
        users[u.id] = { id: u.id, displayName: u.displayName, auth: `demo-${u.id}` };
    }
    return { db, fh, rq: fh.requests, users };
}

const gigInput = { title: "I will draw your avatar", description: "A cute drawing.", category: "art", price: 100, deliveryDays: 2, picture: "design:pencil:yellow" };
const requestInput = { title: "Sprites for my game!", details: "4 enemies, 32x32.", category: "sprites", reward: 100, days: 3, pin: "1234" };
const fromNow = (hours) => new Date(Date.now() + hours * 3600 * 1000).toISOString();
const notices = (db, userId, like) => db.prepare("SELECT * FROM notifications WHERE user_id = ? AND text LIKE ?").all(userId, like);

async function order(fh, users, { accept = true } = {}) {
    const g = await fh.createGig(users[4], gigInput);
    const o = await fh.placeOrder(users[5], g.id, { requirements: "A cat", pin: "1234" });
    return accept ? fh.respond(users[4], o.id, "accept") : o;
}

test("the buyer gets one reminder when the time to pay is nearly up", async () => {
    const { db, fh, users } = await setup();
    const o = await order(fh, users);
    await fh.deliver(users[4], o.id, { text: "Done" });
    const setPayBy = (hours) => db.prepare("UPDATE formhire_orders SET pay_by = ? WHERE id = ?").run(fromNow(hours), o.id);
    const count = () => notices(db, 5, "%reminder%").length;
    fh.sendPayReminders(); // 24 hours left
    setPayBy(7); // a quarter of 24 hours is 6
    fh.sendPayReminders();
    assert.equal(count(), 0);
    setPayBy(5);
    fh.sendPayReminders();
    fh.sendPayReminders();
    assert.equal(count(), 1);
    // A new delivery after changes starts a new time to pay, with its own reminder.
    await fh.askForChanges(users[5], o.id, "Bigger ears");
    await fh.deliver(users[4], o.id, { text: "Bigger" });
    setPayBy(1);
    fh.sendPayReminders();
    assert.equal(count(), 2);
});

test("declining can give a reason, which the buyer is told", async () => {
    const { db, fh, users } = await setup();
    const o = await order(fh, users, { accept: false });
    await assert.rejects(fh.decline(users[5], o.id, "no"), /Only the seller/);
    await assert.rejects(fh.decline(users[4], o.id, "x".repeat(301)), /at most 300/);
    const d = await fh.decline(users[4], o.id, "  Too busy this week  ");
    assert.equal(d.status, "declined");
    assert.equal(notices(db, 5, "%Reason: Too busy this week").length, 1);
});

test("an order says how many rounds of changes are left", async () => {
    const { fh, users } = await setup();
    let o = await order(fh, users);
    assert.equal(o.revisionsLeft, 5);
    for (let i = 1; i <= 5; i++) {
        await fh.deliver(users[4], o.id, { text: "Done" });
        o = await fh.askForChanges(users[5], o.id, "Again");
        assert.deepEqual([o.revisionsUsed, o.revisionsLeft], [i, 5 - i]);
    }
    await fh.deliver(users[4], o.id, { text: "Done" });
    await assert.rejects(fh.askForChanges(users[5], o.id, "Again"), /5 times/);
});

test("browse filters by max price and max delivery days", async () => {
    const { fh, users } = await setup();
    await fh.createGig(users[4], gigInput);
    await fh.createGig(users[4], { ...gigInput, price: 500, deliveryDays: 1 });
    const prices = (q) => fh.browse(q).gigs.map((g) => g.price).sort((a, b) => a - b);
    assert.deepEqual(prices({ maxPrice: "100" }), [100]);
    assert.deepEqual(prices({ maxDays: "1" }), [500]);
    assert.deepEqual(prices({ maxPrice: "100", maxDays: "1" }), []);
    assert.deepEqual(prices({ maxPrice: "", maxDays: "abc" }), [100, 500]);
});

test("the poster can push a deadline later, up to 30 days in all", async () => {
    const { db, rq, users } = await setup();
    const r = await rq.create(users[4], requestInput);
    assert.equal(r.maxExtendDays, 27);
    await rq.enter(users[5], r.id, { text: "Slimes" });
    assert.throws(() => rq.extend(users[5], r.id, { days: 1 }), /Only the person/);
    for (const days of [0, -1, 1.5, 28]) assert.throws(() => rq.extend(users[4], r.id, { days }), /whole number/);
    const d = rq.extend(users[4], r.id, { days: 2 });
    assert.equal(Date.parse(d.request.endsAt) - Date.parse(r.endsAt), 2 * 86400 * 1000);
    assert.equal(notices(db, 5, "%open 2 more days%").length, 1);
    assert.equal(rq.extend(users[4], r.id, { days: 25 }).request.maxExtendDays, 0);
    assert.throws(() => rq.extend(users[4], r.id, { days: 1 }), /at most 30/);
    db.prepare("UPDATE formhire_requests SET ends_at = ? WHERE id = ?").run(fromNow(-1), r.id);
    assert.throws(() => rq.extend(users[4], r.id, { days: 1 }), /still taking entries/);
});

test("admins can list overdue orders", async () => {
    const { db, fh, users } = await setup();
    const a = await order(fh, users);
    const b = await order(fh, users);
    await order(fh, users); // on time
    await fh.deliver(users[4], b.id, { text: "Done" });
    assert.equal(fh.adminList({ kind: "orders", status: "overdue" }).total, 0);
    db.prepare("UPDATE formhire_orders SET due_at = ? WHERE id = ?").run(fromNow(-1), a.id);
    db.prepare("UPDATE formhire_orders SET pay_by = ? WHERE id = ?").run(fromNow(-1), b.id);
    const list = fh.adminList({ kind: "orders", status: "overdue" });
    assert.deepEqual(list.items.map((o) => o.id).sort(), [a.id, b.id].sort());
    assert.equal(fh.adminList({ kind: "services" }).overdue, 2);
});
