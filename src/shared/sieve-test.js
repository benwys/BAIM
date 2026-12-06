"use strict";

(function (root) {
    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const lib = baim.lib && typeof baim.lib === "object" ? baim.lib : (baim.lib = {});

    const RGX_HTTPS = /^https?:\/\/(?:www\.)?/i;

    function isPlainObject(val) {
        if (val === null || typeof val !== "object") return false;
        if (Object.prototype.toString.call(val) !== "[object Object]") return false;
        const proto = Object.getPrototypeOf(val);
        return proto === null || Object.getPrototypeOf(proto) === null;
    }

    function isDateSentinel(rule) {
        return Boolean(isPlainObject(rule) && rule.link === "^sieve_date$");
    }

    function httpPrepend(url, preDomain, pageProtocol) {
        let out = url;
        if (preDomain) {
            out = out.replace(/^(?!#?(?:https?:|\/\/|data:)|$)(#?)/, "$1" + preDomain);
        }
        if (out[1] === "/") {
            if (out[0] === "/") {
                out = pageProtocol + out;
            } else if (out[0] === "#" && out[2] === "/") {
                out = "#" + pageProtocol + out.slice(1);
            }
        }
        return out;
    }

    function applyRegexSubst(rule, addr, preDomain, pageProtocol, regex, template, field) {
        let r = template ? addr.replace(regex, template) : addr;
        const dc = typeof rule.dc === "number" ? rule.dc : 0;
        if (dc && ((field === "link" && dc !== 2) || (field === "img" && dc > 1))) {
            try {
                r = decodeURIComponent(decodeURIComponent(r));
            } catch {
                // Keep undecoded string if percent-encoding is malformed
            }
        }
        if (template && template[0] === "#" && r[0] !== "#") {
            r = "#" + r.replace("#", "");
        }
        r = httpPrepend(r, preDomain, pageProtocol);

        const firstHash = r.indexOf("#", 1);
        const secondHash = firstHash > 1 ? r.indexOf("#", firstHash + 1) : -1;
        if (firstHash > 1 && secondHash > 1) {
            const block = r.slice(firstHash, secondHash + 1);
            const variants = block.slice(1, -1).split(/ |%20/);
            let base = r.split(block).join("#");
            let lead = "";
            if (base[0] === "#") {
                base = base.slice(1);
                lead = "#";
            }
            const out = [];
            for (let i = 0; i < variants.length; i++) {
                out.push(lead + base.replace("#", variants[i]));
            }
            return out;
        }
        return [r];
    }

    function compilePattern(pattern, caseInsensitive) {
        if (typeof pattern !== "string" || !pattern) return null;
        try {
            return new RegExp(pattern, caseInsensitive ? "i" : "");
        } catch {
            return null;
        }
    }

    function match(sieve, url, opts) {
        if (!isPlainObject(sieve) || typeof url !== "string") return [];
        const rawUrl = url.trim();
        if (!rawUrl) return [];

        const includeDisabled = Boolean(opts && opts.includeDisabled);
        const addr = rawUrl.replace(RGX_HTTPS, "");
        const preDomain = rawUrl.slice(0, rawUrl.length - addr.length);
        const protoMatch = /^https?:/i.exec(rawUrl);
        const pageProtocol = protoMatch ? protoMatch[0].toLowerCase() : "https:";

        const matches = [];
        const names = Object.keys(sieve);

        for (let i = 0; i < names.length; i++) {
            const name = names[i];
            const rule = sieve[name];
            if (!isPlainObject(rule) || isDateSentinel(rule)) continue;
            if (rule.off && !includeDisabled) continue;

            const hasLink = typeof rule.link === "string" && rule.link !== "";
            const hasImg = typeof rule.img === "string" && rule.img !== "";
            const hasTo = typeof rule.to === "string" && rule.to !== "";
            const hasRes = typeof rule.res === "string" && rule.res !== "";
            const hasUrl = typeof rule.url === "string" && rule.url !== "";

            // Match cacheSieve inert-rule filter
            if ((!hasLink && !hasImg) || (!hasLink && hasImg && !hasTo && !hasRes)) continue;

            const ci = typeof rule.ci === "number" ? rule.ci : 0;
            let field = null;
            let regex = null;
            let execMatch = null;

            if (hasLink) {
                const re = compilePattern(rule.link, Boolean(ci & 1));
                if (re) {
                    const m = re.exec(addr);
                    if (m) {
                        field = "link";
                        regex = re;
                        execMatch = m;
                    }
                }
            }
            if (!execMatch && hasImg) {
                const re = compilePattern(rule.img, Boolean(ci & 2));
                if (re) {
                    const m = re.exec(addr);
                    if (m) {
                        field = "img";
                        regex = re;
                        execMatch = m;
                    }
                }
            }
            if (!execMatch) continue;

            const groups = execMatch.slice(1).map((g) => (g === undefined ? "" : g));
            const isJsUrl = hasUrl && /^:\s*\S/.test(rule.url);
            const isJsTo = hasTo && /^:\n\s*\S/.test(rule.to);
            const isJsRes = hasRes && /^:\n/.test(rule.res);

            const usesRes = (field === "link" && hasRes) || (field === "img" && !hasTo && hasRes && hasUrl);
            const jsFields = [];
            let needsPageContext = false;
            let toResult = null;
            let urlResult = null;
            let results = [];

            if (usesRes) {
                needsPageContext = true;
                if (isJsUrl) jsFields.push("url");
                if (isJsRes) jsFields.push("res");

                if (!isJsUrl) {
                    if (hasUrl) {
                        const expanded = applyRegexSubst(rule, addr, preDomain, pageProtocol, regex, rule.url, field);
                        urlResult = expanded[0] || null;
                        if (!isJsRes) results = expanded;
                    } else {
                        urlResult = rawUrl;
                        if (!isJsRes) results = [rawUrl];
                    }
                }
            } else if (isJsTo) {
                needsPageContext = true;
                jsFields.push("to");
            } else {
                needsPageContext = false;
                if (hasTo) {
                    const templates = rule.to.indexOf("\n") > 0 ? rule.to.split("\n") : [rule.to];
                    const expanded = [];
                    for (let j = 0; j < templates.length; j++) {
                        const parts = applyRegexSubst(rule, addr, preDomain, pageProtocol, regex, templates[j], field);
                        for (let k = 0; k < parts.length; k++) {
                            expanded.push(parts[k]);
                        }
                    }
                    if (expanded.length === 1 && expanded[0][0] === "#") {
                        expanded[0] = expanded[0].slice(1);
                    }
                    toResult = expanded;
                    results = expanded.slice();
                } else {
                    toResult = [rawUrl];
                    results = [rawUrl];
                }
            }

            matches.push({
                name,
                field,
                groups,
                results,
                to: toResult,
                url: urlResult,
                needsPageContext,
                jsFields,
            });
        }

        return matches;
    }

    lib.sieveTest = Object.freeze({
        match,
    });
})(globalThis);
