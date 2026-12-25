// The tutorial behind the ? button: menus (MENUS) with submenus (their topics), covering what every
// button does, how to make a listing, and tips for earning digipogs. The same pages show on both
// sites, at #/help/<menu>/<topic> on Fbay and #/formhire/help/<menu>/<topic> on Formhire.
//
// When a button or a price on the site changes, change it here too. Fees, times and limits that
// come from /api/config are filled in from there.

import { esc, fmt, icon, art } from "./ui.js";
import { showRules } from "./rules.js";

const $ = (sel) => document.querySelector(sel);

/* Building blocks */

/** A picture of a button, for show only. */
const sample = (html) => `<span class="help-sample" aria-hidden="true" inert>${html}</span>`;
const btn = (label, cls = "") => `<span class="btn ${cls}">${label}</span>`;
const iconBtn = (inner) => `<span class="icon-btn">${inner}</span>`;
/** The icon a top bar button is showing right now. */
const barIcon = (id) => iconBtn($(`#${id} svg`)?.outerHTML || "?");
const chip = (label, cls) => `<span class="type-chip ${cls}">${label}</span>`;
const tab = (label) => `<span class="tab active">${label}</span>`;
const nav = (label) => `<span class="help-nav">${label}</span>`;

/** Rows of [picture of the button, its name, what it does, optional link to try it]. */
const buttons = (rows) =>
    `<div class="help-buttons">${rows
        .map(([pic, name, text, href]) => `<div class="help-button">${sample(pic)}<div><b>${name}</b><p>${text}${href ? ` <a href="${href}">Open it ›</a>` : ""}</p></div></div>`)
        .join("")}</div>`;
/** Numbered steps of [title, text, optional picture]. */
const steps = (list) => `<ol class="help-steps">${list.map(([title, text, pic]) => `<li><div><b>${title}</b><p>${text}</p>${pic ? sample(pic) : ""}</div></li>`).join("")}</ol>`;
const list = (items) => `<ul class="help-points">${items.map((t) => `<li>${t}</li>`).join("")}</ul>`;
const tip = (text) => `<div class="help-tip">${icon("star", { size: 22 })}<div>${text}</div></div>`;
const warn = (text) => `<div class="help-tip warn">${icon("warning", { size: 22 })}<div>${text}</div></div>`;
const h = (text) => `<h3>${text}</h3>`;
const go = (href, label) => `<p><a class="btn primary" href="${href}">${label}</a></p>`;

/** What a seller ends up with after Fbay's sales tax and Formbar's own transfer tax. */
export function sellerKeeps(price, c) {
    const afterTax = price - Math.floor((price * c.taxPercent) / 100);
    return Math.max(1, Math.floor((afterTax * (100 - c.formbarTransferTaxPercent)) / 100));
}

/** The lowest price that gives back at least what the seller paid. */
export function breakEven(cost, c) {
    let price = cost;
    while (sellerKeeps(price, c) < cost) price++;
    return price;
}

/* The menus. Each topic's body gets the site's config (c). */

const MENUS = [
    {
        id: "start",
        label: "Getting Started",
        icon: "check",
        about: "What the two sites are, signing in, and how digipogs and fees work.",
        topics: [
            {
                id: "basics",
                label: "The Basics",
                body: () => `<p><b>Fbay</b> is where you buy, sell and trade the items in your Formbar inventory. <b>Formhire</b> is where you pay people to do things for you, like draw art or make music, or get paid to do them yourself. Both use digipogs, and one account works on both.</p>
                    ${h("Your first 5 minutes")}
                    ${steps([
                        ["Sign in", "Use your Formbar account. You type your password on Formbar's own page, never on Fbay."],
                        ["Look around the Shop", "Open a few listings to see what people sell and for how much."],
                        ["Watch something", "Tap Watch on a listing you like. You get a notice if its price drops, if it's an auction about to end, or when it sells."],
                        ["Sell one thing", "Pick an item you don't need and list it. Listing is free."],
                        ["Check My Fbay", "It shows everything you're buying, selling and watching, and anything you still need to do."],
                    ])}
                    ${tip(`You can browse the Shop without signing in. You need to sign in to buy, bid, sell or watch.`)}`,
            },
            {
                id: "money",
                label: "Digipogs, Fees & Your PIN",
                body: (c) => `<p>Your digipog balance is at the bottom of the page. It's your real Formbar balance. Fbay doesn't keep a separate wallet.</p>
                    ${h("What costs digipogs")}
                    <table class="simple help-table"><tr><th>What</th><th>Cost</th></tr>
                        <tr><td>Browsing, listing, watching, bidding, making offers</td><td><b>Free</b></td></tr>
                        <tr><td>Buying something</td><td>The price shown, and nothing on top</td></tr>
                        <tr><td>Selling something</td><td>${c.taxPercent}% Fbay sales tax, then Formbar's own ${c.formbarTransferTaxPercent}% on the transfer</td></tr>
                        <tr><td>Promoting a listing</td><td>${c.promote.pogsPerImpression} digipogs per impression</td></tr>
                        <tr><td>Running an ad</td><td>${c.ads.pogsPerImpression} digipogs per impression</td></tr>
                    </table>
                    <p>An <b>impression</b> is one time your listing or ad is shown to someone. The same person seeing it again within 5 minutes doesn't count twice.</p>
                    ${h("What will I keep?")}
                    ${calculator("keep", "If I sell something for", 100)}
                    ${h("Your PIN")}
                    <p>Fbay asks for your Formbar PIN each time you list an item, pay, bid or make an offer. It goes straight to Formbar and is never saved.</p>
                    ${warn("Never tell anyone your PIN. No admin, seller or buyer ever needs it.")}`,
            },
            {
                id: "safe",
                label: "Rules & Staying Safe",
                body: (c) => `<p>There are five rules, and breaking them can get you banned.</p>
                    <p><button type="button" class="btn primary" id="help-rules">Review Rules</button></p>
                    ${h("How Fbay protects your deals")}
                    ${list([
                        "<b>Escrow holds the item.</b> When someone lists an item, Fbay takes it from them and keeps it safe. A seller can't take your digipogs and keep the item.",
                        "<b>Bids and offers cost nothing until you win or the seller accepts.</b> Then you pay once.",
                        `<b>There's a time limit.</b> You have ${c.paymentHours} hours to pay for something you won or agreed on.`,
                        "<b>Ratings show who to trust.</b> Check the stars next to a seller's name before you buy.",
                    ])}
                    ${h("If something goes wrong")}
                    ${list([
                        "<b>Someone is breaking the rules:</b> use <b>Report</b> on their profile, listing, service or order.",
                        "<b>You think a sale was unfair:</b> open what you bought and tap <b>Refund Request</b>. An admin decides.",
                        "<b>A delivery failed:</b> go to My Fbay, Deliveries and tap <b>Retry</b>.",
                        "<b>You were banned by mistake:</b> you can appeal each ban once. For Fbay, appeal from the sign-in page. For Formhire, appeal from the ban screen.",
                    ])}`,
            },
        ],
    },
    {
        id: "buttons",
        label: "What Every Button Does",
        icon: "gear",
        about: "Every page on Fbay, button by button.",
        topics: [
            {
                id: "top-bar",
                label: "Top Bar",
                body: () => `<p>The bar at the top is on every page.</p>${buttons([
                    [nav("fbay / formhire"), "Site switch", "Moves between Fbay and Formhire. It remembers the page you were on."],
                    [nav("Home"), "Home", "The main menu.", "#/"],
                    [nav("Shop"), "Shop", "Everything for sale.", "#/shop"],
                    [nav("Sell"), "Sell", "List an item from your inventory.", "#/sell"],
                    [nav("My Fbay"), "My Fbay", "Everything you're buying, selling and watching. A red number means something needs you.", "#/my"],
                    [nav("Color Shop"), "Color Shop", "Change the site's color and Market's color, and see your achievements.", "#/colors"],
                    [barIcon("btn-notifications"), "Notifications", "Bids, sales, offers, price drops and reminders. Tap one to go to it."],
                    [barIcon("btn-cart"), "Cart", "The Buy It Now items you've saved to buy together.", "#/cart"],
                    [barIcon("btn-sound"), "Sound", "Turns all music and sounds off or back on."],
                    [barIcon("btn-settings"), "Settings", "Dark mode, volume, your profile picture, the rules and signing out.", "#/settings"],
                    [iconBtn("?"), "Tutorial", "Opens this tutorial."],
                ])}`,
            },
            {
                id: "home",
                label: "Home",
                body: () => `${buttons([
                    [icon("cart", { size: 40 }), "Buy It Now", "The Shop, showing only fixed-price items.", "#/shop?type=sale"],
                    [icon("gavel", { size: 40 }), "Auctions", "The Shop, showing only auctions, with the ones ending soonest first.", "#/shop?type=auction&sort=ending"],
                    [icon("swap", { size: 40 }), "Trades", "The Shop, showing only items people want to swap.", "#/shop?type=trade"],
                    [btn("Start Shopping"), "Start Shopping", "The whole Shop.", "#/shop"],
                    [btn("Shopping Guide"), "Shopping Guide", "Opens this tutorial, the same as the ? button."],
                ])}
                ${h("Below the menu")}
                ${list(["<b>Ending Soon</b> shows the 4 auctions closest to ending.", "<b>Just Listed</b> shows the 4 newest listings. Yours shows up here right after you list it.", "A red note appears if you have something to pay for."])}`,
            },
            {
                id: "shop",
                label: "Shop",
                body: () => `${buttons([
                    [`<span class="tabs">${tab("All")}</span>`, "All, Buy It Now, Auctions, Trades", "Shows only that kind of listing."],
                    [btn(`${icon("search", { size: 20 })} Search`), "Search", "Looks through titles, item names and descriptions."],
                    [`<span class="field help-field">All categories</span>`, "Categories", "Collectibles, passes, power-ups, shares, cosmetics, food or other."],
                    [`<span class="field help-field">All tags</span>`, "Tags", "Labels like Rare, Limited Edition or Bulk Deal that sellers add."],
                    [`<span class="field help-field">Most popular</span>`, "Sort", "Most popular, newest, ending soonest, or by price."],
                    [`${icon("viewList", { size: 20 })} ${icon("viewGrid", { size: 20 })}`, "List or grid", "Shows listings as rows, or as a grid with bigger pictures. Fbay remembers what you pick on this device."],
                    [`<span class="field help-field short">Min</span> to <span class="field help-field short">Max</span>`, "Price range", "Type a lowest and highest price, then tap Go. Clear removes it. Trades have no price, so they're hidden while it's on."],
                ])}
                ${h("Labels on a listing")}
                ${buttons([
                    [chip("Ends soon", "ends-soon"), "Ends soon", "The auction has less than an hour left."],
                    [chip("Price dropped", "price-drop"), "Price dropped", "The seller lowered the price in the last 3 days."],
                    [chip("Promoted", "promoted"), "Promoted", "The seller paid to show it at the top."],
                    [chip("Private", "private"), "Private", "Only you and the other people the seller picked can see it."],
                ])}`,
            },
            {
                id: "listing",
                label: "Listing Page",
                body: () => `<p>Tap any listing to open its page. The buttons depend on what kind it is and whether it's yours.</p>
                ${h("When you're the buyer")}
                ${buttons([
                    [btn(`${icon("starOutline", { size: 20 })} Watch`), "Watch", "Saves it to My Fbay, Watching, and sends you notices about it."],
                    [btn("Buy It Now", "primary"), "Buy It Now", "Goes to checkout for this item."],
                    [btn(`${icon("cart", { size: 20 })} Add to Cart`), "Add to Cart", "Saves it so you can buy several things at once. Someone else can still buy it first."],
                    [btn("Make Offer"), "Make Offer", "Suggest a lower price. The seller can accept or decline. Only on listings that take offers."],
                    [btn("Place Bid", "primary"), "Place Bid", "Bids the amount in the box on an auction."],
                    [`<span class="check"><input type="checkbox" checked tabindex="-1"> Max bid</span>`, "Make this my max bid", "Fbay bids for you, only as much as needed to stay on top, up to your max. Nobody else sees your max."],
                    [btn("Make Trade Offer", "primary"), "Make Trade Offer", "Offer items, digipogs or both on a trade listing."],
                    [btn("More Details"), "More Details", "The description, how many people have viewed and are watching it, and past bids."],
                    [btn(`${icon("warning", { size: 16 })} Report seller`, "small"), "Report seller", "Tells the admins about a problem."],
                    [btn("Refund Request"), "Refund Request", "On something you bought, asks an admin to look at refunding it."],
                ])}
                ${h("When it's your listing")}
                ${buttons([
                    [btn("Change Price"), "Change Price", "Sets a new Buy It Now price. Answer any waiting offers first."],
                    [btn("Auto Price Drop"), "Auto Price Drop", "Makes the discount bigger every few days until it sells, up to the biggest discount you pick."],
                    [btn("Add Discount"), "Add Discount", "Takes a percentage off and shows the old price crossed out."],
                    [btn("Add Tags"), "Add Tags", "Adds up to 3 labels so buyers can find it."],
                    [btn("Promote Listing"), "Promote Listing", "Pays to show it at the top of the Shop."],
                    [btn("End Listing", "danger"), "End Listing", "Takes it down and sends the item back to you. You can't end an auction once someone has bid."],
                    [btn("Remind Buyer"), "Remind Buyer", "Nudges a buyer who hasn't paid yet. You can use it once every 6 hours."],
                    [btn("Cancel Unpaid Sale", "danger"), "Cancel Unpaid Sale", "Appears if the buyer runs out of time to pay. You get the item back."],
                    [btn("Relist", "primary"), "Relist", "On an ended listing, starts a new one with the same details filled in."],
                ])}`,
            },
            {
                id: "cart",
                label: "Cart & Checkout",
                body: () => `${buttons([
                    [btn("Remove", "small"), "Remove", "Takes an item out of your cart."],
                    [btn("Proceed to checkout", "primary"), "Proceed to checkout", "Goes to the checkout page with everything that's still for sale."],
                    [`<span class="field help-field">Promo code</span>`, "Promo code", "Type a code to get a percentage off the whole order. You can use each code once."],
                    [btn("Buy", "primary"), "Buy", "Asks for your PIN and pays. Items reach your Formbar inventory within about a minute."],
                ])}
                ${tip("Your cart holds up to 20 listings. If you have a promo code, put everything you want in one order so the discount covers all of it.")}`,
            },
            {
                id: "my-fbay",
                label: "My Fbay",
                body: () => `<p>The number boxes at the top are shortcuts. Red ones need you to do something.</p>${buttons([
                    [`<span class="tabs">${tab("Buying")}</span>`, "Buying", "Things to pay for, auctions you're winning or losing, offers you made, and everything you've bought.", "#/my/buying"],
                    [`<span class="tabs">${tab("Watching")}</span>`, "Watching", "Listings you tapped Watch on.", "#/my/watching"],
                    [`<span class="tabs">${tab("To Review")}</span>`, "To Review", "Things you bought and haven't rated yet.", "#/my/review"],
                    [`<span class="tabs">${tab("Selling")}</span>`, "Selling", "What's for sale, waiting for payment, sold and ended.", "#/my/selling"],
                    [`<span class="tabs">${tab("Offers")}</span>`, "Offers", "Offers people made you. Accept or decline them here.", "#/my/offers"],
                    [`<span class="tabs">${tab("Ads")}</span>`, "Ads", "Your ads and promoted listings, and the Make an Ad button.", "#/my/ads"],
                    [`<span class="tabs">${tab("Deliveries")}</span>`, "Deliveries", "Everything Fbay has sent to your Formbar inventory. Tap Retry if one failed.", "#/my/deliveries"],
                    [`<span class="tabs">${tab("Ratings")}</span>`, "Ratings", "What people said about you.", "#/my/feedback"],
                ])}`,
            },
            {
                id: "settings",
                label: "Settings & Color Shop",
                body: () => `${h("Settings")}${buttons([
                    [`<span class="tabs">${tab("Dark")}</span>`, "Theme", "Light, dark, or the same as your device.", "#/settings"],
                    [`<span class="switch"><input type="checkbox" checked tabindex="-1"><span></span></span>`, "Music and sound effects", "Turn each one on or off and set how loud it is."],
                    [btn("Review Rules"), "Review Rules", "Shows the rules again."],
                    [btn(`${icon("star", { size: 20 })} Choose`), "Profile picture", "Pick a photo, a symbol and color, or a GIF."],
                    [btn("Sign Out", "danger"), "Sign Out", "Always do this on a shared computer."],
                ])}
                ${h("Color Shop")}
                ${list([
                    "Pick a color to preview it, then buy it with your PIN. You keep the colors you buy, and switching between them is free.",
                    "Fbay and Formhire share the colors you own, but each site can wear different ones.",
                    "<b>Achievements</b> are at the bottom. Each one unlocks a color you can't buy, like 24k Gold for your first purchase.",
                ])}${go("#/colors", "Open the Color Shop")}`,
            },
        ],
    },
    {
        id: "buying",
        label: "Buying",
        icon: "cart",
        about: "Buy It Now, winning auctions, offers and trades.",
        topics: [
            {
                id: "buy-now",
                label: "Buy It Now",
                body: () => `${steps([
                    ["Open the listing", "Check the price, how many you get, and the seller's stars. Tap <b>More Details</b> to read the description."],
                    ["Tap Buy It Now or Add to Cart", "Use the cart to buy from several sellers at once.", btn("Buy It Now", "primary")],
                    ["Check your order", "The checkout page shows the total and what you'll have left. Add a promo code here if you have one."],
                    ["Enter your PIN", "You pay once, and the item is on its way."],
                    ["Get your item and rate the seller", "It reaches your Formbar inventory within about a minute. Then rate the seller in My Fbay, To Review."],
                ])}${go("#/shop?type=sale", "Shop Buy It Now")}`,
            },
            {
                id: "auctions",
                label: "Winning Auctions",
                body: (c) => `<p>The highest bid when time runs out wins. Bidding is free, and you only pay if you win.</p>
                    ${h("Two ways to bid")}
                    ${list([
                        "<b>Normal bid:</b> the price becomes what you typed.",
                        "<b>Max bid:</b> tick the box and type the most you'd pay. Fbay raises your bid only when someone else bids. If your max is 100 but nobody else goes past 40, you pay about 40.",
                    ])}
                    ${h("How to win")}
                    ${list([
                        "Decide your limit before you start, and stick to it.",
                        "Use a max bid if you can't stay until the end.",
                        "A bid in the last 30 seconds adds 30 more seconds, so waiting for the last second doesn't work here.",
                        "Some auctions also have a Buy It Now price. It goes away after the first bid.",
                    ])}
                    ${warn(`If you win, you must pay within ${c.paymentHours} hours. If you don't, you get a 1-star rating and are banned from Fbay until you pay. Never bid if you can't pay.`)}
                    ${go("#/shop?type=auction&sort=ending", "See auctions")}`,
            },
            {
                id: "offers",
                label: "Offers & Trades",
                body: (c) => `${h("Make an offer")}
                    <p>If a listing says <b>or Best Offer</b>, tap Make Offer and type your price. If the seller accepts, you get a notice and have ${c.paymentHours} hours to pay. You can withdraw an offer while it's waiting.</p>
                    ${h("Trade")}
                    ${steps([
                        ["Find a trade listing", "It says what the owner wants, but you can offer something else."],
                        ["Tap Make Trade Offer", "Pick items from your inventory, add digipogs if you like, and write a message."],
                        ["Wait for an answer", "Fbay holds the items you offered. If the owner says no, or you withdraw, they come back to you."],
                        ["Swap", "If the owner accepts, Fbay delivers both sides. If you offered digipogs, you pay them first."],
                    ])}
                    ${tip("A trade with only items has no sales tax, because no digipogs move.")}
                    ${go("#/shop?type=trade", "See trades")}`,
            },
        ],
    },
    {
        id: "selling",
        label: "Selling",
        icon: "tag",
        about: "How to make a listing, step by step, and what to do after.",
        topics: [
            {
                id: "make-a-listing",
                label: "How to Make a Listing",
                body: (c) => `<p>Listing is free and takes about a minute. You need at least one item in your Formbar inventory.</p>
                    ${steps([
                        ["Tap Sell", "It's in the top bar, on the home page and in My Fbay.", nav("Sell")],
                        ["Choose an item", "You see everything in your Formbar inventory. Tap the one you want to sell.", `<span class="card inv-card">${art({ name: "Rubber Duck" }, { qty: 3 })}<span>Rubber Duck</span></span>`],
                        ["Choose how to sell it", "<b>Buy It Now</b> has a set price. <b>Auction</b> goes to the highest bidder. <b>Trade</b> swaps it for something else.", `${btn(`${icon("cart", { size: 24 })} Buy It Now`)} ${btn(`${icon("gavel", { size: 24 })} Auction`)} ${btn(`${icon("swap", { size: 24 })} Trade`)}`],
                        ["Write a title", "Say what it is in a few words, like <i>Rubber Duck x3, great for debugging</i>. If you leave it empty, Fbay uses the item's name."],
                        ["Set the quantity and price", "The price is for everything in the listing together, not for each one. The <b>Price check</b> box shows what the same item sold for in the last 90 days."],
                        ["Add the extras", `Pick a category, up to ${c.maxSellerTags} tags, a description and up to 4 pictures. The first picture is the cover.`],
                        ["Tap List Item", "Check the details and enter your PIN. Your item moves to Fbay, which keeps it safe until it sells.", btn("List Item", "primary")],
                    ])}
                    ${go("#/sell", "Make a listing now")}
                    ${tip("Changed your mind? Open the listing and tap End Listing, and the item comes back to you.")}`,
            },
            {
                id: "which-type",
                label: "Which Type Should I Pick?",
                body: () => `<table class="simple help-table"><tr><th>Type</th><th>Best when</th><th>Good to know</th></tr>
                        <tr><td><b>Buy It Now</b></td><td>You know what it's worth, or you want a quick sale</td><td>Allow offers so people can haggle. You can change the price any time.</td></tr>
                        <tr><td><b>Auction</b></td><td>It's rare, or lots of people want it</td><td>Runs from 5 minutes to 7 days. You can't end it after the first bid.</td></tr>
                        <tr><td><b>Trade</b></td><td>You want a certain item more than digipogs</td><td>Say exactly what you want.</td></tr>
                    </table>
                    ${h("Auction settings")}
                    ${list([
                        "<b>Starting bid:</b> the lowest you'd accept. If only one person bids, that's what you get.",
                        "<b>Bid increment:</b> how much each new bid has to go up by.",
                        "<b>Auction length:</b> pick one that ends when people are online.",
                        "<b>Buy It Now price:</b> optional. Lets someone skip the auction, until the first bid.",
                    ])}
                    ${h("Private listings")}
                    <p>Tick <b>Private listing</b> and type user IDs so only those people can see it. Use it when you've already agreed on a deal with someone.</p>`,
            },
            {
                id: "after",
                label: "After You List",
                body: (c) => `${h("While it's for sale")}
                    ${list([
                        "Answer offers quickly in My Fbay, Offers.",
                        "Not selling? Lower the price or add a discount. Everyone watching gets a notice, and it shows a <b>Price dropped</b> label for 3 days.",
                        "Open <b>More Details</b> on your listing to see how many people viewed it and are watching.",
                    ])}
                    ${h("Auto Price Drop")}
                    ${steps([
                        ["Turn it on", "Tick <b>Auto Price Drop</b> when you list, or tap it on your listing later. It's for Buy It Now listings.", btn("Auto Price Drop")],
                        ["Pick how much and how often", "For example, another 5% off every 3 days."],
                        ["Pick the biggest discount", "It stops there. The form shows the lowest price that gives you, so think about the fees too."],
                    ])}
                    <p>Your regular price stays the same and shows crossed out next to the new one. Watchers get a notice each time, but buyers can't see that more drops are coming. It waits while you have offers to answer, and you can turn it off any time.</p>
                    ${h("When it sells")}
                    ${list([
                        "<b>Buy It Now:</b> you're paid right away and Fbay delivers the item. You don't have to do anything.",
                        `<b>Auctions and accepted offers:</b> the buyer has ${c.paymentHours} hours to pay. You can tap <b>Remind Buyer</b>.`,
                        "<b>Buyer never paid an offer?</b> You get a notice, and you can cancel the sale to get your item back.",
                        "<b>Auction winner never paid?</b> They're banned and get one more week to pay. After that, the item comes back to you by itself.",
                    ])}
                    ${h("If it doesn't sell")}
                    <p>The item comes back to you. Open the ended listing in My Fbay, Selling and tap <b>Relist</b> to try again without typing everything.</p>`,
            },
            {
                id: "promote",
                label: "Promoting & Ads",
                body: (c) => `<table class="simple help-table"><tr><th></th><th>Promote a listing</th><th>Make an ad</th></tr>
                        <tr><td><b>What it does</b></td><td>Puts one listing at the top of the Shop</td><td>Shows your own picture on every page, with a link</td></tr>
                        <tr><td><b>Cost</b></td><td>${c.promote.pogsPerImpression} digipogs per impression</td><td>${c.ads.pogsPerImpression} digipogs per impression</td></tr>
                        <tr><td><b>Starts</b></td><td>Right away</td><td>When an admin approves it</td></tr>
                        <tr><td><b>Where</b></td><td>Your listing, Promote Listing</td><td>My Fbay, Ads, Make an Ad</td></tr>
                    </table>
                    ${h("Ad sizes")}
                    ${list(Object.values(c.ads.slots).map((s) => `<b>${esc(s.label)}:</b> ${s.width} x ${s.height} pixels, ${esc(s.where)}`))}
                    ${warn("You pay when you send an ad in, and it isn't refunded automatically if it's declined or you cancel it. Check it follows the rules first.")}`,
            },
        ],
    },
    {
        id: "get-rich",
        label: "Get Rich!",
        icon: "pog",
        about: "Tips and tricks for making more digipogs.",
        topics: [
            {
                id: "sell-smart",
                label: "Sell for More",
                body: () => `${list([
                        "<b>Use the Price check.</b> It shows what your item really sold for. Price a little under the usual to sell fast, or a little over and allow offers.",
                        "<b>Remember the fees.</b> You keep about 81 of every 100 digipogs, so set your price with that in mind.",
                        "<b>Always add a picture.</b> A listing with a cover picture stands out from a plain one.",
                        "<b>Put what people search for in the title.</b> Search looks at your title and description.",
                        "<b>Sell bundles.</b> Several cheap items in one listing can be easier to sell than one at a time. Use the Bundle or Bulk Deal tag.",
                        "<b>Start a bit high and use Auto Price Drop.</b> Someone who really wants it may pay full price, and if not, the discount grows by itself.",
                        "<b>List when people are online.</b> New listings show on the home page under Just Listed, but only the newest 4.",
                    ])}
                    ${h("Get to the top of the Shop for free")}
                    <p>The Shop starts on <b>Most popular</b>. That's based on views and bids, and <b>one bid counts as much as 5 views</b>. An auction with a low starting bid can climb fast, because people bid early.</p>
                    ${warn("Don't ask friends to place fake bids. That's shill bidding, and it gets people banned.")}
                    ${h("Turn watchers into buyers")}
                    <p>If people are watching but nobody buys, drop the price a little. Every watcher gets a notice right away.</p>`,
            },
            {
                id: "flip",
                label: "Buy Low, Sell High",
                body: (c) => `<p>Flipping means buying something cheap and selling it for more. The fees matter, so check the math first.</p>
                    ${h("What do I need to charge?")}
                    ${calculator("flip", "If I bought it for", 100)}
                    ${h("Where to find cheap stuff")}
                    ${list([
                        "Sort the Shop by <b>Price: low to high</b>, or set a max price.",
                        "Look at auctions <b>ending soonest</b> with no bids. You might win at the starting price.",
                        "Watch things you want and wait for a price drop.",
                        "Send a fair offer on anything marked <b>or Best Offer</b>. The worst they can say is no.",
                        "Look for bulk listings, then sell the items one by one.",
                        "Use promo codes when there are any. You pay less, so you need less to make a profit.",
                    ])}
                    ${tip(`Not sure what something sells for? If you already own one, tap Sell, pick it and read the Price check. If it usually sells for less than ${fmt(breakEven(100, c))} for every 100 you'd spend, don't buy it to flip.`)}
                    ${go("#/shop?sort=price_low", "Find cheap listings")}`,
            },
            {
                id: "earn-with-skills",
                label: "Earn With Your Skills",
                body: () => `<p>You don't need any items to earn. On Formhire, people pay for things you make.</p>
                    ${list([
                        "<b>Offer what you're already good at:</b> drawing, pixel art, music, coding or testing games.",
                        "<b>Start cheap, then raise your price.</b> Your first few good reviews are worth more than a high price.",
                        "<b>Add three tiers.</b> Some people will pick the bigger one.",
                        "<b>Deliver early.</b> Buyers can sort by fastest delivery and top rated.",
                        "<b>Check the Request Board.</b> People post jobs with a reward. Send in your best work, and the winner gets paid.",
                        "<b>Take pool shares.</b> Formhire payments in shares aren't taxed.",
                    ])}
                    ${go("#/formhire/new", "Offer a service")}`,
            },
            {
                id: "reputation",
                label: "Build a Good Name",
                body: () => `<p>Your stars show next to your name on every listing and service, on both sites. People buy from sellers they trust.</p>
                    ${list([
                        "Describe things honestly, so nobody is let down.",
                        "Pay quickly. Not paying gives you a 1-star rating.",
                        "Rate people you buy from. It helps them, and rating 10 sellers earns the Critic achievement.",
                        "Add a profile picture so people remember you.",
                        "Answer offers and messages quickly.",
                    ])}
                    ${h("Free rewards")}
                    <p>Achievements unlock colors that can't be bought. You earn one for your first purchase, your first sale and your first service. See them at the bottom of the Color Shop.</p>
                    ${go("#/colors", "See my achievements")}`,
            },
            {
                id: "mistakes",
                label: "Mistakes That Lose Digipogs",
                body: (c) => `${list([
                    "<b>Forgetting the fees.</b> Buying at 100 and selling at 110 loses digipogs.",
                    "<b>Getting carried away in an auction.</b> Set a max bid and walk away.",
                    `<b>Promoting cheap items.</b> 50 impressions cost ${fmt(50 * c.promote.pogsPerImpression)} digipogs. Only promote something if the profit covers it.`,
                    "<b>Starting an auction too low on something rare.</b> If only one person bids, you have to sell at that price.",
                    "<b>Spending everything.</b> Keep some digipogs so you can grab a good deal.",
                    "<b>Dealing outside Fbay.</b> Escrow can't protect you there.",
                ])}
                ${warn("Nothing here is guaranteed. Prices go up and down, so don't spend digipogs you need for something else.")}`,
            },
        ],
    },
    {
        id: "formhire",
        label: "Formhire",
        icon: "star",
        about: "Hire someone, offer a service, or post a request.",
        topics: [
            {
                id: "buttons",
                label: "What the Buttons Do",
                body: () => `${h("Top bar")}${buttons([
                    [nav("Browse"), "Browse", "Every service. Filter by category, highest price and most days to deliver.", "#/formhire/browse"],
                    [nav("Requests"), "Requests", "Jobs people posted with a reward.", "#/formhire/requests"],
                    [nav("Offer a Service"), "Offer a Service", "Post something you can do for digipogs.", "#/formhire/new"],
                    [nav("My Formhire"), "My Formhire", "Your orders, orders for you, your services and your requests.", "#/formhire/orders"],
                ])}
                ${h("On a service")}
                ${buttons([
                    [btn("Order", "primary"), "Order", "Pick a tier first if there are several. You tell the seller what you need, and nothing is charged yet."],
                    [btn("Pause new orders"), "Pause new orders", "On your own service, stops new orders while you're busy."],
                    [btn("Edit service"), "Edit service", "Changes your title, prices, tiers or pictures."],
                    [btn("Remove service", "danger"), "Remove service", "Takes your service down."],
                ])}
                ${h("On an order")}
                ${buttons([
                    [btn("Accept order", "primary"), "Accept order", "The seller agrees to do it, and the delivery clock starts."],
                    [btn("Decline", "danger"), "Decline", "The seller says no, and can give a reason."],
                    [btn("Send", "primary"), "Send", "Messages the other person on this order."],
                    [btn("Approve &amp; pay", "primary"), "Approve &amp; pay", "The buyer is happy, and pays with their PIN."],
                    [btn("Ask for changes (5 left)"), "Ask for changes", "Sends the work back to be fixed. You can do this up to 5 times per order."],
                    [btn("Cancel order", "danger"), "Cancel order", "Either person can cancel before the work is delivered. Nothing is charged."],
                ])}`,
            },
            {
                id: "order",
                label: "Order Something",
                body: (c) => `${steps([
                    ["Find a service", "Browse by category, or set a max price and max days."],
                    ["Pick a tier and tap Order", "Say exactly what you want: size, colors, style and what it's for. Your PIN is checked, but <b>nothing is charged</b>."],
                    ["Wait for the seller to accept", "Then use the messages on the order to share ideas."],
                    ["Check the work", "When it's delivered, tap a picture to see it at full size, or open the link. Ask for changes if it isn't right. Tap <b>Download</b> to save the original."],
                    ["Approve and pay", `You have ${c.paymentHours} hours to pay after it's delivered. Leave a rating too.`],
                ])}
                ${warn("If you don't pay in time, the seller can report it. You'd get a 1-star rating and be banned from Formhire until you pay.")}
                ${go("#/formhire/browse", "Browse services")}`,
            },
            {
                id: "offer",
                label: "Offer a Service",
                body: () => `${steps([
                    ["Tap Offer a Service", "It's in the Formhire top bar."],
                    ["Say what you'll do", "Give it a clear title, like <i>I will draw your avatar</i>, pick a category, and explain what's included."],
                    ["Set your tiers", "Basic is required. Standard and Premium are optional, and each has its own price and number of days."],
                    ["Add pictures", "Show up to 4. The first one is the cover."],
                    ["Tap Post Service", "Your service shows up in Browse right away.", btn("Post Service", "primary")],
                    ["When an order comes in", "Accept it, do the work, then tap <b>Add pictures</b> to send up to 6 pictures at full quality (10 MB each). For anything else, like music or a game, paste a link. You're paid when the buyer approves."],
                ])}
                ${tip("Give yourself an extra day. Delivering early makes people happy, and delivering late doesn't.")}
                ${go("#/formhire/new", "Offer a service")}`,
            },
            {
                id: "requests",
                label: "Request Board",
                body: () => `${h("Post a request")}
                ${steps([
                    ["Say what you need", "Give it a title, the details, a reward and a deadline. The reward isn't taken until you pick a winner."],
                    ["Get entries", "Anyone can send one in with pictures or a link to their work. Only you can see them until you pick."],
                    ["Pick a winner", "You can pick any time. After the deadline you have 3 days, or it counts as not paying."],
                ])}
                <p>Need more time? Tap <b>Extend deadline</b>. A request can stay open for up to 30 days in total.</p>
                ${h("Win a request")}
                ${list(["Read the details twice and do exactly what they ask.", "Send your entry in early. You can still change it until the deadline.", "Only one person wins, so pick requests you'd enjoy doing anyway."])}
                ${go("#/formhire/requests", "Open the Request Board")}`,
            },
        ],
    },
];

/* A small calculator, in the fees and flipping topics. */

function calculator(kind, label, start) {
    return `<div class="help-calc" data-calc="${kind}"><label>${label} <input class="field" type="number" min="1" max="10000000" step="1" value="${start}" inputmode="numeric"> digipogs</label><p aria-live="polite"></p></div>`;
}

function calculatorText(kind, n, c) {
    if (!Number.isInteger(n) || n < 1 || n > 10_000_000) return "Type a whole number.";
    if (kind === "keep") return `You keep about <b>${fmt(sellerKeeps(n, c))} digipogs</b>. The other ${fmt(n - sellerKeeps(n, c))} go to Fbay's sales tax and Formbar's transfer tax.`;
    const even = breakEven(n, c);
    const goal = breakEven(Math.ceil(n * 1.2), c);
    return `Sell it for at least <b>${fmt(even)} digipogs</b> to get your digipogs back. To make about 20% profit, sell it for <b>${fmt(goal)}</b>.`;
}

/* The page */

/**
 * @param {{chrome: Function, view: HTMLElement, config: Object}} app
 * @param {string[]} parts - The path after "help": [menu, topic].
 * @param {"fbay"|"formhire"} site
 */
export function renderHelp({ chrome, view, config }, parts, site) {
    const base = site === "formhire" ? "#/formhire/help" : "#/help";
    const menu = MENUS.find((m) => m.id === parts[0]);
    if (!menu) {
        chrome({ title: "Tutorial", back: site === "formhire" ? "#/formhire" : "#/", backLabel: "Home" });
        view.innerHTML = `<div class="help-home">
            <p class="help-intro">Pick a menu to get started. New here? Begin with <a href="${base}/start/basics">The Basics</a>.</p>
            <div class="help-menus">${MENUS.map(
                (m) => `<div class="panel help-menu"><a class="help-menu-head" href="${base}/${m.id}"><span class="help-menu-icon">${icon(m.icon, { size: 34 })}</span><span><b>${m.label}</b><span class="muted">${m.about}</span></span></a>
                <ul>${m.topics.map((t) => `<li><a href="${base}/${m.id}/${t.id}">${t.label}</a></li>`).join("")}</ul></div>`
            ).join("")}</div>
        </div>`;
        return;
    }
    const topic = menu.topics.find((t) => t.id === parts[1]) || menu.topics[0];
    const all = MENUS.flatMap((m) => m.topics.map((t) => ({ href: `${base}/${m.id}/${t.id}`, label: t.label, topic: t })));
    const at = all.findIndex((t) => t.topic === topic);
    chrome({ title: "Tutorial", back: base, backLabel: "All Menus" });
    view.innerHTML = `<div class="help-layout">
        <nav class="panel help-side" aria-label="Tutorial menus">${MENUS.map((m) => {
            const open = m === menu;
            return `<div class="help-side-menu${open ? " open" : ""}"><a class="help-side-head" href="${base}/${m.id}">${icon(m.icon, { size: 22 })}<span>${m.label}</span></a>${
                open ? `<ul>${m.topics.map((t) => `<li><a href="${base}/${m.id}/${t.id}"${t === topic ? ` class="on" aria-current="page"` : ""}>${t.label}</a></li>`).join("")}</ul>` : ""
            }</div>`;
        }).join("")}</nav>
        <article class="panel help-topic">
            <div class="muted help-crumb">${menu.label}</div>
            <h2>${topic.label}</h2>
            ${topic.body(config)}
            <div class="help-next">
                ${at > 0 ? `<a class="btn" href="${all[at - 1].href}"><span aria-hidden="true">‹</span> ${all[at - 1].label}</a>` : "<span></span>"}
                ${at < all.length - 1 ? `<a class="btn" href="${all[at + 1].href}">${all[at + 1].label} <span aria-hidden="true">›</span></a>` : "<span></span>"}
            </div>
        </article>
    </div>`;
    $("#help-rules") && ($("#help-rules").onclick = () => showRules(config));
    view.querySelectorAll("[data-calc]").forEach((el) => {
        const input = el.querySelector("input");
        const draw = () => (el.querySelector("p").innerHTML = calculatorText(el.dataset.calc, Number(input.value), config));
        input.oninput = draw;
        draw();
    });
}
