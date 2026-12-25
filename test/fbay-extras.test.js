// Watcher alerts, price changes, unpaid reminders and the browse price filter.
const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../lib/db");
const { MockFormbar } = require("./fake-formbar");
const { Market } = require("../lib/market");

async function setup() {
    const db = openDatabase(":memory:");
    const formbar = new MockFormbar(db);
    await formbar.init();
    const market = new Market({ db, formbar, taxPercent: 10, taxPoolId: 77 });
    const users = {};
    for (const u of formbar.listDemoUsers()) {
        market.rememberUser(u.id, u.displayName);
        users[u.id] = { id: u.id, displayName: u.displayName, auth: `demo-${u.id}` };
    }
    return { db, market, users };
}

const notes = (db, userId, type) => db.prepare("SELECT text FROM notifications WHERE user_id = ? AND type = ?").all(userId, type).map((r) => r.text);

test("watchers hear about price drops and sales, but not price rises", async () => {
    const { db, market, users } = await setup();
    const l = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 100, pin: "1234" });
    market.setWatch(users[3], l.id, true);
    market.setWatch(users[4], l.id, true);
    await market.setPrice(users[2], l.id, 120);
    assert.equal(notes(db, 3, "price_drop").length, 0);
    await market.setPrice(users[2], l.id, 80);
    assert.match(notes(db, 3, "price_drop")[0], /now 80 digipogs \(was 120\)/);
    await market.setDiscount(users[2], l.id, 50);
    assert.match(notes(db, 3, "price_drop")[1], /now 40 digipogs \(was 80\)/);
    assert.equal(market.detail(l.id, 3).priceDropped, true);
    await market.buyNow(users[4], l.id, "1234");
    assert.equal(notes(db, 3, "watch_sold").length, 1);
    assert.equal(notes(db, 4, "watch_sold").length, 0, "the buyer gets their own notice instead");
});

test("only the seller can change a price, and only on an active Buy It Now", async () => {
    const { market, users } = await setup();
    const sale = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 100, pin: "1234" });
    await assert.rejects(market.setPrice(users[3], sale.id, 50), /Only the seller/);
    await assert.rejects(market.setPrice(users[2], sale.id, 0), /Price/);
    const auction = await market.createListing(users[2], { type: "auction", itemId: 6, quantity: 1, startPrice: 10, durationMinutes: 60, pin: "1234" });
    await assert.rejects(market.setPrice(users[2], auction.id, 50), /fixed-price/);
    assert.equal((await market.setPrice(users[2], sale.id, 70)).price, 70);
});

test("watchers hear once when an auction is about to end", async () => {
    const { db, market, users } = await setup();
    const a = await market.createListing(users[2], { type: "auction", itemId: 4, quantity: 1, startPrice: 10, durationMinutes: 10, pin: "1234" });
    market.setWatch(users[3], a.id, true);
    market.sendTimedNotices();
    market.sendTimedNotices();
    assert.equal(notes(db, 3, "ending_soon").length, 1);
});

test("sellers can remind an offer buyer to pay, rate-limited, and hear when time runs out", async () => {
    const { db, market, users } = await setup();
    const l = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 100, acceptOffers: true, pin: "1234" });
    const offered = await market.makeOffer(users[3], l.id, { pogs: 80, pin: "1234" });
    const offerId = db.prepare("SELECT id FROM offers WHERE listing_id = ?").get(l.id).id;
    await market.respondToOffer(users[2], offerId, "accept");
    assert.equal(market.detail(l.id, 2).status, "awaiting_payment", offered && "offer accepted, waiting for payment");
    assert.equal(market.detail(l.id, 2).canRemind, true);
    await assert.rejects(async () => market.remindBuyer(users[4], l.id), /Only the seller/);
    market.remindBuyer(users[2], l.id);
    assert.match(notes(db, 3, "pay").at(-1), /Reminder from/);
    assert.throws(() => market.remindBuyer(users[2], l.id), /one reminder every/);
    assert.equal(market.detail(l.id, 2).canRemind, false);

    db.prepare("UPDATE listings SET pay_by = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), l.id);
    market.sendTimedNotices();
    market.sendTimedNotices();
    assert.equal(notes(db, 2, "unpaid").length, 1);
});

test("browse filters by price range and leaves trades out of it", async () => {
    const { market, users } = await setup();
    await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 50, pin: "1234" });
    await market.createListing(users[2], { type: "sale", itemId: 6, quantity: 1, price: 500, pin: "1234" });
    await market.createListing(users[2], { type: "trade", itemId: 6, quantity: 1, tradeWants: "anything", pin: "1234" });
    const prices = (q) => market.browse({ pageSize: 50, ...q }, 9).listings.map((l) => l.price ?? "trade").sort();
    assert.equal(market.browse({ pageSize: 50 }, 9).total, 3);
    assert.deepEqual(prices({ maxPrice: "100" }), [50]);
    assert.deepEqual(prices({ minPrice: "100" }), [500]);
    assert.deepEqual(prices({ minPrice: "10", maxPrice: "1000" }), [50, 500]);
});
