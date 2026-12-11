const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../lib/db");
const { MockFormbar } = require("./fake-formbar");
const { Market } = require("../lib/market");

// The mock applies Formbar RC's 10% transfer tax to every digipog credit, like the real server.
const afterFormbarTax = (n) => (Math.floor(n * 0.9) > 1 ? Math.floor(n * 0.9) : 1);
const TAX_POOL = 77;

/**
 * Fresh in-memory market with demo data.
 * @returns {Promise<{market: Market, formbar: MockFormbar, users: Object}>}
 */
async function setup() {
    const db = openDatabase(":memory:");
    const formbar = new MockFormbar(db);
    await formbar.init();
    const market = new Market({ db, formbar, taxPercent: 10, taxPoolId: TAX_POOL });
    const users = {};
    for (const u of formbar.listDemoUsers()) {
        market.rememberUser(u.id, u.displayName);
        users[u.id] = { id: u.id, displayName: u.displayName, auth: `demo-${u.id}` };
    }
    return { market, formbar, users };
}

/** Wait for queued deliveries to finish. */
async function flush(market) {
    await new Promise((r) => setImmediate(r));
    await market.processPayouts();
}

const poolPogs = (formbar, id) => formbar.db.prepare("SELECT digipogs FROM mock_pools WHERE id = ?").get(id).digipogs;
const pogs = (formbar, id) => formbar.db.prepare("SELECT digipogs FROM mock_users WHERE id = ?").get(id).digipogs;
const qty = (formbar, userId, itemId) => formbar.db.prepare("SELECT quantity FROM mock_inventory WHERE user_id = ? AND item_id = ?").get(userId, itemId)?.quantity ?? 0;

test("buy it now: item via escrow, 90% to seller, 10% sales tax to pool 77", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 450, pin: "1234" });
    assert.equal(qty(formbar, 2, 4), 0);
    assert.equal(qty(formbar, 1, 4), 1, "item held in escrow");

    await market.buyNow(users[4], listing.id, "1234");
    await flush(market);
    assert.equal(qty(formbar, 4, 4), 1);
    assert.equal(pogs(formbar, 4), 2400 - 450, "buyer pays exactly the price");
    assert.equal(pogs(formbar, 2), 1500 + afterFormbarTax(405), "seller gets 405 minus Formbar's own tax");
    assert.equal(poolPogs(formbar, TAX_POOL), afterFormbarTax(45), "tax pool gets 45 minus Formbar's own tax");
    assert.equal(pogs(formbar, 1), 0, "escrow never holds digipogs");
    assert.equal(market.db.prepare("SELECT amount, status FROM taxes").get().amount, 45);
    await assert.rejects(market.buyNow(users[5], listing.id, "1234"), /ended/);
});

test("not enough digipogs is refused before anything moves", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 1000, pin: "1234" });
    await assert.rejects(market.buyNow(users[5], listing.id, "1234"), /only have 600/);
    assert.equal(pogs(formbar, 5), 600);
    assert.equal(market.detail(listing.id).status, "active");
});

test("wrong PIN leaves everything untouched", async () => {
    const { market, formbar, users } = await setup();
    await assert.rejects(market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 10, pin: "9999" }), /PIN/);
    assert.equal(qty(formbar, 2, 4), 1);
    assert.equal(market.browse({}).total, 0);
});

test("new listings refuse uploaded or outside photos, before the item moves", async () => {
    const { market, formbar, users } = await setup();
    for (const photo of ["/uploads/0123456789abcdef0123456789abcdef.jpg", "https://example.com/cat.jpg", "unsplash:not-from-a-search"]) {
        await assert.rejects(
            market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 10, photos: [photo], pin: "1234" }),
            /photo library/
        );
    }
    assert.equal(qty(formbar, 2, 4), 1, "item never left the seller");
    const listing = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 10, pin: "1234" });
    assert.deepEqual(listing.photos, []);
});

test("discounts active sale listings from the regular price", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 450, pin: "1234" });
    const firstDiscount = await market.setDiscount(users[2], listing.id, 10);
    assert.equal(firstDiscount.originalPrice, 450);
    assert.equal(firstDiscount.price, 405);
    assert.equal(firstDiscount.discountPercent, 10);

    const changedDiscount = await market.setDiscount(users[2], listing.id, 20);
    assert.equal(changedDiscount.price, 360, "changing a discount recalculates from the regular price");
    await market.buyNow(users[4], listing.id, "1234");
    assert.equal(pogs(formbar, 4), 2400 - 360, "the buyer pays the discounted price");
    assert.equal(market.db.prepare("SELECT amount FROM taxes WHERE listing_id = ?").get(listing.id).amount, 36);
    await assert.rejects(market.setDiscount(users[2], listing.id, 0), /listing has ended/);
});

test("only the seller can discount active fixed-price listings", async () => {
    const { market, users } = await setup();
    const sale = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 10, pin: "1234" });
    await assert.rejects(market.setDiscount(users[4], sale.id, 10), /Only the seller/);
    await assert.rejects(market.setDiscount(users[2], sale.id, 100), /Discount must be a whole number/);

    const auction = await market.createListing(users[3], { type: "auction", itemId: 2, quantity: 1, startPrice: 10, durationMinutes: 5, pin: "1234" });
    await assert.rejects(market.setDiscount(users[3], auction.id, 10), /fixed-price listings/);
});

test("auction: bids cost nothing until the winner pays", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[3], { type: "auction", itemId: 2, quantity: 1, startPrice: 100, minIncrement: 10, durationMinutes: 5, pin: "1234" });
    await assert.rejects(market.placeBid(users[4], listing.id, 50, "1234"), /at least 100/);
    await assert.rejects(market.placeBid(users[5], listing.id, 700, "1234"), /only have 600/);
    await assert.rejects(market.placeBid(users[4], listing.id, 100, "0000"), /PIN/);
    await market.placeBid(users[4], listing.id, 100, "1234");
    await market.placeBid(users[6], listing.id, 200, "1234");
    assert.equal(pogs(formbar, 4), 2400, "outbid bidder was never charged");
    assert.equal(pogs(formbar, 6), 1200, "high bidder not charged yet");

    market.db.prepare("UPDATE listings SET ends_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), listing.id);
    await market.closeExpiredAuctions();
    assert.equal(market.detail(listing.id).status, "awaiting_payment");
    await assert.rejects(market.pay(users[4], listing.id, "1234"), /Only the winner/);

    await market.pay(users[6], listing.id, "1234");
    await flush(market);
    assert.equal(market.detail(listing.id).status, "sold");
    assert.equal(qty(formbar, 6, 2), 2, "winner already had one golden pog");
    // Their max was 200, but they only pay one increment over the runner-up's max of 100.
    assert.equal(pogs(formbar, 6), 1090);
    assert.equal(pogs(formbar, 3), 900 + afterFormbarTax(99));
    assert.equal(poolPogs(formbar, TAX_POOL), afterFormbarTax(11));
});

test("unpaid auction: seller can cancel after the deadline and gets the item back", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[3], { type: "auction", itemId: 5, quantity: 2, startPrice: 10, durationMinutes: 5, pin: "1234" });
    await market.placeBid(users[5], listing.id, 10, "1234");
    market.db.prepare("UPDATE listings SET ends_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), listing.id);
    await market.closeExpiredAuctions();
    await assert.rejects(market.cancelUnpaid(users[3], listing.id), /still has time/);
    market.db.prepare("UPDATE listings SET pay_by = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), listing.id);
    await market.cancelUnpaid(users[3], listing.id);
    await flush(market);
    assert.equal(qty(formbar, 3, 5), 6);
    assert.equal(market.feedbackSummary(5).unpaid, 1);
});

test("trade: item-only offer completes on accept and other offers get their items back", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[6], { type: "trade", itemId: 8, quantity: 1, tradeWants: "cat", pin: "1234" });
    await market.makeOffer(users[2], listing.id, { items: [{ itemId: 4, quantity: 1 }], pin: "1234" });
    await market.makeOffer(users[5], listing.id, { items: [{ itemId: 11, quantity: 2 }], pin: "1234" });
    assert.equal(qty(formbar, 5, 11), 6, "offered items held in escrow");
    const first = market.detail(listing.id, 6).offers.find((o) => o.buyer.id === 2);
    await market.respondToOffer(users[6], first.id, "accept");
    await flush(market);
    assert.equal(qty(formbar, 2, 8), 1, "buyer got the holo card");
    assert.equal(qty(formbar, 6, 4), 1, "seller got the pixel cat");
    assert.equal(qty(formbar, 5, 11), 8, "losing offer returned");
    assert.equal(poolPogs(formbar, TAX_POOL), 0, "no digipogs, no tax");
    assert.equal(market.detail(listing.id).status, "traded");
});

test("trade with digipogs: accept waits for payment, then everything is delivered", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[6], { type: "trade", itemId: 8, quantity: 1, tradeWants: "cat + pogs", pin: "1234" });
    await market.makeOffer(users[2], listing.id, { items: [{ itemId: 4, quantity: 1 }], pogs: 100, pin: "1234" });
    const offer = market.detail(listing.id, 6).offers[0];
    await market.respondToOffer(users[6], offer.id, "accept");
    assert.equal(market.detail(listing.id).status, "awaiting_payment");
    await market.pay(users[2], listing.id, "1234");
    await flush(market);
    assert.equal(qty(formbar, 2, 8), 1);
    assert.equal(qty(formbar, 6, 4), 1);
    assert.equal(pogs(formbar, 2), 1400);
    assert.equal(pogs(formbar, 6), 1200 + afterFormbarTax(90));
    assert.equal(poolPogs(formbar, TAX_POOL), afterFormbarTax(10));
});

test("best offer on a sale: accept, pay, done", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[2], { type: "sale", itemId: 1, quantity: 2, price: 300, acceptOffers: true, pin: "1234" });
    await market.makeOffer(users[4], listing.id, { pogs: 200, pin: "1234" });
    await market.makeOffer(users[5], listing.id, { pogs: 150, pin: "1234" });
    assert.equal(pogs(formbar, 4), 2400, "offers are not charged");
    const offer = market.detail(listing.id, 2).offers.find((o) => o.buyer.id === 4);
    await market.respondToOffer(users[2], offer.id, "accept");
    assert.equal(market.detail(listing.id, 5).offers[0].status, "declined");
    await market.pay(users[4], listing.id, "1234");
    await flush(market);
    assert.equal(qty(formbar, 4, 1), 4);
    assert.equal(pogs(formbar, 4), 2200);
});

test("cancel returns the item and offered items", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[6], { type: "trade", itemId: 7, quantity: 2, tradeWants: "anything", pin: "1234" });
    await market.makeOffer(users[4], listing.id, { items: [{ itemId: 6, quantity: 1 }], pin: "1234" });
    assert.equal(qty(formbar, 4, 6), 1);
    await market.cancelListing(users[6], listing.id);
    await flush(market);
    assert.equal(qty(formbar, 6, 7), 3);
    assert.equal(qty(formbar, 4, 6), 2);
});

test("two buyers at once: only one gets charged", async () => {
    const { market, formbar, users } = await setup();
    const listing = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 100, pin: "1234" });
    const results = await Promise.allSettled([market.buyNow(users[4], listing.id, "1234"), market.buyNow(users[5], listing.id, "1234")]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    await flush(market);
    assert.equal(pogs(formbar, 4) + pogs(formbar, 5), 2400 + 600 - 100);
});

test("cart: buy several listings at once, one payment per seller and one tax payment", async () => {
    const { market, formbar, users } = await setup();
    const a = await market.createListing(users[2], { type: "sale", itemId: 1, quantity: 1, price: 100, pin: "1234" });
    const b = await market.createListing(users[2], { type: "sale", itemId: 6, quantity: 2, price: 50, pin: "1234" });
    const c = await market.createListing(users[3], { type: "sale", itemId: 5, quantity: 1, price: 200, pin: "1234" });
    for (const l of [a, b, c]) market.addToCart(users[4], l.id);
    market.addToCart(users[4], a.id);
    const cart = market.cart(users[4]);
    assert.equal(cart.count, 3, "adding twice keeps one copy");
    assert.equal(cart.total, 350);
    assert.equal(cart.tax, 35);

    const exchangesBefore = formbar.db.prepare("SELECT COUNT(*) AS n FROM mock_exchanges").get().n;
    const result = await market.checkout(users[4], { listingIds: [a.id, b.id, c.id], expectedTotal: 350, pin: "1234" });
    await flush(market);
    assert.equal(result.bought.length, 3);
    assert.equal(result.failed.length, 0);
    assert.equal(result.paid, 350);
    assert.equal(result.cart.count, 0, "bought listings leave the cart");
    const buyerExchanges = formbar.db.prepare("SELECT COUNT(*) AS n FROM mock_exchanges WHERE id > ? AND from_id = 4").get(exchangesBefore).n;
    assert.equal(buyerExchanges, 3, "two sellers plus one tax transfer");

    assert.equal(pogs(formbar, 4), 2400 - 350, "buyer pays exactly the total");
    assert.equal(pogs(formbar, 2), 1500 + afterFormbarTax(90 + 45));
    assert.equal(pogs(formbar, 3), 900 + afterFormbarTax(180));
    assert.equal(poolPogs(formbar, TAX_POOL), afterFormbarTax(35));
    assert.equal(qty(formbar, 4, 1), 3);
    assert.equal(qty(formbar, 4, 6), 4);
    assert.equal(qty(formbar, 4, 5), 1);
    for (const l of [a, b, c]) assert.equal(market.detail(l.id).status, "sold");
    assert.equal(market.db.prepare("SELECT SUM(amount) AS n FROM taxes WHERE payer_id = 4").get().n, 35);
});

test("cart: nothing moves when the price changed, the PIN is wrong or money is short", async () => {
    const { market, formbar, users } = await setup();
    const a = await market.createListing(users[2], { type: "sale", itemId: 1, quantity: 1, price: 400, pin: "1234" });
    const b = await market.createListing(users[3], { type: "sale", itemId: 5, quantity: 1, price: 300, pin: "1234" });
    market.addToCart(users[5], a.id);
    market.addToCart(users[5], b.id);
    const input = { listingIds: [a.id, b.id], expectedTotal: 700, pin: "1234" };

    await assert.rejects(market.checkout(users[5], input), /only have 600/);
    await assert.rejects(market.checkout(users[5], { ...input, pin: "0000" }), /PIN/);
    await market.setDiscount(users[2], a.id, 50);
    await assert.rejects(market.checkout(users[5], input), /Prices in your cart changed/);
    assert.equal(pogs(formbar, 5), 600);
    assert.equal(market.cart(users[5]).total, 500);

    await market.checkout(users[5], { ...input, expectedTotal: 500 });
    assert.equal(pogs(formbar, 5), 100);
});

test("cart: only Buy It Now listings, and sold listings show as unavailable", async () => {
    const { market, users } = await setup();
    const sale = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 100, pin: "1234" });
    const trade = await market.createListing(users[6], { type: "trade", itemId: 8, quantity: 1, tradeWants: "cat", pin: "1234" });
    const auction = await market.createListing(users[3], { type: "auction", itemId: 2, quantity: 1, startPrice: 10, buyNowPrice: 50, durationMinutes: 5, pin: "1234" });
    assert.throws(() => market.addToCart(users[2], sale.id), /your own listing/);
    assert.throws(() => market.addToCart(users[4], trade.id), /Trade listings/);
    market.addToCart(users[4], sale.id);
    market.addToCart(users[4], auction.id);
    assert.equal(market.cart(users[4]).total, 150);

    await market.placeBid(users[5], auction.id, 10, "1234");
    await market.buyNow(users[6], sale.id, "1234");
    const cart = market.cart(users[4]);
    assert.equal(cart.count, 2);
    assert.equal(cart.total, 0);
    assert.deepEqual(cart.items.map((i) => i.available), [false, false]);
    await assert.rejects(market.checkout(users[4], { listingIds: [sale.id], expectedTotal: 100, pin: "1234" }), /can't be bought any more/);
    assert.equal(market.removeFromCart(users[4], sale.id).count, 1);
});

test("cart: Buy It Now on a listing takes it out of your cart", async () => {
    const { market, users } = await setup();
    const sale = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 100, pin: "1234" });
    market.addToCart(users[4], sale.id);
    await market.buyNow(users[4], sale.id, "1234");
    assert.equal(market.cartCount(users[4]), 0);
});

test("cart: if paying one seller fails, the rest still goes through and the failed listing stays in the cart", async () => {
    const { market, formbar, users } = await setup();
    const a = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 100, pin: "1234" });
    const b = await market.createListing(users[3], { type: "sale", itemId: 5, quantity: 1, price: 200, pin: "1234" });
    market.addToCart(users[4], a.id);
    market.addToCart(users[4], b.id);
    const realTransfer = formbar.transfer.bind(formbar);
    formbar.transfer = async (opts) => {
        if (opts.toId === 3) throw new Error("Formbar is having a moment.");
        return realTransfer(opts);
    };
    const result = await market.checkout(users[4], { listingIds: [a.id, b.id], expectedTotal: 300, pin: "1234" });
    await flush(market);
    assert.deepEqual(result.bought.map((x) => x.id), [a.id]);
    assert.deepEqual(result.failed.map((x) => x.id), [b.id]);
    assert.equal(pogs(formbar, 4), 2400 - 100, "only the successful purchase is charged");
    assert.equal(poolPogs(formbar, TAX_POOL), afterFormbarTax(10), "tax only on what was bought");
    assert.equal(market.detail(b.id).status, "active");
    assert.deepEqual(result.cart.items.map((i) => i.id), [b.id]);
});

test("max bids: Fbay bids for you, only as much as it takes, up to your max", async () => {
    const { market, users } = await setup();
    const a = await market.createListing(users[3], { type: "auction", itemId: 2, quantity: 1, startPrice: 50, minIncrement: 5, durationMinutes: 30, pin: "1234" });
    const bid = (u, max) => market.placeBid(users[u], a.id, max, "1234");

    let l = await bid(4, 300);
    assert.equal(l.currentBid, 50, "one bidder: the starting price");
    assert.equal(l.highBidder.id, 4);
    assert.equal(l.myMaxBid, 300, "you see your own max");
    assert.equal(market.detail(a.id, 6).myMaxBid, null, "nobody else does");

    l = await bid(6, 120);
    assert.equal(l.currentBid, 125, "the leader's max bids back, one step above the new max");
    assert.equal(l.highBidder.id, 4, "still winning");
    assert.deepEqual(l.bids.slice(0, 2).map((b) => [b.bidder.id, b.amount, b.auto]), [[4, 125, true], [6, 120, false]]);

    await assert.rejects(bid(6, 125), /at least 130/);
    l = await bid(6, 302);
    assert.equal(l.highBidder.id, 6, "a higher max takes the lead...");
    assert.equal(l.currentBid, 302, "...at the old max plus one step, capped at the new max");
    assert.ok(market.db.prepare("SELECT 1 FROM notifications WHERE user_id = 4 AND type = 'outbid'").get(), "the old leader is told");

    await assert.rejects(bid(6, 302), /already winning/);
    l = await bid(6, 500);
    assert.equal(l.currentBid, 302, "raising your own max doesn't raise the price");
    assert.equal(l.myMaxBid, 500);

    l = await bid(4, 500);
    assert.equal(l.highBidder.id, 6, "a tie goes to whoever set that max first");
    assert.equal(l.currentBid, 500);

    market.db.prepare("UPDATE listings SET ends_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), a.id);
    await market.closeExpiredAuctions();
    const done = market.detail(a.id);
    assert.equal(done.winner.id, 6);
    assert.equal(done.finalPrice, 500);
});

test("max bids: you need enough digipogs to cover your whole max", async () => {
    const { market, users } = await setup();
    const a = await market.createListing(users[3], { type: "auction", itemId: 2, quantity: 1, startPrice: 10, durationMinutes: 30, pin: "1234" });
    await assert.rejects(market.placeBid(users[5], a.id, 700, "1234"), /only have 600/);
    const l = await market.placeBid(users[5], a.id, 600, "1234");
    assert.equal(l.currentBid, 10);
});
