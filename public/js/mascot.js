// The mascots, each put together from its own pictures: a blank body, two feet, and the eyes and
// mouths cut from a face sheet. Market (Fbay's purple bag with the bow, public/img/mascot-rig) is
// the mascot on Fbay; on Formhire, Gigi, Formhire's green bag (public/img/formhire-rig), takes her place.
// Every piece is used exactly as drawn: they're only ever moved and turned, never stretched or
// squashed, and a whole mascot is only ever scaled evenly. They move with CSS animations
// (fbay.css, "Mascot rig") and change faces from here by swapping eyes and mouths.
// They make the eShop character's sounds but never show text: no speech bubbles, ever.
//
// Their color comes from the Color Shop (colors.js): the pictures are hue shifted, never redrawn.
// Gigi wears his own green until a color is bought.
//
// Moves: idle, squish, walk, hop, cheer, bow, wave, sad, dizzy, sleep.

import { play } from "./sfx.js";
import { getSettings } from "./settings.js";
import { effectOf, effectSheet, hueShifted, currentColors } from "./colors.js";

/**
 * Each mascot's pictures and where each one sits, in picture pixels: the whole picture's size, the
 * body's spot and size, each foot's spot, the shadow (left, top, width), and every eye and mouth
 * picture's spot on the body (eyes are one picture for both, or one each). Faces say which eyes and
 * which mouth to show.
 */
const CHARACTERS = {
    market: {
        dir: "/img/mascot-rig",
        size: [91, 120],
        body: [8, 1, 83, 87],
        feet: { l: [22, 92], r: [59, 92] },
        shadow: [18, 112, 70],
        // Her open eyes and "w" mouth sit exactly where they are in her original picture; the
        // others are centred on the same spots.
        eyes: { open: [["eyes-open", 18, 39]], closed: [["eyes-closed", 16, 35]], x: [["eyes-x", 21, 35]] },
        mouths: { w: [["mouth-w", 5, 60]], o: [["mouth-o", 14, 58]], smile: [["mouth-smile", 12, 64]] },
        faces: {
            happy: ["open", "w"],
            content: ["closed", "smile"],
            bowing: ["closed", "w"],
            surprised: ["open", "o"],
            sleepy: ["closed", "o"],
            sad: ["open", "o"],
            dizzy: ["x", "o"],
            ko: ["x", "o"],
        },
    },
    hire: {
        dir: "/img/formhire-rig",
        size: [76, 119],
        body: [0, 0, 76, 86],
        feet: { l: [6, 92], r: [40, 94] },
        shadow: [6, 111, 64],
        // Each pair of eyes keeps the spacing it was drawn with.
        eyes: {
            open: [["eyes-open-l", 12, 37], ["eyes-open-r", 47, 40]],
            closed: [["eyes-closed-l", 8, 37], ["eyes-closed-r", 46, 38]],
            x: [["eyes-x-l", 8, 24], ["eyes-x-r", 43, 25]],
        },
        mouths: { smile: [["mouth-smile", 25, 59]], o: [["mouth-o", 26, 57]], frown: [["mouth-frown", 27, 59]], squiggle: [["mouth-squiggle", 22, 60]] },
        faces: {
            happy: ["open", "smile"],
            content: ["closed", "smile"],
            bowing: ["closed", "smile"],
            surprised: ["open", "o"],
            sleepy: ["closed", "o"],
            sad: ["open", "frown"],
            dizzy: ["x", "squiggle"],
            ko: ["x", "o"],
        },
    },
};

/** The face each move wears. */
const MOVE_FACES = { idle: "happy", squish: "content", walk: "happy", hop: "happy", cheer: "content", bow: "bowing", wave: "happy", sad: "sad", dizzy: "dizzy", sleep: "sleepy" };

/** The eShop character sound for each move. */
const MOVE_SOUNDS = { squish: "charaMotion0", wave: "charaMotion1", cheer: "charaMotion2", bow: "charaMotion3", hop: "charaMotion4", dizzy: "charaMotion6", sad: "charaMotion8" };

/** Her sounds for being picked up and thrown, a hard landing, and being poked (clicked). */
const GRAB_SOUND = "charaMotion7";
const CRASH_SOUND = "charaMotion5";
const POKE_SOUND = "charaPoke";

/** The one of her sounds playing right now: a new one cuts it off, so they never pile up. */
let voice = null;

/** @param {string} name */
function say(name) {
    if (voice) voice.pause();
    voice = play(name);
}

/** Moves that play once and then settle back to idle (in ms). */
const ONE_SHOT = { squish: 1500, hop: 750, bow: 1100, wave: 1200 };

/** How far Market's purple (hue about 270) is from Formhire's green bag (about 142), in degrees. */
const HIRE_TURN = 128;

/** Sizes are given as Market's width: both mascots are drawn at the same scale, so they're scaled alike. */
const SIZE_WIDTH = 91;

const img = (dir, cls, file, x, y, data = "") => `<img class="${cls}" src="${dir}/${file}.png" data-part="${dir}/${file}.png" alt="" draggable="false" style="left:${x}px;top:${y}px"${data}>`;

/** @param {typeof CHARACTERS.market} c */
function rigHTML(c) {
    const [bx, by, bw, bh] = c.body;
    const [sx, sy, sw] = c.shadow;
    const pieces = (kind, set) =>
        Object.entries(set)
            .map(([k, list]) => list.map(([file, x, y]) => img(c.dir, `m-${kind}`, file, x, y, ` data-${kind}="${k}"`)).join(""))
            .join("");
    return `<span class="m-stage" aria-hidden="true">
    <i class="m-shadow" style="left:${sx}px;top:${sy}px;width:${sw}px"></i>
    ${img(c.dir, "m-part m-foot m-foot-l", "foot-l", ...c.feet.l)}
    ${img(c.dir, "m-part m-foot m-foot-r", "foot-r", ...c.feet.r)}
    <span class="m-part m-body" style="left:${bx}px;top:${by}px;width:${bw}px;height:${bh}px">
        ${img(c.dir, "m-bag", "body-blank", 0, 0)}
        ${pieces("eyes", c.eyes)}
        ${pieces("mouth", c.mouths)}
    </span>
</span>`;
}

/**
 * Mascots scrolled out of sight stand still (fbay.css, .m-away), so a page full of them stays quick.
 */
const onScreen = window.IntersectionObserver && new IntersectionObserver((seen) => seen.forEach((e) => e.target.classList.toggle("m-away", !e.isIntersecting)), { rootMargin: "80px" });

/**
 * How far to turn a mascot's own pictures for a Color Shop color. Gigi is green and Market is purple,
 * so he turns further to end up in the same color. The free color (Market's purple) is his own green.
 */
const turnFor = (character, turn) => (character === "hire" && typeof turn === "number" && turn !== 0 ? turn + HIRE_TURN : turn);

/** @type {WeakMap<HTMLElement, MascotRig>} each mascot on the page, by its element */
const rigs = new WeakMap();

/**
 * One mascot on the page. Change what it's doing with move() and its face with face(); it says
 * hello (sound and mouth only) with talk().
 */
export class MascotRig {
    /**
     * @param {{size?: number, move?: string, quiet?: boolean, className?: string, turn?: number|null}} [opts]
     *   size: how wide Market would be, in screen pixels; the mascot is scaled evenly to it.
     */
    constructor({ size = 80, move = "idle", quiet = true, className = "", turn = null } = {}) {
        this.el = document.createElement("span");
        this.el.className = `mascot-rig ${className}`.trim();
        rigs.set(this.el, this);
        onScreen?.observe(this.el);
        this.timers = new Set();
        this.alive = true;
        this.setTurn(turn);
        this.setSize(size);
        this.move(move, { quiet });
        this.scheduleBlink();
    }

    /** @param {number} size - How wide Market would be, in screen pixels. */
    setSize(size) {
        this.el.style.setProperty("--m-k", String(size / SIZE_WIDTH));
    }

    /**
     * Market's color: how far her pictures' hues turn, in degrees. null follows the Color Shop
     * color being worn (and shows Formhire's own mascot on Formhire); the shop's previews set their own.
     * @param {number|null} turn
     */
    setTurn(turn) {
        this.turn = turn ?? null;
        if (this.turn === null) delete this.el.dataset.turn;
        else this.el.dataset.turn = String(turn);
        this.refreshLook();
    }

    /**
     * Show the right mascot for the site, in the Color Shop color being worn: Formhire's own on
     * Formhire, otherwise Market.
     */
    refreshLook() {
        const formhire = document.documentElement.dataset.site === "formhire";
        this.setCharacter(formhire ? "hire" : "market");
        paintRig(this.el, turnFor(this.character, this.turn ?? currentColors().mascotTurn));
    }

    /** @param {keyof CHARACTERS} name */
    setCharacter(name) {
        if (this.character === name) return;
        this.character = name;
        this.c = CHARACTERS[name];
        this.el.dataset.char = name;
        this.el.innerHTML = rigHTML(this.c);
        this.el.style.setProperty("--m-w", `${this.c.size[0]}px`);
        this.el.style.setProperty("--m-h", `${this.c.size[1]}px`);
        if (this.currentFace) this.face(this.currentFace);
    }

    /** @param {() => void} fn @param {number} ms */
    later(fn, ms) {
        const t = setTimeout(() => {
            this.timers.delete(t);
            if (this.alive) fn();
        }, ms);
        this.timers.add(t);
        return t;
    }

    /**
     * Show one of her faces.
     * @param {string} name - happy, content, bowing, surprised, sleepy, sad, dizzy or ko.
     */
    face(name) {
        if (!this.c.faces[name]) name = "happy";
        this.currentFace = name;
        [this.el.dataset.eyes, this.el.dataset.mouth] = this.c.faces[name];
    }

    /**
     * Start a move. One-shot moves (squish, hop, bow, wave) settle back into `then` (idle by default).
     * @param {string} name
     * @param {{quiet?: boolean, then?: string, face?: string}} [opts]
     */
    move(name, { quiet = false, then = "idle", face } = {}) {
        if (!MOVE_FACES[name]) name = "idle";
        clearTimeout(this.settleTimer);
        clearTimeout(this.squishTimer);
        // Restart the animation even when it's the same move again.
        this.el.dataset.move = "";
        void this.el.offsetWidth;
        this.el.dataset.move = name;
        this.currentMove = name;
        this.face(face || MOVE_FACES[name]);
        if (!quiet && MOVE_SOUNDS[name]) say(MOVE_SOUNDS[name]);
        if (ONE_SHOT[name]) this.settleTimer = this.later(() => this.move(then, { quiet: true }), ONE_SHOT[name]);
        // Standing around, every so often she does a happy little squish-down-and-pop-up.
        if (name === "idle") this.squishTimer = this.later(() => this.currentMove === "idle" && this.move("squish", { quiet: true }), 7000 + Math.random() * 9000);
    }

    /** Shut her eyes for a moment (only while they're open). */
    blink(ms = 140) {
        if (this.el.dataset.eyes !== "open") return;
        this.el.dataset.eyes = "closed";
        this.later(() => this.el.dataset.eyes === "closed" && this.face(this.currentFace), ms);
    }

    /** Blink every few seconds, sometimes twice. */
    scheduleBlink() {
        this.later(() => {
            // Gone from the page: stop, or every mascot ever shown would go on blinking unseen.
            if (!this.el.isConnected) return this.stop();
            this.blink();
            if (Math.random() < 0.25) this.later(() => this.blink(), 260);
            this.scheduleBlink();
        }, 1800 + Math.random() * 3400);
    }

    /**
     * Say something in the eShop character's voice: her mouth opens and shuts along with it and
     * she gives a little bounce. Never any text.
     * @param {string|null} [sound] - Which of her sounds (her poke by default); null for none.
     */
    talk(sound = POKE_SOUND) {
        if (sound) say(sound);
        this.el.classList.remove("talking");
        void this.el.offsetWidth;
        this.el.classList.add("talking");
        this.later(() => this.el.classList.remove("talking"), 700);
        const face = this.currentFace;
        // While bowing she keeps her "w" mouth; and an "o" mouth is already open.
        const mouth = this.c.faces[face][1];
        if (mouth === "o" || this.currentMove === "bow") return;
        let n = 0;
        const flap = () => {
            if (this.currentFace !== face) return;
            this.el.dataset.mouth = n % 2 ? mouth : "o";
            if (++n < 6) this.later(flap, 110 + Math.random() * 60);
            else this.face(face);
        };
        flap();
    }

    /** Stop everything it does by itself. */
    stop() {
        this.alive = false;
        for (const t of this.timers) clearTimeout(t);
        this.timers.clear();
        onScreen?.unobserve(this.el);
    }

    destroy() {
        this.stop();
        this.el.remove();
    }
}

/** The pictures a moving color changes. The eyes and mouths are plain white, which it leaves alone. */
const MOVING_PARTS = ".m-bag, .m-foot";

/**
 * Show a mascot's pictures hue shifted by `turn` degrees (the originals at 0), or in one of the
 * named colors. The moving ones (rainbow and the effects) are drawn by the loop below.
 * @param {HTMLElement} el - A .mascot-rig.
 * @param {number|string} turn
 */
function paintRig(el, turn) {
    el.dataset.painting = String(turn);
    const moves = effectOf(turn);
    el.querySelectorAll("[data-part]").forEach((part) => {
        if (moves && part.matches(MOVING_PARTS)) return drawMoving(el, part, String(turn));
        const pic = swapPart(part, "img");
        hueShifted(part.dataset.part, moves ? 0 : turn)
            .then((url) => {
                if (el.dataset.painting === String(turn) && pic.getAttribute("src") !== url) pic.src = url;
            })
            .catch(() => {});
    });
    if (moves) startLoop();
}

/** The same piece of a mascot as a picture ("img") or as something to draw on ("canvas"). */
function swapPart(part, tag) {
    if (part.localName === tag) return part;
    const next = document.createElement(tag);
    next.className = part.className;
    next.style.cssText = part.style.cssText;
    next.dataset.part = part.dataset.part;
    if (tag === "img") Object.assign(next, { alt: "", draggable: false });
    part.replaceWith(next);
    return next;
}

/** Put a piece in a moving color: its first frame as soon as that's painted, then the loop draws on. */
function drawMoving(el, part, turn) {
    effectSheet(part.dataset.part, turn)
        .first.then((sheet) => {
            if (el.dataset.painting !== turn || !el.contains(part)) return;
            const canvas = swapPart(part, "canvas");
            [canvas.width, canvas.height] = [sheet.w, sheet.h];
            canvas.sheet = sheet;
            drawFrame(canvas, frameNow(turn));
        })
        .catch(() => {});
}

function drawFrame(canvas, at) {
    const { sheet } = canvas;
    // Still being painted: hold the frame that's showing.
    if (at >= sheet.done && canvas.drawn) return;
    canvas.drawn = true;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, sheet.w, sheet.h);
    ctx.drawImage(sheet.canvas, (at < sheet.done ? at : 0) * sheet.w, 0, sheet.w, sheet.h, 0, 0, sheet.w, sheet.h);
}

const still = matchMedia("(prefers-reduced-motion: reduce)");

/** The frame a moving color is on. Every mascot wearing it is on the same one. */
function frameNow(turn) {
    const { frames, ms } = effectOf(turn);
    return still.matches ? 0 : Math.floor(performance.now() / ms) % frames;
}

/* One loop draws every mascot in a moving color, and only the ones in sight whose color has moved
   on to its next frame. */
let looping = false;
let loopIdle = 0;

function startLoop() {
    loopIdle = 0;
    if (looping) return;
    looping = true;
    /** @type {Map<string, number>} the frame each color was last drawn on */
    const shown = new Map();
    const step = () => {
        const els = document.querySelectorAll(".mascot-rig[data-painting]");
        const now = new Map();
        let any = false;
        for (const el of els) {
            const turn = el.dataset.painting;
            if (!effectOf(turn)) continue;
            any = true;
            if (el.classList.contains("m-away")) continue;
            if (!now.has(turn)) now.set(turn, frameNow(turn));
            const at = now.get(turn);
            if (shown.get(turn) !== at) for (const part of el.querySelectorAll("canvas[data-part]")) if (part.sheet) drawFrame(part, at);
        }
        now.forEach((at, turn) => shown.set(turn, at));
        // Stop once no moving mascot has been on the page for a few seconds.
        loopIdle = any ? 0 : loopIdle + 1;
        looping = loopIdle < 100;
        if (looping) setTimeout(() => requestAnimationFrame(step), TICK_MS);
    };
    requestAnimationFrame(step);
}
/** The quickest color changes every 70 ms, so there's no need to look on every screen refresh. */
const TICK_MS = 25;

/**
 * Get a mascot's pictures ready in these colors, every frame of the moving ones too, so they show
 * all at once (the Color Shop's loading screen).
 * @param {"fbay"|"formhire"} site
 * @param {Array<number|string>} turns
 * @param {(done: number, total: number) => void} [progress]
 */
export async function preloadColors(site, turns, progress) {
    const name = site === "formhire" ? "hire" : "market";
    const c = CHARACTERS[name];
    const moving = ["body-blank", "foot-l", "foot-r"];
    const faces = [...Object.values(c.eyes), ...Object.values(c.mouths)].flat().map(([file]) => file);
    const path = (file) => `${c.dir}/${file}.png`;
    const decoded = (url) => Object.assign(new Image(), { src: url }).decode();
    const jobs = [...new Set(turns)].flatMap((t) => {
        const turn = turnFor(name, t);
        if (effectOf(turn)) return moving.map((file) => effectSheet(path(file), turn).all);
        return [...moving, ...faces].map((file) => hueShifted(path(file), turn).then(decoded));
    });
    let done = 0;
    // A picture that won't load doesn't hold up the rest.
    await Promise.all(jobs.map((job) => job.catch(() => {}).then(() => progress?.(++done, jobs.length))));
}

// Switching between Fbay and Formhire swaps the mascot, and when the worn color changes, every
// Market that follows it changes too.
const refresh = (selector) => () => document.querySelectorAll(selector).forEach((el) => rigs.get(el)?.refreshLook());
window.addEventListener("fbay:site", refresh(".mascot-rig"));
window.addEventListener("fbay:colors", refresh(".mascot-rig:not([data-turn])"));

/**
 * The HTML for a mascot to drop into a page's markup; it comes to life on its own (see below).
 * @param {{size?: number, move?: string, sound?: string, className?: string}} [opts]
 * @returns {string}
 */
export function mascotHTML({ size = 80, move = "idle", sound = "", className = "" } = {}) {
    return `<span class="mascot-slot ${className}" data-size="${size}" data-move="${move}" data-sound="${sound}"></span>`;
}

/**
 * Turn every mascotHTML() placeholder inside root into a live mascot.
 * @param {ParentNode} [root]
 */
export function mountMascots(root = document) {
    root.querySelectorAll(".mascot-slot:not([data-ready])").forEach((slot) => {
        slot.dataset.ready = "1";
        const rig = new MascotRig({ size: Number(slot.dataset.size) || 80, move: slot.dataset.move, quiet: true });
        slot.appendChild(rig.el);
        if (slot.dataset.sound) say(slot.dataset.sound);
        // Clicking her says hello (her voice only).
        rig.el.addEventListener("click", () => {
            rig.move("hop", { quiet: true });
            rig.talk();
        });
    });
}

/* The buddy: the mascot that keeps you company in the corner while you browse. You can grab her
   and fling her around: she flies, bounces off the edges of the window, and lands on the floor. */

let buddy = null;
let idleTimer = 0;
let wanderTimer = 0;
const IDLE_SLEEP_MS = 45_000;
const BUDDY_SIZE = 64;
const FLOOR_GAP = 8;
const GRAVITY = 2600; // px/s²
const BOUNCE = 0.55; // how much speed she keeps when she hits an edge
const FRICTION = 0.82; // how much sideways speed she keeps when she bounces on the floor

const buddyWanted = () => getSettings().mascot !== false;
const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Where her box can go: inside the window, standing on the floor at the lowest. */
function bounds() {
    const r = buddy.rig.el.getBoundingClientRect();
    return { maxX: window.innerWidth - r.width - 4, floor: window.innerHeight - r.height - FLOOR_GAP };
}

/** Put her at (x, y), the top-left corner of her box, in window pixels. */
function place(x, y) {
    buddy.x = x;
    buddy.y = y;
    buddy.home.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
}

/** Keep her inside the window (when it's resized, or before she's thrown). */
function keepInside() {
    if (!buddy || buddy.flying || buddy.held) return;
    const { maxX, floor } = bounds();
    buddy.home.style.transition = "";
    place(Math.min(Math.max(4, buddy.x), maxX), floor);
}

/** Put the buddy on the page (once), or take her away if she's turned off in Settings. */
export function startBuddy() {
    if (!buddyWanted()) return stopBuddy();
    if (buddy) return;
    const home = document.createElement("div");
    home.className = "mascot-buddy";
    const rig = new MascotRig({ size: BUDDY_SIZE, move: "idle" });
    home.appendChild(rig.el);
    document.body.appendChild(home);
    buddy = { home, rig, x: 0, y: 0, vx: 0, vy: 0, held: false, flying: false, spin: 0 };
    const { maxX, floor } = bounds();
    place(maxX - 14, floor);
    rig.el.addEventListener("pointerdown", grab);
    // Double-click her and she bows.
    rig.el.addEventListener("dblclick", () => {
        if (buddy && !buddy.flying) bowThanks(rig);
    });
    // She hops in from below the first time she shows up.
    home.classList.add("enter");
    rig.later(() => home.classList.remove("enter"), 700);
    planWander();
    resetIdle();
}

export function stopBuddy() {
    if (!buddy) return;
    clearTimeout(idleTimer);
    clearTimeout(wanderTimer);
    cancelAnimationFrame(buddy.frame);
    buddy.rig.destroy();
    buddy.home.remove();
    buddy = null;
}

/**
 * Pick her up. Moving the pointer carries her; letting go throws her with the speed she was
 * moving at. A press that barely moves is a click: she hops and says hello.
 * @param {PointerEvent} e
 */
function grab(e) {
    if (!buddy || e.button > 0) return;
    e.preventDefault();
    const b = buddy;
    cancelAnimationFrame(b.frame);
    b.flying = false;
    b.held = true;
    b.home.style.transition = "";
    b.home.classList.add("held");
    const el = b.rig.el;
    el.setPointerCapture(e.pointerId);
    const offX = e.clientX - b.x;
    const offY = e.clientY - b.y;
    const startX = e.clientX;
    const startY = e.clientY;
    let dragged = false;
    // Recent pointer positions, to work out how fast she's being thrown.
    let trail = [{ x: e.clientX, y: e.clientY, t: performance.now() }];
    wake();

    const onMove = (ev) => {
        if (!dragged && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 6) {
            dragged = true;
            b.rig.move("dizzy", { quiet: true });
            say(GRAB_SOUND);
        }
        if (!dragged) return;
        const { maxX, floor } = bounds();
        place(Math.min(Math.max(0, ev.clientX - offX), maxX), Math.min(Math.max(0, ev.clientY - offY), floor));
        const now = performance.now();
        trail.push({ x: ev.clientX, y: ev.clientY, t: now });
        trail = trail.filter((p) => now - p.t < 100);
    };
    const onUp = () => {
        el.removeEventListener("pointermove", onMove);
        el.removeEventListener("pointerup", onUp);
        el.removeEventListener("pointercancel", onUp);
        b.held = false;
        b.home.classList.remove("held");
        if (!dragged) {
            b.rig.move("hop", { quiet: true });
            b.rig.talk();
            return;
        }
        const first = trail[0];
        const last = trail[trail.length - 1];
        const dt = Math.max(16, last.t - first.t) / 1000;
        const cap = 3200;
        b.vx = Math.max(-cap, Math.min(cap, (last.x - first.x) / dt));
        b.vy = Math.max(-cap, Math.min(cap, (last.y - first.y) / dt));
        fly();
    };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
}

/** Let her fly: gravity pulls her down, and she bounces off the walls, the ceiling and the floor. */
function fly() {
    const b = buddy;
    b.flying = true;
    b.spin = 0;
    let last = performance.now();
    const step = (now) => {
        if (buddy !== b) return;
        const dt = Math.min(0.033, (now - last) / 1000);
        last = now;
        const { maxX, floor } = bounds();
        b.vy += GRAVITY * dt;
        let x = b.x + b.vx * dt;
        let y = b.y + b.vy * dt;
        if (x < 0 || x > maxX) {
            x = x < 0 ? 0 : maxX;
            b.vx = -b.vx * BOUNCE;
            if (Math.abs(b.vx) > 250) play(POKE_SOUND);
        }
        if (y < 0) {
            y = 0;
            b.vy = -b.vy * BOUNCE;
        }
        if (y >= floor) {
            y = floor;
            const hit = b.vy;
            b.vy = -b.vy * BOUNCE;
            b.vx *= FRICTION;
            if (hit > 500 && hit <= 900) play(POKE_SOUND);
            // Slow enough: she's landed.
            if (Math.abs(b.vy) < 220) {
                place(x, floor);
                land(hit);
                return;
            }
        }
        // She tumbles as she flies, turning with how fast she's going sideways.
        b.spin += b.vx * dt * 0.6;
        b.rig.el.style.rotate = `${b.spin}deg`;
        place(x, y);
        b.frame = requestAnimationFrame(step);
    };
    b.frame = requestAnimationFrame(step);
}

/** Back on her feet: a squish if she came down hard, otherwise straight back to standing. */
function land(speed) {
    const b = buddy;
    b.flying = false;
    b.vx = 0;
    b.vy = 0;
    b.rig.el.style.rotate = "";
    if (speed > 900) {
        say(CRASH_SOUND);
        b.rig.move("squish", { quiet: true, face: "ko" });
        b.rig.later(() => b.rig.currentMove !== "dizzy" && b.rig.move("dizzy", { quiet: true }), 1500);
        b.rig.later(() => b.rig.currentMove === "dizzy" && b.rig.move("idle", { quiet: true }), 3300);
    } else {
        b.rig.move("squish", { quiet: true });
    }
    resetIdle();
}

/** Every so often she strolls a little way along the floor, then idles again. */
function planWander() {
    clearTimeout(wanderTimer);
    wanderTimer = setTimeout(() => {
        if (!buddy) return;
        if (!calm() && buddy.rig.currentMove === "idle" && !buddy.held && !buddy.flying && !document.hidden) {
            const { maxX, floor } = bounds();
            const to = Math.min(maxX, Math.max(4, buddy.x + (Math.random() < 0.5 ? -1 : 1) * (60 + Math.random() * 160)));
            const steps = Math.abs(to - buddy.x);
            if (steps > 30) {
                buddy.rig.move("walk", { quiet: true });
                const ms = steps * 14;
                buddy.home.style.transition = `transform ${ms}ms linear`;
                place(to, floor);
                buddy.rig.later(() => {
                    if (!buddy) return;
                    buddy.home.style.transition = "";
                    if (buddy.rig.currentMove === "walk") buddy.rig.move("idle", { quiet: true });
                }, ms);
            }
        }
        planWander();
    }, 9000 + Math.random() * 14000);
}

/** After a while with nothing happening she dozes off; anything you do wakes her up. */
function resetIdle() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => buddy && !buddy.held && !buddy.flying && buddy.rig.move("sleep", { quiet: true }), IDLE_SLEEP_MS);
}

function wake() {
    if (buddy?.rig.currentMove === "sleep") buddy.rig.move("hop", { quiet: true });
    resetIdle();
}

window.addEventListener("resize", keepInside);
/** A bow, with a thank-you in her voice. @param {MascotRig} rig */
function bowThanks(rig) {
    rig.move("bow");
    rig.later(() => rig.currentMove === "bow" && rig.talk(null), 250);
}

/**
 * The buddy reacts to something that just happened. No text, only moves and her voice.
 * @param {"page"|"cart"|"bought"|"error"|"hello"|"thanks"|"bye"} what
 */
export function mascotReact(what) {
    if (!buddy || buddy.held || buddy.flying) return;
    wake();
    const rig = buddy.rig;
    switch (what) {
        case "page":
            // A little squish when you change pages; no sound, so she never gets in the way.
            if (rig.currentMove === "idle") rig.move("squish", { quiet: true });
            break;
        case "cart":
            rig.move("hop");
            break;
        case "bought":
            // A cheer, then a thank-you bow.
            rig.move("cheer");
            rig.talk(null);
            rig.later(() => rig.currentMove === "cheer" && bowThanks(rig), 2600);
            break;
        case "listed":
            bowThanks(rig);
            break;
        case "thanks":
            bowThanks(rig);
            break;
        case "error":
            rig.move("dizzy");
            rig.later(() => rig.currentMove === "dizzy" && rig.move("idle", { quiet: true }), 3200);
            break;
        case "hello":
            rig.move("wave");
            rig.talk(null);
            break;
        case "bye":
            rig.move("sad");
            rig.later(() => rig.currentMove === "sad" && rig.move("idle", { quiet: true }), 2400);
            break;
    }
}

// Any mascotHTML() placeholder that shows up on the page comes to life on its own.
new MutationObserver((records) => {
    if (records.some((r) => r.addedNodes.length)) mountMascots(document);
}).observe(document.documentElement, { childList: true, subtree: true });

window.addEventListener("fbay:settings", () => (buddyWanted() ? startBuddy() : stopBuddy()));
["pointerdown", "keydown"].forEach((type) => window.addEventListener(type, () => buddy && resetIdle(), { passive: true, capture: true }));
