const test = require("node:test");
const assert = require("node:assert/strict");
const { openDatabase } = require("../lib/db");
const { MockFormbar } = require("./fake-formbar");
const { Market } = require("../lib/market");
const { StockPhotos } = require("../lib/stock");

/**
 * Fake fetch that answers like the stock photo libraries and records every request.
 * @param {Object} pages - URL host -> response body.
 */
function fakeFetch(pages) {
    const calls = [];
    const fn = async (url, opts = {}) => {
        const u = new URL(String(url));
        calls.push({ url: u, headers: opts.headers || {} });
        const body = pages[u.hostname];
        if (!body) return { ok: false, status: 404, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => body };
    };
    fn.calls = calls;
    return fn;
}

const openverseResults = {
    page_count: 3,
    results: [
        {
            id: "4f8a8f93-9f63-4a9c-b934-baba4ec8a018",
            title: "Old sword",
            creator: "crpgbook",
            creator_url: "https://www.flickr.com/photos/127172812@N03",
            foreign_landing_url: "https://www.flickr.com/photos/127172812@N03/31628770641",
            license: "by",
            license_version: "2.0",
            source: "flickr",
            mature: false,
        },
        { id: "bad id with spaces", title: "Not a real ID", source: "flickr" },
        { id: "11111111-2222-3333-4444-555555555555", title: "Mature", mature: true, source: "flickr" },
        { id: "66666666-2222-3333-4444-555555555555", title: "Sensitive", mature: false, unstable__sensitivity: ["sensitive_text"], source: "flickr" },
    ],
};

const unsplashResults = {
    total_pages: 7,
    results: [
        {
            id: "Ab12_cd",
            alt_description: "a red apple",
            urls: { small: "https://images.unsplash.com/photo-1?w=400", regular: "https://images.unsplash.com/photo-1?w=1080" },
            links: { html: "https://unsplash.com/photos/Ab12_cd", download_location: "https://api.unsplash.com/photos/Ab12_cd/download?ixid=x" },
            user: { name: "Jane Doe", links: { html: "https://unsplash.com/@jane" } },
        },
        {
            id: "Evil1",
            alt_description: "hosted somewhere else",
            urls: { small: "https://evil.example.com/a.jpg", regular: "https://evil.example.com/a.jpg" },
            links: {},
            user: { name: "Nobody" },
        },
    ],
};

async function setup(stockOpts) {
    const db = openDatabase(":memory:");
    const formbar = new MockFormbar(db);
    await formbar.init();
    const market = new Market({ db, formbar, taxPercent: 10, taxPoolId: 77 });
    const users = {};
    for (const u of formbar.listDemoUsers()) {
        market.rememberUser(u.id, u.displayName);
        users[u.id] = { id: u.id, displayName: u.displayName, auth: `demo-${u.id}` };
    }
    const stock = new StockPhotos({ db, ...stockOpts });
    return { db, market, users, stock };
}

test("without an Unsplash key, photos come from Openverse with safe filters", async () => {
    const fetchImpl = fakeFetch({ "api.openverse.org": openverseResults });
    const { stock } = await setup({ fetchImpl });
    assert.equal(stock.providerName, "Openverse");

    const result = await stock.search("  sword  ", 1);
    const params = fetchImpl.calls[0].url.searchParams;
    assert.equal(params.get("q"), "sword");
    assert.equal(params.get("mature"), "false");
    assert.equal(params.get("license"), "cc0,pdm,by");
    assert.equal(params.get("category"), "photograph");

    assert.equal(result.photos.length, 1, "bad IDs, mature and sensitive photos are dropped");
    const [photo] = result.photos;
    assert.equal(photo.id, "openverse:4f8a8f93-9f63-4a9c-b934-baba4ec8a018");
    assert.equal(photo.thumb, "https://api.openverse.org/v1/images/4f8a8f93-9f63-4a9c-b934-baba4ec8a018/thumb/");
    assert.equal(photo.credit.name, "crpgbook");
    assert.equal(photo.source.name, "Flickr");
    assert.equal(photo.license, "CC BY 2.0");
    assert.equal(result.pages, 3);

    await stock.search("SWORD", 1);
    assert.equal(fetchImpl.calls.length, 1, "repeat searches come from the cache");
});

test("with an Unsplash key, searches use the strict content filter and only Unsplash-hosted pictures", async () => {
    const fetchImpl = fakeFetch({ "api.unsplash.com": unsplashResults });
    const { stock } = await setup({ fetchImpl, unsplashKey: "test-key" });
    assert.equal(stock.providerName, "Unsplash");

    const result = await stock.search("apple");
    const call = fetchImpl.calls[0];
    assert.equal(call.url.searchParams.get("content_filter"), "high");
    assert.equal(call.headers.Authorization, "Client-ID test-key");
    assert.deepEqual(
        result.photos.map((p) => p.id),
        ["unsplash:Ab12_cd"],
        "a photo hosted outside Unsplash is dropped"
    );
    assert.equal(result.photos[0].credit.url, "https://unsplash.com/@jane?utm_source=fbay&utm_medium=referral");
});

test("listings can use photos from a search, in order, and Unsplash is told they were used", async () => {
    const fetchImpl = fakeFetch({ "api.unsplash.com": unsplashResults });
    const { market, users, stock } = await setup({ fetchImpl, unsplashKey: "test-key" });
    await stock.search("apple");

    const listing = await market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 10, photos: ["unsplash:Ab12_cd"], pin: "1234" });
    assert.equal(listing.photos.length, 1);
    assert.equal(listing.photos[0].url, "https://images.unsplash.com/photo-1?w=1080");
    assert.equal(listing.photos[0].credit.name, "Jane Doe");
    assert.equal(market.browse({}).listings[0].photos[0].thumb, "https://images.unsplash.com/photo-1?w=400");

    stock.reportUsed(listing.photos.map((p) => p.id));
    const download = fetchImpl.calls.find((c) => c.url.pathname.endsWith("/download"));
    assert.ok(download, "download endpoint was called");
    assert.equal(download.headers.Authorization, "Client-ID test-key");

    await assert.rejects(
        market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 10, photos: ["unsplash:Evil1"], pin: "1234" }),
        /photo library/,
        "a photo the search dropped can't be used"
    );
});

test("photo limits and search errors", async () => {
    const { market, users, stock } = await setup({ fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({}) }) });
    await assert.rejects(stock.search(""), /Type what/);
    await assert.rejects(stock.search("cats"), (err) => err.status === 429 && /Too many/.test(err.message));
    await assert.rejects(
        market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 10, photos: ["a", "b", "c", "d", "e"], pin: "1234" }),
        /up to 4 photos/
    );
    await assert.rejects(
        market.createListing(users[2], { type: "sale", itemId: 4, quantity: 1, price: 10, photos: "openverse:x", pin: "1234" }),
        /must be a list/
    );
});

test("a slow library gets a clear message", async () => {
    const slow = async () => {
        const err = new Error("The operation was aborted due to timeout");
        err.name = "TimeoutError";
        throw err;
    };
    const { stock } = await setup({ fetchImpl: slow });
    await assert.rejects(stock.search("chest"), (err) => err.status === 504 && /taking too long/.test(err.message));
});

test("profile pictures can be library photos from a search", async () => {
    const fetchImpl = fakeFetch({ "api.unsplash.com": unsplashResults });
    const { market, users, stock } = await setup({ fetchImpl, unsplashKey: "test-key" });
    await stock.search("apple");
    assert.equal(market.setAvatar(users[2].id, "unsplash:Ab12_cd"), "https://images.unsplash.com/photo-1?w=400");
    assert.equal(market.userAvatar(users[2].id), "https://images.unsplash.com/photo-1?w=400");
    assert.throws(() => market.setAvatar(users[2].id, "unsplash:Evil1"), /photo library, or a symbol and color/, "a photo the search dropped can't be used");
});
