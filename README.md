# Fbay

Fbay (Formbar-bay) is a marketplace for [Formbar](https://github.com/csmith1188/Formbar.js/tree/RC) inventory items, built against the Formbar **RC** branch API (`/api/v1`). It mixes eBay and Facebook Marketplace and looks like the Wii Shop Channel.

- **Buy It Now**: fixed price, optionally "or Best Offer".
- **Auctions**: starting bid, bid increment, optional Buy It Now, anti-sniping (bids in the last 30 seconds add 30 seconds).
- **Trades**: say what you want; people offer items from their inventory, digipogs, or both.
- **Offers**: buyers make offers, sellers accept or decline them, buyers can withdraw while they wait.
- **Photos**: up to 4 per listing, plus a profile picture. Pictures are shrunk in the browser, checked on the server (real JPEG, PNG or WebP only), kept in `data/uploads/`, and unused uploads are deleted after a day.
- **Extras**: watchlist, search, seller profiles with eBay-style feedback, notifications, live updates.
- **Settings**: light, dark or match-your-device theme; music and sound effects on/off with volume.

## Admin panel

Users **90, 91 and 102** (set with `FBAY_ADMIN_IDS`) and every **teacher-level** Formbar account (permission level 4 or higher) get an **Admin** tile on the home screen (`#/admin`). From there they can:

- **Add digipogs to the tax pool** from their own Formbar account (needs their PIN; Formbar's 10% transfer tax applies).
- **Remove listings**: active listings or sales still waiting for payment. The item goes back to the seller and any offered items go back to their owners.
- **Refund sales**: pays the buyer back. Fbay never holds digipogs, so the refund comes from the admin's own account or from the tax pool (with the pool's PIN). Fbay sends enough that the buyer gets the full amount after Formbar's 10% tax.
- **Ban and unban users**: a banned user is signed out and can't sign back in. Their active listings are removed (items returned), their pending offers are withdrawn, their bids are dropped and sales they haven't paid for are called off. Admins and teachers can't be banned.

Every admin action is recorded in the panel's log.

## How money and items move

Fbay uses a Formbar account of its own as **escrow**.

- **Items** are held in escrow. Listing an item moves it from the seller's Formbar inventory to escrow, and items offered in a trade go there too. When a deal finishes, Fbay delivers them. When a listing ends or an offer is declined, they go back. Deliveries retry until Formbar accepts them (see My Fbay > Deliveries).
- **Digipogs are never held by Fbay.** Formbar RC takes a 10% tax on every digipog transfer, so routing digipogs through escrow would lose money on every refund. Instead, bids and offers are only checked (PIN and balance) and cost nothing. The buyer pays once, when a deal is made: on Buy It Now, when they win an auction, or when the seller accepts their offer. Winners have `FBAY_PAYMENT_HOURS` to pay. After that, the seller can cancel the sale and the buyer gets an "unpaid" mark on their profile.
- **Sales tax**: every purchase sends `FBAY_TAX_PERCENT` (default 10%) of the price into Formbar digipog pool `FBAY_TAX_POOL_ID` (default **pool 73**). The seller gets the rest. Formbar's own 10% transfer tax still applies on top of each transfer.
- Every transfer needs the user's **Formbar PIN**, entered on the Wii-style keypad. Fbay passes it straight to Formbar and never stores it.

## Setup

Requires Node.js 22.13 or newer (Fbay uses the built-in `node:sqlite`).

1. On your Formbar server, create a normal account for **Fbay escrow** and set a PIN on it. Use this account for nothing else. In `.env`, give Fbay its email and password (`FBAY_ESCROW_EMAIL`, `FBAY_ESCROW_PASSWORD`) or its API key (`FBAY_ESCROW_API_KEY`), plus its PIN (`FBAY_ESCROW_PIN`).
2. Make sure Formbar pool **#73** (or whatever you set `FBAY_TAX_POOL_ID` to) exists; it receives the sales tax.
3. Configure and start Fbay:

```powershell
copy .env.example .env   # then fill in FORMBAR_URL and the FBAY_ESCROW_ settings
npm install
npm start                # http://localhost:8000
```

Users sign in with their normal Formbar email and password. Fbay passes them to Formbar's `/auth/login` once and keeps only the login tokens Formbar returns, on the server, refreshing them as they expire. Shoppers' passwords are never stored. The escrow account's own sign-in lives only in `.env`.

## Development

```powershell
npm test
```

The tests drive the marketplace against a fake Formbar (`test/fake-formbar.js`, used only by the tests) and check every balance and inventory: buying, sales tax, auctions and unpaid sales, offers, trades, cancellation, and two buyers racing for one item. `test/uploads.test.js` checks that only real pictures are accepted, size limits, ownership, and clean-up.

| Path | What it is |
|---|---|
| `server.js` | Express app, background timers (auction closing, delivery retries) |
| `lib/market.js` | Marketplace rules: listings, bids, offers, payments, deliveries |
| `lib/formbar.js` | Formbar RC API client (`/auth/login`, `/auth/refresh`, `/user`, `/exchanges`, `/user/:id/pin/verify`) |
| `test/fake-formbar.js` | Fake Formbar used only by the tests |
| `lib/routes.js` | JSON API and the live-update stream |
| `lib/uploads.js` | Storage and cleanup for existing uploaded pictures |
| `public/` | Wii Shop style single-page app, Fbay logo, sound effects |

### Sound effects

The Wii sound pack lives in `public/sounds`. `public/js/sfx.js` maps it to the UI: hover and click blips, page flips, open and close for dialogs, keyboard clicks on the PIN pad, the start jingle on the splash screen, and the purchase-complete jingle. Everything plays at 20% volume (`MASTER_VOLUME`). Background music starts after the splash screen: `public/music/login.mp3` on the sign-in screen and `public/music/shopping.mp3` everywhere else, fading between them. It loops quietly and pauses when the tab is hidden. The speaker button mutes all of it.
