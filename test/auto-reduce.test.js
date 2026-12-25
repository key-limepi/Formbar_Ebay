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

const auto = { by: 10, days: 3, max: 25 };

test("the discount grows each time, stops at the biggest one, and the regular price never changes", async () => {
    const { db, market, l, user, pass } = await setup({ autoReduce: auto });
    assert.deepEqual([l.autoReduce.on, l.autoReduce.by, l.autoReduce.max], [true, 10, 25]);
    market.setWatch(user(3), l.id, true);
    await market.reducePrices();
    assert.equal(market.detail(l.id, 2).discountPercent, 0); // not due yet
    let now = await pass(); // long overdue still means one drop
    assert.deepEqual([now.discountPercent, now.price, now.originalPrice], [10, 90, 100]);
    const wait = new Date(now.autoReduce.nextAt) - Date.now();
    assert.ok(wait > 2.9 * 86400_000 && wait <= 3 * 86400_000);
    await pass();
    now = await pass();
    assert.deepEqual([now.discountPercent, now.price, now.originalPrice], [25, 75, 100]); // not 30%
    assert.equal(now.autoReduce.on, false);
    assert.equal((await pass()).price, 75);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE type = 'price_reduced' AND user_id = 2").get().n, 3);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE type = 'price_drop' AND user_id = 3").get().n, 3);
});

test("buyers can't see that more drops are coming", async () => {
    const { market, l } = await setup({ autoReduce: auto });
    assert.equal(market.detail(l.id, 3).autoReduce, null);
    assert.equal(market.detail(l.id, null).autoReduce, null);
    assert.ok(!JSON.stringify(market.browse({}, 3)).includes('"max":25'));
});

test("it waits while an offer needs an answer", async () => {
    const { db, market, l, user, pass } = await setup({ autoReduce: auto });
    await market.makeOffer(user(3), l.id, { pogs: 60, pin: "1234" });
    assert.equal((await pass()).price, 100);
    db.prepare("UPDATE offers SET status = 'rejected'").run();
    assert.equal((await pass()).price, 90);
});

test("it adds to the seller's own discount, and never takes a bigger one away", async () => {
    const { market, l, user, pass } = await setup({ autoReduce: auto });
    await market.setDiscount(user(2), l.id, 12);
    assert.equal((await pass()).discountPercent, 22);
    await market.setDiscount(user(2), l.id, 60);
    const now = await pass();
    assert.deepEqual([now.discountPercent, now.autoReduce.on], [60, false]);
    await assert.rejects(market.setAutoReduce(user(2), l.id, auto), /already 60% off/);
});

test("a price too small to discount is left alone", async () => {
    const { market, l, user, pass } = await setup({ autoReduce: { by: 60, days: 1, max: 60 } });
    await market.setPrice(user(2), l.id, 2);
    const now = await pass();
    assert.deepEqual([now.price, now.discountPercent, now.autoReduce.on], [2, 0, false]);
});

test("drops set up as digipog amounts before this change don't run", async () => {
    const { db, market, l, pass } = await setup();
    db.prepare("UPDATE listings SET reduce_by = 30, reduce_days = 3, reduce_next_at = '2020-01-01' WHERE id = ?").run(l.id);
    assert.equal((await pass()).price, 100);
    assert.equal(market.detail(l.id, 2).autoReduce, null);
});

test("only the seller can set it, with sensible numbers, on Buy It Now listings", async () => {
    const { market, l, user, pass } = await setup();
    assert.equal(l.autoReduce, null);
    await assert.rejects(market.setAutoReduce(user(3), l.id, auto), /Only the seller/);
    for (const bad of [{ ...auto, max: 100 }, { ...auto, max: 5 }, { ...auto, by: 0 }, { ...auto, days: 2 }, { ...auto, by: 1.5 }, {}]) await assert.rejects(market.setAutoReduce(user(2), l.id, bad));
    assert.equal((await market.setAutoReduce(user(2), l.id, auto)).autoReduce.on, true);
    assert.equal((await market.setAutoReduce(user(2), l.id, null)).autoReduce, null);
    assert.equal((await pass()).price, 100);
    await market.setAutoReduce(user(2), l.id, auto);
    await market.cancelListing(user(2), l.id);
    assert.equal((await pass()).price, 100); // ended listings stay as they were
});
