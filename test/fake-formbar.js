const { FormbarError } = require("../lib/formbar");

/**
 * A small fake Formbar for the automated tests only. It is never used by the running app.
 * It keeps users, digipogs, an item registry and inventories in the Fbay database (mock_* tables)
 * and implements the same methods as FormbarClient. Every demo user's PIN is 1234 and their
 * API key is "demo-<id>".
 */

const DEMO_PIN = "1234";
const POOL_PIN = "7777";

const DEMO_USERS = [
    { id: 1, displayName: "Fbay Escrow", digipogs: 0 },
    { id: 2, displayName: "Ava Martinez", digipogs: 1500 },
    { id: 3, displayName: "Ben Carter", digipogs: 900 },
    { id: 4, displayName: "Chloe Nguyen", digipogs: 2400 },
    { id: 5, displayName: "Diego Ramirez", digipogs: 600 },
    { id: 6, displayName: "Emma Brooks", digipogs: 1200 },
    { id: 90, displayName: "Fbay Tax", digipogs: 0 },
];

const DEMO_ITEMS = [
    { id: 1, name: "Homework Pass", description: "Skip one homework assignment. Teacher approval not included.", stack_size: 5 },
    { id: 2, name: "Golden Pog", description: "A shiny golden pog. Extremely rare and very round.", stack_size: 1 },
    { id: 3, name: "Front Row Seat Ticket", description: "Claim the best seat in class for a whole day.", stack_size: 3 },
    { id: 4, name: "Pixel Cat", description: "A tiny 8-bit cat that lives in your inventory. Meow.", stack_size: 1 },
    { id: 5, name: "Mystery Box", description: "Nobody knows what is inside. Not even the box.", stack_size: 10 },
    { id: 6, name: "Rubber Duck", description: "Debugging companion. Listens to every problem.", stack_size: 10 },
    { id: 7, name: "Extra Recess Token", description: "Five more minutes outside. Weather not guaranteed.", stack_size: 5 },
    { id: 8, name: "Holo Trading Card", description: "Limited edition holographic Formbar card.", stack_size: 1 },
    { id: 9, name: "Music Pass", description: "Headphones allowed during independent work.", stack_size: 3 },
    { id: 10, name: "Robotics Club Share", description: "Pool share in the Robotics Club digipog pool.", stack_size: 100 },
    { id: 11, name: "Snack Voucher", description: "Redeem for one snack from the class snack bin.", stack_size: 10 },
    { id: 12, name: "Crown of Pogs", description: "Proof you were the top pog earner of the week.", stack_size: 1 },
];

const DEMO_INVENTORY = [
    [2, 1, 3], [2, 4, 1], [2, 6, 4], [2, 9, 2], [2, 11, 5],
    [3, 2, 1], [3, 5, 6], [3, 7, 2], [3, 10, 20],
    [4, 3, 2], [4, 8, 1], [4, 12, 1], [4, 1, 2], [4, 6, 2],
    [5, 5, 3], [5, 9, 1], [5, 11, 8], [5, 4, 1],
    [6, 7, 3], [6, 8, 1], [6, 10, 15], [6, 2, 1],
];

class MockFormbar {
    /**
     * @param {import("node:sqlite").DatabaseSync} db
     */
    constructor(db) {
        this.db = db;
        this.escrowId = 1;
        this.demo = true;
        this.escrowApiKey = "demo-1";
        /** @type {Record<number, number>} Formbar permission level per user (default 2, student). */
        this.permissions = {};
        db.exec(`
            CREATE TABLE IF NOT EXISTS mock_users (id INTEGER PRIMARY KEY, display_name TEXT, digipogs INTEGER, pin TEXT);
            CREATE TABLE IF NOT EXISTS mock_items (id INTEGER PRIMARY KEY, name TEXT, description TEXT, stack_size INTEGER, image_url TEXT);
            CREATE TABLE IF NOT EXISTS mock_inventory (user_id INTEGER, item_id INTEGER, quantity INTEGER, PRIMARY KEY (user_id, item_id));
            CREATE TABLE IF NOT EXISTS mock_pools (id INTEGER PRIMARY KEY, digipogs INTEGER, pin TEXT);
            CREATE TABLE IF NOT EXISTS mock_exchanges (id INTEGER PRIMARY KEY AUTOINCREMENT, from_id INTEGER, to_id INTEGER, offer TEXT, reason TEXT, created_at TEXT);
        `);
    }

    /**
     * Seed demo data on first run.
     * @returns {Promise<{id: number, displayName: string, digipogs: number}>}
     */
    async init() {
        const count = this.db.prepare("SELECT COUNT(*) AS n FROM mock_users").get().n;
        if (count === 0) {
            const addUser = this.db.prepare("INSERT INTO mock_users (id, display_name, digipogs, pin) VALUES (?, ?, ?, ?)");
            for (const u of DEMO_USERS) addUser.run(u.id, u.displayName, u.digipogs, DEMO_PIN);
            const addItem = this.db.prepare("INSERT INTO mock_items (id, name, description, stack_size, image_url) VALUES (?, ?, ?, ?, '')");
            for (const i of DEMO_ITEMS) addItem.run(i.id, i.name, i.description, i.stack_size);
            const addInv = this.db.prepare("INSERT INTO mock_inventory (user_id, item_id, quantity) VALUES (?, ?, ?)");
            for (const [userId, itemId, qty] of DEMO_INVENTORY) addInv.run(userId, itemId, qty);
            this.db.prepare("INSERT INTO mock_pools (id, digipogs, pin) VALUES (77, 0, ?)").run(POOL_PIN);
        }
        return this.me("demo-1");
    }

    /**
     * List demo accounts for the demo sign-in screen (escrow excluded).
     * @returns {{id: number, displayName: string, digipogs: number}[]}
     */
    listDemoUsers() {
        return this.db
            .prepare("SELECT id, display_name AS displayName, digipogs FROM mock_users WHERE id NOT IN (?, 90) ORDER BY id")
            .all(this.escrowId);
    }

    /**
     * @param {string} apiKey
     * @returns {number}
     */
    userIdFromKey(apiKey) {
        const match = /^demo-(\d+)$/.exec(String(apiKey || ""));
        const id = match ? Number(match[1]) : NaN;
        const row = Number.isInteger(id) ? this.db.prepare("SELECT id FROM mock_users WHERE id = ?").get(id) : null;
        if (!row) throw new FormbarError("Invalid API key provided.", 401);
        return id;
    }

    async me(apiKey) {
        const id = this.userIdFromKey(apiKey);
        const row = this.db.prepare("SELECT id, display_name, digipogs FROM mock_users WHERE id = ?").get(id);
        return { id: row.id, displayName: row.display_name, digipogs: row.digipogs, permissions: this.permissions[row.id] ?? 2 };
    }

    async balance(apiKey, userId) {
        this.userIdFromKey(apiKey);
        const row = this.db.prepare("SELECT digipogs FROM mock_users WHERE id = ?").get(Number(userId));
        if (!row) throw new FormbarError("User not found.", 404);
        return row.digipogs;
    }

    async verifyPin(apiKey, userId, pin) {
        const callerId = this.userIdFromKey(apiKey);
        if (callerId !== Number(userId)) throw new FormbarError("You may only verify your own PIN.", 403);
        const row = this.db.prepare("SELECT pin FROM mock_users WHERE id = ?").get(callerId);
        if (String(pin) !== row.pin) throw new FormbarError("PIN is incorrect.", 401);
    }

    async getUser(apiKey, userId) {
        this.userIdFromKey(apiKey);
        const row = this.db.prepare("SELECT id, display_name FROM mock_users WHERE id = ?").get(Number(userId));
        if (!row) throw new FormbarError("User not found.", 404);
        return { id: row.id, displayName: row.display_name, permissions: this.permissions[row.id] ?? 2 };
    }

    async inventory(apiKey, userId) {
        const callerId = this.userIdFromKey(apiKey);
        if (callerId !== Number(userId)) throw new FormbarError("You do not have permission to view this inventory.", 403);
        return this.db
            .prepare(
                `SELECT i.id, i.name, i.description, i.stack_size, i.image_url, inv.quantity
                 FROM mock_inventory inv JOIN mock_items i ON i.id = inv.item_id
                 WHERE inv.user_id = ? AND inv.quantity > 0 ORDER BY i.name`
            )
            .all(Number(userId));
    }

    async transferToPool({ auth, fromId, pin, poolId, amount, reason }) {
        return this.transfer({ auth, fromId, pin, toId: poolId, toType: "pool", offer: { 0: amount }, reason });
    }

    async transfer({ auth: apiKey, fromId, pin, toId, offer, reason, fromType = "user", toType = "user" }) {
        const callerId = this.userIdFromKey(apiKey);
        if (fromType === "user" && callerId !== Number(fromId)) throw new FormbarError("You can only send from your own account.", 403);
        const fromTable = fromType === "pool" ? "mock_pools" : "mock_users";
        const toTable = toType === "pool" ? "mock_pools" : "mock_users";
        const from = this.db.prepare(`SELECT * FROM ${fromTable} WHERE id = ?`).get(Number(fromId));
        const to = this.db.prepare(`SELECT * FROM ${toTable} WHERE id = ?`).get(Number(toId));
        if (!from) throw new FormbarError(`'id' field 'from' is not associated with a valid ${fromType}.`, 404);
        if (!to) throw new FormbarError(`'id' field 'to' is not associated with a valid ${toType}.`, 404);
        if ((fromType === "pool" || toType === "pool") && Object.keys(offer || {}).some((k) => k !== "0")) throw new FormbarError("Pools can only hold digipogs.", 400);
        if (String(pin) !== from.pin) throw new FormbarError("PIN is incorrect.", 401);
        if (!offer || Object.keys(offer).length === 0) throw new FormbarError("'offer' can not be empty.", 400);

        const pogs = Number(offer["0"] || 0);
        if (pogs > from.digipogs) {
            throw new FormbarError(`The requester has insufficient digipog balance: need ${pogs}, have ${from.digipogs}.`, 403);
        }
        for (const [itemId, qty] of Object.entries(offer)) {
            if (itemId === "0") continue;
            const have = this.db.prepare("SELECT quantity FROM mock_inventory WHERE user_id = ? AND item_id = ?").get(from.id, Number(itemId));
            if (!have || have.quantity < qty) {
                throw new FormbarError(`Insufficient inventory for item ${itemId}: need ${qty}, have ${have ? have.quantity : 0}.`, 403);
            }
        }

        this.db.exec("BEGIN");
        try {
            if (pogs > 0) {
                this.db.prepare(`UPDATE ${fromTable} SET digipogs = digipogs - ? WHERE id = ?`).run(pogs, from.id);
                // Same 10% transfer tax as Formbar RC's creditDigipogTransferRecipient.
                const taxed = Math.floor(pogs * 0.9) > 1 ? Math.floor(pogs * 0.9) : 1;
                this.db.prepare(`UPDATE ${toTable} SET digipogs = digipogs + ? WHERE id = ?`).run(taxed, to.id);
            }
            for (const [itemId, qty] of Object.entries(offer)) {
                if (itemId === "0") continue;
                this.db.prepare("UPDATE mock_inventory SET quantity = quantity - ? WHERE user_id = ? AND item_id = ?").run(qty, from.id, Number(itemId));
                this.db.prepare("DELETE FROM mock_inventory WHERE quantity <= 0").run();
                this.db
                    .prepare(
                        `INSERT INTO mock_inventory (user_id, item_id, quantity) VALUES (?, ?, ?)
                         ON CONFLICT (user_id, item_id) DO UPDATE SET quantity = quantity + excluded.quantity`
                    )
                    .run(to.id, Number(itemId), qty);
            }
            const result = this.db
                .prepare("INSERT INTO mock_exchanges (from_id, to_id, offer, reason, created_at) VALUES (?, ?, ?, ?, ?)")
                .run(from.id, to.id, JSON.stringify(offer), reason || "Transaction", new Date().toISOString());
            this.db.exec("COMMIT");
            return Number(result.lastInsertRowid);
        } catch (err) {
            this.db.exec("ROLLBACK");
            throw err;
        }
    }

    async sendToEscrow({ auth, fromId, pin, offer, reason }) {
        return this.transfer({ auth, fromId, pin, toId: this.escrowId, offer, reason });
    }

    async sendFromEscrow(toId, offer, reason) {
        return this.transfer({ auth: this.escrowApiKey, fromId: this.escrowId, pin: DEMO_PIN, toId, offer, reason });
    }
}

module.exports = { MockFormbar, DEMO_PIN, POOL_PIN };
