"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;

    var getSrc = function () {
        let src = PVI.EXTENSION?.IFRAME?.src || (PVI.isVideo() ? PVI.PLAYER?.src() : PVI.CNT.src);
        return src;
    }

    var getAlbumClean = function () {
        const album = PVI.stack[PVI.TRG.IMGS_album] || [];
        if (album.length === 0) return [];

        const urls = [];
        for (let i = 1; i < album.length; i++) {
            let item = album[i];
            if (item[1]?.startsWith?.("<imagus-extension")) {
                const match = item[1].match(/url="([^"]+)"/);
                if (match) item = match[1];
            }
            let url = Array.isArray(item) ? item[0] : item;
            url = Array.isArray(url) ? url[0] : url;
            url = url?.replace?.(/^#/, "");
            if (url && !url.startsWith("data:image")) {
                urls.push(url);
            }
        }
        return urls;
    }

    var openTab = async function (e) {
        let src = runtime.open.getSrc();
        if (PVI.galleryState === 2 && PVI.TRG?.href) {
            src = PVI.TRG.href
        }
        if (src) {
            src = src.replace(runtime.state.rgxHash, "");
            if (PVI.isVideo()) {
                src += "#imagus_time=" + Math.floor(PVI.PLAYER.currentTime());
            }
            const how =
                e.shiftKey && e.button === undefined || e.ctrlKey && e.button === 0 || e.button === 1 ? "bg" :
                e.shiftKey && e.button === 0 || e.ctrlKey ? "popup" :
                "tab";

            if (how === "bg") {
                runtime.messaging.send({ cmd: "open", url: src, active: false });

            } else if (how === "popup") {
                const w = PVI.PLAYER?.videoWidth() || PVI.CNT.naturalWidth || PVI.CNT.clientWidth || 0;
                const h = PVI.PLAYER?.videoHeight() || PVI.CNT.naturalHeight || PVI.CNT.clientHeight || 0;
                runtime.messaging.send({
                    cmd: "open",
                    url: src,
                    active: true,
                    inWindow: true,
                    width: Math.min(w, window.screen.width),
                    height: Math.min(h, window.screen.height),
                    top: Math.max(0, Math.floor((window.screen.height - h) / 2)),
                    left: Math.max(0, Math.floor((window.screen.width - w) / 2)),
                });

            } else {
                runtime.messaging.send({ cmd: "open", url: src, active: true });
            }

            if (how !== "bg") PVI.reset();
        }
    }

    var imageSendTo = function (sf) {
        if ((!sf.url && !sf.name && !sf.url) || (sf.url && !/^http/.test(sf.url))) {
            alert(runtime.i18n._("INVALID_URL") + ": " + sf.url.slice(0, sf.url.indexOf(":") + 1));
            return;
        }
        var i = 0;
        var urls = [];
        var hosts = runtime.cfg.current.tls.sendToHosts;
        for (; i < hosts.length; ++i)
            if (sf.host === i || (sf.host === undefined && hosts[i][0][0] === "+"))
                urls.push(hosts[i][1].replace("%url", encodeURIComponent(sf.url)).replace("%raw_url", sf.url));
        runtime.messaging.send({ cmd: "open", url: urls, active: sf.active });
    };

    Object.assign(runtime.open, { getSrc, getAlbumClean, openTab, imageSendTo });
})();
