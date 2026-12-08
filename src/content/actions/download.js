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
            const result = await runtime.messaging.send({
                cmd: commands.DOWNLOAD,
                url: src,
                referer: win.location.href,
                priorityExt: src.match(/#([\da-z]{3,4})$/i)?.[1],
                filenameCtx: {
                    filename: item?.[3] || target?.IMGS_filename || PVI.CNT?.filename || PVI.VID?.filename || PVI.IMG?.filename,
                    ext: { img: "jpg", video: "mp4", audio: "mp3" }[type],
                    index: isAlbum ? String(album[0]) : "",
                    album: isAlbum ? (album.title || doc.title || "") : "",
                    title: doc.title || "",
                    page_host: win.location.hostname,
                    link_host: url.parse(link, win.location.href)?.hostname || "",
                    file_host: url.host(src),
                },
            });
            if (!result.ok) throw new Error(result.message || result.error);
        } catch (error) {
            console.warn("[BAIM download] Download failed", error);
            PVI.showMsg(runtime.i18n._("DOWNLOAD_FAILED"));
        }
    }

    Object.assign(runtime.download, { download });
})();
