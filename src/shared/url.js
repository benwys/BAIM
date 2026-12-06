"use strict";

(function (root) {
    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const lib = baim.lib && typeof baim.lib === "object" ? baim.lib : (baim.lib = {});

    const SPECIAL_PORTS = Object.freeze({
        "http:": "80",
        "https:": "443",
        "ws:": "80",
        "wss:": "443",
        "ftp:": "21",
    });

    const ORIGIN_SCHEMES = new Set(["http:", "https:", "ws:", "wss:", "ftp:"]);
    const PATH_EXT_SCHEMES = new Set(["http:", "https:", "ftp:", "file:"]);

    const VIDEO_EXTS = new Set([
        "m4a", "m4b", "m4p", "m4r", "m4v",
        "mp3", "mp4", "oga", "ogg", "ogv",
        "flac", "webm", "mov", "mka", "mkv",
        "f4v", "mpd", "m3u8",
    ]);

    const VIDEO_PATH_RE = /^[^?#]+\.(?:m(?:4[abprv]|p[34])|og[agv]|flac|webm|mov|mk[av]|f4v|mpd|m3u8)(?:$|[?#])/i;
    const VIDEO_HASH_RE = /#(mp[34]|og[gv]|webm|video)$/i;

    function resolveDotSegments(path) {
        const hadTrailingSlash = path.endsWith("/") || path.endsWith("/.") || path.endsWith("/..");
        const parts = path.split("/");
        const out = [];
        for (let i = 0; i < parts.length; i++) {
            const seg = parts[i];
            if (!seg || seg === ".") continue;
            if (seg === "..") {
                out.pop();
            } else {
                out.push(seg);
            }
        }
        let result = "/" + out.join("/");
        if (hadTrailingSlash && result !== "/") {
            result += "/";
        }
        return result;
    }

    function parseFallback(str, base) {
        let input = str.trim();
        if (!input) return null;

        let baseObj = null;
        if (base !== undefined && base !== null && base !== "") {
            baseObj = typeof base === "string"
                ? parseFallback(base)
                : (typeof base === "object" && typeof base.href === "string" ? parseFallback(base.href) : null);
            if (!baseObj) return null;
        }

        const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):(.*)$/.exec(input);
        let protocol;
        let rest;

        if (schemeMatch) {
            protocol = schemeMatch[1].toLowerCase() + ":";
            rest = schemeMatch[2];
        } else if (baseObj) {
            if (input.startsWith("//")) {
                protocol = baseObj.protocol;
                rest = input;
            } else if (input.startsWith("#")) {
                return buildFallbackUrl(
                    baseObj.protocol, baseObj.username, baseObj.password,
                    baseObj.hostname, baseObj.port, baseObj.pathname, baseObj.search, input
                );
            } else if (input.startsWith("?")) {
                const hIdx = input.indexOf("#");
                const search = hIdx >= 0 ? input.slice(0, hIdx) : input;
                const hash = hIdx >= 0 ? input.slice(hIdx) : "";
                return buildFallbackUrl(
                    baseObj.protocol, baseObj.username, baseObj.password,
                    baseObj.hostname, baseObj.port, baseObj.pathname, search, hash
                );
            } else {
                const qhMatch = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(input);
                const relPath = qhMatch[1] || "";
                const search = qhMatch[2] || "";
                const hash = qhMatch[3] || "";
                let pathname;
                if (relPath.startsWith("/")) {
                    pathname = resolveDotSegments(relPath);
                } else {
                    const baseDir = baseObj.pathname.slice(0, baseObj.pathname.lastIndexOf("/") + 1);
                    pathname = resolveDotSegments(baseDir + relPath);
                }
                return buildFallbackUrl(
                    baseObj.protocol, baseObj.username, baseObj.password,
                    baseObj.hostname, baseObj.port, pathname, search, hash
                );
            }
        } else {
            return null;
        }

        if (!rest.startsWith("//")) {
            if (ORIGIN_SCHEMES.has(protocol)) return null;
            const qhMatch = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(rest);
            return buildFallbackUrl(protocol, "", "", "", "", qhMatch[1] || "", qhMatch[2] || "", qhMatch[3] || "");
        }

        const afterSlashes = rest.slice(2);
        const authEnd = afterSlashes.search(/[/?#]/);
        const authority = authEnd >= 0 ? afterSlashes.slice(0, authEnd) : afterSlashes;
        const tail = authEnd >= 0 ? afterSlashes.slice(authEnd) : "";

        let userinfo = "";
        let hostport = authority;
        const atIdx = authority.lastIndexOf("@");
        if (atIdx >= 0) {
            userinfo = authority.slice(0, atIdx);
            hostport = authority.slice(atIdx + 1);
        }

        let username = "";
        let password = "";
        if (userinfo) {
            const cIdx = userinfo.indexOf(":");
            if (cIdx >= 0) {
                username = userinfo.slice(0, cIdx);
                password = userinfo.slice(cIdx + 1);
            } else {
                username = userinfo;
            }
        }

        let hostname = "";
        let port = "";
        if (hostport.startsWith("[")) {
            const closeIdx = hostport.indexOf("]");
            if (closeIdx < 0) return null;
            hostname = hostport.slice(0, closeIdx + 1).toLowerCase();
            const portPart = hostport.slice(closeIdx + 1);
            if (portPart) {
                if (!/^:\d*$/.test(portPart)) return null;
                port = portPart.slice(1);
            }
        } else {
            const colonIdx = hostport.lastIndexOf(":");
            if (colonIdx >= 0) {
                hostname = hostport.slice(0, colonIdx).toLowerCase();
                port = hostport.slice(colonIdx + 1);
                if (port && !/^\d+$/.test(port)) return null;
            } else {
                hostname = hostport.toLowerCase();
            }
        }

        if (port) {
            const portNum = Number(port);
            if (!Number.isInteger(portNum) || portNum < 0 || portNum > 65535) return null;
            port = String(portNum);
            if (SPECIAL_PORTS[protocol] === port) port = "";
        }

        if (ORIGIN_SCHEMES.has(protocol) && !hostname) return null;
        if (/[\s/?#<>\\^`{|}]/.test(hostname)) return null;

        const qhMatch = /^([^?#]*)(\?[^#]*)?(#.*)?$/.exec(tail);
        const rawPath = qhMatch[1] || "/";
        const pathname = resolveDotSegments(rawPath.startsWith("/") ? rawPath : "/" + rawPath);
        const search = qhMatch[2] || "";
        const hash = qhMatch[3] || "";

        return buildFallbackUrl(protocol, username, password, hostname, port, pathname, search, hash);
    }

    function buildFallbackUrl(protocol, username, password, hostname, port, pathname, search, hash) {
        const host = port ? `${hostname}:${port}` : hostname;
        const origin = ORIGIN_SCHEMES.has(protocol) && hostname ? `${protocol}//${host}` : "null";
        const auth = username || password ? `${username}${password ? ":" + password : ""}@` : "";
        const hasAuthority = ORIGIN_SCHEMES.has(protocol) || protocol === "file:" || Boolean(hostname);
        const href = hasAuthority
            ? `${protocol}//${auth}${host}${pathname}${search}${hash}`
            : `${protocol}${pathname}${search}${hash}`;

        return {
            href,
            origin,
            protocol,
            username,
            password,
            host,
            hostname,
            port,
            pathname,
            search,
            hash,
            toString() {
                return href;
            },
        };
    }

    function parse(str, base) {
        if (typeof str !== "string" || !str.trim()) return null;
        const NativeURL = root.URL;
        if (typeof NativeURL === "function") {
            try {
                if (base !== undefined && base !== null && base !== "") {
                    return new NativeURL(str, base);
                }
                return new NativeURL(str);
            } catch {
                return null;
            }
        }
        return parseFallback(str, base);
    }

    function host(str) {
        const u = parse(str);
        return u && u.hostname ? u.hostname.toLowerCase() : "";
    }

    function extractExtFromPath(pathname) {
        if (!pathname) return "";
        const lastSlash = pathname.lastIndexOf("/");
        const segment = lastSlash >= 0 ? pathname.slice(lastSlash + 1) : pathname;
        if (!segment) return "";
        const dot = segment.lastIndexOf(".");
        if (dot <= 0 || dot === segment.length - 1) return "";
        const ext = segment.slice(dot + 1).toLowerCase();
        if (!/^[a-z0-9]{1,10}$/.test(ext) || !/[a-z]/.test(ext)) return "";
        return ext;
    }

    function extension(str) {
        if (typeof str !== "string") return "";
        const trimmed = str.trim();
        if (!trimmed) return "";

        let u = parse(trimmed);
        if (!u) {
            if (trimmed.startsWith("//")) {
                u = parse("https:" + trimmed);
            } else if (trimmed.startsWith("/")) {
                u = parse(trimmed, "https://invalid.local");
            } else {
                return "";
            }
        }
        if (!u || !PATH_EXT_SCHEMES.has(u.protocol)) return "";
        return extractExtFromPath(u.pathname);
    }

    function isVideoUrl(str) {
        if (typeof str !== "string" || !str) return false;
        if (VIDEO_HASH_RE.test(str)) return true;

        const u = parse(str);
        if (u) {
            if (!PATH_EXT_SCHEMES.has(u.protocol)) return false;
            return VIDEO_EXTS.has(extractExtFromPath(u.pathname));
        }
        return VIDEO_PATH_RE.test(str);
    }

    function isHttpUrl(str) {
        const u = parse(str);
        return Boolean(u && (u.protocol === "http:" || u.protocol === "https:"));
    }

    function normalize(str, base) {
        const u = parse(str, base);
        return u ? u.href : null;
    }

    lib.url = Object.freeze({
        parse,
        host,
        extension,
        isVideoUrl,
        isHttpUrl,
        normalize,
    });
})(globalThis);
