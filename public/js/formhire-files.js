// Pictures on Formhire: the "Add pictures" box used when delivering an order or entering a
// request, and the pictures shown on a message or entry. See lib/formhire-files.js.

import { esc, icon } from "./ui.js";

const MAX_FILES = 6;
const MAX_BYTES = 10 * 1024 * 1024;
const TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

const size = (bytes) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** Pictures someone sent: tap one to see it at full size, or download the original. */
export function fileGallery(files) {
    if (!files?.length) return "";
    return `<div class="fv-files">${files
        .map(
            (f) => `<figure class="fv-file"><a class="fv-file-pic" href="${esc(f.url)}" target="_blank" rel="noopener" title="Open full size"><img src="${esc(f.url)}" alt="${esc(f.name)}" loading="lazy"></a>
            <figcaption><span class="fv-file-name" title="${esc(f.name)}">${esc(f.name)}</span><a class="btn small" href="${esc(f.url)}?download=1" download="${esc(f.name)}" aria-label="Download ${esc(f.name)}">Download</a></figcaption></figure>`
        )
        .join("")}</div>`;
}

async function upload(file) {
    let res;
    try {
        res = await fetch(`/api/formhire/files?name=${encodeURIComponent(file.name || "artwork")}`, {
            method: "POST",
            headers: { "Content-Type": file.type || "application/octet-stream" },
            body: file,
            credentials: "same-origin",
        });
    } catch {
        throw new Error("Fbay couldn't be reached. Check your internet connection.");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `That picture couldn't be uploaded (${res.status}).`);
    return data.file;
}

/**
 * The "Add pictures" box. Pictures upload as soon as they're picked, dropped or pasted.
 * @param {HTMLElement} box
 * @param {Object[]} [existing] - Pictures already on the entry being changed.
 * @returns {{ids: () => Promise<string[]>}} ids() waits for uploads, and throws if one failed.
 */
export function mountFilePicker(box, existing = []) {
    /** @type {{file?: Object, name: string, preview: string, error?: string, job?: Promise}[]} */
    let items = existing.map((file) => ({ file, name: file.name, preview: file.url }));
    let note = "";
    box.classList.add("fv-picker");
    box.innerHTML = `<div class="fv-picker-items"></div><label class="btn fv-picker-add">${icon("picture", { size: 22 })}<span>Add pictures</span><input type="file" accept="${TYPES.join(",")}" multiple></label>
        <div class="muted fv-picker-note" aria-live="polite"></div>`;
    const input = box.querySelector("input");
    const draw = () => {
        box.querySelector(".fv-picker-items").innerHTML = items
            .map(
                (it, i) => `<div class="fv-picker-item${it.error ? " failed" : it.file ? "" : " busy"}" title="${esc(it.name)}"><img src="${esc(it.preview)}" alt="${esc(it.name)}">
                <button type="button" class="photo-remove" data-remove="${i}" aria-label="Remove ${esc(it.name)}">${icon("close", { size: 16 })}</button><span>${it.error ? "Didn't upload" : it.file ? size(it.file.bytes) : "Uploading..."}</span></div>`
            )
            .join("");
        box.querySelector(".fv-picker-add").classList.toggle("hidden", items.length >= MAX_FILES);
        const failed = items.find((it) => it.error);
        box.querySelector(".fv-picker-note").textContent = failed?.error || note || `Up to ${MAX_FILES} pictures, 10 MB each. PNG, JPEG, WebP or GIF. They're sent at full quality.`;
        box.querySelectorAll("[data-remove]").forEach(
            (b) =>
                (b.onclick = () => {
                    items.splice(Number(b.dataset.remove), 1);
                    note = "";
                    draw();
                })
        );
    };
    const add = (files) => {
        note = "";
        for (const f of files) {
            if (!TYPES.includes(f.type)) note = `${f.name} isn't a PNG, JPEG, WebP or GIF picture.`;
            else if (f.size > MAX_BYTES) note = `${f.name} is too big (10 MB at most).`;
            else if (items.length >= MAX_FILES) note = `You can send up to ${MAX_FILES} pictures at a time.`;
            else {
                const it = { name: f.name, preview: URL.createObjectURL(f) };
                it.job = upload(f)
                    .then((file) => (it.file = file))
                    .catch((err) => (it.error = err.message))
                    .finally(() => box.isConnected && draw());
                items.push(it);
            }
        }
        draw();
    };
    input.onchange = () => {
        add([...input.files]);
        input.value = "";
    };
    box.ondragover = (e) => {
        e.preventDefault();
        box.classList.add("over");
    };
    box.ondragleave = () => box.classList.remove("over");
    box.ondrop = (e) => {
        e.preventDefault();
        box.classList.remove("over");
        add([...e.dataTransfer.files]);
    };
    draw();
    return {
        async ids() {
            await Promise.all(items.map((it) => it.job));
            const failed = items.find((it) => it.error);
            if (failed) throw new Error(`${failed.name} didn't upload: ${failed.error} Remove it or try again.`);
            return items.map((it) => it.file.id);
        },
    };
}
