"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const galleryListeners = new Set();
    const prefsListeners = new Set();

    function probeElement(element) {
        if (!element?.isConnected) return [];
        const media = element.closest("img, video, audio");
        const link = element.closest("a[href]");
        return [...new Set([media?.currentSrc || media?.src, link?.href].filter(url =>
            typeof url === "string" && /^(https?:|data:(?:image|video|audio)\/|blob:)/i.test(url)
        ))];
    }

    async function resolveElement(element) {
        const urls = probeElement(element);
        return { urls, album: null, error: urls.length ? null : "no_media" };
    }

    function getOpenGallery() {
        const album = PVI.stack[PVI.TRG?.IMGS_album];
        return PVI.galleryState === 2 && Array.isArray(album)
            ? { list: structuredClone(album.slice(1)), index: album[0], gridEl: PVI.GLR }
            : null;
    }

    function getPrefs() {
        const current = runtime.cfg.current;
        if (!current) return null;
        const { hz, tls, keys, grantUrls, ui } = current;
        return structuredClone({ hz, tls, keys, grantUrls, ui });
    }

    function subscribe(listeners, callback) {
        listeners.add(callback);
        return () => listeners.delete(callback);
    }

    function publish(listeners, read) {
        for (const callback of listeners) {
            try {
                callback(read());
            } catch (error) {
                console.error("[BAIM] Bridge listener failed", error);
            }
        }
    }

    runtime.bridge = {
        hoverSuppressed: false,
        galleryChanged: () => publish(galleryListeners, getOpenGallery),
        prefsChanged: () => publish(prefsListeners, getPrefs),
    };
    BAIM.bridge = Object.freeze({
        probeElement,
        resolveElement,
        onGalleryState: callback => subscribe(galleryListeners, callback),
        getOpenGallery,
        setHoverSuppressed(suppressed) {
            runtime.bridge.hoverSuppressed = !!suppressed;
            if (runtime.bridge.hoverSuppressed) PVI.reset(true);
        },
        getOverlayRoot: () => PVI.ROOT?.shadowRoot ?? null,
        getPrefs,
        onPrefsChanged: callback => subscribe(prefsListeners, callback),
    });
})();
