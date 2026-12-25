// Colors from the Color Shops: the mascot's color and the accent color. Fbay and Formhire each
// have their own shop, with their own colors on (a color bought in one is owned in both).
//
// Market's colors are hue shifts of her own pictures: every pixel keeps its saturation, lightness
// and transparency, and only its hue turns. The pictures are never redrawn or resized; the shifted
// copies are made here in the browser and used in place of the originals.
// The accent color comes from the server: it sends Fbay's stylesheets with every purple turned to
// the signed-in person's color (lib/accent.js), so changing it only means loading them again.

const STORAGE_KEY = "fbay.colors";

/** @type {Map<string, Promise<string>>} "<src>|<turn>" -> URL of the shifted copy */
const shifted = new Map();

/**
 * A copy of a picture with every pixel's hue turned by `turn` degrees (HSL), nothing else changed.
 * @param {string} src - Same-site picture URL.
 * @param {number|"black"|"white"} turn - Degrees; 0 gives back the original. "black" and "white"
 *   make it grey instead (see monoPixels).
 * @returns {Promise<string>} URL of the copy.
 */
export function hueShifted(src, turn) {
    if (turn === "black" || turn === "white") return recolored(src, turn, (px) => monoPixels(px, turn === "white"));
    // The moving effects, as their first frame (the mascot animates them: see effectFrame).
    if (Object.hasOwn(EFFECTS, turn)) return effectFrame(src, turn, 0);
    if (Object.hasOwn(STILLS, turn)) return recolored(src, turn, STILLS[turn]);
    turn = ((Math.round(turn) % 360) + 360) % 360;
    if (!turn) return Promise.resolve(src);
    return recolored(src, turn, (px) => shiftPixels(px, turn / 360));
}

/**
 * A recolored copy of a picture, made once and reused.
 * @param {string} src
 * @param {number|string} tag - What makes this copy different from others of the same picture.
 * @param {(px: Uint8ClampedArray, width: number, height: number) => void} paint
 * @returns {Promise<string>} URL of the copy.
 */
function recolored(src, tag, paint) {
    const key = `${src}|${tag}`;
    if (!shifted.has(key)) {
        shifted.set(
            key,
            new Promise((resolve, reject) => {
                const img = new Image();
                img.onload = () => {
                    const canvas = document.createElement("canvas");
                    canvas.width = img.naturalWidth;
                    canvas.height = img.naturalHeight;
                    const ctx = canvas.getContext("2d");
                    ctx.drawImage(img, 0, 0);
                    const data = ctx.getImageData(0, 0, canvas.width, canvas.height);
                    paint(data.data, canvas.width, canvas.height);
                    ctx.putImageData(data, 0, 0);
                    canvas.toBlob((blob) => (blob ? resolve(URL.createObjectURL(blob)) : reject(new Error("Couldn't recolor"))), "image/png");
                };
                img.onerror = () => reject(new Error(`Couldn't load ${src}`));
                img.src = src;
            }).catch((err) => {
                shifted.delete(key);
                throw err;
            })
        );
    }
    return shifted.get(key);
}

/**
 * The Black and White colors: every pixel goes grey, keeping how light it is compared with the
 * rest (darker for Black, lighter for White), and its transparency. The white face stays white on
 * Black and turns black on White, so it still shows.
 * @param {Uint8ClampedArray} px
 * @param {boolean} white
 */
function monoPixels(px, white) {
    for (let i = 0; i < px.length; i += 4) {
        if (!px[i + 3]) continue;
        const r = px[i] / 255;
        const g = px[i + 1] / 255;
        const b = px[i + 2] / 255;
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const l = (max + min) / 2;
        const s = max === min ? 0 : (max - min) / (1 - Math.abs(2 * l - 1));
        // The face: white (or nearly) and colorless.
        const face = l > 0.85 && s < 0.25;
        // Market's pink bow (hue about 290-300, just past her purple body's 260-280) goes the
        // other way: white on Shadow, black on Ghost.
        let h = 0;
        if (max !== min) {
            const d = max - min;
            h = (((max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) + 6) % 6) * 60;
        }
        const bow = !face && s > 0.25 && h >= 283 && h < 340;
        const light = (x) => 0.6 + x * 0.42;
        const dark = (x) => x * 0.38;
        const v = face ? (white ? 1 - l : l) : bow ? (white ? dark(l) : light(l)) : white ? light(l) : dark(l);
        px[i] = px[i + 1] = px[i + 2] = Math.round(Math.min(1, v) * 255);
    }
}

/**
 * Recolor every pixel through HSL: `fn` gets each one's hue (0-1), saturation, lightness and
 * position, and gives back a new [hue, saturation, lightness], or null to leave it. Transparency
 * is always kept.
 * @param {Uint8ClampedArray} px
 * @param {number} w
 * @param {(h: number, s: number, l: number, x: number, y: number) => number[]|null} fn
 */
function mapPixels(px, w, fn) {
    for (let i = 0; i < px.length; i += 4) {
        if (!px[i + 3]) continue;
        const r = px[i] / 255;
        const g = px[i + 1] / 255;
        const b = px[i + 2] / 255;
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const d = max - min;
        const l = (max + min) / 2;
        const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
        let h = 0;
        if (d) h = (((max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) + 6) % 6) / 6;
        const p = i / 4;
        const out = fn(h, s, l, p % w, Math.floor(p / w));
        if (!out) continue;
        const [hh, ss, ll] = [((out[0] % 1) + 1) % 1, Math.max(0, Math.min(1, out[1])), Math.max(0, Math.min(1, out[2]))];
        const c = (1 - Math.abs(2 * ll - 1)) * ss;
        const x = c * (1 - Math.abs(((hh * 6) % 2) - 1));
        const m = ll - c / 2;
        const [rr, gg, bb] = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][Math.floor(hh * 6)] || [c, x, 0];
        px[i] = Math.round((rr + m) * 255);
        px[i + 1] = Math.round((gg + m) * 255);
        px[i + 2] = Math.round((bb + m) * 255);
    }
}

/** The face: white (or nearly) and colorless. Effects leave it as it is. */
const isFace = (s, l) => l > 0.85 && s < 0.25;

/**
 * Solid Gold, one pixel: the body turns to polished gold, darker shades going to deep bronze and
 * the lightest to a pale shine, and the bow to a rich ruby so it still stands out. `glint` (0-1)
 * brightens it, for the shine that sweeps across.
 */
function goldColor(h, s, l, glint) {
    // Market's bow is the pink part (hue about 283-340 degrees).
    const bow = s > 0.25 && h * 360 >= 283 && h * 360 < 340;
    if (bow) return [350 / 360, 0.85, l * 0.8 + glint * 0.25];
    // Stretch the shading so the metal has real highlights and shadows. A bit darker overall, so
    // her white face stands out.
    const ll = Math.min(0.85, Math.max(0.1, (l - 0.5) * 1.6 + 0.44));
    return [(38 + ll * 14) / 360, 0.95 - ll * 0.25, Math.min(0.95, ll + glint * 0.4)];
}

/**
 * The moving mascot effects. Each is a loop of `frames` pictures, shown `ms` apart; the mascot
 * steps through them (public/js/mascot.js). `paint` makes frame `i` of a picture.
 */
/**
 * The special colors that stand still but aren't a single hue. Each recolors a picture's pixels.
 * The white face stays as it is, except on Negative.
 */
const STILLS = {
    // Soft and light, the same colors with most of their strength taken out.
    pastel: (px, w) => mapPixels(px, w, (h, s, l) => (isFace(s, l) ? null : [h, s * 0.5, 0.6 + l * 0.22])),
    // Glowing electric cyan at full strength, with the bow in hot pink.
    neon: (px, w) =>
        mapPixels(px, w, (h, s, l) => {
            if (isFace(s, l)) return null;
            const bow = s > 0.25 && h * 360 >= 283 && h * 360 < 340;
            return [(bow ? 320 : 182) / 360, 1, Math.min(0.75, 0.38 + l * 0.4)];
        }),
    // An old photo: everything in warm browns.
    sepia: (px, w) => mapPixels(px, w, (h, s, l) => (isFace(s, l) ? [38 / 360, 0.35, 0.88] : [32 / 360, 0.45, 0.15 + l * 0.7])),
    // A photo negative: every color flipped, the face too.
    negative: (px) => {
        for (let i = 0; i < px.length; i += 4) {
            if (!px[i + 3]) continue;
            px[i] = 255 - px[i];
            px[i + 1] = 255 - px[i + 1];
            px[i + 2] = 255 - px[i + 2];
        }
    },
    // Pink at the top fading to sky blue at the bottom.
    duotone: (px, w, ht) => mapPixels(px, w, (h, s, l, x, y) => (isFace(s, l) ? null : [(320 - (y / ht) * 115) / 360, 0.8, l])),
    // Polished chrome: cool silver with strong highlights.
    silver: (px, w) =>
        mapPixels(px, w, (h, s, l) => {
            if (isFace(s, l)) return null;
            const ll = Math.min(0.92, Math.max(0.12, (l - 0.5) * 1.8 + 0.5));
            return [215 / 360, 0.12, ll];
        }),
};

/** Waves of hue from `low` to `high` degrees drifting up through her, brighter at each crest. */
const waves = (low, high, sat, i, n) => (px, w, ht) =>
    mapPixels(px, w, (h, s, l, x, y) => {
        if (isFace(s, l)) return null;
        const wave = Math.sin((y / ht) * Math.PI * 2 - (i / n) * Math.PI * 2 + (x / w) * 1.5);
        return [((low + high) / 2 + (wave * (high - low)) / 2) / 360, Math.max(sat, s), Math.min(0.85, l + Math.max(0, wave) * 0.08)];
    });

/** A steady pseudo-random number (0-1) for a pixel, so stars stay put between frames. */
const noise = (x, y) => {
    const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return v - Math.floor(v);
};

export const EFFECTS = {
    // Molten: red, orange and yellow waves rolling up.
    lava: { frames: 24, ms: 100, paint: (i, n) => waves(0, 50, 0.9, i, n) },
    // Deep sea blue to bright cyan, rolling up.
    ocean: { frames: 24, ms: 120, paint: (i, n) => waves(185, 235, 0.8, i, n) },
    // Deep space: dark violet and blue, with stars that twinkle in and out.
    galaxy: {
        frames: 16,
        ms: 140,
        paint: (i, n) => (px, w, ht) =>
            mapPixels(px, w, (h, s, l, x, y) => {
                if (isFace(s, l)) return null;
                const star = noise(x, y);
                if (star > 0.965) {
                    const twinkle = 0.5 + 0.5 * Math.sin((i / n) * Math.PI * 2 + star * 400);
                    return [0, 0, 0.55 + twinkle * 0.45];
                }
                const swirl = 0.5 + 0.5 * Math.sin((x / w) * 3 + (y / ht) * 2 + (i / n) * Math.PI * 2);
                return [(250 + swirl * 40) / 360, 0.75, 0.12 + l * 0.35 + swirl * 0.06];
            }),
    },
    // Solid Gold: polished gold with a bright glint that sweeps across her now and then.
    gold: {
        frames: 30,
        ms: 70,
        paint: (i, n) => (px, w, ht) =>
            mapPixels(px, w, (h, s, l, x, y) => {
                if (isFace(s, l)) return null;
                // The glint is a diagonal band crossing in the first half of the loop; the
                // second half is a pause.
                const at = (i / n) * 2 - 0.3;
                const d = Math.abs((x / w + y / ht) / 2 - at);
                return goldColor(h, s, l, Math.max(0, 1 - d / 0.12));
            }),
    },
    // Northern lights: waves of green, teal, blue and violet drifting up through her.
    aurora: {
        frames: 24,
        ms: 120,
        paint: (i, n) => (px, w, ht) =>
            mapPixels(px, w, (h, s, l, x, y) => {
                if (isFace(s, l)) return null;
                const wave = Math.sin((y / ht) * Math.PI * 2 - (i / n) * Math.PI * 2 + (x / w) * 1.5);
                // Green to teal to blue (130-220 degrees), a little brighter at each wave's crest.
                return [(175 + wave * 45) / 360, Math.max(0.75, s), Math.min(0.85, l + Math.max(0, wave) * 0.08)];
            }),
    },
    // Ember: charcoal with glowing cracks that flicker, and sparks drifting up.
    ember: {
        frames: 20,
        ms: 90,
        paint: (i, n) => (px, w, ht) =>
            mapPixels(px, w, (h, s, l, x, y) => {
                if (isFace(s, l)) return null;
                const t = i / n;
                // Sparks rise up through her, wrapping round at the top.
                const sy = (((y / ht + t) % 1) + 1) % 1;
                if (noise(x, Math.floor(sy * 40)) > 0.992) return [40 / 360, 1, 0.7];
                const crack = noise(Math.floor(x / 3), Math.floor(y / 3));
                const flicker = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 + crack * 30);
                if (crack > 0.9) return [(10 + flicker * 25) / 360, 1, 0.4 + flicker * 0.2];
                // The rest glows faintly from inside, brighter low down like a coal.
                return [(8 + (y / ht) * 10) / 360, 0.7, 0.1 + l * 0.18 + (y / ht) * 0.08 + flicker * 0.03];
            }),
    },
    // Frost: icy pale blue with sparkles that glint in and out.
    frost: {
        frames: 18,
        ms: 110,
        paint: (i, n) => (px, w, ht) =>
            mapPixels(px, w, (h, s, l, x, y) => {
                if (isFace(s, l)) return null;
                const spark = noise(x, y);
                if (spark > 0.96) {
                    const glint = Math.max(0, Math.sin((i / n) * Math.PI * 2 + spark * 500));
                    if (glint > 0.4) return [0, 0, 0.8 + glint * 0.2];
                }
                const ll = Math.min(0.88, Math.max(0.3, (l - 0.5) * 1.5 + 0.6));
                return [(198 + (y / ht) * 14) / 360, 0.8, ll];
            }),
    },
    // Sakura: soft pink, with white petals drifting down through her.
    sakura: {
        frames: 24,
        ms: 100,
        paint: (i, n) => (px, w, ht) =>
            mapPixels(px, w, (h, s, l, x, y) => {
                if (isFace(s, l)) return null;
                const t = i / n;
                // Petals are little clumps that fall one picture-height per loop, swaying a bit.
                const fy = (((y / ht - t) % 1) + 1) % 1;
                const sway = Math.round(Math.sin(t * Math.PI * 2 + fy * 6) * 2);
                if (noise(Math.floor((x + sway) / 3), Math.floor(fy * 30)) > 0.975) return [340 / 360, 0.6, 0.93];
                return [335 / 360, 0.75, Math.min(0.85, 0.5 + l * 0.32)];
            }),
    },
    // Plasma: electric cyan, violet and magenta churning through her.
    plasma: {
        frames: 24,
        ms: 80,
        paint: (i, n) => (px, w, ht) =>
            mapPixels(px, w, (h, s, l, x, y) => {
                if (isFace(s, l)) return null;
                const t = (i / n) * Math.PI * 2;
                const v = (Math.sin((x / w) * 6 + t) + Math.sin((y / ht) * 5 - t) + Math.sin(((x / w + y / ht) * 4) + t)) / 3;
                return [(275 + v * 85) / 360, 1, Math.min(0.75, 0.35 + l * 0.3 + Math.abs(v) * 0.12)];
            }),
    },
    // Diamond: cut facets of icy white and pale blue, with rainbow sparkles flashing across them and
    // a bright shine sweeping over now and then.
    diamond: {
        frames: 32,
        ms: 75,
        paint: (i, n) => (px, w, ht) =>
            mapPixels(px, w, (h, s, l, x, y) => {
                if (isFace(s, l)) return null;
                const t = i / n;
                // Facets: a diamond lattice, each cell its own steady shade.
                const a = Math.floor((x + y) / 12);
                const b = Math.floor((x - y + 200) / 12);
                const facet = noise(a, b);
                // Kept below white, so the face still stands out.
                const shade = Math.min(0.84, Math.max(0.36, 0.42 + facet * 0.4 + (l - 0.5) * 0.5));
                // Fire: each facet catches the light in a rainbow color at its own moment.
                const fire = Math.max(0, Math.sin((t + facet) * Math.PI * 2));
                if (fire > 0.985) return [facet * 3 + t, 0.85, 0.72];
                // The shine: a diagonal band crossing in the first part of the loop.
                const d = Math.abs((x / w + y / ht) / 2 - (t * 2.2 - 0.4));
                const shine = Math.max(0, 1 - d / 0.08);
                const sparkle = noise(x, y) > 0.985 && Math.sin((t * 4 + noise(y, x)) * Math.PI * 2) > 0.6;
                if (sparkle) return [0, 0, 1];
                return [(195 + facet * 25) / 360, 0.62 - shine * 0.45, Math.min(0.97, shade + shine * 0.35)];
            }),
    },
    // Thunderstorm (Going, Going, Gone): dark storm clouds rolling past, lit up by a lightning
    // flash now and then, with rain streaking down.
    storm: {
        frames: 32,
        ms: 90,
        paint: (i, n) => (px, w, ht) =>
            mapPixels(px, w, (h, s, l, x, y) => {
                if (isFace(s, l)) return null;
                const t = i / n;
                // Two quick flashes near the start of the loop, then a long dark wait.
                const flash = i === 2 || i === 4 ? 1 : i === 3 ? 0.4 : 0;
                // Rain: thin slanted streaks falling one picture-height per loop.
                const ry = (((y / ht - t * 2) % 1) + 1) % 1;
                if (noise(Math.floor((x + y * 0.3) / 2), Math.floor(ry * 18)) > 0.985) return [210 / 360, 0.35, 0.62 + flash * 0.3];
                const cloud = 0.5 + 0.5 * Math.sin((x / w) * 5 + t * Math.PI * 2 + Math.sin((y / ht) * 4) * 1.5);
                const ll = 0.14 + l * 0.22 + cloud * 0.08;
                return [(222 - flash * 170) / 360, 0.25 + flash * 0.6, Math.min(0.82, ll + flash * 0.45)];
            }),
    },
    // Pearl (Five Stars): creamy white, like a real pearl. No rainbow: just a soft pink blush in
    // the shadows and a slow lavender-blue sheen gliding across, with a bright highlight at the top.
    pearl: {
        frames: 24,
        ms: 120,
        paint: (i, n) => (px, w, ht) =>
            mapPixels(px, w, (h, s, l, x, y) => {
                if (isFace(s, l)) return null;
                const t = (i / n) * Math.PI * 2;
                // Kept a little below white, so her white face still stands out.
                const ll = Math.min(0.83, Math.max(0.62, (l - 0.5) * 0.7 + 0.75));
                // The sheen: a wide soft band, cool lavender, moving slowly side to side.
                const sheen = Math.max(0, Math.cos((x / w - 0.5 - Math.sin(t) * 0.35) * Math.PI * 1.6));
                // Shadows lean warm pink, the sheen cool lavender; never more than a tint.
                const shade = Math.max(0, 0.75 - ll);
                const hue = 345 - sheen * 80;
                const sat = Math.min(0.3, 0.1 + shade * 1.2 + sheen * 0.12);
                // A glossy highlight near the top-left.
                const gloss = Math.max(0, 1 - Math.hypot(x / w - 0.35, y / ht - 0.2) / 0.18);
                return [hue / 360, sat * (1 - gloss), Math.min(0.86, ll + sheen * 0.04 + gloss * 0.1)];
            }),
    },
    // Copper (Big Spender): a polished copper coin, with a bright glint sweeping across now and then.
    copper: {
        frames: 30,
        ms: 70,
        paint: (i, n) => (px, w, ht) =>
            mapPixels(px, w, (h, s, l, x, y) => {
                if (isFace(s, l)) return null;
                const at = (i / n) * 2 - 0.3;
                const glint = Math.max(0, 1 - Math.abs((x / w + y / ht) / 2 - at) / 0.12);
                // Her bow goes a deep teal, like copper's green patina.
                const bow = s > 0.25 && h * 360 >= 283 && h * 360 < 340;
                if (bow) return [172 / 360, 0.55, l * 0.6 + glint * 0.25];
                const ll = Math.min(0.8, Math.max(0.1, (l - 0.5) * 1.6 + 0.4));
                return [(16 + ll * 14) / 360, 0.75 - ll * 0.15, Math.min(0.92, ll + glint * 0.38)];
            }),
    },
    // Radioactive (Gig Master): glowing toxic green that pulses, with bright bubbles rising up.
    toxic: {
        frames: 24,
        ms: 90,
        paint: (i, n) => (px, w, ht) =>
            mapPixels(px, w, (h, s, l, x, y) => {
                if (isFace(s, l)) return null;
                const t = i / n;
                const by = (((y / ht + t) % 1) + 1) % 1;
                if (noise(Math.floor(x / 4), Math.floor(by * 22)) > 0.975) return [80 / 360, 1, 0.82];
                const pulse = 0.5 + 0.5 * Math.sin(t * Math.PI * 2 * 2);
                // Brighter towards the bottom, like it's glowing up from inside.
                return [(105 - (y / ht) * 25) / 360, 1, Math.min(0.72, 0.2 + l * 0.3 + (y / ht) * 0.12 + pulse * 0.08)];
            }),
    },
    // Holographic foil (Well Rated): bright silver foil, like a shiny trading card. Thin rainbow
    // streaks catch the light only where a moving shine band passes, and tiny glints sparkle; the
    // rest stays silver. (Rainbow, by contrast, turns her whole body one color at a time.)
    holo: {
        frames: 24,
        ms: 80,
        paint: (i, n) => (px, w, ht) =>
            mapPixels(px, w, (h, s, l, x, y) => {
                if (isFace(s, l)) return null;
                const t = i / n;
                const ll = Math.min(0.8, Math.max(0.35, (l - 0.5) * 1.4 + 0.6));
                // The shine band sweeps diagonally across in the first part of the loop.
                const d = (x / w + y / ht) / 2 - (t * 1.6 - 0.3);
                const band = Math.max(0, 1 - Math.abs(d) / 0.22);
                if (noise(x, y) > 0.985 && Math.sin((t * 6 + noise(y, x)) * Math.PI * 2) > 0.7) return [0, 0, 0.97];
                if (band > 0) {
                    // Inside the band: fine stripes cycling through the spectrum, strongest in its middle.
                    const stripe = ((x - y) / 6 + t * 8) / 6;
                    return [stripe, 0.85 * band, Math.min(0.85, ll + band * 0.08)];
                }
                return [215 / 360, 0.08, ll];
            }),
    },
};

/** The whole mascot pictures used on profiles. */
const SHOWCASE_SRC = { market: "/img/mascot", gigi: "/img/gigi-icon.png" };
let showcaseTimer = 0;

/**
 * Paint the profile showcase's pictures ([data-showcase] with data-turn) in their colors, and keep
 * the animated ones moving while they're on the page.
 * @param {ParentNode} root
 */
export function paintShowcase(root) {
    const imgs = [...root.querySelectorAll("img[data-showcase]")];
    const turnOf = (img) => (NAMED_TURNS.includes(img.dataset.turn) ? img.dataset.turn : Number(img.dataset.turn) || 0);
    for (const img of imgs) {
        const turn = turnOf(img);
        hueShifted(SHOWCASE_SRC[img.dataset.showcase], turn === "rainbow" ? 0 : turn)
            .then((url) => (img.src = url))
            .catch(() => (img.src = SHOWCASE_SRC[img.dataset.showcase]));
    }
    clearInterval(showcaseTimer);
    const moving = imgs.filter((img) => Object.hasOwn(EFFECTS, turnOf(img)) || turnOf(img) === "rainbow");
    if (!moving.length || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let tick = 0;
    showcaseTimer = setInterval(() => {
        if (!moving[0].isConnected) return clearInterval(showcaseTimer);
        tick++;
        for (const img of moving) {
            const turn = turnOf(img);
            const src = SHOWCASE_SRC[img.dataset.showcase];
            // Effects step at their own speed (ticks are 40 ms); rainbow turns 15 degrees a step.
            if (turn === "rainbow") {
                if (tick % 2 === 0) hueShifted(src, ((tick / 2) * 15) % 360).then((url) => (img.src = url));
                continue;
            }
            const e = EFFECTS[turn];
            const every = Math.max(1, Math.round(e.ms / 40));
            if (tick % every) continue;
            effectFrame(src, turn, (tick / every) % e.frames).then((url) => (img.src = url));
        }
    }, 40);
}

/**
 * Frame `i` of a moving effect for one picture, made once and reused.
 * @param {string} src
 * @param {string} effect - A key of EFFECTS.
 * @param {number} i
 * @returns {Promise<string>}
 */
export function effectFrame(src, effect, i) {
    const e = EFFECTS[effect];
    return recolored(src, `${effect}:${i}`, e.paint(i, e.frames));
}

/* Moving colors, ready to draw: every frame of a picture side by side on one canvas. The mascots
   draw from these (public/js/mascot.js), which costs far less than swapping in a new picture file
   for each frame. */

/** Rainbow, as a moving effect: all the way round the hues. */
const RAINBOW = { frames: 18, ms: 110, paint: (i, n) => (px) => shiftPixels(px, i / n) };

/** The moving effect for a color, or null when it stands still. */
export const effectOf = (turn) => (turn === "rainbow" ? RAINBOW : Object.hasOwn(EFFECTS, turn) ? EFFECTS[turn] : null);

/** @typedef {{canvas: HTMLCanvasElement, w: number, h: number, done: number, frames: number}} Sheet */
/** @type {Map<string, {first: Promise<Sheet>, all: Promise<Sheet>}>} "<src>|<turn>" */
const sheets = new Map();

/** Let the page draw and answer clicks between bits of work. */
const breathe = () => new Promise((resolve) => setTimeout(resolve));
/** Only one sheet is painted at a time, and in short bursts, so making them never freezes the page. */
let painting = Promise.resolve();
const BURST_MS = 10;

/**
 * Every frame of a moving color for one picture, made once and reused.
 * @param {string} src
 * @param {string} turn - "rainbow" or a key of EFFECTS.
 * @returns {{first: Promise<Sheet>, all: Promise<Sheet>}} When the first frame, and then all of
 *   them, are painted. `done` on the sheet says how many are ready so far.
 */
export function effectSheet(src, turn) {
    const key = `${src}|${turn}`;
    if (sheets.has(key)) return sheets.get(key);
    const { frames, paint } = effectOf(turn);
    const first = (async () => {
        const img = new Image();
        img.src = src;
        await img.decode();
        const [w, h] = [img.naturalWidth, img.naturalHeight];
        const own = document.createElement("canvas");
        [own.width, own.height] = [w, h];
        const ctx = own.getContext("2d", { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        const canvas = document.createElement("canvas");
        [canvas.width, canvas.height] = [w * frames, h];
        const sheet = { canvas, w, h, done: 0, frames };
        const out = canvas.getContext("2d");
        sheet.paintNext = () => {
            const data = ctx.getImageData(0, 0, w, h);
            paint(sheet.done, frames)(data.data, w, h);
            out.putImageData(data, w * sheet.done, 0);
            sheet.done++;
        };
        sheet.paintNext();
        return sheet;
    })();
    const all = first.then((sheet) => {
        painting = painting.then(async () => {
            while (sheet.done < frames) {
                const until = performance.now() + BURST_MS;
                while (sheet.done < frames && performance.now() < until) sheet.paintNext();
                await breathe();
            }
        });
        return painting.then(() => sheet);
    });
    const made = { first, all };
    sheets.set(key, made);
    all.catch(() => sheets.delete(key));
    return made;
}

/**
 * Turn the hue of every pixel in RGBA data, keeping its saturation, lightness and alpha.
 * @param {Uint8ClampedArray} px
 * @param {number|((hue: number) => number)} turn - Fraction of a full turn (0-1), or one per pixel
 *   from its hue (0-1).
 */
function shiftPixels(px, turn) {
    const turnFor = typeof turn === "function" ? turn : () => turn;
    for (let i = 0; i < px.length; i += 4) {
        if (!px[i + 3]) continue;
        const r = px[i] / 255;
        const g = px[i + 1] / 255;
        const b = px[i + 2] / 255;
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const d = max - min;
        if (!d) continue; // greys, black and white have no hue
        const l = (max + min) / 2;
        const s = d / (1 - Math.abs(2 * l - 1));
        let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
        h = (h + 6) % 6 / 6;
        h = (h + turnFor(h) + 2) % 1;
        const c = (1 - Math.abs(2 * l - 1)) * s;
        const x = c * (1 - Math.abs(((h * 6) % 2) - 1));
        const m = l - c / 2;
        const seg = Math.floor(h * 6);
        const [rr, gg, bb] = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][seg] || [c, x, 0];
        px[i] = Math.round((rr + m) * 255);
        px[i + 1] = Math.round((gg + m) * 255);
        px[i + 2] = Math.round((bb + m) * 255);
    }
}

/** @typedef {{mascot: string, accent: string, mascotTurn: number|"rainbow"|"black"|"white"}} Wearing */

/** Mascot colors that aren't hue turns. */
const NAMED_TURNS = ["rainbow", "black", "white", "gold", "aurora", "holo", "lava", "ocean", "galaxy", "ember", "frost", "sakura", "plasma", "diamond", "pastel", "neon", "sepia", "negative", "duotone", "silver", "storm", "pearl", "copper", "toxic"];

/** @typedef {"fbay"|"formhire"} Site */

/** @param {Site} site */
const storageKey = (site) => (site === "formhire" ? `${STORAGE_KEY}.formhire` : STORAGE_KEY);

/**
 * What this browser last wore at a site, so the mascot shows up in its color before Fbay answers.
 * @param {Site} [site]
 * @returns {Wearing}
 */
export function savedColors(site = "fbay") {
    try {
        const saved = JSON.parse(localStorage.getItem(storageKey(site)) || "null");
        return saved && (typeof saved.mascotTurn === "number" || NAMED_TURNS.includes(saved.mascotTurn)) ? saved : { mascot: "purple", accent: "purple", mascotTurn: 0 };
    } catch {
        return { mascot: "purple", accent: "purple", mascotTurn: 0 };
    }
}

/** The colors on at each site: Fbay and Formhire each have their own Color Shop. */
const worn = { fbay: savedColors("fbay"), formhire: savedColors("formhire") };

/** @returns {Site} */
const siteNow = () => (document.documentElement.dataset.site === "formhire" ? "formhire" : "fbay");

/** The colors on right now, at the site showing. */
export function currentColors() {
    return worn[siteNow()];
}

/**
 * Put on these colors at a site: its mascot changes color everywhere, and the stylesheets (and
 * logo) are loaded again in the new accent color when it changed.
 * Fires "fbay:colors" on window when it's the site showing.
 * @param {Wearing} wearing
 * @param {Site} [site]
 */
export function applyColors(wearing, site = "fbay") {
    if (!wearing) return;
    const before = worn[site];
    const next = { mascot: wearing.mascot, accent: wearing.accent, mascotTurn: NAMED_TURNS.includes(wearing.mascotTurn) ? wearing.mascotTurn : Number(wearing.mascotTurn) || 0, accentHue: wearing.accentHue };
    worn[site] = next;
    localStorage.setItem(storageKey(site), JSON.stringify(next));
    const accentChanged = accentKey(before) !== accentKey(next);
    if (accentChanged) reloadAccent();
    if (site === siteNow() && (before.mascotTurn !== next.mascotTurn || accentChanged)) window.dispatchEvent(new CustomEvent("fbay:colors", { detail: next }));
    if (site === siteNow()) paintFavicon();
}

/** What makes an accent different from another: its id, and its hue for the color wheel. */
const accentKey = (w) => (w.accent === "custom" ? `custom${w.accentHue}` : w.accent);

/** Load the stylesheets and logo again, so they come back in the new accent colors. */
function reloadAccent() {
    // The server colors each sheet for its own site; this only makes the address new.
    const accent = `${accentKey(worn.fbay)}.${accentKey(worn.formhire)}`;
    const bust = (url) => {
        const u = new URL(url, location.href);
        if (u.origin !== location.origin) return null;
        u.searchParams.set("accent", accent);
        return u.pathname + u.search;
    };
    document.querySelectorAll('link[rel="stylesheet"]').forEach((link) => {
        const href = bust(link.href);
        if (!href) return;
        // Swap in the new sheet once it's loaded, so the page never flashes unstyled.
        const next = link.cloneNode();
        next.href = href;
        next.onload = () => link.remove();
        link.after(next);
    });
    document.querySelectorAll('img[src*="/img/fbay-logo.svg"]').forEach((img) => (img.src = bust(img.src)));
}

/** The tab's little mascot picture, in its color: Market on Fbay, Gigi on Formhire. */
let faviconId = 0;
function paintFavicon() {
    const icon = document.querySelector('link[rel="icon"]');
    if (!icon) return;
    const site = siteNow();
    const src = site === "formhire" ? "/img/gigi-icon.png" : "/img/mascot";
    const turn = worn[site].mascotTurn;
    // Only the newest one wins, when the site or color changes again before a picture is ready.
    const id = ++faviconId;
    hueShifted(src, turn === "rainbow" ? 0 : turn)
        .then((url) => id === faviconId && (icon.href = url))
        .catch(() => id === faviconId && (icon.href = src));
}
// Switching between Fbay and Formhire swaps the tab's picture too.
if (typeof window !== "undefined") window.addEventListener("fbay:site", paintFavicon);

/** The logo's address in the current accent color. */
export function logoUrl() {
    return worn.fbay.accent === "purple" ? "/img/fbay-logo.svg" : `/img/fbay-logo.svg?accent=${accentKey(worn.fbay)}`;
}
