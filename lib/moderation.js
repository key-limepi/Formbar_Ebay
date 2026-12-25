const { now } = require("./db");
const { MarketError } = require("./market");

/**
 * Keeping Formhire's messages clean, and letting people report each other.
 *
 * The filter (checkText) looks through what someone writes for:
 *  - swearing, slurs, sexual words, and bullying or threats ("kys", "kill yourself"),
 *  - phone numbers and email addresses (blocked so students don't hand out contact details, but
 *    not counted as inappropriate).
 * It isn't fooled by the usual tricks: capitals, accents, look-alike letters (a/@/4, s/$/5,
 * i/1/!), letters stretched out ("fuuuuck"), dots or spaces between letters ("f.u.c.k",
 * "f u c k"), or invisible characters. Words that only contain a bad word ("class", "assess",
 * "Scunthorpe", "cockpit") are left alone, because whole words are compared, not bits of words.
 *
 * Someone who sends something inappropriate isn't allowed to send it, and is banned from Fbay for
 * two hours (admins and teachers are only stopped). Every catch is saved for the admins to see.
 */

const BAN_HOURS = 2;
/** Two things written this close together are also checked as one ("fu", then "ck"). */
const RECENT_MS = 3 * 60 * 1000;

/**
 * Bad words by kind. Each is a word as it's written after cleaning (lowercase, letters only).
 * `stems` also match longer words that start with them ("fucking", "shitty"); `words` match only
 * the whole word, because they're the start of ordinary words too ("ass" in "assignment").
 */
const LISTS = {
    swearing: {
        stems: ["fuck", "fuk", "fck", "fuq", "fux", "fvck", "phuck", "phuk", "fking", "fkin", "fkn", "fcking", "fukin", "motherfuck", "mofo", "shit", "shyt", "biatch", "btch", "biotch", "azzhole", "kunt", "shit", "bullshit", "bitch", "cunt", "dickhead", "asshole", "arsehole", "bastard", "wank", "twat", "douche", "jackass", "dumbass", "fatass", "badass"],
        words: ["fk", "stfu", "gtfo", "sht", "lmfao", "azz", "ass", "asses", "arse", "dik", "dck", "dick", "dicks", "cock", "cocks", "piss", "pissed", "goddamn", "wtf", "stfu", "prick", "pricks"],
    },
    slurs: {
        stems: ["nigg", "nigr", "nibba", "niqq", "nlgg", "faggot", "fagot", "retard", "tranny", "wetback", "kkk"],
        words: ["fag", "fags", "fgt", "nig", "nigs", "nigar", "nigah", "niga", "negro", "chink", "chinks", "spic", "spics", "kike", "kikes", "beaner", "beaners", "gook", "gooks", "dyke", "dykes", "coon", "coons"],
    },
    sexual: {
        stems: ["porn", "pussy", "pussies", "penis", "vagina", "boob", "titty", "titties", "dildo", "blowjob", "handjob", "horny", "jizz", "orgasm", "masturbat", "hentai", "slut", "whore", "milf", "onlyfans", "pornhub", "xvideo", "xxx", "nsfw", "erotic", "fetish", "bdsm", "rule34", "testicle", "scrotum", "clitoris", "ruleea"],
        words: ["sex", "sexy", "sexx", "secks", "seggs", "sexting", "peen", "thot", "thots", "rape", "raped", "rapist", "anal", "boner", "cum", "cumming", "nude", "nudes", "tits", "hoe", "hoes", "clit", "clits"],
    },
};

/** Words that start like a bad stem but are fine. */
const ALLOWED = new Set([
    "class", "classes", "classic", "pass", "passes", "passed", "glass", "grass", "mass", "bass", "assess", "assignment", "assist", "assistant", "assume", "associate",
    "cockpit", "cocktail", "cockatoo", "peacock", "hancock", "scunthorpe", "shitake", "shiitake", "prickly", "pricked", "dickens", "dickinson",
    "spicy", "spice", "spicer", "coonhound", "raccoon", "cocoon", "tycoon", "document", "cucumber", "cumulative", "cumbersome", "circumference", "accumulate",
    "sextant", "sexton", "essex", "middlesex", "therapist", "grape", "drape", "scrape", "titan", "title", "titles", "titled",
    "penistone", "bassoon", "lana", "shitakes", "shiitakes", "rapped", "rapping", "rapper", "rappers", "niggle", "niggles", "niggled", "niggling", "niggly", "poorness", "analysis", "analog", "analogy", "analyze", "niger", "nigeria", "snigger", "retardant", "retardants", "pissarro",
]);

/** Bullying, threats and telling someone to hurt themselves. Matched on the cleaned text. */
const PHRASES = [
    { kind: "threats", re: /\b(kill|hurt|shoot|stab)(ing)? (you|u|ya|yourself|urself|ur ?self)\b/ },
    { kind: "threats", re: /\bbeat(ing)? (you|u|ya) up\b/ },
    { kind: "threats", re: /\b(go|pls|please|just) (die|kill yourself|kill urself|hang yourself|jump off)\b/ },
    { kind: "threats", re: /\bkys\b|\bkill ?ur ?self\b|\bkill ?yourself\b|\bunalive (yourself|urself)\b/ },
    { kind: "threats", re: /\b(i will|ill|im gonna|i am going to|imma) (find|kill|hurt|beat|end) (you|u)\b/ },
    { kind: "bullying", re: /\b(you|u|ur|youre|you are) (are )?(so )?(stupid|ugly|fat|worthless|dumb|an idiot|a loser|trash|garbage|disgusting|pathetic)\b/ },
    { kind: "bullying", re: /\b(nobody|no one) (likes|loves|cares about) (you|u)\b/ },
    { kind: "bullying", re: /\b(shut up|stfu) (you|u)\b/ },
];

/** Look-alike characters, and what letter they stand for. */
const LOOK_ALIKES = { "^": "a", "%": "x", "&": "e", "¢": "c", "¥": "y", "§": "s", "@": "a", 4: "a", "8": "b", "(": "c", 3: "e", 6: "g", 9: "g", "#": "h", 1: "i", "!": "i", "|": "i", 0: "o", "$": "s", 5: "s", 7: "t", "+": "t", 2: "z", "€": "e", "£": "l", "¡": "i" };

/** Cyrillic and Greek letters that look like Latin ones. */
const HOMOGLYPHS = { ᴀ: "a", ʙ: "b", ᴄ: "c", ᴅ: "d", ᴇ: "e", ꜰ: "f", ɢ: "g", ʜ: "h", ɪ: "i", ᴊ: "j", ᴋ: "k", ʟ: "l", ᴍ: "m", ɴ: "n", ᴏ: "o", ᴘ: "p", ǫ: "q", ʀ: "r", ꜱ: "s", ᴛ: "t", ᴜ: "u", ᴠ: "v", ᴡ: "w", ʏ: "y", ᴢ: "z", ı: "i", ł: "l", ø: "o", đ: "d", ß: "ss", æ: "ae", œ: "oe", ɑ: "a", ɡ: "g", ʋ: "u", ɯ: "w", ɐ: "a", ǝ: "e", ɥ: "h", ʇ: "t", ʞ: "k", ɹ: "r", ʍ: "w", ʎ: "y", ɔ: "c", а: "a", е: "e", о: "o", р: "p", с: "c", х: "x", у: "y", к: "k", м: "m", т: "t", в: "b", н: "h", і: "i", ѕ: "s", α: "a", ο: "o", ε: "e", ι: "i", κ: "k", ν: "v", τ: "t", υ: "u", ρ: "p", ј: "j", һ: "h", ԁ: "d", ԛ: "q", ԝ: "w", ӏ: "l", ɩ: "i", β: "b", η: "n", χ: "x", ϲ: "c", ς: "c", ѵ: "v", ш: "w", п: "n", и: "u", г: "r", я: "r", ц: "u", ч: "y", ь: "b", з: "e", д: "d", л: "n" };

/** @param {string} text */
function baseText(text) {
    return String(text ?? "")
        .normalize("NFKD")
        .replace(/\p{M}/gu, "") // accents, and "zalgo" marks piled on letters
        .replace(/[\p{Cf}\u034f\u115f\u1160\u17b4\u17b5\u180e\u2800\u3164\uffa0\ufe00-\ufe0f]/gu, "") // invisible characters
        .replace(/[\u{1F1E6}-\u{1F1FF}]/gu, (c) => String.fromCharCode(c.codePointAt(0) - 0x1f1e6 + 97)) // 🇫🇺 flag letters
        .replace(/[\u{1F130}-\u{1F149}\u{1F170}-\u{1F189}]/gu, (c) => String.fromCharCode(((c.codePointAt(0) - 0x1f130) % 0x40) + 97)) // 🅵 🄵 boxed letters
        .toLowerCase()
        .replace(/./gsu, (c) => HOMOGLYPHS[c] ?? c);
}

/**
 * Lowercase words with look-alikes turned into letters. A number on its own stays a number
 * ("I'll do it in 3 days"); only digits mixed in with letters are read as letters ("sh1t").
 * @param {string} text
 * @returns {string[]}
 */
function words(text) {
    return baseText(text)
        // Contractions, so "who're" isn't read as two pieces of a bad word.
        .replace(/n['’]t\b/g, " not")
        .replace(/['’](re|ll|ve|d|m|s)\b/g, (m, e) => ({ re: " are", ll: " will", ve: " have", d: " would", m: " am", s: "s" })[e])
        .split(/[^a-z0-9@$!|(#+€£¡^%&¢¥§]+/)
        .filter(Boolean)
        .map((w) => (/[a-z]/.test(w) ? [...w].map((c) => LOOK_ALIKES[c] ?? c).join("").replace(/[^a-z]/g, "") : w))
        .filter(Boolean);
}

/** "fuuuuck" -> "fuck", "shiiit" -> "shit". Letters doubled in real words stay ("ass", "boob"). */
const squeeze = (w) => w.replace(/(.)\1{2,}/g, "$1$1");
const single = (w) => w.replace(/(.)\1+/g, "$1");

/** Is this one word a bad one? Returns its kind, or null. */
function badWord(word) {
    // Letters swapped for ones that sound or look the same: "phuck", "fvck", "niqqa", "azz".
    const swapped = (w) => w.replace(/ph/g, "f").replace(/vv/g, "w").replace(/v/g, "u").replace(/q/g, "g").replace(/z/g, "s").replace(/ck/g, "k");
    const forms = new Set([word, squeeze(word), single(word)]);
    for (const f of [...forms]) for (const g of [swapped(f), single(swapped(f))]) if (!ALLOWED.has(f)) forms.add(g);
    for (const form of forms) {
        if (ALLOWED.has(form)) return null;
        for (const [kind, list] of Object.entries(LISTS)) {
            if (list.words.includes(form)) return kind;
            if (list.stems.some((s) => form.startsWith(s) || (s.length >= 5 && form.includes(s) && !safeInside(form, s)))) return kind;
        }
    }
    return null;
}

/** The most text one request may have checked (every box added up). */
const MAX_SCREEN_CHARS = 20000;

/**
 * Check something someone wrote.
 * @param {string} text
 * @returns {{ok: true} | {ok: false, kind: string, inappropriate: boolean, message: string}}
 */
function checkText(text) {
    const raw = String(text ?? "");
    if (!raw.trim()) return { ok: true };
    // Starred-out words: "f*ck", "sh**", "b*tch".
    for (const masked of baseText(raw).match(/(?<![a-z])[a-z]*\*+[a-z*]*/g) || []) {
        // Each run of stars stands for at least one letter, so a piece longer than any listed word
        // can't be one (and a very long one would make a pattern too big to build).
        if (masked.length > 40) continue;
        if (!/[a-z]/.test(masked) || masked.replace(/\*/g, "").length < 1) continue;
        const re = new RegExp(`^${masked.replace(/\*+/g, "[a-z]{1,3}")}$`);
        const all = Object.entries(LISTS).flatMap(([kind, l]) => [...l.stems, ...l.words].map((w) => [kind, w]));
        const hit = all.find(([, w]) => w.length >= 3 && re.test(w));
        if (hit) return found(hit[0]);
    }
    const list = words(raw);
    for (const w of list) {
        const kind = badWord(w);
        if (kind) return found(kind);
    }
    // Letters split up by spaces or dots: "f u c k", "s.h.i.t". Join runs of one-letter words.
    let run = "";
    for (const w of [...list, ""]) {
        if (w.length === 1) {
            run += /[a-z]/.test(w) ? w : LOOK_ALIKES[w] ?? "#"; // "s h 1 t": a lone digit among lone letters is a letter
            continue;
        }
        // The run can pick up a real one-letter word on either side ("a f u c k"), so look inside it too.
        const kind = run.length >= 3 ? badWord(run) || backwardsBad(run) || Object.entries(LISTS).find(([, l]) => [...l.stems, ...l.words].some((w) => w.length >= 4 && run.includes(w)))?.[0] || PHRASES.find((p) => p.re.test(` ${run} `))?.kind : null;
        if (kind) return found(kind);
        run = "";
    }
    // A word split into short pieces: "fu ck", "sh it", "b itch". Join 2-4 short neighbours.
    for (let i = 0; i < list.length; i++) {
        let joined = list[i];
        for (let j = i + 1; j < Math.min(list.length, i + 4); j++) {
            if (list[j].length > 4 || list[j - 1].length > 4 || /\d/.test(list[j])) break;
            joined += list[j];
            if (list.slice(i, j + 1).every((w) => REAL_SHORT.has(w))) continue;
            const kind = strictBad(joined);
            if (kind) return found(kind);
        }
    }
    // Written backwards: "kcuf", "tihs".
    for (const w of list) {
        const kind = backwardsBad(w);
        if (kind) return found(kind);
    }
    // Hidden inside a run of letters with no spaces at all ("youarefuckingdumb"): only long stems, so
    // ordinary words that happen to contain a short bad word stay fine.
    for (const w of list) {
        if (w.length < 8 || ALLOWED.has(w)) continue;
        const hit = Object.entries(LISTS).find(([, l]) => l.stems.some((s) => (s.length >= 5 || HIDDEN_SHORT.includes(s)) && w.includes(s) && !safeInside(w, s)));
        if (hit) return found(hit[0]);
    }
    const sentence = ` ${list.join(" ")} `;
    for (const p of PHRASES) if (p.re.test(sentence)) return found(p.kind);
    // Contact details: blocked, but not a ban.
    const plain = baseText(raw);
    if (/(?<![a-z0-9._%+-])[a-z0-9._%+-]+\s*(@|\(at\)|\[at\])\s*[a-z0-9-]+\s*(\.|\(dot\)|\[dot\])\s*[a-z]{2,}/.test(plain)) return contact("an email address");
    if (/(?<![a-z0-9._%+-])[.%+-]*\b[a-z0-9._%+-]+\s+at\s+[a-z0-9-]+\s+dot\s+(com|net|org|edu|gov|us|io|co|me)\b/.test(plain)) return contact("an email address");
    if (/(\+?\d[\s().-]*){10,}/.test(plain) || /\b\d{3}[\s.-]\d{4}\b/.test(plain)) return contact("a phone number");
    // Phone numbers spelled out: "five five five one two three four".
    const spelled = plain.replace(/\b(zero|oh|one|two|three|four|five|six|seven|eight|nine)\b/g, (n) => String(NUMBER_WORDS.indexOf(n === "oh" ? "zero" : n)));
    if (spelled !== plain && /(\d[\s,.-]*){7,}/.test(spelled)) return contact("a phone number");
    // Other ways to get in touch off Fbay: Discord invites, "add me on snap".
    if (/discord(app)?\s*\.\s*(gg|com\s*\/\s*invite)\s*\//.test(plain) || /\b(add|dm|message|text|hmu|hit) me (up )?(on|at) (snap|snapchat|sc|insta|instagram|ig|discord|tiktok|whatsapp|telegram|kik)\b/.test(plain)) {
        return contact("other ways to contact you");
    }
    return { ok: true };
}

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

/** Ordinary long words that have a bad stem inside them. */
const SAFE_INSIDE = ["scunthorpe", "shitake", "shiitake", "cockpit", "cocktail", "peacock", "hancock", "dickens", "therapist", "penistone", "snigger", "retardant", "pissarro", "assassin", "mishit", "pushit", "cumbersome", "document", "circumstance", "circumference", "accumulate", "cucumber", "bassoon", "classic", "grasshopper", "passport", "password", "massachusetts", "embassy", "ambassador", "harass", "compass", "titan", "constitution", "petition", "repetition", "competition", "appetite", "titled", "denigrat", "swank", "thorny", "sclerotic", "heterotic", "xerotic", "neurotic", "snigg", "renig"];

/** Is the bad stem in this word only because it's part of an ordinary longer word? */
const safeInside = (word, stem) => !SAFE_INSIDE.reduce((w, ok) => w.split(ok).join(" "), word).includes(stem);

/** Short stems that are bad even hidden inside a longer run of letters. Longer stems (5+) always are. */
const HIDDEN_SHORT = ["fuck", "shit", "cunt", "nigg"];

/** Endings that can follow a word written backwards ("kcuf" + "ing" is unlikely, but "aggin" is "nigga"). */
const BACKWARDS_ENDINGS = ["", "s", "a", "as", "er", "ers", "ed", "ing", "y", "z"];

/** Endings a joined-up word can have ("fu cking"), so "8 bit chiptune" isn't read as a bad word. */
const JOINED_ENDINGS = ["", "s", "es", "a", "as", "z", "y", "ing", "in", "ed", "er", "ers", "head", "hole", "face"];

/** Everyday short words: pieces that are all real words ("who are", "go ok") are left alone. */
const REAL_SHORT = new Set("a i an as at be by do go he if in is it me my no of on or so to up us we am ok hi oh the and for are but not you all any can had her was one our out day get has him his how man new now old see two way who did its let put say she too use art fun big bad run cut hit fix add end box toy fan ex bit beat know kind kick al chad chip chips".split(" "));

/** A bad word written backwards ("kcuf", "aggin"). */
function backwardsBad(w) {
    if (w.length < 4 || ALLOWED.has(w)) return null;
    const back = [...w].reverse().join("");
    return Object.entries(LISTS).find(([, l]) => l.words.includes(back) || l.stems.some((s) => s.length >= 4 && BACKWARDS_ENDINGS.some((e) => back === s + e)))?.[0] ?? null;
}

/** badWord, without the forms that squash doubled letters (so joined pieces don't make "anall" into "anal"). */
function strictBad(word) {
    if (ALLOWED.has(word)) return null;
    for (const [kind, list] of Object.entries(LISTS)) {
        if (list.words.includes(word) || list.stems.some((s) => JOINED_ENDINGS.some((e) => word === s + e))) return kind;
    }
    return null;
}

function found(kind) {
    return { ok: false, kind, inappropriate: true, message: "That has something inappropriate in it, so it wasn't saved." };
}

function contact(what) {
    return { ok: false, kind: "contact", inappropriate: false, message: `For everyone's safety, you can't share ${what} here. Keep talking on Fbay and Formhire.` };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS moderation_flags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL,
    place TEXT NOT NULL DEFAULT '',
    banned INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS user_reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reporter_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    reason TEXT NOT NULL,
    details TEXT NOT NULL DEFAULT '',
    place TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',
    handled_by INTEGER,
    handled_at TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_user_reports_status ON user_reports (status);
`;

const REPORT_REASONS = {
    messages: "Inappropriate messages",
    bullying: "Bullying or threats",
    scam: "Scam or didn't do the work",
    spam: "Spam",
    other: "Something else",
};

class Moderation {
    /**
     * @param {Object} opts
     * @param {import("./market").Market} opts.market
     * @param {import("./admin").Admin} [opts.admin] - Needed to ban; without it messages are only blocked.
     */
    constructor({ market, admin = null }) {
        this.market = market;
        this.admin = admin;
        this.db = market.db;
        this.db.exec(SCHEMA);
        /** @type {Map<number, {text: string, at: number}>} The end of what each person last wrote. */
        this.recent = new Map();
    }

    /**
     * Stop text that breaks the rules before it's saved. Inappropriate text bans the writer for
     * two hours. Throws a MarketError with the reason, so nothing is saved.
     * @param {import("./market").Actor} actor
     * @param {string[]} texts
     * @param {string} place - Where it was written, for the admins ("Formhire order #3").
     */
    async screen(actor, texts, place, { together = [], links = [], recent = false } = {}) {
        // Nothing Fbay saves is longer than a couple of thousand characters, so far more than that is
        // never real writing: turn it away before spending time checking it.
        if ([...texts, ...links].reduce((n, t) => n + String(t ?? "").length, 0) > MAX_SCREEN_CHARS) throw new MarketError("That's too much text. Please shorten it.");
        const checks = texts.map((text) => ({ text, result: checkText(text) }));
        for (const text of links) {
            const result = checkText(text.replace(/\d{5,}/g, " "));
            if (!result.ok && result.inappropriate) checks.push({ text, result });
        }
        // Words split across boxes, or across messages sent one after another ("fu", then "ck"):
        // only bad words count here, so numbers in two boxes don't look like a phone number.
        // Every two boxes are tried next to each other both ways round, whatever order the form sent them in.
        const last = this.recent.get(actor.id);
        const lastText = recent && last && Date.now() - last.at < RECENT_MS ? last.text : "";
        const boxes = together.slice(0, 30);
        const joined = boxes.length > 1 ? [boxes.join(" "), ...boxes.flatMap((a, i) => boxes.filter((_, j) => j !== i).map((b) => `${a.slice(-40)} ${b.slice(0, 40)}`))] : [];
        for (const text of [...joined, lastText && `${lastText} ${texts.join(" ")}`]) {
            if (!text) continue;
            const result = checkText(text);
            if (!result.ok && result.inappropriate) checks.push({ text: lastText && text.startsWith(lastText) ? `${lastText} | ${texts.join(" ")}` : text, result });
        }
        for (const { text, result } of checks) {
            if (result.ok) continue;
            let banned = false;
            if (result.inappropriate && this.admin && !this.admin.isProtected(actor.id)) {
                const current = this.admin.banOf(actor.id);
                if (!current || current.expiresAt) {
                    const expiresAt = new Date(Date.now() + BAN_HOURS * 3600 * 1000).toISOString();
                    const why = `Wrote something inappropriate (${place}).`;
                    await this.admin.applyBan(actor.id, why, 0, expiresAt, false, { keepCommitments: true });
                    this.admin.log({ id: 0, displayName: "Fbay" }, "auto_ban", { targetUserId: actor.id, detail: `${BAN_HOURS} hours: ${why}` });
                    banned = true;
                }
            }
            this.db
                .prepare("INSERT INTO moderation_flags (user_id, kind, text, place, banned, created_at) VALUES (?, ?, ?, ?, ?, ?)")
                .run(actor.id, result.kind, String(text).slice(0, 500), place, banned ? 1 : 0, now());
            throw new MarketError(banned ? `${result.message} You're banned from Fbay and Formhire for ${BAN_HOURS} hours.` : result.message, banned ? 403 : 400);
        }
        if (recent) {
            const short = texts.join(" ").slice(-40);
            this.recent.set(actor.id, { text: short, at: Date.now() });
            if (this.recent.size > 5000) this.recent.delete(this.recent.keys().next().value);
        }
    }

    /**
     * Report someone to the admins.
     * @param {import("./market").Actor} actor
     * @param {number} userId
     * @param {{reason?: string, details?: string, place?: string}} input
     */
    report(actor, userId, input = {}) {
        const id = Number(userId);
        if (!Number.isSafeInteger(id) || id < 1) throw new MarketError("Who are you reporting?");
        if (id === actor.id) throw new MarketError("You can't report yourself.");
        const reason = String(input.reason ?? "");
        if (!Object.hasOwn(REPORT_REASONS, reason)) throw new MarketError("Pick a reason.");
        const details = String(input.details ?? "").trim().slice(0, 500);
        const place = String(input.place ?? "").trim().slice(0, 80);
        if (this.db.prepare("SELECT 1 FROM user_reports WHERE reporter_id = ? AND user_id = ? AND status = 'open'").get(actor.id, id)) {
            throw new MarketError("You already reported this person. The admins will look at it soon.");
        }
        const today = this.db.prepare("SELECT COUNT(*) AS n FROM user_reports WHERE reporter_id = ? AND created_at > ?").get(actor.id, new Date(Date.now() - 86400000).toISOString()).n;
        if (today >= 10) throw new MarketError("You've sent a lot of reports today. Try again tomorrow.");
        this.market.rememberUser(actor.id, actor.displayName);
        this.db
            .prepare("INSERT INTO user_reports (reporter_id, user_id, reason, details, place, created_at) VALUES (?, ?, ?, ?, ?, ?)")
            .run(actor.id, id, reason, details, place, now());
        return { ok: true };
    }

    /** Open reports, and what the filter caught lately, for the admin panel: from one site, or both (null). */
    adminList(status = "open", site = null) {
        // One admin panel covers both sites: a report or catch is Formhire's when it happened there.
        const onFormhire = "(place LIKE '%Formhire%' OR place LIKE '%Formverr%')";
        const siteWhere = site === "formhire" ? onFormhire : site === "fbay" ? `NOT ${onFormhire}` : "1";
        const siteOf = (place) => (/formhire|formverr/i.test(place || "") ? "formhire" : "fbay");
        const reports = this.db
            .prepare(`SELECT * FROM user_reports WHERE ${siteWhere} ${status === "all" ? "" : "AND status = 'open'"} ORDER BY id DESC LIMIT 100`)
            .all()
            .map((r) => ({
                id: r.id,
                reason: REPORT_REASONS[r.reason] || r.reason,
                details: r.details,
                place: r.place,
                site: siteOf(r.place),
                status: r.status,
                createdAt: r.created_at,
                reporter: { id: r.reporter_id, displayName: this.market.userName(r.reporter_id) },
                user: { id: r.user_id, displayName: this.market.userName(r.user_id), ban: this.admin?.banOf(r.user_id) ?? null, formhireBan: this.admin?.formhireBanOf(r.user_id) ?? null, reports: this.db.prepare("SELECT COUNT(*) AS n FROM user_reports WHERE user_id = ?").get(r.user_id).n },
            }));
        const flags = this.db
            .prepare(`SELECT * FROM moderation_flags WHERE ${siteWhere} ORDER BY id DESC LIMIT 50`)
            .all()
            .map((f) => ({ id: f.id, kind: f.kind, text: f.text, place: f.place, site: siteOf(f.place), banned: Boolean(f.banned), createdAt: f.created_at, user: { id: f.user_id, displayName: this.market.userName(f.user_id) } }));
        const open = this.db.prepare(`SELECT COUNT(*) AS n FROM user_reports WHERE status = 'open' AND ${siteWhere}`).get().n;
        return { reports, flags, open, reasons: REPORT_REASONS };
    }

    /** An admin closes a report. */
    resolve(actor, reportId) {
        const row = this.db.prepare("SELECT * FROM user_reports WHERE id = ?").get(Number(reportId));
        if (!row) throw new MarketError("That report doesn't exist.", 404);
        this.db.prepare("UPDATE user_reports SET status = 'closed', handled_by = ?, handled_at = ? WHERE id = ?").run(actor.id, now(), row.id);
        return { ok: true };
    }
}

module.exports = { Moderation, checkText, REPORT_REASONS, MODERATION_BAN_HOURS: BAN_HOURS };
