"use strict";

(function (root) {
    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const lib = baim.lib && typeof baim.lib === "object" ? baim.lib : (baim.lib = {});

    const ILLEGAL_CHARS_RE = /[\\/:*?"<>|\x00-\x1f\x7f]/g;
    const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;
    const SHORT_EXT_RE = /^\.[a-z0-9]{1,10}$/i;
    const TOKEN_RE = /\{([A-Za-z_]+)\}/g;
    const MAX_SEGMENT_BYTES = 255;

    const KNOWN_EXTENSIONS = new Set([
        "jpg", "jpeg", "jpe", "jfif", "png", "apng", "gif", "webp", "avif",
        "bmp", "ico", "cur", "svg", "tif", "tiff", "heic", "heif", "jxl", "jp2", "psd",
        "mp4", "m4v", "m4a", "m4b", "m4p", "m4r", "webm", "mkv", "mka", "mov",
        "avi", "flv", "f4v", "wmv", "mpg", "mpeg", "ts", "3gp",
        "ogv", "ogg", "oga", "opus", "mp3", "wav", "flac", "aac", "mpd", "m3u8",
        "pdf", "zip", "rar", "7z", "gz", "tar",
    ]);

    const MIME_TO_EXT = Object.freeze({
        "image/jpeg": "jpg",
        "image/jpg": "jpg",
        "image/pjpeg": "jpg",
        "image/png": "png",
        "image/apng": "apng",
        "image/gif": "gif",
        "image/webp": "webp",
        "image/avif": "avif",
        "image/svg+xml": "svg",
        "image/bmp": "bmp",
        "image/x-ms-bmp": "bmp",
        "image/x-icon": "ico",
        "image/vnd.microsoft.icon": "ico",
        "image/tiff": "tiff",
        "image/heic": "heic",
        "image/heif": "heif",
        "image/jxl": "jxl",
        "video/mp4": "mp4",
        "video/webm": "webm",
        "video/ogg": "ogv",
        "video/quicktime": "mov",
        "video/x-matroska": "mkv",
        "video/x-m4v": "m4v",
        "video/x-flv": "flv",
        "video/mpeg": "mpeg",
        "video/mp2t": "ts",
        "video/3gpp": "3gp",
        "video/x-msvideo": "avi",
        "application/vnd.apple.mpegurl": "m3u8",
        "application/x-mpegurl": "m3u8",
        "application/dash+xml": "mpd",
        "audio/mpeg": "mp3",
        "audio/mp3": "mp3",
        "audio/ogg": "ogg",
        "audio/opus": "opus",
        "audio/webm": "webm",
        "audio/wav": "wav",
        "audio/x-wav": "wav",
        "audio/flac": "flac",
        "audio/x-flac": "flac",
        "audio/aac": "aac",
        "audio/mp4": "m4a",
        "audio/x-m4a": "m4a",
        "audio/x-matroska": "mka",
    });

    const KNOWN_TOKENS = new Set([
        "name", "ext", "index", "album",
        "page_host", "link_host", "file_host",
        "Y", "M", "D", "h", "m", "s", "title",
        "caption", "total",
    ]);
    // N21: a caption can be a whole paragraph; keep {caption} to a readable stem.
    const CAPTION_TOKEN_CHARS = 120;

    function codePointBytes(cp) {
        if (cp <= 0x7f) return 1;
        if (cp <= 0x7ff) return 2;
        if (cp <= 0xffff) return 3;
        return 4;
    }

    function utf8ByteLength(str) {
        let bytes = 0;
        for (let i = 0; i < str.length; ) {
            const cp = str.codePointAt(i);
            bytes += codePointBytes(cp);
            i += cp > 0xffff ? 2 : 1;
        }
        return bytes;
    }

    function truncateUtf8(str, maxBytes) {
        if (maxBytes <= 0) return "";
        let bytes = 0;
        let end = 0;
        for (let i = 0; i < str.length; ) {
            const cp = str.codePointAt(i);
            const len = codePointBytes(cp);
            if (bytes + len > maxBytes) break;
            bytes += len;
            i += cp > 0xffff ? 2 : 1;
            end = i;
        }
        return str.slice(0, end);
    }

    function sanitizeSegment(s) {
        if (s === null || s === undefined) return "";
        let out = String(s).replace(ILLEGAL_CHARS_RE, "");
        out = out.replace(/[. ]+$/, "");

        if (!out || out === "." || out === "..") {
            return "";
        }

        if (WINDOWS_RESERVED_RE.test(out)) {
            out = "_" + out;
        }

        if (utf8ByteLength(out) > MAX_SEGMENT_BYTES) {
            const dot = out.lastIndexOf(".");
            const ext = dot > 0 ? out.slice(dot) : "";
            const extBytes = ext ? utf8ByteLength(ext) : 0;

            if (ext && SHORT_EXT_RE.test(ext) && extBytes <= 16 && extBytes < MAX_SEGMENT_BYTES) {
                const stem = truncateUtf8(out.slice(0, dot), MAX_SEGMENT_BYTES - extBytes).replace(/[. ]+$/, "");
                if (stem && stem !== "." && stem !== "..") {
                    out = stem + ext;
                } else {
                    out = truncateUtf8(out, MAX_SEGMENT_BYTES).replace(/[. ]+$/, "");
                }
            } else {
                out = truncateUtf8(out, MAX_SEGMENT_BYTES).replace(/[. ]+$/, "");
            }
        }

        if (!out || out === "." || out === "..") {
            return "";
        }
        if (WINDOWS_RESERVED_RE.test(out)) {
            out = truncateUtf8("_" + out, MAX_SEGMENT_BYTES).replace(/[. ]+$/, "");
        }
        return out;
    }

    function pad2(val) {
        return String(val).padStart(2, "0");
    }

    function formatDatePart(explicitVal, fallbackNum, pad) {
        if (explicitVal !== undefined && explicitVal !== null && explicitVal !== "") {
            if (typeof explicitVal === "number" && Number.isFinite(explicitVal)) {
                return pad ? pad2(explicitVal) : String(explicitVal);
            }
            return String(explicitVal);
        }
        return pad ? pad2(fallbackNum) : String(fallbackNum);
    }

    function resolveDate(ctx) {
        if (ctx && ctx.date !== undefined && ctx.date !== null) {
            const isDateObj = Object.prototype.toString.call(ctx.date) === "[object Date]";
            const d = isDateObj ? new Date(ctx.date.getTime()) : new Date(ctx.date);
            if (!Number.isNaN(d.getTime())) return d;
        }
        return new Date();
    }

    function buildTokenValues(ctx) {
        const c = ctx && typeof ctx === "object" ? ctx : {};
        const d = resolveDate(c);

        const rawExt = c.ext !== undefined && c.ext !== null ? String(c.ext).trim().replace(/^\.+/, "") : "";
        return {
            name: c.name !== undefined && c.name !== null ? String(c.name) : "",
            ext: rawExt,
            index: c.index !== undefined && c.index !== null ? String(c.index) : "",
            album: c.album !== undefined && c.album !== null ? String(c.album) : "",
            caption: c.caption !== undefined && c.caption !== null
                ? Array.from(String(c.caption).replace(/\s+/g, " ").trim()).slice(0, CAPTION_TOKEN_CHARS).join("").trim()
                : "",
            total: c.total !== undefined && c.total !== null ? String(c.total) : "",
            page_host: c.page_host !== undefined && c.page_host !== null
                ? String(c.page_host)
                : (c.pageHost !== undefined && c.pageHost !== null ? String(c.pageHost) : ""),
            link_host: c.link_host !== undefined && c.link_host !== null
                ? String(c.link_host)
                : (c.linkHost !== undefined && c.linkHost !== null ? String(c.linkHost) : ""),
            file_host: c.file_host !== undefined && c.file_host !== null
                ? String(c.file_host)
                : (c.fileHost !== undefined && c.fileHost !== null ? String(c.fileHost) : ""),
            Y: formatDatePart(c.Y, d.getFullYear(), false),
            M: formatDatePart(c.M, d.getMonth() + 1, true),
            D: formatDatePart(c.D, d.getDate(), true),
            h: formatDatePart(c.h, d.getHours(), true),
            m: formatDatePart(c.m, d.getMinutes(), true),
            s: formatDatePart(c.s, d.getSeconds(), true),
            title: c.title !== undefined && c.title !== null ? String(c.title) : "",
        };
    }

    function expand(template, ctx) {
        if (typeof template !== "string" || !template) return "";
        const values = buildTokenValues(ctx);
        const rawSegments = template.split("/");
        const safeSegments = [];

        for (let i = 0; i < rawSegments.length; i++) {
            const expanded = rawSegments[i].replace(TOKEN_RE, (match, key) => {
                if (!KNOWN_TOKENS.has(key)) return match;
                return values[key];
            });
            const clean = sanitizeSegment(expanded);
            if (clean) {
                safeSegments.push(clean);
            }
        }

        return safeSegments.join("/");
    }

    function withExtension(name, ext) {
        if (typeof name !== "string" || !name) return "";
        if (typeof ext !== "string") return name;
        const cleanExt = ext.trim().replace(/^\.+/, "").toLowerCase();
        if (!cleanExt) return name;

        const lastSlash = name.lastIndexOf("/");
        const lastSeg = lastSlash >= 0 ? name.slice(lastSlash + 1) : name;
        const dot = lastSeg.lastIndexOf(".");
        if (dot > 0 && dot < lastSeg.length - 1) {
            const existing = lastSeg.slice(dot + 1).toLowerCase();
            if (existing === cleanExt || KNOWN_EXTENSIONS.has(existing)) {
                return name;
            }
        }

        const base = name.replace(/\.+$/, "");
        if (!base) return name;
        return `${base}.${cleanExt}`;
    }

    function extFromMime(mime) {
        if (typeof mime !== "string" || !mime) return "";
        const semi = mime.indexOf(";");
        const normalized = (semi >= 0 ? mime.slice(0, semi) : mime).trim().toLowerCase();
        return MIME_TO_EXT[normalized] || "";
    }

    lib.filename = Object.freeze({
        sanitizeSegment,
        expand,
        withExtension,
        extFromMime,
    });
})(globalThis);
