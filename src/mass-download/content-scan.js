"use strict";

(function (root) {
    // Top-frame only when running in a browser window context.
    if (typeof root.window !== "undefined" && root.top && root.top !== root.self) {
        return;
    }

    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const md = baim.md && typeof baim.md === "object" ? baim.md : (baim.md = {});
    if (md.scanLoaded) return;
    md.scanLoaded = true;

    const ext = typeof root.browser !== "undefined"
        ? root.browser
        : (typeof root.chrome !== "undefined" ? root.chrome : null);
    const getI18nMessage = ext && ext.i18n && typeof ext.i18n.getMessage === "function"
        ? ext.i18n.getMessage.bind(ext.i18n)
        : null;

    const documentKey = root.crypto.getRandomValues(new Uint32Array(4)).join("-");
    const pageFetches = new Map();
    const PROBE_CONCURRENCY = 4;
    const DEFAULT_PROBE_TIMEOUT_MS = 8000;
    const DEFAULT_RESOLVE_TIMEOUT_MS = 8000;
    const MAX_STREAM_PROBE_BYTES = 10 * 1024 * 1024;
    const MIN_STREAM_PROBE_BYTES = 64 * 1024;
    const ENQUEUE_BATCH_SIZE = 25;
    const MAX_GROUP_PROBES = 5;
    const BANNER_AUTOHIDE_MS = 4500;

    const BANNER_STYLE_ID = "baim-md-banner-style";
    const BANNER_ID = "baim-md-banner";

    let activeScan = null;
    let bannerAutoHideTimer = null;
    let latestMdPrefs = null;

    function getKeys() {
        return root.BAIM && root.BAIM.md && root.BAIM.md.keys ? root.BAIM.md.keys : null;
    }

    function getFilters() {
        return root.BAIM && root.BAIM.md && root.BAIM.md.filters ? root.BAIM.md.filters : null;
    }

    function getBridge() {
        return root.BAIM && root.BAIM.bridge ? root.BAIM.bridge : null;
    }

    function _(key, subs, fallback) {
        const list = subs === undefined || subs === null
            ? undefined
            : (Array.isArray(subs) ? subs.map(String) : [String(subs)]);
        if (getI18nMessage) {
            try {
                const msg = list ? getI18nMessage(key, list) : getI18nMessage(key);
                if (msg) return msg;
            } catch {
                // Fall back to formatted default text.
            }
        }
        let text = fallback || key;
        if (list) {
            for (let i = 0; i < list.length; i++) {
                text = text.replace(`$${i + 1}`, list[i]);
            }
        }
        return text;
    }

    function sendRuntimeMessage(payload) {
        if (!ext || !ext.runtime || typeof ext.runtime.sendMessage !== "function") {
            return Promise.resolve({ error: "no_runtime" });
        }
        try {
            return Promise.resolve(ext.runtime.sendMessage(payload));
        } catch (err) {
            return Promise.resolve({ error: "send_failed", message: err?.message || String(err) });
        }
    }

    function isNonMediaScheme(raw) {
        return /^(?:javascript|mailto|tel|sms|about|chrome|moz-extension):/i.test(raw);
    }

    // HTML5 srcset microsyntax parser: handles commas inside CDN URLs (MD-08 fix).
    function parseSrcset(rawSrcset, baseUrl) {
        if (typeof rawSrcset !== "string" || !rawSrcset.trim()) return [];
        const keysApi = getKeys();
        const input = rawSrcset;
        const len = input.length;
        const parsed = [];
        let pos = 0;

        while (pos < len) {
            while (pos < len && (input[pos] === " " || input[pos] === "\t" || input[pos] === "\n" || input[pos] === "\r" || input[pos] === ",")) {
                pos += 1;
            }
            if (pos >= len) break;

            const urlStart = pos;
            while (pos < len && !/\s/.test(input[pos])) {
                pos += 1;
            }
            let rawUrl = input.slice(urlStart, pos);
            let descriptor = "";

            if (rawUrl.endsWith(",")) {
                rawUrl = rawUrl.replace(/,+$/, "");
            } else {
                while (pos < len && /\s/.test(input[pos])) pos += 1;
                const descStart = pos;
                let inParens = false;
                while (pos < len) {
                    const ch = input[pos];
                    if (ch === "(") {
                        inParens = true;
                    } else if (ch === ")" && inParens) {
                        inParens = false;
                    } else if (ch === "," && !inParens) {
                        pos += 1;
                        break;
                    }
                    pos += 1;
                }
                descriptor = input.slice(descStart, pos).replace(/,\s*$/, "").trim();
            }

            if (!rawUrl) continue;
            const abs = keysApi ? keysApi.ensureAbsoluteUrl(rawUrl, baseUrl) : rawUrl;
            if (!abs) continue;

            let weight = 1;
            const wMatch = /^(\d+(?:\.\d+)?)w$/i.exec(descriptor);
            const xMatch = /^(\d+(?:\.\d+)?)x$/i.exec(descriptor);
            if (wMatch) {
                weight = Number(wMatch[1]) || 1;
            } else if (xMatch) {
                weight = (Number(xMatch[1]) || 1) * 1000;
            }
            parsed.push({ url: abs, weight, order: parsed.length });
        }

        parsed.sort((a, b) => (b.weight !== a.weight ? b.weight - a.weight : a.order - b.order));
        const seen = new Set();
        const out = [];
        for (const item of parsed) {
            const ck = keysApi ? (keysApi.candidateKey(item.url) || item.url) : item.url;
            if (!seen.has(ck)) {
                seen.add(ck);
                out.push(item.url);
            }
        }
        return out;
    }

    function isSamePageFragmentOnly(rawHref, pageUrl) {
        if (typeof rawHref !== "string") return true;
        const trimmed = rawHref.trim();
        if (!trimmed || trimmed.startsWith("#")) return true;
        try {
            const u = new URL(trimmed, pageUrl);
            const p = new URL(pageUrl);
            if (!u.hash) return false;
            u.hash = "";
            p.hash = "";
            return u.href === p.href;
        } catch {
            return false;
        }
    }

    function isElementVisible(el) {
        if (!el || !el.isConnected) return false;
        if (typeof el.closest === "function" && el.closest("div.imagus")) return false;
        if (el.hidden) return false;
        if (typeof root.getComputedStyle === "function") {
            try {
                const style = root.getComputedStyle(el);
                if (style) {
                    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") {
                        return false;
                    }
                    if (style.opacity === "0") return false;
                }
            } catch {
                // Ignore inaccessible computed styles.
            }
        }
        return true;
    }

    function extractElementMetadata(el, baseUrl) {
        const tag = (el.tagName || "").toLowerCase();
        let alt = "";
        let title = "";
        let text = "";
        let linkHost = "";

        if (typeof el.getAttribute === "function") {
            alt = el.getAttribute("alt") || "";
            title = el.getAttribute("title") || el.getAttribute("aria-label") || "";
        }

        if (tag === "a") {
            const rawText = typeof el.textContent === "string" ? el.textContent.trim().replace(/\s+/g, " ") : "";
            text = rawText.slice(0, 200);
            if (!alt && typeof el.querySelector === "function") {
                const childImg = el.querySelector("img[alt]");
                if (childImg) alt = childImg.getAttribute("alt") || "";
            }
            if (!title && typeof el.querySelector === "function") {
                const titled = el.querySelector("[title]");
                if (titled) title = titled.getAttribute("title") || "";
            }
            try {
                if (el.href) linkHost = new URL(el.href, baseUrl).hostname.toLowerCase();
            } catch {
                linkHost = "";
            }
        } else if (typeof el.closest === "function") {
            const parentLink = el.closest("a[href]");
            if (parentLink && parentLink.href) {
                try {
                    linkHost = new URL(parentLink.href, baseUrl).hostname.toLowerCase();
                } catch {
                    linkHost = "";
                }
            }
        }

        return { alt, title, text, linkHost };
    }

    function dedupeCandidates(urls, baseUrl) {
        const keysApi = getKeys();
        const seen = new Set();
        const out = [];
        for (let i = 0; i < urls.length; i++) {
            const raw = urls[i];
            if (typeof raw !== "string") continue;
            const trimmed = raw.trim();
            if (!trimmed || isNonMediaScheme(trimmed)) continue;
            const abs = keysApi ? keysApi.ensureAbsoluteUrl(trimmed, baseUrl) : trimmed;
            if (!abs) continue;
            const ck = keysApi ? (keysApi.candidateKey(abs) || abs) : abs;
            if (!seen.has(ck)) {
                seen.add(ck);
                out.push(abs);
            }
        }
        return out;
    }

    function extractDirectUrls(el, baseUrl) {
        const tag = (el.tagName || "").toLowerCase();
        const raw = [];

        if (tag === "img") {
            const pic = el.parentElement && (el.parentElement.tagName || "").toLowerCase() === "picture"
                ? el.parentElement
                : null;
            if (pic && typeof pic.querySelectorAll === "function") {
                const sources = pic.querySelectorAll("source[srcset]");
                for (let i = 0; i < sources.length; i++) {
                    const list = parseSrcset(sources[i].getAttribute("srcset") || "", baseUrl);
                    for (const u of list) raw.push(u);
                }
            }
            const srcsetAttr = typeof el.getAttribute === "function" ? el.getAttribute("srcset") : el.srcset;
            if (srcsetAttr) {
                const list = parseSrcset(srcsetAttr, baseUrl);
                for (const u of list) raw.push(u);
            }
            if (el.currentSrc) raw.push(el.currentSrc);
            const srcAttr = typeof el.getAttribute === "function" ? el.getAttribute("src") : "";
            if (srcAttr) raw.push(srcAttr);
            if (el.src) raw.push(el.src);
        } else if (tag === "video" || tag === "audio") {
            if (el.currentSrc) raw.push(el.currentSrc);
            const srcAttr = typeof el.getAttribute === "function" ? el.getAttribute("src") : "";
            if (srcAttr) raw.push(srcAttr);
            if (el.src) raw.push(el.src);
            if (typeof el.querySelectorAll === "function") {
                const sources = el.querySelectorAll("source[src]");
                for (let i = 0; i < sources.length; i++) {
                    const s = sources[i].getAttribute("src") || sources[i].src;
                    if (s) raw.push(s);
                }
            }
        } else if (tag === "a") {
            const hrefAttr = typeof el.getAttribute === "function" ? el.getAttribute("href") : el.href;
            if (hrefAttr && !isNonMediaScheme(hrefAttr.trim()) && !isSamePageFragmentOnly(hrefAttr, baseUrl)) {
                raw.push(el.href || hrefAttr);
            }
        }

        return dedupeCandidates(raw, baseUrl);
    }

    function normalizeProbeResult(res) {
        if (!res) return [];
        if (Array.isArray(res)) return res.filter((u) => typeof u === "string" && u.trim());
        if (typeof res === "object" && Array.isArray(res.urls)) {
            return res.urls.filter((u) => typeof u === "string" && u.trim());
        }
        return [];
    }

    function extractAlbumEntries(album, baseUrl) {
        const rawList = Array.isArray(album)
            ? album
            : (album && typeof album === "object" && Array.isArray(album.items) ? album.items : null);
        if (!rawList || rawList.length === 0) return [];

        const entries = [];
        for (let i = 0; i < rawList.length; i++) {
            const item = rawList[i];
            if (!item) continue;
            let rawUrls = [];
            let caption = "";
            let filename = "";

            if (typeof item === "string") {
                rawUrls = [item];
            } else if (Array.isArray(item)) {
                const first = item[0];
                if (typeof first === "string") {
                    rawUrls = [first];
                } else if (Array.isArray(first)) {
                    // Prefer #-marked HD variants first, keep fallbacks.
                    const hd = [];
                    const rest = [];
                    for (const u of first) {
                        if (typeof u !== "string" || !u.trim()) continue;
                        if (u.trim().startsWith("#")) hd.push(u);
                        else rest.push(u);
                    }
                    rawUrls = [...hd, ...rest];
                }
                if (typeof item[1] === "string") caption = item[1];
                if (typeof item[3] === "string") filename = item[3];
            } else if (typeof item === "object") {
                if (Array.isArray(item.candidates)) rawUrls.push(...item.candidates);
                if (Array.isArray(item.urls)) rawUrls.push(...item.urls);
                if (typeof item.url === "string") rawUrls.push(item.url);
                caption = typeof item.title === "string"
                    ? item.title
                    : (typeof item.caption === "string" ? item.caption : "");
                if (typeof item.filename === "string") filename = item.filename;
            }

            const candidates = dedupeCandidates(rawUrls, baseUrl);
            if (candidates.length > 0) {
                entries.push({ candidates, title: caption, filename });
            }
        }
        return entries;
    }

    function albumModeAllows(albumMode, albumSourceUrl, pageUrl) {
        if (albumMode === "all") return true;
        if (albumMode === "current") {
            const keysApi = getKeys();
            if (!albumSourceUrl || !pageUrl || !keysApi) return false;
            return keysApi.sameGallery(albumSourceUrl, pageUrl);
        }
        return false; // "visible" skips album expansion
    }

    function parseDataUrlMeta(rawUrl) {
        const match = /^data:([^;,]+)?(;base64)?,(.*)$/i.exec(rawUrl);
        if (!match) return { mime: "", size: null };
        const mime = (match[1] || "").trim().toLowerCase();
        const payload = match[3] || "";
        let size = null;
        if (match[2]) {
            const cleaned = payload.replace(/\s+/g, "").replace(/=+$/, "");
            size = Math.floor((cleaned.length * 3) / 4);
        } else {
            try {
                size = new TextEncoder().encode(decodeURIComponent(payload)).length;
            } catch {
                size = payload.length;
            }
        }
        return { mime, size };
    }

    function parseContentLength(headers) {
        if (!headers || typeof headers.get !== "function") return null;
        const raw = headers.get("content-length");
        if (raw === null || raw === undefined) return null;
        const trimmed = String(raw).trim();
        if (!/^\d+$/.test(trimmed)) return null;
        const n = Number(trimmed);
        return Number.isFinite(n) && n >= 0 ? n : null;
    }

    function parseContentType(headers) {
        if (!headers || typeof headers.get !== "function") return "";
        const raw = headers.get("content-type") || "";
        const semi = raw.indexOf(";");
        return (semi >= 0 ? raw.slice(0, semi) : raw).trim().toLowerCase();
    }

    function parseContentDispositionFilename(headers) {
        if (!headers || typeof headers.get !== "function") return "";
        const raw = headers.get("content-disposition") || "";
        if (!raw) return "";
        const star = /filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i.exec(raw);
        if (star && star[1]) {
            try {
                return decodeURIComponent(star[1].trim().replace(/^"|"$/g, ""));
            } catch {
                return star[1].trim().replace(/^"|"$/g, "");
            }
        }
        const plain = /filename\s*=\s*"?([^";\r\n]+)"?/i.exec(raw);
        return plain && plain[1] ? plain[1].trim() : "";
    }

    async function readStreamSizeCapped(body, stopAtBytes) {
        if (!body || typeof body.getReader !== "function") return null;
        const cap = Math.min(MAX_STREAM_PROBE_BYTES, Math.max(stopAtBytes || 0, MIN_STREAM_PROBE_BYTES));
        const reader = body.getReader();
        let total = 0;
        try {
            while (total < cap) {
                const chunk = await reader.read();
                if (!chunk || chunk.done) break;
                total += chunk.value ? chunk.value.byteLength : 0;
            }
        } finally {
            await Promise.resolve(reader.cancel()).catch(() => {});
        }
        return total;
    }

    function createLinkedAbort(parentSignal, timeoutMs) {
        const controller = typeof root.AbortController === "function" ? new root.AbortController() : null;
        if (!controller) {
            return { signal: parentSignal, cleanup: () => {} };
        }
        let timer = null;
        const onParentAbort = () => controller.abort();
        if (parentSignal) {
            if (parentSignal.aborted) {
                controller.abort();
            } else {
                parentSignal.addEventListener("abort", onParentAbort, { once: true });
            }
        }
        if (timeoutMs > 0) {
            timer = setTimeout(() => controller.abort(), timeoutMs);
        }
        return {
            signal: controller.signal,
            cleanup() {
                if (timer !== null) clearTimeout(timer);
                if (parentSignal) parentSignal.removeEventListener("abort", onParentAbort);
            },
        };
    }

    async function fetchWithCredentialFallback(url, init) {
        const fetchFn = root.fetch;
        if (typeof fetchFn !== "function") {
            throw new Error("fetch_unavailable");
        }
        try {
            return await fetchFn(url, { ...init, credentials: "include" });
        } catch (err) {
            if (init?.signal?.aborted) throw err;
            return await fetchFn(url, { ...init, credentials: "omit" });
        }
    }

    // Fetch in the original tab using its container and cookies. Count decoded
    // bytes too, since Content-Length may be missing or describe compressed data.
    async function fetchDownloadBlob(message) {
        if (message.documentKey !== documentKey || !/^https?:\/\//i.test(message.url) ||
            getBridge()?.getPrefs?.()?.md?.enabled === false) return { error: "page_unavailable" };
        const controller = new AbortController();
        pageFetches.set(message.requestId, controller);
        const timeout = createLinkedAbort(controller.signal, 30000);
        const limit = 10 * 1024 * 1024;
        try {
            const response = await root.fetch(message.url, { credentials: "include", signal: timeout.signal });
            const mime = parseContentType(response.headers);
            const oversized = parseContentLength(response.headers) > limit;
            if (!response.ok || oversized || !response.body || getFilters().isHtmlContent(response.url, mime)) {
                await response.body?.cancel();
                return { error: oversized ? "md_blob_too_large" : response.ok ? "html_content" : `http_${response.status}` };
            }
            const reader = response.body.getReader();
            const chunks = [];
            let size = 0;
            try {
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    size += value.byteLength;
                    if (size > limit) {
                        await reader.cancel();
                        return { error: "md_blob_too_large" };
                    }
                    chunks.push(value);
                }
            } finally {
                reader.releaseLock();
            }
            if (!size) return { error: "empty_download" };
            return { blob: new Blob(chunks, { type: mime }) };
        } catch (error) {
            return { error: error.message || "page_fetch_failed" };
        } finally {
            pageFetches.delete(message.requestId);
            timeout.cleanup();
        }
    }

    async function probeCandidateUrl(url, { signal, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS, minSize = 0, breaker = null } = {}) {
        const keysApi = getKeys();
        const filtersApi = getFilters();

        if (/^data:/i.test(url)) {
            const meta = parseDataUrlMeta(url);
            return { ok: true, url, finalUrl: url, status: 200, mime: meta.mime, size: meta.size, method: "data" };
        }

        if (/^blob:/i.test(url)) {
            const linked = createLinkedAbort(signal, timeoutMs);
            try {
                const resp = await root.fetch(url, { signal: linked.signal });
                if (!resp.ok) return { ok: false, url, finalUrl: url, status: resp.status, method: "blob" };
                const blob = await resp.blob();
                const mime = (blob.type || "").split(";")[0].trim().toLowerCase();
                return {
                    ok: true,
                    url,
                    finalUrl: url,
                    status: resp.status,
                    mime,
                    size: Number.isFinite(blob.size) ? blob.size : null,
                    method: "blob",
                };
            } catch (err) {
                if (signal?.aborted) throw err;
                return { ok: false, url, finalUrl: url, status: 0, error: err?.message || "blob_probe_failed", method: "blob" };
            } finally {
                linked.cleanup();
            }
        }

        if (!/^https?:\/\//i.test(url)) {
            return { ok: false, url, finalUrl: url, status: 0, error: "invalid_scheme" };
        }

        if (breaker && breaker.isOpen(url)) {
            return { ok: false, url, finalUrl: url, status: 0, skippedByBreaker: true };
        }

        const linked = createLinkedAbort(signal, timeoutMs);
        try {
            const headResp = await fetchWithCredentialFallback(url, {
                method: "HEAD",
                signal: linked.signal,
            });
            const headFinalUrl = headResp.url || url;
            const headMime = parseContentType(headResp.headers);
            const headSize = parseContentLength(headResp.headers);
            const headFilename = parseContentDispositionFilename(headResp.headers);

            if (headResp.ok) {
                if (filtersApi && filtersApi.isHtmlContent(headFinalUrl, headMime)) {
                    breaker?.recordSuccess(url);
                    return { ok: true, url, finalUrl: headFinalUrl, status: headResp.status, mime: headMime, size: headSize, filename: headFilename, method: "HEAD" };
                }
                const direct = keysApi ? keysApi.isDirectMediaUrl(headFinalUrl) : false;
                const needSizeFromGet = minSize > 0 && headSize === null;
                const needMimeFromGet = !headMime && !direct && !headFilename;
                if (!needSizeFromGet && !needMimeFromGet) {
                    breaker?.recordSuccess(url);
                    return { ok: true, url, finalUrl: headFinalUrl, status: headResp.status, mime: headMime, size: headSize, filename: headFilename, method: "HEAD" };
                }
            } else if (headResp.status !== 403 && headResp.status !== 405 && headResp.status !== 501 && headResp.status !== 400) {
                if (headResp.status >= 500 || headResp.status === 429) {
                    breaker?.recordFailure(url);
                }
                return { ok: false, url, finalUrl: headFinalUrl, status: headResp.status, mime: headMime, size: headSize, filename: headFilename, method: "HEAD" };
            }

            // Fallback to capped GET when HEAD is unsupported or lacks needed headers.
            const getResp = await fetchWithCredentialFallback(url, {
                method: "GET",
                signal: linked.signal,
            });
            const getFinalUrl = getResp.url || url;
            const getMime = parseContentType(getResp.headers);
            let getSize = parseContentLength(getResp.headers);
            const getFilename = parseContentDispositionFilename(getResp.headers) || headFilename;

            if (!getResp.ok) {
                await Promise.resolve(getResp.body?.cancel?.()).catch(() => {});
                if (getResp.status >= 500 || getResp.status === 429) {
                    breaker?.recordFailure(url);
                }
                return { ok: false, url, finalUrl: getFinalUrl, status: getResp.status, mime: getMime, size: getSize, filename: getFilename, method: "GET" };
            }

            if (filtersApi && filtersApi.isHtmlContent(getFinalUrl, getMime)) {
                await Promise.resolve(getResp.body?.cancel?.()).catch(() => {});
                breaker?.recordSuccess(url);
                return { ok: true, url, finalUrl: getFinalUrl, status: getResp.status, mime: getMime, size: getSize, filename: getFilename, method: "GET" };
            }

            if (getSize === null && minSize > 0 && getResp.body) {
                getSize = await readStreamSizeCapped(getResp.body, minSize);
            } else {
                await Promise.resolve(getResp.body?.cancel?.()).catch(() => {});
            }

            breaker?.recordSuccess(url);
            return { ok: true, url, finalUrl: getFinalUrl, status: getResp.status, mime: getMime, size: getSize, filename: getFilename, method: "GET" };
        } catch (err) {
            if (signal?.aborted) throw err;
            breaker?.recordFailure(url);
            return { ok: false, url, finalUrl: url, status: 0, error: err?.message || "probe_failed" };
        } finally {
            linked.cleanup();
        }
    }

    function minSizeForUrl(url, mime, mdPrefs) {
        const filtersApi = getFilters();
        if (!filtersApi || !mdPrefs) return 0;
        const kind = filtersApi.mediaKind(url, mime);
        if (kind === "video") return Number(mdPrefs.minVideoSize) || 0;
        if (kind === "image" || kind === "unknown") return Number(mdPrefs.minImageSize) || 0;
        return 0;
    }

    // Shadow-DOM status banner (mounted only inside BAIM.bridge.getOverlayRoot(), MD-19).
    function clearBannerTimer() {
        if (bannerAutoHideTimer !== null) {
            clearTimeout(bannerAutoHideTimer);
            bannerAutoHideTimer = null;
        }
    }

    function ensureBanner(shadowRoot) {
        if (!shadowRoot || typeof shadowRoot.getElementById !== "function") return null;
        const doc = shadowRoot.ownerDocument || root.document;
        if (!doc) return null;

        if (!shadowRoot.getElementById(BANNER_STYLE_ID)) {
            const style = doc.createElement("style");
            style.id = BANNER_STYLE_ID;
            style.textContent = [
                `#${BANNER_ID}{position:fixed;right:16px;bottom:16px;z-index:2147483647;display:flex;align-items:center;gap:10px;max-width:min(440px,calc(100vw - 32px));padding:10px 14px;border-radius:10px;background:#161d2f;color:#eef2ff;border:1px solid #334166;box-shadow:0 8px 24px rgba(0,0,0,0.35);font:13px/1.35 system-ui,-apple-system,sans-serif;}`,
                `#${BANNER_ID}[hidden]{display:none;}`,
                `#${BANNER_ID} .baim-md-text{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}`,
                `#${BANNER_ID} button{flex:0 0 auto;border:1px solid #485b8c;border-radius:6px;background:#243052;color:#eef2ff;padding:4px 9px;font:600 12px/1.2 inherit;cursor:pointer;}`,
                `#${BANNER_ID} button:hover{background:#314270;}`,
                `#${BANNER_ID} button:focus-visible{outline:2px solid #93c5fd;outline-offset:1px;}`,
                `#${BANNER_ID} button[data-action="stop"]{border-color:#b91c1c;background:#7f1d1d;}`,
                `#${BANNER_ID} button[data-action="stop"]:hover{background:#991b1b;}`,
            ].join("");
            shadowRoot.appendChild(style);
        }

        let banner = shadowRoot.getElementById(BANNER_ID);
        if (!banner) {
            banner = doc.createElement("div");
            banner.id = BANNER_ID;
            banner.setAttribute("role", "status");
            banner.setAttribute("aria-live", "polite");

            const textSpan = doc.createElement("span");
            textSpan.className = "baim-md-text";
            banner.appendChild(textSpan);

            const progressBtn = doc.createElement("button");
            progressBtn.type = "button";
            progressBtn.dataset.action = "progress";
            progressBtn.textContent = _("MD_BTN_PROGRESS", null, "Progress");
            progressBtn.addEventListener("click", (ev) => {
                if (!ev.isTrusted) return;
                sendRuntimeMessage({ cmd: "md:openProgress" });
            });
            banner.appendChild(progressBtn);

            const stopBtn = doc.createElement("button");
            stopBtn.type = "button";
            stopBtn.dataset.action = "stop";
            stopBtn.textContent = _("MD_BTN_STOP", null, "Stop");
            stopBtn.addEventListener("click", (ev) => {
                if (!ev.isTrusted) return;
                stopActiveScan("user_stopped");
                sendRuntimeMessage({ cmd: "md:stop" });
            });
            banner.appendChild(stopBtn);

            const closeBtn = doc.createElement("button");
            closeBtn.type = "button";
            closeBtn.dataset.action = "close";
            closeBtn.textContent = "\u00d7";
            closeBtn.setAttribute("aria-label", _("TOOLBAR_CLOSE", null, "Close"));
            closeBtn.addEventListener("click", (ev) => {
                if (!ev.isTrusted) return;
                clearBannerTimer();
                banner.hidden = true;
            });
            banner.appendChild(closeBtn);

            shadowRoot.appendChild(banner);
        }

        return banner;
    }

    function updateBanner(text, { running = false, autoHide = false } = {}) {
        const bridge = getBridge();
        const shadowRoot = bridge && typeof bridge.getOverlayRoot === "function" ? bridge.getOverlayRoot() : null;
        if (!shadowRoot) return;

        const banner = ensureBanner(shadowRoot);
        if (!banner) return;

        clearBannerTimer();
        banner.hidden = false;
        const textEl = banner.querySelector(".baim-md-text");
        if (textEl) textEl.textContent = text;
        const stopBtn = banner.querySelector('button[data-action="stop"]');
        const closeBtn = banner.querySelector('button[data-action="close"]');
        if (stopBtn) stopBtn.hidden = !running;
        if (closeBtn) closeBtn.hidden = running;

        if (autoHide) {
            bannerAutoHideTimer = setTimeout(() => {
                bannerAutoHideTimer = null;
                banner.hidden = true;
            }, BANNER_AUTOHIDE_MS);
        }
    }

    async function runPool(items, concurrency, signal, worker) {
        const results = new Array(items.length);
        let cursor = 0;

        async function nextWorker() {
            while (true) {
                if (signal?.aborted) return;
                const idx = cursor++;
                if (idx >= items.length) return;
                results[idx] = await worker(items[idx], idx);
            }
        }

        const count = Math.max(1, Math.min(concurrency, items.length));
        const workers = [];
        for (let i = 0; i < count; i++) workers.push(nextWorker());
        await Promise.all(workers);
        return results;
    }

    function markDescendantsCovered(container, coveredSet) {
        if (!container || typeof container.querySelectorAll !== "function") return;
        const kids = container.querySelectorAll("img, video, audio");
        for (let i = 0; i < kids.length; i++) {
            coveredSet.add(kids[i]);
        }
    }

    function scoreAndOrderCandidates(urls, filtersApi) {
        if (!filtersApi || urls.length <= 1) return urls;
        return urls
            .map((url, idx) => ({ url, idx, score: filtersApi.scoreCandidateUrl(url) }))
            .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
            .map((entry) => entry.url);
    }

    // The bridge needs a connected element. Keep synthetic links out of
    // the page's layout and remove them even on timeout or a stopped scan.
    async function resolveAlbumItem(item, signal) {
        const bridge = getBridge();
        const keys = getKeys();
        if (!bridge?.resolveElement || item.candidates.some(url => keys.isDirectMediaUrl(url))) return item;
        const urls = [];
        for (const url of item.candidates) {
            if (signal?.aborted) break;
            const anchor = root.document.createElement("a");
            anchor.hidden = true;
            anchor.href = url;
            const host = root.document.createElement("span");
            host.hidden = true;
            host.attachShadow({ mode: "closed" }).appendChild(anchor);
            root.document.documentElement.appendChild(host);
            try {
                const result = await bridge.resolveElement(anchor, { timeoutMs: DEFAULT_RESOLVE_TIMEOUT_MS });
                for (const resolved of dedupeCandidates(result?.urls || [], url)) {
                    if (resolved !== url) urls.push(resolved);
                }
            } finally {
                host.remove();
            }
        }
        if (!urls.length) return item;
        const candidates = dedupeCandidates(urls, root.location.href);
        return { ...item, url: candidates[0], candidates };
    }

    function backgroundUrls(el, pageUrl) {
        const value = root.getComputedStyle?.(el)?.backgroundImage;
        if (!value || value === "none") return [];
        const urls = [];
        for (const match of value.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi)) {
            const url = match[1] || match[2] || match[3]?.trim();
            if (url && !url.startsWith("#")) urls.push(url);
        }
        return dedupeCandidates(urls, pageUrl);
    }

    async function resolveSingleElement(el, bridge, baseUrl, mdPrefs, signal) {
        const keysApi = getKeys();
        const tag = (el.tagName || "").toLowerCase();
        const direct = extractDirectUrls(el, baseUrl);
        // Resolving a thumbnail can also follow its enclosing link. Skip both
        // paths for disallowed galleries, retaining the visible thumbnail itself.
        const link = el.closest?.("a[href]");
        if (link && !keysApi.isDirectMediaUrl(link.href) &&
            !albumModeAllows(mdPrefs.albumMode, link.href, baseUrl)) {
            return { urls: tag === "a" ? [] : direct, albumEntries: [] };
        }
        let bridgeUrls = [];
        let albumEntries = [];

        if (bridge && typeof bridge.resolveElement === "function") {
            try {
                const res = await bridge.resolveElement(el, { timeoutMs: DEFAULT_RESOLVE_TIMEOUT_MS });
                if (signal?.aborted) return { urls: [], albumEntries: [] };
                if (res && typeof res === "object") {
                    if (res.album) {
                        const sourceUrl = link?.href || baseUrl;
                        if (albumModeAllows(mdPrefs.albumMode || "visible", sourceUrl, baseUrl)) {
                            albumEntries = extractAlbumEntries(res.album, baseUrl);
                        }
                        // Omit bridge URLs when res.album is present (#369): res.urls is the album's
                        // current item (#314), so disallowed albums must not leak an extra download.
                    } else if (Array.isArray(res.urls)) {
                        bridgeUrls = dedupeCandidates(res.urls, baseUrl);
                    }
                }
            } catch (err) {
                if (!signal?.aborted) {
                    console.warn("[BAIM md] bridge.resolveElement failed:", err);
                }
            }
        } else if (bridge && typeof bridge.probeElement === "function") {
            try {
                bridgeUrls = dedupeCandidates(normalizeProbeResult(bridge.probeElement(el)), baseUrl);
            } catch (err) {
                console.warn("[BAIM md] bridge.probeElement failed:", err);
            }
        }

        // For direct-media <a href> links wrapping a thumbnail <img>, keep shared child thumbnail URLs
        // out of the link's candidate group so Union-Find cannot collapse distinct linked images.
        if (tag === "a" && direct.length > 0 && keysApi && keysApi.isDirectMediaUrl(direct[0]) &&
            bridgeUrls.length > 0 && typeof el.querySelectorAll === "function") {
            const directKeys = new Set(direct.map((u) => keysApi.candidateKey(u) || u));
            const childMediaKeys = new Set();
            const childNodes = el.querySelectorAll("img, video, audio");
            for (let i = 0; i < childNodes.length; i++) {
                const childUrls = extractDirectUrls(childNodes[i], baseUrl);
                for (let j = 0; j < childUrls.length; j++) {
                    const ck = keysApi.candidateKey(childUrls[j]) || childUrls[j];
                    if (!directKeys.has(ck)) childMediaKeys.add(ck);
                }
            }
            if (childMediaKeys.size > 0) {
                bridgeUrls = bridgeUrls.filter((u) => !childMediaKeys.has(keysApi.candidateKey(u) || u));
            }
        }

        const merged = dedupeCandidates([...bridgeUrls, ...direct], baseUrl);
        return { urls: merged, albumEntries };
    }

    async function evaluateGroup(group, mdPrefs, signal, probeBreaker, scanStats) {
        const keysApi = getKeys();
        const filtersApi = getFilters();
        const ranked = scoreAndOrderCandidates(group.candidates, filtersApi);
        const preFiltered = [];
        let lastRejectReason = "filtered";

        for (let i = 0; i < ranked.length; i++) {
            const url = ranked[i];
            if (filtersApi.isHtmlContent(url, "")) {
                lastRejectReason = "html_content";
                continue;
            }
            if (filtersApi.isExcludedExtension(url, "", mdPrefs.excludedExtensions)) {
                lastRejectReason = "excluded_extension";
                continue;
            }
            if (filtersApi.hasExcludedKeyword({ url, ...group.meta }, mdPrefs.excludedKeywords)) {
                lastRejectReason = "excluded_keyword";
                continue;
            }
            preFiltered.push(url);
        }

        if (preFiltered.length === 0) {
            scanStats.filtered += 1;
            return { accepted: false, reason: lastRejectReason };
        }

        const validResults = [];
        const probeLimit = Math.min(preFiltered.length, MAX_GROUP_PROBES);
        for (let i = 0; i < probeLimit; i++) {
            if (signal?.aborted) return { accepted: false, reason: "aborted" };
            const candUrl = preFiltered[i];
            const minSize = minSizeForUrl(candUrl, "", mdPrefs);
            const probe = await probeCandidateUrl(candUrl, {
                signal,
                timeoutMs: DEFAULT_PROBE_TIMEOUT_MS,
                minSize,
                breaker: probeBreaker,
            });

            if (signal?.aborted) return { accepted: false, reason: "aborted" };

            if (probe.ok) {
                const effectiveUrl = probe.finalUrl || candUrl;
                const probedFilename = probe.filename || group.filename || "";
                const check = filtersApi.checkMediaFilter({
                    url: effectiveUrl,
                    mime: probe.mime,
                    size: probe.size,
                    filename: probedFilename,
                    alt: group.meta.alt,
                    title: group.meta.title,
                    text: group.meta.text,
                }, mdPrefs);

                if (!check.ok) {
                    lastRejectReason = check.reason;
                    continue;
                }

                // For extensionless non-direct URLs (like plain <a href="/article">), require a media Content-Type or media filename.
                const isDirect = keysApi.isDirectMediaUrl(effectiveUrl) ||
                    (probedFilename ? keysApi.isDirectMediaUrl(`https://example.invalid/${probedFilename}`) : false);
                const kind = filtersApi.mediaKind(effectiveUrl, probe.mime);
                if (!isDirect && kind === "unknown") {
                    lastRejectReason = "non_media";
                    continue;
                }

                validResults.push({
                    url: effectiveUrl,
                    mime: probe.mime || "",
                    size: probe.size,
                    filename: probedFilename,
                    score: filtersApi.scoreCandidateUrl(effectiveUrl),
                    order: i,
                });

                // Fast path: if only 1 candidate in the group, no need to probe more.
                if (probeLimit === 1) break;
            } else if (probe.skippedByBreaker || probe.status === 0) {
                // Unknown response (network error or breaker open): allow only direct media if downloadOnUnknown !== false.
                const isDirect = keysApi.isDirectMediaUrl(candUrl);
                if (isDirect && mdPrefs.downloadOnUnknown !== false) {
                    const check = filtersApi.checkMediaFilter({
                        url: candUrl,
                        mime: "",
                        size: null,
                        filename: group.filename || "",
                        alt: group.meta.alt,
                        title: group.meta.title,
                        text: group.meta.text,
                    }, mdPrefs);
                    if (check.ok) {
                        validResults.push({
                            url: candUrl,
                            mime: "",
                            size: null,
                            score: filtersApi.scoreCandidateUrl(candUrl),
                            order: i,
                        });
                        if (probeLimit === 1) break;
                    } else {
                        lastRejectReason = check.reason;
                    }
                } else {
                    lastRejectReason = probe.skippedByBreaker ? "circuit_open" : "probe_failed";
                }
            } else {
                lastRejectReason = `http_${probe.status}`;
            }
        }

        if (validResults.length === 0) {
            scanStats.filtered += 1;
            return { accepted: false, reason: lastRejectReason };
        }

        // Prefer larger verified byte size when comparing multiple valid renditions; break ties by score then order.
        validResults.sort((a, b) => {
            const aHasSize = typeof a.size === "number" && a.size > 0;
            const bHasSize = typeof b.size === "number" && b.size > 0;
            if (aHasSize && bHasSize && b.size !== a.size) return b.size - a.size;
            if (b.score !== a.score) return b.score - a.score;
            return a.order - b.order;
        });

        const best = validResults[0];
        const fallbackCandidates = [];
        const seen = new Set();
        for (const r of validResults) {
            const ck = keysApi.candidateKey(r.url) || r.url;
            if (!seen.has(ck)) {
                seen.add(ck);
                fallbackCandidates.push(r.url);
            }
        }
        // Keep remaining unprobed pre-filtered URLs as fallback candidates for engine.mjs.
        for (let i = probeLimit; i < preFiltered.length; i++) {
            const ck = keysApi.candidateKey(preFiltered[i]) || preFiltered[i];
            if (!seen.has(ck)) {
                seen.add(ck);
                fallbackCandidates.push(preFiltered[i]);
            }
        }

        return {
            accepted: true,
            item: {
                url: best.url,
                candidates: fallbackCandidates,
                mime: best.mime,
                size: best.size,
                filename: best.filename || group.filename || "",
                title: group.meta.title || group.title || "",
                album: group.album || "",
                linkHost: group.meta.linkHost || "",
                alt: group.meta.alt || "",
                text: group.meta.text || "",
            },
        };
    }

    async function runPageScan({ sessionId = 0, mdPrefs = null, doc = root.document, pageUrl = root.location?.href || "" } = {}) {
        const keysApi = getKeys();
        const filtersApi = getFilters();
        if (!keysApi || !filtersApi) {
            return { ok: false, error: "md_libs_missing" };
        }
        if (activeScan) {
            updateBanner(_("MD_SCAN_BUSY", null, "A Mass Download scan is already running."), { running: true });
            return { ok: false, status: "busy", sessionId: activeScan.sessionId };
        }

        const bridge = getBridge();
        const resolvedPrefs = mdPrefs || latestMdPrefs || bridge?.getPrefs?.()?.md || {};
        if (resolvedPrefs.enabled === false) {
            return { ok: false, error: "md_disabled" };
        }

        const controller = typeof root.AbortController === "function" ? new root.AbortController() : null;
        const scanState = {
            sessionId,
            controller,
            signal: controller ? controller.signal : { aborted: false },
            stopped: false,
            stopReason: "",
        };
        activeScan = scanState;

        const scanStats = {
            scanned: 0,
            candidates: 0,
            filtered: 0,
            duplicates: 0,
            enqueued: 0,
        };

        const probeBreaker = filtersApi.createCircuitBreaker({
            failureThreshold: 8,
            cooldownMs: 30_000,
            maxHosts: 64,
        });

        try {
            bridge?.setHoverSuppressed?.(true);
            updateBanner(_("MD_SCAN_START", null, "Scanning page for media..."), { running: true });

            const elements = [];
            const covered = new WeakSet();
            for (const el of doc.querySelectorAll("*")) {
                if (covered.has(el) || !isElementVisible(el)) continue;
                if (el.matches("a[href]") && keysApi.isDirectMediaUrl(el.href)) markDescendantsCovered(el, covered);
                const backgrounds = backgroundUrls(el, pageUrl);
                const media = el.matches("a[href], img, video, audio");
                if (media || backgrounds.length) elements.push({ el, backgrounds, media });
            }

            // A global pool also bounds requests when different links resolve
            // to a shared CDN. Consume results in DOM order for stable indices.
            const signal = scanState.signal;
            const resultsByElement = await runPool(elements, PROBE_CONCURRENCY, signal, ({ el, media }) =>
                media ? resolveSingleElement(el, bridge, pageUrl, resolvedPrefs, signal) : null);
            const rawEntries = [];
            for (let i = 0; i < elements.length; i++) {
                if (signal.aborted) break;
                const { el, backgrounds } = elements[i];
                if (covered.has(el)) continue;
                scanStats.scanned += 1;
                const tag = el.tagName.toLowerCase();
                const meta = extractElementMetadata(el, pageUrl);
                for (const url of backgrounds) {
                    rawEntries.push({ candidates: [url], meta, title: meta.title || doc.title, sourceEl: el, isLink: false });
                }
                if (!resultsByElement[i]) continue;
                const { urls, albumEntries } = resultsByElement[i];

                if (albumEntries.length > 0) {
                    markDescendantsCovered(el, covered);
                    const albumName = meta.title || doc?.title || "";
                    for (const entry of albumEntries) {
                        rawEntries.push({
                            albumItem: true,
                            candidates: entry.candidates,
                            meta: { ...meta, title: entry.title || meta.title },
                            album: albumName,
                            title: entry.title || doc?.title || "",
                            filename: entry.filename || "",
                            sourceEl: el,
                            isLink: false,
                        });
                    }
                    continue;
                }

                if (urls.length === 0) continue;

                if (tag === "a") {
                    const nonHtmlUrls = urls.filter((u) => !filtersApi.isHtmlContent(u, ""));
                    if (nonHtmlUrls.length === 0) {
                        // Plain HTML link: do NOT mark child <img> as covered.
                        scanStats.filtered += 1;
                        continue;
                    }
                    const directMedia = nonHtmlUrls.filter((u) => keysApi.isDirectMediaUrl(u));
                    if (directMedia.length > 0) {
                        // Direct media link (e.g., <a href="full.jpg"><img src="thumb.jpg"></a>) covers child <img>.
                        markDescendantsCovered(el, covered);
                        rawEntries.push({
                            candidates: nonHtmlUrls,
                            meta,
                            album: "",
                            title: meta.title || doc?.title || "",
                            sourceEl: el,
                            isLink: true,
                        });
                    } else {
                        // Extensionless link: probe later; if it resolves to HTML, child <img> stays eligible!
                        const childMedia = typeof el.querySelector === "function"
                            ? el.querySelector("img, video, audio")
                            : null;
                        rawEntries.push({
                            candidates: nonHtmlUrls,
                            meta,
                            album: "",
                            title: meta.title || doc?.title || "",
                            sourceEl: el,
                            isLink: true,
                            hasChildMedia: Boolean(childMedia),
                        });
                    }
                    continue;
                }

                rawEntries.push({
                    candidates: urls,
                    meta,
                    album: "",
                    title: meta.title || doc?.title || "",
                    sourceEl: el,
                    isLink: false,
                });
            }

            if (scanState.signal.aborted) {
                updateBanner(_("MD_SCAN_STOPPED", null, "Mass Download stopped."), { running: false, autoHide: true });
                return { ok: false, status: "stopped", scanStats };
            }

            await runPool(rawEntries.filter(entry => entry.albumItem), PROBE_CONCURRENCY, signal, async entry => {
                entry.candidates = (await resolveAlbumItem(entry, signal)).candidates;
            });

            // Merge intersecting candidate groups while preserving document order and metadata.
            const mergedUrlsList = filtersApi.mergeIntersectingGroups(
                rawEntries.map((e) => e.candidates),
                { keyFn: keysApi.fileKey, candidateKeyFn: keysApi.candidateKey }
            );

            // Map each merged group back to its first-seen entry metadata.
            const keyToEntry = new Map();
            for (const entry of rawEntries) {
                for (const u of entry.candidates) {
                    const fk = keysApi.fileKey(u, pageUrl) || u;
                    if (!keyToEntry.has(fk)) keyToEntry.set(fk, entry);
                }
            }

            const dedupedGroups = [];
            const seenKeys = new Set();
            for (const groupUrls of mergedUrlsList) {
                const primaryKey = keysApi.fileKey(groupUrls[0], pageUrl) || groupUrls[0];
                if (seenKeys.has(primaryKey)) {
                    scanStats.duplicates += 1;
                    continue;
                }
                seenKeys.add(primaryKey);
                let refEntry = null;
                for (const u of groupUrls) {
                    const fk = keysApi.fileKey(u, pageUrl) || u;
                    if (keyToEntry.has(fk)) {
                        refEntry = keyToEntry.get(fk);
                        break;
                    }
                }
                dedupedGroups.push({
                    candidates: groupUrls,
                    meta: refEntry ? refEntry.meta : { alt: "", title: "", text: "", linkHost: "" },
                    album: refEntry ? refEntry.album : "",
                    title: refEntry ? refEntry.title : (doc?.title || ""),
                    filename: refEntry ? (refEntry.filename || "") : "",
                    sourceEl: refEntry ? refEntry.sourceEl : null,
                    isLink: Boolean(refEntry && refEntry.isLink),
                    hasChildMedia: Boolean(refEntry && refEntry.hasChildMedia),
                });
            }

            scanStats.candidates = dedupedGroups.length;
            updateBanner(
                _("MD_SCAN_PROGRESS", [dedupedGroups.length], "Scanning: $1 found..."),
                { running: true }
            );

            // Probe and filter in page context with bounded concurrency, preserving original order.
            const results = await runPool(dedupedGroups, PROBE_CONCURRENCY, scanState.signal, (group) =>
                evaluateGroup(group, resolvedPrefs, scanState.signal, probeBreaker, scanStats)
            );

            if (scanState.signal.aborted) {
                updateBanner(_("MD_SCAN_STOPPED", null, "Mass Download stopped."), { running: false, autoHide: true });
                return { ok: false, status: "stopped", scanStats };
            }

            // If an extensionless <a href> turned out to be valid media, drop any duplicate child <img> entry.
            const coveredByProbedLink = new WeakSet();
            for (let i = 0; i < dedupedGroups.length; i++) {
                const group = dedupedGroups[i];
                const outcome = results[i];
                if (group.isLink && group.hasChildMedia && outcome && outcome.accepted && group.sourceEl) {
                    markDescendantsCovered(group.sourceEl, coveredByProbedLink);
                }
            }

            const acceptedItems = [];
            const finalSeenKeys = new Set();
            for (let i = 0; i < dedupedGroups.length; i++) {
                const group = dedupedGroups[i];
                const outcome = results[i];
                if (!outcome || !outcome.accepted || !outcome.item) continue;
                if (group.sourceEl && !group.isLink && coveredByProbedLink.has(group.sourceEl)) {
                    scanStats.duplicates += 1;
                    continue;
                }
                const fk = keysApi.fileKey(outcome.item.url, pageUrl) || outcome.item.url;
                if (finalSeenKeys.has(fk)) {
                    scanStats.duplicates += 1;
                    continue;
                }
                finalSeenKeys.add(fk);
                acceptedItems.push(outcome.item);
            }

            // Enqueue accepted items in chunks preserving page order.
            for (let offset = 0; offset < acceptedItems.length; offset += ENQUEUE_BATCH_SIZE) {
                if (scanState.signal.aborted) break;
                const batch = acceptedItems.slice(offset, offset + ENQUEUE_BATCH_SIZE);
                const res = await sendRuntimeMessage({
                    cmd: "md:enqueueItems",
                    documentKey,
                    sessionId,
                    items: batch,
                    pageUrl,
                    referer: pageUrl,
                    openProgress: offset === 0,
                });
                if (res && typeof res.enqueued === "number") {
                    scanStats.enqueued += res.enqueued;
                }
            }

            const doneRes = await sendRuntimeMessage({
                cmd: "md:scanDone",
                sessionId,
                scanStats,
            });

            if (scanStats.enqueued === 0) {
                updateBanner(_("MD_SCAN_EMPTY", null, "No matching media found on this page."), { running: false, autoHide: true });
            } else {
                const st = doneRes && doneRes.stats ? doneRes.stats : null;
                if (st && (st.inProgress > 0 || st.queued > 0)) {
                    updateBanner(
                        _("MD_SCAN_DOWNLOADING", [st.completed, st.total], "Downloading: $1 / $2"),
                        { running: true }
                    );
                } else if (st) {
                    updateBanner(
                        _("MD_SCAN_DONE", [
                            st.completed,
                            st.failed,
                            st.skipped,
                        ], "Mass Download complete: $1 downloaded, $2 failed, $3 skipped."),
                        { running: false, autoHide: true }
                    );
                } else {
                    updateBanner(
                        _("MD_SCAN_DOWNLOADING", [0, scanStats.enqueued], "Downloading: $1 / $2"),
                        { running: false, autoHide: true }
                    );
                }
            }

            return { ok: true, status: "done", scanStats };
        } catch (err) {
            if (scanState.signal.aborted) {
                updateBanner(_("MD_SCAN_STOPPED", null, "Mass Download stopped."), { running: false, autoHide: true });
                return { ok: false, status: "stopped", scanStats };
            }
            console.warn("[BAIM md] Page scan failed:", err);
            scanStats.error = err?.message || String(err);
            await sendRuntimeMessage({ cmd: "md:scanDone", sessionId, scanStats }).catch(() => {});
            return { ok: false, error: err?.message || "scan_failed", scanStats };
        } finally {
            bridge?.setHoverSuppressed?.(false);
            if (activeScan === scanState) {
                activeScan = null;
            }
        }
    }

    function stopActiveScan(reason = "stopped") {
        if (!activeScan) return false;
        activeScan.stopped = true;
        activeScan.stopReason = reason;
        try {
            activeScan.controller?.abort();
        } catch {
            // Ignore abort errors.
        }
        getBridge()?.setHoverSuppressed?.(false);
        updateBanner(_("MD_SCAN_STOPPED", null, "Mass Download stopped."), { running: false, autoHide: true });
        return true;
    }

    const bridge = getBridge();
    if (bridge && typeof bridge.onPrefsChanged === "function") {
        bridge.onPrefsChanged((prefs) => {
            if (prefs && prefs.md) {
                latestMdPrefs = prefs.md;
                if (prefs.md.enabled === false) {
                    stopActiveScan("md_disabled");
                }
            }
        });
    }

    if (ext && ext.runtime && ext.runtime.onMessage && typeof ext.runtime.onMessage.addListener === "function") {
        ext.runtime.onMessage.addListener((message) => {
            if (!message || typeof message !== "object" || typeof message.cmd !== "string") {
                return undefined;
            }

            if (message.cmd === "md:beginScan") {
                if (activeScan) {
                    return Promise.resolve({ ok: false, status: "busy", sessionId: activeScan.sessionId });
                }
                const mdPrefs = message.md || latestMdPrefs || getBridge()?.getPrefs?.()?.md || {};
                if (mdPrefs.enabled === false) {
                    return Promise.resolve({ ok: false, error: "md_disabled" });
                }
                latestMdPrefs = mdPrefs;
                const sessionId = message.sessionId || 0;
                // Launch asynchronously and acknowledge immediately so background does not hang (MD-04).
                Promise.resolve().then(() => runPageScan({ sessionId, mdPrefs }));
                return Promise.resolve({ ok: true, status: "started", sessionId });
            }

            if (message.cmd === "md:stopScan") {
                const stopped = stopActiveScan("background_stop");
                return Promise.resolve({ ok: true, stopped });
            }

            if (message.cmd === "md:abortFetch" && message.documentKey === documentKey) {
                pageFetches.get(message.requestId)?.abort();
                return Promise.resolve({ ok: true });
            }
            if (message.cmd === "md:fetchBlob") return fetchDownloadBlob(message);

            if (message.cmd === "md:probeUrl") {
                if (typeof message.url !== "string" || !message.url) {
                    return Promise.resolve({ ok: false, error: "invalid_url" });
                }
                return probeCandidateUrl(message.url, {
                    timeoutMs: Number(message.timeoutMs) || DEFAULT_PROBE_TIMEOUT_MS,
                    minSize: Number(message.minSize) || 0,
                });
            }

            if (message.cmd === "md:sessionComplete" && message.stats) {
                const st = message.stats;
                updateBanner(
                    _("MD_SCAN_DONE", [
                        st.completed || 0,
                        st.failed || 0,
                        st.skipped || 0,
                    ], "Mass Download complete: $1 downloaded, $2 failed, $3 skipped."),
                    { running: false, autoHide: true }
                );
                return Promise.resolve({ ok: true });
            }

            if (message.cmd === "md:prefsChanged" && message.md) {
                latestMdPrefs = message.md;
                if (message.md.enabled === false) {
                    stopActiveScan("md_disabled");
                }
                return Promise.resolve({ ok: true });
            }

            return undefined;
        });
    }

    md.scan = Object.freeze({
        documentKey,
        parseSrcset,
        isElementVisible,
        extractDirectUrls,
        extractAlbumEntries,
        albumModeAllows,
        resolveAlbumItem,
        probeCandidateUrl,
        runPageScan,
        stopActiveScan,
    });
})(globalThis);
