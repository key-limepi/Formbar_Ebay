// Agreeing to the rules is asked once per account and remembered.
const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../lib/db");
const { MockFormbar } = require("./fake-formbar");
const { Market } = require("../lib/market");

test("an account agrees to the rules once, and only for itself", async () => {
    const db = openDatabase(":memory:");
    const formbar = new MockFormbar(db);
    await formbar.init();
    const market = new Market({ db, formbar });
    const ava = { id: 2, displayName: "Ava Martinez" };
    assert.equal(market.hasAgreedToRules(2), false, "someone new hasn't agreed");
    market.agreeToRules(ava);
    const at = () => db.prepare("SELECT rules_agreed_at AS at FROM users WHERE id = 2").get().at;
    const first = at();
    assert.ok(first);
    market.rememberUser(2, "Ava M."); // signing in again keeps it
    await new Promise((r) => setTimeout(r, 5));
    market.agreeToRules(ava);
    assert.equal(at(), first, "the first time counts");
    assert.equal(market.hasAgreedToRules(2), true);
    assert.equal(market.hasAgreedToRules(3), false);
});
