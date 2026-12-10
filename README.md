# Fbay

Fbay (Formbar-bay) is a marketplace for [Formbar](https://github.com/csmith1188/Formbar.js/tree/RC) inventory items, built against the Formbar **RC** branch API (`/api/v1`). It mixes eBay and Facebook Marketplace and looks like the Wii Shop Channel.

- **Buy It Now**: fixed price, optionally "or Best Offer".
- **Auctions**: starting bid, bid increment, optional Buy It Now, anti-sniping (bids in the last 30 seconds add 30 seconds).
- **Trades**: say what you want; people offer items from their inventory, digipogs, or both.
- **Offers**: buyers make offers, sellers accept or decline them, buyers can withdraw while they wait.
- **Photos**: up to 4 per listing, plus a profile picture. Pictures are shrunk in the browser, checked on the server (real JPEG, PNG or WebP only), kept in `data/uploads/`, and unused uploads are deleted after a day.
- **Extras**: watchlist, search, seller profiles with eBay-style feedback, notifications, live updates.
- **Settings**: light, dark or match-your-device theme; music and sound effects on/off with volume.

## How money and items move

Fbay uses a Formbar account of its own as **escrow**.

- **Items** are held in escrow. Listing an item moves it from the seller's Formbar inventory to escrow, and items offered in a trade go there too. When a deal finishes, Fbay delivers them. When a listing ends or an offer is declined, they go back. Deliveries retry until Formbar accepts them (see My Fbay > Deliveries).
- **Digipogs are never held by Fbay.** Formbar RC takes a 10% tax on every digipog transfer, so routing digipogs through escrow would lose money on every refund. Instead, bids and offers are only checked (PIN and balance) and cost nothing. The buyer pays once, when a deal is made: on Buy It Now, when they win an auction, or when the seller accepts their offer. Winners have `FBAY_PAYMENT_HOURS` to pay. After that, the seller can cancel the sale and the buyer gets an "unpaid" mark on their profile.
- **Sales tax**: every purchase sends `FBAY_TAX_PERCENT` (default 10%) of the price into Formbar digipog pool `poolId` in `config.js` (default **pool 77**). The seller gets the rest. Formbar's own 10% transfer tax still applies on top of each transfer.
- Every transfer needs the user's **Formbar PIN**, entered on the Wii-style keypad. Fbay passes it straight to Formbar and never stores it.

## Setup

Requires Node.js 22.13 or newer (Fbay uses the built-in `node:sqlite`). This project is configured for the **Formbar.js RC instance only**.

1. On the Formbar RC instance, create a normal account for **Fbay escrow** and set a PIN on it. Use this account for nothing else. In `.env`, give Fbay its email and password (`FBAY_ESCROW_EMAIL`, `FBAY_ESCROW_PASSWORD`) or its API key (`FBAY_ESCROW_API_KEY`), plus its PIN (`FBAY_ESCROW_PIN`). The escrow credentials are used only by the server.
2. Register Fbay as an OAuth application on the same Formbar RC instance. The redirect URI must exactly match the value of `FBAY_PUBLIC_URL` followed by `/api/auth/formbar/callback`. Do not include a trailing slash in `FBAY_PUBLIC_URL`. Formbar's RC HTTP API supports app registration and the OAuth authorization-code flow. Example registration request (run it from a trusted machine using an access token for your Formbar account):

```powershell
$body = @{
  name = "Fbay"
  description = "Fbay marketplace sign-in"
  redirectUris = @("https://fbay.example.com/api/auth/formbar/callback")
} | ConvertTo-Json

Invoke-RestMethod -Method Post `
  -Uri "https://formbarapi.yorktechapps.com/api/v1/apps/register" `
  -Headers @{ Authorization = "Bearer YOUR_FORMBAR_ACCESS_TOKEN" } `
  -ContentType "application/json" -Body $body
```

Use the returned `appId` as `FBAY_OAUTH_CLIENT_ID` and `apiSecret` as `FBAY_OAUTH_CLIENT_SECRET`. Keep the secret only in `.env`. Replace the sample domain with the exact public HTTPS origin where Fbay is hosted.
3. Check `config.js`. `adminFormbarIds` lists the Formbar user IDs allowed to administer Fbay (**90, 91 and 1**), and `poolId` is the digipog pool (default **77**).
4. Make sure Formbar pool **#77** (or your `poolId`) exists; it receives the sales tax.
5. Configure and start Fbay:

```powershell
copy .env.example .env   # fill in the OAuth, public URL, SESSION_SECRET, FORMBAR_URL and escrow settings
node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"  # paste output into SESSION_SECRET
npm install
npm start                # http://localhost:8000
```

The sign-in button sends shoppers to the OAuth consent page on the Formbar RC web client, `https://formbeta.yorktechapps.com/oauth/authorize` (`formbarOauthUrl` in `config.js`), asking for the scopes in `oauthScopes`. Formbar signs them in if needed, then returns an authorization code to Fbay's callback. Fbay validates the one-time state, exchanges the code server-to-server, and keeps the access and refresh tokens on the server. The Formbar password is entered only on Formbar's own page; it is never posted to Fbay. The browser receives only an HttpOnly session cookie. Production deployments must use HTTPS and a random `SESSION_SECRET` of at least 32 characters.

## Mascot

Every page shows the mascot from `/img/mascot`. To use a different one, put the image (SVG, PNG or WebP, ideally with a transparent background) in `public/img`, set `mascotImage` in `config.js` to its file name, and restart Fbay.

## Your data

Fbay keeps everything (listings, bids, offers, deliveries, feedback, bans and sign-ins) in one SQLite database, **outside the app folder**: `~/.fbay/fbay.db` by default, or `FBAY_DATA_DIR`/`DATABASE_PATH` if set. Updating Fbay, whether by pulling, re-cloning or cleaning the folder, never touches it. This matters because listed items sit in Fbay's escrow account on Formbar, and the database is the only record of whose they are.

- A database still in the old `./data/fbay.db` is copied to the new place the first time Fbay starts. The old file is left alone.
- Every minute (when something changed) and when Fbay shuts down, all listings and the rest of the data are also saved as plain JSON in `fbay-data.json` next to the database. If Fbay ever starts with an empty database, it restores everything from that file. Sign-ins are left out of the JSON.
- A backup is saved every 6 hours (and at every start) in the `backups` folder next to the database; the newest 28 are kept.
- Sign-ins are saved in the database too, so a restart doesn't sign anyone out, as long as `SESSION_SECRET` stays the same.

## Admin panel

Only the Formbar user IDs in `adminFormbarIds` (`config.js`) get the **Admin Panel** tile on the home screen (`#/admin`). The server checks every admin request.

- **Overview**: marketplace totals, date-filtered activity graphs, top spenders, pace-based estimates, a searchable activity log, and a PIN-confirmed contribution to the tax pool from the admin's own Formbar balance (Formbar's 10% transfer tax applies).
- **Listings**: remove active listings or sales waiting for payment (items go back to their owners), and refund sales. Fbay never holds digipogs, so a refund comes from the admin's own account or from the tax pool (with the pool's PIN), and enough is sent that the buyer gets the full amount after Formbar's tax.
- **Users**: ban and unban. A banned user is signed out and can't sign back in, their listings are removed, offers withdrawn, bids dropped and unpaid sales called off. Admins and teacher-level accounts can't be banned.

Passwords, OAuth tokens and PINs are never written to the activity log. The log only covers actions taken after this update is installed.

## Development

```powershell
npm test
```

The tests drive the marketplace against a fake Formbar (`test/fake-formbar.js`, used only by the tests) and check every balance and inventory: buying, sales tax, auctions and unpaid sales, offers, trades, cancellation, and two buyers racing for one item. `test/uploads.test.js` checks that only real pictures are accepted, size limits, ownership, and clean-up.

| Path | What it is |
|---|---|
| `server.js` | Express app, background timers (auction closing, delivery retries) |
| `lib/market.js` | Marketplace rules: listings, bids, offers, payments, deliveries |
| `lib/formbar.js` | Formbar RC API client (OAuth code exchange, token refresh, `/user`, `/exchanges`) |
| `test/fake-formbar.js` | Fake Formbar used only by the tests |
| `lib/routes.js` | JSON API and the live-update stream |
| `lib/uploads.js` | Storage and cleanup for existing uploaded pictures |
| `public/` | Wii Shop style single-page app, Fbay logo, sound effects |

### Sound effects

The Wii sound pack lives in `public/sounds`. `public/js/sfx.js` maps it to the UI: hover and click blips, page flips, open and close for dialogs, keyboard clicks on the PIN pad, the start jingle on the splash screen, and the purchase-complete jingle. Everything plays at 20% volume (`MASTER_VOLUME`). Background music starts after the splash screen: `public/music/login.mp3` on the sign-in screen and `public/music/shopping.mp3` everywhere else, fading between them. It loops quietly and pauses when the tab is hidden. The speaker button mutes all of it.
