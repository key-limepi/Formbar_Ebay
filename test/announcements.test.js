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

test("Do the Thing tells every open page to run the runner", async () => {
    const { db, admin, actor } = await setup();
    const heard = [];
    const listen = (msg) => msg.type === "run" && heard.push(msg);
    bus.on("market", listen);
    try {
        admin.doTheThing(actor);
    } finally {
        bus.off("market", listen);
    }
    assert.equal(heard.length, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_actions WHERE action = 'run'").get().n, 1, "it shows in the admin log");
});

test("the hidden code box checks codes by hash, exactly", () => {
    const { parseCodeHashes, hashCode, codeMatches } = require("../lib/secret-code");
    const hashes = parseCodeHashes(`${hashCode("Made-Up_C0de!")}, not-a-hash, ${hashCode("other")}`, { builtIn: false });
    assert.equal(hashes.length, 2, "junk is ignored");
    assert.equal(parseCodeHashes("").length, 1, "the real code is built in");
    assert.equal(codeMatches("Made-Up_C0de!", hashes), true);
    assert.equal(codeMatches("  Made-Up_C0de!  ", hashes), true, "spaces around it don't matter");
    assert.equal(codeMatches("made-up_c0de!", hashes), false, "capitals do");
    assert.equal(codeMatches("", hashes), false);
    assert.equal(codeMatches("Made-Up_C0de!", parseCodeHashes("")), false, "made-up codes don't match the built-in one");
    const { hiddenCode } = require("../lib/secret-code");
    assert.equal(codeMatches(hiddenCode(), parseCodeHashes("")), true, "the scrambled code is the real one");
});

test("the first person to find the code ends the hunt for everyone", async () => {
    const { db } = await setup();
    const { CodeHunt, hashCode, parseCodeHashes } = require("../lib/secret-code");
    const hashes = parseCodeHashes(hashCode("Right_One!"), { builtIn: false });
    const hunt = new CodeHunt(db, 7, hashes);
    assert.deepEqual(hunt.attempt("wrong"), { ok: false });
    assert.equal(hunt.found(), false);
    assert.deepEqual(hunt.attempt("Right_One!", 4), { ok: true, first: true }, "the finder");
    assert.equal(hunt.found(), true);
    assert.deepEqual(hunt.attempt("Right_One!", 5), { ok: false, done: true }, "nobody can find it again");
    assert.deepEqual(hunt.attempt("wrong"), { ok: false, done: true });
    assert.equal(new CodeHunt(db, 8, hashes).found(), false, "a new round starts over");
    assert.equal(hunt.status().found.by, 4);
    assert.equal(hunt.restart(), "7-1", "an admin restart is a new round");
    assert.equal(hunt.found(), false);
    assert.deepEqual(hunt.attempt("Right_One!", 5), { ok: true, first: true }, "it can be found again");
    assert.equal(hunt.status().found.by, 5);
});
