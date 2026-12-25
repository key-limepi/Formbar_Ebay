// Player settings (theme, music, sound effects), saved in this browser.

const STORAGE_KEY = "fbay.settings";

/**
 * @typedef {Object} Settings
 * @property {"light"|"dark"|"system"} theme
 * @property {boolean} music - Background music on or off.
 * @property {number} musicVolume - 0 to 100.
 * @property {boolean} sfx - Sound effects on or off.
 * @property {number} sfxVolume - 0 to 100.
 * @property {"list"|"grid"} listingView - How listings show in the Shop and on Fbay profiles.
 */

/** @type {Settings} */
const DEFAULTS = { theme: "light", music: true, musicVolume: 50, sfx: true, sfxVolume: 50, listingView: "list" };

/** @type {Settings} */
let current = load();

/**
 * Read saved settings, falling back to the defaults for anything missing or broken.
 * @returns {Settings}
 */
function load() {
    try {
        const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
        return { ...DEFAULTS, ...saved };
    } catch {
        return { ...DEFAULTS };
    }
}

/**
 * Current settings.
 * @returns {Settings}
 */
export function getSettings() {
    return current;
}

/**
 * Change some settings, save them and apply them right away.
 * Fires a "fbay:settings" event on window so other modules can react.
 * @param {Partial<Settings>} changes
 * @returns {Settings}
 */
export function updateSettings(changes) {
    current = { ...current, ...changes };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
    applyTheme();
    window.dispatchEvent(new CustomEvent("fbay:settings", { detail: current }));
    return current;
}

const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

/** Put the chosen theme on the page ("Match my device" follows the system setting). */
export function applyTheme() {
    const dark = current.theme === "dark" || (current.theme === "system" && darkQuery.matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
}

darkQuery.addEventListener("change", () => {
    if (current.theme === "system") applyTheme();
});

applyTheme();
