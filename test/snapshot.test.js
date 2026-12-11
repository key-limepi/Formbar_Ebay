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
    assert.equal(restored.currentBid, 10, "one bidder pays the starting price (their max was 15)");
    assert.equal(restored.bids.length, 1);

    // A database that already has listings is never overwritten.
    assert.equal(new JsonSnapshot(fresh, file).restoreIfEmpty(), 0);
});

test("importing a data file only adds what's missing and never changes existing rows", () => {
    const { importData } = require("../lib/snapshot");
    const db = openDatabase(":memory:");
    db.prepare("INSERT INTO users (id, display_name, updated_at) VALUES (1, 'Local person', 'now')").run();
    db.prepare(
        "INSERT INTO listings (id, seller_id, type, title, item_id, item_name, quantity, status, created_at, updated_at) VALUES (1, 1, 'sale', 'Local listing', 1, 'Thing', 1, 'active', 'now', 'now')"
    ).run();
    const file = {
        version: 1,
        tables: {
            users: [
                { id: 1, display_name: "Someone else", updated_at: "then" },
                { id: 2, display_name: "Grant", updated_at: "then" },
            ],
            listings: [
                { id: 1, seller_id: 2, type: "auction", title: "Would overwrite", item_id: 9, item_name: "X", quantity: 1, status: "active", created_at: "then", updated_at: "then" },
                { id: 7, seller_id: 2, type: "sale", title: "Blade Chest", item_id: 40, item_name: "Blade Chest", quantity: 3, price: 50, status: "active", created_at: "then", updated_at: "then", photos: [] },
            ],
            bids: [{ id: 5, listing_id: 7, bidder_id: 1, amount: 60, created_at: "then" }],
            sessions: [{ sid: "x", data: "{}", expires: 1 }],
            made_up_table: [{ id: 1 }],
        },
    };
    const result = importData(db, file);
    assert.deepEqual(result.listings, { added: 1, skipped: 1 });
    assert.deepEqual(result.users, { added: 1, skipped: 1 });
    assert.equal(result.sessions, undefined, "sign-ins are never imported");
    assert.equal(result.made_up_table, undefined);
    assert.equal(db.prepare("SELECT title FROM listings WHERE id = 1").get().title, "Local listing", "existing listing kept as it was");
    assert.equal(db.prepare("SELECT display_name FROM users WHERE id = 1").get().display_name, "Local person");
    assert.equal(db.prepare("SELECT title FROM listings WHERE id = 7").get().title, "Blade Chest");
    assert.equal(db.prepare("SELECT photos FROM listings WHERE id = 7").get().photos, "[]");
    assert.throws(() => importData(db, { listings: [] }), /isn't an Fbay data file/);
});
