"use strict";

(function (root) {
    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const lib = baim.lib && typeof baim.lib === "object" ? baim.lib : (baim.lib = {});

    const VALID_OPS = new Set(["!", "!!", "~", "~~", ";"]);
    const DEFAULT_PORTS = Object.freeze({
        "http:": "80",
        "https:": "443",
        "ws:": "80",
        "wss:": "443",
        "ftp:": "21",
    });

    function effectivePort(protocol, port) {
        if (port) return String(port);
        return DEFAULT_PORTS[protocol] || "";
    }

    function parseUrlFallback(str) {
        const input = str.trim();
        if (!input) return null;
        const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\/([^/?#]*)([^?#]*)(\?[^#]*)?(?:#.*)?$/.exec(input);
        if (!m) return null;
        const protocol = m[1].toLowerCase() + ":";
        let authority = m[2];
        const atIdx = authority.lastIndexOf("@");
        if (atIdx >= 0) authority = authority.slice(atIdx + 1);

        let hostname = "";
        let port = "";
        if (authority.startsWith("[")) {
            const closeIdx = authority.indexOf("]");
            if (closeIdx < 0) return null;
            hostname = authority.slice(0, closeIdx + 1).toLowerCase();
            const rest = authority.slice(closeIdx + 1);
            if (rest) {
                if (!/^:\d+$/.test(rest)) return null;
                port = String(Number(rest.slice(1)));
            }
        } else {
            const colonIdx = authority.lastIndexOf(":");
            if (colonIdx >= 0) {
                hostname = authority.slice(0, colonIdx).toLowerCase();
                const portStr = authority.slice(colonIdx + 1);
                if (portStr && !/^\d+$/.test(portStr)) return null;
                port = portStr ? String(Number(portStr)) : "";
            } else {
                hostname = authority.toLowerCase();
            }
        }
        if (port) {
            const p = Number(port);
            if (!Number.isInteger(p) || p < 0 || p > 65535) return null;
            if (DEFAULT_PORTS[protocol] === port) port = "";
        }
        if (protocol !== "file:" && (!hostname || /[\s/?#<>\\^`{|}]/.test(hostname))) return null;

        const host = port ? `${hostname}:${port}` : hostname;
        const origin = (protocol === "http:" || protocol === "https:" || protocol === "ws:" || protocol === "wss:" || protocol === "ftp:") && hostname
            ? `${protocol}//${host}`
            : "null";
        const pathname = m[3] ? (m[3].startsWith("/") ? m[3] : "/" + m[3]) : "/";
        const search = m[4] || "";
        return { protocol, hostname, host, port, origin, pathname, search };
    }

    function parseUrl(str) {
        if (typeof str !== "string" || !str.trim()) return null;
        if (lib.url && typeof lib.url.parse === "function") {
            return lib.url.parse(str);
        }
        if (typeof root.URL === "function") {
            try {
                return new root.URL(str);
            } catch {
                return null;
            }
        }
        return parseUrlFallback(str);
    }

    function makeError(index, rule, message) {
        return {
            index,
            rule,
            message,
            toString() {
                return message;
            },
        };
    }

    function matchPath(u, rulePath, ruleSearch) {
        const pathname = u.pathname || "/";
        if (ruleSearch) {
            return (pathname + (u.search || "")).startsWith(rulePath + ruleSearch);
        }
        return pathname.startsWith(rulePath);
    }

    function hostMatches(targetHost, ruleHost) {
        return targetHost === ruleHost || targetHost.endsWith("." + ruleHost);
    }

    function compile(rules) {
        const matchers = [];
        const errors = [];
        if (!Array.isArray(rules)) {
            return { matchers, errors };
        }

        for (let i = 0; i < rules.length; i++) {
            const rule = rules[i];
            if (!rule || typeof rule !== "object") {
                errors.push(makeError(i, rule, "Grant rule must be an object"));
                continue;
            }
            const op = rule.op;
            if (typeof op !== "string" || !VALID_OPS.has(op)) {
                errors.push(makeError(i, rule, `Invalid grant operator: ${String(op)}`));
                continue;
            }
            if (op === ";") {
                continue;
            }

            if (typeof rule.url !== "string") {
                errors.push(makeError(i, rule, "Grant pattern must be a string"));
                continue;
            }

            const action = op[0] === "!" ? "block" : "allow";

            if (op.length === 2) {
                if (!rule.url) {
                    errors.push(makeError(i, rule, "Empty regex pattern"));
                    continue;
                }
                let regex;
                try {
                    regex = new RegExp(rule.url, "i");
                } catch (err) {
                    errors.push(makeError(i, rule, `Invalid regex: ${err && err.message ? err.message : String(err)}`));
                    continue;
                }
                matchers.push({ op, action, kind: "regex", regex, raw: rule.url });
                continue;
            }

            const trimmed = rule.url.trim();
            if (!trimmed) {
                errors.push(makeError(i, rule, "Empty grant pattern"));
                continue;
            }

            if (trimmed === "*") {
                matchers.push({ op, action, kind: "wildcard", raw: "*" });
                continue;
            }

            if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) {
                const u = parseUrl(trimmed);
                if (!u) {
                    errors.push(makeError(i, rule, `Invalid URL grant pattern: ${trimmed}`));
                    continue;
                }
                if (u.protocol === "file:") {
                    matchers.push({
                        op,
                        action,
                        kind: "file",
                        path: u.pathname || "/",
                        search: u.search || "",
                        raw: trimmed,
                    });
                    continue;
                }
                if (!u.hostname) {
                    errors.push(makeError(i, rule, `Missing host in grant pattern: ${trimmed}`));
                    continue;
                }
                matchers.push({
                    op,
                    action,
                    kind: "origin",
                    scheme: u.protocol,
                    host: u.hostname.toLowerCase(),
                    port: effectivePort(u.protocol, u.port),
                    path: u.pathname || "/",
                    search: u.search || "",
                    raw: trimmed,
                });
                continue;
            }

            const hostForm = trimmed.startsWith("//") ? trimmed.slice(2) : trimmed;
            if (!hostForm || hostForm.startsWith("/")) {
                errors.push(makeError(i, rule, `Grant pattern must start with a host: ${trimmed}`));
                continue;
            }

            const auth = hostForm.split(/[/?#]/, 1)[0];
            if (!auth || /\s/.test(auth) || auth.includes("@")) {
                errors.push(makeError(i, rule, `Invalid host in grant pattern: ${trimmed}`));
                continue;
            }

            const explicitPortMatch = auth.startsWith("[")
                ? /\]:(\d+)$/.exec(auth)
                : /:(\d+)$/.exec(auth);

            const u = parseUrl("http://" + hostForm);
            if (!u || !u.hostname) {
                errors.push(makeError(i, rule, `Invalid host-form grant pattern: ${trimmed}`));
                continue;
            }

            matchers.push({
                op,
                action,
                kind: "host",
                host: u.hostname.toLowerCase(),
                port: explicitPortMatch ? String(Number(explicitPortMatch[1])) : null,
                path: u.pathname || "/",
                search: u.search || "",
                raw: trimmed,
            });
        }

        return { matchers, errors };
    }

    function evaluate(compiled, url) {
        if (!compiled || !Array.isArray(compiled.matchers) || typeof url !== "string" || !url) {
            return "none";
        }

        let parsed;
        let parsedInit = false;
        function getParsed() {
            if (!parsedInit) {
                parsed = parseUrl(url);
                parsedInit = true;
            }
            return parsed;
        }

        let result = "none";
        const matchers = compiled.matchers;
        for (let i = 0; i < matchers.length; i++) {
            const m = matchers[i];
            let matched = false;
            if (m.kind === "wildcard") {
                matched = true;
            } else if (m.kind === "regex") {
                matched = m.regex.test(url);
            } else if (m.kind === "file") {
                const u = getParsed();
                matched = Boolean(u && u.protocol === "file:" && matchPath(u, m.path, m.search));
            } else if (m.kind === "origin") {
                const u = getParsed();
                matched = Boolean(
                    u &&
                    u.protocol === m.scheme &&
                    u.hostname &&
                    u.hostname.toLowerCase() === m.host &&
                    effectivePort(u.protocol, u.port) === m.port &&
                    matchPath(u, m.path, m.search)
                );
            } else if (m.kind === "host") {
                const u = getParsed();
                matched = Boolean(
                    u &&
                    u.hostname &&
                    hostMatches(u.hostname.toLowerCase(), m.host) &&
                    (m.port === null || effectivePort(u.protocol, u.port) === m.port) &&
                    matchPath(u, m.path, m.search)
                );
            }
            if (matched) {
                result = m.action;
            }
        }

        return result;
    }

    function cloneRules(rules) {
        if (!Array.isArray(rules)) return [];
        const out = [];
        for (let i = 0; i < rules.length; i++) {
            const r = rules[i];
            out.push(r && typeof r === "object" ? Object.assign({}, r) : r);
        }
        return out;
    }

    function toggleOriginRule(rules, url) {
        const list = cloneRules(rules);
        const u = parseUrl(url);
        if (!u || !u.hostname || !u.origin || u.origin === "null") {
            return list;
        }

        const originSlash = u.origin + "/";
        const targets = new Set([
            originSlash.toLowerCase(),
            u.origin.toLowerCase(),
            u.host.toLowerCase() + "/",
            u.host.toLowerCase(),
        ]);

        function isTargetRule(rule, op) {
            return Boolean(
                rule &&
                rule.op === op &&
                typeof rule.url === "string" &&
                targets.has(rule.url.trim().toLowerCase())
            );
        }

        const state = evaluate(compile(list), url);
        if (state === "block") {
            const next = list.filter((r) => !isTargetRule(r, "!"));
            if (evaluate(compile(next), url) === "block") {
                next.push({ op: "~", url: originSlash });
            }
            return next;
        }

        const next = list.filter((r) => !isTargetRule(r, "~"));
        if (evaluate(compile(next), url) !== "block") {
            next.push({ op: "!", url: originSlash });
        }
        return next;
    }

    lib.grants = Object.freeze({
        compile,
        evaluate,
        toggleOriginRule,
    });
})(globalThis);
