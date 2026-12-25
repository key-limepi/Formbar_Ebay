/**
 * Accent colors: turn every purple in a stylesheet to another hue.
 *
 * Fbay's look is built from dozens of shades of one purple (OKLCH hue about 303), from the bright
 * buttons to the purple-tinted greys of dark mode. Each of those keeps its OKLCH lightness and
 * chroma and only its hue moves, so a blue or green Fbay has the same contrast as the purple one.
 * Colors that aren't in the purple family (the blues, greens and reds used for links, "good" and
 * "bad") are left alone. When a turned color can't be shown on a screen at full strength it's
 * made a little less colorful, never lighter or darker.
 */

/** Fbay purple's OKLCH hue, and how far either side of it still counts as "Fbay purple". */
const PURPLE_HUE = 303;
const PURPLE_RANGE = [286, 312];

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLinear = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

/** @param {number} r @param {number} g @param {number} b - 0 to 255. @returns {[number, number, number]} L, C, H */
function rgbToOklch(r, g, b) {
    [r, g, b] = [r, g, b].map((v) => toLinear(v / 255));
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
    const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
    return [L, Math.hypot(A, B), ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360];
}

/** @returns {[number, number, number]|null} 0-1 sRGB, or null when it can't be shown on a screen. */
function oklchToRgb(L, C, H) {
    const h = (H * Math.PI) / 180;
    const A = C * Math.cos(h);
    const B = C * Math.sin(h);
    const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
    const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
    const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
    const rgb = [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
    if (rgb.some((v) => v < -0.0005 || v > 1.0005)) return null;
    return rgb.map((v) => fromLinear(Math.min(1, Math.max(0, v))));
}

/**
 * One color, turned to `hue` if it's one of Fbay's purples.
 * @param {number} r @param {number} g @param {number} b - 0 to 255.
 * @param {number} hue - The OKLCH hue Fbay purple turns into.
 * @returns {[number, number, number]|null} The new 0-255 color, or null to leave it alone.
 */
function turnColor(r, g, b, hue) {
    const [L, C, H] = rgbToOklch(r, g, b);
    if (C < 0.01 || H < PURPLE_RANGE[0] || H > PURPLE_RANGE[1]) return null;
    const newHue = (H - PURPLE_HUE + hue + 360) % 360;
    // Same lightness; as much of the same colorfulness as a screen can show at that hue.
    let lo = 0;
    let hi = C;
    let rgb = oklchToRgb(L, C, newHue);
    if (!rgb) {
        for (let i = 0; i < 24; i++) {
            const mid = (lo + hi) / 2;
            if (oklchToRgb(L, mid, newHue)) lo = mid;
            else hi = mid;
        }
        rgb = oklchToRgb(L, lo, newHue);
    }
    return rgb.map((v) => Math.round(v * 255));
}

const hex2 = (n) => n.toString(16).padStart(2, "0");

/** Is this one of Fbay's purples? */
function isPurple(r, g, b) {
    const [, C, H] = rgbToOklch(r, g, b);
    return C >= 0.01 && H >= PURPLE_RANGE[0] && H <= PURPLE_RANGE[1];
}

/**
 * The rainbow accent: every purple becomes a relative OKLCH color whose hue is turned by
 * --fbay-rainbow, which keeps going round (RAINBOW_SECONDS for a full turn, in RAINBOW_STEPS
 * steps so the page isn't restyled every frame). Starts and ends on Fbay purple, and stays purple
 * for people who ask their device for less motion.
 */
const RAINBOW_SECONDS = 18;
const RAINBOW_STEPS = 90;
const RAINBOW_CSS = `
@property --fbay-rainbow { syntax: "<number>"; inherits: true; initial-value: 0; }
@keyframes fbay-rainbow { to { --fbay-rainbow: 360; } }
:root { animation: fbay-rainbow ${RAINBOW_SECONDS}s steps(${RAINBOW_STEPS}) infinite; }
@media (prefers-reduced-motion: reduce) { :root { animation: none; } }
`;

/** @param {string} color - Any CSS color. */
const rainbowColor = (color) => `oklch(from ${color} l c calc(h + var(--fbay-rainbow, 0)))`;

/**
 * Accents that sweep back and forth between two OKLCH hues instead of going all the way round,
 * easing at each end. Purples become `from` plus --fbay-sweep, which glides to `to` and back.
 */
const SWEEPS = {
    // Northern lights: green, through teal and blue, to violet.
    aurora: { from: 150, to: 300, seconds: 9 },
    // Coral red through orange to gold.
    sunset: { from: 18, to: 88, seconds: 7 },
    // Deep blue up to bright cyan.
    ocean: { from: 265, to: 195, seconds: 6 },
    // Bubblegum pink to peach.
    candy: { from: 330, to: 410, seconds: 5 },
    // Tropical water: teal to clear blue.
    lagoon: { from: 170, to: 235, seconds: 6 },
    // Raspberry to plum.
    berry: { from: 345, to: 300, seconds: 6 },
    // Fresh mint to lime.
    mint: { from: 165, to: 125, seconds: 5 },
    // Red flickering to yellow.
    flame: { from: 25, to: 85, seconds: 3 },
    // Achievement accents (lib/achievements.js).
    // Deep jade green to sea green.
    jade: { from: 150, to: 180, seconds: 6 },
    // Lime to lemon to orange.
    citrus: { from: 125, to: 55, seconds: 5 },
    // Royal blue to regal magenta, through violet.
    royal: { from: 255, to: 335, seconds: 8 },
    // Dusk: gold sinking through red to evening pink.
    twilight: { from: 75, to: -30, seconds: 9 },
};

/** Each new hue redraws the whole page, so a sweep moves on this many times a second, not on every screen refresh. */
const SWEEP_STEPS_PER_SECOND = 5;

/** The keyframes of a sweep: held steps that ease in and out, from 0 to `turn` degrees. */
function sweepKeyframes(turn, seconds) {
    const steps = Math.round(seconds * SWEEP_STEPS_PER_SECOND);
    return Array.from({ length: steps + 1 }, (_, i) => {
        const eased = (1 - Math.cos((i / steps) * Math.PI)) / 2;
        return `${((i / steps) * 100).toFixed(2)}% { --fbay-sweep: ${(eased * turn).toFixed(2)}; }`;
    }).join(" ");
}

/** @param {{from: number, to: number, seconds: number}} s */
const sweepCss = (s) => `
@property --fbay-sweep { syntax: "<number>"; inherits: true; initial-value: 0; }
@keyframes fbay-sweep { ${sweepKeyframes(s.to - s.from, s.seconds)} }
:root { animation: fbay-sweep ${s.seconds}s step-end infinite alternate; }
@media (prefers-reduced-motion: reduce) { :root { animation: none; } }
`;

/**
 * @param {string} text - A stylesheet or an SVG.
 * @param {"css"|"svg"} type
 */
function rainbowize(text, type) {
    return animate(text, type, rainbowColor, RAINBOW_CSS);
}

/**
 * Every purple in a stylesheet or SVG turned into a moving color.
 * @param {string} text
 * @param {"css"|"svg"} type
 * @param {(color: string) => string} colorOf - The moving color for a purple.
 * @param {string} css - The animation that moves it.
 */
function animate(text, type, colorOf, css) {
    const rainbowColor = colorOf;
    const RAINBOW_CSS = css;
    const out = text.replace(/#([0-9a-f]{6}|[0-9a-f]{3})\b|rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*([\d.]+%?)\s*)?\)/gi, (match, hex, r, g, b, a) => {
        if (hex) {
            const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
            return isPurple(...[0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16))) ? rainbowColor(`#${full}`) : match;
        }
        if (!isPurple(Number(r), Number(g), Number(b))) return match;
        return rainbowColor(`rgb(${r} ${g} ${b}${a !== undefined ? ` / ${a}` : ""})`);
    });
    if (type === "svg") {
        // Inside the logo, purple fills go in a style so the colors (and the animation) apply.
        return out
            .replace(/fill="(oklch\(from [^"]*\))"(\s+)style="/g, 'style="fill: $1; ')
            .replace(/fill="(oklch\(from [^"]*\))"/g, 'style="fill: $1"')
            .replace(/<\/svg>\s*$/, `<style><![CDATA[${RAINBOW_CSS}]]></style></svg>`);
    }
    return `${out}\n${RAINBOW_CSS}`;
}

/**
 * A stylesheet (or SVG) with every Fbay purple turned to `hue`.
 * @param {string} css
 * @param {number|"rainbow"} hue - OKLCH hue (Fbay purple is 303, which changes nothing), or
 *   "rainbow" for the always-cycling accent.
 * @param {"css"|"svg"} [type]
 * @returns {string}
 */
function recolorCss(css, hue, type = "css") {
    if (hue === "rainbow") return rainbowize(css, type);
    if (Object.hasOwn(SWEEPS, hue)) {
        const s = SWEEPS[hue];
        return animate(css, type, (color) => `oklch(from ${color} l c calc(${s.from} + var(--fbay-sweep, 0)))`, sweepCss(s));
    }
    if (Math.round(hue) === PURPLE_HUE) return css;
    return css.replace(/#([0-9a-f]{6}|[0-9a-f]{3})\b|(rgba?\(\s*)(\d{1,3})(\s*,\s*)(\d{1,3})(\s*,\s*)(\d{1,3})/gi, (match, hex, open, r, s1, g, s2, b) => {
        if (hex) {
            const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
            const turned = turnColor(...[0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)), hue);
            return turned ? `#${turned.map(hex2).join("")}` : match;
        }
        const turned = turnColor(Number(r), Number(g), Number(b), hue);
        return turned ? `${open}${turned[0]}${s1}${turned[1]}${s2}${turned[2]}` : match;
    });
}

/** Fbay purple turned to `hue`, as a hex color (for swatches). */
function accentSwatch(hue) {
    if (hue === "rainbow") return "conic-gradient(#e0423f, #d96a1c, #c9b400, #2f9b3a, #13998a, #1c93c9, #3a6bea, #9b4dea, #d93fa8, #e0423f)";
    if (Object.hasOwn(SWEEPS, hue)) {
        const { from, to } = SWEEPS[hue];
        return `linear-gradient(135deg, ${recolorCss("#9b4dea", from)}, ${recolorCss("#9b4dea", (from + to) / 2)}, ${recolorCss("#9b4dea", to)})`;
    }
    return recolorCss("#9b4dea", hue);
}

module.exports = { recolorCss, accentSwatch, PURPLE_HUE };
