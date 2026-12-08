#!/usr/bin/env node
/**
 * BAIM sieve upstream bump, diff, and validation tool (SPEC §12.5 N30, §12.4 Q8).
 *
 * Defaults to offline --dry-run against the pinned sieve/upstream/update.txt (or --input <file>).
 * Never contacts the network unless --fetch is explicitly passed.
 * Never overwrites repo files unless --apply is explicitly passed.
 *
 * Usage:
 *   npm run sieve:bump [-- --dry-run] [-- --input <path>] [-- --profile=sfw|full] [-- --json]
 *   npm run sieve:bump -- --input /path/to/update.txt --commit <sha> --apply [--rebuild]
 *   npm run sieve:bump -- --fetch [--url <https-url>] [--dry-run | --apply]
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { buildBundledSieve } from "./build-sieve.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const MAX_FETCH_BYTES = 8 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const PF1_GENERAL_BUDGET = 150;

function sha256Hex(input) {
    return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function isDateSentinel(key, rule) {
    return (key === "date" && typeof rule === "string") ||
        Boolean(rule && typeof rule === "object" && rule.link === "^sieve_date$");
}

function extractDate(sieveObj) {
    if (!sieveObj || typeof sieveObj !== "object") return "";
    for (const [k, v] of Object.entries(sieveObj)) {
        if (v && typeof v === "object" && v.link === "^sieve_date$") return k;
    }
    return typeof sieveObj.date === "string" ? sieveObj.date.trim() : "";
}

function canonicalRuleJson(rule) {
    if (!rule || typeof rule !== "object" || Array.isArray(rule)) {
        return JSON.stringify(rule);
    }
    const out = {};
    for (const key of Object.keys(rule).sort()) {
        if (rule[key] !== undefined) out[key] = rule[key];
    }
    return JSON.stringify(out);
}

export function diffSieves(beforeObj, afterObj) {
    const before = new Map();
    const after = new Map();

    for (const [k, v] of Object.entries(beforeObj || {})) {
        if (!isDateSentinel(k, v)) before.set(k, v);
    }
    for (const [k, v] of Object.entries(afterObj || {})) {
        if (!isDateSentinel(k, v)) after.set(k, v);
    }

    const added = [];
    const changed = [];
    const removed = [];
    let unchanged = 0;

    for (const [name, nextRule] of after.entries()) {
        if (!before.has(name)) {
            added.push(name);
        } else if (canonicalRuleJson(before.get(name)) !== canonicalRuleJson(nextRule)) {
            changed.push(name);
        } else {
            unchanged++;
        }
    }
    for (const name of before.keys()) {
        if (!after.has(name)) {
            removed.push(name);
        }
    }

    added.sort();
    changed.sort();
    removed.sort();
    return { added, changed, removed, unchanged };
}

export function computeIndexStats(sieveObj) {
    const ctx = vm.createContext({ globalThis: {} });
    ctx.globalThis = ctx;
    const nsPath = path.join(REPO_ROOT, "src/shared/ns.js");
    const idxPath = path.join(REPO_ROOT, "src/shared/sieve-index.js");
    vm.runInContext(fs.readFileSync(nsPath, "utf8"), ctx, { filename: nsPath });
    vm.runInContext(fs.readFileSync(idxPath, "utf8"), ctx, { filename: idxPath });

    const index = ctx.BAIM.lib.sieveIndex.build(sieveObj);
    return {
        total: index.positions.size,
        general: index.general.length,
        budget: PF1_GENERAL_BUDGET,
        withinBudget: index.general.length <= PF1_GENERAL_BUDGET,
        exact: index.exact.size,
        suffix: index.suffix.size,
        label: index.label?.size ?? 0,
        dotless: index.dotless?.length ?? 0,
    };
}

function stripForSieveMatch(rawUrl) {
    return rawUrl.replace(/^(?:https?:)?\/\/(?:www\.)?/i, "");
}

function expandCaptureTemplate(template, match) {
    return template.replace(/\$(\d+|&)/g, (_, token) => {
        if (token === "&") return match[0] ?? "";
        return match[Number(token)] ?? "";
    });
}

function extractFirstMediaUrl(resValue) {
    if (typeof resValue === "string") {
        return resValue.split("\n").map(s => s.trim()).find(Boolean) || "";
    }
    if (Array.isArray(resValue) && resValue.length > 0) {
        const first = resValue[0];
        if (typeof first === "string") return first;
        if (Array.isArray(first)) {
            const mediaSlot = first[0];
            return Array.isArray(mediaSlot) ? String(mediaSlot[0] || "") : String(mediaSlot || "");
        }
    }
    return "";
}

async function runGoldenRuleCode(codeBody, thisObj, matchArg, { isAsync = false, inline = false } = {}) {
    const blockedNetwork = () => {
        throw new Error("Offline golden fixture check must not access the network");
    };
    const sandbox = {
        URL, URLSearchParams, Date, RegExp, JSON, Math, Number, String, Boolean,
        Array, Object, Set, Map, Promise, Error, TypeError, SyntaxError,
        decodeURIComponent, encodeURIComponent, parseInt, parseFloat, isNaN, isFinite,
        cfg: { hz: { hiRes: true, capWH: false } },
        app: { name: "BAIM", version: "0.2.0" },
        platform: "firefox",
        catchEvent: {},
        fetch: blockedNetwork,
        XMLHttpRequest: class BlockedXHR {
            constructor() { blockedNetwork(); }
        },
        console: { log() {}, warn() {}, error() {} },
    };
    const ctx = vm.createContext(sandbox);
    const body = inline ? `return ${codeBody}` : codeBody;
    const wrapper = isAsync ? `(async function($) {\n${body}\n})` : `(function($) {\n${body}\n})`;
    const fn = vm.runInContext(wrapper, ctx, { timeout: 2_000 });
    return fn.call(thisObj, matchArg);
}

export async function verifyGoldenFixtures(
    candidateSieve,
    fixturesDir = path.join(REPO_ROOT, "tests", "fixtures", "sieve-golden")
) {
    const manifestPath = path.join(fixturesDir, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
        return { total: 0, passed: 0, failed: [], present: false };
    }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const cases = Array.isArray(manifest?.cases) ? manifest.cases : [];
    const failed = [];
    let passed = 0;

    for (const c of cases) {
        try {
            const rule = candidateSieve?.[c.rule];
            if (!rule || typeof rule !== "object" || rule.off) {
                throw new Error(`Rule "${c.rule}" missing or disabled`);
            }
            const pattern = rule[c.matchType];
            if (typeof pattern !== "string") {
                throw new Error(`Rule "${c.rule}" missing "${c.matchType}" pattern`);
            }
            const ciBit = c.matchType === "link" ? 1 : 2;
            const re = new RegExp(pattern, (rule.ci & ciBit) ? "i" : "");
            const match = re.exec(stripForSieveMatch(c.inputUrl)) || re.exec(c.inputUrl);
            if (!match) {
                throw new Error(`Pattern did not match ${c.inputUrl}`);
            }

            const thisObj = { CNT: {}, TRG: {}, node: null };
            let mediaUrl = "";
            if (c.fixtureFile) {
                if (rule.url && c.expectedFetchUrl) {
                    const fetchUrl = rule.url.startsWith(":")
                        ? await runGoldenRuleCode(rule.url.slice(1), thisObj, match, { inline: true })
                        : expandCaptureTemplate(rule.url, match);
                    if (fetchUrl !== c.expectedFetchUrl) {
                        throw new Error(`Fetch URL mismatch: expected ${c.expectedFetchUrl}, got ${fetchUrl}`);
                    }
                }
                const body = fs.readFileSync(path.join(fixturesDir, c.fixtureFile), "utf8");
                if (typeof rule.res === "string" && rule.res.startsWith(":")) {
                    const resArg = Object.assign([...match], {
                        _: body,
                        base: c.inputUrl,
                        url: [c.expectedFetchUrl || c.inputUrl],
                    });
                    const resOut = await runGoldenRuleCode(rule.res.slice(1), thisObj, resArg, { isAsync: true });
                    mediaUrl = extractFirstMediaUrl(resOut);
                } else if (typeof rule.res === "string") {
                    const [mediaReStr] = rule.res.split("\n");
                    const mMedia = new RegExp(mediaReStr).exec(body);
                    mediaUrl = mMedia?.[1] || "";
                } else {
                    throw new Error("Rule missing res handler for fixture");
                }
            } else {
                if (typeof rule.to !== "string") {
                    throw new Error("Rule missing to handler");
                }
                const rawTo = rule.to.startsWith(":")
                    ? await runGoldenRuleCode(rule.to.slice(1), thisObj, match)
                    : expandCaptureTemplate(rule.to, match);
                mediaUrl = extractFirstMediaUrl(String(rawTo || ""));
            }

            if (mediaUrl !== c.expectedMediaUrl) {
                throw new Error(`Media URL mismatch: expected ${c.expectedMediaUrl}, got ${mediaUrl}`);
            }
            passed++;
        } catch (err) {
            failed.push({
                id: c.id,
                rule: c.rule,
                reason: err?.message || String(err),
            });
        }
    }

    return { total: cases.length, passed, failed, present: true };
}

async function fetchUpstreamText(urlString) {
    let parsed;
    try {
        parsed = new URL(urlString);
    } catch {
        throw new Error(`Invalid upstream URL: ${urlString}`);
    }
    if (parsed.protocol !== "https:") {
        throw new Error(`Upstream fetch requires HTTPS URL (got ${parsed.protocol})`);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
        const resp = await fetch(parsed.href, {
            method: "GET",
            redirect: "follow",
            signal: controller.signal,
        });
        if (!resp.ok) {
            throw new Error(`Upstream fetch failed with HTTP ${resp.status}`);
        }
        if (resp.url && new URL(resp.url).protocol !== "https:") {
            throw new Error(`Upstream fetch redirected to non-HTTPS URL: ${resp.url}`);
        }
        const cl = Number(resp.headers.get("content-length") || 0);
        if (cl > MAX_FETCH_BYTES) {
            throw new Error(`Upstream response exceeds ${MAX_FETCH_BYTES} byte cap`);
        }
        const buf = Buffer.from(await resp.arrayBuffer());
        if (buf.byteLength > MAX_FETCH_BYTES) {
            throw new Error(`Upstream body exceeds ${MAX_FETCH_BYTES} byte cap`);
        }
        return buf.toString("utf8");
    } finally {
        clearTimeout(timer);
    }
}

export function parseArgs(argv) {
    const opts = {
        dryRun: true,
        apply: false,
        rebuild: false,
        fetch: false,
        input: null,
        url: null,
        commit: null,
        date: null,
        profile: "sfw",
        json: false,
        help: false,
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === "--help" || arg === "-h") {
            opts.help = true;
        } else if (arg === "--dry-run") {
            opts.dryRun = true;
            opts.apply = false;
        } else if (arg === "--apply") {
            opts.apply = true;
            opts.dryRun = false;
        } else if (arg === "--rebuild") {
            opts.rebuild = true;
        } else if (arg === "--fetch") {
            opts.fetch = true;
        } else if (arg === "--json") {
            opts.json = true;
        } else if (arg.startsWith("--input=")) {
            opts.input = path.resolve(arg.slice("--input=".length));
        } else if (arg === "--input" && argv[i + 1]) {
            opts.input = path.resolve(argv[++i]);
        } else if (arg.startsWith("--url=")) {
            opts.url = arg.slice("--url=".length);
        } else if (arg === "--url" && argv[i + 1]) {
            opts.url = argv[++i];
        } else if (arg.startsWith("--commit=")) {
            opts.commit = arg.slice("--commit=".length);
        } else if (arg === "--commit" && argv[i + 1]) {
            opts.commit = argv[++i];
        } else if (arg.startsWith("--date=")) {
            opts.date = arg.slice("--date=".length);
        } else if (arg === "--date" && argv[i + 1]) {
            opts.date = argv[++i];
        } else if (arg.startsWith("--profile=")) {
            opts.profile = arg.slice("--profile=".length);
        } else if (arg === "--profile" && argv[i + 1]) {
            opts.profile = argv[++i];
        } else {
            throw new Error(`Unknown argument: ${arg}`);
        }
    }

    if (opts.profile !== "sfw" && opts.profile !== "full") {
        throw new Error(`Unsupported --profile "${opts.profile}" (expected "sfw" or "full")`);
    }
    if (opts.fetch && opts.input) {
        throw new Error("Cannot combine --fetch with --input");
    }
    return opts;
}

export async function runSieveBump(opts = {}) {
    const sieveDir = path.join(REPO_ROOT, "sieve");
    const upstreamMetaPath = path.join(sieveDir, "upstream.json");
    const upstreamMeta = JSON.parse(fs.readFileSync(upstreamMetaPath, "utf8"));
    const pinnedUpstreamPath = path.join(sieveDir, upstreamMeta.file);
    const currentUpstreamRaw = fs.readFileSync(pinnedUpstreamPath, "utf8");
    const currentBuiltPath = path.join(REPO_ROOT, "src/data/sieve.json");
    const currentBuiltObj = fs.existsSync(currentBuiltPath)
        ? JSON.parse(fs.readFileSync(currentBuiltPath, "utf8"))
        : {};

    let candidateRaw;
    let sourceDesc;
    if (opts.input) {
        candidateRaw = fs.readFileSync(opts.input, "utf8");
        sourceDesc = opts.input;
    } else if (opts.fetch) {
        const url = opts.url || upstreamMeta.rawUrl;
        candidateRaw = await fetchUpstreamText(url);
        sourceDesc = url;
    } else {
        candidateRaw = currentUpstreamRaw;
        sourceDesc = path.relative(REPO_ROOT, pinnedUpstreamPath);
    }

    let candidateUpstreamObj;
    try {
        candidateUpstreamObj = JSON.parse(candidateRaw);
    } catch (err) {
        throw new Error(`Candidate upstream snapshot is not valid JSON: ${err.message}`);
    }
    if (!candidateUpstreamObj || typeof candidateUpstreamObj !== "object" || Array.isArray(candidateUpstreamObj)) {
        throw new Error("Candidate upstream snapshot root must be a JSON object");
    }

    const candidateUpstreamSha = sha256Hex(candidateRaw);
    const candidateUpstreamBytes = Buffer.byteLength(candidateRaw, "utf8");
    const candidateDate = opts.date || extractDate(candidateUpstreamObj) || upstreamMeta.date;
    const candidateCommit = opts.commit || upstreamMeta.commit;
    const candidateRawUrl = opts.url || (
        opts.commit && upstreamMeta.commit && upstreamMeta.rawUrl
            ? upstreamMeta.rawUrl.replace(upstreamMeta.commit, opts.commit)
            : upstreamMeta.rawUrl
    );

    const buildResult = buildBundledSieve({
        profile: opts.profile || "sfw",
        dryRun: true,
        upstreamRaw: candidateRaw,
        upstreamMetaOverride: {
            commit: candidateCommit,
            date: candidateDate,
            sha256: candidateUpstreamSha,
            byteLength: candidateUpstreamBytes,
            rawUrl: candidateRawUrl,
        },
        allowValidationErrors: true,
    });

    const builtDiff = diffSieves(currentBuiltObj, buildResult.ordered);
    const upstreamDiff = diffSieves(JSON.parse(currentUpstreamRaw), candidateUpstreamObj);
    const indexStats = computeIndexStats(buildResult.ordered);
    const golden = await verifyGoldenFixtures(buildResult.ordered);

    const validationSummary = {
        ok: Boolean(buildResult.validation.ok) &&
            buildResult.validation.errors.length === 0 &&
            buildResult.unbaselinedHigh.length === 0,
        errors: buildResult.validation.errors,
        warningsCount: buildResult.validation.warnings.length,
        quarantined: buildResult.validation.quarantined,
        highRedosCount: buildResult.highRedos.length,
        unbaselinedHighRedos: buildResult.unbaselinedHigh,
    };

    let applied = false;
    let rebuilt = false;
    if (opts.apply) {
        if (!validationSummary.ok) {
            throw new Error(
                `Refusing to --apply: candidate failed validation (${validationSummary.errors.length} error(s), ` +
                `${validationSummary.unbaselinedHighRedos.length} unbaselined high ReDoS finding(s))`
            );
        }
        fs.writeFileSync(pinnedUpstreamPath, candidateRaw, "utf8");
        const nextUpstreamMeta = {
            ...upstreamMeta,
            rawUrl: candidateRawUrl,
            commit: candidateCommit,
            date: candidateDate,
            sha256: candidateUpstreamSha,
            byteLength: candidateUpstreamBytes,
        };
        fs.writeFileSync(upstreamMetaPath, JSON.stringify(nextUpstreamMeta, null, 2) + "\n", "utf8");
        applied = true;

        if (opts.rebuild) {
            buildBundledSieve({
                profile: opts.profile || "sfw",
                outPath: path.join(REPO_ROOT, "src/data/sieve.json"),
                metaPath: path.join(REPO_ROOT, "src/data/sieve-meta.json"),
                dryRun: false,
            });
            rebuilt = true;
        }
    }

    return {
        dryRun: !opts.apply,
        applied,
        rebuilt,
        profile: opts.profile || "sfw",
        source: sourceDesc,
        upstream: {
            commit: candidateCommit,
            date: candidateDate,
            sha256: candidateUpstreamSha,
            byteLength: candidateUpstreamBytes,
            diff: upstreamDiff,
        },
        built: {
            date: buildResult.meta.date,
            sha256: buildResult.meta.sha256,
            ruleCount: buildResult.meta.ruleCount,
            patchesApplied: buildResult.meta.patchesApplied,
            customRules: buildResult.meta.customRules,
            diff: builtDiff,
        },
        validation: validationSummary,
        index: indexStats,
        golden,
    };
}

function formatRuleList(names, maxShow = 25) {
    if (names.length === 0) return "(none)";
    if (names.length <= maxShow) return names.join(", ");
    return `${names.slice(0, maxShow).join(", ")} ... (+${names.length - maxShow} more)`;
}

function printHumanReport(report) {
    const mode = report.dryRun ? "DRY RUN" : (report.rebuilt ? "APPLIED + REBUILT" : "APPLIED (upstream only)");
    console.log(`BAIM sieve:bump [${mode}]`);
    console.log(`  Source:   ${report.source}`);
    console.log(`  Profile:  ${report.profile}`);
    console.log(`  Upstream: date=${report.upstream.date} sha256=${report.upstream.sha256.slice(0, 12)}... (${report.upstream.byteLength} bytes)`);
    console.log(`  Built:    date=${report.built.date} rules=${report.built.ruleCount} sha256=${report.built.sha256.slice(0, 12)}...`);
    console.log("");
    console.log("Diff vs committed src/data/sieve.json:");
    console.log(`  Added (${report.built.diff.added.length}):     ${formatRuleList(report.built.diff.added)}`);
    console.log(`  Changed (${report.built.diff.changed.length}):   ${formatRuleList(report.built.diff.changed)}`);
    console.log(`  Removed (${report.built.diff.removed.length}):   ${formatRuleList(report.built.diff.removed)}`);
    console.log(`  Unchanged:    ${report.built.diff.unchanged}`);
    if (
        report.upstream.diff.added.length ||
        report.upstream.diff.changed.length ||
        report.upstream.diff.removed.length
    ) {
        console.log("");
        console.log("Upstream raw diff vs sieve/upstream/update.txt:");
        console.log(`  Added (${report.upstream.diff.added.length}):     ${formatRuleList(report.upstream.diff.added)}`);
        console.log(`  Changed (${report.upstream.diff.changed.length}):   ${formatRuleList(report.upstream.diff.changed)}`);
        console.log(`  Removed (${report.upstream.diff.removed.length}):   ${formatRuleList(report.upstream.diff.removed)}`);
    }
    console.log("");
    console.log("Validator (stages 2-7):");
    console.log(
        `  status=${report.validation.ok ? "OK" : "FAILED"} ` +
        `errors=${report.validation.errors.length} ` +
        `warnings=${report.validation.warningsCount} ` +
        `highReDoS=${report.validation.highRedosCount} ` +
        `(unbaselined=${report.validation.unbaselinedHighRedos.length}) ` +
        `quarantined=${report.validation.quarantined.length}`
    );
    for (const e of report.validation.errors.slice(0, 10)) {
        console.log(`  [ERROR stage ${e.stage}] ${e.rule || "<root>"}${e.field ? "." + e.field : ""}: ${e.message}`);
    }
    for (const w of report.validation.unbaselinedHighRedos.slice(0, 10)) {
        console.log(`  [HIGH ReDoS] ${w.rule}.${w.field}: ${w.message}`);
    }
    console.log("");
    console.log(
        `Index (PF1): general=${report.index.general}/${report.index.total} ` +
        `(budget <= ${report.index.budget}: ${report.index.withinBudget ? "OK" : "OVER"})`
    );
    if (report.golden.present) {
        console.log(`Golden fixtures (Q8): ${report.golden.passed}/${report.golden.total} passed`);
        for (const f of report.golden.failed) {
            console.log(`  [Q8 FAIL] ${f.id} (${f.rule}): ${f.reason}`);
        }
    }
    if (report.applied && !report.rebuilt) {
        console.log("");
        console.log("Next step: run `npm run build:sieve` and commit regenerated src/data/sieve.json in a separate commit.");
    }
}

function printUsage() {
    console.log([
        "Usage: node scripts/sieve-bump.mjs [options]",
        "",
        "Options:",
        "  --dry-run           Diff and validate without modifying files (default)",
        "  --input <path>      Candidate upstream update.txt JSON file",
        "  --fetch             Fetch latest upstream snapshot over HTTPS (opt-in)",
        "  --url <https-url>   Override upstream URL when used with --fetch",
        "  --commit <sha>      Record upstream commit SHA when applying",
        "  --date <YYYY-MM-DD> Override upstream date when applying",
        "  --profile=sfw|full  Build profile (default: sfw)",
        "  --apply             Write updated sieve/upstream/update.txt and sieve/upstream.json",
        "  --rebuild           With --apply, also regenerate src/data/sieve.json and sieve-meta.json",
        "  --json              Print JSON report",
        "  -h, --help          Show this help",
    ].join("\n"));
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
    try {
        const opts = parseArgs(process.argv.slice(2));
        if (opts.help) {
            printUsage();
            process.exit(0);
        }
        const report = await runSieveBump(opts);
        if (opts.json) {
            console.log(JSON.stringify(report, null, 2));
        } else {
            printHumanReport(report);
        }
        if (!report.validation.ok) {
            process.exit(1);
        }
    } catch (err) {
        console.error("[sieve-bump]", err?.message || err);
        process.exit(1);
    }
}
