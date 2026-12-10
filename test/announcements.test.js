const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../lib/db");
const { MockFormbar } = require("./fake-formbar");
const { Market } = require("../lib/market");
const { Admin } = require("../lib/admin");
const { bus } = require("../lib/events");

async function setup() {
    const db = openDatabase(":memory:");
    const formbar = new MockFormbar(db);
    await formbar.init();
    const market = new Market({ db, formbar, taxPercent: 10, taxPoolId: 77 });
    const admin = new Admin({ market, formbar, adminIds: [6] });
    return { db, admin, actor: { id: 6, displayName: "Admin Six" } };
}

test("an announcement reaches everyone at once and is kept for a week", async () => {
    const { db, admin, actor } = await setup();
    const heard = [];
    const listen = (msg) => msg.type === "announcement" && heard.push(msg);
    bus.on("market", listen);
    try {
        const sent = admin.announce(actor, "  Auctions close early today.\r\nSee you tomorrow!  ");
        assert.equal(sent.message, "Auctions close early today.\nSee you tomorrow!");
        assert.equal(heard.length, 1, "every open page is told");
        assert.equal(heard[0].message, sent.message);
        assert.equal(heard[0].from.displayName, "Admin Six");
    } finally {
        bus.off("market", listen);
    }
    admin.announce(actor, "Second one");
    assert.deepEqual(admin.recentAnnouncements().map((a) => a.message), ["Second one", "Auctions close early today.\nSee you tomorrow!"]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_actions WHERE action = 'announce'").get().n, 2, "it shows in the admin log");

    db.prepare("UPDATE announcements SET created_at = ?").run(new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString());
    assert.deepEqual(admin.recentAnnouncements(), [], "older than a week isn't shown again");
});

test("announcements must have text and stay short", async () => {
    const { admin, actor } = await setup();
    assert.throws(() => admin.announce(actor, "   "), /Type an announcement/);
    assert.throws(() => admin.announce(actor, "x".repeat(501)), /500 characters/);
});
