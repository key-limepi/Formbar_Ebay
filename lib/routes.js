const crypto = require("node:crypto");
const express = require("express");
const { bus } = require("./events");
const { CATEGORIES } = require("./market");
const { getAdminSummary, listActivity, recordActivity } = require("./admin");
const appConfig = require("../config");
const { designCatalog } = require("./designs");
const { TokenStore } = require("./persist");
const { parseCodeHashes, hiddenCode, CodeHunt, DEED_DONE } = require("./secret-code");
const { AD_SLOTS, POGS_PER_IMPRESSION, MAX_IMPRESSIONS, DECLINE_REFUND_PERCENT } = require("./ads");

/**
 * Build the /api router.
 * @param {Object} deps
 * @param {import("./market").Market} deps.market
 * @param {import("./formbar").FormbarClient} deps.formbar
 * @param {import("./admin").Admin} deps.admin
 * @param {import("./stock").StockPhotos} deps.stock
 * @param {import("./ads").Ads} deps.ads
 * @param {import("./uploads").Uploads} deps.uploads
 * @returns {import("express").Router}
 */
function createApiRouter({ market, formbar, admin, stock, ads, uploads }) {
    const router = express.Router();
    const oauthClientId = process.env.FBAY_OAUTH_CLIENT_ID || "";
    const oauthClientSecret = process.env.FBAY_OAUTH_CLIENT_SECRET || "";
    const configuredPublicUrl = String(process.env.FBAY_PUBLIC_URL || "").trim();
    let publicUrl = "";
    try {
        const parsedPublicUrl = new URL(configuredPublicUrl);
        const localDevelopment = ["localhost", "127.0.0.1"].includes(parsedPublicUrl.hostname);
        if ((parsedPublicUrl.protocol === "https:" || localDevelopment && parsedPublicUrl.protocol === "http:")
            && parsedPublicUrl.pathname === "/" && !parsedPublicUrl.search && !parsedPublicUrl.hash) {
            publicUrl = parsedPublicUrl.origin;
        }
    } catch {
        // Leave OAuth disabled until a valid HTTPS public origin is configured.
    }
    const formbarOauthUrl = appConfig.formbarOauthUrl || "https://formbeta.yorktechapps.com";
    const oauthScopes = appConfig.oauthScopes || "app.profile.read";
    // Two ways to sign in with Formbar, both through the Formbar RC web client (formbarOauthUrl):
    //  - "code": Fbay is registered as a Formbar OAuth app (FBAY_OAUTH_CLIENT_ID/SECRET). Users approve
    //    it on /oauth/authorize and Fbay exchanges the code for access and refresh tokens.
    //  - "token": no registration. Formbar's /oauth?redirectURL= page signs the user in and sends back
    //    a 15-minute access token, checked with Formbar before it is trusted. There is no refresh
    //    token, so users sign in again when it runs out.
    const oauthMode = !publicUrl ? null : oauthClientId && oauthClientSecret ? "code" : "token";
    const oauthEnabled = Boolean(oauthMode);

    /** Wrap an async handler so thrown errors reach the error middleware. */
    const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

    // Formbar login tokens live here, on the server, keyed by a random ID stored in the user's
    // Fbay session, and are saved in the database so restarts don't sign people out. Keeping one
    // shared object per session means concurrent requests share a single token refresh.
    // Passwords are never stored anywhere.
    const tokenStore = new TokenStore(market.db, { oauthClientSecret });
    // Formbar OAuth refresh tokens last 30 days, so a sign-in can too.
    const IDLE_LIMIT_MS = 30 * 24 * 60 * 60 * 1000;
    setInterval(() => tokenStore.prune(Date.now() - IDLE_LIMIT_MS), 60 * 60 * 1000).unref();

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
        tokenStore.touch(user.authId, auth);
        return { id: user.id, displayName: user.displayName, auth };
    };

    function requireUser(req, res, next) {
        if (!actorOf(req)) return res.status(401).json({ error: "Please sign in first." });
        next();
    }

    function requireAdmin(req, res, next) {
        const actor = actorOf(req);
        if (!actor) return res.status(401).json({ error: "Please sign in first." });
        if (!admin.isAdmin(actor.id)) {
            try {
                recordActivity(market.db, {
                    actorId: actor.id,
                    actorName: actor.displayName,
                    action: "admin.access_denied",
                    summary: "Denied admin panel access",
                });
            } catch (err) {
                console.error("[fbay] could not write activity log", err);
            }
            return res.status(403).json({ error: "This Formbar account is not authorized to use the admin panel." });
        }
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
        if (loginAttempts.size > 5000) {
            for (const [ip, attempt] of loginAttempts) if (nowMs > attempt.reset) loginAttempts.delete(ip);
        }
        next();
    }

    // The hidden code box in Settings (unlocked by the runner). The server only knows the codes'
    // hashes (built into lib/secret-code.js, plus FBAY_SECRET_CODE_HASHES); guesses are limited.
    const codeHunt = new CodeHunt(market.db, appConfig.codeTriesReset ?? 0, parseCodeHashes(process.env.FBAY_SECRET_CODE_HASHES));
    const codeGuesses = new Map();
    function codeLimiter(req, res, next) {
        const key = req.ip;
        const nowMs = Date.now();
        const entry = codeGuesses.get(key) || { count: 0, reset: nowMs + 60_000 };
        if (nowMs > entry.reset) {
            entry.count = 0;
            entry.reset = nowMs + 60_000;
        }
        entry.count += 1;
        codeGuesses.set(key, entry);
        if (entry.count > 10) return res.status(429).json({ error: "slow down. i am not going anywhere." });
        if (codeGuesses.size > 5000) {
            for (const [ip, e] of codeGuesses) if (nowMs > e.reset) codeGuesses.delete(ip);
        }
        next();
    }

    // Photo searches go to an outside library with its own hourly limit, so each user gets a
    // modest share of it.
    const photoSearches = new Map();
    function photoSearchLimiter(req, res, next) {
        const key = req.session.user.id;
        const nowMs = Date.now();
        const entry = photoSearches.get(key) || { count: 0, reset: nowMs + 60_000 };
        if (nowMs > entry.reset) {
            entry.count = 0;
            entry.reset = nowMs + 60_000;
        }
        entry.count += 1;
        photoSearches.set(key, entry);
        if (entry.count > 20) return res.status(429).json({ error: "That's a lot of photo searches. Wait a minute and try again." });
        if (photoSearches.size > 5000) {
            for (const [id, e] of photoSearches) if (nowMs > e.reset) photoSearches.delete(id);
        }
        next();
    }

    const safeNext = (value) => {
        const next = String(value || "#/");
        return next.startsWith("#/") && !next.startsWith("#//") && !next.includes("\\") ? next.slice(0, 300) : "#/";
    };

    function loginError(res, message) {
        const params = new URLSearchParams({ error: String(message || "Formbar sign-in was not completed.").slice(0, 180) });
        return res.redirect(302, `/#/login?${params.toString()}`);
    }

    const auditRules = [
        { method: "POST", path: /^\/cart\/checkout$/, action: "cart.checkout", summary: () => "Checked out a cart", listingCount: true },
        { method: "POST", path: /^\/listings$/, action: "listing.created", summary: () => "Created a listing" },
        { method: "POST", path: /^\/listings\/(\d+)\/buy$/, action: "listing.purchased", summary: () => "Purchased a Buy It Now listing", listing: 1 },
        { method: "POST", path: /^\/listings\/(\d+)\/pay$/, action: "listing.paid", summary: () => "Paid for a listing", listing: 1 },
        { method: "POST", path: /^\/listings\/(\d+)\/bid$/, action: "auction.bid", summary: () => "Placed an auction bid", listing: 1, amount: true },
        { method: "POST", path: /^\/listings\/(\d+)\/offers$/, action: "offer.created", summary: () => "Submitted an offer", listing: 1 },
        { method: "POST", path: /^\/offers\/(\d+)\/(accept|reject)$/, action: "offer.responded", summary: (match) => `${match[2] === "accept" ? "Accepted" : "Rejected"} an offer`, offer: 1 },
        { method: "POST", path: /^\/offers\/(\d+)\/withdraw$/, action: "offer.withdrawn", summary: () => "Withdrew an offer", offer: 1 },
        { method: "POST", path: /^\/listings\/(\d+)\/cancel$/, action: "listing.cancelled", summary: () => "Cancelled a listing", listing: 1 },
        { method: "POST", path: /^\/listings\/(\d+)\/cancel-unpaid$/, action: "listing.unpaid_cancelled", summary: () => "Cancelled an unpaid sale", listing: 1 },
        { method: "POST", path: /^\/listings\/(\d+)\/discount$/, action: "listing.discount_changed", summary: () => "Changed a listing discount", listing: 1 },
        { method: "POST", path: /^\/listings\/(\d+)\/feedback$/, action: "feedback.left", summary: () => "Left marketplace feedback", listing: 1, rating: true },
        { method: "POST", path: /^\/payouts\/(\d+)\/retry$/, action: "payout.retry", summary: () => "Retried a delivery", payout: 1 },
    ];
    router.use((req, res, next) => {
        const rule = auditRules.find((entry) => entry.method === req.method && entry.path.test(req.path));
        if (rule) {
            const match = req.path.match(rule.path);
            res.on("finish", () => {
                if (res.statusCode < 400) {
                    const actor = actorOf(req);
                    if (!actor) return;
                    const details = {};
                    if (rule.listing) details.listingId = Number(match[rule.listing]);
                    if (rule.offer) details.offerId = Number(match[rule.offer]);
                    if (rule.payout) details.payoutId = Number(match[rule.payout]);
                    if (rule.listingCount) details.listingCount = Array.isArray(req.body?.listingIds) ? req.body.listingIds.length : undefined;
                    if (rule.rating) details.rating = Number(req.body?.rating) || undefined;
                    if (rule.amount) details.amount = Number(req.body?.amount) || undefined;
                    try {
                        recordActivity(market.db, {
                        actorId: actor.id,
                        actorName: actor.displayName,
                        action: rule.action,
                        summary: rule.summary(match),
                            details,
                        });
                    } catch (err) {
                        console.error("[fbay] could not write activity log", err);
                    }
                }
            });
        }
        next();
    });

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
            formbarLoginEnabled: oauthEnabled,
            stockPhotos: stock.providerName,
            codeRound: codeHunt.round,
            ads: { slots: AD_SLOTS, pogsPerImpression: POGS_PER_IMPRESSION, maxImpressions: MAX_IMPRESSIONS, declineRefundPercent: DECLINE_REFUND_PERCENT },
            codeFound: codeHunt.found(),
        });
    });

    // Fbay never collects a shopper's Formbar password: it is typed only on the Formbar RC web client
    // (formbarOauthUrl in config.js). In "code" mode the consent page does not pass PKCE
    // parameters on to Formbar, so Fbay relies on its client secret and the one-time state.
    router.get("/auth/formbar/start", loginLimiter, (req, res) => {
        if (!oauthEnabled) return loginError(res, "Formbar sign-in is not configured yet. Ask the Fbay administrator to finish OAuth setup.");
        const state = crypto.randomBytes(32).toString("hex");
        let redirectUri = `${publicUrl}/api/auth/formbar/callback`;
        let formbarUrl;
        if (oauthMode === "code") {
            formbarUrl = new URL("/oauth/authorize", formbarOauthUrl);
            formbarUrl.searchParams.set("response_type", "code");
            formbarUrl.searchParams.set("client_id", oauthClientId);
            formbarUrl.searchParams.set("redirect_uri", redirectUri);
            formbarUrl.searchParams.set("scope", oauthScopes);
            formbarUrl.searchParams.set("state", state);
        } else {
            // Formbar adds ?token= to this URL and keeps the state that is already on it.
            redirectUri = `${redirectUri}?state=${state}`;
            formbarUrl = new URL("/oauth", formbarOauthUrl);
            formbarUrl.searchParams.set("redirectURL", redirectUri);
        }

        req.session.formbarOauth = {
            mode: oauthMode,
            state,
            redirectUri,
            next: safeNext(req.query.next),
            createdAt: Date.now(),
        };
        req.session.save((err) => {
            if (err) return loginError(res, "Could not start a secure Formbar sign-in. Please try again.");
            res.redirect(302, formbarUrl.toString());
        });
    });

    router.get("/auth/formbar/callback", h(async (req, res) => {
        const pending = req.session?.formbarOauth;
        delete req.session.formbarOauth;
        if (!oauthEnabled || !pending || pending.mode !== oauthMode || Date.now() - pending.createdAt > 10 * 60 * 1000) {
            return loginError(res, "Your Formbar sign-in expired. Please try again.");
        }
        if (req.query.error) return loginError(res, "Formbar sign-in was cancelled or denied.");
        const secret = String((oauthMode === "code" ? req.query.code : req.query.token) || "");
        const returnedState = String(req.query.state || "");
        if (!secret || secret.length > 4096 || returnedState.length !== pending.state.length || !crypto.timingSafeEqual(Buffer.from(returnedState), Buffer.from(pending.state))) {
            return loginError(res, "The Formbar sign-in response could not be verified. Please try again.");
        }

        let auth;
        let me;
        try {
            auth = oauthMode === "code"
                ? await formbar.exchangeAuthorizationCode({ code: secret, redirectUri: pending.redirectUri, clientId: oauthClientId, clientSecret: oauthClientSecret })
                : { accessToken: secret, refreshToken: null };
            // Asking Formbar who the token belongs to is what proves it is real.
            me = await formbar.me(auth);
        } catch (err) {
            if (err.name !== "FormbarError") throw err;
            return loginError(res, "Formbar didn't accept that sign-in. Please try again.");
        }
        if (me.isGuest || !Number.isSafeInteger(Number(me.id))) return loginError(res, "Guest Formbar accounts can't use Fbay. Sign in with your own account.");
        if (me.id === formbar.escrowId) return loginError(res, "The escrow account cannot shop on Fbay.");
        const ban = admin.banOf(me.id);
        if (ban) return loginError(res, bannedMessage(ban));
        market.rememberUser(me.id, me.displayName);
        admin.rememberPermissions(me.id, me.permissions);
        const oldAuthId = req.session?.user?.authId;
        if (oldAuthId) tokenStore.delete(oldAuthId);
        await new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
        const authId = crypto.randomBytes(24).toString("hex");
        tokenStore.set(authId, { ...auth });
        req.session.user = { id: me.id, displayName: me.displayName, authId };
        recordActivity(market.db, { actorId: me.id, actorName: me.displayName, action: "auth.login", summary: "Signed in to Fbay" });
        await new Promise((resolve, reject) => req.session.save((err) => (err ? reject(err) : resolve())));
        res.redirect(302, `/${safeNext(pending.next)}`);
    }));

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
            res.json({
                user: { id: me.id, displayName: me.displayName, avatar: market.userAvatar(me.id), admin: admin.isAdmin(me.id) },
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

    // Listing photos: search the stock photo library. Only photos returned here can go on a listing.
    router.get(
        "/stock-photos",
        requireUser,
        photoSearchLimiter,
        h(async (req, res) => {
            res.json(await stock.search(req.query.q, req.query.page));
        })
    );

    // Symbols and colours for listing pictures and profile pictures.
    router.get("/designs", (req, res) => {
        res.set("Cache-Control", "public, max-age=3600").json(designCatalog());
    });

    // Set (or, with design null, remove) the signed-in user's profile picture: a symbol-and-color
    // design ID or a stock photo ID from a photo search.
    router.post("/me/avatar", requireUser, (req, res) => {
        const picture = req.body?.design ?? null;
        const avatar = market.setAvatar(actorOf(req).id, picture === null ? null : String(picture));
        if (picture !== null) stock.reportUsed([String(picture)]);
        res.json({ avatar });
    });

    router.get("/listings", (req, res) => {
        res.json(market.browse(req.query, actorOf(req)?.id));
    });

    router.get("/listings/:id", (req, res) => {
        const listing = market.detail(req.params.id, actorOf(req)?.id, { countView: req.query.view === "1" });
        // The buyer sees their refund request, or may make one.
        if (listing.isWinner) {
            listing.refundRequest = admin.refundRequestFor(listing.id);
            listing.canRequestRefund = !listing.refundRequest && ["sold", "traded"].includes(listing.status) && listing.finalPrice > 0;
        }
        res.json(listing);
    });

    router.post("/listings/:id/refund-request", requireUser, (req, res) => {
        res.status(201).json(admin.requestRefund(actorOf(req), req.params.id, req.body?.reason));
    });

    router.post(
        "/listings",
        requireUser,
        h(async (req, res) => {
            const actor = actorOf(req);
            const body = req.body || {};
            const listing = await market.createListing(actor, body);
            stock.reportUsed(listing.photos.map((p) => p.id));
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
            res.json(await market.placeBid(actorOf(req), req.params.id, req.body?.amount, req.body?.pin, { max: req.body?.max === true }));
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

    router.get("/admin/summary", requireAdmin, (req, res) => {
        res.json(getAdminSummary(market.db, req.query.range));
    });

    router.get("/admin/activity", requireAdmin, (req, res) => {
        res.json(listActivity(market.db, {
            query: req.query.q,
            page: req.query.page,
            pageSize: req.query.pageSize,
        }));
    });

    // Backup & restore: download everything as an Fbay data file, or add what's missing from one.
    router.get("/admin/export", requireAdmin, (req, res) => {
        const { exportTables } = require("./snapshot");
        const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
        res.set("Content-Disposition", `attachment; filename="fbay-data-${stamp}.json"`);
        res.json({ version: 1, savedAt: new Date().toISOString(), tables: exportTables(market.db) });
    });

    router.post("/admin/import", requireAdmin, (req, res) => {
        res.json({ ok: true, result: admin.importData(actorOf(req), req.body) });
    });

    // Pop-up announcements: admins send them, everyone sees them.
    router.post("/admin/announcements", requireAdmin, (req, res) => {
        res.status(201).json(admin.announce(actorOf(req), req.body?.message));
    });

    // Do the Thing: the runner crosses every open Fbay screen.
    router.post("/admin/run", requireAdmin, (req, res) => {
        res.json(admin.doTheThing(actorOf(req)));
    });

    router.post("/secret-code", codeLimiter, (req, res) => {
        const result = codeHunt.attempt(req.body?.code, actorOf(req)?.id ?? null);
        // The first right code turns every open Fbay screen black.
        if (result.first) bus.emit("market", { type: "blackout" });
        res.json(result.done ? { ...result, message: DEED_DONE } : result);
    });

    // The hidden spot between Home and Shop: clicking it shows the code (until it's been found).
    router.get("/secret-code/where", (req, res) => {
        res.set("Cache-Control", "no-store");
        res.json(codeHunt.found() ? { done: true, message: DEED_DONE } : { code: hiddenCode() });
    });

    router.get("/announcements", (req, res) => {
        res.json({ announcements: admin.recentAnnouncements() });
    });

    // Ads: people make them, admins approve them, owners pay to run them, pages show them.
    router.get("/ads/mine", requireUser, (req, res) => {
        res.json({ ads: ads.mine(actorOf(req).id) });
    });

    router.post("/ads/picture", requireUser, (req, res) => {
        res.status(201).json({ url: uploads.save(actorOf(req).id, req.body?.image) });
    });

    router.post(
        "/ads",
        requireUser,
        h(async (req, res) => {
            res.status(201).json(await ads.create(actorOf(req), req.body || {}, req.body?.pin));
        })
    );

    router.post(
        "/ads/:id(\\d+)/pay",
        requireUser,
        h(async (req, res) => {
            res.json(await ads.pay(actorOf(req), req.params.id, req.body?.pin));
        })
    );

    router.post("/ads/:id(\\d+)/cancel", requireUser, (req, res) => {
        res.json(ads.cancel(actorOf(req), req.params.id));
    });

    router.get("/ads/serve", (req, res) => {
        res.set("Cache-Control", "no-store");
        const slots = String(req.query.slots || "").split(",").slice(0, 3);
        res.json({ ads: ads.serve(slots, `${req.ip}|${actorOf(req)?.id ?? ""}`) });
    });

    router.get("/ads/:id(\\d+)/click", (req, res) => {
        try {
            res.redirect(302, ads.click(req.params.id));
        } catch {
            res.redirect(302, "/");
        }
    });

    router.get("/admin/ads", requireAdmin, (req, res) => {
        res.json(ads.list({ status: req.query.status }));
    });

    router.post("/admin/ads/:id(\\d+)/approve", requireAdmin, (req, res) => {
        res.json(ads.approve(actorOf(req), req.params.id));
    });

    router.post(
        "/admin/ads/:id(\\d+)/decline",
        requireAdmin,
        h(async (req, res) => {
            res.json(await ads.decline(actorOf(req), req.params.id, req.body?.reason, req.body?.pin));
        })
    );

    router.post("/admin/ads/:id(\\d+)/stop", requireAdmin, (req, res) => {
        res.json(ads.stop(actorOf(req), req.params.id, req.body?.reason));
    });

    router.get("/admin/overview", requireAdmin, (req, res) => {
        res.json(admin.overview());
    });

    // The code hunt, for the admin panel's Backup & Restore tab: where it stands, and a restart
    // (a new round for everyone).
    const huntStatus = () => {
        const hunt = codeHunt.status();
        if (hunt.found?.by) hunt.found.byName = market.userName(hunt.found.by);
        return hunt;
    };

    router.get("/admin/code-hunt", requireAdmin, (req, res) => {
        res.json(huntStatus());
    });

    router.post("/admin/code-hunt/restart", requireAdmin, (req, res) => {
        const round = codeHunt.restart();
        admin.log(actorOf(req), "restart_hunt", { detail: `Round ${round}` });
        bus.emit("market", { type: "hunt-restart", round });
        res.json(huntStatus());
    });

    router.get("/admin/listings", requireAdmin, (req, res) => {
        res.json(admin.listings(req.query));
    });

    router.get("/admin/users", requireAdmin, (req, res) => {
        res.json(admin.users(req.query));
    });

    router.post("/admin/pool/contribute", requireAdmin, h(async (req, res) => {
        res.json({ ok: true, ...(await admin.addToPool(actorOf(req), req.body || {})) });
    }));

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

    router.get("/admin/refund-requests", requireAdmin, (req, res) => {
        res.json(admin.refundRequests({ status: req.query.status }));
    });

    router.post("/admin/refund-requests/:id/decline", requireAdmin, (req, res) => {
        res.json(admin.declineRefund(actorOf(req), req.params.id, req.body?.response));
    });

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
        const showMessage = status < 500 || err.name === "FormbarError" || err.expose === true;
        if (!showMessage) console.error(err);
        res.status(status).json({ error: showMessage ? err.message : "Something went wrong on Fbay.", ...(err.signedOut ? { signedOut: true } : {}) });
    });

    return router;
}

module.exports = { createApiRouter };
