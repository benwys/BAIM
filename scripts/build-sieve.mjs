#!/usr/bin/env node
/**
 * Reproducible BAIM bundled-sieve builder (SPEC §6.10).
 *
 * Reads pinned upstream inputs from sieve/ and produces canonical pretty JSON:
 *   - src/data/sieve.json
 *   - src/data/sieve-meta.json
 *
 * Usage:
 *   node scripts/build-sieve.mjs [--profile=sfw|full] [--out=path] [--meta=path] [--dry-run]
 */

import { compileHeaderTable } from "../src/background/headers.mjs";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const FIELD_ORDER = ["link", "img", "url", "res", "to", "ci", "dc", "loop", "useimg", "off", "note"];
const HEAD_HANDLERS = ["[Google_Images]", "[data:image]", "[HLS_Player]", "[EXT]"];
const TAIL_CATCHALLS = [
    "[Resize]",
    "[Audio Formats]",
    "[Video_formats]",
    "[LinkedMedia]",
    "[Local_Files]",
    "[phpGraphy]",
    "[WordPress]",
    "[Chevereto]",
    "[MediaGrabber]",
];
const NSFW_TAG_RE = /##[A-Za-z]*X\b/;

function sha256Hex(input) {
    return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function isDateSentinel(key, rule) {
    return (key === "date" && typeof rule === "string") ||
        Boolean(rule && typeof rule === "object" && rule.link === "^sieve_date$");
}

function canonicalizeRule(rule) {
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) return rule;
    const out = {};
    for (const k of FIELD_ORDER) {
        if (Object.hasOwn(rule, k) && rule[k] !== undefined) {
            out[k] = rule[k];
        }
    }
    for (const k of Object.keys(rule)) {
        if (!Object.hasOwn(out, k) && rule[k] !== undefined) {
            out[k] = rule[k];
        }
    }
    return out;
}

function loadValidatorAndTransform() {
    const ctx = vm.createContext({
        Object, Array, String, Number, Boolean, RegExp, Set, Map, JSON, Math, Error, TypeError,
    });
    const acornPath = path.join(REPO_ROOT, "src/lib/acorn.js");
    const nsPath = path.join(REPO_ROOT, "src/shared/ns.js");
    const valPath = path.join(REPO_ROOT, "src/shared/sieve-validate.js");
    const txPath = path.join(REPO_ROOT, "src/background/async_transform.js");

    vm.runInContext(fs.readFileSync(acornPath, "utf8"), ctx, { filename: acornPath });
    vm.runInContext(fs.readFileSync(nsPath, "utf8"), ctx, { filename: nsPath });
    vm.runInContext(fs.readFileSync(valPath, "utf8"), ctx, { filename: valPath });

    // Load async_transform.js into the same VM context so it sees vendored acorn.
    const txRaw = fs.readFileSync(txPath, "utf8")
        .replace(/^\s*export\s+function\s+(?=(?:transformToAsync|needsAsyncTransform)\b)/gm, "function ");
    vm.runInContext(`${txRaw}\nglobalThis.__transformToAsync = transformToAsync;`, ctx, { filename: txPath });

    if (!ctx.acorn?.parse || !ctx.BAIM?.lib?.sieveValidate?.validate) {
        throw new Error("Failed to load vendored acorn and BAIM.lib.sieveValidate");
    }

    return {
        parse: (code, opts) => ctx.acorn.parse(code, opts),
        transform: (code) => ctx.__transformToAsync(code),
        validate: (sieve, opts) => ctx.BAIM.lib.sieveValidate.validate(sieve, opts),
    };
}

function parseArgs(argv) {
    let profile = "sfw";
    let outPath = path.join(REPO_ROOT, "src/data/sieve.json");
    let metaPath = path.join(REPO_ROOT, "src/data/sieve-meta.json");
    let dryRun = false;

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === "--dry-run") {
            dryRun = true;
        } else if (arg.startsWith("--profile=")) {
            profile = arg.slice("--profile=".length);
        } else if (arg === "--profile" && argv[i + 1]) {
            profile = argv[++i];
        } else if (arg.startsWith("--out=")) {
            outPath = path.resolve(argv[i].slice("--out=".length));
        } else if (arg === "--out" && argv[i + 1]) {
            outPath = path.resolve(argv[++i]);
        } else if (arg.startsWith("--meta=")) {
            metaPath = path.resolve(argv[i].slice("--meta=".length));
        } else if (arg === "--meta" && argv[i + 1]) {
            metaPath = path.resolve(argv[++i]);
        } else {
            throw new Error(`Unknown argument: ${arg}`);
        }
    }

    if (profile !== "sfw" && profile !== "full") {
        throw new Error(`Unsupported --profile "${profile}" (expected "sfw" or "full")`);
    }

    return { profile, outPath, metaPath, dryRun };
}

function loadJson(filePath) {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function applyPatches(entries, patches) {
    const patchesApplied = [];
    const renames = {};

    let list = entries.map(([name, rule]) => [name, { ...rule }]);

    for (const patch of patches) {
        if (patch.kind === "rename") {
            const idx = list.findIndex(([name]) => name === patch.from);
            if (idx === -1) {
                if (patch.optional) continue;
                throw new Error(`Patch "${patch.id}" failed: rule "${patch.from}" not found`);
            }
            if (list.some(([name]) => name === patch.to)) {
                throw new Error(`Patch "${patch.id}" failed: target name "${patch.to}" already exists`);
            }
            list[idx] = [patch.to, list[idx][1]];
            renames[patch.from] = patch.to;
            patchesApplied.push(patch.id);
        } else if (patch.kind === "replace" || patch.kind === "replaceAll") {
            const idx = list.findIndex(([name]) => name === patch.rule);
            if (idx === -1) {
                if (patch.optional) continue;
                throw new Error(`Patch "${patch.id}" failed: rule "${patch.rule}" not found`);
            }
            const [, rule] = list[idx];
            const current = rule[patch.field];
            if (typeof current !== "string" || !current.includes(patch.find)) {
                if (patch.optional) continue;
                throw new Error(`Patch "${patch.id}" failed: pattern not found in ${patch.rule}.${patch.field}`);
            }
            rule[patch.field] = patch.kind === "replaceAll"
                ? current.replaceAll(patch.find, patch.replace)
                : current.replace(patch.find, patch.replace);
            patchesApplied.push(patch.id);
        } else {
            throw new Error(`Unknown patch kind "${patch.kind}" in patch "${patch.id}"`);
        }
    }

    return { entries: list, patchesApplied, renames };
}

function orderEntries(entries, dateSentinel) {
    const headSet = new Set(HEAD_HANDLERS);
    const tailSet = new Set(TAIL_CATCHALLS);
    const byName = new Map(entries);

    const ordered = {};
    if (dateSentinel) {
        ordered[dateSentinel.key] = canonicalizeRule(dateSentinel.rule);
    }

    // 1. Head handlers first, in canonical head priority order
    for (const h of HEAD_HANDLERS) {
        if (byName.has(h)) {
            ordered[h] = canonicalizeRule(byName.get(h));
        }
    }

    // 2. Site-specific rules in upstream order
    for (const [name, rule] of entries) {
        if (headSet.has(name) || tailSet.has(name)) continue;
        ordered[name] = canonicalizeRule(rule);
    }

    // 3. Generic catch-all rules last, in canonical tail priority order
    for (const t of TAIL_CATCHALLS) {
        if (byName.has(t)) {
            ordered[t] = canonicalizeRule(byName.get(t));
        }
    }

    return ordered;
}

const FORBIDDEN_EVAL_IDENTIFIERS = new Set([
    "eval",
    "Function",
    "AsyncFunction",
    "GeneratorFunction",
    "AsyncGeneratorFunction",
    "execScript",
    "importScripts",
]);
const FORBIDDEN_MEMBER_PROPS = new Set([
    ...FORBIDDEN_EVAL_IDENTIFIERS,
    "constructor",
]);

function staticMemberPropertyName(memberNode) {
    if (!memberNode || memberNode.type !== "MemberExpression") return null;
    const prop = memberNode.property;
    if (!prop) return null;
    if (!memberNode.computed && prop.type === "Identifier") {
        return prop.name;
    }
    if (memberNode.computed && prop.type === "Literal" && typeof prop.value === "string") {
        return prop.value;
    }
    if (
        memberNode.computed &&
        prop.type === "TemplateLiteral" &&
        Array.isArray(prop.expressions) &&
        prop.expressions.length === 0
    ) {
        return prop.quasis?.[0]?.value?.cooked ?? null;
    }
    return null;
}

function isDocumentObject(node) {
    if (!node) return false;
    if (node.type === "Identifier" && node.name === "document") return true;
    if (node.type === "MemberExpression") {
        return staticMemberPropertyName(node) === "document";
    }
    return false;
}

function walkAst(node, visit, parent = null, key = null) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
        for (const child of node) {
            walkAst(child, visit, parent, key);
        }
        return;
    }
    if (typeof node.type !== "string") return;
    visit(node, parent, key);
    for (const k of Object.keys(node)) {
        if (k === "start" || k === "end" || k === "loc" || k === "range" || k === "parent") continue;
        const child = node[k];
        if (child && typeof child === "object") {
            walkAst(child, visit, node, k);
        }
    }
}

function parseRuleJsField(parse, field, raw) {
    if (typeof raw !== "string") return null;
    if (field === "res" && /^:\n/.test(raw)) {
        return parse(raw.slice(2), {
            ecmaVersion: "latest",
            sourceType: "script",
            allowAwaitOutsideFunction: true,
            allowReturnOutsideFunction: true,
            locations: true,
        });
    }
    if (field === "to" && /^:\n/.test(raw)) {
        return parse(raw.slice(2), {
            ecmaVersion: "latest",
            sourceType: "script",
            allowAwaitOutsideFunction: false,
            allowReturnOutsideFunction: true,
            locations: true,
        });
    }
    if (field === "url" && /^:\s*\S/.test(raw)) {
        return parse("var $ = arguments; return " + raw.slice(1), {
            ecmaVersion: "latest",
            sourceType: "script",
            allowAwaitOutsideFunction: false,
            allowReturnOutsideFunction: true,
            locations: true,
        });
    }
    return null;
}

// F145: Reject any dynamic code evaluation / remote-code execution constructs in bundled JS rules.
export function findDynamicEvalFindings(rules, parse) {
    const parseFn = typeof parse === "function" ? parse : loadValidatorAndTransform().parse;
    const findings = [];

    for (const [name, rule] of Object.entries(rules || {})) {
        if (!rule || typeof rule !== "object" || Array.isArray(rule) || isDateSentinel(name, rule)) {
            continue;
        }
        for (const field of ["url", "res", "to"]) {
            let ast;
            try {
                ast = parseRuleJsField(parseFn, field, rule[field]);
            } catch {
                // Stage 6 validation reports syntax errors separately.
                continue;
            }
            if (!ast) continue;

            const seen = new Set();
            const record = (node, reason) => {
                const line = node?.loc?.start?.line ?? null;
                const dedupKey = `${line}:${reason}`;
                if (seen.has(dedupKey)) return;
                seen.add(dedupKey);
                findings.push({ rule: name, field, line, reason });
            };

            walkAst(ast, (node, parent, key) => {
                if (node.type === "ImportExpression") {
                    record(node, "dynamic import()");
                    return;
                }
                if (node.type === "Identifier") {
                    const isNonRef =
                        (parent?.type === "MemberExpression" && key === "property" && !parent.computed) ||
                        (parent?.type === "Property" && key === "key" && !parent.computed && !parent.shorthand) ||
                        (parent?.type === "MethodDefinition" && key === "key" && !parent.computed) ||
                        (parent?.type === "LabeledStatement" && key === "label") ||
                        ((parent?.type === "BreakStatement" || parent?.type === "ContinueStatement") && key === "label");
                    if (!isNonRef && FORBIDDEN_EVAL_IDENTIFIERS.has(node.name)) {
                        record(node, `forbidden identifier "${node.name}"`);
                    }
                    return;
                }
                if (node.type === "MemberExpression") {
                    const prop = staticMemberPropertyName(node);
                    if (prop && FORBIDDEN_MEMBER_PROPS.has(prop)) {
                        record(node, `forbidden member access ".${prop}"`);
                    }
                    return;
                }
                if (node.type === "CallExpression") {
                    const calleeName = node.callee?.type === "Identifier"
                        ? node.callee.name
                        : staticMemberPropertyName(node.callee);
                    if ((calleeName === "setTimeout" || calleeName === "setInterval") && node.arguments.length > 0) {
                        const arg0 = node.arguments[0];
                        if (
                            arg0 &&
                            arg0.type !== "FunctionExpression" &&
                            arg0.type !== "ArrowFunctionExpression" &&
                            arg0.type !== "Identifier"
                        ) {
                            record(node, `${calleeName}() with non-function first argument (${arg0.type})`);
                        }
                    }
                    if (node.callee?.type === "MemberExpression") {
                        const prop = staticMemberPropertyName(node.callee);
                        if ((prop === "write" || prop === "writeln") && isDocumentObject(node.callee.object)) {
                            record(node, `document.${prop}()`);
                        }
                    }
                }
            });
        }
    }

    return findings;
}

export function checkNoDynamicEval(rules, parse) {
    const findings = findDynamicEvalFindings(rules, parse);
    if (findings.length > 0) {
        const summary = findings
            .map((f) => `  ${f.rule}.${f.field}${f.line ? `:${f.line}` : ""}: ${f.reason}`)
            .join("\n");
        throw new Error(`Dynamic code evaluation forbidden in bundled sieve (${findings.length} finding(s)):\n${summary}`);
    }
}

// S4 §3.1: check only rules that survive this profile, including custom rules.
// Validate the shipped table with the same allow-list as the Firefox listener.
export function checkHeaderCoverage(rules, table) {
    const { entries } = compileHeaderTable(table);
    const unsupported = new Set(table.unsupported);
    const missing = new Set();
    for (const [name, rule] of Object.entries(rules)) {
        for (const [field, value] of Object.entries(rule)) {
            if (field === "note" || typeof value !== "string") continue;
            for (const [, marker] of value.matchAll(/#([a-z0-9_]+_header)\b/g)) {
                if (!entries.has(marker) && !unsupported.has(marker)) {
                    missing.add(`${name}.${field}: #${marker}`);
                }
            }
        }
    }
    if (missing.size) {
        throw new Error(`Unclassified marker(s) in bundled sieve. Update src/data/sieve-headers.json:\n${[...missing].join("\n")}`);
    }
}

export function buildBundledSieve({
    profile = "sfw",
    outPath,
    metaPath,
    dryRun = false,
    upstreamRaw: upstreamRawOverride = null,
    upstreamMetaOverride = null,
    allowValidationErrors = false,
} = {}) {
    const sieveDir = path.join(REPO_ROOT, "sieve");
    const baseUpstreamMeta = loadJson(path.join(sieveDir, "upstream.json"));
    const upstreamMeta = upstreamMetaOverride
        ? { ...baseUpstreamMeta, ...upstreamMetaOverride }
        : baseUpstreamMeta;
    const allowlist = new Set(loadJson(path.join(sieveDir, "allowlist.json")));
    const dropList = new Set(loadJson(path.join(sieveDir, "drop.json")));
    const patches = loadJson(path.join(sieveDir, "patches.json"));

    const customRulesPath = path.join(sieveDir, "custom-rules.json");
    const customRulesObj = fs.existsSync(customRulesPath) ? loadJson(customRulesPath) : {};
    if (!customRulesObj || typeof customRulesObj !== "object" || Array.isArray(customRulesObj)) {
        throw new Error("sieve/custom-rules.json must be a JSON object");
    }

    const baselinePath = path.join(sieveDir, "redos-baseline.json");
    const baseline = fs.existsSync(baselinePath) ? loadJson(baselinePath) : [];
    if (!Array.isArray(baseline)) {
        throw new Error("sieve/redos-baseline.json must be a JSON array");
    }

    let upstreamRaw;
    if (typeof upstreamRawOverride === "string") {
        upstreamRaw = upstreamRawOverride;
    } else {
        const upstreamFilePath = path.join(sieveDir, upstreamMeta.file);
        upstreamRaw = fs.readFileSync(upstreamFilePath, "utf8");
        const actualInputSha = sha256Hex(upstreamRaw);
        if (upstreamMeta.sha256 && actualInputSha !== upstreamMeta.sha256) {
            throw new Error(
                `Upstream snapshot SHA-256 mismatch: expected ${upstreamMeta.sha256}, got ${actualInputSha}`
            );
        }
    }

    const upstreamObj = JSON.parse(upstreamRaw);
    if (!upstreamObj || typeof upstreamObj !== "object" || Array.isArray(upstreamObj)) {
        throw new Error("Upstream update.txt root must be a JSON object");
    }

    let dateSentinel = null;
    const filtered = [];
    for (const [name, rule] of Object.entries(upstreamObj)) {
        if (isDateSentinel(name, rule)) {
            if (!dateSentinel && rule && typeof rule === "object") {
                dateSentinel = { key: name, rule: { link: "^sieve_date$", note: rule.note || "" } };
            }
            continue;
        }
        if (dropList.has(name)) continue;
        if (profile === "sfw") {
            const note = typeof rule?.note === "string" ? rule.note : "";
            if (NSFW_TAG_RE.test(note) && !allowlist.has(name)) {
                continue;
            }
        }
        filtered.push([name, rule]);
    }

    const { entries: patchedEntries, patchesApplied, renames } = applyPatches(filtered, patches);

    const existingNames = new Set(patchedEntries.map(([name]) => name));
    const customRuleNames = [];
    for (const [name, rule] of Object.entries(customRulesObj)) {
        if (isDateSentinel(name, rule)) continue;
        if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
            throw new Error(`Invalid custom rule "${name}" in sieve/custom-rules.json`);
        }
        if (existingNames.has(name)) {
            throw new Error(`Custom rule "${name}" in sieve/custom-rules.json collides with an active upstream rule`);
        }
        patchedEntries.push([name, { ...rule }]);
        existingNames.add(name);
        customRuleNames.push(name);
    }

    const ordered = orderEntries(patchedEntries, dateSentinel);
    checkHeaderCoverage(ordered, loadJson(path.join(REPO_ROOT, "src/data/sieve-headers.json")));

    const { parse, transform, validate } = loadValidatorAndTransform();
    const validation = validate(ordered, { parse, transform, stages: [2, 3, 4, 5, 6, 7] });
    if (!allowValidationErrors && (!validation.ok || validation.errors.length > 0)) {
        const summary = validation.errors.slice(0, 10)
            .map(e => `  [stage ${e.stage}] ${e.rule || "<root>"}${e.field ? "." + e.field : ""}: ${e.message}`)
            .join("\n");
        throw new Error(`Bundled sieve validation failed (${validation.errors.length} error(s)):\n${summary}`);
    }

    const dynamicEvalFindings = findDynamicEvalFindings(ordered, parse);
    if (!allowValidationErrors && dynamicEvalFindings.length > 0) {
        const summary = dynamicEvalFindings
            .map(f => `  ${f.rule}.${f.field}${f.line ? `:${f.line}` : ""}: ${f.reason}`)
            .join("\n");
        throw new Error(`Dynamic code evaluation forbidden in bundled sieve (${dynamicEvalFindings.length} finding(s)):\n${summary}`);
    }

    const highRedos = validation.warnings.filter(
        w => w.stage === 5 && (w.severity === "high" || /high/i.test(w.message || ""))
    );
    const unbaselinedHigh = highRedos.filter(w => !baseline.some(
        b => b.rule === w.rule && b.field === w.field && (!b.pattern || b.pattern === w.pattern)
    ));
    if (!allowValidationErrors && unbaselinedHigh.length > 0) {
        const summary = unbaselinedHigh
            .map(w => `  ${w.rule}.${w.field}: ${w.message}`)
            .join("\n");
        throw new Error(`Unbaselined high ReDoS finding(s) in bundled sieve:\n${summary}`);
    }

    const serialized = JSON.stringify(ordered, null, 2) + "\n";
    const sha256 = sha256Hex(serialized);
    const date = dateSentinel?.key || upstreamMeta.date || "";
    const ruleCount = patchedEntries.length;

    const hygienePatches = patches.map((p) => {
        if (p.kind === "rename") {
            const entry = { id: p.id, kind: p.kind, from: p.from, to: p.to };
            if (p.optional) entry.optional = true;
            return entry;
        }
        const entry = {
            id: p.id,
            kind: p.kind,
            rule: p.rule,
            field: p.field,
            find: p.find,
            replace: p.replace,
        };
        if (p.optional) entry.optional = true;
        return entry;
    });

    const meta = {
        upstreamCommit: upstreamMeta.commit,
        date,
        sha256,
        ruleCount,
        profile,
        patchesApplied,
        customRules: customRuleNames,
        renames,
        patches: hygienePatches,
    };
    const metaSerialized = JSON.stringify(meta, null, 2) + "\n";

    if (!dryRun) {
        if (outPath) {
            fs.mkdirSync(path.dirname(outPath), { recursive: true });
            fs.writeFileSync(outPath, serialized, "utf8");
        }
        if (metaPath) {
            fs.mkdirSync(path.dirname(metaPath), { recursive: true });
            fs.writeFileSync(metaPath, metaSerialized, "utf8");
        }
    }

    return {
        meta,
        ordered,
        serialized,
        metaSerialized,
        validation,
        dynamicEvalFindings,
        dynamicEvalCount: dynamicEvalFindings.length,
        highRedos,
        unbaselinedHigh,
        highRedosCount: highRedos.length,
        warningCount: validation.warnings.length,
    };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
    try {
        const args = parseArgs(process.argv.slice(2));
        const result = buildBundledSieve(args);
        console.log(JSON.stringify({
            dryRun: args.dryRun,
            ...result.meta,
            dynamicEvalCount: result.dynamicEvalCount,
            highRedosCount: result.highRedosCount,
            warningCount: result.warningCount,
        }, null, 2));
    } catch (err) {
        console.error("[build-sieve]", err?.message || err);
        process.exit(1);
    }
}
