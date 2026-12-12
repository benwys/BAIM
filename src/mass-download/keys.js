"use strict";

(function (root) {
    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const md = baim.md && typeof baim.md === "object" ? baim.md : (baim.md = {});

    const ALLOWED_SCHEMES = new Set(["http:", "https:", "data:", "blob:"]);

    const DIRECT_MEDIA_EXTS = new Set([
        "jpg", "jpeg", "jpe", "jfif", "png", "gif", "webp", "avif", "bmp",
        "tif", "tiff", "svg", "ico", "jxl", "heic", "heif", "apng",
        "mp4", "m4v", "webm", "mkv", "mov", "ogv", "flv", "avi", "wmv",
        "mp3", "ogg", "oga", "wav", "flac", "m4a", "opus", "aac",
    ]);

    const EXT_CANON = Object.freeze({
        jpeg: "jpg",
        jpe: "jpg",
        jfif: "jpg",
        tif: "tiff",
        svgz: "svg",
    });

    const STRIP_QUERY_PARAMS = new Set([
        "fbclid", "gclid", "msclkid", "yclid", "mc_cid", "mc_eid",
        "ref", "ref_src", "ref_url",
        "_", "cb", "cachebuster", "rand", "rnd",
        "w", "h", "width", "height", "maxwidth", "maxheight",
        "size", "sz", "s", "quality", "q", "format", "fmt", "fm",
        "auto", "fit", "crop", "dpr", "name", "scale", "resize",
        "blur", "strip", "lossless",
    ]);

    const PAGINATION_PARAMS = new Set([
        "p", "page", "pg", "pn", "offset", "start", "cursor",
        "after", "before", "from", "index", "pid", "paged",
        "page_num", "pagenum",
    ]);

    const TWITTER_SUFFIX_RE = /:(?:orig|large|medium|small|thumb)$/i;
    const PIXIV_MASTER_RE = /(_p\d+)_(?:master|square)\d+(\.[a-z0-9]+)$/i;
    const HIGH_QUALITY_RE = /(?:^|[^a-z])(?:orig|original|full|raw|master|high|hd|uhd|4k|large|max)(?:$|[^a-z])/i;
    const LOW_QUALITY_RE = /(?:^|[^a-z])(?:thumb|thumbnail|thumbnails|small|mini|tiny|preview|sample|samples|icon|icons|avatar|avatars|sprite|sprites|emoji|badge)(?:$|[^a-z])/i;
    const MEDIUM_QUALITY_RE = /(?:^|[^a-z])(?:medium|med|mid|normal|standard)(?:$|[^a-z])/i;
    const HASH_PREFIX_RE = /^(?:sample|thumb|thumbnail|preview|small|medium|large)[_-]+/i;
    const HASH_SUFFIX_RE = /(?:[_-]+(?:sample|thumb|thumbnail|preview|small|medium|large|orig|original|full|master\d+|square\d+))+$/i;

    function stripHdPrefix(raw) {
        if (typeof raw !== "string") return "";
        const trimmed = raw.trim();
        if (trimmed.startsWith("#") && /^#(?:https?:|\/\/|data:|blob:)/i.test(trimmed)) {
            return trimmed.slice(1);
        }
        return trimmed;
    }

    function parseUrlSafe(rawUrl, baseUrl) {
        const cleaned = stripHdPrefix(rawUrl);
        if (!cleaned) return null;
        const URLCtor = root.URL;
        if (typeof URLCtor !== "function") return null;
        try {
            if (cleaned.startsWith("//")) {
                const base = typeof baseUrl === "string" && baseUrl.trim()
                    ? baseUrl.trim()
                    : "https://example.invalid/";
                return new URLCtor(cleaned, base);
            }
            if (typeof baseUrl === "string" && baseUrl.trim()) {
                return new URLCtor(cleaned, baseUrl.trim());
            }
            return new URLCtor(cleaned);
        } catch {
            return null;
        }
    }

    function ensureAbsoluteUrl(rawUrl, baseUrl) {
        const u = parseUrlSafe(rawUrl, baseUrl);
        if (!u || !ALLOWED_SCHEMES.has(u.protocol)) return "";
        if (u.protocol === "http:" || u.protocol === "https:") {
            u.hash = "";
            return u.href;
        }
        return u.href;
    }

    function isStrongHexHash(token) {
        if (!/^[a-f0-9]{16,64}$/i.test(token)) return false;
        const len = token.length;
        if (len === 32 || len === 40 || len === 64) return true;
        return /[a-f]/i.test(token) && /[0-9]/.test(token);
    }

    function mediaHashKey(rawUrl, baseUrl) {
        const u = parseUrlSafe(rawUrl, baseUrl);
        if (!u || (u.protocol !== "http:" && u.protocol !== "https:")) return null;

        const segments = u.pathname.split("/").filter(Boolean);
        if (segments.length === 0) return null;

        // Check filename stem first, then immediately preceding directory segment
        const lastRaw = segments[segments.length - 1].replace(TWITTER_SUFFIX_RE, "");
        const dotIdx = lastRaw.lastIndexOf(".");
        const stem = (dotIdx > 0 ? lastRaw.slice(0, dotIdx) : lastRaw)
            .replace(HASH_PREFIX_RE, "")
            .replace(HASH_SUFFIX_RE, "");

        if (isStrongHexHash(stem)) {
            return `hash:${stem.toLowerCase()}`;
        }

        // Handle compound booru filenames like "<hash>_1234" or "__character__<32hex>"
        const parts = stem.split(/[^a-f0-9]+/i).filter(Boolean);
        for (let i = parts.length - 1; i >= 0; i--) {
            if (parts[i].length >= 32 && isStrongHexHash(parts[i])) {
                return `hash:${parts[i].toLowerCase()}`;
            }
        }

        if (segments.length >= 2) {
            const parent = segments[segments.length - 2];
            if (parent.length >= 32 && isStrongHexHash(parent)) {
                return `hash:${parent.toLowerCase()}`;
            }
        }

        return null;
    }

    function normalizeHost(u) {
        const host = u.hostname.toLowerCase().replace(/^www\./, "");
        return u.port ? `${host}:${u.port}` : host;
    }

    function decodeQueryComponent(part) {
        if (!part) return "";
        const spaced = part.replace(/\+/g, " ");
        try {
            return decodeURIComponent(spaced);
        } catch {
            return spaced;
        }
    }

    function encodeQueryComponent(str) {
        return encodeURIComponent(str)
            .replace(/%20/g, "+")
            .replace(/[!~'()]/g, (ch) => "%" + ch.charCodeAt(0).toString(16).toUpperCase());
    }

    function sortedQueryString(rawSearch, filterFn) {
        if (typeof rawSearch !== "string" || !rawSearch) return "";
        const qs = rawSearch.startsWith("?") ? rawSearch.slice(1) : rawSearch;
        if (!qs) return "";

        const rawParts = qs.split("&");
        const pairs = [];
        for (let i = 0; i < rawParts.length; i++) {
            const part = rawParts[i];
            if (!part) continue;
            const eq = part.indexOf("=");
            const k = decodeQueryComponent(eq >= 0 ? part.slice(0, eq) : part);
            const v = eq >= 0 ? decodeQueryComponent(part.slice(eq + 1)) : "";
            const lk = k.toLowerCase();
            if (filterFn && !filterFn(lk, v)) continue;
            pairs.push([k, v]);
        }
        if (pairs.length === 0) return "";
        pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)));
        const encoded = new Array(pairs.length);
        for (let i = 0; i < pairs.length; i++) {
            encoded[i] = `${encodeQueryComponent(pairs[i][0])}=${encodeQueryComponent(pairs[i][1])}`;
        }
        return encoded.join("&");
    }

    function fileKey(rawUrl, baseUrl) {
        const abs = ensureAbsoluteUrl(rawUrl, baseUrl);
        if (!abs) return "";
        if (abs.startsWith("data:") || abs.startsWith("blob:")) return abs;

        const u = parseUrlSafe(abs);
        if (!u) return "";

        const host = normalizeHost(u);
        const hash = mediaHashKey(abs);
        if (hash) {
            return `${host}/${hash}`;
        }

        let pathname = u.pathname;
        if (pathname.length > 1 && pathname.endsWith("/")) {
            pathname = pathname.slice(0, -1);
        }

        // Normalize CDN rendition suffixes on the final segment
        const slashIdx = pathname.lastIndexOf("/");
        const dir = pathname.slice(0, slashIdx + 1);
        let file = pathname.slice(slashIdx + 1);
        file = file.replace(TWITTER_SUFFIX_RE, "");
        file = file.replace(PIXIV_MASTER_RE, "$1$2");

        const dotIdx = file.lastIndexOf(".");
        if (dotIdx > 0 && dotIdx < file.length - 1) {
            const rawExt = file.slice(dotIdx + 1).toLowerCase();
            const canonExt = Object.prototype.hasOwnProperty.call(EXT_CANON, rawExt)
                ? EXT_CANON[rawExt]
                : rawExt;
            file = file.slice(0, dotIdx) + "." + canonExt;
        }
        pathname = dir + file;

        const query = sortedQueryString(u.search, (lk) => {
            if (lk.startsWith("utm_")) return false;
            return !STRIP_QUERY_PARAMS.has(lk);
        });

        return query ? `${host}${pathname}?${query}` : `${host}${pathname}`;
    }

    function candidateKey(rawUrl, baseUrl) {
        const abs = ensureAbsoluteUrl(rawUrl, baseUrl);
        if (!abs) return "";
        if (abs.startsWith("data:") || abs.startsWith("blob:")) return abs;

        const u = parseUrlSafe(abs);
        if (!u) return "";

        const host = u.hostname.toLowerCase() + (u.port ? `:${u.port}` : "");
        const query = sortedQueryString(u.search, null);
        return `${u.protocol}//${host}${u.pathname}${query ? "?" + query : ""}`;
    }

    function isDirectMediaUrl(rawUrl, baseUrl) {
        const abs = ensureAbsoluteUrl(rawUrl, baseUrl);
        if (!abs) return false;
        if (abs.startsWith("data:")) {
            return /^data:(?:image|video|audio)\//i.test(abs);
        }
        if (abs.startsWith("blob:")) return true;

        const u = parseUrlSafe(abs);
        if (!u) return false;
        const last = u.pathname.slice(u.pathname.lastIndexOf("/") + 1).replace(TWITTER_SUFFIX_RE, "");
        const dotIdx = last.lastIndexOf(".");
        if (dotIdx <= 0 || dotIdx === last.length - 1) return false;
        const ext = last.slice(dotIdx + 1).toLowerCase();
        return DIRECT_MEDIA_EXTS.has(ext);
    }

    function classifyUrlQuality(rawUrl, baseUrl) {
        const abs = ensureAbsoluteUrl(rawUrl, baseUrl);
        if (!abs) return "unknown";
        if (abs.startsWith("data:") || abs.startsWith("blob:")) return "unknown";

        const u = parseUrlSafe(abs);
        if (!u) return "unknown";

        const nameParam = (u.searchParams.get("name") || "").toLowerCase();
        if (nameParam === "orig" || nameParam === "4096x4096" || nameParam === "large") return "high";
        if (nameParam === "small" || nameParam === "thumb" || nameParam === "tiny") return "low";
        if (nameParam === "medium") return "medium";

        if (/:orig$/i.test(u.pathname) || /:large$/i.test(u.pathname)) return "high";
        if (/:(?:small|thumb)$/i.test(u.pathname)) return "low";

        const target = u.pathname + (u.search || "");
        if (LOW_QUALITY_RE.test(target)) return "low";
        if (HIGH_QUALITY_RE.test(target)) return "high";
        if (MEDIUM_QUALITY_RE.test(target)) return "medium";
        return "unknown";
    }

    function sameGallery(urlA, urlB) {
        const a = parseUrlSafe(urlA);
        const b = parseUrlSafe(urlB);
        if (!a || !b) return false;
        if ((a.protocol !== "http:" && a.protocol !== "https:") ||
            (b.protocol !== "http:" && b.protocol !== "https:")) {
            return false;
        }
        if (a.origin.toLowerCase() !== b.origin.toLowerCase()) return false;

        // A gallery can rewrite ?page=2 as /page/2, or add tracking
        // parameters. Preserve identifiers, path case and the origin boundary.
        const path = u => u.pathname.replace(/\/+$/, "").replace(/\/(?:page|p)\/\d+$/i, "")
            .replace(/%[0-9a-f]{2}/gi, code => {
                const c = String.fromCharCode(parseInt(code.slice(1), 16));
                return /[a-z0-9._~-]/i.test(c) ? c : code.toUpperCase();
            });
        const query = u => sortedQueryString(u.search, k =>
            !PAGINATION_PARAMS.has(k) && !k.startsWith("utm_") && k !== "fbclid" && k !== "gclid");
        return path(a) === path(b) && query(a) === query(b);
    }

    md.keys = Object.freeze({
        ensureAbsoluteUrl,
        mediaHashKey,
        fileKey,
        candidateKey,
        isDirectMediaUrl,
        classifyUrlQuality,
        sameGallery,
    });
})(globalThis);
