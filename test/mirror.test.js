const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../lib/db");
const { MockFormbar } = require("./fake-formbar");
const { Market } = require("../lib/market");
const { Mirror } = require("../lib/mirror");

/** A listing as another Fbay site's API shows it. */
function liveListing(id, overrides = {}) {
    return {
        id,
        type: "auction",
        title: `Blade Chest x${id}`,
        description: "",
        category: "collectibles",
        item: { id: 40, name: "Blade Chest", description: "A chest", image: "" },
        photos: [],
        quantity: id,
        price: null,
        originalPrice: null,
        discountPercent: 0,
        acceptOffers: false,
        startPrice: 10,
        minIncrement: 5,
        currentBid: 25,
        highBidder: { id: 44, displayName: "VincentL" },
        bidCount: 1,
        endsAt: "2030-01-01T00:00:00.000Z",
        tradeWants: "",
        status: "active",
        winner: null,
        finalPrice: null,
        payBy: null,
        views: 3,
        seller: { id: 9, displayName: "Grant" },
        createdAt: "2026-12-10T18:00:00.000Z",
        updatedAt: "2026-12-10T18:05:00.000Z",
        bids: [{ id: 100 + id, amount: 25, createdAt: "2026-12-10T18:05:00.000Z", bidder: { id: 44, displayName: "VincentL" } }],
        ...overrides,
    };
}

function fakeSite(listings) {
    const calls = [];
    const fetchImpl = async (url) => {
        const u = new URL(String(url));
        calls.push(u.pathname);
        const json = (body) => ({ ok: true, status: 200, json: async () => body });
        if (u.pathname === "/api/listings") {
            const active = [...listings.values()].filter((l) => l.status === "active");
            return json({ listings: active, total: active.length, page: 1, pages: 1 });
        }
        const m = /^\/api\/listings\/(\d+)$/.exec(u.pathname);
        const l = m && listings.get(Number(m[1]));
        return l ? json(l) : { ok: false, status: 404, json: async () => ({}) };
    };
    return { fetchImpl, calls };
}

async function setup(listings) {
    const db = openDatabase(":memory:");
    const formbar = new MockFormbar(db);
    const market = new Market({ db, formbar, taxPercent: 10, taxPoolId: 77 });
    const site = fakeSite(listings);
    const mirror = new Mirror({ market, source: "https://fbay.example.com/", fetchImpl: site.fetchImpl });
    return { market, mirror, site };
}

test("the mirror copies every listing, including finished ones, with bids and names", async () => {
    const listings = new Map([
        [1, liveListing(1, { status: "sold", winner: { id: 44, displayName: "VincentL" }, finalPrice: 25 })],
        [2, liveListing(2, { status: "canceled" })],
        [4, liveListing(4)],
    ]);
    const { market, mirror } = await setup(listings);
    const result = await mirror.sync();
    assert.equal(result.listings, 3);
    assert.equal(mirror.source, "https://fbay.example.com");

    const shown = market.detail(4);
    assert.equal(shown.title, "Blade Chest x4");
    assert.equal(shown.seller.displayName, "Grant");
    assert.equal(shown.currentBid, 25);
    assert.equal(shown.bids[0].bidder.displayName, "VincentL");
    assert.equal(market.detail(1).status, "sold");
    assert.equal(market.browse({}).total, 1, "only active listings are browsable, like on the real site");
});

test("later syncs pick up changes and new listings, and skip finished ones", async () => {
    const listings = new Map([
        [1, liveListing(1, { status: "canceled" })],
        [2, liveListing(2)],
    ]);
    const { market, mirror, site } = await setup(listings);
    await mirror.sync();

    listings.set(2, liveListing(2, { currentBid: 80, bidCount: 2, updatedAt: "2026-12-10T19:00:00.000Z" }));
    listings.set(3, liveListing(3));
    site.calls.length = 0;
    const result = await mirror.sync();
    assert.equal(result.changed, 2);
    assert.equal(market.detail(2).currentBid, 80);
    assert.equal(market.detail(3).title, "Blade Chest x3");
    assert.ok(!site.calls.includes("/api/listings/1"), "a canceled listing isn't fetched again");
});
