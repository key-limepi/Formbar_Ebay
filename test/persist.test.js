const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openDatabase } = require("../lib/db");
const { resolveDatabasePath, migrateLegacyDatabase, backupDatabase, SqliteSessionStore, TokenStore } = require("../lib/persist");

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "fbay-persist-"));

test("the database lives outside the app folder unless told otherwise", () => {
    const appDir = path.resolve("/srv/fbay");
    const home = path.join(os.homedir(), ".fbay", "fbay.db");
    assert.deepEqual(resolveDatabasePath({ appDir, env: {} }), { dbPath: home, legacyPath: path.join(appDir, "data", "fbay.db") });
    assert.equal(resolveDatabasePath({ appDir, env: { DATABASE_PATH: "./data/fbay.db" } }).dbPath, home, "the old in-folder default moves out");
    assert.equal(resolveDatabasePath({ appDir, env: { FBAY_DATA_DIR: "/var/lib/fbay" } }).dbPath, path.join(path.resolve("/var/lib/fbay"), "fbay.db"));
    assert.deepEqual(resolveDatabasePath({ appDir, env: { DATABASE_PATH: "/data/shop.db" } }), { dbPath: path.resolve("/data/shop.db"), legacyPath: null });
});

test("an old in-folder database is copied once, listings included", () => {
    const dir = tempDir();
    const legacy = path.join(dir, "app", "data", "fbay.db");
    const target = path.join(dir, "safe", "fbay.db");
    const old = openDatabase(legacy);
    old.prepare("INSERT INTO users (id, display_name, updated_at) VALUES (7, 'Kept', 'now')").run();
    old.close();

    assert.equal(migrateLegacyDatabase(target, legacy), true);
    const moved = openDatabase(target);
    assert.equal(moved.prepare("SELECT display_name FROM users WHERE id = 7").get().display_name, "Kept");
    moved.close();
    assert.equal(migrateLegacyDatabase(target, legacy), false, "never overwrites an existing database");
    assert.ok(fs.existsSync(legacy), "the old file is left alone");
});

test("backups are saved and only the newest are kept", () => {
    const dir = tempDir();
    const dbPath = path.join(dir, "fbay.db");
    const db = openDatabase(dbPath);
    const backups = path.join(dir, "backups");
    fs.mkdirSync(backups);
    for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(backups, `fbay-2020-01-0${i + 1}-00-00.db`), "");
    const file = backupDatabase(db, dbPath, 3);
    assert.ok(fs.existsSync(file));
    const left = fs.readdirSync(backups).sort();
    assert.equal(left.length, 3);
    assert.ok(left.includes(path.basename(file)));
    db.close();
});

test("sessions and Formbar sign-ins survive a restart", async () => {
    const dir = tempDir();
    const dbPath = path.join(dir, "fbay.db");
    let db = openDatabase(dbPath);
    const sessions = new SqliteSessionStore(db);
    const sess = { cookie: { expires: new Date(Date.now() + 60_000).toISOString() }, user: { id: 2, authId: "abc" } };
    await new Promise((resolve, reject) => sessions.set("sid1", sess, (err) => (err ? reject(err) : resolve())));
    const tokens = new TokenStore(db, { oauthClientSecret: "secret" });
    tokens.set("abc", { accessToken: "a1", refreshToken: "r1", oauthClientId: "1", oauthClientSecret: "secret" });
    const auth = tokens.get("abc");
    auth.accessToken = "a2";
    auth.refreshToken = "r2";
    auth.onChange();
    assert.doesNotMatch(db.prepare("SELECT data FROM auth_tokens").get().data, /secret/, "the OAuth client secret is never saved");
    db.close();

    // "Restart": new database connection, new stores.
    db = openDatabase(dbPath);
    const sessions2 = new SqliteSessionStore(db);
    const loaded = await new Promise((resolve, reject) => sessions2.get("sid1", (err, s) => (err ? reject(err) : resolve(s))));
    assert.equal(loaded.user.authId, "abc");
    const tokens2 = new TokenStore(db, { oauthClientSecret: "secret" });
    const restored = tokens2.get("abc");
    assert.equal(restored.accessToken, "a2", "refreshed tokens were saved");
    assert.equal(restored.refreshToken, "r2");
    assert.equal(restored.oauthClientSecret, "secret");

    tokens2.delete("abc");
    assert.equal(new TokenStore(db).get("abc"), undefined);
    sessions2.destroy("sid1");
    const gone = await new Promise((resolve) => sessions2.get("sid1", (err, s) => resolve(s)));
    assert.equal(gone, null);
    db.close();
});
