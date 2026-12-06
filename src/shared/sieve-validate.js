"use strict";

(function (root) {
    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const lib = baim.lib && typeof baim.lib === "object" ? baim.lib : (baim.lib = {});

    const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
    const ALLOWED_FIELDS = new Set([
        "link", "img", "url", "res", "to",
        "ci", "dc", "loop", "useimg", "note", "off",
    ]);
    const STRING_FIELDS = new Set(["link", "img", "url", "res", "to", "note"]);
    const BITMASK_FIELDS = new Set(["ci", "dc", "loop"]);
    const FLAG_FIELDS = new Set(["useimg", "off"]);

    // Cyrillic and Greek look-alikes of ASCII Latin letters (e.g., U+0421 in TWITCH_Сlips / DomСlick.ru)
    const LOOKALIKE_RE = /[\u0410\u0412\u0415\u0406\u0408\u041a\u041c\u041d\u041e\u0420\u0405\u0421\u0422\u0425\u04ae\u0430\u0435\u0456\u0458\u043e\u0440\u0455\u0441\u0443\u0445\u0391\u0392\u0395\u0396\u0397\u0399\u039a\u039c\u039d\u039f\u03a1\u03a4\u03a5\u03a7\u03b9\u03bd\u03bf]/;

    function isPlainObject(val) {
        if (val === null || typeof val !== "object") return false;
        if (Object.prototype.toString.call(val) !== "[object Object]") return false;
        const proto = Object.getPrototypeOf(val);
        return proto === null || Object.getPrototypeOf(proto) === null;
    }

    function isDateSentinel(rule) {
        return Boolean(isPlainObject(rule) && rule.link === "^sieve_date$");
    }

    function findForbiddenKey(val, topRuleName, depth) {
        if (depth > 32 || val === null || typeof val !== "object") return null;
        if (Array.isArray(val)) {
            for (let i = 0; i < val.length; i++) {
                const hit = findForbiddenKey(val[i], topRuleName, depth + 1);
                if (hit) return hit;
            }
            return null;
        }
        const names = Object.getOwnPropertyNames(val);
        for (let i = 0; i < names.length; i++) {
            const k = names[i];
            if (FORBIDDEN_KEYS.has(k)) {
                return { rule: depth === 0 ? null : topRuleName, field: k };
            }
            const nextRule = depth === 0 ? k : topRuleName;
            const hit = findForbiddenKey(val[k], nextRule, depth + 1);
            if (hit) return hit;
        }
        return null;
    }

    // --- Static ReDoS analyzer (Stage 5) ---

    function charClassContainsChar(clsLiteral, ch) {
        const negated = clsLiteral.startsWith("[^");
        const body = clsLiteral.slice(negated ? 2 : 1, -1);
        const code = ch.charCodeAt(0);
        let matched = false;
        for (let i = 0; i < body.length; i++) {
            if (body[i] === "\\") {
                const esc = body[i + 1];
                i++;
                if (esc === "d" && code >= 48 && code <= 57) matched = true;
                else if (esc === "D" && !(code >= 48 && code <= 57)) matched = true;
                else if (esc === "w" && /[A-Za-z0-9_]/.test(ch)) matched = true;
                else if (esc === "W" && !/[A-Za-z0-9_]/.test(ch)) matched = true;
                else if (esc === "s" && /\s/.test(ch)) matched = true;
                else if (esc === "S" && !/\s/.test(ch)) matched = true;
                else if (esc === "n" && ch === "\n") matched = true;
                else if (esc === "r" && ch === "\r") matched = true;
                else if (esc === "t" && ch === "\t") matched = true;
                else if (esc === ch) matched = true;
            } else if (i + 2 < body.length && body[i + 1] === "-") {
                const lo = body.charCodeAt(i);
                const hi = body.charCodeAt(i + 2);
                if (code >= lo && code <= hi) matched = true;
                i += 2;
            } else if (body[i] === ch) {
                matched = true;
            }
        }
        return negated ? !matched : matched;
    }

    function extractPositiveClassChars(clsLiteral) {
        if (!clsLiteral.startsWith("[") || clsLiteral.startsWith("[^")) return null;
        const body = clsLiteral.slice(1, -1);
        const chars = [];
        for (let i = 0; i < body.length; i++) {
            if (body[i] === "\\") {
                const esc = body[i + 1];
                i++;
                if (!esc || /[dDwWsSbB]/.test(esc)) return null;
                chars.push(esc);
            } else if (i + 2 < body.length && body[i + 1] === "-") {
                const lo = body.charCodeAt(i);
                const hi = body.charCodeAt(i + 2);
                if (hi - lo > 32) return null;
                for (let c = lo; c <= hi; c++) chars.push(String.fromCharCode(c));
                i += 2;
            } else {
                chars.push(body[i]);
            }
        }
        return chars.length > 0 ? chars : null;
    }

    function isMandatoryToken(tok) {
        if (!tok) return false;
        if (!tok.q) return true;
        if (tok.q.kind === "?" || tok.q.kind === "*") return false;
        if (tok.q.min === 0) return false;
        return true;
    }

    function extractDelimiterChars(tok) {
        if (!isMandatoryToken(tok)) return null;
        if (tok.type === "atom") {
            if (tok.val.startsWith("\\") && tok.val.length === 2 && !/[dDwWsSbB]/.test(tok.val[1])) {
                return [tok.val[1]];
            }
            if (tok.val.length === 1 && !/[.^$]/.test(tok.val)) {
                return [tok.val];
            }
            return null;
        }
        if (tok.type === "class") {
            return extractPositiveClassChars(tok.val);
        }
        return null;
    }

    function tokenMatchesChar(tok, ch) {
        if (!tok) return true;
        if (tok.type === "class") {
            return charClassContainsChar(tok.val, ch);
        }
        if (tok.type === "atom") {
            if (tok.val === ".") return ch !== "\n" && ch !== "\r";
            if (tok.val === "\\d") return /\d/.test(ch);
            if (tok.val === "\\D") return !/\d/.test(ch);
            if (tok.val === "\\w") return /[A-Za-z0-9_]/.test(ch);
            if (tok.val === "\\W") return !/[A-Za-z0-9_]/.test(ch);
            if (tok.val === "\\s") return /\s/.test(ch);
            if (tok.val === "\\S") return !/\s/.test(ch);
            if (tok.val.startsWith("\\") && tok.val.length === 2) return tok.val[1] === ch;
            return tok.val === ch;
        }
        if (tok.type === "group" && tok.innerBranches) {
            for (let b = 0; b < tok.innerBranches.length; b++) {
                const branch = tok.innerBranches[b];
                for (let k = 0; k < branch.length; k++) {
                    const inner = branch[k];
                    if (inner.zeroWidth) continue;
                    if (tokenMatchesChar(inner, ch)) return true;
                }
            }
            return false;
        }
        return true;
    }

    function disjointFromChars(bodyTok, chars) {
        if (!bodyTok || !chars || chars.length === 0) return false;
        for (let i = 0; i < chars.length; i++) {
            if (tokenMatchesChar(bodyTok, chars[i])) return false;
        }
        return true;
    }

    function extractGroupLeadingDelimiterChars(tok) {
        if (!tok || tok.type !== "group" || !tok.innerBranches || tok.innerBranches.length !== 1) {
            return null;
        }
        const visible = tok.innerBranches[0].filter((t) => !t.zeroWidth);
        if (visible.length === 0) return null;
        return extractDelimiterChars(visible[0]);
    }

    function tokensMutuallyDisjoint(a, b) {
        if (!isMandatoryToken(a) || !isMandatoryToken(b)) return false;
        const aChars = extractDelimiterChars(a);
        if (aChars && disjointFromChars(b, aChars)) return true;
        const bChars = extractDelimiterChars(b);
        if (bChars && disjointFromChars(a, bChars)) return true;
        if (
            (a.val === "\\s" && (b.val === "\\w" || b.val === "\\d" || b.val === "\\S")) ||
            (b.val === "\\s" && (a.val === "\\w" || a.val === "\\d" || a.val === "\\S"))
        ) {
            return true;
        }
        return false;
    }

    function isSafelyDelimitedGroup(branches) {
        if (branches.length !== 1) return false;
        const tokens = branches[0].filter((t) => !t.zeroWidth);
        if (tokens.length < 2) return false;

        const unboundedIndices = [];
        for (let i = 0; i < tokens.length; i++) {
            if ((tokens[i].q && tokens[i].q.unbounded) || tokens[i].hasUnbounded) {
                unboundedIndices.push(i);
            }
        }
        if (unboundedIndices.length === 0) return true;

        // Case 1: Single unbounded body token plus mandatory disjoint delimiter(s)
        if (unboundedIndices.length === 1) {
            const bodyTok = tokens[unboundedIndices[0]];
            for (let i = 0; i < tokens.length; i++) {
                if (i === unboundedIndices[0]) continue;
                const dChars = extractDelimiterChars(tokens[i]);
                if (dChars && disjointFromChars(bodyTok, dChars)) {
                    return true;
                }
            }
            return false;
        }

        // Case 2: Multiple unbounded tokens (e.g. (\w+="[^"]+"\s+)*? or (?:[^/]+/+)+)
        // Safe if every adjacent pair (including wrap-around) is either separated by a
        // mandatory disjoint delimiter OR the two mandatory unbounded tokens are mutually disjoint.
        for (let k = 0; k < unboundedIndices.length; k++) {
            const curIdx = unboundedIndices[k];
            const nextIdx = unboundedIndices[(k + 1) % unboundedIndices.length];
            const curTok = tokens[curIdx];
            const nextTok = tokens[nextIdx];

            let separated = false;
            if (nextIdx > curIdx) {
                for (let j = curIdx + 1; j < nextIdx; j++) {
                    const dChars = extractDelimiterChars(tokens[j]);
                    if (dChars && disjointFromChars(curTok, dChars)) {
                        separated = true;
                        break;
                    }
                }
                if (!separated && nextIdx === curIdx + 1) {
                    if (tokensMutuallyDisjoint(curTok, nextTok)) {
                        separated = true;
                    } else {
                        const leadChars = extractGroupLeadingDelimiterChars(nextTok);
                        if (leadChars && disjointFromChars(curTok, leadChars)) {
                            separated = true;
                        }
                    }
                }
            } else {
                for (let j = curIdx + 1; j < tokens.length; j++) {
                    const dChars = extractDelimiterChars(tokens[j]);
                    if (dChars && disjointFromChars(curTok, dChars)) {
                        separated = true;
                        break;
                    }
                }
                if (!separated) {
                    for (let j = 0; j < nextIdx; j++) {
                        const dChars = extractDelimiterChars(tokens[j]);
                        if (dChars && disjointFromChars(nextTok, dChars)) {
                            separated = true;
                            break;
                        }
                    }
                }
                if (!separated && curIdx === tokens.length - 1 && nextIdx === 0 && tokensMutuallyDisjoint(curTok, nextTok)) {
                    separated = true;
                }
            }
            if (!separated) return false;
        }
        return true;
    }

    function branchesCanOverlap(branches) {
        const branchStrings = [];
        for (let i = 0; i < branches.length; i++) {
            const visible = branches[i].filter((t) => !t.zeroWidth);
            if (visible.length === 0) return true; // empty alternative under repetition
            const s = visible.map((t) => t.val || "").join("");
            branchStrings.push(s);
        }

        const OVERLAP_PAIRS = [
            ["\\w", "\\d"],
            ["\\S", "\\w"],
            ["\\S", "\\d"],
            ["\\S", "\\D"],
            ["\\w", "\\D"],
        ];

        for (let i = 0; i < branchStrings.length; i++) {
            const a = branchStrings[i];
            if (a === "." || a === ".*" || a === ".+") return true;
            for (let j = i + 1; j < branchStrings.length; j++) {
                const b = branchStrings[j];
                if (a === b) return true;
                if (/^[a-zA-Z0-9._-]+$/.test(a) && /^[a-zA-Z0-9._-]+$/.test(b)) {
                    if (a.startsWith(b) || b.startsWith(a)) return true;
                }
                for (let p = 0; p < OVERLAP_PAIRS.length; p++) {
                    const [x, y] = OVERLAP_PAIRS[p];
                    if ((a === x && b === y) || (a === y && b === x)) return true;
                }
            }
        }
        return false;
    }

    function analyzeRegex(source) {
        if (typeof source !== "string" || !source) {
            return { severity: "none", reason: "" };
        }

        const pattern = source;
        const n = pattern.length;
        const stack = [{
            hasUnbounded: false,
            branches: [[]],
            isLookaround: false,
            start: 0,
        }];

        let i = 0;
        let totalWildcards = 0;
        let highReason = "";
        let lowReason = "";

        function isQuantifierAt(idx) {
            if (idx >= n) return null;
            const ch = pattern[idx];
            if (ch === "*" || ch === "+") {
                const len = pattern[idx + 1] === "?" ? 2 : 1;
                return { kind: ch, min: ch === "*" ? 0 : 1, unbounded: true, len };
            }
            if (ch === "?") {
                const len = pattern[idx + 1] === "?" ? 2 : 1;
                return { kind: "?", min: 0, unbounded: false, len };
            }
            if (ch === "{") {
                const m = /^\{(\d+)(?:,(\d*))?\}\??/.exec(pattern.slice(idx));
                if (m) {
                    const min = Number(m[1]);
                    const hasComma = m[0].includes(",");
                    const maxStr = m[2];
                    const unbounded = hasComma && (maxStr === "" || Number(maxStr) >= 20);
                    return { kind: m[0], min, unbounded, len: m[0].length };
                }
            }
            return null;
        }

        while (i < n) {
            const ch = pattern[i];
            const top = stack[stack.length - 1];
            const curBranch = top.branches[top.branches.length - 1];

            if (ch === "\\") {
                const next = pattern[i + 1] || "";
                const atom = "\\" + next;
                i += 2;
                const q = isQuantifierAt(i);
                const zeroWidth = next === "b" || next === "B";
                if (q) {
                    if (q.unbounded) top.hasUnbounded = true;
                    curBranch.push({ type: "atom", val: atom, q, zeroWidth });
                    i += q.len;
                } else {
                    curBranch.push({ type: "atom", val: atom, q: null, zeroWidth });
                }
                continue;
            }

            if (ch === "[") {
                const start = i;
                i++;
                if (pattern[i] === "^") i++;
                if (pattern[i] === "]") i++;
                while (i < n && pattern[i] !== "]") {
                    if (pattern[i] === "\\") i += 2;
                    else i++;
                }
                if (i < n) i++;
                const atom = pattern.slice(start, i);
                const q = isQuantifierAt(i);
                if (q) {
                    if (q.unbounded) top.hasUnbounded = true;
                    curBranch.push({ type: "class", val: atom, q, zeroWidth: false });
                    i += q.len;
                } else {
                    curBranch.push({ type: "class", val: atom, q: null, zeroWidth: false });
                }
                continue;
            }

            if (ch === "(") {
                let isLookaround = false;
                const start = i;
                i++;
                if (pattern[i] === "?") {
                    if (pattern[i + 1] === "=" || pattern[i + 1] === "!") {
                        isLookaround = true;
                        i += 2;
                    } else if (pattern[i + 1] === "<" && (pattern[i + 2] === "=" || pattern[i + 2] === "!")) {
                        isLookaround = true;
                        i += 3;
                    } else if (pattern[i + 1] === ":") {
                        i += 2;
                    } else if (pattern[i + 1] === "<") {
                        const endName = pattern.indexOf(">", i + 2);
                        if (endName !== -1) i = endName + 1;
                    }
                }
                stack.push({
                    hasUnbounded: false,
                    branches: [[]],
                    isLookaround,
                    start,
                });
                continue;
            }

            if (ch === "|") {
                top.branches.push([]);
                i++;
                continue;
            }

            if (ch === ")") {
                i++;
                if (stack.length > 1) {
                    const group = stack.pop();
                    const parent = stack[stack.length - 1];
                    const q = isQuantifierAt(i);
                    const snippet = pattern.slice(group.start, i + (q ? q.len : 0));
                    if (q) i += q.len;

                    if (group.hasUnbounded && !group.isLookaround) {
                        if (q && q.unbounded) {
                            if (!isSafelyDelimitedGroup(group.branches) && !highReason) {
                                highReason = `Nested unbounded quantifier: ${snippet.slice(0, 80)}`;
                            }
                        }
                        parent.hasUnbounded = true;
                    }

                    if (q && q.unbounded && !group.isLookaround) {
                        parent.hasUnbounded = true;
                        if (group.branches.length > 1 && branchesCanOverlap(group.branches) && !highReason) {
                            highReason = `Overlapping alternation under repetition: ${snippet.slice(0, 80)}`;
                        }
                    }

                    parent.branches[parent.branches.length - 1].push({
                        type: "group",
                        val: snippet,
                        q,
                        hasUnbounded: group.hasUnbounded && !group.isLookaround,
                        innerBranches: group.branches,
                        zeroWidth: group.isLookaround,
                    });
                }
                continue;
            }

            const atom = ch;
            i++;
            const q = isQuantifierAt(i);
            const zeroWidth = atom === "^" || atom === "$";
            if (q) {
                if (q.unbounded) {
                    top.hasUnbounded = true;
                    if (atom === ".") totalWildcards++;
                }
                curBranch.push({ type: "atom", val: atom, q, zeroWidth });
                i += q.len;
            } else {
                curBranch.push({ type: "atom", val: atom, q: null, zeroWidth });
            }
        }

        if (highReason) {
            return { severity: "high", reason: highReason };
        }

        const adjacentMatch = /(\.\*\??|\.\+\??)(\.\*\??|\.\+\??)|(\\w[+*]\??)(\\w[+*]\??)|(\\S[+*]\??)(\\S[+*]\??)|(\\d[+*]\??)(\\d[+*]\??)/.exec(pattern);
        if (adjacentMatch) {
            lowReason = `Adjacent overlapping unbounded quantifiers: ${adjacentMatch[0]}`;
        } else if (totalWildcards >= 3) {
            lowReason = `Pattern has ${totalWildcards} unbounded dot wildcards`;
        }

        if (lowReason) {
            return { severity: "low", reason: lowReason };
        }
        return { severity: "none", reason: "" };
    }

    // --- AST helper for Stage 7 (D31 sync XHR .open() trigger) ---

    function isSyncOpenArg(node) {
        if (!node || typeof node !== "object") return false;
        if (node.type === "Literal") {
            return node.value === false || node.value === 0;
        }
        if (node.type === "UnaryExpression" && node.operator === "!" && node.argument && node.argument.type === "Literal") {
            return Boolean(node.argument.value);
        }
        return false;
    }

    function hasSyncXhrOpen(node) {
        if (!node || typeof node !== "object") return false;
        if (
            node.type === "CallExpression" &&
            node.callee &&
            node.callee.type === "MemberExpression" &&
            !node.callee.computed &&
            node.callee.property &&
            node.callee.property.name === "open" &&
            Array.isArray(node.arguments) &&
            node.arguments.length >= 3 &&
            isSyncOpenArg(node.arguments[2])
        ) {
            return true;
        }
        const keys = Object.keys(node);
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            if (k === "parent" || k === "loc" || k === "range") continue;
            const child = node[k];
            if (Array.isArray(child)) {
                for (let j = 0; j < child.length; j++) {
                    if (hasSyncXhrOpen(child[j])) return true;
                }
            } else if (child && typeof child === "object" && child.type) {
                if (hasSyncXhrOpen(child)) return true;
            }
        }
        return false;
    }

    function resolveParser(parseOpt) {
        if (typeof parseOpt === "function") return parseOpt;
        if (parseOpt && typeof parseOpt === "object" && typeof parseOpt.parse === "function") {
            return parseOpt.parse.bind(parseOpt);
        }
        return null;
    }

    function resolveStages(stagesOpt) {
        if (!stagesOpt) return new Set([2, 3, 4, 5, 6, 7]);
        if (Array.isArray(stagesOpt)) return new Set(stagesOpt);
        if (Object.prototype.toString.call(stagesOpt) === "[object Set]") return stagesOpt;
        return new Set([2, 3, 4, 5, 6, 7]);
    }

    function validate(sieve, opts) {
        const options = opts && typeof opts === "object" ? opts : {};
        const parseFn = resolveParser(options.parse);
        const transformFn = typeof options.transform === "function" ? options.transform : null;
        const stages = resolveStages(options.stages);

        const errors = [];
        const warnings = [];
        const quarantined = [];
        const quarantinedRules = new Set();

        function addError(rule, field, stage, message, extra) {
            const entry = { rule, field, stage, message };
            if (extra) {
                if (extra.line !== undefined) entry.line = extra.line;
                if (extra.column !== undefined) entry.column = extra.column;
            }
            errors.push(entry);
            if (stage !== 2 && rule !== null && !quarantinedRules.has(rule)) {
                quarantinedRules.add(rule);
                quarantined.push(Object.assign({}, entry));
            }
        }

        function addWarning(rule, field, stage, message, extra) {
            const entry = { rule, field, stage, message };
            if (extra) {
                if (extra.severity !== undefined) entry.severity = extra.severity;
                if (extra.pattern !== undefined) entry.pattern = extra.pattern;
            }
            warnings.push(entry);
        }

        // --- Stage 2: JSON parse, root plain object, forbidden keys, at least one rule with link or img ---
        let sieveObj = sieve;
        if (typeof sieve === "string") {
            try {
                sieveObj = JSON.parse(sieve);
            } catch (err) {
                addError(null, null, 2, `Invalid JSON: ${err && err.message ? err.message : String(err)}`);
                return { ok: false, errors, warnings, quarantined };
            }
        }

        if (stages.has(2)) {
            if (!isPlainObject(sieveObj)) {
                addError(null, null, 2, "Sieve root must be a plain object");
                return { ok: false, errors, warnings, quarantined };
            }

            const forbiddenHit = findForbiddenKey(sieveObj, null, 0);
            if (forbiddenHit) {
                addError(
                    forbiddenHit.rule,
                    forbiddenHit.field,
                    2,
                    `Forbidden prototype-polluting key "${forbiddenHit.field}"`
                );
                return { ok: false, errors, warnings, quarantined };
            }

            let hasActiveMatcher = false;
            const topKeys = Object.keys(sieveObj);
            for (let i = 0; i < topKeys.length; i++) {
                const rule = sieveObj[topKeys[i]];
                if (!isPlainObject(rule) || isDateSentinel(rule)) continue;
                if (
                    (typeof rule.link === "string" && rule.link !== "") ||
                    (typeof rule.img === "string" && rule.img !== "")
                ) {
                    hasActiveMatcher = true;
                    break;
                }
            }
            if (!hasActiveMatcher) {
                addError(null, null, 2, "Sieve must contain at least one rule with a link or img pattern");
                return { ok: false, errors, warnings, quarantined };
            }
        } else if (!isPlainObject(sieveObj)) {
            return { ok: false, errors: [{ rule: null, field: null, stage: 2, message: "Sieve root must be a plain object" }], warnings, quarantined };
        }

        const ruleNames = Object.keys(sieveObj);
        for (let i = 0; i < ruleNames.length; i++) {
            const name = ruleNames[i];
            const rule = sieveObj[name];

            // --- Stage 3: Per-rule schema ---
            if (stages.has(3)) {
                if (!name.trim()) {
                    addError(name, null, 3, "Rule name must not be blank");
                } else if (LOOKALIKE_RE.test(name) && /[A-Za-z0-9._-]/.test(name)) {
                    addWarning(name, null, 3, "Rule name contains non-Latin look-alike letter(s)");
                }

                if (!isPlainObject(rule)) {
                    addError(name, null, 3, "Rule value must be a plain object");
                    continue;
                }

                const fields = Object.keys(rule);
                for (let j = 0; j < fields.length; j++) {
                    const f = fields[j];
                    if (!ALLOWED_FIELDS.has(f)) {
                        addError(name, f, 3, `Unknown rule field "${f}"`);
                        continue;
                    }
                    const v = rule[f];
                    if (STRING_FIELDS.has(f)) {
                        if (typeof v !== "string") {
                            addError(name, f, 3, `Field "${f}" must be a string`);
                        }
                    } else if (BITMASK_FIELDS.has(f)) {
                        if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 3) {
                            addError(name, f, 3, `Field "${f}" must be an integer 0..3`);
                        }
                    } else if (FLAG_FIELDS.has(f)) {
                        if (v !== 0 && v !== 1 && typeof v !== "boolean") {
                            addError(name, f, 3, `Field "${f}" must be 0, 1, or boolean`);
                        }
                    }
                }
            } else if (!isPlainObject(rule)) {
                continue;
            }

            if (isDateSentinel(rule)) {
                continue;
            }

            // --- Stage 4 (RegExp) & Stage 5 (ReDoS) ---
            const ci = typeof rule.ci === "number" && Number.isInteger(rule.ci) ? rule.ci : 0;

            for (const field of ["link", "img"]) {
                if (typeof rule[field] !== "string" || rule[field] === "") continue;
                let regexValid = true;
                if (stages.has(4)) {
                    const flags = field === "link" ? ((ci & 1) ? "i" : "") : ((ci & 2) ? "i" : "");
                    try {
                        new RegExp(rule[field], flags);
                    } catch (err) {
                        regexValid = false;
                        addError(name, field, 4, `Invalid ${field} regex: ${err && err.message ? err.message : String(err)}`);
                    }
                }
                if (regexValid && stages.has(5)) {
                    const analysis = analyzeRegex(rule[field]);
                    if (analysis.severity !== "none") {
                        addWarning(name, field, 5, `ReDoS (${analysis.severity}): ${analysis.reason}`, {
                            severity: analysis.severity,
                            pattern: rule[field],
                        });
                    }
                }
            }

            const hasResStr = typeof rule.res === "string" && rule.res !== "";
            const isResJs = hasResStr && /^:\n/.test(rule.res);

            if (hasResStr && !isResJs) {
                const lines = rule.res.indexOf("\n") > -1 ? rule.res.split(/\n+/) : [rule.res];
                const limit = Math.min(lines.length, 2);
                for (let idx = 0; idx < limit; idx++) {
                    const line = lines[idx];
                    if (!line) continue;
                    let regexValid = true;
                    if (stages.has(4)) {
                        try {
                            new RegExp(line);
                        } catch (err) {
                            regexValid = false;
                            addError(name, "res", 4, `Invalid res[${idx}] regex: ${err && err.message ? err.message : String(err)}`);
                        }
                    }
                    if (regexValid && stages.has(5)) {
                        const analysis = analyzeRegex(line);
                        if (analysis.severity !== "none") {
                            addWarning(name, "res", 5, `ReDoS (${analysis.severity}): ${analysis.reason}`, {
                                severity: analysis.severity,
                                pattern: line,
                            });
                        }
                    }
                }
            }

            // --- Stage 6 (JS syntax with injected parse) & Stage 7 (async transform dry-run) ---
            if (parseFn && (stages.has(6) || stages.has(7))) {
                const mapSyntaxError = (err, lineOffset, colOffsetOnLine1) => {
                    const rawMsg = err && err.message ? err.message : String(err);
                    if (!err || !err.loc || typeof err.loc.line !== "number" || typeof err.loc.column !== "number") {
                        return { line: null, column: null, detail: rawMsg };
                    }
                    const line = err.loc.line + lineOffset;
                    const column = err.loc.line === 1
                        ? Math.max(0, err.loc.column + colOffsetOnLine1)
                        : err.loc.column;
                    const detail = rawMsg.replace(/\(\d+:\d+\)\s*$/, `(${line}:${column})`);
                    return { line, column, detail };
                };

                if (isResJs) {
                    const resBody = rule.res.slice(2);
                    let resAst = null;
                    if (stages.has(6) || stages.has(7)) {
                        try {
                            resAst = parseFn(resBody, {
                                ecmaVersion: "latest",
                                sourceType: "script",
                                allowAwaitOutsideFunction: true,
                                allowReturnOutsideFunction: true,
                                locations: true,
                            });
                        } catch (err) {
                            if (stages.has(6)) {
                                const mapped = mapSyntaxError(err, 1, 0);
                                addError(name, "res", 6, `JS syntax error in res: ${mapped.detail}`, {
                                    line: mapped.line,
                                    column: mapped.column,
                                });
                            }
                        }
                    }

                    if (resAst && stages.has(7) && transformFn && hasSyncXhrOpen(resAst)) {
                        try {
                            const transformed = transformFn(resBody);
                            parseFn(transformed, {
                                ecmaVersion: "latest",
                                sourceType: "script",
                                allowAwaitOutsideFunction: true,
                                allowReturnOutsideFunction: true,
                            });
                        } catch (err) {
                            addWarning(name, "res", 7, `Async transform dry-run failed: ${err && err.message ? err.message : String(err)}`);
                        }
                    }
                }

                if (stages.has(6) && typeof rule.to === "string" && /^:\n/.test(rule.to)) {
                    const toBody = rule.to.slice(2);
                    try {
                        parseFn(toBody, {
                            ecmaVersion: "latest",
                            sourceType: "script",
                            allowAwaitOutsideFunction: false,
                            allowReturnOutsideFunction: true,
                            locations: true,
                        });
                    } catch (err) {
                        const mapped = mapSyntaxError(err, 1, 0);
                        addError(name, "to", 6, `JS syntax error in to: ${mapped.detail}`, {
                            line: mapped.line,
                            column: mapped.column,
                        });
                    }
                }

                if (stages.has(6) && typeof rule.url === "string" && /^:\s*\S/.test(rule.url)) {
                    const urlPrefix = "var $ = arguments; return ";
                    const urlExpr = urlPrefix + rule.url.slice(1);
                    try {
                        parseFn(urlExpr, {
                            ecmaVersion: "latest",
                            sourceType: "script",
                            allowAwaitOutsideFunction: false,
                            allowReturnOutsideFunction: true,
                            locations: true,
                        });
                    } catch (err) {
                        const mapped = mapSyntaxError(err, 0, 1 - urlPrefix.length);
                        addError(name, "url", 6, `JS syntax error in url: ${mapped.detail}`, {
                            line: mapped.line,
                            column: mapped.column,
                        });
                    }
                }
            }
        }

        return {
            ok: errors.length === 0,
            errors,
            warnings,
            quarantined,
        };
    }

    lib.sieveValidate = Object.freeze({
        validate,
        analyzeRegex,
    });
})(globalThis);
