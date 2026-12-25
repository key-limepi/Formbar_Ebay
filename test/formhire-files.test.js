const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openDatabase } = require("../lib/db");
const { MockFormbar } = require("./fake-formbar");
const { Market } = require("../lib/market");
const { Formhire } = require("../lib/formhire");
const { FormhireFiles, stripJpegDetails } = require("../lib/formhire-files");

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

async function setup() {
    const db = openDatabase(":memory:");
    const formbar = new MockFormbar(db);
    await formbar.init();
    const market = new Market({ db, formbar, taxPercent: 10, taxPoolId: 77, paymentHours: 24 });
    const files = new FormhireFiles({ market, dir: fs.mkdtempSync(path.join(os.tmpdir(), "formhire-files-")) });
    const fh = new Formhire({ market, formbar, files });
    const users = {};
    for (const u of formbar.listDemoUsers()) {
        market.rememberUser(u.id, u.displayName);
        users[u.id] = { id: u.id, displayName: u.displayName, auth: `demo-${u.id}` };
    }
    return { db, fh, rq: fh.requests, files, users };
}

const stored = (files) => fs.readdirSync(files.dir).length;

async function activeOrder(fh, users) {
    const g = await fh.createGig(users[4], { title: "I will draw your avatar", description: "Cute.", category: "art", price: 100, deliveryDays: 2, picture: "design:pencil:yellow" });
    const o = await fh.placeOrder(users[5], g.id, { requirements: "A cat", pin: "1234" });
    return fh.respond(users[4], o.id, "accept");
}

test("a seller delivers pictures, and only the two people on the order can open them", async () => {
    const { fh, files, users } = await setup();
    const o = await activeOrder(fh, users);
    const pic = files.save(4, PNG, "my cat.png");
    assert.throws(() => files.open(pic.id, 5, false), /doesn't exist/); // not sent yet
    await assert.rejects(fh.deliver(users[4], o.id, {}), /can't be empty/);
    const done = await fh.deliver(users[4], o.id, { files: [pic.id] }); // pictures don't need a note
    assert.equal(done.messages.at(-1).files[0].name, "my cat.png");
    assert.deepEqual(fs.readFileSync(files.open(pic.id, 5, false).path), PNG); // exactly what was sent
    assert.equal(files.open(pic.id, 4, false).mime, "image/png");
    for (const viewer of [2, null]) assert.throws(() => files.open(pic.id, viewer, false), /doesn't exist/);
    assert.ok(files.open(pic.id, 1, true)); // an admin checking a report
});

test("you can only send your own pictures, once, and up to 6", async () => {
    const { fh, files, users } = await setup();
    const o = await activeOrder(fh, users);
    const theirs = files.save(5, PNG, "a.png");
    await assert.rejects(fh.deliver(users[4], o.id, { files: [theirs.id] }), /couldn't be found/);
    await assert.rejects(fh.deliver(users[4], o.id, { files: ["../../.env"] }), /couldn't be found/);
    const mine = Array.from({ length: 7 }, () => files.save(4, PNG, "a.png").id);
    await assert.rejects(fh.deliver(users[4], o.id, { files: mine }), /up to 6/);
    await fh.deliver(users[4], o.id, { files: mine.slice(0, 1) });
    await fh.askForChanges(users[5], o.id, "Bigger ears");
    await assert.rejects(fh.deliver(users[4], o.id, { files: mine.slice(0, 1) }), /couldn't be found/);
});

test("entry pictures stay hidden until a winner is picked, and can be changed", async () => {
    const { rq, files, users } = await setup();
    const r = await rq.create(users[2], { title: "Sprites", details: "4 enemies", category: "sprites", reward: 100, days: 3, pin: "1234" });
    const [a, b] = [files.save(4, PNG, "a.png"), files.save(4, PNG, "b.png")];
    await rq.enter(users[4], r.id, { text: "Here", files: [a.id] });
    const seen = (viewer) => rq.detail(r.id, viewer).entries[0].files.length;
    assert.deepEqual([seen(2), seen(4), seen(5)], [1, 1, 0]);
    assert.throws(() => files.open(a.id, 5, false), /doesn't exist/);
    await rq.enter(users[4], r.id, { text: "Better", files: [b.id] });
    assert.equal(stored(files), 1); // the old one is deleted
    await rq.enter(users[4], r.id, { text: "Same picture", files: [b.id] });
    const d = rq.detail(r.id, 2);
    await rq.pick(users[2], r.id, { entryId: d.entries[0].id, pin: "1234" });
    assert.equal(seen(5), 1);
    assert.ok(files.open(b.id, null, false));
});

test("only real pictures up to 10 MB, with safe names", async () => {
    const { files } = await setup();
    assert.throws(() => files.save(4, Buffer.from("<svg onload=alert(1)>"), "a.png"), /isn't a PNG/);
    assert.throws(() => files.save(4, Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]), "a.png"), /too big/);
    assert.throws(() => files.save(4, {}, "a.png"), /empty/);
    assert.equal(files.save(4, PNG, '../../x"\r\n.exe').name, "x.png");
    assert.equal(files.save(4, PNG, "").name, "artwork.png");
});

test("pictures never sent, or from an entry taken back, are deleted after a day", async () => {
    const { db, rq, files, users } = await setup();
    const r = await rq.create(users[2], { title: "Sprites", details: "4 enemies", category: "sprites", reward: 100, days: 3, pin: "1234" });
    files.save(4, PNG, "unused.png");
    await rq.enter(users[4], r.id, { files: [files.save(4, PNG, "taken back.png").id] });
    await rq.enter(users[5], r.id, { files: [files.save(5, PNG, "kept.png").id] });
    rq.withdraw(users[4], r.id);
    files.cleanUp();
    assert.equal(stored(files), 3);
    db.prepare("UPDATE formhire_files SET created_at = ?").run(new Date(Date.now() - 2 * 86400_000).toISOString());
    files.cleanUp();
    assert.deepEqual(db.prepare("SELECT name FROM formhire_files").all().map((f) => f.name), ["kept.png"]);
    assert.equal(stored(files), 1);
});

test("an admin can remove a picture, and the sender is told", async () => {
    const { db, fh, files, users } = await setup();
    const o = await activeOrder(fh, users);
    const pic = files.save(4, PNG, "bad.png");
    await fh.deliver(users[4], o.id, { files: [pic.id] });
    assert.equal(files.adminList().files[0].orderId, o.id);
    fh.adminRemoveFile(users[1] || { id: 1, displayName: "Admin" }, pic.id, "Rule 1");
    assert.equal(stored(files), 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE user_id = 4 AND text LIKE '%bad.png%Rule 1%'").get().n, 1);
});

test("a photo's hidden details (like where it was taken) are removed, but not which way up it is", () => {
    const segment = (marker, body) => {
        const head = Buffer.from([0xff, marker, 0, 0]);
        head.writeUInt16BE(body.length + 2, 2);
        return Buffer.concat([head, body]);
    };
    const tiff = Buffer.alloc(8 + 2 + 12 + 4);
    tiff.write("II*\0", 0, "latin1");
    tiff.writeUInt32LE(8, 4);
    tiff.writeUInt16LE(1, 8);
    tiff.writeUInt16LE(0x0112, 10);
    tiff.writeUInt16LE(3, 12);
    tiff.writeUInt32LE(1, 14);
    tiff.writeUInt16LE(6, 18);
    const exif = segment(0xe1, Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff, Buffer.from("GPS 39.9626 N")]));
    const rest = Buffer.concat([segment(0xdb, Buffer.alloc(65)), Buffer.from([0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9])]);
    const out = stripJpegDetails(Buffer.concat([Buffer.from([0xff, 0xd8]), exif, rest]));
    assert.ok(!out.includes("GPS"));
    assert.ok(out.subarray(-rest.length).equals(rest)); // the picture itself is untouched
    assert.equal(out.readUInt16BE(2 + 28), 6);
    assert.equal(out.length, 2 + 36 + rest.length);
    const cut = Buffer.concat([Buffer.from([0xff, 0xd8]), exif.subarray(0, 20)]);
    assert.doesNotThrow(() => stripJpegDetails(cut));
});
