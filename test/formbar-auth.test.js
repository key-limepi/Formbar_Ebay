const test = require("node:test");
const assert = require("node:assert/strict");
const { FormbarClient } = require("../lib/formbar");

function response(data) {
    return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ success: true, data }),
    };
}

test("OAuth code exchange uses the RC API and keeps the token response server-side", async () => {
    const client = new FormbarClient({ baseUrl: "https://formbarapi.yorktechapps.com" });
    const originalFetch = global.fetch;
    let captured;
    global.fetch = async (url, options) => {
        captured = { url, options, body: new URLSearchParams(options.body) };
        return response({ access_token: "access-secret", refresh_token: "refresh-secret" });
    };

    try {
        const auth = await client.exchangeAuthorizationCode({
            code: "one-time-code",
            redirectUri: "https://fbay.example.com/api/auth/formbar/callback",
            clientId: "registered-app-id",
            clientSecret: "registered-app-secret",
            codeVerifier: "pkce-verifier",
        });
        assert.equal(captured.url, "https://formbarapi.yorktechapps.com/api/v1/oauth/token");
        assert.equal(captured.options.method, "POST");
        assert.equal(captured.options.headers["Content-Type"], "application/x-www-form-urlencoded");
        assert.equal(captured.body.get("grant_type"), "authorization_code");
        assert.equal(captured.body.get("code"), "one-time-code");
        assert.equal(captured.body.get("redirect_uri"), "https://fbay.example.com/api/auth/formbar/callback");
        assert.equal(captured.body.get("code_verifier"), "pkce-verifier");
        assert.equal(captured.body.get("client_secret"), "registered-app-secret");
        assert.deepEqual(auth, {
            accessToken: "access-secret",
            refreshToken: "refresh-secret",
            oauthClientId: "registered-app-id",
            oauthClientSecret: "registered-app-secret",
        });
    } finally {
        global.fetch = originalFetch;
    }
});

test("OAuth sessions refresh through the OAuth token endpoint", async () => {
    const client = new FormbarClient({ baseUrl: "https://formbarapi.yorktechapps.com" });
    const originalFetch = global.fetch;
    let captured;
    global.fetch = async (url, options) => {
        captured = { url, options, body: new URLSearchParams(options.body) };
        return response({ access_token: "new-access", refresh_token: "new-refresh" });
    };
    const auth = {
        accessToken: "expired-access",
        refreshToken: "old-refresh",
        oauthClientId: "app-id",
        oauthClientSecret: "app-secret",
    };
    try {
        await client.refresh(auth);
        assert.equal(captured.url, "https://formbarapi.yorktechapps.com/api/v1/oauth/token");
        assert.equal(captured.body.get("grant_type"), "refresh_token");
        assert.equal(captured.body.get("refresh_token"), "old-refresh");
        assert.equal(auth.accessToken, "new-access");
        assert.equal(auth.refreshToken, "new-refresh");
    } finally {
        global.fetch = originalFetch;
    }
});

test("pool contribution uses an authenticated typed pool recipient", async () => {
    const client = new FormbarClient({ baseUrl: "https://formbarapi.yorktechapps.com" });
    const originalFetch = global.fetch;
    let captured;
    global.fetch = async (url, options) => {
        captured = { url, options, body: JSON.parse(options.body) };
        return response({ exchangeId: 456 });
    };

    try {
        const tokenPayload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url");
        const auth = { accessToken: `header.${tokenPayload}.signature`, refreshToken: "refresh" };
        const exchangeId = await client.transferToPool({
            auth,
            fromId: 101,
            pin: "1234",
            poolId: 77,
            amount: 25,
            reason: "Fbay admin contribution to pool #77",
        });
        assert.equal(captured.url, "https://formbarapi.yorktechapps.com/api/v1/exchanges");
        assert.equal(captured.options.method, "POST");
        assert.equal(captured.options.headers.Authorization, `Bearer ${auth.accessToken}`);
        assert.deepEqual(captured.body.from, { id: 101, type: "user", pin: "1234", offer: { 0: 25 } });
        assert.deepEqual(captured.body.to, { id: 77, type: "pool", request: {} });
        assert.equal(exchangeId, 456);
    } finally {
        global.fetch = originalFetch;
    }
});

test("a sign-in without a refresh token runs out instead of trying to refresh", async () => {
    const client = new FormbarClient({ baseUrl: "https://formbarapi.yorktechapps.com" });
    const originalFetch = global.fetch;
    let called = false;
    global.fetch = async () => {
        called = true;
        return response({});
    };
    try {
        await assert.rejects(client.refresh({ accessToken: "expired", refreshToken: null }), (err) => err.status === 401 && err.signedOut === true);
        assert.equal(called, false, "no refresh request is sent");
    } finally {
        global.fetch = originalFetch;
    }
});
