const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../lib/db");
const { MockFormbar } = require("./fake-formbar");
const { Market } = require("../lib/market");
const { parseDesignId, designImage, designCatalog } = require("../lib/designs");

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

test("only listed symbols and colors are designs", () => {
    assert.deepEqual(parseDesignId("design:star:purple"), { symbol: "star", color: "purple" });
    assert.deepEqual(parseDesignId("design:none:blue"), { symbol: "none", color: "blue" });
    for (const bad of ["design:star:hotpink", "design:skull:red", "design:star", "design:__proto__:red", "https://example.com/a.png", null]) {
        assert.equal(parseDesignId(bad), null, String(bad));
    }
    const catalog = designCatalog();
    assert.ok(catalog.symbols.length >= 20 && catalog.colors.length >= 10);
    const url = designImage("star", "purple");
    assert.match(url, /^data:image\/svg\+xml,/);
    assert.doesNotMatch(decodeURIComponent(url), /<script|on\w+=/i);
});

test("listings can mix symbol-and-color pictures with stock photos", async () => {
    const { market, users } = await setup();
    const listing = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 10, photos: ["design:gem:teal", "design:none:red"], pin: "1234" });
    assert.deepEqual(listing.photos.map((p) => p.id), ["design:gem:teal", "design:none:red"]);
    assert.equal(listing.photos[0].kind, "design");
    assert.equal(listing.photos[0].credit, null);
    assert.equal(listing.photos[0].url, designImage("gem", "teal"));
    await assert.rejects(
        market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 10, photos: ["design:gem:hotpink"], pin: "1234" }),
        /isn't one Fbay offers/
    );
});

test("profile pictures are symbol-and-color designs or library photos only", async () => {
    const { market, users } = await setup();
    assert.equal(market.userAvatar(users[2].id), null);
    assert.equal(market.setAvatar(users[2].id, "design:paw:orange"), designImage("paw", "orange"));
    assert.equal(market.userAvatar(users[2].id), designImage("paw", "orange"));
    assert.throws(() => market.setAvatar(users[2].id, "/uploads/0123456789abcdef0123456789abcdef.jpg"), /photo library, or a symbol and color/);
    assert.throws(() => market.setAvatar(users[2].id, "design:paw:hotpink"), /photo library, or a symbol and color/);
    assert.throws(() => market.setAvatar(users[2].id, "openverse:never-searched"), /photo library, or a symbol and color/);
    assert.equal(market.setAvatar(users[2].id, null), null);
    market.db.prepare("UPDATE users SET avatar = ? WHERE id = ?").run("/uploads/0123456789abcdef0123456789abcdef.jpg", users[2].id);
    assert.equal(market.userAvatar(users[2].id), null, "old uploaded pictures are not shown");
});
