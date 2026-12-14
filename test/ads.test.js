const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../lib/db");
const { MockFormbar, POOL_PIN } = require("./fake-formbar");
const { Market } = require("../lib/market");
const { Admin } = require("../lib/admin");
const { Ads, checkAdUrl, POGS_PER_IMPRESSION } = require("../lib/ads");

const POOL = 77;

async function setup() {
    const db = openDatabase(":memory:");
    const formbar = new MockFormbar(db);
    await formbar.init();
    const market = new Market({ db, formbar, taxPercent: 10, taxPoolId: POOL });
    const admin = new Admin({ market, formbar, adminIds: [6] });
    const used = [];
    const uploads = { check() {}, markUsed: (urls) => used.push(...urls) };
    const ads = new Ads({ market, formbar, admin, uploads });
    const users = {};
    for (const u of formbar.listDemoUsers()) {
        market.rememberUser(u.id, u.displayName);
        users[u.id] = { id: u.id, displayName: u.displayName, auth: `demo-${u.id}` };
    }
    return { db, formbar, ads, users, used };
}

const pogs = (formbar, id) => formbar.db.prepare("SELECT digipogs FROM mock_users WHERE id = ?").get(id).digipogs;
const poolPogs = (formbar) => formbar.db.prepare("SELECT digipogs FROM mock_pools WHERE id = ?").get(POOL).digipogs;
const ad = (over = {}) => ({ slot: "banner", title: "Play my game", url: "https://mygame.yorktechapps.com/play", image: "/uploads/abc.jpg", impressions: 3, ...over });

test("ad links must be https on yorktechapps.com", () => {
    assert.equal(checkAdUrl("https://yorktechapps.com"), "https://yorktechapps.com/");
    assert.equal(checkAdUrl(" https://formbeta.yorktechapps.com/x?y=1 "), "https://formbeta.yorktechapps.com/x?y=1");
    assert.equal(checkAdUrl("mygame.yorktechapps.com/play"), "https://mygame.yorktechapps.com/play", "https:// is added when it's left off");
    for (const bad of ["http://yorktechapps.com", "https://evil.com", "evil.com", "https://yorktechapps.com.evil.com", "https://evilyorktechapps.com", "https://user@a.yorktechapps.com", "javascript:alert(1)", ""]) {
        assert.throws(() => checkAdUrl(bad), /yorktechapps\.com|full link/, bad);
    }
});

test("an ad is paid for in full (to the pool), reviewed, then shown until its impressions run out", async () => {
    const { formbar, ads, users, used } = await setup();
    await assert.rejects(ads.create(users[4], ad({ url: "https://example.com" }), "1234"), /yorktechapps/);
    await assert.rejects(ads.create(users[4], ad({ slot: "sidebar" }), "1234"), /Pick where/);
    await assert.rejects(ads.create(users[4], ad({ impressions: 0 }), "1234"), /Impressions/);
    await assert.rejects(ads.create(users[4], ad(), "9999"), /PIN/);
    const start = pogs(formbar, 4);
    const poolStart = poolPogs(formbar);
    const made = await ads.create(users[4], ad(), "1234");
    assert.equal(made.status, "pending");
    assert.equal(made.price, 3 * POGS_PER_IMPRESSION);
    assert.equal(made.paid, 30, "paid in full up front");
    assert.equal(made.due, 0);
    assert.equal(pogs(formbar, 4), start - 30);
    assert.equal(poolPogs(formbar), poolStart + 27, "to the pool (less Formbar's own 10%)");
    assert.deepEqual(used, ["/uploads/abc.jpg"], "the picture is kept");
    assert.equal(ads.list().pending, 1, "admins see it waiting");
    assert.deepEqual(ads.serve(["banner"], "v1"), [], "not shown before approval");

    const before = pogs(formbar, 4);
    const live = ads.approve(users[6], made.id);
    assert.equal(live.status, "live", "approving starts it");
    assert.equal(live.due, 0);
    assert.equal(pogs(formbar, 4), before, "nothing more to pay");
    await assert.rejects(ads.pay(users[4], made.id, "1234"), /can't be paid/);

    assert.equal(ads.serve(["banner", "left"], "v1").length, 1, "only slots that have an ad");
    assert.equal(ads.serve(["banner"], "v1").length, 1, "shown again to the same viewer...");
    assert.equal(ads.mine(4)[0].impressionsLeft, 2, "...but that repeat isn't counted");
    ads.serve(["banner"], "v2");
    ads.serve(["banner"], "v3");
    assert.equal(ads.mine(4)[0].status, "finished", "out of impressions");
    assert.deepEqual(ads.serve(["banner"], "v4"), [], "and no longer shown");
    assert.equal(ads.click(made.id), "https://mygame.yorktechapps.com/play");
    assert.equal(ads.mine(4)[0].clicks, 1);
});

test("admins can decline or stop ads, and owners can cancel unpaid ones", async () => {
    const { ads, users } = await setup();
    const a = await ads.create(users[4], ad(), "1234");
    assert.equal((await ads.decline(users[6], a.id, "Not school appropriate", POOL_PIN)).note, "Not school appropriate");
    assert.throws(() => ads.approve(users[6], a.id), /waiting for review/);
    const b = await ads.create(users[4], ad({ slot: "left" }), "1234");
    assert.throws(() => ads.cancel(users[3], b.id), /isn't your ad/);
    assert.equal(ads.cancel(users[4], b.id).status, "canceled");
    const c = await ads.create(users[4], ad({ slot: "right" }), "1234");
    assert.equal(ads.approve(users[6], c.id).status, "live");
    assert.equal(ads.stop(users[6], c.id, "Broken link").status, "stopped");
    assert.deepEqual(ads.serve(["right"], "v1"), []);
    assert.throws(() => ads.click(a.id), /isn't running/);
});

test("an older, half-paid ad still needs its other half paid after approval", async () => {
    const { db, formbar, ads, users } = await setup();
    const made = await ads.create(users[4], ad(), "1234");
    db.prepare("UPDATE ads SET deposit = 15 WHERE id = ?").run(made.id);
    assert.equal(ads.approve(users[6], made.id).status, "approved");
    await assert.rejects(ads.pay(users[3], made.id, "1234"), /isn't your ad/);
    const before = pogs(formbar, 4);
    const live = await ads.pay(users[4], made.id, "1234");
    assert.equal(live.status, "live");
    assert.equal(pogs(formbar, 4), before - 15, "the other half");
});

test("a declined ad's owner gets 70% of what they paid back from the pool", async () => {
    const { db, formbar, ads, users } = await setup();
    const made = await ads.create(users[4], ad({ impressions: 10 }), "1234");
    db.prepare("UPDATE mock_pools SET digipogs = 1000 WHERE id = ?").run(POOL);
    const owner = pogs(formbar, 4);
    const pool = poolPogs(formbar);

    await assert.rejects(ads.decline(users[6], made.id, "No", "0000"), /PIN/, "a wrong pool PIN...");
    assert.equal(ads.mine(4)[0].status, "pending", "...leaves the ad as it was");
    assert.equal(pogs(formbar, 4), owner);

    const declined = await ads.decline(users[6], made.id, "Broken picture", POOL_PIN);
    assert.equal(declined.status, "declined");
    assert.equal(declined.refunded, 70, "70% of the 100 they paid");
    assert.equal(pogs(formbar, 4), owner + 70, "the owner gets the full 70 after Formbar's tax");
    assert.equal(poolPogs(formbar), pool - 78, "the pool sends enough to cover the tax");
    await assert.rejects(ads.decline(users[6], made.id, "", POOL_PIN), /aren't running/, "only once");

    const half = await ads.create(users[4], ad(), "1234");
    db.prepare("UPDATE ads SET deposit = 15 WHERE id = ?").run(half.id);
    assert.equal((await ads.decline(users[6], half.id, "", POOL_PIN)).refunded, 10, "an older half-paid ad: 70% of the half, rounded down");
});
