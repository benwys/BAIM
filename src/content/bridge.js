"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { doc, win } = runtime.state;
    const galleryListeners = new Set();
    const prefsListeners = new Set();
    const maxResolveMs = 20_000;

    function usableElement(element) {
        return element?.nodeType === 1 && element.ownerDocument === doc && element.isConnected;
    }

    function mediaUrls(sources, base) {
        const urls = new Set();
        for (const source of [sources].flat(2)) {
            if (typeof source !== "string" || !source) continue;
            const url = URL.parse(source.replace(/^#/, ""), base);
            if (!url || !/^(https?:|blob:|data:(?:image|video|audio)\/)/i.test(url.href)) continue;
            if (runtime.cfg.current && /^https?:/.test(url.protocol) &&
                runtime.find.isUrlIgnored(url.href.replace(PVI.rgxHTTPs, ""))) continue;
            urls.add(url.href);
        }
        return [...urls];
    }

    function probeElement(element) {
        if (!usableElement(element)) return [];
        const media = element.closest("img, video, audio") ?? element.querySelector("img, video, audio");
        const link = element.closest("a[href]");
        const background = /^url\((["']?)(.*)\1\)$/.exec(element.style?.backgroundImage || "")?.[2];
        return mediaUrls([media?.currentSrc || media?.src, link?.href, background], element.baseURI);
    }

    function payload(urls = [], album = null, error = null) {
        return { urls, album, error };
    }

    function normalizedItem(item, base) {
        if (!Array.isArray(item)) item = [item];
        const urls = mediaUrls(item[0], base);
        if (!urls.length) return null;
        return [urls.length === 1 ? urls[0] : urls, ...item.slice(1, 4).map(value =>
            typeof value === "string" ? value : undefined
        )];
    }

    function galleryPayload(items, index, base) {
        const current = normalizedItem(items[index], base);
        const album = items.map(item => normalizedItem(item, base)).filter(Boolean);
        if (!album.length) return payload([], null, "no_media");
        const urls = [current?.[0] ?? album[0][0]].flat();
        return payload(urls, album.length > 1 ? album : null);
    }

    function resultPayload(result, base, fallback) {
        let index = 0;
        if (result && typeof result === "object" && Array.isArray(result[""])) {
            if (Number.isFinite(result.idx)) index = Math.trunc(result.idx);
            result = result[""];
        }
        if (Array.isArray(result)) {
            if (Array.isArray(result[0]) && result.every(Array.isArray)) return galleryPayload(result, index, base);
            result = result[0];
        }
        const urls = mediaUrls(result, base);
        if (urls.length) return payload(urls);
        return payload(fallback, null, fallback.length ? null : "no_media");
    }

    async function resolveCandidate(element, request) {
        const fallback = probeElement(element);
        const base = element.baseURI;
        if (!request.isActive() || !PVI.HLP) return resultPayload(undefined, base, fallback);
        const cached = PVI.stack[element.IMGS_album];
        if (Array.isArray(cached)) return galleryPayload(cached.slice(1), cached[0] - 1, base);
        const cachedMedia = typeof element.IMGS_c === "string" || Array.isArray(element.IMGS_c)
            ? element.IMGS_c : element.IMGS_c_resolved;
        if (typeof cachedMedia === "string" || Array.isArray(cachedMedia)) {
            const urls = mediaUrls(cachedMedia, base);
            if (urls.length) return payload(urls);
        }

        let source = element;
        const visited = new Set();
        for (let depth = 0; depth < 6 && request.isActive(); depth++) {
            const { result, pending } = runtime.resolve.discover(element, source);
            if (pending?.album) {
                return galleryPayload(pending.album.slice(1), pending.album[0] - 1, base);
            }
            if (!pending) {
                const urls = mediaUrls(result, base);
                return urls.length ? payload(urls) : resultPayload(undefined, base, fallback);
            }
            const { url, params } = pending;
            const key = `${params.rule.id}:${url}`;
            if (visited.has(key)) return payload([], null, "resolve_loop");
            visited.add(key);
            request.chain.key ??= url;
            const { sieveRev } = request;
            const reply = await runtime.messaging.send({ cmd: "resolve", url, ruleId: params.rule.id, params, sieveRev });
            if (reply?.error === "stale_sieve" || runtime.cfg.current?.sieveRev !== sieveRev) {
                throw runtime.resolve.staleSieve;
            }
            if (!request.isActive()) break;
            if (!reply || reply.error) return payload([], null, reply?.error || "resolve_failed");
            const outcome = await runtime.runtime.evaluateResolved(reply, request);
            if (runtime.cfg.current?.sieveRev !== sieveRev) throw runtime.resolve.staleSieve;
            if (!request.isActive()) break;
            if (!outcome) return payload([], null, "resolve_failed");
            const explicitLoop = typeof outcome.result?.loop === "string";
            const next = explicitLoop ? outcome.result.loop : outcome.result;
            if (!outcome.noLoop && typeof next === "string" &&
                (explicitLoop || outcome.rule.loop & (outcome.loopParam === "img" ? 2 : 1))) {
                source = { href: next, IMGS_TRG: element, IMGS_loop_count: depth + 1 };
                continue;
            }
            return resultPayload(outcome.result, reply.params?.base || base, fallback);
        }
        return payload([], null, request.isActive() ? "resolve_loop" : "resolve_canceled");
    }

    async function resolveWithRetry(element, active) {
        for (let attempt = 0; active(); attempt++) {
            const cfg = runtime.cfg.current;
            const request = {
                target: element,
                chain: {},
                sieveRev: cfg?.sieveRev,
                isActive: () => active() && runtime.cfg.current === cfg && PVI.state >= 0,
            };
            try {
                return await resolveCandidate(element, request);
            } catch (error) {
                if (error !== runtime.resolve.staleSieve) throw error;
                if (attempt > 0) return payload([], null, "stale_sieve");
                if (active()) await runtime.cfg.refreshSieve(request.sieveRev);
            }
        }
        return payload([], null, "resolve_canceled");
    }

    async function resolveElement(element, options) {
        const { timeoutMs = maxResolveMs } = options ?? {};
        if (!usableElement(element)) return payload([], null, "no_media");
        const timeout = Number.isFinite(timeoutMs) ? Math.min(maxResolveMs, Math.max(0, timeoutMs)) : maxResolveMs;
        if (!timeout) return payload([], null, "resolve_timeout");
        let done = false;
        let timer;
        const expired = new Promise(resolve => {
            timer = win.setTimeout(() => resolve(payload([], null, "resolve_timeout")), timeout);
        });
        try {
            return await Promise.race([resolveWithRetry(element, () => !done && usableElement(element)), expired]);
        } catch (error) {
            console.warn("[BAIM] Bridge resolve failed", error);
            return payload([], null, "resolve_failed");
        } finally {
            done = true;
            win.clearTimeout(timer);
        }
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
        const { hz, tls, keys, grantUrls, ui, md } = current;
        return structuredClone({ hz, tls, keys, grantUrls, ui, md: md ?? { enabled: false } });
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

    let galleryInjection;

    function ensureMassDownloadGallery() {
        if (PVI.iFrame || PVI.galleryState !== 2 || !runtime.cfg.current?.md?.enabled || BAIM.md?.galleryLoaded) return;
        galleryInjection ??= runtime.messaging.send({ cmd: "md:ensureInjected", force: true }).finally(() => {
            galleryInjection = undefined;
        });
    }

    runtime.bridge = {
        hoverSuppressed: false,
        galleryChanged() {
            ensureMassDownloadGallery();
            publish(galleryListeners, getOpenGallery);
        },
        prefsChanged() {
            ensureMassDownloadGallery();
            publish(prefsListeners, getPrefs);
        },
    };
    BAIM.bridge = Object.freeze({
        probeElement,
        resolveElement,
        onGalleryState: callback => subscribe(galleryListeners, callback),
        getOpenGallery,
        setHoverSuppressed(suppressed) {
            const next = !!suppressed;
            if (runtime.bridge.hoverSuppressed === next) return;
            runtime.bridge.hoverSuppressed = next;
            if (next) PVI.reset(true);
        },
        getOverlayRoot: () => PVI.ROOT?.shadowRoot ?? null,
        getPrefs,
        onPrefsChanged: callback => subscribe(prefsListeners, callback),
    });
})();
