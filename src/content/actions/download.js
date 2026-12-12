"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;
    const { url, msg: commands } = BAIM.lib;

    const MAX_FALLBACK_BYTES = 100 * 1024 * 1024;
    const HTML_MIME_RE = /^\s*(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/i;

    async function readCappedBlob(response, contentType) {
        const declared = Number(response.headers.get("Content-Length"));
        if (Number.isFinite(declared) && declared > MAX_FALLBACK_BYTES) {
            await response.body?.cancel();
            throw new Error("File exceeds fallback download size limit");
        }
        if (!response.body?.getReader) {
            const blob = await response.blob();
            if (blob.size > MAX_FALLBACK_BYTES) {
                throw new Error("File exceeds fallback download size limit");
            }
            return blob;
        }
        const reader = response.body.getReader();
        const chunks = [];
        let total = 0;
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                total += value.byteLength;
                if (total > MAX_FALLBACK_BYTES) {
                    await reader.cancel();
                    throw new Error("File exceeds fallback download size limit");
                }
                chunks.push(value);
            }
        } finally {
            reader.releaseLock();
        }
        return new Blob(chunks, { type: contentType || "" });
    }

    // N21: optional WebP/AVIF -> PNG/JPEG conversion on save (hz.saveConvert).
    const CONVERT_TARGETS = Object.freeze({
        png: Object.freeze({ mime: "image/png", ext: "png" }),
        jpeg: Object.freeze({ mime: "image/jpeg", ext: "jpg" }),
    });
    const CONVERTIBLE_RE = /^image\/(?:webp|avif)$/i;
    const CONVERTIBLE_EXT_RE = /\.(?:webp|avif)$/i;
    // Memory cap: 40 megapixels is about 160 MB of RGBA pixels while encoding.
    const MAX_CONVERT_PIXELS = 40_000_000;
    const HEAD_TIMEOUT_MS = 5000;

    // Index access only: in a content script the bytes come from the page
    // compartment, where subarray() or wrapping them in a new typed array
    // fails with "Permission denied to access property constructor".
    function bytesText(bytes, start, end) {
        let text = "";
        for (let i = start; i < end; i++) text += String.fromCharCode(bytes[i]);
        return text;
    }

    function sniffImageType(bytes) {
        if (bytes.length >= 12 && bytesText(bytes, 0, 4) === "RIFF" && bytesText(bytes, 8, 12) === "WEBP") {
            return "image/webp";
        }
        if (bytes.length >= 12 && bytesText(bytes, 4, 8) === "ftyp" && /^avi[fs]$/.test(bytesText(bytes, 8, 12))) {
            return "image/avif";
        }
        return "";
    }

    function baseMime(value) {
        return String(value || "").split(";")[0].trim().toLowerCase();
    }

    function mayConvert(src, sniffedMime) {
        if (CONVERTIBLE_RE.test(baseMime(sniffedMime))) return true;
        if (/^data:/i.test(src)) return CONVERTIBLE_RE.test(baseMime(/^data:([^;,]+)/i.exec(src)?.[1]));
        return CONVERTIBLE_EXT_RE.test(url.parse(src, win.location.href)?.pathname || "");
    }

    async function convertForSave(src, target) {
        const knownPixels = (PVI.CNT?.naturalWidth || 0) * (PVI.CNT?.naturalHeight || 0);
        if (knownPixels > MAX_CONVERT_PIXELS) throw new Error("The image is too large to convert");
        const response = await fetch(src, { credentials: "include" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const contentType = baseMime(response.headers.get("Content-Type"));
        const blob = await readCappedBlob(response, contentType);
        const head = await blob.slice(0, 16).bytes();
        const type = sniffImageType(head) || contentType;
        // Not WebP or AVIF after all: the caller saves the original.
        if (!CONVERTIBLE_RE.test(type)) return null;
        const bitmap = await createImageBitmap(blob);
        try {
            if (bitmap.width * bitmap.height > MAX_CONVERT_PIXELS) throw new Error("The image is too large to convert");
            const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
            const ctx = canvas.getContext("2d");
            if (target.mime === "image/jpeg") {
                // JPEG has no alpha channel: flatten transparent pixels onto white.
                ctx.fillStyle = "#fff";
                ctx.fillRect(0, 0, bitmap.width, bitmap.height);
            }
            ctx.drawImage(bitmap, 0, 0);
            return await canvas.convertToBlob({ type: target.mime, quality: 0.92 });
        } finally {
            bitmap.close();
        }
    }

    // P8: private and container tabs cannot use the background HEAD probe, so
    // the background asks (needProbe) and the content script reads the MIME
    // type of an extensionless URL itself. Conversion (N21) also needs it.
    function needsMimeProbe(src) {
        return /^https?:/i.test(src) && !url.extension(src);
    }

    async function probeMime(src) {
        if (!needsMimeProbe(src)) return null;
        const controller = new AbortController();
        const timer = runtime.lifecycle.timeout(() => controller.abort(), HEAD_TIMEOUT_MS);
        try {
            const response = await fetch(src, { method: "HEAD", credentials: "include", signal: controller.signal });
            if (!response.ok) return null;
            return {
                mime: response.headers.get("Content-Type") || "",
                disposition: response.headers.get("Content-Disposition") || "",
            };
        } catch (error) {
            console.warn("[BAIM download] MIME probe failed; the background decides the extension", error);
            return null;
        } finally {
            runtime.lifecycle.cancelTimer(timer);
        }
    }

    // data: and page blob: URLs are read here: the background cannot fetch a
    // page's blob: URL, and a data: URL yields no usable file name.
    async function inlineBlob(src) {
        if (!/^(?:data|blob):/i.test(src)) return null;
        try {
            const response = await fetch(src);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const contentType = baseMime(response.headers.get("Content-Type"));
            const blob = await readCappedBlob(response, contentType);
            return { blob, mime: contentType || blob.type || "" };
        } catch (error) {
            console.warn("[BAIM download] Could not read the inline media; the background tries the URL", error);
            return null;
        }
    }

    async function download(message) {
        try {
            if (message?.alterDownload) {
                const response = await fetch(message.url, { credentials: "include" });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const contentType = response.headers.get("Content-Type") || "";
                // Same HTML test as background/downloads.mjs: a page served in
                // place of the media must not be saved under its media name.
                if (HTML_MIME_RE.test(contentType)) {
                    await response.body?.cancel();
                    throw new Error("The server returned an HTML page");
                }
                const blob = await readCappedBlob(response, contentType);
                const disposition = response.headers.get("Content-Disposition") || "";
                const result = await runtime.messaging.send({
                    ...message,
                    blob,
                    mime: contentType || blob.type || "",
                    disposition,
                });
                if (!result.ok) throw new Error(result.message || result.error);
                return;
            }

            const target = PVI.TRG;
            const album = PVI.stack[target?.IMGS_album];
            const isAlbum = Array.isArray(album) && album.length > 1;
            const item = isAlbum ? album[album[0]] : undefined;
            let src = runtime.open.getSrc();
            if (PVI.galleryState === 2) {
                src = item?.[0] || src;
                if (Array.isArray(src)) src = src[0];
            }
            if (typeof src !== "string" || !src) return;
            if (src.startsWith("#")) src = PVI.httpPrepend(src.slice(1));

            const link = target?.href || target?.IMGS_c_resolved?.URL || "";
            const type = PVI.isVideo() ? (PVI.isAudio ? "audio" : "video") : PVI.CNT?.audio ? "audio" : "img";
            PVI.showMsg(runtime.i18n._("DOWNLOAD_START"));
            const request = {
                cmd: commands.DOWNLOAD,
                url: src,
                referer: win.location.href,
                priorityExt: src.match(/#([\da-z]{3,4})$/i)?.[1],
                filenameCtx: {
                    filename: item?.[3] || target?.IMGS_filename || PVI.CNT?.filename || PVI.VID?.filename || PVI.IMG?.filename,
                    ext: { img: "jpg", video: "mp4", audio: "mp3" }[type],
                    index: isAlbum ? String(album[0]) : "",
                    album: isAlbum ? (album.title || doc.title || "") : "",
                    total: isAlbum ? String(album.length - 1) : "",
                    caption: target?.IMGS_caption || "",
                    title: doc.title || "",
                    page_host: win.location.hostname,
                    link_host: url.parse(link, win.location.href)?.hostname || "",
                    file_host: url.host(src),
                },
            };
            const convertTo = type === "img" ? CONVERT_TARGETS[runtime.cfg.current.hz.saveConvert] : undefined;
            if (convertTo && needsMimeProbe(src)) {
                const probed = await probeMime(src);
                if (probed) Object.assign(request, probed, { probed: true });
            }
            let converted = false;
            if (convertTo && mayConvert(src, request.mime)) {
                try {
                    const blob = await convertForSave(src, convertTo);
                    if (blob) {
                        Object.assign(request, { blob, mime: convertTo.mime, priorityExt: convertTo.ext });
                        request.filenameCtx.ext = convertTo.ext;
                        converted = true;
                    }
                } catch (error) {
                    console.warn("[BAIM download] Conversion failed; saving the original file", error);
                    PVI.showMsg(runtime.i18n._("SAVE_CONVERT_SKIPPED"));
                }
            }
            if (!converted) {
                const inline = await inlineBlob(src);
                if (inline) Object.assign(request, inline);
            }
            let result = await runtime.messaging.send(request);
            if (result?.needProbe && !request.probed) {
                Object.assign(request, await probeMime(src), { probed: true });
                result = await runtime.messaging.send(request);
            }
            if (!result?.ok) throw new Error(result?.message || result?.error);
        } catch (error) {
            console.warn("[BAIM download] Download failed", error);
            PVI.showMsg(runtime.i18n._("DOWNLOAD_FAILED"));
        }
    }

    // N23: opt-in drag-to-save (hz.dragToSave). Dragging the popup image at
    // least DRAG_SAVE_MIN px and releasing the button saves it like the Save
    // action; Escape or releasing near the start cancels. The native drag is
    // cancelled, so nothing is dropped on the page and the file is saved once,
    // with BAIM's file name rules.
    const DRAG_SAVE_MIN = 32;
    let dragGesture = null;

    function dragDistance(event) {
        return Math.hypot(event.clientX - dragGesture.x, event.clientY - dragGesture.y);
    }

    function endDragGesture() {
        if (!dragGesture) return;
        const { unlisten } = runtime.lifecycle;
        unlisten(win, "mousemove", onDragMove, true);
        unlisten(win, "mouseup", onDragUp, true);
        unlisten(win, "keydown", onDragKey, true);
        PVI.DIV?.classList.remove("drag-save");
        dragGesture = null;
    }

    function onDragMove(event) {
        if (!dragGesture || !event.isTrusted) return;
        if (!(event.buttons & 1)) {
            endDragGesture();
            return;
        }
        PVI.DIV?.classList.toggle("drag-save", dragDistance(event) >= DRAG_SAVE_MIN);
    }

    function onDragKey(event) {
        if (event.isTrusted && event.key === "Escape") endDragGesture();
    }

    function onDragUp(event) {
        if (!dragGesture || !event.isTrusted || event.button !== 0) return;
        const { target, src } = dragGesture;
        const far = dragDistance(event) >= DRAG_SAVE_MIN;
        endDragGesture();
        if (!far || PVI.TRG !== target || runtime.open.getSrc() !== src || PVI.state !== 4) return;
        // The click that follows the release must not close the full-zoom popup.
        runtime.state.mdownstart = false;
        runtime.lifecycle.timeout(() => {
            if (runtime.state.mdownstart === false) runtime.state.mdownstart = null;
        }, 0);
        runtime.dom.pdsp(event);
        download({});
    }

    // Called for every dragstart in the popup; true when the gesture took it.
    function dragStart(event) {
        if (!runtime.cfg.current?.hz?.dragToSave || !event?.isTrusted) return false;
        const target = event.composedPath?.()[0] ?? event.target;
        if (target !== PVI.CNT || target !== PVI.IMG || PVI.state !== 4 || PVI.galleryState === 2) return false;
        const src = runtime.open.getSrc();
        if (!src) return false;
        event.preventDefault();
        endDragGesture();
        dragGesture = {
            target: PVI.TRG,
            src,
            x: event.clientX,
            y: event.clientY,
        };
        const { listen } = runtime.lifecycle;
        listen(win, "mousemove", onDragMove, true);
        listen(win, "mouseup", onDragUp, true);
        listen(win, "keydown", onDragKey, true);
        return true;
    }

    Object.assign(runtime.download, { download, dragStart, cancelDrag: endDragGesture });
})();
