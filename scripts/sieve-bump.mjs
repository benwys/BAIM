#!/usr/bin/env node
/**
 * BAIM sieve upstream bump, diff, and validation tool (SPEC §12.5 N30, §12.4 Q8).
 *
 * Security & offline defaults:
 *   - Default mode is offline --dry-run against pinned sieve/upstream/update.txt (or --input <file>).
 *   - Never contacts the network unless --fetch is explicitly passed.
 *   - Never executes candidate JavaScript during default --dry-run (static validation + static Q8 checks only).
 *   - Behavioral JS golden checks run ONLY with explicit --verify-golden, inside an isolated
 *     `node --permission` child process (fs/net/child-process/worker denied, empty env, hard timeout).
 *   - Never modifies repo files unless --apply is explicitly passed AND validation + Q8 + metadata guards pass.
 *
 * Usage:
 *   npm run sieve:bump [-- --dry-run] [-- --input <path>] [-- --profile=sfw|full] [-- --json]
 *   npm run sieve:bump -- --fetch [--commit <40-hex> | --url <https-url>] [--dry-run]
 *   npm run sieve:bump -- --input <path> --commit <40-hex> [--verify-golden] --apply [--rebuild]
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { buildBundledSieve } from "./build-sieve.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const MAX_FETCH_BYTES = 8 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;
const PF1_GENERAL_BUDGET = 150;
const COMMIT_SHA_RE = /^[0-9a-f]{40}$/i;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const GOLDEN_CHILD_TIMEOUT_MS = 5_000;
const GOLDEN_VM_TIMEOUT_MS = 2_000;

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

function loadSieveIndex() {
    const ctx = vm.createContext({ globalThis: {} });
    ctx.globalThis = ctx;
    const nsPath = path.join(REPO_ROOT, "src/shared/ns.js");
    const idxPath = path.join(REPO_ROOT, "src/shared/sieve-index.js");
    vm.runInContext(fs.readFileSync(nsPath, "utf8"), ctx, { filename: nsPath });
    vm.runInContext(fs.readFileSync(idxPath, "utf8"), ctx, { filename: idxPath });
    return ctx.BAIM.lib.sieveIndex;
}

export function computeIndexStats(sieveObj) {
    const sieveIndex = loadSieveIndex();
    const index = sieveIndex.build(sieveObj);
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

function ruleUsesJsForCase(rule, caseSpec) {
    if (caseSpec.fixtureFile) {
        return Boolean(
            (typeof rule.url === "string" && rule.url.startsWith(":")) ||
            (typeof rule.res === "string" && rule.res.startsWith(":"))
        );
    }
    return Boolean(typeof rule.to === "string" && rule.to.startsWith(":"));
}

// Isolated worker script executed ONLY under `node --permission` with zero --allow-* flags,
// empty env, hard process kill timeout, and VM timeout wrapping both compile & call.
const ISOLATED_GOLDEN_WORKER = `
"use strict";
const vm = require("node:vm");

function extractFirstMediaUrl(resValue) {
  if (typeof resValue === "string") {
    return resValue.split("\\n").map(s => s.trim()).find(Boolean) || "";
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

function expandCaptureTemplate(template, match) {
  return template.replace(/\\$(\\d+|&)/g, (_, token) => (token === "&" ? (match[0] ?? "") : (match[Number(token)] ?? "")));
}

function runIsolatedSnippet(codeBody, thisObj, matchArg, { isAsync = false, inline = false, timeoutMs = 2000 } = {}) {
  const blocked = () => { throw new Error("Network disabled in isolated golden worker"); };
  const sandbox = Object.assign(Object.create(null), {
    URL, URLSearchParams, Date, RegExp, JSON, Math, Number, String, Boolean,
    Array, Object, Set, Map, Promise, Error, TypeError, SyntaxError,
    decodeURIComponent, encodeURIComponent, parseInt, parseFloat, isNaN, isFinite,
    cfg: { hz: { hiRes: true, capWH: false } },
    app: { name: "BAIM", version: "0.2.0" },
    platform: "firefox",
    catchEvent: {},
    fetch: blocked,
    XMLHttpRequest: class BlockedXHR { constructor() { blocked(); } },
    console: { log() {}, warn() {}, error() {} },
    __thisObj: thisObj,
    __matchArg: matchArg,
  });
  const ctx = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  });
  const body = inline ? ("return (" + codeBody + ");") : codeBody;
  const script = isAsync
    ? "(async function($){\\n" + body + "\\n}).call(__thisObj, __matchArg)"
    : "(function($){\\n" + body + "\\n}).call(__thisObj, __matchArg)";
  return vm.runInContext(script, ctx, { timeout: timeoutMs, microtaskMode: "afterEvaluate" });
}

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => { raw += chunk; });
process.stdin.on("end", async () => {
  try {
    const payload = JSON.parse(raw);
    const { rule, caseSpec, match, fixtureBody, timeoutMs } = payload;
    const thisObj = { CNT: {}, TRG: {}, node: null };
    let mediaUrl = "";

    if (caseSpec.fixtureFile) {
      if (rule.url && caseSpec.expectedFetchUrl) {
        const fetchUrl = rule.url.startsWith(":")
          ? await runIsolatedSnippet(rule.url.slice(1), thisObj, [...match], { inline: true, timeoutMs })
          : expandCaptureTemplate(rule.url, match);
        if (fetchUrl !== caseSpec.expectedFetchUrl) {
          throw new Error("Fetch URL mismatch: expected " + caseSpec.expectedFetchUrl + ", got " + fetchUrl);
        }
      }
      if (typeof rule.res === "string" && rule.res.startsWith(":")) {
        const resArg = Object.assign([...match], {
          _: fixtureBody,
          base: caseSpec.inputUrl,
          url: [caseSpec.expectedFetchUrl || caseSpec.inputUrl],
        });
        const resOut = await runIsolatedSnippet(rule.res.slice(1), thisObj, resArg, { isAsync: true, timeoutMs });
        mediaUrl = extractFirstMediaUrl(resOut);
      } else if (typeof rule.res === "string") {
        const mediaReStr = rule.res.split("\\n")[0];
        const mMedia = new RegExp(mediaReStr).exec(fixtureBody);
        mediaUrl = mMedia?.[1] || "";
      } else {
        throw new Error("Rule missing res handler for fixture");
      }
    } else {
      if (typeof rule.to !== "string") throw new Error("Rule missing to handler");
      const rawTo = rule.to.startsWith(":")
        ? await runIsolatedSnippet(rule.to.slice(1), thisObj, [...match], { timeoutMs })
        : expandCaptureTemplate(rule.to, match);
      mediaUrl = extractFirstMediaUrl(String(rawTo || ""));
    }

    process.stdout.write(JSON.stringify({ ok: true, mediaUrl }));
  } catch (err) {
    process.stdout.write(JSON.stringify({ ok: false, error: err && err.message ? err.message : String(err) }));
    process.exitCode = 1;
  }
});
`;

function resolvePermissionFlag() {
    if (process.allowedNodeEnvironmentFlags?.has("--permission")) return "--permission";
    if (process.allowedNodeEnvironmentFlags?.has("--experimental-permission")) return "--experimental-permission";
    return null;
}

function runGoldenCaseInIsolatedProcess({ rule, caseSpec, match, fixtureBody }) {
    const permFlag = resolvePermissionFlag();
    if (!permFlag) {
        throw new Error("Node --permission model unavailable; refusing to execute candidate JS");
    }
    const payload = JSON.stringify({
        rule,
        caseSpec,
        match: [...match],
        fixtureBody,
        timeoutMs: GOLDEN_VM_TIMEOUT_MS,
    });
    const proc = spawnSync(
        process.execPath,
        [permFlag, "-e", ISOLATED_GOLDEN_WORKER],
        {
            input: payload,
            encoding: "utf8",
            env: {},
            timeout: GOLDEN_CHILD_TIMEOUT_MS,
            killSignal: "SIGKILL",
            maxBuffer: 4 * 1024 * 1024,
        }
    );
    if (proc.error) {
        if (proc.error.code === "ETIMEDOUT") {
            throw new Error(`Isolated golden check timed out after ${GOLDEN_CHILD_TIMEOUT_MS} ms`);
        }
        throw new Error(`Isolated golden worker failed: ${proc.error.message}`);
    }
    if (proc.signal) {
        throw new Error(`Isolated golden worker terminated by signal ${proc.signal}`);
    }
    const stdout = (proc.stdout || "").trim();
    let parsed;
    try {
        parsed = JSON.parse(stdout);
    } catch {
        throw new Error(`Isolated golden worker returned invalid output (status ${proc.status}): ${(proc.stderr || stdout).slice(0, 300)}`);
    }
    if (!parsed.ok) {
        throw new Error(parsed.error || "Isolated golden execution failed");
    }
    return parsed.mediaUrl;
}

/**
 * Verifies Q8 golden fixtures against `candidateSieve`.
 *
 * By default (`executeJs: false`), performs ONLY static checks (rule presence, enabled state,
 * sieveIndex pre-filter hit, link/img regex match, pure-regex url/res/to output verification,
 * and comparison of JS golden rules against already-committed `committedSieve`). Never executes
 * untrusted candidate JavaScript unless `executeJs: true` is explicitly opted in, in which case
 * JS execution runs in an isolated `node --permission` child process with fs/net/child-process denied.
 */
export async function verifyGoldenFixtures(
    candidateSieve,
    {
        fixturesDir = path.join(REPO_ROOT, "tests", "fixtures", "sieve-golden"),
        committedSieve = null,
        executeJs = false,
    } = {}
) {
    const manifestPath = path.join(fixturesDir, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
        return {
            present: false,
            mode: executeJs ? "isolated-exec" : "static",
            ok: true,
            total: 0,
            passed: 0,
            failed: [],
            unverifiedJsChanges: [],
        };
    }

    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const cases = Array.isArray(manifest?.cases) ? manifest.cases : [];
    const sieveIndex = loadSieveIndex();
    const index = sieveIndex.build(candidateSieve || {});

    const failed = [];
    const unverifiedJsChanges = [];
    let passed = 0;

    for (const c of cases) {
        try {
            const rule = candidateSieve?.[c.rule];
            if (!rule || typeof rule !== "object" || rule.off) {
                throw new Error(`Rule "${c.rule}" missing or disabled`);
            }

            const host = new URL(c.inputUrl).hostname.toLowerCase();
            const candidates = new Set(sieveIndex.candidates(index, { url: c.inputUrl, host }));
            if (!candidates.has(c.rule)) {
                throw new Error(`sieveIndex.candidates() missed rule "${c.rule}" for ${c.inputUrl}`);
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

            const usesJs = ruleUsesJsForCase(rule, c);
            const fixtureBody = c.fixtureFile
                ? fs.readFileSync(path.join(fixturesDir, c.fixtureFile), "utf8")
                : "";

            if (!usesJs) {
                // Pure regex/template path: 100% static, zero JS execution.
                let mediaUrl = "";
                if (c.fixtureFile) {
                    if (rule.url && c.expectedFetchUrl) {
                        const fetchUrl = expandCaptureTemplate(rule.url, match);
                        if (fetchUrl !== c.expectedFetchUrl) {
                            throw new Error(`Fetch URL mismatch: expected ${c.expectedFetchUrl}, got ${fetchUrl}`);
                        }
                    }
                    if (typeof rule.res !== "string") {
                        throw new Error("Rule missing res handler for fixture");
                    }
                    const [mediaReStr] = rule.res.split("\n");
                    const mMedia = new RegExp(mediaReStr).exec(fixtureBody);
                    mediaUrl = mMedia?.[1] || "";
                } else {
                    if (typeof rule.to !== "string") {
                        throw new Error("Rule missing to handler");
                    }
                    mediaUrl = extractFirstMediaUrl(expandCaptureTemplate(rule.to, match));
                }
                if (mediaUrl !== c.expectedMediaUrl) {
                    throw new Error(`Media URL mismatch: expected ${c.expectedMediaUrl}, got ${mediaUrl}`);
                }
                passed++;
                continue;
            }

            if (!executeJs) {
                // Static dry-run boundary: never execute unreviewed candidate JS.
                const committedRule = committedSieve?.[c.rule];
                if (committedRule && canonicalRuleJson(committedRule) === canonicalRuleJson(rule)) {
                    passed++;
                } else {
                    unverifiedJsChanges.push({
                        id: c.id,
                        rule: c.rule,
                        reason: "JS golden rule changed vs committed src/data/sieve.json; review diff and run with --verify-golden",
                    });
                }
                continue;
            }

            // Explicit --verify-golden: execute inside isolated `node --permission` child process.
            const mediaUrl = runGoldenCaseInIsolatedProcess({
                rule,
                caseSpec: c,
                match,
                fixtureBody,
            });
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

    return {
        present: true,
        mode: executeJs ? "isolated-exec" : "static",
        ok: failed.length === 0 && unverifiedJsChanges.length === 0,
        total: cases.length,
        passed,
        failed,
        unverifiedJsChanges,
    };
}

export function deriveUpstreamRawUrl(upstreamMeta, ref) {
    if (typeof upstreamMeta?.source === "string") {
        const gh = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(upstreamMeta.source.trim());
        if (gh) {
            return `https://raw.githubusercontent.com/${gh[1]}/${gh[2]}/${ref}/update.txt`;
        }
    }
    if (typeof upstreamMeta?.rawUrl === "string" && upstreamMeta?.commit && upstreamMeta.rawUrl.includes(upstreamMeta.commit)) {
        return upstreamMeta.rawUrl.replace(upstreamMeta.commit, ref);
    }
    return null;
}

function validateHttpsUrl(urlString, context = "Upstream URL") {
    let parsed;
    try {
        parsed = new URL(urlString);
    } catch {
        throw new Error(`Invalid ${context}: ${urlString}`);
    }
    if (parsed.protocol !== "https:") {
        throw new Error(`${context} requires HTTPS (got ${parsed.protocol})`);
    }
    if (parsed.username || parsed.password) {
        throw new Error(`${context} must not contain embedded credentials`);
    }
    return parsed;
}

/**
 * Fetches an upstream snapshot over HTTPS with pre-request redirect validation
 * (`redirect: "manual"`) and streaming 8 MiB byte cap with immediate `reader.cancel()`.
 */
export async function fetchUpstreamText(
    urlString,
    {
        fetchImpl = globalThis.fetch,
        maxBytes = MAX_FETCH_BYTES,
        timeoutMs = FETCH_TIMEOUT_MS,
        maxRedirects = MAX_REDIRECTS,
    } = {}
) {
    if (typeof fetchImpl !== "function") {
        throw new Error("Fetch API is unavailable");
    }

    let currentUrl = validateHttpsUrl(urlString, "Upstream fetch URL").href;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
        let resp = null;
        for (let hops = 0; hops <= maxRedirects; hops++) {
            resp = await fetchImpl(currentUrl, {
                method: "GET",
                redirect: "manual",
                signal: controller.signal,
            });

            if (REDIRECT_STATUSES.has(resp.status)) {
                await resp.body?.cancel?.().catch(() => {});
                if (hops === maxRedirects) {
                    throw new Error(`Upstream fetch exceeded maximum of ${maxRedirects} redirects`);
                }
                const location = resp.headers?.get?.("location");
                if (!location) {
                    throw new Error(`Upstream redirect (HTTP ${resp.status}) missing Location header`);
                }
                let nextUrl;
                try {
                    nextUrl = new URL(location, currentUrl);
                } catch {
                    throw new Error(`Upstream redirect target is not a valid URL: ${location}`);
                }
                validateHttpsUrl(nextUrl.href, "Upstream redirect URL");
                currentUrl = nextUrl.href;
                continue;
            }
            break;
        }

        if (!resp.ok) {
            await resp.body?.cancel?.().catch(() => {});
            throw new Error(`Upstream fetch failed with HTTP ${resp.status}`);
        }
        if (resp.url) {
            validateHttpsUrl(resp.url, "Upstream final response URL");
        }

        const clHeader = resp.headers?.get?.("content-length");
        const cl = clHeader ? Number(clHeader) : 0;
        if (Number.isFinite(cl) && cl > maxBytes) {
            await resp.body?.cancel?.().catch(() => {});
            throw new Error(`Upstream response Content-Length (${cl}) exceeds ${maxBytes} byte cap`);
        }

        if (resp.body && typeof resp.body.getReader === "function") {
            const reader = resp.body.getReader();
            const chunks = [];
            let totalBytes = 0;
            try {
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
                    totalBytes += chunk.byteLength;
                    if (totalBytes > maxBytes) {
                        await reader.cancel().catch(() => {});
                        throw new Error(`Upstream streamed body exceeds ${maxBytes} byte cap`);
                    }
                    chunks.push(chunk);
                }
            } finally {
                try { reader.releaseLock(); } catch {}
            }
            return {
                text: Buffer.concat(chunks, totalBytes).toString("utf8"),
                finalUrl: currentUrl,
            };
        }

        const text = await resp.text();
        if (Buffer.byteLength(text, "utf8") > maxBytes) {
            throw new Error(`Upstream body exceeds ${maxBytes} byte cap`);
        }
        return { text, finalUrl: currentUrl };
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
        verifyGolden: false,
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
        } else if (arg === "--verify-golden") {
            opts.verifyGolden = true;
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
    if (opts.commit !== null && !COMMIT_SHA_RE.test(opts.commit)) {
        throw new Error(`--commit must be a 40-character hexadecimal git SHA (got "${opts.commit}")`);
    }
    if (opts.url !== null) {
        validateHttpsUrl(opts.url, "--url");
    }
    return opts;
}

function resolveCandidateMetadata({ opts, upstreamMeta, upstreamChanged, fetchedUrl }) {
    const normalizedCommit = opts.commit ? opts.commit.toLowerCase() : null;
    const pinnedCommit = typeof upstreamMeta.commit === "string" ? upstreamMeta.commit.toLowerCase() : "";

    if (!upstreamChanged) {
        const commit = normalizedCommit || pinnedCommit;
        const rawUrl = opts.url || (normalizedCommit ? deriveUpstreamRawUrl(upstreamMeta, normalizedCommit) : upstreamMeta.rawUrl);
        return { commit, rawUrl, metadataReadyForApply: true, metadataIssue: null };
    }

    // Snapshot bytes changed relative to pinned sieve/upstream/update.txt:
    // never silently inherit the previous commit or pinned rawUrl.
    const commit = normalizedCommit;
    const rawUrl = opts.url || (commit ? deriveUpstreamRawUrl(upstreamMeta, commit) : fetchedUrl || null);

    let metadataIssue = null;
    if (!commit) {
        metadataIssue = `Changed upstream snapshot requires an explicit --commit <40-hex-sha> before --apply (previous commit was ${pinnedCommit})`;
    } else if (commit === pinnedCommit) {
        metadataIssue = `Changed upstream snapshot cannot reuse previous commit ${pinnedCommit}; supply the new --commit <40-hex-sha>`;
    } else if (!rawUrl) {
        metadataIssue = "Changed upstream snapshot requires a resolvable HTTPS --url or GitHub source in sieve/upstream.json";
    } else {
        // If --url points at raw.githubusercontent.com, make sure it pins the exact same --commit (not HEAD or another commit).
        const rawGh = /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/([^/]+)\//i.exec(rawUrl);
        if (rawGh && rawGh[1].toLowerCase() !== commit) {
            metadataIssue = `--url ref "${rawGh[1]}" does not match --commit "${commit}"`;
        }
    }

    return {
        commit,
        rawUrl,
        metadataReadyForApply: metadataIssue === null,
        metadataIssue,
    };
}

export async function runSieveBump(opts = {}) {
    const sieveDir = path.join(REPO_ROOT, "sieve");
    const upstreamMetaPath = path.join(sieveDir, "upstream.json");
    const upstreamMeta = JSON.parse(fs.readFileSync(upstreamMetaPath, "utf8"));
    const pinnedUpstreamPath = path.join(sieveDir, upstreamMeta.file);
    const currentUpstreamRaw = fs.readFileSync(pinnedUpstreamPath, "utf8");
    const currentUpstreamSha = sha256Hex(currentUpstreamRaw);
    const currentBuiltPath = path.join(REPO_ROOT, "src/data/sieve.json");
    const currentBuiltObj = fs.existsSync(currentBuiltPath)
        ? JSON.parse(fs.readFileSync(currentBuiltPath, "utf8"))
        : {};

    let candidateRaw;
    let sourceDesc;
    let fetchedUrl = null;
    if (opts.input) {
        candidateRaw = fs.readFileSync(opts.input, "utf8");
        sourceDesc = opts.input;
    } else if (opts.fetch) {
        const fetchTarget = opts.url ||
            deriveUpstreamRawUrl(upstreamMeta, opts.commit ? opts.commit.toLowerCase() : "HEAD");
        if (!fetchTarget) {
            throw new Error("Could not derive upstream fetch URL; pass --url <https-url>");
        }
        const fetched = await fetchUpstreamText(fetchTarget, { fetchImpl: opts.fetchImpl });
        candidateRaw = fetched.text;
        fetchedUrl = fetched.finalUrl;
        sourceDesc = fetched.finalUrl;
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
    const upstreamChanged = candidateUpstreamSha !== currentUpstreamSha;
    const candidateDate = opts.date || extractDate(candidateUpstreamObj) || (upstreamChanged ? "" : upstreamMeta.date);

    const metaResolution = resolveCandidateMetadata({
        opts,
        upstreamMeta,
        upstreamChanged,
        fetchedUrl,
    });

    const buildResult = buildBundledSieve({
        profile: opts.profile || "sfw",
        dryRun: true,
        upstreamRaw: candidateRaw,
        upstreamMetaOverride: {
            commit: metaResolution.commit || upstreamMeta.commit,
            date: candidateDate,
            sha256: candidateUpstreamSha,
            byteLength: candidateUpstreamBytes,
            rawUrl: metaResolution.rawUrl || upstreamMeta.rawUrl,
        },
        allowValidationErrors: true,
    });

    const builtDiff = diffSieves(currentBuiltObj, buildResult.ordered);
    const upstreamDiff = diffSieves(JSON.parse(currentUpstreamRaw), candidateUpstreamObj);
    const indexStats = computeIndexStats(buildResult.ordered);
    const golden = await verifyGoldenFixtures(buildResult.ordered, {
        committedSieve: currentBuiltObj,
        executeJs: Boolean(opts.verifyGolden),
    });

    const staticValidationOk = Boolean(buildResult.validation.ok) &&
        buildResult.validation.errors.length === 0 &&
        buildResult.unbaselinedHigh.length === 0;
    const validationSummary = {
        ok: staticValidationOk && golden.ok && indexStats.withinBudget,
        staticOk: staticValidationOk,
        goldenOk: golden.ok,
        indexOk: indexStats.withinBudget,
        errors: buildResult.validation.errors,
        warningsCount: buildResult.validation.warnings.length,
        quarantined: buildResult.validation.quarantined,
        highRedosCount: buildResult.highRedos.length,
        unbaselinedHighRedos: buildResult.unbaselinedHigh,
    };

    let applied = false;
    let rebuilt = false;
    if (opts.apply) {
        if (!metaResolution.metadataReadyForApply) {
            throw new Error(`Refusing to --apply: ${metaResolution.metadataIssue}`);
        }
        if (upstreamChanged && !candidateDate) {
            throw new Error("Refusing to --apply: changed upstream snapshot has no date sentinel; pass --date YYYY-MM-DD");
        }
        if (!staticValidationOk) {
            throw new Error(
                `Refusing to --apply: candidate failed static validation (${validationSummary.errors.length} error(s), ` +
                `${validationSummary.unbaselinedHighRedos.length} unbaselined high ReDoS finding(s))`
            );
        }
        if (!indexStats.withinBudget) {
            throw new Error(
                `Refusing to --apply: PF1 catch-all index bucket (${indexStats.general}) exceeds budget (${indexStats.budget})`
            );
        }
        if (!golden.ok) {
            const reasons = [];
            if (golden.failed.length > 0) {
                reasons.push(`${golden.failed.length} Q8 golden fixture(s) failed (${golden.failed.map(f => f.rule).join(", ")}); update tests/fixtures/sieve-golden/ before applying`);
            }
            if (golden.unverifiedJsChanges.length > 0) {
                reasons.push(`${golden.unverifiedJsChanges.length} modified JS golden rule(s) unverified (${golden.unverifiedJsChanges.map(u => u.rule).join(", ")}); review diff and re-run with --verify-golden`);
            }
            throw new Error(`Refusing to --apply: ${reasons.join("; ")}`);
        }

        fs.writeFileSync(pinnedUpstreamPath, candidateRaw, "utf8");
        const nextUpstreamMeta = {
            ...upstreamMeta,
            rawUrl: metaResolution.rawUrl,
            commit: metaResolution.commit,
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
            changed: upstreamChanged,
            commit: metaResolution.commit,
            rawUrl: metaResolution.rawUrl,
            metadataReadyForApply: metaResolution.metadataReadyForApply,
            metadataIssue: metaResolution.metadataIssue,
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
    console.log(
        `  Upstream: commit=${report.upstream.commit || "(unspecified)"} ` +
        `date=${report.upstream.date || "(missing)"} ` +
        `sha256=${report.upstream.sha256.slice(0, 12)}... (${report.upstream.byteLength} bytes)`
    );
    if (report.upstream.metadataIssue) {
        console.log(`  Metadata: ${report.upstream.metadataIssue}`);
    }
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
        `static=${report.validation.staticOk ? "OK" : "FAILED"} ` +
        `golden=${report.validation.goldenOk ? "OK" : "FAILED"} ` +
        `index=${report.validation.indexOk ? "OK" : "FAILED"} ` +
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
        console.log(
            `Golden fixtures (Q8, ${report.golden.mode}): ${report.golden.passed}/${report.golden.total} passed` +
            (report.golden.unverifiedJsChanges.length ? `, ${report.golden.unverifiedJsChanges.length} JS change(s) pending review` : "")
        );
        for (const f of report.golden.failed) {
            console.log(`  [Q8 FAIL] ${f.id} (${f.rule}): ${f.reason}`);
        }
        for (const u of report.golden.unverifiedJsChanges) {
            console.log(`  [Q8 REVIEW] ${u.id} (${u.rule}): ${u.reason}`);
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
        "  --dry-run           Diff and statically validate without executing candidate JS or modifying files (default)",
        "  --input <path>      Candidate upstream update.txt JSON file",
        "  --fetch             Fetch upstream update.txt over HTTPS (defaults to HEAD from sieve/upstream.json source;",
        "                      pass --commit <40-hex> or --url <https-url> to target a pinned revision)",
        "  --url <https-url>   Explicit HTTPS URL when used with --fetch (or recorded source URL with --apply)",
        "  --commit <40-hex>   Required 40-char git commit SHA when applying a changed upstream snapshot",
        "  --date <YYYY-MM-DD> Override upstream date when snapshot lacks a date sentinel",
        "  --profile=sfw|full  Build profile (default: sfw)",
        "  --verify-golden     Run behavioral Q8 JS golden checks inside an isolated `node --permission` child process",
        "  --apply             Write updated sieve/upstream/update.txt and sieve/upstream.json (requires passing checks + new --commit)",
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
