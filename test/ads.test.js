const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../lib/db");
const { MockFormbar } = require("./fake-formbar");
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
    for (const bad of ["http://yorktechapps.com", "https://evil.com", "https://yorktechapps.com.evil.com", "https://evilyorktechapps.com", "https://user@a.yorktechapps.com", "javascript:alert(1)", "yorktechapps.com"]) {
        assert.throws(() => checkAdUrl(bad), /yorktechapps\.com|full link/, bad);
    }
});

test("an ad is reviewed, then paid for (to the pool), then shown until its impressions run out", async () => {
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
    assert.equal(made.paid, 15, "half up front");
    assert.equal(made.due, 15);
    assert.equal(pogs(formbar, 4), start - 15);
    assert.equal(poolPogs(formbar), poolStart + 13, "to the pool (less Formbar's own 10%)");
    assert.deepEqual(used, ["/uploads/abc.jpg"], "the picture is kept");
    assert.equal(ads.list().pending, 1, "admins see it waiting");

    await assert.rejects(ads.pay(users[4], made.id, "1234"), /approve/, "can't pay before approval");
    assert.deepEqual(ads.serve(["banner"], "v1"), [], "not shown before approval");
    ads.approve(users[6], made.id);
    assert.deepEqual(ads.serve(["banner"], "v1"), [], "not shown before it's paid for");
    await assert.rejects(ads.pay(users[3], made.id, "1234"), /isn't your ad/);

    const before = pogs(formbar, 4);
    const poolBefore = poolPogs(formbar);
    const live = await ads.pay(users[4], made.id, "1234");
    assert.equal(live.status, "live");
    assert.equal(live.due, 0);
    assert.equal(pogs(formbar, 4), before - 15, "the other half once approved");
    assert.equal(poolPogs(formbar), poolBefore + 13);

    assert.equal(ads.serve(["banner", "top"], "v1").length, 1, "only slots that have an ad");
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
    assert.equal(ads.decline(users[6], a.id, "Not school appropriate").note, "Not school appropriate");
    assert.throws(() => ads.approve(users[6], a.id), /waiting for review/);
    const b = await ads.create(users[4], ad({ slot: "top" }), "1234");
    assert.throws(() => ads.cancel(users[3], b.id), /isn't your ad/);
    assert.equal(ads.cancel(users[4], b.id).status, "canceled");
    const c = await ads.create(users[4], ad({ slot: "bottom" }), "1234");
    ads.approve(users[6], c.id);
    await ads.pay(users[4], c.id, "1234");
    assert.equal(ads.stop(users[6], c.id, "Broken link").status, "stopped");
    assert.deepEqual(ads.serve(["bottom"], "v1"), []);
    assert.throws(() => ads.click(a.id), /isn't running/);
});
