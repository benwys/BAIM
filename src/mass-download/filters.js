"use strict";

(function (root) {
    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const md = baim.md && typeof baim.md === "object" ? baim.md : (baim.md = {});

    const MIME_TO_EXT = Object.freeze({
        "image/jpeg": "jpg",
        "image/jpg": "jpg",
        "image/pjpeg": "jpg",
        "image/png": "png",
        "image/gif": "gif",
        "image/webp": "webp",
        "image/avif": "avif",
        "image/bmp": "bmp",
        "image/x-ms-bmp": "bmp",
        "image/tiff": "tiff",
        "image/svg+xml": "svg",
        "image/x-icon": "ico",
        "image/vnd.microsoft.icon": "ico",
        "image/jxl": "jxl",
        "image/heic": "heic",
        "image/heif": "heif",
        "image/apng": "apng",
        "video/mp4": "mp4",
        "video/webm": "webm",
        "video/ogg": "ogg",
        "video/quicktime": "mov",
        "video/x-matroska": "mkv",
        "video/x-flv": "flv",
        "video/x-msvideo": "avi",
        "video/x-m4v": "mp4",
        "audio/mpeg": "mp3",
        "audio/ogg": "ogg",
        "audio/wav": "wav",
        "audio/x-wav": "wav",
        "audio/flac": "flac",
        "audio/mp4": "m4a",
        "audio/aac": "aac",
        "audio/opus": "opus",
        "audio/webm": "webm",
    });

    const EXT_ALIASES = Object.freeze({
        jpeg: "jpg",
        jpe: "jpg",
        jfif: "jpg",
        tif: "tiff",
        svgz: "svg",
        m4v: "mp4",
        ogv: "ogg",
        oga: "ogg",
        htm: "html",
        xhtml: "html",
        shtml: "html",
    });

    const IMAGE_EXTS = new Set([
        "jpg", "png", "gif", "webp", "avif", "bmp", "tiff", "svg", "ico", "jxl", "heic", "heif", "apng",
    ]);
    const VIDEO_EXTS = new Set(["mp4", "webm", "mkv", "mov", "flv", "avi", "wmv"]);
    const AUDIO_EXTS = new Set(["mp3", "ogg", "wav", "flac", "m4a", "opus", "aac"]);
    const HTML_EXTS = new Set(["html"]);
    const SCRIPT_EXTS = new Set(["html", "php", "asp", "aspx", "jsp", "cgi"]);
    const TWITTER_SUFFIX_RE = /:(?:orig|large|medium|small|thumb)$/i;

    function normalizeExt(raw) {
        if (typeof raw !== "string") return "";
        const cleaned = raw.trim().replace(/^\.+/, "").toLowerCase();
        if (!cleaned || !/^[a-z0-9]{1,10}$/.test(cleaned)) return "";
        return Object.prototype.hasOwnProperty.call(EXT_ALIASES, cleaned)
            ? EXT_ALIASES[cleaned]
            : cleaned;
    }

    function normalizeMime(rawMime) {
        if (typeof rawMime !== "string") return "";
        const semi = rawMime.indexOf(";");
        return (semi >= 0 ? rawMime.slice(0, semi) : rawMime).trim().toLowerCase();
    }

    function mimeFromDataUrl(rawUrl) {
        if (typeof rawUrl !== "string") return "";
        const trimmed = rawUrl.trim();
        if (!/^data:/i.test(trimmed)) return "";
        const match = /^data:([^;,]+)/i.exec(trimmed);
        return match ? normalizeMime(match[1]) : "";
    }

    function extFromMime(mime) {
        const clean = normalizeMime(mime);
        if (!clean) return "";
        return Object.prototype.hasOwnProperty.call(MIME_TO_EXT, clean)
            ? MIME_TO_EXT[clean]
            : "";
    }

    function extFromUrl(rawUrl) {
        if (typeof rawUrl !== "string") return "";
        const trimmed = rawUrl.trim();
        if (!trimmed) return "";
        if (/^data:/i.test(trimmed)) {
            return extFromMime(mimeFromDataUrl(trimmed));
        }
        const cleaned = trimmed.startsWith("#") && /^#(?:https?:|\/\/)/i.test(trimmed)
            ? trimmed.slice(1)
            : trimmed;
        const URLCtor = root.URL;
        if (typeof URLCtor !== "function") return "";
        let u;
        try {
            u = cleaned.startsWith("//")
                ? new URLCtor(cleaned, "https://example.invalid/")
                : new URLCtor(cleaned);
        } catch {
            return "";
        }
        if (u.protocol !== "http:" && u.protocol !== "https:") return "";
        const last = u.pathname.slice(u.pathname.lastIndexOf("/") + 1).replace(TWITTER_SUFFIX_RE, "");
        const dotIdx = last.lastIndexOf(".");
        if (dotIdx <= 0 || dotIdx === last.length - 1) return "";
        return normalizeExt(last.slice(dotIdx + 1));
    }

    function mediaKind(rawUrl, mime) {
        const cleanMime = normalizeMime(mime) || mimeFromDataUrl(rawUrl);
        if (cleanMime) {
            if (cleanMime === "text/html" || cleanMime === "application/xhtml+xml") return "html";
            if (cleanMime.startsWith("image/")) return "image";
            if (cleanMime.startsWith("video/")) return "video";
            if (cleanMime.startsWith("audio/")) return "audio";
        }
        const ext = extFromUrl(rawUrl);
        if (!ext) return "unknown";
        if (HTML_EXTS.has(ext)) return "html";
        if (IMAGE_EXTS.has(ext)) return "image";
        if (VIDEO_EXTS.has(ext)) return "video";
        if (AUDIO_EXTS.has(ext)) return "audio";
        return "unknown";
    }

    function isHtmlContent(rawUrl, mime) {
        const cleanMime = normalizeMime(mime) || mimeFromDataUrl(rawUrl);
        if (cleanMime === "text/html" || cleanMime === "application/xhtml+xml") {
            return true;
        }
        if (cleanMime && (cleanMime.startsWith("image/") || cleanMime.startsWith("video/") || cleanMime.startsWith("audio/"))) {
            return false;
        }
        return HTML_EXTS.has(extFromUrl(rawUrl));
    }

    function normalizeList(raw) {
        if (Array.isArray(raw)) {
            return raw.filter((v) => typeof v === "string").map((v) => v.trim()).filter(Boolean);
        }
        if (typeof raw === "string") {
            return raw.split(/[,\n]+/).map((v) => v.trim()).filter(Boolean);
        }
        return [];
    }

    function isExcludedExtension(rawUrl, mime, excludedExtensions) {
        const list = normalizeList(excludedExtensions);
        if (list.length === 0) return false;
        const excluded = new Set();
        for (let i = 0; i < list.length; i++) {
            const norm = normalizeExt(list[i]);
            if (norm) excluded.add(norm);
        }
        if (excluded.size === 0) return false;

        const urlExt = extFromUrl(rawUrl);
        if (urlExt && excluded.has(urlExt)) return true;

        const mExt = extFromMime(mime || mimeFromDataUrl(rawUrl));
        if (mExt && excluded.has(mExt)) return true;

        return false;
    }

    function escapeRegex(str) {
        return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }

    function hasExcludedKeyword(input, excludedKeywords) {
        const keywords = normalizeList(excludedKeywords);
        if (keywords.length === 0) return false;

        const haystacks = [];
        if (typeof input === "string") {
            if (input) haystacks.push(input);
        } else if (input && typeof input === "object") {
            for (const field of ["url", "filename", "alt", "title", "text"]) {
                if (typeof input[field] === "string" && input[field]) {
                    haystacks.push(input[field]);
                }
            }
        }
        if (haystacks.length === 0) return false;

        const combined = haystacks.join(" ");
        for (let i = 0; i < keywords.length; i++) {
            const kw = keywords[i];
            const escaped = escapeRegex(kw);
            const alphaOnly = /^[a-z]+$/i.test(kw);
            const boundary = alphaOnly ? "[^a-z]" : "[^a-z0-9]";
            const re = new RegExp(`(?:^|${boundary})${escaped}(?:$|${boundary})`, "i");
            if (re.test(combined)) return true;
        }
        return false;
    }

    function isValidMediaScheme(rawUrl) {
        if (typeof rawUrl !== "string") return false;
        const trimmed = rawUrl.trim();
        if (!trimmed) return false;
        const cleaned = trimmed.startsWith("#") && /^#(?:https?:|\/\/|data:|blob:)/i.test(trimmed)
            ? trimmed.slice(1)
            : trimmed;
        return /^(?:https?:\/\/|data:|blob:)/i.test(cleaned);
    }

    function checkMediaFilter(item, settings) {
        const entry = item && typeof item === "object" ? item : { url: typeof item === "string" ? item : "" };
        const cfg = settings && typeof settings === "object" ? settings : {};

        if (!isValidMediaScheme(entry.url)) {
            return { ok: false, reason: "invalid_url" };
        }
        if (isHtmlContent(entry.url, entry.mime)) {
            return { ok: false, reason: "html_content" };
        }
        if (isExcludedExtension(entry.url, entry.mime, cfg.excludedExtensions)) {
            return { ok: false, reason: "excluded_extension" };
        }
        if (hasExcludedKeyword(entry, cfg.excludedKeywords)) {
            return { ok: false, reason: "excluded_keyword" };
        }

        const kind = mediaKind(entry.url, entry.mime);
        const minImg = typeof cfg.minImageSize === "number" && Number.isFinite(cfg.minImageSize) && cfg.minImageSize > 0
            ? cfg.minImageSize : 0;
        const minVid = typeof cfg.minVideoSize === "number" && Number.isFinite(cfg.minVideoSize) && cfg.minVideoSize > 0
            ? cfg.minVideoSize : 0;
        const minSize = kind === "video" ? minVid : (kind === "image" || kind === "unknown" ? minImg : 0);

        if (minSize > 0) {
            if (typeof entry.size === "number" && Number.isFinite(entry.size) && entry.size >= 0) {
                if (entry.size < minSize) {
                    return { ok: false, reason: "below_min_size" };
                }
            } else if (cfg.downloadOnUnknown === false) {
                return { ok: false, reason: "unknown_size" };
            }
        }

        return { ok: true };
    }

    function scoreCandidateUrl(rawUrl, opts) {
        if (typeof rawUrl !== "string" || !rawUrl.trim()) return -1000;
        const trimmed = rawUrl.trim();
        const hasHdPrefix = trimmed.startsWith("#") && /^#(?:https?:|\/\/)/i.test(trimmed);
        const isHdHint = Boolean((opts && opts.isHdHint) || hasHdPrefix);
        const cleanUrl = hasHdPrefix ? trimmed.slice(1) : trimmed;

        if (/^data:(?:image|video|audio)\//i.test(cleanUrl)) return 30;
        if (/^blob:/i.test(cleanUrl)) return 40;

        const URLCtor = root.URL;
        if (typeof URLCtor !== "function") return 0;
        let u;
        try {
            u = cleanUrl.startsWith("//")
                ? new URLCtor(cleanUrl, "https://example.invalid/")
                : new URLCtor(cleanUrl);
        } catch {
            return -1000;
        }
        if (u.protocol !== "http:" && u.protocol !== "https:") return -1000;

        let score = 0;
        const ext = extFromUrl(u.href);
        if (ext && (IMAGE_EXTS.has(ext) || VIDEO_EXTS.has(ext) || AUDIO_EXTS.has(ext))) {
            score += 50;
            if (ext === "ico") score -= 40;
            else if (ext === "svg") score -= 15;
        } else if (ext && SCRIPT_EXTS.has(ext)) {
            score -= 15;
        }

        if (u.protocol === "https:") score += 5;
        if (!u.search) score += 10;
        if (isHdHint) score += 15;

        const keysApi = root.BAIM && root.BAIM.md && root.BAIM.md.keys;
        if (keysApi && typeof keysApi.classifyUrlQuality === "function") {
            const q = keysApi.classifyUrlQuality(u.href);
            if (q === "high") score += 20;
            else if (q === "low") score -= 20;
        } else {
            const pathAndQuery = u.pathname + u.search;
            if (/(?:^|[^a-z])(?:orig|original|full|raw|master|high|large)(?:$|[^a-z])/i.test(pathAndQuery)) {
                score += 20;
            } else if (/(?:^|[^a-z])(?:thumb|thumbnail|small|mini|tiny|preview|sample|icon|avatar)(?:$|[^a-z])/i.test(pathAndQuery)) {
                score -= 20;
            }
        }

        // Dimension hints such as 1920x1080 in path or query
        const dimMatch = /(?:^|[^0-9])(\d{2,5})x(\d{2,5})(?:$|[^0-9])/i.exec(u.pathname + u.search);
        if (dimMatch) {
            const w = Number(dimMatch[1]);
            const h = Number(dimMatch[2]);
            if (w > 0 && h > 0) {
                const maxDim = Math.max(w, h);
                if (maxDim <= 64) score -= 10;
                else if (maxDim >= 1600) score += 30;
                else if (maxDim >= 800) score += 20;
                else if (maxDim >= 400) score += 10;
            }
        }

        return score;
    }

    function mergeIntersectingGroups(groups, opts) {
        if (!Array.isArray(groups) || groups.length === 0) return [];

        const keysApi = root.BAIM && root.BAIM.md && root.BAIM.md.keys;
        const keyFn = typeof opts === "function"
            ? opts
            : (opts && typeof opts.keyFn === "function"
                ? opts.keyFn
                : (keysApi && typeof keysApi.fileKey === "function"
                    ? keysApi.fileKey
                    : (u) => (typeof u === "string" ? u.trim() : "")));
        const candKeyFn = opts && typeof opts.candidateKeyFn === "function"
            ? opts.candidateKeyFn
            : (keysApi && typeof keysApi.candidateKey === "function"
                ? keysApi.candidateKey
                : (u) => (typeof u === "string" ? u.trim() : ""));

        const normalizedGroups = [];
        for (let i = 0; i < groups.length; i++) {
            const g = groups[i];
            if (!Array.isArray(g)) continue;
            const urls = [];
            for (let j = 0; j < g.length; j++) {
                const item = g[j];
                const raw = typeof item === "string" ? item.trim() : "";
                if (raw) urls.push(raw);
            }
            if (urls.length > 0) normalizedGroups.push(urls);
        }
        if (normalizedGroups.length === 0) return [];

        const n = normalizedGroups.length;
        const parent = new Array(n);
        for (let i = 0; i < n; i++) parent[i] = i;

        function find(x) {
            while (parent[x] !== x) {
                parent[x] = parent[parent[x]];
                x = parent[x];
            }
            return x;
        }

        function union(a, b) {
            const ra = find(a);
            const rb = find(b);
            if (ra === rb) return;
            // Always attach larger index under smaller index to preserve first-seen group order
            if (ra < rb) parent[rb] = ra;
            else parent[ra] = rb;
        }

        const keyToGroup = new Map();
        for (let i = 0; i < n; i++) {
            const urls = normalizedGroups[i];
            for (let j = 0; j < urls.length; j++) {
                const k = keyFn(urls[j]);
                if (!k) continue;
                if (keyToGroup.has(k)) {
                    union(keyToGroup.get(k), i);
                } else {
                    keyToGroup.set(k, i);
                }
            }
        }

        const mergedByRoot = new Map();
        const rootOrder = [];
        for (let i = 0; i < n; i++) {
            const r = find(i);
            let bucket = mergedByRoot.get(r);
            if (!bucket) {
                bucket = { seen: new Set(), urls: [] };
                mergedByRoot.set(r, bucket);
                rootOrder.push(r);
            }
            const urls = normalizedGroups[i];
            for (let j = 0; j < urls.length; j++) {
                const u = urls[j];
                const ck = candKeyFn(u) || u;
                if (!bucket.seen.has(ck)) {
                    bucket.seen.add(ck);
                    bucket.urls.push(u);
                }
            }
        }

        return rootOrder.map((r) => mergedByRoot.get(r).urls);
    }

    function extractHostKey(hostOrUrl) {
        if (typeof hostOrUrl !== "string") return "";
        const trimmed = hostOrUrl.trim().toLowerCase();
        if (!trimmed) return "";
        if (trimmed.includes("://")) {
            const URLCtor = root.URL;
            if (typeof URLCtor === "function") {
                try {
                    return new URLCtor(trimmed).hostname.toLowerCase();
                } catch {
                    return "";
                }
            }
        }
        const slash = trimmed.indexOf("/");
        const hostPort = slash >= 0 ? trimmed.slice(0, slash) : trimmed;
        return hostPort.startsWith("[") ? hostPort : hostPort.replace(/:\d+$/, "");
    }

    function createCircuitBreaker(opts) {
        const cfg = opts && typeof opts === "object" ? opts : {};
        const failureThreshold = typeof cfg.failureThreshold === "number" && cfg.failureThreshold >= 1
            ? Math.floor(cfg.failureThreshold) : 8;
        const cooldownMs = typeof cfg.cooldownMs === "number" && cfg.cooldownMs >= 0
            ? cfg.cooldownMs : 30_000;
        const maxHosts = typeof cfg.maxHosts === "number" && cfg.maxHosts >= 1
            ? Math.floor(cfg.maxHosts) : 64;
        const nowFn = typeof cfg.now === "function" ? cfg.now : () => Date.now();

        const hosts = new Map();

        function pruneIfNeeded() {
            while (hosts.size > maxHosts) {
                const oldest = hosts.keys().next().value;
                if (oldest === undefined) break;
                hosts.delete(oldest);
            }
        }

        function getEntry(host) {
            const entry = hosts.get(host);
            if (!entry) return null;
            if (entry.openUntil > 0 && nowFn() >= entry.openUntil) {
                hosts.delete(host);
                return null;
            }
            return entry;
        }

        function isOpen(hostOrUrl) {
            const host = extractHostKey(hostOrUrl);
            if (!host) return false;
            const entry = getEntry(host);
            return Boolean(entry && entry.openUntil > nowFn());
        }

        function recordFailure(hostOrUrl) {
            const host = extractHostKey(hostOrUrl);
            if (!host) return { host: "", failures: 0, open: false, openUntil: 0 };

            let entry = getEntry(host);
            if (!entry) {
                entry = { failures: 0, openUntil: 0 };
            } else {
                // Refresh LRU order
                hosts.delete(host);
            }

            entry.failures += 1;
            const now = nowFn();
            if (entry.failures >= failureThreshold) {
                entry.openUntil = now + cooldownMs;
            }
            hosts.set(host, entry);
            pruneIfNeeded();

            return {
                host,
                failures: entry.failures,
                open: entry.openUntil > now,
                openUntil: entry.openUntil,
            };
        }

        function recordSuccess(hostOrUrl) {
            const host = extractHostKey(hostOrUrl);
            if (!host) return;
            hosts.delete(host);
        }

        function state(hostOrUrl) {
            const host = extractHostKey(hostOrUrl);
            if (!host) return { host: "", open: false, failures: 0, openUntil: 0 };
            const entry = getEntry(host);
            if (!entry) return { host, open: false, failures: 0, openUntil: 0 };
            return {
                host,
                open: entry.openUntil > nowFn(),
                failures: entry.failures,
                openUntil: entry.openUntil,
            };
        }

        function reset(hostOrUrl) {
            if (hostOrUrl === undefined || hostOrUrl === null) {
                hosts.clear();
                return;
            }
            const host = extractHostKey(hostOrUrl);
            if (host) hosts.delete(host);
        }

        return Object.freeze({
            isOpen,
            recordFailure,
            recordSuccess,
            state,
            reset,
        });
    }

    function createDownloadBreather(opts) {
        const cfg = opts && typeof opts === "object" ? opts : {};
        const failureThreshold = typeof cfg.failureThreshold === "number" && cfg.failureThreshold >= 1
            ? Math.floor(cfg.failureThreshold) : 3;
        const pauseMs = typeof cfg.pauseMs === "number" && cfg.pauseMs >= 0
            ? cfg.pauseMs : 300;
        const budgetMs = typeof cfg.budgetMs === "number" && cfg.budgetMs >= 0
            ? cfg.budgetMs : 15_000;

        let consecutiveFailures = 0;
        let spentMs = 0;

        function isThrottled() {
            return consecutiveFailures >= failureThreshold;
        }

        function noteFailure() {
            consecutiveFailures += 1;
            const throttled = isThrottled();
            const delay = throttled && spentMs < budgetMs ? Math.min(pauseMs, budgetMs - spentMs) : 0;
            return { throttled, consecutiveFailures, pauseMs: delay };
        }

        function noteSuccess() {
            consecutiveFailures = 0;
        }

        function consumePause() {
            if (!isThrottled() || spentMs >= budgetMs) return 0;
            const delay = Math.min(pauseMs, budgetMs - spentMs);
            spentMs += delay;
            return delay;
        }

        function concurrencyLimit(configuredConcurrency) {
            const base = typeof configuredConcurrency === "number" && configuredConcurrency >= 1
                ? Math.floor(configuredConcurrency) : 3;
            return isThrottled() ? 1 : base;
        }

        function reset() {
            consecutiveFailures = 0;
            spentMs = 0;
        }

        return Object.freeze({
            isThrottled,
            noteFailure,
            noteSuccess,
            consumePause,
            concurrencyLimit,
            reset,
        });
    }

    md.filters = Object.freeze({
        MIME_TO_EXT,
        EXT_ALIASES,
        normalizeExt,
        extFromMime,
        extFromUrl,
        mediaKind,
        isHtmlContent,
        isExcludedExtension,
        hasExcludedKeyword,
        checkMediaFilter,
        scoreCandidateUrl,
        mergeIntersectingGroups,
        createCircuitBreaker,
        createDownloadBreather,
    });
})(globalThis);
