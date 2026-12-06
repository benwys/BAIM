"use strict";
(() => {
    const root = globalThis.BAIM ||= {};
    const lib = root.lib ||= {};
    const literalHost = /^((?:[a-z0-9-]+\\\.)+[a-z0-9-]+)(?:\/|\\\/)/i;
    const optionalSubdomains = [
        "(?:www\\.)?",
        "(www\\.)?",
        "(?:[a-z-]+\\.)?",
        "(?:[a-z0-9-]+\\.)?",
        "(?:\\w+\\.)?",
    ];

    const quantifier = /[?*+{]/;

    function keepsPrefix(remainder, enclosingGroups) {
        let depth = enclosingGroups;
        let inClass = false;
        for (let index = 0; index < remainder.length; index++) {
            const token = remainder[index];
            if (token === "\\") index++;
            else if (inClass) {
                if (token === "]") inClass = false;
            } else if (token === "[") inClass = true;
            else if (token === "(") depth++;
            else if (token === ")") {
                if (depth === enclosingGroups) {
                    if (depth === 0 || quantifier.test(remainder[index + 1] || "")) return false;
                    enclosingGroups--;
                }
                depth--;
            } else if (token === "|" && depth === enclosingGroups) return false;
        }
        return depth === 0;
    }

    function extractHost(pattern) {
        const source = typeof pattern === "string" ? pattern : pattern?.source;
        if (typeof source !== "string" || source[0] !== "^" ||
            pattern.multiline || pattern.unicode || pattern.unicodeSets) return null;

        let prefix = source.slice(1);
        let enclosingGroups = 0;
        let subdomain;
        // Captures can surround the full host prefix, but an enclosing branch or
        // quantifier can bypass it. Only accept these captures after checking the tail.
        for (;;) {
            subdomain = optionalSubdomains.find(option => prefix.startsWith(option));
            if (subdomain) {
                prefix = prefix.slice(subdomain.length);
                break;
            }
            if (prefix.startsWith("(?:")) prefix = prefix.slice(3);
            else if (prefix.startsWith("(") && !prefix.startsWith("(?")) prefix = prefix.slice(1);
            else break;
            enclosingGroups++;
        }
        if (!subdomain) {
            const protocol = ["https?:\\/\\/", "https?://"].find(option => prefix.startsWith(option));
            if (protocol) prefix = prefix.slice(protocol.length);
            subdomain = optionalSubdomains.find(option => prefix.startsWith(option));
            if (subdomain) prefix = prefix.slice(subdomain.length);
        }
        const match = literalHost.exec(prefix);
        if (!match) return null;
        const remainder = prefix.slice(match[0].length);
        if (quantifier.test(remainder[0] || "") || !keepsPrefix(remainder, enclosingGroups)) return null;
        return { name: match[1].replace(/\\\./g, ".").toLowerCase(), subdomain: !!subdomain };
    }

    function build(sieve) {
        const entries = Array.isArray(sieve) ? sieve.entries() : Object.entries(sieve || {});
        const positions = new Map();
        const exact = new Map();
        const suffix = new Map();
        const general = [];

        for (const [id, rule] of entries) {
            const patterns = [rule?.link, rule?.img].filter(Boolean);
            if (!patterns.length) continue;
            positions.set(id, positions.size);
            const domains = patterns.map(extractHost);
            if (domains.some(domain => !domain)) {
                general.push(id);
                continue;
            }
            for (const { name, subdomain } of domains) {
                const buckets = subdomain ? suffix : exact;
                let bucket = buckets.get(name);
                if (!bucket) buckets.set(name, bucket = []);
                bucket.push(id);
            }
        }

        return { positions, exact, suffix, general };
    }

    function authority(value) {
        if (typeof value !== "string") return "";
        const match = /^(?:[a-z][a-z\d+.-]*:\/\/|\/\/)?([^/?#]+)/i.exec(value);
        return match?.[1].split("@").at(-1).split(":")[0].toLowerCase() || "";
    }

    function candidates(index, { url, host } = {}) {
        const hosts = new Set([authority(url), authority(host)].filter(Boolean));
        // The matcher strips the leading www label on HTTP URLs.
        for (const name of hosts) {
            if (name.startsWith("www.")) hosts.add(name.slice(4));
        }
        if (!hosts.size) return [...index.positions.keys()];

        const selected = new Set();
        for (const name of hosts) {
            for (const id of index.exact.get(name) || []) selected.add(id);
            let domain = name;
            while (domain.includes(".")) {
                for (const id of index.suffix.get(domain) || []) selected.add(id);
                domain = domain.slice(domain.indexOf(".") + 1);
            }
        }
        const result = index.general.slice();
        // Host buckets are small. Insert their entries into the already ordered
        // catch-all list instead of sorting or deduplicating that list on every hover.
        for (const id of selected) {
            const position = index.positions.get(id);
            let start = 0;
            let end = result.length;
            while (start < end) {
                const middle = (start + end) >>> 1;
                if (index.positions.get(result[middle]) < position) start = middle + 1;
                else end = middle;
            }
            result.splice(start, 0, id);
        }
        return result;
    }

    lib.sieveIndex = Object.freeze({ build, candidates });
})();
