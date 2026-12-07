"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { doc } = runtime.state;

    const mediaSelector = 'img[src], :not(img)[style*="background-image"], a[href]';
    let observer;

    function enqueue(node) {
        if (node.nodeType !== 1 || node.IMGS_ || node.getRootNode() !== doc) return;
        if (node.matches(mediaSelector)) PVI.preloading.push(node);
        for (const candidate of node.querySelectorAll(mediaSelector)) PVI.preloading.push(candidate);
    }

    function schedulePreload() {
        if (!PVI.preloading?.length || PVI.timers.preload) return;
        PVI.timers.preload = runtime.lifecycle.timeout(processPreload, 300);
    }

    function processPreload() {
        delete PVI.timers.preload;
        PVI.resolve_delay = 200;
        try {
            for (let remaining = 50; remaining > 0 && PVI.preloading.length; remaining--) {
                const node = PVI.preloading.shift();
                if (!node.isConnected || node.IMGS_c_resolved || node.IMGS_c ||
                    typeof node.IMGS_caption === "string" || node.IMGS_thumb ||
                    node.localName === "a" && node.childElementCount) continue;

                const src = PVI.find(node);
                if (src === null) break;
                if (src && src !== 1 && src !== 2) {
                    node.IMGS_c_resolved = src;
                    if (typeof src !== "string" || !runtime.state.rgxIsSVG.test(src)) PVI._preload(src);
                    break;
                }
            }
        } finally {
            PVI.resolve_delay = 0;
            schedulePreload();
        }
    }

    function albumNeighbours(album, index) {
        const { pileCycle, preloadAlbum } = runtime.cfg.current.hz;
        const count = album.length - 1;
        const distance = Math.min(count - 1, Math.floor(preloadAlbum));
        const seen = new Set([index]);
        for (let offset = 1; offset <= distance; offset++) {
            for (let neighbour of [index + offset, index - offset]) {
                if (pileCycle) neighbour = (neighbour + count - 1) % count + 1;
                if (neighbour < 1 || !album[neighbour] || seen.has(neighbour)) continue;
                seen.add(neighbour);
                PVI._preload(album[neighbour][0]);
            }
        }
    }

    runtime.preload = { albumNeighbours };

    Object.assign(PVI, {
        _preload: function (srcs) {
            if (!Array.isArray(srcs)) {
                if (typeof srcs !== "string") return;
                srcs = [srcs];
            }
            for (var i = 0, lastIdx = srcs.length - 1; i <= lastIdx; ++i) {
                var url = srcs[i];
                if (typeof url !== "string") continue;
                var isHDUrl = url[0] === "#";
                if (!((runtime.cfg.current.hz.hiRes && isHDUrl) || (!runtime.cfg.current.hz.hiRes && !isHDUrl))) {
                    if (i !== lastIdx) continue;
                    if (i !== 0) {
                        url = srcs[0];
                        isHDUrl = typeof url === "string" && url[0] === "#";
                    }
                }
                if (isHDUrl) url = url.slice(1);
                if (typeof url !== "string") return;
                if (url.indexOf("&amp;") !== -1) url = url.replace(/&amp;/g, "&");
                new Image().src = url[1] === "/" ? PVI.httpPrepend(url) : url;
                return;
            }
        },

        preload: function (enabled) {
            if (enabled === false) {
                observer?.disconnect();
                observer = null;
                runtime.lifecycle.cancelTimer(PVI.timers.preload);
                delete PVI.timers.preload;
                delete PVI.preloading;
                return;
            }
            if (PVI.state < 0 || PVI.preloading || !doc.body) return;
            PVI.preloading = [];
            observer = new MutationObserver(records => {
                for (const { addedNodes } of records) {
                    for (const node of addedNodes) enqueue(node);
                }
                schedulePreload();
            });
            observer.observe(doc.body, { childList: true, subtree: true });
            enqueue(doc.body);
            schedulePreload();
        },
    });
})();
