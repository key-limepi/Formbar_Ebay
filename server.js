require("dotenv").config();

const path = require("node:path");
const crypto = require("node:crypto");
const express = require("express");
const session = require("express-session");
const { openDatabase } = require("./lib/db");
const { FormbarClient } = require("./lib/formbar");
const { Market } = require("./lib/market");
const { Admin } = require("./lib/admin");
const { createApiRouter } = require("./lib/routes");
const appConfig = require("./config");
const { Uploads } = require("./lib/uploads");
const { StockPhotos } = require("./lib/stock");
const { resolveDatabasePath, migrateLegacyDatabase, backupDatabase, SqliteSessionStore } = require("./lib/persist");
const { Mirror } = require("./lib/mirror");
const { JsonSnapshot } = require("./lib/snapshot");

const port = Number(process.env.PORT) || 8000;
// The database lives outside the app folder (see lib/persist.js) so updates can't delete it.
// FBAY_MIRROR_URL turns this server into a read-only copy of another Fbay site (see lib/mirror.js).
const mirrorSource = String(process.env.FBAY_MIRROR_URL || "").trim().replace(/\/+$/, "");
const { dbPath, legacyPath } = resolveDatabasePath({ appDir: __dirname, env: process.env, mirror: Boolean(mirrorSource) });

async function main() {
    const isProduction = process.env.NODE_ENV === "production";
    if (isProduction && String(process.env.SESSION_SECRET || "").length < 32) {
        throw new Error("Set SESSION_SECRET to a random value of at least 32 characters before running Fbay in production.");
    }
    if (migrateLegacyDatabase(dbPath, legacyPath)) console.log(`[fbay] copied the database from ${legacyPath} to ${dbPath}`);
    const db = openDatabase(dbPath);
    console.log(`[fbay] database: ${dbPath}`);

    // Plain JSON copy of all listings and the rest of Fbay's data, saved every minute (when
    // something changed) and on shutdown. An empty database is filled back in from it.
    if (dbPath !== ":memory:") {
        const snapshot = new JsonSnapshot(db, path.join(path.dirname(dbPath), "fbay-data.json"));
        const restored = snapshot.restoreIfEmpty();
        if (restored) console.log(`[fbay] database was empty: restored ${restored} listings from ${snapshot.file}`);
        const saveJson = () => {
            try {
                snapshot.save();
            } catch (err) {
                console.error(`[fbay] JSON save failed: ${err.message}`);
            }
        };
        saveJson();
        console.log(`[fbay] listings saved as JSON every minute: ${snapshot.file}`);
        setInterval(saveJson, 60 * 1000).unref();
        for (const signal of ["SIGINT", "SIGTERM"]) {
            process.once(signal, () => {
                saveJson();
                process.exit(0);
            });
        }
    }
    const saveBackup = () => {
        try {
            const file = backupDatabase(db, dbPath);
            if (file) console.log(`[fbay] backup saved: ${file}`);
        } catch (err) {
            console.error(`[fbay] backup failed: ${err.message}`);
        }
    };
    saveBackup();
    setInterval(saveBackup, 6 * 60 * 60 * 1000).unref();
    if (!process.env.SESSION_SECRET) console.warn("[fbay] WARNING: SESSION_SECRET is not set, so everyone is signed out whenever Fbay restarts.");
    const formbar = new FormbarClient({
        baseUrl: process.env.FORMBAR_URL || "http://localhost:420",
        escrowApiKey: process.env.FBAY_ESCROW_API_KEY,
        escrowEmail: process.env.FBAY_ESCROW_EMAIL,
        escrowPassword: process.env.FBAY_ESCROW_PASSWORD,
        escrowPin: process.env.FBAY_ESCROW_PIN,
    });

    console.log(`[fbay] Formbar: ${formbar.baseUrl}`);
    // Without a working escrow account Fbay still starts, so people can sign in and browse,
    // but nothing can be listed, bought or traded until one is configured.
    let escrow = null;
    if (mirrorSource) {
        // A mirror never touches the escrow account: the real site is using it.
        console.log(`[fbay] READ-ONLY MIRROR of ${mirrorSource}: no escrow account, nothing can be listed, bought or traded here.`);
    } else {
        try {
            escrow = await formbar.init();
            console.log(`[fbay] escrow account: ${escrow.displayName} (#${escrow.id})`);
        } catch (err) {
            console.warn(`[fbay] WARNING: escrow account not available (${err.message}). Selling and trading are switched off until the escrow account's sign-in and FBAY_ESCROW_PIN are set in .env for an account on ${formbar.baseUrl}.`);
        }
    }

    const market = new Market({
        db,
        formbar,
        taxPercent: process.env.FBAY_TAX_PERCENT ?? 10,
        taxPoolId: appConfig.poolId,
        paymentHours: process.env.FBAY_PAYMENT_HOURS ?? 24,
    });
    if (escrow) market.rememberUser(escrow.id, escrow.displayName);
    if (market.taxPercent && market.taxPoolId) {
        console.log(`[fbay] sales tax: ${market.taxPercent}% of every purchase goes to Formbar pool #${market.taxPoolId}`);
    }
    const admin = new Admin({ market, formbar, adminIds: appConfig.adminFormbarIds });
    console.log(`[fbay] admins: users ${[...admin.adminIds].join(", ") || "(none)"}`);
    const stock = new StockPhotos({ db, unsplashKey: process.env.UNSPLASH_ACCESS_KEY });
    console.log(`[fbay] listing photos: ${stock.providerName} stock library${stock.provider === "openverse" ? " (set UNSPLASH_ACCESS_KEY to use Unsplash)" : ""}`);

    const app = express();
    app.disable("x-powered-by");
    app.set("trust proxy", 1);
    app.use(express.json({ limit: "64kb" }));
    const sessionStore = new SqliteSessionStore(db);
    setInterval(() => sessionStore.prune(), 60 * 60 * 1000).unref();
    app.use(
        session({
            name: "fbay.sid",
            store: sessionStore,
            secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex"),
            resave: false,
            saveUninitialized: false,
            proxy: isProduction,
            cookie: { httpOnly: true, secure: isProduction, sameSite: "lax", maxAge: 1000 * 60 * 60 * 24 * 30 },
        })
    );
    const uploads = new Uploads({ db, dir: path.join(path.dirname(path.resolve(dbPath)), "uploads") });
    let mirror = null;
    if (mirrorSource) {
        mirror = new Mirror({ market, source: mirrorSource });
        const syncMirror = () =>
            mirror
                .sync()
                .then((r) => console.log(`[fbay] mirror synced: ${r.listings} listings, ${r.changed} changed`))
                .catch((err) => console.error(`[fbay] mirror sync failed: ${err.message}`));
        syncMirror();
        setInterval(syncMirror, 60 * 1000).unref();
        // Read-only: allow viewing and signing in/out, refuse every change.
        app.use("/api", (req, res, next) => {
            if (req.method === "GET" || req.method === "HEAD" || req.path === "/logout") return next();
            res.status(403).json({ error: `This is a read-only copy of ${mirrorSource}. Make changes there.` });
        });
    }
    app.use("/api", createApiRouter({ market, formbar, admin, stock, mirror }));
    app.use(
        "/uploads",
        express.static(uploads.dir, {
            maxAge: "30d",
            immutable: true,
            setHeaders: (res) => res.setHeader("X-Content-Type-Options", "nosniff"),
        }),
        (req, res) => res.status(404).end()
    );
    app.use(express.static(path.join(__dirname, "public"), { extensions: ["html"] }));
    app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

    // Close finished auctions and retry stuck deliveries in the background. A mirror doesn't: the
    // real site does that, and doing it twice would move items and digipogs twice.
    if (!mirror) {
        setInterval(() => market.closeExpiredAuctions().catch((err) => console.error("[fbay] auction close failed", err)), 2000);
        setInterval(() => market.processPayouts().catch((err) => console.error("[fbay] payouts failed", err)), 5000);
        market.processPayouts();
    }
    setInterval(() => uploads.cleanUp(), 60 * 60 * 1000);

    app.listen(port, () => console.log(`[fbay] open http://localhost:${port}`));
}

main().catch((err) => {
    console.error(`[fbay] failed to start: ${err.message}`);
    process.exit(1);
});
