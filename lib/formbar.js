/**
 * Client for the Formbar RC REST API (/api/v1).
 *
 * Fbay talks to Formbar in two roles:
 *  - as the signed-in user, to read their profile and inventory and to make payments. Shoppers
 *    authenticate through Formbar RC's hosted login page and OAuth authorization-code flow. Fbay
 *    exchanges the code on the server, keeps only the returned tokens, and never receives the
 *    shopper's Formbar password. Every payment or send needs the user's PIN, passed straight
 *    through to Formbar and never stored.
 *  - as the Fbay escrow account, to deliver items out of escrow when a sale, auction or trade
 *    finishes. The server-side escrow account signs in with FBAY_ESCROW_EMAIL / FBAY_ESCROW_PASSWORD,
 *    or with FBAY_ESCROW_API_KEY if no email is set, and always needs FBAY_ESCROW_PIN.
 *
 * All transfers use POST /api/v1/exchanges with an empty `request`, which Formbar completes
 * immediately as a one-way transaction. Key "0" in an offer means digipogs; other keys are item IDs.
 *
 * Formbar RC takes a 10% tax on every digipog transfer (items are not taxed), so Fbay only ever
 * escrows items. Digipogs go straight from buyer to seller, once, when a deal is made.
 */

class FormbarError extends Error {
    /**
     * @param {string} message
     * @param {number} [status]
     */
    constructor(message, status = 502) {
        super(message);
        this.name = "FormbarError";
        this.status = status;
    }
}

/**
 * @typedef {Object} FormbarUser
 * @property {number} id
 * @property {string} displayName
 * @property {number} digipogs
 * @property {number} [permissions] - Formbar permission level (4 = teacher, 5 = manager).
 */

/**
 * @typedef {Object} InventoryItem
 * @property {number} id - Item registry ID.
 * @property {string} name
 * @property {string} description
 * @property {number} stack_size
 * @property {string} image_url
 * @property {number} quantity - Total quantity the user holds.
 */

/**
 * A signed-in user's Formbar tokens. One object per Fbay session, shared by all of that
 * session's requests so a refresh only happens once.
 * @typedef {Object} TokenAuth
 * @property {string} accessToken
 * @property {string} refreshToken
 * @property {Promise<void>} [refreshing] - In-flight refresh, if any.
 */

/**
 * How to authenticate a request: an API key string (escrow account) or a user's tokens.
 * @typedef {string|TokenAuth} Auth
 */

/**
 * Seconds until a JWT expires (negative if expired, Infinity if it has no exp).
 * @param {string} token
 * @returns {number}
 */
function secondsLeft(token) {
    try {
        const payload = JSON.parse(Buffer.from(String(token).split(".")[1], "base64url").toString("utf8"));
        return payload.exp ? payload.exp - Date.now() / 1000 : Infinity;
    } catch {
        return 0;
    }
}

const TOKEN_ERRORS = /invalid access token|not authenticated|jwt|token/i;

class FormbarClient {
    /**
     * @param {Object} opts
     * @param {string} opts.baseUrl - Formbar server URL, e.g. http://localhost:420
     * @param {string} [opts.escrowApiKey]
     * @param {string} [opts.escrowEmail] - Used instead of the API key when set.
     * @param {string} [opts.escrowPassword]
     * @param {string} opts.escrowPin
     */
    constructor({ baseUrl, escrowApiKey, escrowEmail, escrowPassword, escrowPin }) {
        this.baseUrl = String(baseUrl || "").replace(/\/+$/, "");
        this.escrowApiKey = escrowApiKey;
        this.escrowEmail = escrowEmail;
        this.escrowPassword = escrowPassword;
        this.escrowPin = escrowPin;
        /** @type {Auth|null} How Fbay signs in as the escrow account. */
        this.escrowAuth = null;
        /** @type {number|null} */
        this.escrowId = null;
        /** @type {string|null} */
        this.anonymousClientId = null;
    }

    /**
     * Resolve the escrow account's user ID. Must be called once before the server starts.
     * @returns {Promise<FormbarUser>}
     */
    async init() {
        if (!(this.escrowEmail && this.escrowPassword) && !this.escrowApiKey) {
            throw new Error("Set FBAY_ESCROW_EMAIL and FBAY_ESCROW_PASSWORD (or FBAY_ESCROW_API_KEY) in .env.");
        }
        if (!this.escrowPin) throw new Error("FBAY_ESCROW_PIN must be set in .env.");
        await this.signInEscrow();
        const escrow = await this.me(this.escrowAuth);
        this.escrowId = escrow.id;
        return escrow;
    }

    /**
     * Sign in as the escrow account: email and password when configured, otherwise the API key.
     * @returns {Promise<void>}
     */
    async signInEscrow() {
        this.escrowAuth = this.escrowEmail && this.escrowPassword ? await this.login(this.escrowEmail, this.escrowPassword) : this.escrowApiKey;
    }

    /**
     * Sign in the private Fbay escrow service account. Shopper sign-in uses RC OAuth above.
     * @param {string} email
     * @param {string} password
     * @returns {Promise<TokenAuth>}
     */
    async login(email, password) {
        const data = await this.send("POST", "/auth/login", {}, { email, password });
        if (!data?.accessToken || !data?.refreshToken) throw new FormbarError("Formbar did not return a login token.", 502);
        return { accessToken: data.accessToken, refreshToken: data.refreshToken };
    }

    /**
     * Exchange a Formbar RC OAuth authorization code for server-side API tokens.
     * The browser never receives the resulting tokens.
     * @param {{code: string, redirectUri: string, clientId: string, clientSecret: string, codeVerifier?: string}} input
     * @returns {Promise<TokenAuth>}
     */
    async exchangeAuthorizationCode({ code, redirectUri, clientId, clientSecret, codeVerifier }) {
        const data = await this.sendForm("POST", "/oauth/token", {
            grant_type: "authorization_code",
            code,
            redirect_uri: redirectUri,
            client_id: clientId,
            client_secret: clientSecret,
            ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
        });
        const accessToken = data?.accessToken || data?.access_token;
        const refreshToken = data?.refreshToken || data?.refresh_token;
        if (!accessToken || !refreshToken) throw new FormbarError("Formbar did not return OAuth access and refresh tokens.", 502);
        return { accessToken, refreshToken, oauthClientId: clientId, oauthClientSecret: clientSecret };
    }

    /**
     * Make a form-encoded OAuth token request. OAuth token endpoints use
     * application/x-www-form-urlencoded rather than the JSON format used by Formbar's REST API.
     * @param {string} method
     * @param {string} route - Path under /api/v1.
     * @param {Record<string, string>} params
     * @returns {Promise<any>}
     */
    async sendForm(method, route, params) {
        const doFetch = () => fetch(`${this.baseUrl}/api/v1${route}`, {
            method,
            headers: {
                ...(this.anonymousClientId ? { "X-Anonymous-Client-Id": this.anonymousClientId } : {}),
                Accept: "application/json",
                "Content-Type": "application/x-www-form-urlencoded",
            },
            body: new URLSearchParams(params).toString(),
        });
        let res;
        try {
            res = await doFetch();
            const clientId = res.headers.get("x-anonymous-client-id");
            if (clientId && clientId !== this.anonymousClientId) {
                this.anonymousClientId = clientId;
                if (res.status === 428) res = await doFetch();
            }
        } catch {
            throw new FormbarError(`Could not reach Formbar at ${this.baseUrl}.`, 502);
        }

        let json = null;
        try {
            json = await res.json();
        } catch {
            // Non-JSON responses are converted into a stable API error below.
        }
        if (!res.ok || !json || json.success === false || json.error) {
            const message = json?.error?.message || json?.error_description || json?.message || `Formbar returned HTTP ${res.status}.`;
            const status = res.status >= 400 && res.status < 500 ? res.status : 502;
            throw new FormbarError(message, status);
        }
        return json.data ?? json;
    }

    /**
     * Get a fresh access token. Formbar rotates the refresh token too.
     * @param {TokenAuth} auth - Updated in place.
     * @returns {Promise<void>}
     */
    async refresh(auth) {
        if (!auth.refreshToken) {
            // Sign-ins without a refresh token (Formbar's /oauth redirect) just run out.
            const expired = new FormbarError("Your Formbar sign-in has expired. Please sign in again.", 401);
            expired.signedOut = true;
            throw expired;
        }
        if (!auth.refreshing) {
            auth.refreshing = (async () => {
                try {
                    let data;
                    if (auth.oauthClientId && auth.oauthClientSecret) {
                        data = await this.sendForm("POST", "/oauth/token", {
                            grant_type: "refresh_token",
                            refresh_token: auth.refreshToken,
                            client_id: auth.oauthClientId,
                            client_secret: auth.oauthClientSecret,
                        });
                        auth.accessToken = data.accessToken || data.access_token;
                        auth.refreshToken = data.refreshToken || data.refresh_token || auth.refreshToken;
                    } else {
                        data = await this.send("POST", "/auth/refresh", {}, { token: auth.refreshToken });
                        auth.accessToken = data.accessToken;
                        if (data.refreshToken) auth.refreshToken = data.refreshToken;
                    }
                    if (!auth.accessToken) throw new Error("Formbar did not return a refreshed access token.");
                    auth.onChange?.();
                } catch (err) {
                    const expired = new FormbarError("Your Formbar sign-in has expired. Please sign in again.", 401);
                    expired.signedOut = true;
                    throw expired;
                } finally {
                    auth.refreshing = null;
                }
            })();
        }
        return auth.refreshing;
    }

    /**
     * Make an authenticated request against the Formbar API, refreshing user tokens as needed.
     * @param {string} method
     * @param {string} route - Path under /api/v1.
     * @param {Auth} auth
     * @param {Object} [body]
     * @returns {Promise<any>} The `data` field of Formbar's response.
     */
    async request(method, route, auth, body) {
        if (typeof auth === "string") return this.send(method, route, { api: auth }, body);
        if (!auth?.accessToken) throw new FormbarError("Please sign in first.", 401);

        if (secondsLeft(auth.accessToken) < 60) await this.refresh(auth);
        try {
            return await this.send(method, route, { Authorization: `Bearer ${auth.accessToken}` }, body);
        } catch (err) {
            // Retry once if the token itself was rejected (not, say, a wrong PIN, which is also a 401).
            if (err.status === 401 && TOKEN_ERRORS.test(err.message) && !/pin/i.test(err.message)) {
                await this.refresh(auth);
                return this.send(method, route, { Authorization: `Bearer ${auth.accessToken}` }, body);
            }
            throw err;
        }
    }

    /**
     * Low-level HTTP call.
     * @param {string} method
     * @param {string} route
     * @param {Record<string, string>} authHeaders
     * @param {Object} [body]
     * @returns {Promise<any>}
     */
    async send(method, route, authHeaders, body) {
        const doFetch = () =>
            fetch(`${this.baseUrl}/api/v1${route}`, {
                method,
                headers: {
                    ...authHeaders,
                    ...(this.anonymousClientId ? { "X-Anonymous-Client-Id": this.anonymousClientId } : {}),
                    Accept: "application/json",
                    ...(body ? { "Content-Type": "application/json" } : {}),
                },
                body: body ? JSON.stringify(body) : undefined,
            });
        let res;
        try {
            res = await doFetch();
            // Newer Formbar servers ask callers that are not signed in (e.g. /auth/login) for a client ID,
            // handed out in a response header. Remember it and retry once.
            const clientId = res.headers.get("x-anonymous-client-id");
            if (clientId && clientId !== this.anonymousClientId) {
                this.anonymousClientId = clientId;
                if (res.status === 428) res = await doFetch();
            }
        } catch (err) {
            throw new FormbarError(`Could not reach Formbar at ${this.baseUrl}.`, 502);
        }

        let json = null;
        try {
            json = await res.json();
        } catch {
            // Non-JSON response; handled below.
        }

        if (!res.ok || !json || json.success === false) {
            const message = json?.error?.message || json?.message || `Formbar returned HTTP ${res.status}.`;
            // Pass auth and validation failures through as 4xx so the UI can show them.
            const status = res.status >= 400 && res.status < 500 ? res.status : 502;
            throw new FormbarError(message, status);
        }
        return json.data;
    }

    /**
     * Get the signed-in user.
     * @param {Auth} auth
     * @returns {Promise<FormbarUser>}
     */
    async me(auth) {
        const data = await this.request("GET", "/user/me", auth);
        const id = Number(data.id);
        // /user/me can report a cached balance; /user/:id reads it fresh from the database.
        const digipogs = await this.balance(auth, id).catch(() => Number(data.digipogs) || 0);
        // Formbar permission levels: 0 banned, 1 guest, 2 student, 3 mod, 4 teacher, 5 manager.
        return { id, displayName: data.displayName || `User ${id}`, digipogs, permissions: Number(data.permissions) || 0 };
    }

    /**
     * Current digipog balance, read fresh.
     * @param {Auth} auth
     * @param {number} userId
     * @returns {Promise<number>}
     */
    async balance(auth, userId) {
        const data = await this.request("GET", `/user/${userId}`, auth);
        return Number(data.digipogs) || 0;
    }

    /**
     * Check a user's PIN without moving anything.
     * @param {Auth} auth
     * @param {number} userId
     * @param {string} pin
     * @returns {Promise<void>}
     */
    async verifyPin(auth, userId, pin) {
        await this.request("POST", `/user/${userId}/pin/verify`, auth, { pin: String(pin) });
    }

    /**
     * Get a user's public profile.
     * @param {Auth} auth - Any valid credential.
     * @param {number} userId
     * @returns {Promise<{id: number, displayName: string, permissions: number}>}
     */
    async getUser(auth, userId) {
        const data = await this.request("GET", `/user/${userId}`, auth);
        return { id: Number(data.id), displayName: data.displayName, permissions: Number(data.permissions) || 0 };
    }

    /**
     * Get a user's inventory. Only works for the signed-in user's own inventory.
     * @param {Auth} auth
     * @param {number} userId
     * @returns {Promise<InventoryItem[]>}
     */
    async inventory(auth, userId) {
        const data = await this.request("GET", `/user/${userId}/inventory`, auth);
        return (data || []).map((item) => ({
            id: Number(item.id),
            name: item.name,
            description: item.description || "",
            stack_size: item.stack_size,
            image_url: item.image_url || "",
            quantity: Number(item.quantity) || 0,
        }));
    }

    /**
     * Send items and/or digipogs as an immediate one-way exchange. Either side may be a user or a
     * Formbar digipog pool (pools only hold digipogs, never items).
     * @param {Object} opts
     * @param {Auth} opts.auth - Sender's credential (for a pool: a user allowed to manage it).
     * @param {number} opts.fromId - Sender's user or pool ID.
     * @param {string} opts.pin - Sender's PIN (the pool's PIN when sending from a pool).
     * @param {number} opts.toId - Recipient's user or pool ID.
     * @param {Record<string, number>} opts.offer - {"0": digipogs, "<itemId>": quantity}
     * @param {string} opts.reason - Shown in Formbar's transaction history.
     * @param {"user"|"pool"} [opts.fromType]
     * @param {"user"|"pool"} [opts.toType]
     * @returns {Promise<number>} Formbar exchange ID.
     */
    async transfer({ auth, fromId, pin, toId, offer, reason, fromType = "user", toType = "user" }) {
        const data = await this.request("POST", "/exchanges", auth, {
            from: { id: Number(fromId), type: fromType, pin: String(pin), offer },
            to: { id: Number(toId), type: toType, request: {} },
            reason,
        });
        return data?.exchangeId ?? null;
    }

    /**
     * Transfer a user's personal digipogs directly into a Formbar pool.
     * @param {{auth: Auth, fromId: number, pin: string, poolId: number, amount: number, reason: string}} input
     * @returns {Promise<number|null>}
     */
    async transferToPool({ auth, fromId, pin, poolId, amount, reason }) {
        const data = await this.request("POST", "/exchanges", auth, {
            from: { id: Number(fromId), type: "user", pin: String(pin), offer: { 0: Number(amount) } },
            to: { id: Number(poolId), type: "pool", request: {} },
            reason,
        });
        return data?.exchangeId ?? null;
    }

    /**
     * Send something from a user into Fbay escrow.
     * @param {Object} opts
     * @param {Auth} opts.auth
     * @param {number} opts.fromId
     * @param {string} opts.pin
     * @param {Record<string, number>} opts.offer
     * @param {string} opts.reason
     * @returns {Promise<number>}
     */
    async sendToEscrow({ auth, fromId, pin, offer, reason }) {
        return this.transfer({ auth, fromId, pin, toId: this.escrowId, offer, reason });
    }

    /**
     * Send something out of Fbay escrow to a user.
     * @param {number} toId
     * @param {Record<string, number>} offer
     * @param {string} reason
     * @returns {Promise<number>}
     */
    async sendFromEscrow(toId, offer, reason) {
        const send = () => this.transfer({ auth: this.escrowAuth, fromId: this.escrowId, pin: this.escrowPin, toId, offer, reason });
        try {
            return await send();
        } catch (err) {
            // The escrow's login tokens last 30 days; after that, sign in again and retry once.
            if (!err.signedOut || typeof this.escrowAuth === "string") throw err;
            await this.signInEscrow();
            return send();
        }
    }
}

module.exports = { FormbarClient, FormbarError };
