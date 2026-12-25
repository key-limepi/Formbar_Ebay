const crypto = require("node:crypto");
const express = require("express");
const { bus } = require("./events");
const { Gifs } = require("./gifs");
const { CATEGORIES, PROMOTE_POGS_PER_IMPRESSION, PROMOTE_MAX_IMPRESSIONS, LISTING_TAGS, MAX_SELLER_TAGS, AUTO_REDUCE_DAYS, MAX_ALLOWED_VIEWERS } = require("./market");
const { getAdminSummary, listActivity, recordActivity } = require("./admin");
const appConfig = require("../config");
const { designCatalog } = require("./designs");
const { TokenStore } = require("./persist");
const { parseCodeHashes, hiddenCode, CodeHunt, DEED_DONE } = require("./secret-code");
const { ColorShop } = require("./colors");
const { Formhire } = require("./formhire");
const { Appeals } = require("./appeals");
const { Moderation, REPORT_REASONS } = require("./moderation");
const { AD_SLOTS, POGS_PER_IMPRESSION, MAX_IMPRESSIONS } = require("./ads");

/**
 * Build the /api router.
 * @param {Object} deps
 * @param {import("./market").Market} deps.market
 * @param {import("./formbar").FormbarClient} deps.formbar
 * @param {import("./admin").Admin} deps.admin
 * @param {import("./stock").StockPhotos} deps.stock
 * @param {import("./ads").Ads} deps.ads
 * @param {import("./uploads").Uploads} deps.uploads
 * @param {import("./colors").ColorShop} [deps.colorShop]
 * @param {import("./formhire").Formhire} [deps.formhire]
 * @param {import("./moderation").Moderation} [deps.moderation]
 * @returns {import("express").Router}
 */
function createApiRouter({ market, formbar, admin, stock, ads, uploads, gifs = new Gifs({ db: market.db }), colorShop = new ColorShop({ market, formbar, prices: appConfig.colorShop }), moderation = new Moderation({ market, admin }), formhire = new Formhire({ market, formbar, moderation }), appeals = new Appeals({ market, admin }) }) {
    const router = express.Router();

    // Only Fbay's own pages may use the API. Browsers say where a request came from in
    // Sec-Fetch-Site, so a form or script on another site (even another subdomain of the same
    // school site) can't ban someone through an admin's cookie, accept offers, or burn ad and
    // promoted-listing impressions by embedding API URLs. Plain link clicks (the Formbar sign-in
    // coming back, an ad link) are top-level GET navigations and still work.
    router.use((req, res, next) => {
        const site = req.get("sec-fetch-site");
        if (site !== "cross-site" && site !== "same-site") return next();
        const navigation = req.method === "GET" && req.get("sec-fetch-mode") === "navigate";
        if (navigation) return next();
        res.status(403).json({ error: "This request has to come from an Fbay page." });
    });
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

    // The text filter (lib/moderation.js) on everything anyone writes, on Fbay and Formhire alike:
    // listing names and descriptions, tags, offers, feedback, ads, Formhire services, tiers, orders,
    // messages, deliveries, reviews, requests and entries. It runs on every request that sends
    // text, before any route sees it, so no page or form can skip it, and a script calling the API
    // directly is checked the same as the site. Only a few things that never get shown to other
    // people are left out (PINs, pictures, backups, and what someone tells the admins in a report).
    const UNFILTERED_PATHS = /^\/(admin\/import|admin\/run|secret-code|logout|users\/\d+\/report|admin\/users\/\d+\/.*|admin\/reports\/.*)$/;
    const UNFILTERED_FIELDS = new Set(["pin", "image", "picture", "data", "dataUrl", "file", "files"]);
    const textsIn = (value, key = "", out = [], depth = 0) => {
        if (depth > 6 || out.length > 200 || UNFILTERED_FIELDS.has(key)) return out;
        if (typeof value === "string") {
            if (value.trim() && !value.startsWith("data:")) out.push(value);
        } else if (Array.isArray(value)) {
            for (const v of value) textsIn(v, key, out, depth + 1);
        } else if (value && typeof value === "object") {
            for (const [k, v] of Object.entries(value)) textsIn(v, k, out, depth + 1);
        }
        return out;
    };
    const placeOf = (path) => {
        const site = path.startsWith("/formhire") ? "Formhire" : "Fbay";
        const what = path.replace(/^\/formhire/, "").replace(/\/(\d+)/g, " #$1").replace(/\//g, " ").replace(/-/g, " ").trim();
        return `${site} ${what}`;
    };
    router.use(h(async (req, res, next) => {
        if (req.method === "GET" || req.method === "HEAD" || UNFILTERED_PATHS.test(req.path)) return next();
        const texts = textsIn(req.body);
        if (!texts.length) return next();
        const actor = actorOf(req);
        if (!actor) return next(); // signing in is checked by the route itself
        // Everything this request writes, each on its own and all together, so a word split across
        // two boxes ("fu" in the title, "ck" in the description) is caught too.
        // Links and picture IDs ("gif:0123456789", "https://tenor.com/view/cat-1234567890") are only
        // checked for bad words: their long numbers aren't phone numbers.
        const isLinkOrId = (t) => /^\S+$/.test(t.trim()) && /[:/]/.test(t);
        const words = texts.filter((t) => !/^[\d\s.,:-]*$/.test(t) && !isLinkOrId(t));
        await moderation.screen(actor, texts.filter((t) => !isLinkOrId(t)), placeOf(req.path), { together: words, links: texts.filter(isLinkOrId), recent: true });
        next();
    }));

    /** @param {{reason: string, expiresAt: string|null, untilPaid?: boolean}} ban @param {string} [site] */
    const bannedMessage = (ban, site = "Fbay") => {
        let ends = "";
        if (ban.untilPaid && site === "Fbay") ends = " Pay for what you won within a week of the ban and it lifts by itself. After that, only an accepted appeal lifts it.";
        else if (ban.untilPaid) ends = " Your ban lasts until you pay what you owe. It lifts by itself as soon as you pay, or if your appeal is accepted.";
        else if (!ban.expiresAt) ends = " Your ban lasts until your appeal is accepted or an admin lifts it.";
        else if (ban.expiresAt) {
            const hours = Math.max(1, Math.ceil((new Date(ban.expiresAt).getTime() - Date.now()) / 3600000));
            const days = Math.round(hours / 24);
            ends = ` Your ban ends in ${hours === 1 ? "about an hour" : hours > 48 ? `about ${days} days` : `about ${hours} hours`}.`;
        }
        const reason = ban.reason ? ` Reason: ${ban.reason}${/[.!?]$/.test(ban.reason) ? "" : "."}` : "";
        return `You are banned from ${site}.${reason}${ends}`;
    };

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
        let next = String(value || "#/");
        // The React preview lives at /next/, and signing in from it goes back to it.
        const preview = next.startsWith("next/#/") ? "next/" : "";
        next = next.slice(preview.length);
        return preview + (next.startsWith("#/") && !next.startsWith("#//") && !next.includes("\\") ? next.slice(0, 300) : "#/");
    };

    function loginError(res, message) {
        const params = new URLSearchParams({ error: String(message || "Formbar sign-in was not completed.").slice(0, 300) });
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
        { method: "POST", path: /^\/listings\/(\d+)\/tags$/, action: "listing.tags_changed", summary: () => "Changed a listing's tags", listing: 1 },
        { method: "POST", path: /^\/listings\/(\d+)\/promote$/, action: "listing.promoted", summary: () => "Promoted a listing", listing: 1 },
        { method: "POST", path: /^\/listings\/(\d+)\/discount$/, action: "listing.discount_changed", summary: () => "Changed a listing discount", listing: 1 },
        { method: "POST", path: /^\/listings\/(\d+)\/price$/, action: "listing.price_changed", summary: () => "Changed a listing price", listing: 1 },
        { method: "POST", path: /^\/listings\/(\d+)\/auto-reduce$/, action: "listing.auto_reduce_changed", summary: () => "Changed a listing's Auto Price Drop", listing: 1 },
        { method: "POST", path: /^\/listings\/(\d+)\/remind$/, action: "listing.buyer_reminded", summary: () => "Reminded a buyer to pay", listing: 1 },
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
            tags: LISTING_TAGS,
            maxSellerTags: MAX_SELLER_TAGS,
            autoReduceDays: AUTO_REDUCE_DAYS,
            maxAllowedViewers: MAX_ALLOWED_VIEWERS,
            promote: { pogsPerImpression: PROMOTE_POGS_PER_IMPRESSION, maxImpressions: PROMOTE_MAX_IMPRESSIONS },
            ads: { slots: AD_SLOTS, pogsPerImpression: POGS_PER_IMPRESSION, maxImpressions: MAX_IMPRESSIONS },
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
        if (ban) {
            // Signing in proved who they are, so they can appeal the ban from the sign-in page for a while.
            // A shill bidder can also pay for what they won from there, which needs their Formbar sign-in.
            const authId = admin.shillOwed(me.id).length ? crypto.randomBytes(24).toString("hex") : null;
            if (authId) tokenStore.set(authId, { ...auth });
            req.session.appealAs = { id: me.id, displayName: me.displayName, at: Date.now(), authId };
            const params = new URLSearchParams({ error: bannedMessage(ban).slice(0, 300), appeal: "fbay" });
            return res.redirect(302, `/#/login?${params.toString()}`);
        }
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
            // Earn anything newly reached (sends its notification) before the notifications are read.
            colorShop.achievements.check(me.id);
            res.json({
                user: { id: me.id, displayName: me.displayName, avatar: market.userAvatar(me.id), admin: admin.isAdmin(me.id), owner: admin.isOwner(me.id), rulesAgreed: market.hasAgreedToRules(me.id) },
                digipogs: me.digipogs,
                cartCount: market.cartCount(actor),
                colors: colorShop.wearing(me.id),
                formhireColors: colorShop.wearing(me.id, "formhire"),
                ...market.notifications(actor),
            });
        })
    );

    router.post("/me/rules", requireUser, (req, res) => {
        res.json(market.agreeToRules(actorOf(req)));
    });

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

    // The checkout page's order summary, with an optional promo code. Charges nothing.
    router.post("/checkout/quote", requireUser, (req, res) => {
        const body = req.body || {};
        res.json(market.quote(actorOf(req), { mode: body.mode, listingId: body.listingId, promoCode: body.promoCode }));
    });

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

    // A GIF for a listing, from a pasted Tenor or GIPHY link (Tenor's search API no longer exists).
    router.post("/gifs", requireUser, photoSearchLimiter, (req, res) => {
        res.status(201).json(gifs.add(req.body?.url));
    });

    // Symbols and colours for listing pictures and profile pictures.
    router.get("/designs", (req, res) => {
        res.set("Cache-Control", "public, max-age=3600").json(designCatalog());
    });

    // Set (or, with design null, remove) the signed-in user's profile picture: a symbol-and-color
    // design ID, a stock photo ID from a photo search, or a GIF ID from POST /gifs.
    router.post("/me/avatar", requireUser, (req, res) => {
        const picture = req.body?.design ?? null;
        const avatar = market.setAvatar(actorOf(req).id, picture === null ? null : String(picture));
        if (picture !== null) stock.reportUsed([String(picture)]);
        res.json({ avatar });
    });

    router.get("/listings", (req, res) => {
        const viewerId = actorOf(req)?.id;
        res.json(market.browse(req.query, viewerId, { viewer: `${req.ip}|${viewerId ?? ""}` }));
    });

    // The Sell page's price check: what the item (and its category) recently sold for.
    router.get("/price-check", (req, res) => {
        res.json(market.priceCheck(req.query.itemId, String(req.query.category ?? "")));
    });

    router.get("/listings/:id", (req, res) => {
        const viewerId = actorOf(req)?.id;
        // Admins can open private listings too, to moderate them.
        const listing = market.detail(req.params.id, viewerId, { countView: req.query.view === "1", admin: viewerId != null && admin.isAdmin(viewerId), viewer: `${req.ip}|${viewerId ?? ""}` });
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
            res.json(await market.buyNow(actorOf(req), req.params.id, req.body?.pin, req.body?.promoCode, req.body?.expectedPrice));
        })
    );

    router.post(
        "/listings/:id/pay",
        requireUser,
        h(async (req, res) => {
            res.json(await market.pay(actorOf(req), req.params.id, req.body?.pin, req.body?.promoCode));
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

    router.post(
        "/listings/:id/price",
        requireUser,
        h(async (req, res) => {
            res.json(await market.setPrice(actorOf(req), req.params.id, req.body?.price));
        })
    );

    router.post(
        "/listings/:id/auto-reduce",
        requireUser,
        h(async (req, res) => {
            res.json(await market.setAutoReduce(actorOf(req), req.params.id, req.body?.off ? null : req.body || {}));
        })
    );

    router.post(
        "/listings/:id/remind",
        requireUser,
        h(async (req, res) => {
            res.json(market.remindBuyer(actorOf(req), req.params.id));
        })
    );

    router.post(
        "/listings/:id/promote",
        requireUser,
        h(async (req, res) => {
            res.json(await market.promote(actorOf(req), req.params.id, req.body?.impressions, req.body?.pin));
        })
    );

    router.post("/listings/:id/tags", requireUser, (req, res) => {
        const actor = actorOf(req);
        const asAdmin = admin.isAdmin(actor.id);
        const listing = market.setTags(actor, req.params.id, req.body?.tags, { admin: asAdmin });
        if (asAdmin && listing.seller.id !== actor.id) {
            admin.log(actor, "tag_listing", { targetUserId: listing.seller.id, listingId: listing.id, detail: listing.tags.join(", ") || "no tags" });
        }
        res.json(listing);
    });

    router.post("/listings/:id/watch", requireUser, (req, res) => {
        res.json(market.setWatch(actorOf(req), req.params.id, Boolean(req.body?.on)));
    });

    router.post("/listings/:id/feedback", requireUser, (req, res) => {
        market.leaveFeedback(actorOf(req), req.params.id, req.body?.rating, req.body?.comment);
        res.json({ ok: true });
    });

    router.get("/users/:id", (req, res) => {
        // With the colors they show off (their Color Shop collection).
        res.json({ ...market.profile(req.params.id), colors: colorShop.showcase(req.params.id, "fbay") });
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

    // The scrolling banner across the top of every page: admins put it up for a set time.
    router.get("/banner", (req, res) => {
        res.set("Cache-Control", "no-store");
        res.json({ banner: admin.currentBanner() });
    });

    router.post("/admin/banner", requireAdmin, (req, res) => {
        res.status(201).json({ banner: admin.postBanner(actorOf(req), req.body?.message, req.body?.minutes) });
    });

    router.post("/admin/banner/end", requireAdmin, (req, res) => {
        res.json(admin.endBanner(actorOf(req)));
    });

    // The Color Shops: colors for the mascot and the accent color. Fbay's and Formhire's (?site=formhire)
    // each have their own colors on, but a color bought in one is owned in both.
    router.get("/colors", (req, res) => {
        res.set("Cache-Control", "no-store");
        res.json(colorShop.catalog(actorOf(req)?.id ?? null, req.query.site));
    });

    router.post(
        "/colors/:kind(mascot|accent)/:id([a-z]+)/buy",
        requireUser,
        h(async (req, res) => {
            res.json(await colorShop.buy(actorOf(req), req.params.kind, req.params.id, req.body?.pin, req.query.site, req.body?.hue));
        })
    );

    // Color wheel hues saved to come back to.
    router.post("/colors/:kind(mascot|accent)/saved", requireUser, (req, res) => {
        res.json(colorShop.saveHue(actorOf(req).id, req.params.kind, req.body?.hue, req.query.site));
    });
    router.delete("/colors/:kind(mascot|accent)/saved/:hue(\\d+)", requireUser, (req, res) => {
        res.json(colorShop.forgetHue(actorOf(req).id, req.params.kind, req.params.hue, req.query.site));
    });

    // Every achievement with this person's progress, and the color each one unlocks.
    router.get("/achievements", requireUser, (req, res) => {
        res.set("Cache-Control", "no-store");
        res.json({ achievements: colorShop.achievements.list(actorOf(req).id) });
    });

    router.post("/colors/:kind(mascot|accent)/:id([a-z]+)/wear", requireUser, (req, res) => {
        res.json(colorShop.wear(actorOf(req).id, req.params.kind, req.params.id, req.query.site, req.body?.hue));
    });

    // Formhire: Fbay's services marketplace (see lib/formhire.js).
    // Someone banned from Formhire can't use it, the same as an Fbay ban, except to pay what they
    // owe (approve and pay delivered work, or pick a winner on their request).
    const FORMHIRE_WHILE_BANNED = /^\/(orders\/\d+\/(approve|review)|requests\/\d+\/pick)$/;
    router.use("/formhire", (req, res, next) => {
        if (req.method === "GET" || FORMHIRE_WHILE_BANNED.test(req.path)) return next();
        const actor = actorOf(req);
        const ban = actor && admin.formhireBanOf(actor.id);
        if (!ban) return next();
        res.status(403).json({ error: bannedMessage(ban, "Formhire"), formhireBanned: true });
    });

    // Ban appeals (see lib/appeals.js). Someone banned from Fbay is signed out, so for them the
    // sign-in they just did stands in for 30 minutes.
    const APPEAL_SIGN_IN_MS = 30 * 60 * 1000;
    const appealer = (req, site) => {
        const actor = actorOf(req);
        if (actor) return actor;
        const as = req.session?.appealAs;
        if (site === "fbay" && as && Date.now() - as.at < APPEAL_SIGN_IN_MS) return { id: as.id, displayName: as.displayName };
        return null;
    };
    router.get("/appeals/mine", (req, res) => {
        res.set("Cache-Control", "no-store");
        const site = req.query.site === "formhire" ? "formhire" : "fbay";
        const who = appealer(req, site);
        if (!who) return res.status(401).json({ error: "Sign in with Formbar again to appeal your ban." });
        const mine = appeals.mine(who.id, site);
        res.json(site === "fbay" && mine.ban?.untilPaid ? { ...mine, owed: admin.shillOwed(who.id) } : mine);
    });
    // A banned shill bidder pays for what they won (within a week of the ban), which lifts the ban.
    router.post("/appeals/pay/:id(\\d+)", h(async (req, res) => {
        const as = req.session?.appealAs;
        const auth = as?.authId && Date.now() - as.at < APPEAL_SIGN_IN_MS && tokenStore.get(as.authId);
        if (!auth) return res.status(401).json({ error: "Sign in with Formbar again to pay." });
        const id = Number(req.params.id);
        if (!admin.shillOwed(as.id).some((o) => o.id === id)) return res.status(400).json({ error: "There's nothing to pay on that listing." });
        await market.pay({ id: as.id, displayName: as.displayName, auth }, id, req.body?.pin);
        const lifted = admin.liftPaidBan(as.id);
        if (lifted || !admin.shillOwed(as.id).length) {
            tokenStore.delete(as.authId);
            delete req.session.appealAs;
        }
        res.json({ ok: true, lifted });
    }));
    router.post("/appeals", (req, res) => {
        const site = req.body?.site === "formhire" ? "formhire" : "fbay";
        const who = appealer(req, site);
        if (!who) return res.status(401).json({ error: "Sign in with Formbar again to appeal your ban." });
        res.status(201).json(appeals.create(who, site, req.body?.message));
    });
    /** The admin panel covers both sites: "fbay" or "formhire" narrows a list, anything else is both. */
    const siteFilter = (site) => (["fbay", "formhire"].includes(site) ? site : null);
    router.get("/admin/appeals", requireAdmin, (req, res) => {
        res.json(appeals.adminList(siteFilter(req.query.site), req.query.status === "all" ? "all" : "open"));
    });
    router.post("/admin/appeals/:id(\\d+)/:action(accept|decline)", requireAdmin, (req, res) => {
        res.json(appeals.decide(actorOf(req), req.params.id, req.params.action === "accept", req.body?.note));
    });

    router.get("/formhire/me/ban", requireUser, (req, res) => {
        res.set("Cache-Control", "no-store");
        const id = actorOf(req).id;
        const ban = admin.formhireBanOf(id);
        res.json({ ban: ban && { ...ban, message: bannedMessage(ban, "Formhire") }, owed: ban ? formhire.owedBy(id) : [] });
    });

    router.get("/formhire/gigs", (req, res) => {
        res.json(formhire.browse({ q: req.query.q, category: req.query.category, sort: req.query.sort, maxPrice: req.query.maxPrice, maxDays: req.query.maxDays }));
    });

    router.get("/formhire/gigs/:id(\\d+)", (req, res) => {
        res.json(formhire.detail(req.params.id, actorOf(req)?.id ?? null));
    });

    router.get("/formhire/users/:id(\\d+)", (req, res) => {
        const data = formhire.profile(req.params.id);
        res.json({ ...data, profile: { ...data.profile, colors: colorShop.showcase(req.params.id, "formhire") } });
    });

    router.get("/formhire/my-shares", requireUser, h(async (req, res) => {
        res.json({ shares: await formhire.myShares(actorOf(req)) });
    }));

    router.post("/formhire/gigs", requireUser, h(async (req, res) => {
        res.status(201).json({ gig: await formhire.createGig(actorOf(req), req.body || {}) });
    }));

    router.put("/formhire/gigs/:id(\\d+)", requireUser, h(async (req, res) => {
        res.json({ gig: await formhire.updateGig(actorOf(req), req.params.id, req.body || {}) });
    }));

    router.post("/formhire/gigs/:id(\\d+)/status", requireUser, (req, res) => {
        res.json(formhire.setGigStatus(actorOf(req), req.params.id, req.body?.status));
    });

    router.post(
        "/formhire/gigs/:id(\\d+)/order",
        requireUser,
        h(async (req, res) => {
            res.status(201).json({ order: await formhire.placeOrder(actorOf(req), req.params.id, req.body || {}) });
        })
    );

    // Formhire requests: tasks with a reward (see lib/formhire-requests.js).
    router.get("/formhire/requests", (req, res) => {
        res.json(formhire.requests.list({ q: req.query.q, category: req.query.category, sort: req.query.sort, status: req.query.status }, actorOf(req)?.id ?? null));
    });
    router.get("/formhire/requests/mine", requireUser, (req, res) => {
        res.json(formhire.requests.mine(actorOf(req)));
    });
    router.get("/formhire/requests/:id(\\d+)", (req, res) => {
        res.json(formhire.requests.detail(req.params.id, actorOf(req)?.id ?? null));
    });
    router.post("/formhire/requests", requireUser, h(async (req, res) => {
        res.status(201).json({ request: await formhire.requests.create(actorOf(req), req.body || {}) });
    }));
    router.post("/formhire/requests/:id(\\d+)/close", requireUser, (req, res) => {
        res.json(formhire.requests.close(actorOf(req), req.params.id));
    });
    router.post("/formhire/requests/:id(\\d+)/extend", requireUser, (req, res) => {
        res.json(formhire.requests.extend(actorOf(req), req.params.id, req.body || {}));
    });
    router.post("/formhire/requests/:id(\\d+)/entry",requireUser, h(async (req, res) => {
        res.json(await formhire.requests.enter(actorOf(req), req.params.id, req.body || {}));
    }));
    router.post("/formhire/requests/:id(\\d+)/withdraw", requireUser, (req, res) => {
        res.json(formhire.requests.withdraw(actorOf(req), req.params.id));
    });
    router.post("/formhire/requests/:id(\\d+)/pick", requireUser, h(async (req, res) => {
        res.json(await formhire.requests.pick(actorOf(req), req.params.id, req.body || {}));
    }));

    // Pictures of finished work (see lib/formhire-files.js). The body is the picture itself.
    const MAX_FILE_BYTES = 10 * 1024 * 1024;
    router.post(
        "/formhire/files",
        requireUser,
        (req, res, next) => (Number(req.get("content-length")) > MAX_FILE_BYTES ? res.status(413).json({ error: "That picture is too big (10 MB at most)." }) : next()),
        express.raw({ type: () => true, limit: MAX_FILE_BYTES }),
        h(async (req, res) => {
            const actor = actorOf(req);
            const name = String(req.query.name || "").slice(0, 200);
            // The name is shown to the other person, so it's checked for bad words (not for phone
            // numbers, since cameras name photos after the date).
            await moderation.screen(actor, [], "Formhire picture name", { links: [name.replace(/[._-]+/g, " ")] });
            res.status(201).json({ file: formhire.files.save(actor.id, req.body, name) });
        })
    );
    router.get("/formhire/files/:id([a-f0-9]{32})", (req, res) => {
        const actor = actorOf(req);
        const file = formhire.files.open(req.params.id, actor?.id ?? null, Boolean(actor && admin.isAdmin(actor.id)));
        res.set({ "Cache-Control": "private, no-cache", "Content-Type": file.mime, "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox" });
        if (req.query.download) res.attachment(file.name).type(file.mime);
        res.sendFile(file.path);
    });

    router.get("/formhire/orders", requireUser, (req, res) => {
        res.set("Cache-Control", "no-store");
        res.json(formhire.myOrders(actorOf(req)));
    });

    router.get("/formhire/orders/:id(\\d+)", requireUser, (req, res) => {
        res.set("Cache-Control", "no-store");
        res.json({ order: formhire.order(actorOf(req), req.params.id) });
    });

    router.post("/formhire/orders/:id(\\d+)/:action(accept|decline)", requireUser, h(async (req, res) => {
        const order = req.params.action === "decline" ? await formhire.decline(actorOf(req), req.params.id, req.body?.reason) : formhire.respond(actorOf(req), req.params.id, "accept");
        res.json({ order });
    }));

    router.post("/formhire/orders/:id(\\d+)/cancel", requireUser, (req, res) => {
        res.json({ order: formhire.cancel(actorOf(req), req.params.id) });
    });

    router.post("/formhire/orders/:id(\\d+)/message", requireUser, h(async (req, res) => {
        res.json({ order: await formhire.message(actorOf(req), req.params.id, req.body?.text) });
    }));

    router.post("/formhire/orders/:id(\\d+)/deliver", requireUser, h(async (req, res) => {
        res.json({ order: await formhire.deliver(actorOf(req), req.params.id, req.body || {}) });
    }));

    router.post("/formhire/orders/:id(\\d+)/changes", requireUser, h(async (req, res) => {
        res.json({ order: await formhire.askForChanges(actorOf(req), req.params.id, req.body?.text) });
    }));

    router.post(
        "/formhire/orders/:id(\\d+)/approve",
        requireUser,
        h(async (req, res) => {
            res.json({ order: await formhire.approve(actorOf(req), req.params.id, req.body || {}) });
        })
    );

    router.post("/formhire/orders/:id(\\d+)/review", requireUser, h(async (req, res) => {
        res.json({ order: await formhire.review(actorOf(req), req.params.id, req.body || {}) });
    }));

    router.post("/formhire/orders/:id(\\d+)/unpaid", requireUser, (req, res) => {
        res.json({ order: formhire.reportUnpaid(actorOf(req), req.params.id) });
    });

    // Reporting people to the admins, and what the message filter caught (see lib/moderation.js).
    router.get("/reports/reasons", (req, res) => {
        res.json({ reasons: REPORT_REASONS });
    });

    router.post("/users/:id(\\d+)/report", requireUser, (req, res) => {
        res.status(201).json(moderation.report(actorOf(req), req.params.id, req.body || {}));
    });

    router.get("/admin/reports", requireAdmin, (req, res) => {
        res.set("Cache-Control", "no-store");
        res.json(moderation.adminList(req.query.status === "all" ? "all" : "open", siteFilter(req.query.site)));
    });

    router.post("/admin/reports/:id(\\d+)/close", requireAdmin, (req, res) => {
        res.json(moderation.resolve(actorOf(req), req.params.id));
    });

    // Ads: people make them, admins approve them, owners pay to run them, pages show them.
    router.get("/ads/mine", requireUser, (req, res) => {
        const me = actorOf(req).id;
        res.json({ ads: ads.mine(me), promotions: market.myPromotions(me) });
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
        res.json({ ads: ads.serve(slots, `${req.ip}|${actorOf(req)?.id ?? ""}`, actorOf(req)?.id) });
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

    router.post("/admin/ads/:id(\\d+)/decline", requireAdmin, (req, res) => {
        res.json(ads.decline(actorOf(req), req.params.id, req.body?.reason));
    });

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

    // The Formhire tabs of the admin panel: services, orders and requests (see Formhire.adminList).
    router.get("/admin/formhire", requireAdmin, (req, res) => {
        res.set("Cache-Control", "no-store");
        res.json(formhire.adminList(req.query));
    });

    router.get("/admin/formhire/files", requireAdmin, (req, res) => {
        res.set("Cache-Control", "no-store");
        res.json(formhire.files.adminList(req.query));
    });

    router.post("/admin/formhire/files/:id([a-f0-9]{32})/remove", requireAdmin, (req, res) => {
        formhire.adminRemoveFile(actorOf(req), req.params.id, req.body?.reason);
        res.json({ ok: true });
    });

    router.post("/admin/formhire/services/:id(\\d+)/remove", requireAdmin, (req, res) => {
        res.json({ service: formhire.adminRemoveService(actorOf(req), req.params.id, req.body?.reason) });
    });

    router.post("/admin/formhire/orders/:id(\\d+)/cancel", requireAdmin, (req, res) => {
        res.json({ order: formhire.adminCancelOrder(actorOf(req), req.params.id, req.body?.reason) });
    });

    router.post("/admin/formhire/requests/:id(\\d+)/close", requireAdmin, (req, res) => {
        res.json({ request: formhire.adminCloseRequest(actorOf(req), req.params.id, req.body?.reason) });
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

    // Admins by Formbar ID: owners (config.js adminFormbarIds) add and remove them.
    router.post("/admin/admins", requireAdmin, (req, res) => {
        res.status(201).json(admin.grantAdmin(actorOf(req), req.body?.id));
    });

    router.post("/admin/admins/:id(\\d+)/remove", requireAdmin, (req, res) => {
        res.json(admin.removeAdmin(actorOf(req), req.params.id));
    });

    router.post(
        "/admin/users/:id/ban",
        requireAdmin,
        h(async (req, res) => {
            res.json(await admin.ban(actorOf(req), req.params.id, req.body?.reason, req.body?.hours));
        })
    );

    router.post("/admin/users/:id/unban", requireAdmin, (req, res) => {
        admin.unban(actorOf(req), req.params.id);
        res.json({ ok: true });
    });

    router.post(
        "/admin/users/:id/formhire-ban",
        requireAdmin,
        h(async (req, res) => {
            res.json(await admin.banFromFormhire(actorOf(req), req.params.id, req.body?.reason, req.body?.hours));
        })
    );

    router.post("/admin/users/:id/formhire-unban", requireAdmin, (req, res) => {
        admin.unbanFromFormhire(actorOf(req), req.params.id);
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
