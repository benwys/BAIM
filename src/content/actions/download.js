"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win } = runtime.state;
    const { url, msg: commands } = BAIM.lib;

    async function download(message) {
        try {
            if (message?.alterDownload) {
                const response = await fetch(message.url, { credentials: "include" });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                if (/^text\/html\b/i.test(response.headers.get("Content-Type") || "")) {
                    await response.body?.cancel();
                    throw new Error("The server returned an HTML page");
                }
                const result = await runtime.messaging.send({ ...message, blob: await response.blob() });
                if (!result.ok) throw new Error(result.message || result.error);
                return;
            }

            const target = PVI.TRG;
            const album = PVI.stack[target?.IMGS_album];
            const item = Array.isArray(album) ? album[album[0]] : undefined;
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
                    page_host: win.location.hostname,
                    link_host: url.parse(link, win.location.href)?.hostname || "",
                    file_host: url.host(src),
                },
            });
            if (!result.ok) throw new Error(result.message || result.error);
        } catch (error) {
            console.warn("[BAIM] Download failed", error);
            PVI.showMsg(runtime.i18n._("DOWNLOAD_FAILED"));
        }
    }

    Object.assign(runtime.download, { download });
})();
