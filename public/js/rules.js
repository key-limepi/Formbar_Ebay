// The Fbay and Formhire rules: the list shown in Settings, and the pop-up everyone has to agree to
// once before using either site. To change a rule, edit rulesHTML().

import { dialog, errorDialog } from "./ui.js";

/** Set once someone using this browser signed out has agreed. */
const AGREED_KEY = "fbay.rulesAgreed";
/** Set while that agreement hasn't been saved to an account yet. The next account to sign in gets it. */
const UNCLAIMED_KEY = "fbay.rulesUnclaimed";

/**
 * @param {{paymentHours?: number}} [config] - From /api/config.
 * @returns {string} HTML list.
 */
export function rulesHTML(config) {
    const hours = config?.paymentHours ?? 24;
    return `<ol class="rules-list">
        <li><b>Be kind.</b> No bullying, slurs or inappropriate words. The filter blocks them and bans you from Fbay and Formhire for 2 hours.</li>
        <li><b>Keep contact info private.</b> Don't share phone numbers, email addresses or other ways to contact you. Talk on Fbay and Formhire.</li>
        <li><b>Be honest.</b> Describe items and services as they really are, and leave fair ratings.</li>
        <li><b>Only bid, buy or order if you mean it.</b> When you win or a deal is made, you have ${hours} hours to pay.</li>
        <li><b>Pay what you owe.</b> Not paying gives you a 1-star rating. Not paying for an auction you won also bans you from Fbay, and not paying on Formhire bans you from Formhire.</li>
        <li><b>No fake bids.</b> Don't bid just to push up a price, for yourself or a friend.</li>
        <li><b>On Formhire, do the work you agreed to.</b> Deliver your own work on time, and pay for work you approve.</li>
        <li><b>Keep deals on the site.</b> Don't pay or trade outside Fbay and Formhire, where nothing is protected.</li>
        <li><b>Never share your Formbar PIN.</b> Only type it on the PIN keypad.</li>
        <li><b>Report problems.</b> Use Report if someone breaks a rule. Admins can remove listings and services and ban accounts. If you're banned, you can appeal once.</li>
    </ol>`;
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
            <div class="rules-box" tabindex="0" role="region" aria-label="Rules">${rulesHTML(config)}</div>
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
