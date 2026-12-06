"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;

    let copySeq = 0;

    async function canvasToPng(el, width, height) {
        const canvas = doc.createElement("canvas");
        canvas.width = width || el.videoWidth || el.naturalWidth || el.width || el.clientWidth;
        canvas.height = height || el.videoHeight || el.naturalHeight || el.height || el.clientHeight;
        if (!canvas.width || !canvas.height) {
            throw new Error("Image has empty dimensions");
        }
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas 2D context unavailable");
        ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
        return new Promise((resolve, reject) => {
            try {
                canvas.toBlob(blob => (blob ? resolve(blob) : reject(new Error("Image export failed"))), "image/png");
            } catch (error) {
                reject(error);
            }
        });
    }

    async function fetchImageBlob(src) {
        if (!src) throw new Error("No image URL");
        let response;
        try {
            response = await fetch(src, { credentials: "include" });
        } catch (error) {
            response = await fetch(src);
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const contentType = response.headers.get("Content-Type") || "";
        if (/^text\/html\b/i.test(contentType)) {
            await response.body?.cancel();
            throw new Error("Server returned HTML instead of an image");
        }
        return response.blob();
    }

    async function blobToPng(blob) {
        if (!blob || !blob.size) throw new Error("Empty image response");
        if (/^text\/html\b/i.test(blob.type || "")) {
            throw new Error("Server returned HTML instead of an image");
        }
        if (typeof createImageBitmap === "function") {
            let bitmap;
            try {
                bitmap = await createImageBitmap(blob);
                return await runtime.clipboard.canvasToPng(bitmap, bitmap.width, bitmap.height);
            } catch (error) {
                if (blob.type === "image/png") return blob;
                console.warn("[BAIM clipboard] createImageBitmap failed, trying object URL decode", error);
            } finally {
                bitmap?.close?.();
            }
        }
        if (blob.type === "image/png") return blob;

        const objectUrl = URL.createObjectURL(blob);
        try {
            const img = await new Promise((resolve, reject) => {
                const el = new Image();
                el.onload = () => resolve(el);
                el.onerror = () => reject(new Error("Failed to decode fetched image"));
                el.src = objectUrl;
            });
            return await runtime.clipboard.canvasToPng(img);
        } finally {
            URL.revokeObjectURL(objectUrl);
        }
    }

    async function imgToPngBlob(src) {
        const url = src || PVI.IMG?.src;
        if (PVI.IMG && (!src || src === PVI.IMG.src)) {
            try {
                return await runtime.clipboard.canvasToPng(PVI.IMG);
            } catch {
                // Tainted cross-origin canvas; fall through to MV2 content-script fetch (D30).
            }
        }
        const blob = await fetchImageBlob(url);
        return blobToPng(blob);
    }

    async function vidToPngBlob(vid) {
        try {
            return await runtime.clipboard.canvasToPng(vid);
        } catch {
            // Tainted cross-origin video; retry with anonymous CORS.
        }

        const offscreenVid = doc.createElement("video");
        offscreenVid.crossOrigin = "anonymous";
        offscreenVid.src = vid.currentSrc || vid.src;
        offscreenVid.currentTime = vid.currentTime;
        try {
            await new Promise((resolve, reject) => {
                offscreenVid.onseeked = resolve;
                offscreenVid.onerror = () => reject(new Error("CORS or load failure"));
            });
            return await runtime.clipboard.canvasToPng(offscreenVid);
        } finally {
            runtime.lifecycle.timeout(() => {
                offscreenVid.removeAttribute("src");
                offscreenVid.load();
            }, 100);
        }
    }

    function createClipboardItem(blob) {
        const mime = blob.type || "image/png";
        const data = typeof cloneInto === "function"
            ? cloneInto({ [mime]: blob }, win, { cloneFunctions: false })
            : { [mime]: blob };
        return new ClipboardItem(data);
    }

    var copyImg = async function () {
        try {
            if (!navigator.clipboard?.write || typeof ClipboardItem !== "function") {
                throw new Error("Clipboard image write is unavailable on this page");
            }
            PVI.showMsg(runtime.i18n._("COPY_IMG_START"));
            let blob;
            if (PVI.isVideo()) {
                const vid = PVI.PLAYER?.el?.()?.querySelector("video") || PVI.VID;
                blob = await runtime.clipboard.vidToPngBlob(vid);
            } else {
                blob = await runtime.clipboard.imgToPngBlob(PVI.IMG?.src);
            }

            await navigator.clipboard.write([createClipboardItem(blob)]);
            PVI.showMsg(runtime.i18n._("COPY_IMG_DONE"));
        } catch (err) {
            console.warn("[BAIM clipboard] Failed to copy image", err);
            PVI.showMsg(runtime.i18n._("COPY_IMG_FAIL") + `: ${err.message}`);
        }
    };

    function execCommandCopy(text) {
        let copied = false;
        const oncopy = event => {
            event.clipboardData.setData("text/plain", text);
            event.preventDefault();
            copied = true;
        };
        runtime.lifecycle.listen(doc, "copy", oncopy);
        try {
            const ok = doc.execCommand("copy");
            return !!(ok && copied);
        } catch (error) {
            console.warn("[BAIM clipboard] execCommand copy failed", error);
            return false;
        } finally {
            runtime.lifecycle.unlisten(doc, "copy", oncopy);
        }
    }

    async function writeText(text) {
        if (!text) return false;
        if (navigator.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch (error) {
                console.warn("[BAIM clipboard] navigator.clipboard.writeText failed", error);
                return false;
            }
        }
        return execCommandCopy(text);
    }

    var copyToClipboard = async function (text, msg) {
        PVI.timers.copy = undefined;
        if (!text) return false;
        const ok = await writeText(text);
        if (ok && msg) PVI.showMsg(runtime.i18n._(msg));
        return ok;
    };

    var copyUrls = function (e, caption) {
        const hadPending = !!PVI.timers.copy;
        if (hadPending) {
            runtime.lifecycle.cancelTimer(PVI.timers.copy);
            PVI.timers.copy = undefined;
        }
        const seq = ++copySeq;
        const isKeydown = e?.type === "keydown";
        const isDouble = hadPending;
        let text = "";
        let msg = "COPY_URL_DONE";

        if (caption) {
            text = PVI.TRG?.IMGS_caption || "";
            msg = "COPY_CAPTION_DONE";
        } else if (isDouble && isKeydown) {
            text = PVI.TRG?.IMGS_caption || "";
            msg = "COPY_CAPTION_DONE";
        } else if (PVI.TRG?.IMGS_album && (PVI.galleryState === 2 || isDouble)) {
            text = runtime.open.getAlbumClean().join("\n");
            msg = "COPY_URLS_DONE";
        }

        if (!text && !caption) {
            text = runtime.open.getSrc() || "";
            msg = "COPY_URL_DONE";
        }
        if (!text) return;

        const canDouble = !caption && !isDouble && (
            (isKeydown && !!PVI.TRG?.IMGS_caption) ||
            (!isKeydown && !!PVI.TRG?.IMGS_album && PVI.galleryState !== 2)
        );

        const copyPromise = writeText(text);
        if (canDouble) {
            PVI.timers.copy = runtime.lifecycle.timeout(() => {
                PVI.timers.copy = undefined;
                copyPromise.then(ok => {
                    if (ok && seq === copySeq) PVI.showMsg(runtime.i18n._(msg));
                });
            }, 400);
        } else {
            copyPromise.then(ok => {
                if (ok && seq === copySeq) PVI.showMsg(runtime.i18n._(msg));
            });
        }
    };

    Object.assign(runtime.clipboard, { canvasToPng, imgToPngBlob, vidToPngBlob, copyImg, copyToClipboard, copyUrls });
})();
