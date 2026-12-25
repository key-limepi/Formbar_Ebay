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
    return { market, users };
}

test("different spellings of one listing ID share one lock", () => {
    for (const id of ["5", "05", "5.0", "5e0", " 5 "]) assert.equal(Market.lockKey(`listing:${id}`), "listing:5");
    assert.equal(Market.lockKey("listing:abc"), "listing:abc");
    assert.equal(Market.lockKey("payouts"), "payouts");
});

test("a listing can't be bought twice by spelling its ID two ways at once", async () => {
    const { market, users } = await setup();
    const l = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 10, pin: "1234" });
    const results = await Promise.allSettled([market.buyNow(users[3], String(l.id), "1234"), market.buyNow(users[4], `0${l.id}`, "1234")]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, "only one buyer gets it");
});

test("a checkout quote doesn't show a private listing to someone it isn't shared with", async () => {
    const { market, users } = await setup();
    const l = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 10, pin: "1234", private: true, allowedIds: "3" });
    assert.throws(() => market.quote(users[4], { mode: "buy", listingId: l.id }), /not found/);
    assert.equal(market.quote(users[3], { mode: "buy", listingId: l.id }).items.length, 1);
});

test("only an owner can add data from a file, so an added admin can't make more admins", async () => {
    const { Admin } = require("../lib/admin");
    const { exportTables } = require("../lib/snapshot");
    const { market, users } = await setup();
    const admin = new Admin({ market, formbar: market.formbar, adminIds: [6] });
    admin.grantAdmin(users[6], 3);
    // What a (demo) non-owner admin could send to make user 4 an admin too.
    const tables = exportTables(market.db);
    const forged = { tables: { admins: [{ ...tables.admins[0], user_id: 4 }] } };
    assert.throws(() => admin.importData(users[3], forged), /Only Fbay's owners/);
    assert.equal(admin.isAdmin(4), false, "nothing was added");
    assert.deepEqual(admin.importData(users[6], forged).admins, { added: 1, skipped: 0 });
});

test("very long text is checked quickly and can't crash the filter", () => {
    const { checkText } = require("../lib/moderation");
    const started = Date.now();
    for (const piece of ["a", "a.", "+", "xq", "*a"]) assert.equal(checkText(piece.repeat(30000)).ok, true);
    assert.ok(Date.now() - started < 3000, "long text doesn't hold up the server");
    assert.equal(checkText("f*ck").ok, false);
    assert.equal(checkText("write to bob@example.com").ok, false);
    assert.equal(checkText(".bob at example dot com").ok, false);
});
