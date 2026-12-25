require("dotenv").config();

const path = require("node:path");
const crypto = require("node:crypto");
const express = require("express");
const session = require("express-session");
const { openDatabase } = require("./lib/db");
const { FormbarClient } = require("./lib/formbar");
const { Market } = require("./lib/market");
const { Admin } = require("./lib/admin");
const { Ads } = require("./lib/ads");
const { ColorShop } = require("./lib/colors");
const { recolorCss, PURPLE_HUE } = require("./lib/accent");
const { Formhire } = require("./lib/formhire");
const { FormhireFiles } = require("./lib/formhire-files");
const { Moderation } = require("./lib/moderation");

const fs = require("node:fs");
const { createApiRouter } = require("./lib/routes");
const appConfig = require("./config");
const { Uploads } = require("./lib/uploads");
const { StockPhotos } = require("./lib/stock");
const { resolveDatabasePath, migrateLegacyDatabase, backupDatabase, SqliteSessionStore } = require("./lib/persist");
const { JsonSnapshot } = require("./lib/snapshot");

const port = Number(process.env.PORT) || 8000;
// The database lives outside the app folder (see lib/persist.js) so updates can't delete it.
const { dbPath, legacyPath } = resolveDatabasePath({ appDir: __dirname, env: process.env });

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
    try {
        escrow = await formbar.init();
        console.log(`[fbay] escrow account: ${escrow.displayName} (#${escrow.id})`);
    } catch (err) {
        console.warn(`[fbay] WARNING: escrow account not available (${err.message}). Selling and trading are switched off until the escrow account's sign-in and FBAY_ESCROW_PIN are set in .env for an account on ${formbar.baseUrl}.`);
    }

    const market = new Market({
        db,
        formbar,
        taxPercent: process.env.FBAY_TAX_PERCENT ?? 10,
        taxPoolId: appConfig.poolId,
        paymentHours: process.env.FBAY_PAYMENT_HOURS ?? 24,
        promoCodes: appConfig.promoCodes,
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
    // Baseline browser protections on every response: no MIME sniffing, no showing Fbay inside
    // another site's frame (clickjacking), and no full page addresses sent to other sites.
    app.use((req, res, next) => {
        res.set({ "X-Content-Type-Options": "nosniff", "X-Frame-Options": "SAMEORIGIN", "Referrer-Policy": "strict-origin-when-cross-origin" });
        next();
    });
    // Fbay normally sits behind one reverse proxy, which tells it the visitor's real address. With
    // no proxy in front, set FBAY_TRUST_PROXY=false, or anyone could fake their address in an
    // X-Forwarded-For header and get around the sign-in and secret-code rate limits.
    const trustProxy = String(process.env.FBAY_TRUST_PROXY ?? "1").trim().toLowerCase();
    app.set("trust proxy", trustProxy === "false" || trustProxy === "0" ? false : /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);
    // Requests are small, except an admin importing an Fbay data file.
    const smallJson = express.json({ limit: "64kb" });
    const importJson = express.json({ limit: "20mb" });
    const pictureJson = express.json({ limit: "5mb" });
    const sessionStore = new SqliteSessionStore(db);
    setInterval(() => sessionStore.prune(), 60 * 60 * 1000).unref();
    app.use(
        session({
            name: "fbay.sid",
            store: sessionStore,
            secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex"),
            resave: false,
            saveUninitialized: false,
            // Unset outside production, so it follows the "trust proxy" setting above.
            proxy: isProduction ? true : undefined,
            // "auto" still marks the cookie Secure whenever the site is reached over HTTPS, even
            // when NODE_ENV isn't set to production.
            cookie: { httpOnly: true, secure: isProduction ? true : "auto", sameSite: "lax", maxAge: 1000 * 60 * 60 * 24 * 30 },
        })
    );
    // The big limits are only for the people who can use those routes (this runs after the session
    // is loaded), so a stranger can't make the server read 20 MB of JSON it would then turn away.
    app.use((req, res, next) => {
        const userId = req.session?.user?.id;
        const parser = req.path === "/api/admin/import" && admin.isOwner(userId) ? importJson : req.path === "/api/ads/picture" && userId ? pictureJson : smallJson;
        parser(req, res, next);
    });
    const uploads = new Uploads({ db, dir: path.join(path.dirname(path.resolve(dbPath)), "uploads") });
    const ads = new Ads({ market, formbar, admin, uploads });
    const colorShop = new ColorShop({ market, formbar, prices: appConfig.colorShop });
    const moderation = new Moderation({ market, admin });
    // Artwork sent on Formhire. Its folder isn't served: lib/routes.js checks who may open each picture.
    const formhireFiles = new FormhireFiles({ market, dir: path.join(path.dirname(path.resolve(dbPath)), "formhire-files") });
    const formhire = new Formhire({ market, formbar, moderation, files: formhireFiles });
    app.use("/api", createApiRouter({ market, formbar, admin, stock, ads, uploads, colorShop, formhire, moderation }));
    app.use(
        "/uploads",
        express.static(uploads.dir, {
            maxAge: "30d",
            immutable: true,
            setHeaders: (res) => res.setHeader("X-Content-Type-Options", "nosniff"),
        }),
        (req, res) => res.status(404).end()
    );
    // The mascot, from mascotImage in config.js. Only a file name inside public/img is accepted.
    const mascotFile = path.join(__dirname, "public", "img", path.basename(String(appConfig.mascotImage || "fbay-mascot.svg")));
    app.get("/img/mascot", (req, res) => {
        res.set({ "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" });
        res.sendFile(mascotFile, (err) => err && !res.headersSent && res.status(404).end());
    });
    // Stylesheets (and the logo) come in the accent color the signed-in person bought in the Color Shop (see
    // lib/accent.js): every Fbay purple is turned to their hue. Purple ones are the files as-is.
    const publicDir = path.join(__dirname, "public");
    /** @type {Map<string, string>} "<file>|<mtime>|<hue>" -> recolored stylesheet */
    const recolored = new Map();
    app.get([/\.css$/, "/img/fbay-logo.svg"], (req, res, next) => {
        res.set({ "Cache-Control": "no-cache", Vary: "Cookie" });
        // Formhire (the services side, see lib/formhire.js) is green unless the person put on another
        // accent color in its Color Shop: its pages load the stylesheets with ?site=formhire.
        const formhireSheet = req.query.site === "formhire" && req.path.endsWith(".css");
        // Formhire has its own Color Shop, so its sheets come in the accent worn there.
        const site = formhireSheet ? "formhire" : "fbay";
        const hue = colorShop.wearing(req.session?.user?.id, site).accentHue;
        if (hue === PURPLE_HUE) return next();
        let decoded;
        try {
            decoded = decodeURIComponent(req.path);
        } catch {
            return next(); // a malformed % escape: let the static handler answer it
        }
        const file = path.join(publicDir, path.normalize(decoded));
        if (!file.startsWith(publicDir + path.sep)) return next();
        fs.stat(file, (err, stat) => {
            if (err || !stat.isFile()) return next();
            const key = `${file}|${stat.mtimeMs}|${hue}`;
            const etag = `"accent-${hue}-${stat.size}-${Math.round(stat.mtimeMs)}"`;
            res.set({ ETag: etag, "Content-Type": file.endsWith(".svg") ? "image/svg+xml" : "text/css; charset=utf-8", "X-Content-Type-Options": "nosniff" });
            if (req.get("if-none-match") === etag) return res.status(304).end();
            if (!recolored.has(key)) {
                if (recolored.size > 64) recolored.clear();
                recolored.set(key, recolorCss(fs.readFileSync(file, "utf8"), hue, file.endsWith(".svg") ? "svg" : "css"));
            }
            res.send(recolored.get(key));
        });
    });
    app.use(express.static(publicDir, { extensions: ["html"] }));
    app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

    // Close finished auctions and retry stuck deliveries in the background.
    setInterval(() => market.closeExpiredAuctions().catch((err) => console.error("[fbay] auction close failed", err)), 2000);
    // Auction winners who don't pay in time lose the item and are banned for a day.
    setInterval(() => admin.banUnpaidWinners().catch((err) => console.error("[fbay] unpaid winner check failed", err)), 10_000);
    // Formhire requests past their deadline move on (and unpaid ones get their penalty) even if nobody opens them.
    setInterval(() => {
        try {
            formhire.requests.sweep();
            formhire.sendPayReminders();
        } catch (err) {
            console.error("[fbay] formhire request check failed", err);
        }
    }, 60_000).unref?.();
    // Ending-soon notices for watchers and late-payment notices for sellers.
    setInterval(() => {
        try {
            market.sendTimedNotices();
        } catch (err) {
            console.error("[fbay] timed notices failed", err);
        }
    }, 30_000).unref?.();
    // Sellers' automatic price reductions.
    setInterval(() => market.reducePrices().catch((err) => console.error("[fbay] auto price drops failed", err)), 60_000).unref?.();
    setInterval(() => market.processPayouts().catch((err) => console.error("[fbay] payouts failed", err)), 5000);
    market.processPayouts().catch((err) => console.error("[fbay] payouts failed", err));
    setInterval(() => {
        try {
            uploads.cleanUp();
            formhireFiles.cleanUp();
        } catch (err) {
            console.error("[fbay] upload clean-up failed", err);
        }
    }, 60 * 60 * 1000);

    app.listen(port, () => console.log(`[fbay] open http://localhost:${port}`));
}

main().catch((err) => {
    console.error(`[fbay] failed to start: ${err.message}`);
    process.exit(1);
});
