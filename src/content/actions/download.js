"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win } = runtime.state;

    async function download(msg, ev) {
        if (!msg) PVI.showMsg(runtime.i18n._("DOWNLOAD_START"));
        let src = msg?.url || runtime.open.getSrc();

        if (PVI.galleryState === 2) {
            let album = PVI.stack[PVI.TRG?.IMGS_album] || [];
            if (album.length) {
                src = album[album[0]]?.[0] || src;
                if (Array.isArray(src)) src = src[0];
            }
        }

        if (!src) return;

        if (msg?.alterDownload) {
            try {
                let resp = await fetch(src);
                if (!resp.ok) {
                    resp = await fetch(src, { credentials: "include" });
                }
                if (!resp.ok) {
                    throw new Error(`${resp.status} ${resp.statusText}`);
                }
                resp = await resp.blob();
                msg.urlName = src.substr(src.lastIndexOf('/') + 1).split('#')[0].split('?')[0];
                msg.blob = resp;
                const result = await runtime.messaging.send(msg);
                if (result.error) throw new Error(result.message || result.error);
            } catch(e) {
                PVI.showMsg(runtime.i18n._("DOWNLOAD_FAILED") + ": " + (e.message || e));
            }

        } else {
            const album = PVI.stack[PVI.TRG.IMGS_album] || [];
            const filename = album.length ?
                album[album[0]]?.[3] :
                PVI.TRG.IMGS_filename || PVI.CNT.filename || PVI.VID.filename || PVI.IMG.filename;

            const topDomain = /^.*?((?:[^./]*\.)?(?:[^./]{2,3}\.)?[^./?#]+)($|\?|\/|#).*/;
            const urlPrefix = /^(https?:\/\/)?(www\.)?/;
            const link = PVI.TRG?.href || PVI.TRG?.IMGS_c || PVI.TRG?.IMGS_c_resolved?.URL || "";

            const pageDomain = win.location.hostname.replace(urlPrefix, "").replace(topDomain, "$1").toLowerCase();
            const linkDomain = (URL.canParse(link) ? new URL(link).hostname : "").replace(urlPrefix, "").replace(topDomain, "$1").toLowerCase();
            const fileDomain = (URL.canParse(src) ? new URL(src).hostname : "").replace(urlPrefix, "").replace(topDomain, "$1").toLowerCase();

            const type = PVI.isVideo() ? "video" : PVI.CNT.audio ? "audio" : "img";
            const result = await runtime.messaging.send({
                cmd: "download",
                url: src,
                referer: win.location.href,
                priorityExt: src.match(/#([\da-z]{3,4})$/)?.[1],
                ext: { img: "jpg", video: "mp4", audio: "mp3" }[type],
                filename,
                pageDomain,
                linkDomain,
                fileDomain,
            });
            if (result.error) PVI.showMsg(runtime.i18n._("DOWNLOAD_FAILED"));
        }
    }

    Object.assign(runtime.download, { download });
})();
