const { now } = require("./db");

const VALID_RANGES = new Set([7, 30, 90, 365]);

/** Add a searchable audit event. Never pass credentials, PINs, tokens, or raw bodies. */
function recordActivity(db, { actorId, actorName, action, summary, details = {} }) {
    if (!Number.isSafeInteger(Number(actorId)) || !action || !summary) return;
    const safeDetails = {};
    for (const key of ["listingId", "offerId", "payoutId", "listingCount", "rating", "amount", "poolId", "exchangeId", "status"]) {
        const value = details[key];
        if (value !== undefined && value !== null && String(value).length <= 80) safeDetails[key] = value;
    }
    db.prepare(`INSERT INTO activity_logs (actor_id, actor_name, action, summary, details_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`)
        .run(Number(actorId), String(actorName || `User #${actorId}`).slice(0, 100), String(action).slice(0, 80), String(summary).slice(0, 240), JSON.stringify(safeDetails), now());
}

function count(db, sql, params = []) {
    return Number(db.prepare(sql).get(...params)?.value) || 0;
}

/** Return marketplace metrics derived only from persisted Fbay records. */
function getAdminSummary(db, requestedRange = 30) {
    const range = VALID_RANGES.has(Number(requestedRange)) ? Number(requestedRange) : 30;
    const today = new Date();
    const todayUtc = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
    const start = new Date(todayUtc - (range - 1) * 86_400_000);
    const since = start.toISOString();
    const todayIso = new Date(todayUtc).toISOString();

    const sold = db.prepare(`SELECT COUNT(*) AS sales, COALESCE(SUM(final_price), 0) AS volume,
            COALESCE(AVG(final_price), 0) AS average
        FROM listings WHERE status = 'sold' AND updated_at >= ?`).get(since);

    const summary = {
        range,
        totals: {
            users: count(db, "SELECT COUNT(*) AS value FROM users"),
            listings: count(db, "SELECT COUNT(*) AS value FROM listings"),
            activeListings: count(db, "SELECT COUNT(*) AS value FROM listings WHERE status = 'active'"),
            auctions: count(db, "SELECT COUNT(*) AS value FROM listings WHERE type = 'auction' AND status = 'active'"),
            bids: count(db, "SELECT COUNT(*) AS value FROM bids"),
            offers: count(db, "SELECT COUNT(*) AS value FROM offers"),
        },
        period: {
            newListings: count(db, "SELECT COUNT(*) AS value FROM listings WHERE created_at >= ?", [since]),
            sales: Number(sold.sales) || 0,
            volume: Number(sold.volume) || 0,
            averageSale: Math.round(Number(sold.average) || 0),
            bids: count(db, "SELECT COUNT(*) AS value FROM bids WHERE created_at >= ?", [since]),
            offers: count(db, "SELECT COUNT(*) AS value FROM offers WHERE created_at >= ?", [since]),
        },
        today: {
            listings: count(db, "SELECT COUNT(*) AS value FROM listings WHERE created_at >= ?", [todayIso]),
            sales: count(db, "SELECT COUNT(*) AS value FROM listings WHERE status = 'sold' AND updated_at >= ?", [todayIso]),
            bids: count(db, "SELECT COUNT(*) AS value FROM bids WHERE created_at >= ?", [todayIso]),
        },
    };

    const daily = new Map();
    const addRows = (sql, key) => {
        for (const row of db.prepare(sql).all(since)) {
            const bucket = daily.get(row.day) || { day: row.day, newListings: 0, sales: 0, volume: 0, bids: 0, offers: 0 };
            bucket[key] = Number(row.value) || 0;
            daily.set(row.day, bucket);
        }
    };
    addRows("SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS value FROM listings WHERE created_at >= ? GROUP BY day", "newListings");
    addRows("SELECT substr(updated_at, 1, 10) AS day, COUNT(*) AS value FROM listings WHERE status = 'sold' AND updated_at >= ? GROUP BY day", "sales");
    addRows("SELECT substr(updated_at, 1, 10) AS day, COALESCE(SUM(final_price), 0) AS value FROM listings WHERE status = 'sold' AND updated_at >= ? GROUP BY day", "volume");
    addRows("SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS value FROM bids WHERE created_at >= ? GROUP BY day", "bids");
    addRows("SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS value FROM offers WHERE created_at >= ? GROUP BY day", "offers");

    summary.daily = [];
    for (let i = 0; i < range; i += 1) {
        const date = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate()) + i * 86_400_000).toISOString().slice(0, 10);
        summary.daily.push(daily.get(date) || { day: date, newListings: 0, sales: 0, volume: 0, bids: 0, offers: 0 });
    }

    summary.topSpenders = db.prepare(`SELECT l.winner_id AS userId,
            COALESCE(u.display_name, 'User #' || l.winner_id) AS displayName,
            COUNT(*) AS purchases, SUM(l.final_price) AS spent
        FROM listings l LEFT JOIN users u ON u.id = l.winner_id
        WHERE l.status IN ('sold', 'traded') AND l.final_price > 0 AND l.updated_at >= ? AND l.winner_id IS NOT NULL
        GROUP BY l.winner_id ORDER BY spent DESC, purchases DESC LIMIT 10`).all(since).map((row) => ({
        userId: Number(row.userId),
        displayName: row.displayName,
        purchases: Number(row.purchases) || 0,
        spent: Number(row.spent) || 0,
    }));

    const daysWithData = range;
    summary.estimates = {
        dailyAverageVolume: Math.round(summary.period.volume / daysWithData),
        projected30DayVolume: Math.round((summary.period.volume / daysWithData) * 30),
        dailyAverageSales: Number((summary.period.sales / daysWithData).toFixed(2)),
        projected30DaySales: Math.round((summary.period.sales / daysWithData) * 30),
        basedOnDays: range,
    };
    return summary;
}

/** Search and paginate audit events. Search is parameterized and capped. */
function listActivity(db, { query = "", page = 1, pageSize = 25 } = {}) {
    const q = String(query).trim().slice(0, 100);
    const safePage = Math.max(1, Math.min(10_000, Number(page) || 1));
    const safePageSize = Math.max(10, Math.min(50, Number(pageSize) || 25));
    const where = q ? `WHERE instr(lower(actor_name), lower(?)) > 0
        OR instr(lower(action), lower(?)) > 0 OR instr(lower(summary), lower(?)) > 0
        OR instr(lower(details_json), lower(?)) > 0` : "";
    const params = q ? [q, q, q, q] : [];
    const total = count(db, `SELECT COUNT(*) AS value FROM activity_logs ${where}`, params);
    const rows = db.prepare(`SELECT id, actor_id AS actorId, actor_name AS actorName,
            action, summary, details_json AS detailsJson, created_at AS createdAt
        FROM activity_logs ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
        .all(...params, safePageSize, (safePage - 1) * safePageSize)
        .map((row) => ({
            id: Number(row.id),
            actorId: Number(row.actorId),
            actorName: row.actorName,
            action: row.action,
            summary: row.summary,
            details: JSON.parse(row.detailsJson || "{}"),
            createdAt: row.createdAt,
        }));
    return { rows, total, page: safePage, pageSize: safePageSize, pages: Math.ceil(total / safePageSize) };
}

module.exports = { getAdminSummary, listActivity, recordActivity };
