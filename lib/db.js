const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    display_name TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS listings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    seller_id INTEGER NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('sale', 'auction', 'trade')),
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT 'other',
    item_id INTEGER NOT NULL,
    item_name TEXT NOT NULL,
    item_description TEXT NOT NULL DEFAULT '',
    item_image TEXT NOT NULL DEFAULT '',
    quantity INTEGER NOT NULL,
    price INTEGER,
    discount_percent INTEGER NOT NULL DEFAULT 0,
    accept_offers INTEGER NOT NULL DEFAULT 0,
    start_price INTEGER,
    min_increment INTEGER,
    current_bid INTEGER,
    high_bidder_id INTEGER,
    bid_count INTEGER NOT NULL DEFAULT 0,
    ends_at TEXT,
    trade_wants TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'active',
    winner_id INTEGER,
    final_price INTEGER,
    views INTEGER NOT NULL DEFAULT 0,
    escrow_exchange_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_listings_status ON listings (status, type);
CREATE INDEX IF NOT EXISTS idx_listings_seller ON listings (seller_id);

CREATE TABLE IF NOT EXISTS bids (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    listing_id INTEGER NOT NULL,
    bidder_id INTEGER NOT NULL,
    amount INTEGER NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bids_listing ON bids (listing_id);

-- The most each bidder will pay on an auction (eBay-style max bids). Only they see it; Fbay bids
-- for them, as little as it takes, up to this amount. updated_at settles ties: first wins.
CREATE TABLE IF NOT EXISTS max_bids (
    listing_id INTEGER NOT NULL,
    bidder_id INTEGER NOT NULL,
    max_amount INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (listing_id, bidder_id)
);

CREATE TABLE IF NOT EXISTS offers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    listing_id INTEGER NOT NULL,
    buyer_id INTEGER NOT NULL,
    pogs INTEGER NOT NULL DEFAULT 0,
    items TEXT NOT NULL DEFAULT '[]',
    message TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_offers_listing ON offers (listing_id, status);

CREATE TABLE IF NOT EXISTS watchlist (
    user_id INTEGER NOT NULL,
    listing_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, listing_id)
);

CREATE TABLE IF NOT EXISTS cart_items (
    user_id INTEGER NOT NULL,
    listing_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, listing_id)
);

CREATE TABLE IF NOT EXISTS feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    listing_id INTEGER NOT NULL,
    from_id INTEGER NOT NULL,
    to_id INTEGER NOT NULL,
    rating INTEGER NOT NULL CHECK (rating IN (-1, 0, 1)),
    comment TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE (listing_id, from_id)
);

CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    type TEXT NOT NULL,
    text TEXT NOT NULL,
    listing_id INTEGER,
    read INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id, read);

CREATE TABLE IF NOT EXISTS payouts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    to_user_id INTEGER NOT NULL,
    payload TEXT NOT NULL,
    reason TEXT NOT NULL,
    listing_id INTEGER,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    next_attempt_at TEXT NOT NULL,
    exchange_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payouts_status ON payouts (status, next_attempt_at);

CREATE TABLE IF NOT EXISTS activity_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id INTEGER NOT NULL,
    actor_name TEXT NOT NULL,
    action TEXT NOT NULL,
    summary TEXT NOT NULL,
    details_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_activity_logs_created ON activity_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_actor ON activity_logs (actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_action ON activity_logs (action, created_at DESC);

-- Photos Fbay got back from the stock photo library (see lib/stock.js). Listings may only use these.
CREATE TABLE IF NOT EXISTS stock_photos (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    thumb_url TEXT NOT NULL,
    full_url TEXT NOT NULL,
    alt TEXT NOT NULL DEFAULT '',
    credit_name TEXT NOT NULL DEFAULT '',
    credit_url TEXT NOT NULL DEFAULT '',
    source_name TEXT NOT NULL DEFAULT '',
    source_url TEXT NOT NULL DEFAULT '',
    license TEXT NOT NULL DEFAULT '',
    download_url TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

-- Pop-up announcements admins send to everyone on Fbay.
CREATE TABLE IF NOT EXISTS announcements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_id INTEGER NOT NULL,
    admin_name TEXT NOT NULL DEFAULT '',
    message TEXT NOT NULL,
    created_at TEXT NOT NULL
);

-- Buyers asking the admins for their digipogs back. One request per listing.
CREATE TABLE IF NOT EXISTS refund_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    listing_id INTEGER NOT NULL UNIQUE,
    buyer_id INTEGER NOT NULL,
    reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    response TEXT NOT NULL DEFAULT '',
    resolved_by INTEGER,
    resolved_at TEXT,
    created_at TEXT NOT NULL
);

-- When the hidden code was found (once per round; see CodeHunt in lib/secret-code.js).
CREATE TABLE IF NOT EXISTS secret_events (
    round TEXT PRIMARY KEY,
    found_at TEXT NOT NULL,
    found_by INTEGER
);

-- Small pieces of saved state, by name (e.g. how many times admins have restarted the code hunt).
CREATE TABLE IF NOT EXISTS secret_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- Paid picture ads (see lib/ads.js).
CREATE TABLE IF NOT EXISTS ads (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL,
    slot TEXT NOT NULL,
    title TEXT NOT NULL,
    url TEXT NOT NULL,
    image TEXT NOT NULL,
    impressions INTEGER NOT NULL,
    impressions_left INTEGER NOT NULL,
    clicks INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    review_note TEXT NOT NULL DEFAULT '',
    reviewed_by INTEGER,
    paid_at TEXT,
    exchange_id INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bans (
    user_id INTEGER PRIMARY KEY,
    reason TEXT NOT NULL DEFAULT '',
    banned_by INTEGER NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    admin_id INTEGER NOT NULL,
    action TEXT NOT NULL,
    target_user_id INTEGER,
    listing_id INTEGER,
    amount INTEGER,
    detail TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);
`;

/**
 * Open (and create if needed) the Fbay SQLite database.
 * @param {string} filePath - Path to the database file, or ":memory:".
 * @returns {import("node:sqlite").DatabaseSync}
 */
function openDatabase(filePath) {
    if (filePath !== ":memory:") {
        fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
    }
    const db = new DatabaseSync(filePath);
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("PRAGMA foreign_keys = ON;");
    db.exec(SCHEMA);
    addMissingColumns(db, "listings", { pay_by: "TEXT", accepted_offer_id: "INTEGER", photos: "TEXT NOT NULL DEFAULT '[]'", discount_percent: "INTEGER NOT NULL DEFAULT 0", refunded_amount: "INTEGER", refunded_by: "INTEGER", refunded_at: "TEXT", removed_reason: "TEXT" });
    addMissingColumns(db, "users", { avatar: "TEXT", permissions: "INTEGER NOT NULL DEFAULT 0" });
    addMissingColumns(db, "bids", { auto: "INTEGER NOT NULL DEFAULT 0" });
    addMissingColumns(db, "ads", { deposit: "INTEGER NOT NULL DEFAULT 0", deposit_exchange_id: "INTEGER", refunded: "INTEGER NOT NULL DEFAULT 0", refund_exchange_id: "INTEGER" });
    return db;
}

/**
 * Add columns that newer versions of Fbay need to an older database.
 * @param {import("node:sqlite").DatabaseSync} db
 * @param {string} table
 * @param {Record<string, string>} columns - Name to SQL type.
 */
function addMissingColumns(db, table, columns) {
    const existing = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
    for (const [name, type] of Object.entries(columns)) {
        if (!existing.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
    }
}

/**
 * Current time as an ISO string. Kept in one place so every table uses the same format.
 * @returns {string}
 */
function now() {
    return new Date().toISOString();
}

module.exports = { openDatabase, now };
