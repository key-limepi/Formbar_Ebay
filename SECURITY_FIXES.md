# Security audit and fixes

Scope: every tracked source file (`server.js`, `config.js`, `lib/*.js`, `public/js/*.js`,
`client/src/**`, tests, configs) and the dependency tree.

Checks run:

| Check | Result |
| --- | --- |
| `npm audit` | 0 known vulnerabilities |
| `npm test` before changes | 141 pass, 0 fail |
| `npm test` after the first round | 143 pass, 0 fail (2 regression tests added in `test/security.test.js`) |
| `npm test` after the behaviour exploit round | 153 pass, 0 fail (10 more tests in `test/exploits.test.js`) |
| Exploit tests run against the code as it was before | 9 of the 10 fail (the tenth checks an admin ban still works as before), which shows each exploit worked before the fix |
| Linter | None is configured in this repository |
| Manual smoke test of the running server | New headers present; malformed `%` URL returns 400; anonymous oversized import returns 413 |

Line numbers refer to the files on this branch (after the fixes).

This document has two parts: the first security audit (items 1 to 18), then a second pass over
the buying, selling and paying rules for ways a normal signed-in user could cheat
("Behaviour exploits", items B1 to B13).

## Summary

| # | Severity | Finding | Status |
| --- | --- | --- | --- |
| 1 | High | Any admin could make themselves an owner-level admin (and add arbitrary rows) through data import | Fixed |
| 2 | High | Text filter could freeze the server for many seconds (ReDoS / CPU denial of service) | Fixed |
| 3 | Medium | Text filter crashed (HTTP 500) on a long starred word | Fixed |
| 4 | Medium | Anyone, signed in or not, could make the server parse 20 MB / 5 MB JSON bodies | Fixed |
| 5 | Medium | No clickjacking / MIME-sniffing / referrer headers | Fixed (CSP left for manual review) |
| 6 | Low | Malformed `%` escape in a stylesheet URL caused an HTTP 500 | Fixed |
| 7 | Low | Ad slot check accepted inherited object keys (`constructor`, `toString`, ...) | Fixed |
| 8 | Low | Formhire request category filter accepted inherited object keys | Fixed |
| 9 | Low | `null` item in an offer caused an HTTP 500 | Fixed |
| 10 | Medium | Formbar access/refresh tokens stored in plain text in SQLite and its backups | Not fixed: manual review |
| 11 | Low | No Content-Security-Policy | Not fixed: manual review |
| 12 | Low | OAuth "token" mode puts the access token in the callback URL | Not fixed: manual review |
| 13 | Low | Rate limits depend on the `trust proxy` setting and live in memory | Not fixed: manual review |
| 14 | Low | Ban is applied without a fresh permission check when Formbar is unreachable | Not fixed: manual review |
| 15 | Low | No cap on open event-stream connections | Not fixed: manual review |
| 16 | Low | Session ID not regenerated when a banned user starts an appeal | Not fixed: manual review |
| 17 | Low | Formhire open-order cap can be exceeded by simultaneous requests | Not fixed: manual review |
| 18 | Low | Private listing IDs and titles are visible in a few places | Not fixed: manual review |

Areas reviewed with no confirmed vulnerability: SQL (all queries are parameterized; table and
column names in `lib/persist.js` / `lib/snapshot.js` are checked against the real schema before
use), XSS in the classic client (`public/js`: every interpolation of user data into `innerHTML`
goes through `esc()` / `safeHref()` or an escaping helper) and in the React client (no
`dangerouslySetInnerHTML`), CSRF (`Sec-Fetch-Site` check plus `SameSite=Lax` HttpOnly cookie),
open redirect (`safeNext`), OAuth state handling (timing-safe compare, session regenerated on
sign-in), uploads (magic-byte checks, random names, `nosniff`), SSRF (GIF, stock photo and ad URLs
are host allow-listed), path traversal, hard-coded secrets (none in tracked files; `.env`, `data/`
and `*.db` are git-ignored), and race conditions on buy / pay / bid / offer (per-key locks).

## Fixed

### 1. Privilege escalation through data import — High

- **Files:** `lib/admin.js:447-450` (`importData`), reached from `lib/routes.js:676`
  (`POST /api/admin/import`) and `lib/snapshot.js` (`importData`).
- **Risk:** Only owners (the IDs in `config.js`) are meant to add or remove admins. The import
  route only required *any* admin, and an import file can insert rows into any data table,
  including `admins`, `payouts`, `bans` and `listings`. An admin added from the panel could
  therefore make other accounts admins, bypassing the owner-only rule, and could forge payout rows
  that the payout worker would then pay out from the escrow account.
- **Fix:** `Admin.importData` now refuses anyone who is not an owner (HTTP 403). Owners keep the
  feature exactly as before. Regression test added.

### 2. Text filter denial of service — High

- **Files:** `lib/moderation.js:131-135`, `186-187` (`checkText`), `299-301` (`screen`).
- **Risk:** The filter runs on every non-GET API request from a signed-in user. Three of its
  patterns (starred words and two e-mail patterns) took time proportional to the *square* of the
  text length: 60,000 repeated letters took about 5.7 seconds per check, and a request is checked
  up to three times. Because Node runs on one thread, one user sending a few such requests could
  freeze the site for everyone.
- **Fix:** The three patterns now only start matching at the beginning of a run of characters
  (`(?<!...)` look-behind), which makes them linear and matches exactly the same text as before.
  `screen` also turns away any request with more than 20,000 characters of text in total (the
  longest field Fbay stores is 2,000). Measured after the fix: the same 60,000-character input
  takes 18 ms. Regression test added.

### 3. Text filter crash on a long starred word — Medium

- **File:** `lib/moderation.js:133-135`.
- **Risk:** A long run such as `*a*a*a...` was turned into a pattern too large to build, which
  threw and returned HTTP 500 (the text was rejected, but by accident, with an error logged each
  time).
- **Fix:** Starred pieces longer than 40 characters are skipped; they cannot match any listed word
  because each run of stars stands for at least one letter.

### 4. Large request bodies parsed before the permission check — Medium

- **File:** `server.js:141-147` (was line 119).
- **Risk:** The 20 MB limit for `/api/admin/import` and the 5 MB limit for `/api/ads/picture` were
  applied by URL alone, before the session was loaded. Anyone on the network could repeatedly send
  20 MB of JSON and have the server read and parse all of it before being refused.
- **Fix:** The body parser now runs after the session middleware. The 20 MB limit applies only to
  owners, the 5 MB limit only to signed-in users; everyone else gets the normal 64 KB limit.

### 5. Missing browser security headers — Medium

- **File:** `server.js:110-115`.
- **Risk:** Pages could be shown inside another site's frame (clickjacking of buy / pay buttons),
  and responses other than uploads carried no `nosniff`.
- **Fix:** Every response now sends `X-Content-Type-Options: nosniff`,
  `X-Frame-Options: SAMEORIGIN` and `Referrer-Policy: strict-origin-when-cross-origin`.
  See item 11 for Content-Security-Policy.

### 6. Malformed URL caused a 500 — Low

- **File:** `server.js:183-189` (was line 171).
- **Risk:** For a visitor wearing a non-default accent colour, a stylesheet URL with a broken `%`
  escape made `decodeURIComponent` throw, returning HTTP 500 and logging an error.
- **Fix:** The decode is wrapped in `try/catch` and falls through to the static handler (400).

### 7. Ad slot check accepted inherited keys — Low

- **File:** `lib/ads.js:131`, `296`.
- **Risk:** `AD_SLOTS[slot]` is truthy for names like `constructor`, so a user could pay for an ad
  in a slot that does not exist (it would never be shown), and such names passed the filter when
  serving ads.
- **Fix:** Both checks use `Object.hasOwn(AD_SLOTS, slot)`.

### 8. Formhire category filter accepted inherited keys — Low

- **File:** `lib/formhire-requests.js:222`.
- **Risk:** Harmless today (the value is only used as a bound SQL parameter), but the same pattern
  as item 7.
- **Fix:** Uses `Object.hasOwn`.

### 9. `null` offer item caused a 500 — Low

- **File:** `lib/market.js:1754-1755` (`makeOffer`).
- **Risk:** `items: [null]` in an offer threw a `TypeError` and returned HTTP 500 instead of a
  validation message.
- **Fix:** Optional chaining, so the normal "Item must be a whole number" error is returned.

## Not fixed: flagged for manual review

These need a design decision or a deployment change, so they were left alone rather than risk
breaking sign-in, payments or existing data.

### 10. Formbar tokens stored in plain text — Medium

- **File:** `lib/persist.js:164-174` (`auth_tokens` table); backups made in `server.js:61-70`.
- **Risk:** Anyone who can read the SQLite file or one of its backups gets working Formbar
  access/refresh tokens for every signed-in user. The data-export feature already leaves this
  table out.
- **Why not fixed:** Encrypting them needs a new secret key in the deployment (and a plan for
  existing rows and key loss). Recommended: encrypt the `data` column with a key from the
  environment, keep the database and backup directory readable only by the service account, and
  consider leaving `auth_tokens` out of backups.

### 11. No Content-Security-Policy — Low

- **File:** `server.js`.
- **Why not fixed:** The pages use inline styles, `data:` images and several outside image hosts
  (stock photos, GIFs, Formbar avatars). A policy strict enough to matter needs testing against
  every page in a real browser; a wrong one would break the site. No XSS was found, so this is
  defence in depth.

### 12. OAuth "token" mode passes the token in the URL — Low

- **File:** `lib/routes.js` (sign-in callback), `lib/formbar.js`.
- **Risk:** The access token can end up in proxy logs and browser history. This follows how
  Formbar's API works; the "code" mode does not have the problem. The new `Referrer-Policy`
  header keeps the URL from being sent to other sites.

### 13. Rate limits depend on proxy settings and are in memory — Low

- **File:** `server.js:116-120`, limiters in `lib/routes.js`.
- **Risk:** With the default `FBAY_TRUST_PROXY=1` but no proxy in front, a client can fake
  `X-Forwarded-For` and get around the sign-in and secret-code limits. Limits also reset on
  restart. The code already documents this; make sure the setting matches the deployment.

### 14. Ban without a fresh permission check when Formbar is down — Low

- **File:** `lib/admin.js` (`ban`, `banFromFormhire`).
- **Risk:** If Formbar cannot be reached, the "teachers can't be banned" check uses the last known
  permission level. Only admins can reach this.

### 15. No cap on event-stream connections — Low

- **File:** `lib/routes.js:1119` (`GET /api/stream`).
- **Risk:** A client can hold many connections open. Best handled with a per-address connection
  limit at the reverse proxy.

### 16. Session not regenerated for appeals — Low

- **File:** `lib/routes.js:388`.
- **Risk:** A banned user's limited "appeal" identity is stored on the existing anonymous session
  instead of a fresh one. Session fixation would need the attacker to plant a cookie first, and
  would only give access to that user's appeal form.

### 17. Formhire open-order cap is not atomic — Low

- **File:** `lib/formhire.js:742-743` (`placeOrder`).
- **Risk:** The count of open orders is read before a network call to Formbar, so simultaneous
  requests can go a little over the limit of 10. No money moves at that point.

### 18. Private listing details visible in a few places — Low

- **File:** `lib/market.js` (events sent on the stream, review lists on profiles).
- **Risk:** The numeric ID of a private listing is included in live update events, and its title
  appears next to a review on the seller's profile. The listing itself stays hidden. Whether this
  matters is a product decision.

---

# Behaviour exploits

A second pass over the rules of the marketplace: could someone using the site normally (no
hacking tools beyond sending requests the site already accepts) come out ahead of other users,
keep something without paying, or dodge a penalty? Each item says **how it was done**, then the
fix. Every fixed item has a test in `test/exploits.test.js` that plays the exploit out.

What could **not** be done (checked and found sound): creating digipogs or items out of nothing
(Fbay never holds digipogs, and every amount is a validated whole number of at least 1), buying
one listing twice, taking an item out of escrow that isn't yours (every delivery from escrow comes
from a listing or offer the user is a party to, and each status change happens once under a
lock), paying less than the price by editing the request (prices are read from the database,
never from the request), bidding on or buying your own listing, seeing or buying a private
listing you weren't given, reviewing a sale you weren't part of, and reusing a promo code.

## Summary

| # | Severity | Exploit | Status |
| --- | --- | --- | --- |
| B1 | High | Seller removes a discount while the buyer is typing their PIN, and the buyer is charged the full price | Fixed |
| B2 | High | Getting yourself auto-banned for 2 hours to escape a bid, an auction win or your own auction | Fixed |
| B3 | High | Formhire buyer gets the delivered work, then cancels the order instead of paying | Fixed |
| B4 | Medium | Formhire buyer asks for changes over and over so the time to pay never runs out | Fixed |
| B5 | Medium | Formhire: auto-ban used to cancel delivered work or close a request after seeing the entries | Fixed |
| B6 | Medium | Two purchases at once spend the same digipogs, leaving the sales tax unpaid | Fixed |
| B7 | Medium | Unpaid sales tax was never enforced, so it could be left owing forever | Fixed |
| B8 | Low | Wearing a paid Color Shop color without paying for it | Fixed |
| B9 | Low | Reloading a listing to push it up the "popular" sort | Fixed |
| B10 | Medium | A promo code's discount comes out of the seller's pocket, including on auction wins and accepted offers | Kept as is: owner's decision |
| B11 | Low | Two accounts trading with each other to farm ratings and achievements | Not fixed: needs a decision |
| B12 | Low | Bidding up your own auction with a second account | Not fixed: needs a decision |
| B13 | Low | Draining a rival's paid promotion or ad impressions | Not fixed: needs a decision |

## Fixed

### B1. Price bait-and-switch on Buy It Now — High

- **Files:** `lib/market.js:1281-1292` (`buyNow`), `lib/routes.js:538`, `public/js/app.js:1375`,
  `client/src/screens/Checkout.jsx:84`.
- **How it was done:** A seller lists an item at 1,000 digipogs and puts a 90% discount on it, so
  it shows as 100. A buyer opens checkout, sees 100 and starts typing their PIN. The seller sets
  the discount back to 0 (the site lets a seller change it at any time, and it can be done by a
  script flipping it every second). The buy request carried no price, so the server charged
  whatever the price was at that moment: 1,000, if the buyer had it. The cart checkout already
  made the buyer confirm a total; single Buy It Now did not.
- **Fix:** The buy request now carries the price the buyer saw (`expectedPrice`), and the server
  refuses with "the price changed" if it differs. Both the classic site and the React preview send
  it. Requests without it still work, so older clients and scripts aren't broken.

### B2. Using the 2-hour automatic ban as a way out — High

- **Files:** `lib/admin.js:791-842` (`applyBan`), `lib/moderation.js:327`.
- **How it was done:** Writing something inappropriate anywhere on the site gets an automatic
  2-hour ban. A ban also "undoes" everything the person has going. So, on purpose:
  - *A bidder who regrets a bid* (bids can't be withdrawn) types a swear word into any text box.
    Their bids are deleted and the auction price drops back.
  - *An auction winner who doesn't want to pay* does the same. The sale is called off as "removed
    by an admin" with **no** 1-star rating and no shill-bidding ban, which is what not paying is
    supposed to cost.
  - *A seller whose auction is going badly* (auctions with bids can't be cancelled) does the same.
    All their listings are taken down and the item comes back to them.

  Two hours later they are back with a clean record.
- **Fix:** The automatic ban now keeps what other people are counting on: the person's bids
  stand, what they won still has to be paid for (and still earns the unpaid penalty if it isn't),
  and their auctions that already have bids keep running. Listings nobody has bid on, pending
  offers and the cart are still cleared, as before. A ban given by an admin is unchanged and still
  calls everything off.

### B3. Formhire: taking delivered work, then cancelling — High

- **Files:** `lib/formhire.js:806-809` (`cancel`), `public/js/formhire.js:750`.
- **How it was done:** Nothing is charged on Formhire until the buyer approves the delivery. The
  buyer orders a service, the seller delivers (the buyer can now read the note and open the link
  to the finished work), the buyer clicks "ask for changes", which puts the order back to "in
  progress", and then clicks "cancel order", which either side may do while an order is in
  progress. The order closes with "nothing was charged", no unpaid mark, and the buyer keeps the
  work.
- **Fix:** Once work has been delivered on an order, the buyer can no longer cancel it; they pay,
  or the seller cancels. The seller can still cancel at any point before payment. The cancel
  button is hidden for the buyer in that state.

### B4. Formhire: endless "ask for changes" — Medium

- **File:** `lib/formhire.js:41`, `849-852` (`askForChanges`).
- **How it was done:** Each delivery starts a pay-by clock; asking for changes clears it. A buyer
  who asks for changes shortly before every deadline never becomes "unpaid", never gets the
  1-star rating, and never pays, while the seller keeps redoing the work.
- **Fix:** An order allows up to 5 requests for changes. After that the buyer has to pay (or go
  unpaid when the clock runs out, with the usual penalty).

### B5. Formhire: automatic ban used to cancel what's owed — Medium

- **Files:** `lib/formhire.js:225-237`, `lib/formhire-requests.js:373-377`, `lib/admin.js:970`.
- **How it was done:** The same trick as B2. A buyer holding delivered work sent back for
  changes, or someone who posted a request and has read the entries people sent in (a request
  with entries can't be closed by its poster), writes something inappropriate. The ban cancelled
  the order and closed the request, nothing paid, no unpaid mark.
- **Fix:** For the automatic bans (inappropriate text, and the Formhire ban for not paying),
  orders where work was already delivered stay open and requests that have entries stay open.
  Orders nobody has worked on and requests with no entries are still closed.

### B6. Two purchases at once on the same digipogs — Medium

- **Files:** `lib/market.js:302-341` (`withPayer`, `assertCanCover`), used by `buyNow`,
  `checkout`, `pay`, `lib/formhire.js` (`approve`) and `lib/formhire-requests.js` (`pick`).
- **How it was done:** A purchase checks the balance, pays the seller, then pays the 10% sales
  tax to the pool. Someone with 190 digipogs sends two Buy It Now requests for two 100-digipog
  listings in the same instant. Both pass the balance check (190 is at least 100), both sellers
  are paid 90, and 10 digipogs are left for 20 of tax: one tax payment fails. The buyer got 200
  digipogs of goods for 190.
- **Fix:** Each person's payments now run one at a time (a per-payer lock taken before the
  listing lock), so the second purchase sees the balance after the first.

### B7. Unpaid sales tax was never enforced — Medium

- **File:** `lib/market.js:316-341`, `527-529`.
- **How it was done:** When a tax payment failed (as in B6, or by moving digipogs out on Formbar
  mid-purchase) it was recorded as owed and collected "with the next purchase", but only if the
  buyer happened to have enough left over then. Keeping the balance at exactly the price each
  time meant the debt was never collected.
- **Fix:** A purchase now needs the price **plus** any sales tax still owed, and says so if the
  balance is short. The owed tax is then collected with that purchase, as it was before.

### B8. Wearing a paid color for free — Low

- **File:** `lib/colors.js:251-254` (`wearing`).
- **How it was done:** The Color Shop records a color as owned *before* taking payment (so nobody
  pays without getting it) and removes it again if the payment fails. Send a "buy" with a wrong
  PIN and, in the same instant, a "wear" for that color. The wear succeeds during the payment;
  the payment then fails and ownership is removed, but the color stayed on, because what someone
  wears was never checked against what they own.
- **Fix:** A worn color is only shown while it is owned; otherwise the free color shows.

### B9. Reloading to climb the "popular" sort — Low

- **Files:** `lib/market.js:50-52`, `1047-1052`, `1079-1095`, `lib/routes.js:509`.
- **How it was done:** Every open of a listing by anyone but its signed-in seller added a view,
  and "popular" sorts by views. A seller signs out (or uses a script) and reloads their own
  listing a few thousand times to sit at the top.
- **Fix:** The same viewer (address and account) counts once an hour per listing.

## Not fixed: needs a decision

These are real ways to gain an edge, but closing them changes how the site is meant to work, so
they are written up rather than changed.

### B10. Promo codes are paid for by the seller — Medium

- **File:** `lib/market.js` (`priceWithPromo`, `pay`), `config.js:33` (`promoCodes`).
- **How it's done:** A promo code takes a percentage off what the buyer pays, and the seller's
  share is worked out from that lower amount. That also applies when paying for an auction win or
  an accepted offer. A buyer can win an auction at 1,000, or agree an offer of 1,000 with the
  seller, then type `CHRISTMAS10` at checkout and pay 900; the seller gets 810 instead of 900.
  Each code works once per person, and today's only code is 10%, so the loss is bounded, but a
  larger code would let a bidder outbid others knowing they won't pay the full bid.
- **Decision:** The repository owner reviewed this and chose to keep promo codes working as they
  do now. No change was made.
- **Background:** Fbay holds no digipogs, so somebody has to fund a discount. Options: don't
  allow promo codes on auction wins and accepted offers (prices the two sides agreed), or take
  the discount out of the sales tax instead of the seller's share. Either is a small change once
  decided.

### B11. Two accounts farming ratings and achievements — Low

- **How it's done:** Two friends (or one person with two Formbar accounts) trade a cheap item back
  and forth. Item-for-item trades cost no tax, and each one lets both sides leave a 5-star
  rating and counts toward the sales, purchases, trades and ratings achievements, which unlock
  colors and build a trustworthy-looking profile.
- **Why not fixed:** Needs a rule about what counts (for example, only the first few deals
  between the same two people count toward ratings and achievements).

### B12. Bidding up your own auction with a second account — Low

- **How it's done:** A seller's friend bids just under the leader's hidden maximum to push the
  price up. If the friend wins by accident they don't pay, the item returns to the seller, and
  the friend's account takes the 1-star rating and ban.
- **Why not fixed:** Can't be told apart from real bidding by the software alone. The unpaid
  penalty and the admin activity log (who bids on whose auctions) are the tools for this.

### B13. Draining someone's paid impressions — Low

- **File:** `lib/market.js` (`countPromoImpressions`), `lib/ads.js` (`serve`).
- **How it's done:** Promoted listings and ads are paid per impression. A rival can load the shop
  page from several addresses or accounts; each one uses up one impression every five minutes.
- **Why not fixed:** The five-minute repeat window per viewer already limits it. Tightening it
  further (only counting signed-in viewers, for instance) would undercount real views.
