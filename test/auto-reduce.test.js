const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../lib/db");
const { MockFormbar } = require("./fake-formbar");
const { Market } = require("../lib/market");

async function setup(input = {}) {
    const db = openDatabase(":memory:");
    const formbar = new MockFormbar(db);
    await formbar.init();
    const market = new Market({ db, formbar, taxPercent: 10, taxPoolId: 77, paymentHours: 24 });
    const user = (id) => ({ id, displayName: market.userName(id), auth: `demo-${id}` });
    for (const u of formbar.listDemoUsers()) market.rememberUser(u.id, u.displayName);
    const l = await market.createListing(user(2), { type: "sale", itemId: 6, quantity: 1, price: 100, acceptOffers: true, pin: "1234", ...input });
    /** Pretend the next drop is due, then run the timer. */
    const pass = async () => {
        db.prepare("UPDATE listings SET reduce_next_at = ? WHERE id = ? AND reduce_next_at IS NOT NULL").run(new Date(Date.now() - 30 * 86400_000).toISOString(), l.id);
        await market.reducePrices();
        return market.detail(l.id, 2);
    };
    return { db, market, l, user, pass };
}

const auto = { by: 30, days: 3, min: 50 };

test("the price goes down each time, stops at the lowest price, and tells watchers", async () => {
    const { db, market, l, user, pass } = await setup({ autoReduce: auto });
    assert.deepEqual([l.autoReduce.on, l.autoReduce.by, l.autoReduce.min], [true, 30, 50]);
    market.setWatch(user(3), l.id, true);
    await market.reducePrices();
    assert.equal(market.detail(l.id, 2).price, 100); // not due yet
    let now = await pass(); // long overdue still means one drop
    assert.equal(now.price, 70);
    const wait = new Date(now.autoReduce.nextAt) - Date.now();
    assert.ok(wait > 2.9 * 86400_000 && wait <= 3 * 86400_000);
    now = await pass();
    assert.equal(now.price, 50); // not 40
    assert.equal(now.autoReduce.on, false);
    assert.equal((await pass()).price, 50);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE type = 'price_reduced' AND user_id = 2").get().n, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE type = 'price_drop' AND user_id = 3").get().n, 2);
});

test("buyers can't see that more drops are coming", async () => {
    const { market, l } = await setup({ autoReduce: auto });
    assert.equal(market.detail(l.id, 3).autoReduce, null);
    assert.equal(market.detail(l.id, null).autoReduce, null);
    assert.ok(!JSON.stringify(market.browse({}, 3)).includes('"min":50'));
});

test("it waits while an offer needs an answer", async () => {
    const { db, market, l, user, pass } = await setup({ autoReduce: auto });
    await market.makeOffer(user(3), l.id, { pogs: 60, pin: "1234" });
    assert.equal((await pass()).price, 100);
    db.prepare("UPDATE offers SET status = 'rejected'").run();
    assert.equal((await pass()).price, 70);
});

test("with a discount, the lowest price is still what buyers pay", async () => {
    const { market, l, user, pass } = await setup({ autoReduce: { by: 40, days: 1, min: 45 } });
    await market.setDiscount(user(2), l.id, 20); // buyers pay 80
    const now = await pass();
    assert.ok(now.price >= 45 && now.price <= 48, String(now.price));
    assert.ok((await pass()).price >= 45);
});

test("only the seller can set it, with sensible numbers, on Buy It Now listings", async () => {
    const { market, l, user, pass } = await setup();
    assert.equal(l.autoReduce, null);
    await assert.rejects(market.setAutoReduce(user(3), l.id, auto), /Only the seller/);
    for (const bad of [{ ...auto, min: 100 }, { ...auto, by: 0 }, { ...auto, days: 2 }, { ...auto, by: 1.5 }, {}]) await assert.rejects(market.setAutoReduce(user(2), l.id, bad));
    assert.equal((await market.setAutoReduce(user(2), l.id, auto)).autoReduce.on, true);
    assert.equal((await market.setAutoReduce(user(2), l.id, null)).autoReduce, null);
    assert.equal((await pass()).price, 100);
    await market.setAutoReduce(user(2), l.id, auto);
    await market.cancelListing(user(2), l.id);
    assert.equal((await pass()).price, 100); // ended listings stay as they were
});
