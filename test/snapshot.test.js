const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openDatabase } = require("../lib/db");
const { MockFormbar } = require("./fake-formbar");
const { Market } = require("../lib/market");
const { JsonSnapshot } = require("../lib/snapshot");
const { TokenStore } = require("../lib/persist");

test("listings are saved as JSON and restored into an empty database", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fbay-json-"));
    const file = path.join(dir, "fbay-data.json");
    const db = openDatabase(":memory:");
    const formbar = new MockFormbar(db);
    await formbar.init();
    const market = new Market({ db, formbar, taxPercent: 10, taxPoolId: 77 });
    for (const u of formbar.listDemoUsers()) market.rememberUser(u.id, u.displayName);
    const seller = { id: 2, displayName: "Seller", auth: "demo-2" };
    const listing = await market.createListing(seller, { type: "auction", itemId: 4, quantity: 1, startPrice: 10, minIncrement: 1, durationMinutes: 60, pin: "1234" });
    await market.placeBid({ id: 4, displayName: "Bidder", auth: "demo-4" }, listing.id, 15, "1234");
    new TokenStore(db).set("secret-id", { accessToken: "token-value", refreshToken: "refresh-value" });

    const snapshot = new JsonSnapshot(db, file);
    assert.equal(snapshot.save(), true);
    assert.equal(snapshot.save(), false, "nothing changed, so nothing is written");
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(saved.tables.listings.length, 1);
    assert.equal(saved.tables.bids.length, 1);
    assert.equal(saved.tables.auth_tokens, undefined, "sign-in tokens are never written to the JSON");
    assert.doesNotMatch(fs.readFileSync(file, "utf8"), /token-value|refresh-value/);

    // A fresh, empty database (as after a server update that lost it) gets everything back.
    const fresh = openDatabase(":memory:");
    assert.equal(new JsonSnapshot(fresh, file).restoreIfEmpty(), 1);
    const back = new Market({ db: fresh, formbar, taxPercent: 10, taxPoolId: 77 });
    const restored = back.detail(listing.id);
    assert.equal(restored.title, listing.title);
    assert.equal(restored.currentBid, 15);
    assert.equal(restored.bids.length, 1);

    // A database that already has listings is never overwritten.
    assert.equal(new JsonSnapshot(fresh, file).restoreIfEmpty(), 0);
});
