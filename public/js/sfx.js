// Wii-style sound effects. Files live in /sounds (copied from the project's sound pack).

import { getSettings } from "./settings.js";

const SOUNDS = {
    start: { src: "/sounds/WII-START.wav", volume: 0.7 },
    welcome: { src: "/sounds/Welcome.wav", volume: 0.6 },
    hover: { src: "/sounds/Reverberate_Sound.wav", volume: 0.3 },
    click: { src: "/sounds/Click.wav", volume: 0.6 },
    click2: { src: "/sounds/Click2.wav", volume: 0.6 },
    select: { src: "/sounds/BOARD_SELECT.wav", volume: 0.55 },
    open: { src: "/sounds/Open.wav", volume: 0.55 },
    close: { src: "/sounds/Close.wav", volume: 0.55 },
    error: { src: "/sounds/Error.wav", volume: 0.45 },
    errorPopup: { src: "/sounds/Error_With_Message_Popup.wav", volume: 0.45 },
    notify: { src: "/sounds/Notification.wav", volume: 0.4 },
    success: { src: "/sounds/COPY-FINISH.wav", volume: 0.65 },
    purchaseComplete: { src: "/sounds/SE_DOWNLOAD_COMPLETE.wav", volume: 0.65 },
    page: { src: "/sounds/Page_Flip2.wav", volume: 0.55 },
    pageShort: { src: "/sounds/Page_flip_short.wav", volume: 0.55 },
    reverb: { src: "/sounds/Reverberate_Sound.wav", volume: 0.5 },
    homeOpen: { src: "/sounds/home/Sample_0000.wav", volume: 0.5 },
    homeClose: { src: "/sounds/home/Sample_0002.wav", volume: 0.5 },
    keyBack: { src: "/sounds/keyboard/Sample_0012.wav", volume: 0.5 },
    keyOk: { src: "/sounds/keyboard/Sample_0020.wav", volume: 0.5 },
    laugh: { src: "/sounds/elux_laugh.mp3", volume: 0.9 },
    textShow: { src: "/sounds/text_show.mp3", volume: 0.9 },
};

const keyboardSample = (n) => `/sounds/keyboard/Sample_${n}.wav`;

// The real keyboard clicks; a random one plays for each key press.
const KEY_SOUNDS = ["0000", "0005", "0007", "0008"].map((n) => ({ src: keyboardSample(n), volume: 0.45 }));

// Two-tone telephone keypad beeps, used only while typing a password; picked at random.
const PHONE_SOUNDS = ["0017", "0018"].map(keyboardSample);

// Every sound is scaled by this, so the whole set stays quiet and balanced.
// Settings volume 50 (the default) gives the original quiet level of 20%.
const sfxMaster = () => (getSettings().sfx ? (0.4 * getSettings().sfxVolume) / 100 : 0);

// Background music: the login track on the sign-in screen, the listing track while selling an
// item, and the shopping track everywhere else.
// Each loops quietly under the sound effects once audio is allowed, and they fade into each other.
const MUSIC_TRACKS = { login: "/music/login.mp3", shopping: "/music/shopping.mp3", listing: "/music/listing.mp3" };
// Settings volume 50 (the default) gives a music volume of 0.15.
const musicVolume = () => (0.3 * getSettings().musicVolume) / 100;
const musicAllowed = () => !muted && !silenced && unlocked && !document.hidden && getSettings().music;
const MUSIC_DELAY_MS = 300;
const MUSIC_FADE_MS = 700;
/** @type {Record<string, HTMLAudioElement>} */
const musicPlayers = {};
/** @type {keyof MUSIC_TRACKS} */
let currentTrack = "shopping";

const cache = new Map();
let muted = localStorage.getItem("fbay.muted") === "1";
// Set by silenceAll(): nothing plays again until the page is reloaded.
let silenced = false;
/** Sound effects playing right now, so silenceAll() can cut them off. */
const playing = new Set();
let unlocked = false;
let lastHover = 0;

/**
 * Pick a random entry from a list.
 * @template T
 * @param {T[]} list
 * @returns {T}
 */
const pickRandom = (list) => list[Math.floor(Math.random() * list.length)];

/**
 * Get (and cache) the base audio element for a file.
 * @param {string} src
 * @returns {HTMLAudioElement}
 */
function base(src) {
    if (!cache.has(src)) {
        const a = new Audio(src);
        a.preload = "auto";
        cache.set(src, a);
    }
    return cache.get(src);
}

/**
 * Play a sound by name. Overlapping plays use clones so rapid clicks all sound.
 * @param {keyof SOUNDS} name
 * @param {{volume?: number, evenWhenSilenced?: boolean}} [opts] - evenWhenSilenced plays it after
 *   silenceAll() (the mute button still wins).
 */
export function play(name, opts = {}) {
    const def = SOUNDS[name];
    if (!def || muted || (silenced && !opts.evenWhenSilenced) || !unlocked) return;
    playSrc(def.src, opts.volume ?? def.volume);
}

/**
 * @param {string} src
 * @param {number} volume
 */
function playSrc(src, volume) {
    const node = base(src).cloneNode();
    const level = volume * sfxMaster();
    if (level <= 0) return;
    node.volume = Math.max(0, Math.min(1, level));
    playing.add(node);
    node.addEventListener("ended", () => playing.delete(node), { once: true });
    node.play().catch(() => playing.delete(node));
}

/** Let sound play again after silenceAll(), and pick the music back up. */
export function unsilence() {
    silenced = false;
    startMusic();
}

/** Stop every sound and all music at once, and keep the page silent until unsilence() or a reload. */
export function silenceAll() {
    silenced = true;
    stopMusic();
    for (const node of playing) node.pause();
    playing.clear();
    document.querySelectorAll("audio, video").forEach((el) => el.pause());
}

/** Key click for typing and the PIN pad. */
export function key() {
    if (muted || silenced || !unlocked) return;
    const sound = pickRandom(KEY_SOUNDS);
    playSrc(sound.src, sound.volume);
}

/** Telephone keypad beep, for password fields. */
export function phoneKey() {
    if (muted || silenced || !unlocked) return;
    playSrc(pickRandom(PHONE_SOUNDS), 0.45);
}

/** Hover blip, throttled so sweeping across a list is not a buzz. */
export function hover() {
    const t = performance.now();
    if (t - lastHover < 70) return;
    lastHover = t;
    play("hover");
}

/**
 * Every sound effect file, so the loading screen can fetch them all up front.
 * @returns {string[]}
 */
export function soundFiles() {
    return [...new Set([...Object.values(SOUNDS).map((d) => d.src), ...KEY_SOUNDS.map((k) => k.src), ...PHONE_SOUNDS])];
}

/**
 * The file for a music track.
 * @param {keyof MUSIC_TRACKS} name
 * @returns {string}
 */
export function musicFile(name) {
    return MUSIC_TRACKS[name] || MUSIC_TRACKS.shopping;
}

/** Browsers only allow audio after a user gesture; the first click or key press calls this. */
export function unlock() {
    if (unlocked) return;
    unlocked = true;
    for (const def of Object.values(SOUNDS)) base(def.src);
    for (const src of [...KEY_SOUNDS.map((k) => k.src), ...PHONE_SOUNDS]) base(src);
    setTimeout(startMusic, MUSIC_DELAY_MS);
}

/**
 * The audio element for a music track (created on first use).
 * @param {keyof MUSIC_TRACKS} name
 * @returns {HTMLAudioElement}
 */
function musicPlayer(name) {
    if (!musicPlayers[name]) {
        const audio = new Audio(MUSIC_TRACKS[name]);
        audio.loop = true;
        audio.preload = "auto";
        audio.volume = musicVolume();
        musicPlayers[name] = audio;
    }
    return musicPlayers[name];
}

/**
 * Smoothly change a track's volume. Uses a timer rather than animation frames so it also
 * finishes in a background tab.
 * @param {HTMLAudioElement} audio
 * @param {number} to
 * @param {() => void} [done]
 */
function fadeTo(audio, to, done) {
    clearInterval(audio.fadeTimer);
    const from = audio.volume;
    const startedAt = performance.now();
    audio.fadeTimer = setInterval(() => {
        const k = Math.min(1, (performance.now() - startedAt) / MUSIC_FADE_MS);
        audio.volume = from + (to - from) * k;
        if (k >= 1) {
            clearInterval(audio.fadeTimer);
            done?.();
        }
    }, 30);
}

/** Start (or resume) the current music track, unless sound is off. */
function startMusic() {
    if (!musicAllowed()) return;
    const audio = musicPlayer(currentTrack);
    clearInterval(audio.fadeTimer);
    audio.volume = musicVolume();
    audio.play().catch(() => {});
}

/** Pause all music (each track resumes from the same spot). */
function stopMusic() {
    for (const audio of Object.values(musicPlayers)) {
        clearInterval(audio.fadeTimer);
        audio.pause();
    }
}

/**
 * Switch the background music, fading the old track out and the new one in.
 * @param {keyof MUSIC_TRACKS} name - "login", "shopping" or "listing".
 */
export function setMusicTrack(name) {
    if (!MUSIC_TRACKS[name] || name === currentTrack) return;
    const previous = musicPlayers[currentTrack];
    currentTrack = name;
    if (previous && !previous.paused) {
        fadeTo(previous, 0, () => {
            previous.pause();
            previous.volume = musicVolume();
        });
    }
    if (!musicAllowed()) return;
    const next = musicPlayer(name);
    next.volume = 0;
    next.play().catch(() => {});
    fadeTo(next, musicVolume());
}

// Apply music changes from the Settings screen right away.
window.addEventListener("fbay:settings", () => (musicAllowed() ? startMusic() : stopMusic()));

// Pause the music while the tab is hidden, and pick it back up when the shopper returns.
document.addEventListener("visibilitychange", () => (document.hidden ? stopMusic() : startMusic()));

export function isMuted() {
    return muted;
}

/**
 * @param {boolean} value
 */
export function setMuted(value) {
    muted = value;
    localStorage.setItem("fbay.muted", value ? "1" : "0");
    if (muted) stopMusic();
    else startMusic();
}

/**
 * Wire up hover/click/typing sounds for the whole page with event delegation.
 * Elements can pick a click sound with data-sfx="select" (or "none").
 */
export function attachGlobalSounds() {
    let lastHoverTarget = null;
    document.addEventListener("mouseover", (e) => {
        const el = e.target.closest("button, a, .card.hoverable, [data-hover]");
        if (el && el !== lastHoverTarget && !el.disabled) hover();
        lastHoverTarget = el;
    });
    document.addEventListener(
        "click",
        (e) => {
            const el = e.target.closest("button, a, [data-sfx]");
            if (!el || el.disabled) return;
            const sfx = el.dataset.sfx || (el.classList.contains("hoverable") ? "select" : "click");
            if (sfx !== "none") play(sfx);
        },
        true
    );
    document.addEventListener("keydown", (e) => {
        const t = e.target;
        if (!(t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement)) return;
        if (e.key === "Backspace") play("keyBack");
        else if (e.key === "Enter") play("keyOk");
        else if (e.key.length === 1) (t.type === "password" ? phoneKey : key)();
    });
}
