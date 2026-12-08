"use strict";
(() => {
    const root = globalThis.BAIM ||= {};
    const lib = root.lib ||= {};

    const DELIM_CHARS = new Set(["/", "?", "#"]);
    const NON_HIER_SCHEMES = new Set(["data", "blob", "javascript"]);
    const GENERIC_LABELS = new Set([
        "www", "m", "i", "s", "img", "cdn", "media", "static", "images",
        "com", "net", "org", "co", "io", "ru", "de", "fr", "uk", "jp", "cn",
    ]);
    const MAX_STATES = 128;
    const MAX_PARSE_DEPTH = 64;
    const MAX_FINITE_CLASS = 6;
    const MAX_EXACT_REPEAT = 3;

    // Fast path for the common single literal host prefix (avoids AST allocation).
    const FAST_LITERAL_HOST = /^((?:[a-z0-9-]+\\\.)+[a-z0-9-]+)(?:\/|\\\/)/i;
    const FAST_OPT_SUBDOMAINS = [
        "(?:www\\.)?",
        "(www\\.)?",
        "(?:[a-z-]+\\.)?",
        "(?:[a-z0-9-]+\\.)?",
        "(?:\\w+\\.)?",
    ];
    const QUANTIFIER_RE = /[?*+{]/;

    function keepsFastPrefix(remainder, enclosingGroups) {
        let depth = enclosingGroups;
        let inClass = false;
        for (let i = 0; i < remainder.length; i++) {
            const ch = remainder[i];
            if (ch === "\\") i++;
            else if (inClass) {
                if (ch === "]") inClass = false;
            } else if (ch === "[") inClass = true;
            else if (ch === "(") depth++;
            else if (ch === ")") {
                if (depth === enclosingGroups) {
                    if (depth === 0 || QUANTIFIER_RE.test(remainder[i + 1] || "")) return false;
                    enclosingGroups--;
                }
                depth--;
            } else if (ch === "|" && depth === enclosingGroups) return false;
        }
        return depth === 0;
    }

    function tryFastExtract(source) {
        if (source[0] !== "^") return null;
        let prefix = source.slice(1);
        let enclosingGroups = 0;
        let subdomain = false;
        for (;;) {
            let matchedOpt = false;
            for (let i = 0; i < FAST_OPT_SUBDOMAINS.length; i++) {
                const opt = FAST_OPT_SUBDOMAINS[i];
                if (prefix.startsWith(opt)) {
                    prefix = prefix.slice(opt.length);
                    subdomain = true;
                    matchedOpt = true;
                    break;
                }
            }
            if (matchedOpt) break;
            if (prefix.startsWith("(?:")) prefix = prefix.slice(3);
            else if (prefix.startsWith("(") && !prefix.startsWith("(?")) prefix = prefix.slice(1);
            else break;
            enclosingGroups++;
        }
        if (!subdomain) {
            const proto = prefix.startsWith("https?:\\/\\/")
                ? 11
                : (prefix.startsWith("https?://") ? 9 : 0);
            if (proto) prefix = prefix.slice(proto);
            for (let i = 0; i < FAST_OPT_SUBDOMAINS.length; i++) {
                const opt = FAST_OPT_SUBDOMAINS[i];
                if (prefix.startsWith(opt)) {
                    prefix = prefix.slice(opt.length);
                    subdomain = true;
                    break;
                }
            }
        }
        const match = FAST_LITERAL_HOST.exec(prefix);
        if (!match) return null;
        const remainder = prefix.slice(match[0].length);
        if (QUANTIFIER_RE.test(remainder[0] || "") || !keepsFastPrefix(remainder, enclosingGroups)) return null;
        return [{
            name: match[1].replace(/\\\./g, ".").toLowerCase(),
            mode: subdomain ? "suffix" : "exact",
        }];
    }

    function isHostCode(code) {
        return (code >= 97 && code <= 122) || // a-z
            (code >= 48 && code <= 57) || // 0-9
            code === 46 || code === 45 || code === 95; // . - _
    }

    function isSchemeName(name) {
        if (!name) return false;
        const c0 = name.charCodeAt(0);
        if (c0 < 97 || c0 > 122) return false;
        for (let i = 1; i < name.length; i++) {
            const c = name.charCodeAt(i);
            if (!((c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46)) {
                return false;
            }
        }
        return true;
    }

    function isHexRange(str, start, count) {
        if (start + count > str.length) return false;
        for (let k = 0; k < count; k++) {
            const c = str.charCodeAt(start + k);
            if (!((c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102))) return false;
        }
        return true;
    }

    function parseRegex(src) {
        let i = 0;
        let depth = 0;
        const len = src.length;

        function parseAlt() {
            const first = parseSeq();
            if (!first) return null;
            if (i >= len || src[i] !== "|") return first;
            const branches = [first];
            while (i < len && src[i] === "|") {
                i++;
                const next = parseSeq();
                if (!next) return null;
                branches.push(next);
            }
            return { type: "alt", branches };
        }

        function parseSeq() {
            const items = [];
            while (i < len && src[i] !== ")" && src[i] !== "|") {
                const atom = parseAtom();
                if (!atom) return null;
                items.push(parseQuantifier(atom));
            }
            return items.length === 1 ? items[0] : { type: "seq", items };
        }

        function parseQuantifier(atom) {
            if (i >= len) return atom;
            const ch = src[i];
            let min;
            let max;
            if (ch === "?") {
                i++;
                min = 0;
                max = 1;
            } else if (ch === "*") {
                i++;
                min = 0;
                max = Infinity;
            } else if (ch === "+") {
                i++;
                min = 1;
                max = Infinity;
            } else if (ch === "{") {
                let p = i + 1;
                let minVal = 0;
                let hasMin = false;
                while (p < len && src.charCodeAt(p) >= 48 && src.charCodeAt(p) <= 57) {
                    minVal = minVal * 10 + (src.charCodeAt(p) - 48);
                    hasMin = true;
                    p++;
                }
                if (!hasMin) return atom;
                let maxVal = minVal;
                if (p < len && src[p] === ",") {
                    p++;
                    if (p < len && src[p] === "}") {
                        maxVal = Infinity;
                    } else {
                        let parsed = 0;
                        let hasMax = false;
                        while (p < len && src.charCodeAt(p) >= 48 && src.charCodeAt(p) <= 57) {
                            parsed = parsed * 10 + (src.charCodeAt(p) - 48);
                            hasMax = true;
                            p++;
                        }
                        if (!hasMax) return atom;
                        maxVal = parsed;
                    }
                }
                if (p >= len || src[p] !== "}" || maxVal < minVal) return atom;
                i = p + 1;
                min = minVal;
                max = maxVal;
            } else {
                return atom;
            }
            if (i < len && src[i] === "?") i++;
            return { type: "repeat", node: atom, min, max };
        }

        function readEscapeChar() {
            if (i >= len) return { char: "\\" };
            const esc = src[i++];
            if (esc === "d" || esc === "D" || esc === "w" || esc === "W" || esc === "s" || esc === "S") {
                return { char: null, escape: esc };
            }
            if (esc === "x" && isHexRange(src, i, 2)) {
                const code = parseInt(src.slice(i, i + 2), 16);
                i += 2;
                return { char: String.fromCharCode(code) };
            }
            if (esc === "u" && isHexRange(src, i, 4)) {
                const code = parseInt(src.slice(i, i + 4), 16);
                i += 4;
                return { char: String.fromCharCode(code) };
            }
            if (esc === "n") return { char: "\n" };
            if (esc === "r") return { char: "\r" };
            if (esc === "t") return { char: "\t" };
            return { char: esc };
        }

        function parseCharClass() {
            i++;
            let negated = false;
            if (i < len && src[i] === "^") {
                negated = true;
                i++;
            }
            const singles = new Set();
            const ranges = [];
            const escapedClasses = [];
            while (i < len && src[i] !== "]") {
                const item = src[i] === "\\" ? (i++, readEscapeChar()) : { char: src[i++] };
                if (i + 1 < len && src[i] === "-" && src[i + 1] !== "]") {
                    i++;
                    const endItem = src[i] === "\\" ? (i++, readEscapeChar()) : { char: src[i++] };
                    if (item.char !== null && endItem.char !== null) {
                        ranges.push([item.char.charCodeAt(0), endItem.char.charCodeAt(0)]);
                    } else {
                        if (item.escape) escapedClasses.push(item.escape);
                        if (endItem.escape) escapedClasses.push(endItem.escape);
                    }
                } else if (item.char !== null) {
                    singles.add(item.char);
                } else if (item.escape) {
                    escapedClasses.push(item.escape);
                }
            }
            if (i >= len || src[i] !== "]") return null;
            i++;
            return { type: "class", negated, singles, ranges, escapedClasses };
        }

        function parseAtom() {
            const ch = src[i];
            if (ch === "(") {
                if (++depth > MAX_PARSE_DEPTH) return null;
                i++;
                let kind = "capture";
                if (src[i] === "?") {
                    if (src[i + 1] === ":") {
                        i += 2;
                        kind = "noncap";
                    } else if (src[i + 1] === "=") {
                        i += 2;
                        kind = "lookahead";
                    } else if (src[i + 1] === "!") {
                        i += 2;
                        kind = "neg_lookahead";
                    } else if (src[i + 1] === "<" && (src[i + 2] === "=" || src[i + 2] === "!")) {
                        kind = src[i + 2] === "=" ? "lookbehind" : "neg_lookbehind";
                        i += 3;
                    } else if (src[i + 1] === "<") {
                        const end = src.indexOf(">", i + 2);
                        if (end === -1) return null;
                        i = end + 1;
                    }
                }
                const body = parseAlt();
                if (!body || i >= len || src[i] !== ")") return null;
                i++;
                depth--;
                return { type: "group", kind, body };
            }
            if (ch === "[") return parseCharClass();
            if (ch === ".") {
                i++;
                return { type: "dot" };
            }
            if (ch === "^") {
                i++;
                return { type: "anchor_start" };
            }
            if (ch === "$") {
                i++;
                return { type: "anchor_end" };
            }
            if (ch === "\\") {
                i++;
                if (i >= len) return { type: "lit", char: "\\" };
                const esc = src[i];
                if (esc === "b" || esc === "B") {
                    i++;
                    return { type: "boundary" };
                }
                if (esc >= "1" && esc <= "9") {
                    i++;
                    return { type: "backref" };
                }
                const res = readEscapeChar();
                return res.char !== null
                    ? { type: "lit", char: res.char }
                    : { type: "esc_class", escape: res.escape };
            }
            i++;
            return { type: "lit", char: ch };
        }

        const ast = parseAlt();
        return ast && i === len ? ast : null;
    }

    function escClassMatchesChar(esc, ch) {
        const c = ch.charCodeAt(0);
        if (esc === "d") return c >= 48 && c <= 57;
        if (esc === "D") return !(c >= 48 && c <= 57);
        if (esc === "w") return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
        if (esc === "W") return !((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95);
        if (esc === "s") return c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11;
        if (esc === "S") return !(c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11);
        return true;
    }

    function classMatchesChar(cls, ch) {
        const code = ch.charCodeAt(0);
        let inPositive = cls.singles.has(ch);
        if (!inPositive) {
            for (let k = 0; k < cls.ranges.length; k++) {
                if (code >= cls.ranges[k][0] && code <= cls.ranges[k][1]) {
                    inPositive = true;
                    break;
                }
            }
        }
        if (!inPositive && cls.escapedClasses.length) {
            for (let k = 0; k < cls.escapedClasses.length; k++) {
                if (escClassMatchesChar(cls.escapedClasses[k], ch)) {
                    inPositive = true;
                    break;
                }
            }
        }
        return cls.negated ? !inPositive : inPositive;
    }

    function nodeCanMatch(node, ch) {
        if (node.type === "dot") return true;
        if (node.type === "esc_class") return escClassMatchesChar(node.escape, ch);
        if (node.type === "class") return classMatchesChar(node, ch);
        return true;
    }

    function isDigitOnlyNode(node) {
        if (node.type === "esc_class") return node.escape === "d";
        if (node.type !== "class" || node.negated) return false;
        for (const ch of node.singles) {
            const c = ch.charCodeAt(0);
            if (c < 48 || c > 57) return false;
        }
        for (let k = 0; k < node.ranges.length; k++) {
            if (node.ranges[k][0] < 48 || node.ranges[k][1] > 57) return false;
        }
        for (let k = 0; k < node.escapedClasses.length; k++) {
            if (node.escapedClasses[k] !== "d") return false;
        }
        return node.singles.size > 0 || node.ranges.length > 0 || node.escapedClasses.length > 0;
    }

    function expandFiniteClass(node) {
        if (node.type !== "class" || node.negated || node.escapedClasses.length) return null;
        if (node.singles.size > MAX_FINITE_CLASS) return null;
        if (!node.ranges.length) return node.singles.size ? [...node.singles] : null;
        const out = new Set(node.singles);
        for (let k = 0; k < node.ranges.length; k++) {
            const [lo, hi] = node.ranges[k];
            if (hi < lo || hi - lo + 1 > MAX_FINITE_CLASS) return null;
            for (let c = lo; c <= hi; c++) {
                out.add(String.fromCharCode(c));
                if (out.size > MAX_FINITE_CLASS) return null;
            }
        }
        return out.size ? [...out] : null;
    }

    function endsWithLiteralDot(node) {
        switch (node.type) {
            case "lit":
                return node.char === ".";
            case "group":
                return (node.kind === "capture" || node.kind === "noncap") && endsWithLiteralDot(node.body);
            case "seq":
                return node.items.length > 0 && endsWithLiteralDot(node.items[node.items.length - 1]);
            case "alt":
                return node.branches.length > 0 && node.branches.every(endsWithLiteralDot);
            case "repeat":
                return node.min >= 1 && endsWithLiteralDot(node.node);
            default:
                return false;
        }
    }

    function analyzeSubtreeChars(node) {
        switch (node.type) {
            case "lit":
                return { canSlash: node.char === "/", canDot: node.char === "." };
            case "dot":
            case "esc_class":
            case "class":
                return { canSlash: nodeCanMatch(node, "/"), canDot: nodeCanMatch(node, ".") };
            case "group":
                if (node.kind !== "capture" && node.kind !== "noncap") {
                    return { canSlash: false, canDot: false };
                }
                return analyzeSubtreeChars(node.body);
            case "seq": {
                let canSlash = false;
                let canDot = false;
                for (let k = 0; k < node.items.length; k++) {
                    const info = analyzeSubtreeChars(node.items[k]);
                    if (!info) return null;
                    canSlash ||= info.canSlash;
                    canDot ||= info.canDot;
                }
                return { canSlash, canDot };
            }
            case "alt": {
                let canSlash = false;
                let canDot = false;
                for (let k = 0; k < node.branches.length; k++) {
                    const info = analyzeSubtreeChars(node.branches[k]);
                    if (!info) return null;
                    canSlash ||= info.canSlash;
                    canDot ||= info.canDot;
                }
                return { canSlash, canDot };
            }
            case "repeat":
                return analyzeSubtreeChars(node.node);
            case "boundary":
            case "anchor_start":
            case "anchor_end":
                return { canSlash: false, canDot: false };
            default:
                return null;
        }
    }

    function pickBestLabel(current, candidate) {
        if (!candidate) return current;
        if (!current) return candidate;
        const curGeneric = GENERIC_LABELS.has(current);
        const candGeneric = GENERIC_LABELS.has(candidate);
        if (curGeneric && !candGeneric) return candidate;
        if (!curGeneric && candGeneric) return current;
        return candidate.length > current.length ? candidate : current;
    }

    function isValidLabel(str) {
        if (!str) return false;
        for (let k = 0; k < str.length; k++) {
            const c = str.charCodeAt(k);
            if (!((c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 45 || c === 95)) return false;
        }
        return true;
    }

    function extractFromAst(ast) {
        const init = [{
            anchored: false,
            done: false,
            host: "",
            wild: "none",
            colonState: 0,
            label: "",
            labelNodot: false,
            sealedLabel: false,
        }];

        function dedup(list) {
            const len = list.length;
            if (len === 0) return null;
            if (len === 1) return list[0].bad ? null : list;
            const seen = new Set();
            const out = [];
            for (let k = 0; k < len; k++) {
                const s = list[k];
                if (s.bad) return null;
                const key = s.sealedLabel
                    ? `L|${s.labelNodot ? 1 : 0}|${s.label}`
                    : `${s.anchored ? 1 : 0}|${s.done ? 1 : 0}|${s.wild}|${s.colonState}|${s.label}|${s.labelNodot ? 1 : 0}|${s.host}`;
                if (!seen.has(key)) {
                    seen.add(key);
                    out.push(s);
                    if (out.length > MAX_STATES) return null;
                }
            }
            return out;
        }

        function sealOrBad(st) {
            if (st.anchored && st.label) {
                return {
                    anchored: true,
                    done: true,
                    host: "",
                    wild: st.wild,
                    colonState: 0,
                    label: st.label,
                    labelNodot: st.labelNodot,
                    sealedLabel: true,
                };
            }
            return { ...st, bad: true };
        }

        function appendLit(st, ch) {
            if (!st.anchored) return { ...st, bad: true };
            if (st.done) return st;
            if (st.colonState === 2) {
                if (ch !== "/") return sealOrBad(st);
                return {
                    anchored: true,
                    done: false,
                    host: "",
                    wild: "none",
                    colonState: 0,
                    label: "",
                    labelNodot: false,
                    sealedLabel: false,
                };
            }
            if (st.colonState === 1) {
                if (ch === "/") {
                    if (st.wild === "none" && isSchemeName(st.host)) {
                        return { ...st, colonState: 2 };
                    }
                    return sealOrBad(st);
                }
                const c = ch.charCodeAt(0);
                if ((c >= 48 && c <= 57) || (st.wild === "none" && NON_HIER_SCHEMES.has(st.host))) {
                    return { ...st, done: true, colonState: 0 };
                }
                return sealOrBad(st);
            }
            if (ch === ":") {
                return { ...st, colonState: 1 };
            }
            if (DELIM_CHARS.has(ch)) {
                return { ...st, done: true };
            }
            const lower = ch.toLowerCase();
            if (!isHostCode(lower.charCodeAt(0))) {
                return sealOrBad(st);
            }
            let nextLabel = st.label;
            let nextLabelNodot = st.labelNodot;
            if (lower === ".") {
                const lastDot = st.host.lastIndexOf(".");
                let candidate = "";
                if (lastDot !== -1) {
                    candidate = st.host.slice(lastDot + 1);
                } else if (st.wild === "none") {
                    candidate = st.host;
                }
                if (isValidLabel(candidate)) {
                    const picked = pickBestLabel(nextLabel, candidate);
                    if (picked !== nextLabel) {
                        nextLabel = picked;
                        nextLabelNodot = st.wild === "nodot";
                    }
                }
            }
            return {
                ...st,
                host: st.host + lower,
                label: nextLabel,
                labelNodot: nextLabelNodot,
            };
        }

        function appendWild(st, canSlash, canDot, trailingDot = false, digitOnly = false) {
            if (!st.anchored) return { ...st, bad: true };
            if (st.done) return st;
            if (st.colonState === 2) return sealOrBad(st);
            if (st.colonState === 1) {
                if (digitOnly || (st.wild === "none" && NON_HIER_SCHEMES.has(st.host) && !canSlash)) {
                    return { ...st, done: true, colonState: 0 };
                }
                return sealOrBad(st);
            }
            if (canSlash) {
                if (canDot) return sealOrBad(st);
                if (st.host.includes(".") || st.wild === "host") return sealOrBad(st);
                return {
                    anchored: true,
                    done: false,
                    host: "",
                    wild: "nodot",
                    colonState: 0,
                    label: st.label,
                    labelNodot: st.labelNodot,
                    sealedLabel: false,
                };
            }
            const nextWild = st.wild === "nodot" ? "nodot" : "host";
            return {
                anchored: true,
                done: false,
                host: trailingDot ? "." : "",
                wild: nextWild,
                colonState: 0,
                label: st.label,
                labelNodot: st.labelNodot,
                sealedLabel: false,
            };
        }

        function step(node, curStates) {
            if (!curStates || !curStates.length) return null;
            if (curStates.every(s => s.done)) return curStates;

            switch (node.type) {
                case "anchor_start":
                    return dedup(curStates.map(s => s.done ? s : { ...s, anchored: true }));
                case "anchor_end":
                    return dedup(curStates.map(s => {
                        if (!s.anchored || s.colonState !== 0) return sealOrBad(s);
                        return { ...s, done: true };
                    }));
                case "boundary":
                    return curStates;
                case "lit":
                    return dedup(curStates.map(s => appendLit(s, node.char)));
                case "dot":
                case "esc_class":
                case "class": {
                    const finite = expandFiniteClass(node);
                    if (finite && curStates.length * finite.length <= MAX_STATES) {
                        const out = [];
                        for (let k = 0; k < curStates.length; k++) {
                            const s = curStates[k];
                            if (s.done) {
                                out.push(s);
                                continue;
                            }
                            for (let j = 0; j < finite.length; j++) out.push(appendLit(s, finite[j]));
                        }
                        const expanded = dedup(out);
                        if (expanded) return expanded;
                    }
                    const canSlash = nodeCanMatch(node, "/");
                    const canDot = nodeCanMatch(node, ".");
                    const digitOnly = isDigitOnlyNode(node);
                    return dedup(curStates.map(s => appendWild(s, canSlash, canDot, false, digitOnly)));
                }
                case "group": {
                    if (node.kind === "lookahead") {
                        // A positive lookahead only guarantees a host boundary if EVERY branch
                        // immediately hits a delimiter/end without consuming any host character.
                        const probeInit = [{
                            anchored: true,
                            done: false,
                            host: "x",
                            wild: "none",
                            colonState: 0,
                            label: "",
                            labelNodot: false,
                            sealedLabel: false,
                        }];
                        const probe = step(node.body, probeInit);
                        if (probe && probe.every(s => s.done && !s.sealedLabel && s.host === "x")) {
                            return dedup(curStates.map(s => {
                                if (!s.anchored || s.colonState !== 0) return sealOrBad(s);
                                return { ...s, done: true };
                            }));
                        }
                        return curStates;
                    }
                    if (node.kind !== "capture" && node.kind !== "noncap") {
                        return curStates;
                    }
                    return step(node.body, curStates);
                }
                case "seq": {
                    let st = curStates;
                    for (let k = 0; k < node.items.length; k++) {
                        st = step(node.items[k], st);
                        if (!st) return null;
                        if (st.every(s => s.done)) return st;
                    }
                    return st;
                }
                case "alt": {
                    const out = [];
                    for (let k = 0; k < node.branches.length; k++) {
                        const res = step(node.branches[k], curStates);
                        if (!res) return dedup(curStates.map(sealOrBad));
                        for (let j = 0; j < res.length; j++) out.push(res[j]);
                    }
                    return dedup(out) || dedup(curStates.map(sealOrBad));
                }
                case "repeat": {
                    if (node.min === 0 && node.max === 1) {
                        const taken = step(node.node, curStates);
                        if (!taken) return dedup(curStates.map(sealOrBad));
                        return dedup(curStates.concat(taken)) || dedup(curStates.map(sealOrBad));
                    }
                    if (node.min === 1 && node.max === 1) {
                        return step(node.node, curStates);
                    }
                    if (node.max <= MAX_EXACT_REPEAT) {
                        const results = node.min === 0 ? curStates.slice() : [];
                        let acc = curStates;
                        for (let r = 1; r <= node.max; r++) {
                            acc = step(node.node, acc);
                            if (!acc) break;
                            if (r >= node.min) {
                                for (let j = 0; j < acc.length; j++) results.push(acc[j]);
                            }
                        }
                        if (acc) {
                            const expanded = dedup(results);
                            if (expanded) return expanded;
                        }
                    }
                    if (node.min >= 1) {
                        const once = step(node.node, curStates);
                        if (once && once.every(s => s.done)) return once;
                    }
                    const info = analyzeSubtreeChars(node.node);
                    if (!info) return dedup(curStates.map(sealOrBad));
                    const trailingDot = !info.canSlash && endsWithLiteralDot(node.node);
                    const digitOnly = isDigitOnlyNode(node.node);
                    const withWild = curStates.map(s => appendWild(s, info.canSlash, info.canDot, trailingDot, digitOnly));
                    if (node.min === 0) {
                        return dedup(curStates.concat(withWild)) || dedup(curStates.map(sealOrBad));
                    }
                    return dedup(withWild) || dedup(curStates.map(sealOrBad));
                }
                case "backref":
                    return dedup(curStates.map(sealOrBad));
                default:
                    return null;
            }
        }

        const finalStates = step(ast, init);
        if (!finalStates || !finalStates.length) return null;

        const constraints = [];
        for (let k = 0; k < finalStates.length; k++) {
            const s = finalStates[k];
            if (s.sealedLabel) {
                constraints.push({ name: s.label, mode: s.labelNodot ? "label_nodot" : "label" });
                continue;
            }
            if (s.done && s.host && s.colonState === 0) {
                if (s.wild === "none") {
                    if (s.host.startsWith(".")) {
                        const domain = s.host.slice(1);
                        if (domain.includes(".") && !domain.startsWith(".") && !domain.endsWith(".")) {
                            constraints.push({ name: domain, mode: "suffix" });
                            continue;
                        }
                    } else if (!s.host.endsWith(".")) {
                        constraints.push({ name: s.host, mode: "exact" });
                        continue;
                    }
                } else {
                    const dotIdx = s.host.indexOf(".");
                    if (dotIdx !== -1) {
                        const domain = s.host.slice(dotIdx + 1);
                        if (domain.includes(".") && !domain.startsWith(".") && !domain.endsWith(".")) {
                            constraints.push({ name: domain, mode: s.wild === "nodot" ? "nodot" : "suffix" });
                            continue;
                        }
                    }
                }
            }
            if (s.anchored && s.label) {
                constraints.push({ name: s.label, mode: s.labelNodot ? "label_nodot" : "label" });
                continue;
            }
            return null;
        }
        return constraints;
    }

    function extractHosts(pattern) {
        const source = typeof pattern === "string" ? pattern : pattern?.source;
        if (typeof source !== "string" || !source.includes("^") ||
            pattern.multiline || pattern.unicode || pattern.unicodeSets) {
            return null;
        }
        const fast = tryFastExtract(source);
        if (fast) return fast;
        const ast = parseRegex(source);
        if (!ast) return null;
        return extractFromAst(ast);
    }

    function pushBucket(map, key, id, seen) {
        if (seen.has(key)) return;
        seen.add(key);
        let bucket = map.get(key);
        if (!bucket) map.set(key, bucket = []);
        bucket.push(id);
    }

    function build(sieve) {
        const entries = Array.isArray(sieve) ? sieve.entries() : Object.entries(sieve || {});
        const positions = new Map();
        const exact = new Map();
        const suffix = new Map();
        const label = new Map();
        const dotless = [];
        const general = [];

        for (const [id, rule] of entries) {
            const patterns = [rule?.link, rule?.img].filter(Boolean);
            if (!patterns.length) continue;
            positions.set(id, positions.size);
            const extracted = patterns.map(extractHosts);
            if (extracted.some(list => !list || !list.length)) {
                general.push(id);
                continue;
            }
            const seenExact = new Set();
            const seenSuffix = new Set();
            const seenLabel = new Set();
            let needsDotless = false;
            for (let i = 0; i < extracted.length; i++) {
                const list = extracted[i];
                for (let j = 0; j < list.length; j++) {
                    const { name, mode } = list[j];
                    if (mode === "exact") {
                        pushBucket(exact, name, id, seenExact);
                    } else if (mode === "suffix") {
                        pushBucket(suffix, name, id, seenSuffix);
                    } else if (mode === "nodot") {
                        pushBucket(suffix, name, id, seenSuffix);
                        needsDotless = true;
                    } else if (mode === "label") {
                        pushBucket(label, name, id, seenLabel);
                    } else if (mode === "label_nodot") {
                        pushBucket(label, name, id, seenLabel);
                        needsDotless = true;
                    }
                }
            }
            if (needsDotless) dotless.push(id);
        }

        return { positions, exact, suffix, label, dotless, general };
    }

    function authority(value) {
        if (typeof value !== "string") return "";
        const match = /^(?:[a-z][a-z\d+.-]*:\/\/|\/\/)?([^/?#]+)/i.exec(value);
        if (!match) return "";
        const raw = match[1];
        if (/^(?:data|blob|javascript):/i.test(raw)) {
            return raw.split(":")[0].toLowerCase();
        }
        return raw.split("@").at(-1).split(":")[0].toLowerCase() || "";
    }

    function preSlashSegment(value) {
        if (typeof value !== "string") return "";
        const stripped = value.replace(/^(?:[a-z][a-z\d+.-]*:\/\/|\/\/)/i, "");
        const slashIdx = stripped.indexOf("/");
        const seg = (slashIdx === -1 ? stripped : stripped.slice(0, slashIdx)).toLowerCase();
        return (seg.includes("?") || seg.includes("#")) ? seg : "";
    }

    function addBucketIds(selected, bucket) {
        if (!bucket) return;
        for (let i = 0; i < bucket.length; i++) selected.add(bucket[i]);
    }

    function collectHostMatches(index, name, selected) {
        addBucketIds(selected, index.exact.get(name));
        let domain = name;
        while (domain.includes(".")) {
            addBucketIds(selected, index.suffix.get(domain));
            domain = domain.slice(domain.indexOf(".") + 1);
        }
        if (index.label.size) {
            let start = 0;
            for (;;) {
                const dot = name.indexOf(".", start);
                const part = dot === -1 ? name.slice(start) : name.slice(start, dot);
                if (part) addBucketIds(selected, index.label.get(part));
                if (dot === -1) break;
                start = dot + 1;
            }
        }
    }

    function candidates(index, { url, host } = {}) {
        const hosts = new Set([authority(url), authority(host)].filter(Boolean));
        // The matcher strips the leading www label on HTTP URLs.
        for (const name of hosts) {
            if (name.startsWith("www.")) hosts.add(name.slice(4));
        }
        if (!hosts.size) return [...index.positions.keys()];

        const selected = new Set();
        let hasDotless = false;
        for (const name of hosts) {
            if (!name.includes(".")) hasDotless = true;
            collectHostMatches(index, name, selected);
        }
        // Unnormalized URLs with '?' or '#' before the first '/' can allow [^/]+
        // wildcards to cross into the query/fragment; inspect the pre-slash segment too.
        const rawSeg = preSlashSegment(url);
        if (rawSeg) {
            collectHostMatches(index, rawSeg, selected);
            const noPort = rawSeg.replace(/:\d+$/, "");
            if (noPort !== rawSeg) collectHostMatches(index, noPort, selected);
        }
        if (hasDotless && index.dotless.length) {
            addBucketIds(selected, index.dotless);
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
