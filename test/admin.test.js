const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase, now } = require("../lib/db");
const { getAdminSummary, listActivity, recordActivity } = require("../lib/admin");

function makeDb() {
    const db = openDatabase(":memory:");
    const timestamp = now();
    db.prepare("INSERT INTO users (id, display_name, updated_at) VALUES (?, ?, ?)").run(101, "Buyer One", timestamp);
    db.prepare("INSERT INTO users (id, display_name, updated_at) VALUES (?, ?, ?)").run(102, "Buyer Two", timestamp);

    const addListing = db.prepare(`INSERT INTO listings
        (seller_id, type, title, item_id, item_name, quantity, status, winner_id, final_price, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    addListing.run(201, "sale", "Sold listing", 1, "Badge", 1, "sold", 101, 120, timestamp, timestamp);
    addListing.run(202, "trade", "Traded listing", 2, "Sticker", 1, "traded", 101, 30, timestamp, timestamp);
    addListing.run(203, "sale", "Active listing", 3, "Token", 1, "active", null, null, timestamp, timestamp);

    db.prepare("INSERT INTO bids (listing_id, bidder_id, amount, created_at) VALUES (?, ?, ?, ?)").run(203, 102, 40, timestamp);
    db.prepare(`INSERT INTO offers (listing_id, buyer_id, pogs, items, message, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(203, 102, 50, "[]", "", "pending", timestamp, timestamp);
    return db;
}

test("admin summary derives date-filtered metrics and ranks real spenders", () => {
    const db = makeDb();
    const summary = getAdminSummary(db, 7);

    assert.equal(summary.range, 7);
    assert.equal(summary.totals.users, 2);
    assert.equal(summary.totals.listings, 3);
    assert.equal(summary.totals.activeListings, 1);
    assert.equal(summary.totals.bids, 1);
    assert.equal(summary.totals.offers, 1);
    assert.equal(summary.period.newListings, 3);
    assert.equal(summary.period.sales, 1);
    assert.equal(summary.period.volume, 120);
    assert.equal(summary.period.bids, 1);
    assert.equal(summary.period.offers, 1);
    assert.equal(summary.daily.length, 7);
    assert.equal(summary.topSpenders[0].userId, 101);
    assert.equal(summary.topSpenders[0].spent, 150, "completed trades with a pog component count toward spend");
    assert.equal(summary.estimates.projected30DayVolume, Math.round((120 / 7) * 30));
    db.close();
});

test("activity log search is paginated and never stores unapproved detail fields", () => {
    const db = makeDb();
    recordActivity(db, {
        actorId: 101,
        actorName: "Buyer One",
        action: "admin.pool_contribution",
        summary: "Contributed digipogs to pool #77",
        details: { amount: 25, poolId: 77, pin: "1234", accessToken: "never-store-this", exchangeId: 987 },
    });
    recordActivity(db, {
        actorId: 102,
        actorName: "Buyer Two",
        action: "listing.created",
        summary: "Created a listing",
        details: { listingId: 8 },
    });

    const results = listActivity(db, { query: "pool #77", page: 1, pageSize: 10 });
    assert.equal(results.total, 1);
    assert.equal(results.rows.length, 1);
    assert.deepEqual(results.rows[0].details, { amount: 25, poolId: 77, exchangeId: 987 });
    assert.equal(JSON.stringify(results).includes("never-store-this"), false);
    assert.equal(JSON.stringify(results).includes("1234"), false);

    const all = listActivity(db, { page: 1, pageSize: 10 });
    assert.equal(all.total, 2);
    assert.equal(all.rows[0].actorId, 102);
    db.close();
});
