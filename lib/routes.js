const crypto = require("node:crypto");
const express = require("express");
const { bus } = require("./events");
const { CATEGORIES } = require("./market");

/**
 * Build the /api router.
 * @param {Object} deps
 * @param {import("./market").Market} deps.market
 * @param {import("./formbar").FormbarClient} deps.formbar
 * @param {import("./admin").Admin} deps.admin
 * @returns {import("express").Router}
 */
function createApiRouter({ market, formbar, admin }) {
    const router = express.Router();

    /** Wrap an async handler so thrown errors reach the error middleware. */
    const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

    // Formbar login tokens live here, on the server, keyed by a random ID stored in the user's
    // Fbay session. Keeping one shared object per session means concurrent requests share a
    // single token refresh. Passwords are never stored anywhere.
    /** @type {Map<string, import("./formbar").TokenAuth & {lastUsed: number}>} */
    const tokenStore = new Map();
    const IDLE_LIMIT_MS = 12 * 60 * 60 * 1000;
    setInterval(() => {
        const cutoff = Date.now() - IDLE_LIMIT_MS;
        for (const [id, auth] of tokenStore) if (auth.lastUsed < cutoff) tokenStore.delete(id);
    }, 60 * 60 * 1000).unref();

    /** @returns {import("./market").Actor|null} */
    const actorOf = (req) => {
        const user = req.session?.user;
        const auth = user && tokenStore.get(user.authId);
        if (!auth) return null;
        // A banned user is signed out on their next request.
        if (admin.banOf(user.id)) {
            tokenStore.delete(user.authId);
            delete req.session.user;
            return null;
        }
        auth.lastUsed = Date.now();
        return { id: user.id, displayName: user.displayName, auth };
    };

    function requireUser(req, res, next) {
        if (!actorOf(req)) return res.status(401).json({ error: "Please sign in first." });
        next();
    }

    function requireAdmin(req, res, next) {
        const actor = actorOf(req);
        if (!actor) return res.status(401).json({ error: "Please sign in first." });
        if (!admin.isAdmin(actor.id, req.session.user.permissions)) return res.status(403).json({ error: "Only Fbay admins and teachers can do that." });
        next();
    }

    /** @param {{reason: string}} ban */
    const bannedMessage = (ban) => `You are banned from Fbay.${ban.reason ? ` Reason: ${ban.reason}` : ""}`;

    const loginAttempts = new Map();
    function loginLimiter(req, res, next) {
        const key = req.ip;
        const nowMs = Date.now();
        const entry = loginAttempts.get(key) || { count: 0, reset: nowMs + 60_000 };
        if (nowMs > entry.reset) {
            entry.count = 0;
            entry.reset = nowMs + 60_000;
        }
        entry.count += 1;
        loginAttempts.set(key, entry);
        if (entry.count > 10) return res.status(429).json({ error: "Too many sign-in attempts. Wait a minute and try again." });
        next();
    }

    router.get("/config", (req, res) => {
        res.json({
            taxPercent: market.taxPercent,
            taxPoolId: market.taxPoolId,
            formbarTransferTaxPercent: 10,
            paymentHours: market.paymentHours,
            categories: CATEGORIES,
            escrowId: formbar.escrowId,
            tradingEnabled: Boolean(formbar.escrowId),
            formbarUrl: formbar.baseUrl,
        });
    });

    router.post(
        "/login",
        loginLimiter,
        h(async (req, res) => {
            const email = String(req.body?.email || "").trim();
            const password = String(req.body?.password || "");
            if (!email || !password) return res.status(400).json({ error: "Enter your Formbar email and password." });
            const auth = await formbar.login(email, password);
            const me = await formbar.me(auth);
            if (me.id === formbar.escrowId) return res.status(403).json({ error: "The escrow account cannot shop on Fbay." });
            const ban = admin.banOf(me.id);
            if (ban) return res.status(403).json({ error: bannedMessage(ban) });
            market.rememberUser(me.id, me.displayName);
            admin.rememberPermissions(me.id, me.permissions);
            const oldAuthId = req.session?.user?.authId;
            if (oldAuthId) tokenStore.delete(oldAuthId);
            await new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
            const authId = crypto.randomBytes(24).toString("hex");
            tokenStore.set(authId, { ...auth, lastUsed: Date.now() });
            req.session.user = { id: me.id, displayName: me.displayName, authId, permissions: me.permissions };
            res.json({ user: { id: me.id, displayName: me.displayName, isAdmin: admin.isAdmin(me.id, me.permissions) }, digipogs: me.digipogs });
        })
    );

    router.post("/logout", (req, res) => {
        const authId = req.session?.user?.authId;
        if (authId) tokenStore.delete(authId);
        req.session.destroy(() => res.json({ ok: true }));
    });

    router.get(
        "/me",
        h(async (req, res) => {
            const actor = actorOf(req);
            if (!actor) return res.json({ user: null });
            const me = await formbar.me(actor.auth);
            market.rememberUser(me.id, me.displayName);
            admin.rememberPermissions(me.id, me.permissions);
            req.session.user.permissions = me.permissions;
            res.json({
                user: { id: me.id, displayName: me.displayName, avatar: market.userAvatar(me.id), isAdmin: admin.isAdmin(me.id, me.permissions) },
                digipogs: me.digipogs,
                cartCount: market.cartCount(actor),
                ...market.notifications(actor),
            });
        })
    );

    router.get("/cart", requireUser, (req, res) => {
        res.json(market.cart(actorOf(req)));
    });

    router.post("/cart/:id(\\d+)", requireUser, (req, res) => {
        res.json(market.addToCart(actorOf(req), req.params.id));
    });

    router.delete("/cart/:id(\\d+)", requireUser, (req, res) => {
        res.json(market.removeFromCart(actorOf(req), req.params.id));
    });

    router.post(
        "/cart/checkout",
        requireUser,
        h(async (req, res) => {
            res.json(await market.checkout(actorOf(req), req.body || {}));
        })
    );

    router.get(
        "/inventory",
        requireUser,
        h(async (req, res) => {
            const actor = actorOf(req);
            res.json({ items: await formbar.inventory(actor.auth, actor.id) });
        })
    );

    router.get("/listings", (req, res) => {
        res.json(market.browse(req.query, actorOf(req)?.id));
    });

    router.get("/listings/:id", (req, res) => {
        res.json(market.detail(req.params.id, actorOf(req)?.id, { countView: req.query.view === "1" }));
    });

    router.post(
        "/listings",
        requireUser,
        h(async (req, res) => {
            const actor = actorOf(req);
            const body = req.body || {};
            const listing = await market.createListing(actor, body);
            res.status(201).json(listing);
        })
    );

    router.post(
        "/listings/:id/buy",
        requireUser,
        h(async (req, res) => {
            res.json(await market.buyNow(actorOf(req), req.params.id, req.body?.pin));
        })
    );

    router.post(
        "/listings/:id/pay",
        requireUser,
        h(async (req, res) => {
            res.json(await market.pay(actorOf(req), req.params.id, req.body?.pin));
        })
    );

    router.post(
        "/listings/:id/cancel-unpaid",
        requireUser,
        h(async (req, res) => {
            res.json(await market.cancelUnpaid(actorOf(req), req.params.id));
        })
    );

    router.post(
        "/listings/:id/bid",
        requireUser,
        h(async (req, res) => {
            res.json(await market.placeBid(actorOf(req), req.params.id, req.body?.amount, req.body?.pin));
        })
    );

    router.post(
        "/listings/:id/offers",
        requireUser,
        h(async (req, res) => {
            res.json(await market.makeOffer(actorOf(req), req.params.id, req.body || {}));
        })
    );

    router.post(
        "/offers/:id/:action(accept|reject)",
        requireUser,
        h(async (req, res) => {
            res.json(await market.respondToOffer(actorOf(req), req.params.id, req.params.action));
        })
    );

    router.post(
        "/offers/:id/withdraw",
        requireUser,
        h(async (req, res) => {
            res.json(await market.withdrawOffer(actorOf(req), req.params.id));
        })
    );

    router.post(
        "/listings/:id/cancel",
        requireUser,
        h(async (req, res) => {
            res.json(await market.cancelListing(actorOf(req), req.params.id));
        })
    );

    router.post(
        "/listings/:id/discount",
        requireUser,
        h(async (req, res) => {
            res.json(await market.setDiscount(actorOf(req), req.params.id, req.body?.percent));
        })
    );

    router.post("/listings/:id/watch", requireUser, (req, res) => {
        res.json(market.setWatch(actorOf(req), req.params.id, Boolean(req.body?.on)));
    });

    router.post("/listings/:id/feedback", requireUser, (req, res) => {
        market.leaveFeedback(actorOf(req), req.params.id, req.body?.rating, req.body?.comment);
        res.json({ ok: true });
    });

    router.get("/users/:id", (req, res) => {
        res.json(market.profile(req.params.id));
    });

    router.get("/my", requireUser, (req, res) => {
        res.json(market.myFbay(actorOf(req)));
    });

    router.get("/notifications", requireUser, (req, res) => {
        res.json(market.notifications(actorOf(req)));
    });

    router.post("/notifications/read", requireUser, (req, res) => {
        market.markNotificationsRead(actorOf(req));
        res.json({ ok: true });
    });

    router.post("/payouts/:id/retry", requireUser, (req, res) => {
        market.retryPayout(actorOf(req), req.params.id);
        res.json({ ok: true });
    });

    // Admin panel: IDs in FBAY_ADMIN_IDS and teacher-level Formbar accounts only.
    router.get("/admin/overview", requireAdmin, (req, res) => {
        res.json(admin.overview());
    });

    router.get("/admin/listings", requireAdmin, (req, res) => {
        res.json(admin.listings(req.query));
    });

    router.get("/admin/users", requireAdmin, (req, res) => {
        res.json(admin.users(req.query));
    });

    router.post(
        "/admin/pool",
        requireAdmin,
        h(async (req, res) => {
            res.json(await admin.addToPool(actorOf(req), req.body || {}));
        })
    );

    router.post(
        "/admin/listings/:id/remove",
        requireAdmin,
        h(async (req, res) => {
            res.json(await admin.removeListing(actorOf(req), req.params.id, req.body?.reason));
        })
    );

    router.post(
        "/admin/listings/:id/refund",
        requireAdmin,
        h(async (req, res) => {
            res.json(await admin.refundListing(actorOf(req), req.params.id, req.body || {}));
        })
    );

    router.post(
        "/admin/users/:id/ban",
        requireAdmin,
        h(async (req, res) => {
            res.json(await admin.ban(actorOf(req), req.params.id, req.body?.reason));
        })
    );

    router.post("/admin/users/:id/unban", requireAdmin, (req, res) => {
        admin.unban(actorOf(req), req.params.id);
        res.json({ ok: true });
    });

    // Live updates: market changes for everyone, notifications for the signed-in user.
    router.get("/stream", (req, res) => {
        res.writeHead(200, {
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-cache",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no",
        });
        res.write("retry: 3000\n\n");
        const send = (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`);
        const actor = actorOf(req);
        bus.on("market", send);
        if (actor) bus.on(`user:${actor.id}`, send);
        const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
        req.on("close", () => {
            clearInterval(ping);
            bus.off("market", send);
            if (actor) bus.off(`user:${actor.id}`, send);
        });
    });

    router.use((req, res) => res.status(404).json({ error: "Not found." }));

    router.use((err, req, res, next) => {
        const status = Number(err.status) || 500;
        if (err.signedOut && req.session?.user) {
            tokenStore.delete(req.session.user.authId);
            delete req.session.user;
        }
        if (status >= 500 && err.name !== "FormbarError") console.error(err);
        res.status(status).json({ error: status >= 500 && err.name !== "FormbarError" ? "Something went wrong on Fbay." : err.message });
    });

    return router;
}

module.exports = { createApiRouter };
