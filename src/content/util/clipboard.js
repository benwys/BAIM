"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { doc } = runtime.state;

    async function canvasToPng(el) {
        const canvas = document.createElement('canvas');
        canvas.width = el.videoWidth || el.naturalWidth || el.clientWidth;
        canvas.height = el.videoHeight || el.naturalHeight || el.clientHeight;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
        return new Promise((resolve, reject) => {
            try {
                canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("Image export failed")), 'image/png');
            } catch (error) {
                reject(error);
            }
        });
    }

    async function imgToPngBlob() {
        try {
            return await runtime.clipboard.canvasToPng(PVI.IMG);
        } catch (error) { }

        // try workaround with CORS
        return new Promise((resolve, reject) => {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => runtime.clipboard.canvasToPng(img).then(resolve).catch(reject);
            img.onerror = () => reject(new Error('Failed to load image'));
            img.src = PVI.IMG.src;
        });
    }

    async function vidToPngBlob(vid) {
        try {
            return await runtime.clipboard.canvasToPng(vid);
        } catch (error) { }

        // try workaround with CORS
        const offscreenVid = document.createElement("video");
        offscreenVid.crossOrigin = "anonymous";
        offscreenVid.src = vid.currentSrc || vid.src;
        offscreenVid.currentTime = vid.currentTime;
        await new Promise((resolve, reject) => {
            offscreenVid.onseeked = resolve;
            offscreenVid.onerror = () => reject(new Error("CORS or load failure"));
        });
        runtime.lifecycle.timeout(() => {
            offscreenVid.removeAttribute("src");
            offscreenVid.load();
        }, 100);

        return await runtime.clipboard.canvasToPng(offscreenVid);
    }

    var copyImg = async function () {
        try {
            PVI.showMsg(runtime.i18n._("COPY_IMG_START"));
            let blob;
            if (PVI.isVideo()) {
                blob = await runtime.clipboard.vidToPngBlob(PVI.VID);
            } else {
                blob = await runtime.clipboard.imgToPngBlob(PVI.IMG.src);
            }

            await navigator.clipboard.write([
                new ClipboardItem({ [blob.type]: blob })
            ]);
            PVI.showMsg(runtime.i18n._("COPY_IMG_DONE"));
        } catch (err) {
            console.error("Failed to copy image: ", err);
            PVI.showMsg(runtime.i18n._("COPY_IMG_FAIL") + `: ${err.message}`);
        }
    }

    var copyToClipboard = function (text, msg) {
        PVI.timers.copy = undefined;
        if (!text) return;
        let copied = false;
        const oncopy = event => {
            event.clipboardData.setData("text/plain", text);
            event.preventDefault();
            copied = true;
        };
        runtime.lifecycle.listen(doc, "copy", oncopy);
        try {
            doc.execCommand("copy");
        } finally {
            runtime.lifecycle.unlisten(doc, "copy", oncopy);
        }
        if (copied) PVI.showMsg(runtime.i18n._(msg));
    }

    var copyUrls = function (e, caption) {
        if (PVI.timers.copy) runtime.lifecycle.cancelTimer(PVI.timers.copy);
        let isDouble = !!PVI.timers.copy;
        let text = "";
        let msg = "COPY_URL_DONE";

        if (isDouble && e.type === "keydown" || caption) {
            text = PVI.TRG.IMGS_caption || "";
            msg = "COPY_CAPTION_DONE";
        } else if (PVI.TRG?.IMGS_album && (PVI.galleryState === 2 || isDouble)) {
            text = runtime.open.getAlbumClean().join("\n");
            msg = "COPY_URLS_DONE";
        }

        if (!text) {
            text = runtime.open.getSrc() || "";
        }

        PVI.timers.copy = runtime.lifecycle.timeout(runtime.clipboard.copyToClipboard, isDouble || caption ? 0 : 500, text, msg);
    }

    Object.assign(runtime.clipboard, { canvasToPng, imgToPngBlob, vidToPngBlob, copyImg, copyToClipboard, copyUrls });
})();
