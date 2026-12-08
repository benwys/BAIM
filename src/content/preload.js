"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { doc, win } = runtime.state;
    const maxQueued = 500;
    const mediaSelector = 'img[src], :not(img)[style*="background-image"], a[href]';
    let observer;

    function isInViewport(node) {
        const box = node.getBoundingClientRect();
        return box.width > 0 && box.height > 0 && box.right > 0 && box.bottom > 0 &&
            box.left < win.innerWidth && box.top < win.innerHeight;
    }

    function refreshPriority(queue) {
        const { visible, deferred } = queue;
        for (const node of [...visible, ...deferred]) {
            if (!node.isConnected || node.getRootNode() !== doc) {
                visible.delete(node);
                deferred.delete(node);
            } else if (isInViewport(node)) {
                deferred.delete(node);
                visible.add(node);
            } else {
                visible.delete(node);
                deferred.add(node);
            }
        }
    }

    function enqueueCandidate(node, { visible, deferred }) {
        if (visible.size === maxQueued || visible.has(node) || deferred.has(node) || !node.isConnected || node.IMGS_) return;
        const inViewport = isInViewport(node);
        if (visible.size + deferred.size >= maxQueued) {
            if (!inViewport) return;
            deferred.delete(deferred.values().next().value);
        }
        (inViewport ? visible : deferred).add(node);
    }

    function enqueue(node, queue) {
        if (node.nodeType !== 1 || node.IMGS_ || node.getRootNode() !== doc) return;
        if (node.matches(mediaSelector)) enqueueCandidate(node, queue);
        for (const candidate of node.querySelectorAll(mediaSelector)) enqueueCandidate(candidate, queue);
    }

    function schedulePreload() {
        const queue = PVI.preloading;
        if (!queue || !(queue.visible.size || queue.deferred.size) || PVI.timers.preload) return;
        PVI.timers.preload = runtime.lifecycle.timeout(processPreload, 300);
    }

    function processPreload() {
        delete PVI.timers.preload;
        const queue = PVI.preloading;
        if (!queue) return;
        refreshPriority(queue);
        const { visible, deferred } = queue;
        PVI.resolve_delay = 200;
        try {
            for (let remaining = 50; remaining > 0 && (visible.size || deferred.size); remaining--) {
                const next = visible.size ? visible : deferred;
                const node = next.values().next().value;
                next.delete(node);
                if (!node.isConnected || node.IMGS_c_resolved || node.IMGS_c || typeof node.IMGS_caption === "string" ||
                    node.IMGS_thumb || node.localName === "a" && node.childElementCount) continue;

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
            const queue = PVI.preloading = { visible: new Set(), deferred: new Set() };
            observer = new MutationObserver(records => {
                if (PVI.preloading !== queue) return;
                refreshPriority(queue);
                for (const { addedNodes } of records) {
                    for (const node of addedNodes) enqueue(node, queue);
                }
                schedulePreload();
            });
            observer.observe(doc.body, { childList: true, subtree: true });
            enqueue(doc.body, queue);
            schedulePreload();
        },
    });
})();
