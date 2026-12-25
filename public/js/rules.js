// The Fbay and Formhire rules: the pop-up behind Review Rules in Settings, and the pop-up everyone has to agree to
// once before using either site. To change a rule, edit rules().

import { esc, dialog, errorDialog } from "./ui.js";

/** Set once someone using this browser signed out has agreed. */
const AGREED_KEY = "fbay.rulesAgreed";
/** Set while that agreement hasn't been saved to an account yet. The next account to sign in gets it. */
const UNCLAIMED_KEY = "fbay.rulesUnclaimed";

/**
 * The rules, in order: what each one means, and how long breaking it can get you banned. The
 * automatic lengths match lib/moderation.js (words), lib/admin.js (auctions) and lib/penalties.js
 * (Formhire), and admins pick from BAN_LENGTHS in app.js, so change them together.
 * @param {number} hours - How long a buyer has to pay.
 */
const rules = (hours) => [
    {
        rule: "Keep it school appropriate",
        means: "No swearing, slurs, bullying or anything you wouldn't show a teacher. This covers everything you write and every picture you add. Phone numbers, emails and other contact info aren't allowed either, and get blocked.",
        ban: "Inappropriate words are an automatic <b>2-hour ban</b> from Fbay and Formhire. For worse or repeated cases, an admin can ban you for longer, up to <b>permanently</b>.",
    },
    {
        rule: 'No "Shill Bidding"',
        means: `Shill bidding is bidding on an auction when you don't plan to pay, like bidding to push up the price for a friend. If you win and don't pay within ${hours} hours, it counts as shill bidding.`,
        ban: "You get a 1-star rating and are banned from Fbay <b>until you pay</b>. If you don't pay within a week, the sale is canceled and the ban is <b>permanent</b> unless an admin lifts it.",
    },
    {
        rule: "No false advertising",
        means: "Your title, description, pictures and ads have to match what people really get. Don't promise things you can't deliver, on Fbay or Formhire.",
        ban: "An admin can remove your listing, service or ad and ban you for <b>1 hour up to permanently</b>, depending on how serious it is.",
    },
    {
        rule: "Pay your dues",
        means: `Pay for what you agreed to: items you won or made a deal on, Formhire work that was delivered, and rewards on requests you posted. You usually have ${hours} hours, or 3 days after a request ends to pick a winner and pay.`,
        ban: "Not paying gives you a 1-star rating. On Formhire you're also banned from Formhire <b>until you pay</b> everything you owe. For an auction, see Rule 2.",
    },
    {
        rule: "No misusing image permissions and/or gifs.",
        means: "Only use pictures and GIFs to show what you're selling or offering, or as your profile picture. Don't use them to be inappropriate, to trick or annoy people, or to pass off someone else's work as yours.",
        ban: "An admin can remove the listing or service and ban you for <b>1 hour up to permanently</b>, depending on how serious it is.",
    },
];

/**
 * @param {{paymentHours?: number}} [config] - From /api/config.
 * @returns {string} HTML list.
 */
function rulesHTML(config) {
    const list = rules(config?.paymentHours ?? 24)
        .map((r, i) => `<li><h4>Rule ${i + 1}: ${esc(r.rule)}</h4><p>${r.means}</p><p class="rules-ban"><b>If you break it:</b> ${r.ban}</p></li>`)
        .join("");
    return `<ul class="rules-list">${list}</ul><p class="rules-appeal">Think a ban was a mistake? You can appeal it once, and an admin will look at it.</p>`;
}

/** The rules in a scrolling box, for the pop-ups. */
const rulesBox = (config) => `<div class="rules-box" tabindex="0" role="region" aria-label="Rules">${rulesHTML(config)}</div>`;

/** Read the rules again, from Settings. */
export function showRules(config) {
    return dialog({ title: "Fbay and Formhire rules", left: true, body: rulesBox(config) });
}

let ready;
/** Resolves once the rules are agreed to, so other first-visit pop-ups can wait their turn. */
export const rulesAgreed = new Promise((resolve) => (ready = resolve));

/**
 * Ask for agreement to the rules if it hasn't been given yet. Signed in, the account remembers it
 * (so it holds on every device); signed out, this browser does, and passes it on to the first
 * account that signs in here, so nobody is asked twice.
 * @param {{user: Object|null, config: Object, api: Function}} opts
 * @returns {Promise<void>}
 */
export async function askRules({ user, config, api }) {
    const save = async () => {
        await api("POST", "/me/rules");
        user.rulesAgreed = true;
        localStorage.removeItem(UNCLAIMED_KEY);
    };
    if (user ? user.rulesAgreed : localStorage.getItem(AGREED_KEY)) return ready();
    if (user && localStorage.getItem(UNCLAIMED_KEY)) {
        try {
            await save();
            return ready();
        } catch {
            // Couldn't save it: ask instead.
        }
    }
    // Nothing behind the pop-up can be used until they agree, by mouse or keyboard.
    const behind = [...document.body.children].filter((el) => !el.inert && el.id !== "splash");
    behind.forEach((el) => (el.inert = true));
    await dialog({
        title: "Fbay and Formhire rules",
        left: true,
        dismissable: false,
        actions: [],
        body: `<p>Please read and agree to the rules before you start. You only have to do this once.</p>
            ${rulesBox(config)}
            <label class="check rules-check"><input type="checkbox" id="rules-check"> I have read the rules and agree to follow them</label>
            <div class="actions"><button type="button" class="btn primary" id="rules-agree" disabled>Agree and Continue</button></div>`,
        onMount: (root, close) => {
            const check = root.querySelector("#rules-check");
            const agree = root.querySelector("#rules-agree");
            check.onchange = () => (agree.disabled = !check.checked);
            agree.onclick = async () => {
                agree.disabled = true;
                try {
                    if (user) await save();
                    else {
                        localStorage.setItem(AGREED_KEY, "1");
                        localStorage.setItem(UNCLAIMED_KEY, "1");
                    }
                    close(true);
                } catch (err) {
                    await errorDialog(err);
                    agree.disabled = !check.checked;
                }
            };
        },
    });
    behind.forEach((el) => (el.inert = false));
    ready();
}
