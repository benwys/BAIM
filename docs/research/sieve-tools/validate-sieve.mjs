#!/usr/bin/env node
/**
 * validate-sieve.mjs — Static schema, regex, ReDoS, JS AST, and async_transform validator for BAIM/Imagus sieves.
 *
 * Uses zero external npm dependencies: loads vendored src/lib/acorn.min.js and
 * src/background/async_transform.js via Node vm.
 *
 * CLI usage:
 *   node docs/research/sieve-tools/validate-sieve.mjs <path-to-sieve.json> [--json] [--strict]
 */

import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../../..");

const ALLOWED_RULE_KEYS = new Set([
    "link", "img", "url", "res", "to",
    "ci", "dc", "loop", "useimg", "note", "off", "keep",
]);
const STRING_KEYS = new Set(["link", "img", "url", "res", "to", "note"]);
const BITMASK_KEYS = new Set(["ci", "dc", "loop"]);
const BOOL_INT_KEYS = new Set(["useimg", "off", "keep"]);
const FORBIDDEN_TOP_KEYS = new Set(["__proto__", "constructor", "prototype"]);

// Reborn 2026.11.29 content.js:49 trigger regex for async_transform
export const REBORN_ASYNC_TRIGGER = /\bXMLHttpRequest\b[\s\S]+\.open\([^(),]+,[^(),]+,/;

// Properties/methods missing from src/content/async_request.js (Reborn 2026.11.29)
const ASYNC_SHIM_MISSING_APIS = [
    { name: "set responseType", re: /\.responseType\s*=/ },
    { name: "responseURL", re: /\.responseURL\b/ },
    { name: "getResponseHeader", re: /\.getResponseHeader\s*\(/ },
    { name: "getAllResponseHeaders", re: /\.getAllResponseHeaders\s*\(/ },
    { name: "onreadystatechange", re: /\.onreadystatechange\b/ },
    { name: "addEventListener", re: /\.addEventListener\s*\(/ },
    { name: "overrideMimeType", re: /\.overrideMimeType\s*\(/ },
    { name: "abort()", re: /\.abort\s*\(/ },
    { name: "upload", re: /\.upload\b/ },
    { name: "onprogress", re: /\.onprogress\b/ },
];

let _runtimeCache = null;

export function loadAcornAndTransformer(repoRoot = REPO_ROOT) {
    if (_runtimeCache) return _runtimeCache;
    const acornPath = path.join(repoRoot, "src/lib/acorn.min.js");
    const transformPath = path.join(repoRoot, "src/background/async_transform.js");
    const acornSrc = fs.readFileSync(acornPath, "utf8");
    // async_transform.js is an ES module since W2-A; drop the `export` keywords so it runs as a classic vm script.
    const transformSrc = fs.readFileSync(transformPath, "utf8").replace(/^export\s+(?=(?:async\s+)?function\b|const\b|let\b|class\b)/gm, "");

    const ctx = { globalThis: null, self: null };
    ctx.globalThis = ctx;
    ctx.self = ctx;
    vm.createContext(ctx);
    vm.runInContext(acornSrc, ctx, { filename: "acorn.min.js" });
    vm.runInContext(transformSrc, ctx, { filename: "async_transform.js" });

    _runtimeCache = {
        acorn: ctx.acorn,
        transformToAsync: ctx.transformToAsync,
    };
    return _runtimeCache;
}

/**
 * Lightweight regex structural parser for static ReDoS analysis.
 * Detects:
 *  - STAR_HEIGHT_2 (high): nested unbounded quantifiers such as (a+)+, (?:[^/]+/)+, (\w+\s*)*
 *  - OVERLAPPING_ALT_LOOP (high): repeated group with alternation whose branches can overlap or repeat ambiguous wildcards
 *  - ADJACENT_UNBOUNDED (medium): directly adjacent unbounded wildcards like .*.*, .+.+, \S*\S*
 *  - MULTI_WILDCARD (low/medium): 3+ unbounded .* / .+ wildcards in one regex (polynomial backtracking on mismatch)
 */
export function analyzeRegexSafety(pattern) {
    const findings = [];
    if (typeof pattern !== "string" || !pattern) return findings;

    // Strip character classes and escaped chars into token stream with group nesting
    // Group stack tracks: { hasUnboundedInner, branchHasWildcard, branches: [tokens], start }
    const stack = [{
        hasUnbounded: false,
        branches: [[]],
        isLookaround: false,
        start: 0,
    }];

    let i = 0;
    const n = pattern.length;
    let totalWildcards = 0;

    function isQuantifierAt(idx) {
        if (idx >= n) return null;
        const ch = pattern[idx];
        if (ch === "*" || ch === "+") {
            let len = 1;
            if (pattern[idx + 1] === "?") len = 2;
            return { kind: ch, unbounded: true, len };
        }
        if (ch === "?") {
            let len = 1;
            if (pattern[idx + 1] === "?") len = 2;
            return { kind: "?", unbounded: false, len };
        }
        if (ch === "{") {
            const m = /^\{(\d+)(?:,(\d*))?\}\??/.exec(pattern.slice(idx));
            if (m) {
                const min = Number(m[1]);
                const hasComma = m[0].includes(",");
                const maxStr = m[2];
                const unbounded = hasComma && maxStr === "";
                const highBound = hasComma && maxStr !== "" && Number(maxStr) >= 20;
                return { kind: m[0], unbounded: unbounded || highBound, max: maxStr ? Number(maxStr) : (hasComma ? Infinity : min), len: m[0].length };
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
            if (q) {
                if (q.unbounded) top.hasUnbounded = true;
                curBranch.push({ type: "atom", val: atom, q });
                i += q.len;
            } else {
                curBranch.push({ type: "atom", val: atom, q: null });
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
                curBranch.push({ type: "class", val: atom, q });
                i += q.len;
            } else {
                curBranch.push({ type: "class", val: atom, q: null });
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

                if (group.hasUnbounded) {
                    if (q && q.unbounded && !group.isLookaround) {
                        // Exclude safe separator-anchored groups like (?:[^/]+/)* or (?:[\w-]+\.)+
                        // where every branch ends with a literal/class delimiter disjoint from its repeated body.
                        const looksDelimited = isSafelyDelimitedGroup(group.branches);
                        if (!looksDelimited) {
                            findings.push({
                                severity: "high",
                                code: "REDOS_NESTED_QUANTIFIER",
                                snippet: snippet.slice(0, 80),
                                message: `Nested unbounded quantifier: ${snippet.slice(0, 80)}`,
                            });
                        }
                    }
                    parent.hasUnbounded = true;
                }

                // Check overlapping alternation inside an unboundedly repeated group: e.g., (a|ab)+ or (\w|\d)+
                if (q && q.unbounded && !group.isLookaround && group.branches.length > 1) {
                    const branchStrings = group.branches.map(b => b.map(t => t.val || "").join(""));
                    const hasEmptyBranch = branchStrings.some(s => s === "");
                    const hasWildcardBranch = branchStrings.some(s => s === "." || s === ".*" || s === ".+" || s === "\\S" || s === "\\w");
                    const hasPrefixOverlap = checkSimplePrefixOverlap(branchStrings);
                    if (hasEmptyBranch || hasWildcardBranch || hasPrefixOverlap) {
                        findings.push({
                            severity: "high",
                            code: "REDOS_OVERLAPPING_ALT",
                            snippet: snippet.slice(0, 80),
                            message: `Potentially overlapping alternation under unbounded quantifier: ${snippet.slice(0, 80)}`,
                        });
                    }
                }

                parent.branches[parent.branches.length - 1].push({
                    type: "group",
                    val: snippet,
                    q,
                });
            }
            continue;
        }

        const atom = ch;
        i++;
        const q = isQuantifierAt(i);
        if (q) {
            if (q.unbounded) {
                top.hasUnbounded = true;
                if (atom === ".") totalWildcards++;
            }
            curBranch.push({ type: "atom", val: atom, q });
            i += q.len;
        } else {
            curBranch.push({ type: "atom", val: atom, q: null });
        }
    }

    // Check directly adjacent unbounded tokens with identical/wildcard charsets in any branch
    // (Simple pass on top-level & flat pattern)
    const adjacentMatch = /(\.\*\??|\.\+\??)(\.\*\??|\.\+\??)|(\\w[+*]\??)(\\w[+*]\??)|(\\S[+*]\??)(\\S[+*]\??)|(\\d[+*]\??)(\\d[+*]\??)/.exec(pattern);
    if (adjacentMatch) {
        findings.push({
            severity: "medium",
            code: "REDOS_ADJACENT_UNBOUNDED",
            snippet: adjacentMatch[0],
            message: `Directly adjacent overlapping unbounded quantifiers: ${adjacentMatch[0]}`,
        });
    }

    if (totalWildcards >= 3) {
        findings.push({
            severity: "low",
            code: "REDOS_MULTI_WILDCARD",
            snippet: `${totalWildcards} wildcards (.* / .+)`,
            message: `Pattern has ${totalWildcards} unbounded dot wildcards (polynomial backtracking risk on mismatch)`,
        });
    }

    return findings;
}

function charClassContainsChar(clsLiteral, ch) {
    // clsLiteral is "[...]" or "[^...]"
    const negated = clsLiteral.startsWith("[^");
    const body = clsLiteral.slice(negated ? 2 : 1, -1);
    const code = ch.charCodeAt(0);
    let matched = false;
    for (let i = 0; i < body.length; i++) {
        if (body[i] === "\\") {
            const esc = body[i + 1];
            i++;
            if (esc === "d" && code >= 48 && code <= 57) matched = true;
            else if (esc === "w" && /[A-Za-z0-9_]/.test(ch)) matched = true;
            else if (esc === "s" && /\s/.test(ch)) matched = true;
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

/**
 * Heuristic: returns true if a single-branch repeated group is safely delimited by a literal
 * character provably disjoint from its repeated body (e.g., (?:[^/]+/)*, (?:[A-Za-z0-9_]+-)+, (?:,\d+)*).
 */
function isSafelyDelimitedGroup(branches) {
    if (branches.length !== 1) return false;
    const tokens = branches[0];
    if (tokens.length < 2) return false;
    const unbounded = tokens.filter(t => t.q && t.q.unbounded);
    if (unbounded.length < 1 || unbounded.length > 2) return false;

    const first = tokens[0];
    const last = tokens[tokens.length - 1];

    const extractLit = (tok) => {
        if (!tok || tok.type !== "atom") return null;
        if (tok.q && (tok.q.kind === "?" || tok.q.kind === "*")) return null; // optional delimiter breaks disjointness!
        if (tok.val.startsWith("\\") && tok.val.length === 2 && !/[dDwWsSbB]/.test(tok.val[1])) {
            return tok.val[1];
        }
        if (tok.val.length === 1 && !/[.^$]/.test(tok.val)) return tok.val;
        return null;
    };

    const disjointFrom = (bodyTok, litChar) => {
        if (!bodyTok || !litChar) return false;
        if (bodyTok.type === "class") {
            return !charClassContainsChar(bodyTok.val, litChar);
        }
        if (bodyTok.type === "atom") {
            if (bodyTok.val === "\\d") return !/\d/.test(litChar);
            if (bodyTok.val === "\\w") return !/\w/.test(litChar);
            if (bodyTok.val === "\\S") return /\s/.test(litChar);
            if (bodyTok.val === "\\s") return !/\s/.test(litChar);
        }
        if (bodyTok.type === "group") {
            // e.g. (\d+x\d+) delimited by literal ','
            if (litChar === "," && /^\([\d\\+x]+\)$/.test(bodyTok.val)) return true;
        }
        return false;
    };

    if (tokens.length === 2) {
        const l1 = extractLit(last);
        if (l1 && disjointFrom(first, l1)) return true;
        const l0 = extractLit(first);
        if (l0 && disjointFrom(last, l0)) return true;
    }
    return false;
}

function checkSimplePrefixOverlap(branchStrings) {
    const clean = branchStrings.filter(s => s.length > 0 && /^[a-zA-Z0-9._-]+$/.test(s));
    for (let i = 0; i < clean.length; i++) {
        for (let j = i + 1; j < clean.length; j++) {
            if (clean[i] === clean[j] || clean[i].startsWith(clean[j]) || clean[j].startsWith(clean[i])) {
                return true;
            }
        }
    }
    return false;
}

/**
 * Validate a parsed sieve object (or raw JSON text).
 * Returns structured report with errors, warnings, and per-rule diagnostics.
 */
export function validateSieve(input, options = {}) {
    const {
        maxBytes = 8 * 1024 * 1024,
        repoRoot = REPO_ROOT,
        checkAsyncTransform = true,
        checkRedos = true,
    } = options;

    const report = {
        ok: true,
        byteLength: null,
        totalKeys: 0,
        activeRules: 0,
        disabledRules: 0,
        metadataEntries: [],
        errors: [],
        warnings: [],
        stats: {
            jsRulesTotal: 0,
            resJsCount: 0,
            resRegexCount: 0,
            toJsCount: 0,
            urlJsCount: 0,
            xhrInRes: 0,
            syncXhrInRes: 0,
            xhrInTo: 0,
            xhrInUrl: 0,
            asyncTriggerMatched: 0,
            asyncTriggerMissedSyncXhr: 0,
            asyncTransformOk: 0,
            asyncTransformErrors: 0,
            asyncShimGaps: 0,
            evalInRules: 0,
            awaitKeywordInRes: 0,
            redosHigh: 0,
            redosMedium: 0,
            redosLow: 0,
        },
        details: {
            asyncTriggerMissed: [],
            asyncTransformErrors: [],
            asyncShimGaps: [],
            xhrInToOrUrl: [],
            evalRules: [],
            redosFindings: [],
            urlNewlineAsiRisk: [],
        },
    };

    let sieveObj = input;
    if (typeof input === "string") {
        report.byteLength = Buffer.byteLength(input, "utf8");
        if (report.byteLength > maxBytes) {
            report.ok = false;
            report.errors.push({ rule: null, code: "MAX_BYTES_EXCEEDED", message: `Size ${report.byteLength} exceeds ${maxBytes} bytes` });
            return report;
        }
        try {
            sieveObj = JSON.parse(input);
        } catch (err) {
            report.ok = false;
            report.errors.push({ rule: null, code: "INVALID_JSON", message: err.message });
            return report;
        }
    }

    if (!sieveObj || typeof sieveObj !== "object" || Array.isArray(sieveObj)) {
        report.ok = false;
        report.errors.push({ rule: null, code: "INVALID_ROOT", message: "Sieve root must be a plain JSON object" });
        return report;
    }

    const { acorn, transformToAsync } = loadAcornAndTransformer(repoRoot);
    const keys = Object.keys(sieveObj);
    report.totalKeys = keys.length;

    for (const ruleName of keys) {
        if (FORBIDDEN_TOP_KEYS.has(ruleName)) {
            report.ok = false;
            report.errors.push({ rule: ruleName, code: "FORBIDDEN_KEY", message: `Prototype-polluting key "${ruleName}"` });
            continue;
        }

        const rule = sieveObj[ruleName];

        // Legacy Imagus Mod top-level string date metadata
        if (ruleName === "date" && typeof rule === "string") {
            report.metadataEntries.push({ key: ruleName, format: "top-level-string", value: rule });
            continue;
        }

        if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
            report.ok = false;
            report.errors.push({ rule: ruleName, code: "INVALID_RULE_TYPE", message: `Rule value must be an object, got ${Array.isArray(rule) ? "array" : typeof rule}` });
            continue;
        }

        // RuBoard / Reborn date sentinel rule: { "2026-11-15": { "link": "^sieve_date$", "note": "" } }
        if (rule.link === "^sieve_date$") {
            report.metadataEntries.push({ key: ruleName, format: "sieve_date-sentinel", value: ruleName });
            continue;
        }

        // Unknown keys & field types
        for (const k of Object.keys(rule)) {
            if (!ALLOWED_RULE_KEYS.has(k)) {
                report.warnings.push({ rule: ruleName, code: "UNKNOWN_FIELD", message: `Unknown field "${k}"` });
                continue;
            }
            const v = rule[k];
            if (STRING_KEYS.has(k) && typeof v !== "string") {
                report.ok = false;
                report.errors.push({ rule: ruleName, code: "INVALID_FIELD_TYPE", message: `Field "${k}" must be string, got ${typeof v}` });
            } else if (BITMASK_KEYS.has(k)) {
                if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 3) {
                    report.ok = false;
                    report.errors.push({ rule: ruleName, code: "INVALID_BITMASK", message: `Field "${k}" must be integer 0..3, got ${JSON.stringify(v)}` });
                }
            } else if (BOOL_INT_KEYS.has(k)) {
                if (v !== 0 && v !== 1 && typeof v !== "boolean") {
                    report.warnings.push({ rule: ruleName, code: "UNUSUAL_FLAG", message: `Field "${k}" expected 0|1|boolean, got ${JSON.stringify(v)}` });
                }
            }
        }

        if (rule.off) report.disabledRules++;
        else report.activeRules++;

        // Inert rule check (matches cacheSieve filter)
        if ((!rule.link && !rule.img) || (rule.img && !rule.to && !rule.res)) {
            report.warnings.push({ rule: ruleName, code: "INERT_RULE", message: "Rule skipped by cacheSieve (missing link/img or img without to/res)" });
        }

        // Compile regexes: link, img, non-JS res
        for (const field of ["link", "img"]) {
            if (typeof rule[field] === "string" && rule[field] !== "") {
                const ciFlag = field === "link" ? ((rule.ci || 0) & 1 ? "i" : "") : ((rule.ci || 0) & 2 ? "i" : "");
                try {
                    new RegExp(rule[field], ciFlag);
                } catch (err) {
                    report.ok = false;
                    report.errors.push({ rule: ruleName, code: "INVALID_REGEX", message: `Invalid ${field} regex: ${err.message}` });
                }
                if (checkRedos) {
                    const rf = analyzeRegexSafety(rule[field]);
                    for (const f of rf) {
                        if (f.severity === "high") report.stats.redosHigh++;
                        else if (f.severity === "medium") report.stats.redosMedium++;
                        else report.stats.redosLow++;
                        report.details.redosFindings.push({ rule: ruleName, field, off: !!rule.off, ...f });
                    }
                }
            }
        }

        let ruleHasJs = false;

        // Validate `res`
        if (typeof rule.res === "string" && rule.res !== "") {
            if (/^:\n/.test(rule.res)) {
                ruleHasJs = true;
                report.stats.resJsCount++;
                const body = rule.res.slice(2);
                let parsedAst = null;
                try {
                    parsedAst = acorn.parse(body, {
                        ecmaVersion: "latest",
                        sourceType: "script",
                        allowAwaitOutsideFunction: true,
                        allowReturnOutsideFunction: true,
                        ranges: true,
                    });
                } catch (err) {
                    // Retry as module (how Reborn's async_transform parses it) to note strict-mode/module differences
                    try {
                        parsedAst = acorn.parse(body, {
                            ecmaVersion: "latest",
                            sourceType: "module",
                            allowAwaitOutsideFunction: true,
                            allowReturnOutsideFunction: true,
                            ranges: true,
                        });
                    } catch (err2) {
                        report.ok = false;
                        report.errors.push({ rule: ruleName, code: "INVALID_RES_JS", message: `Syntax error in res JS: ${err.message}` });
                    }
                }

                if (parsedAst) {
                    const hasAwait = /\bawait\b/.test(body);
                    if (hasAwait) report.stats.awaitKeywordInRes++;

                    if (/\beval\s*\(|\bnew\s+Function\s*\(|\bFunction\s*\(/.test(body)) {
                        report.stats.evalInRules++;
                        report.details.evalRules.push({ rule: ruleName, field: "res" });
                    }

                    const hasXhr = /\bXMLHttpRequest\b/.test(body);
                    if (hasXhr) {
                        report.stats.xhrInRes++;
                        // Detect sync XHR: .open(arg1, arg2, false|0|!1)
                        const hasSyncXhr = /\.open\s*\([^;]*,\s*(?:false|0|!1)\s*(?:,|\))/.test(body);
                        if (hasSyncXhr) report.stats.syncXhrInRes++;

                        const triggerMatches = REBORN_ASYNC_TRIGGER.test(body);
                        if (triggerMatches) {
                            report.stats.asyncTriggerMatched++;
                        } else if (hasSyncXhr) {
                            report.stats.asyncTriggerMissedSyncXhr++;
                            report.details.asyncTriggerMissed.push({ rule: ruleName, field: "res" });
                            report.warnings.push({
                                rule: ruleName,
                                code: "ASYNC_TRIGGER_MISS",
                                message: "Rule uses sync XMLHttpRequest but Reborn's content.js trigger regex does NOT match (e.g. parens inside .open() args)",
                            });
                        }

                        // Check missing shim APIs in async_request.js
                        const missingApis = [];
                        for (const api of ASYNC_SHIM_MISSING_APIS) {
                            if (api.re.test(body)) missingApis.push(api.name);
                        }
                        if (missingApis.length > 0 && (triggerMatches || hasSyncXhr)) {
                            report.stats.asyncShimGaps++;
                            report.details.asyncShimGaps.push({ rule: ruleName, apis: missingApis, triggered: triggerMatches });
                        }

                        if (checkAsyncTransform && (triggerMatches || hasSyncXhr)) {
                            try {
                                const out = transformToAsync(body);
                                // Verify transformed output is valid AsyncFunction body
                                acorn.parse(out, {
                                    ecmaVersion: "latest",
                                    sourceType: "script",
                                    allowAwaitOutsideFunction: true,
                                    allowReturnOutsideFunction: true,
                                });
                                report.stats.asyncTransformOk++;
                            } catch (err) {
                                report.stats.asyncTransformErrors++;
                                report.details.asyncTransformErrors.push({
                                    rule: ruleName,
                                    triggered: triggerMatches,
                                    error: err.message,
                                });
                                report.warnings.push({
                                    rule: ruleName,
                                    code: "ASYNC_TRANSFORM_FAIL",
                                    message: `async_transform.js failed: ${err.message}`,
                                });
                            }
                        }
                    }
                }
            } else {
                // Non-JS regex res (1 or 2 lines)
                report.stats.resRegexCount++;
                const lines = rule.res.indexOf("\n") > -1 ? rule.res.split(/\n+/) : [rule.res];
                for (let idx = 0; idx < Math.min(lines.length, 2); idx++) {
                    if (!lines[idx]) continue;
                    try {
                        new RegExp(lines[idx]);
                    } catch (err) {
                        report.ok = false;
                        report.errors.push({ rule: ruleName, code: "INVALID_RES_REGEX", message: `Invalid res[${idx}] regex: ${err.message}` });
                    }
                    if (checkRedos) {
                        const rf = analyzeRegexSafety(lines[idx]);
                        for (const f of rf) {
                            if (f.severity === "high") report.stats.redosHigh++;
                            else if (f.severity === "medium") report.stats.redosMedium++;
                            else report.stats.redosLow++;
                            report.details.redosFindings.push({ rule: ruleName, field: `res[${idx}]`, off: !!rule.off, ...f });
                        }
                    }
                }
            }
        }

        // Validate `to` (JS when starting with `:\n`)
        if (typeof rule.to === "string" && /^:\n\s*\S/.test(rule.to)) {
            ruleHasJs = true;
            report.stats.toJsCount++;
            const body = rule.to.slice(1);
            try {
                acorn.parse(body, {
                    ecmaVersion: "latest",
                    sourceType: "script",
                    allowAwaitOutsideFunction: false,
                    allowReturnOutsideFunction: true,
                });
            } catch (err) {
                report.ok = false;
                report.errors.push({ rule: ruleName, code: "INVALID_TO_JS", message: `Syntax error in to JS: ${err.message}` });
            }
            if (/\bXMLHttpRequest\b/.test(body)) {
                report.stats.xhrInTo++;
                report.details.xhrInToOrUrl.push({ rule: ruleName, field: "to" });
            }
            if (/\beval\s*\(|\bnew\s+Function\s*\(|\bFunction\s*\(/.test(body)) {
                report.stats.evalInRules++;
                report.details.evalRules.push({ rule: ruleName, field: "to" });
            }
        }

        // Validate `url` (inline JS expression when starting with `:`)
        if (typeof rule.url === "string" && /^:\s*\S/.test(rule.url)) {
            ruleHasJs = true;
            report.stats.urlJsCount++;
            const body = rule.url.slice(1);
            if (/^\n/.test(body)) {
                report.details.urlNewlineAsiRisk.push(ruleName);
            }
            try {
                // content.js:1463 compiles as Function("var $ = arguments; return " + rule.url.slice(1))
                acorn.parse("var $ = arguments; return " + body, {
                    ecmaVersion: "latest",
                    sourceType: "script",
                    allowAwaitOutsideFunction: false,
                    allowReturnOutsideFunction: true,
                });
            } catch (err) {
                report.ok = false;
                report.errors.push({ rule: ruleName, code: "INVALID_URL_JS", message: `Syntax error in url JS: ${err.message}` });
            }
            if (/\bXMLHttpRequest\b/.test(body)) {
                report.stats.xhrInUrl++;
                report.details.xhrInToOrUrl.push({ rule: ruleName, field: "url" });
            }
            if (/\beval\s*\(|\bnew\s+Function\s*\(|\bFunction\s*\(/.test(body)) {
                report.stats.evalInRules++;
                report.details.evalRules.push({ rule: ruleName, field: "url" });
            }
        }

        if (ruleHasJs) report.stats.jsRulesTotal++;
    }

    if (report.activeRules === 0) {
        report.ok = false;
        report.errors.push({ rule: null, code: "NO_ACTIVE_RULES", message: "Sieve contains zero active rules" });
    }

    return report;
}

// CLI entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
    const args = process.argv.slice(2);
    const jsonFlag = args.includes("--json");
    const strictFlag = args.includes("--strict");
    const target = args.find(a => !a.startsWith("--"));
    if (!target) {
        console.error("Usage: node validate-sieve.mjs <sieve.json> [--json] [--strict]");
        process.exit(2);
    }
    const raw = fs.readFileSync(target, "utf8");
    const result = validateSieve(raw);
    if (jsonFlag) {
        console.log(JSON.stringify(result, null, 2));
    } else {
        console.log(`File: ${target}`);
        console.log(`Status: ${result.ok ? "VALID" : "INVALID"} | Bytes: ${result.byteLength} | Keys: ${result.totalKeys} (active: ${result.activeRules}, off: ${result.disabledRules}, meta: ${result.metadataEntries.length})`);
        console.log(`JS rules: ${result.stats.jsRulesTotal} (res: ${result.stats.resJsCount}, to: ${result.stats.toJsCount}, url: ${result.stats.urlJsCount}) | res regex: ${result.stats.resRegexCount}`);
        console.log(`XHR: res=${result.stats.xhrInRes} (sync=${result.stats.syncXhrInRes}), to=${result.stats.xhrInTo}, url=${result.stats.xhrInUrl}`);
        console.log(`async_transform: matched=${result.stats.asyncTriggerMatched}, missedSync=${result.stats.asyncTriggerMissedSyncXhr}, ok=${result.stats.asyncTransformOk}, fail=${result.stats.asyncTransformErrors}, shimGaps=${result.stats.asyncShimGaps}`);
        console.log(`ReDoS findings: high=${result.stats.redosHigh}, medium=${result.stats.redosMedium}, low=${result.stats.redosLow}`);
        console.log(`Errors: ${result.errors.length} | Warnings: ${result.warnings.length}`);
        for (const e of result.errors.slice(0, 20)) console.log(`  [ERROR] ${e.rule ?? "<root>"}: ${e.code} — ${e.message}`);
        for (const w of result.warnings.slice(0, 20)) console.log(`  [WARN]  ${w.rule ?? "<root>"}: ${w.code} — ${w.message}`);
    }
    if (!result.ok || (strictFlag && result.warnings.length > 0)) {
        process.exit(1);
    }
}
