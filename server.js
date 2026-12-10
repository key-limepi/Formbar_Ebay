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
const { Uploads } = require("./lib/uploads");

const port = Number(process.env.PORT) || 8000;
const dbPath = process.env.DATABASE_PATH || "./data/fbay.db";

async function main() {
    const db = openDatabase(dbPath);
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
        taxPoolId: process.env.FBAY_TAX_POOL_ID ?? 73,
        paymentHours: process.env.FBAY_PAYMENT_HOURS ?? 24,
    });
    if (escrow) market.rememberUser(escrow.id, escrow.displayName);
    if (market.taxPercent && market.taxPoolId) {
        console.log(`[fbay] sales tax: ${market.taxPercent}% of every purchase goes to Formbar pool #${market.taxPoolId}`);
    }
    const adminIds = String(process.env.FBAY_ADMIN_IDS ?? "90,91,102")
        .split(",")
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n > 0);
    const admin = new Admin({ market, formbar, adminIds });
    console.log(`[fbay] admins: users ${adminIds.join(", ") || "(none)"} and every teacher-level Formbar account`);

    const app = express();
    app.disable("x-powered-by");
    app.set("trust proxy", 1);
    app.use(express.json({ limit: "64kb" }));
    app.use(
        session({
            name: "fbay.sid",
            secret: process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex"),
            resave: false,
            saveUninitialized: false,
            cookie: { httpOnly: true, sameSite: "lax", maxAge: 1000 * 60 * 60 * 12 },
        })
    );
    const uploads = new Uploads({ db, dir: path.join(path.dirname(path.resolve(dbPath)), "uploads") });
    app.use("/api", createApiRouter({ market, formbar, admin }));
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

    // Close finished auctions and retry stuck deliveries in the background.
    setInterval(() => market.closeExpiredAuctions().catch((err) => console.error("[fbay] auction close failed", err)), 2000);
    setInterval(() => market.processPayouts().catch((err) => console.error("[fbay] payouts failed", err)), 5000);
    market.processPayouts();
    setInterval(() => uploads.cleanUp(), 60 * 60 * 1000);

    app.listen(port, () => console.log(`[fbay] open http://localhost:${port}`));
}

main().catch((err) => {
    console.error(`[fbay] failed to start: ${err.message}`);
    process.exit(1);
});
