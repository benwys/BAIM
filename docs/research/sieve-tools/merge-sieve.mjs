#!/usr/bin/env node
/**
 * merge-sieve.mjs — Reproducible BAIM sieve build & 3-way user-edit merge prototype.
 *
 * Subcommands:
 *   1. build --base <file> [--rescue <file> --rescue-keys k1,k2] [--patch <file>]
 *            [--drop k1,k2] [--fix-known] [--out <file>] [--manifest <file>]
 *      Produces a deterministic, validated BAIM bundled sieve + SHA-256 build manifest.
 *
 *   2. merge3 --base <last-upstream.json> --local <user.json> --upstream <new-upstream.json>
 *             [--out <merged.json>] [--conflicts <conflicts.json>]
 *      Executes lossless 3-way merge preserving user edits, custom rules (with or without `_`),
 *      user `off` toggles (without re-enabling newly-disabled upstream rules), and reporting
 *      true conflicts for UI resolution.
 *
 *   3. self-test
 *      Runs deterministic verification of both `build` and `merge3` edge cases.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateSieve } from "./validate-sieve.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../../..");

const FIELD_ORDER = ["link", "img", "url", "res", "to", "ci", "dc", "loop", "useimg", "off", "note"];

/**
 * Canonicalize a single rule object for deterministic hashing & comparison.
 * Excludes `note` when comparing functional behavior (`ignoreNote = true`).
 */
export function canonicalizeRule(rule, { ignoreNote = false, ignoreOff = false } = {}) {
    if (!rule || typeof rule !== "object") return rule;
    const out = {};
    for (const k of FIELD_ORDER) {
        if (ignoreNote && k === "note") continue;
        if (ignoreOff && k === "off") continue;
        if (rule[k] !== undefined && rule[k] !== "") {
            out[k] = rule[k];
        }
    }
    for (const k of Object.keys(rule)) {
        if (k === "note" && ignoreNote) continue;
        if (k === "off" && ignoreOff) continue;
        if (!(k in out) && rule[k] !== undefined && rule[k] !== "") {
            out[k] = rule[k];
        }
    }
    return out;
}

export function ruleHash(rule, opts = {}) {
    const json = JSON.stringify(canonicalizeRule(rule, opts));
    return crypto.createHash("sha256").update(json).digest("hex").slice(0, 16);
}

function isDateSentinel(key, rule) {
    return (key === "date" && typeof rule === "string") || (rule && typeof rule === "object" && rule.link === "^sieve_date$");
}

/**
 * Curated safety & hygiene fixes for known defects in Reborn 2026.11.29's bundled sieve:
 *  - Normalize Cyrillic U+0421 homographs in rule names (`TWITCH_Сlips`, `DomСlick.ru`)
 *  - Rewrite exponential ReDoS patterns in `Medium` and `VK`
 */
export function applyKnownHygieneFixes(sieve) {
    const out = {};
    const applied = [];

    for (const [origName, origRule] of Object.entries(sieve)) {
        let name = origName;
        const rule = origRule && typeof origRule === "object" ? { ...origRule } : origRule;

        if (name === "TWITCH_\u0421lips") {
            name = "TWITCH_Clips";
            applied.push({ rule: name, fix: "Normalized Cyrillic U+0421 to Latin C" });
        } else if (name === "Dom\u0421lick.ru") {
            name = "DomClick.ru";
            applied.push({ rule: name, fix: "Normalized Cyrillic U+0421 to Latin C" });
        }

        // Fix exponential ReDoS in Medium: (?:[\w-]+-)+ -> (?:[A-Za-z0-9_]+-+)+
        if (name === "Medium" && typeof rule?.link === "string" && rule.link.includes("(?:[\\w-]+-)+")) {
            rule.link = rule.link.replace("(?:[\\w-]+-)+", "(?:[A-Za-z0-9_]+-+)+");
            applied.push({ rule: name, fix: "Replaced nested ReDoS quantifier (?:[\\w-]+-)+ with disjoint (?:[A-Za-z0-9_]+-+)+" });
        }

        // Fix exponential ReDoS in VK img: (?:\d+,?)+ -> \d+(?:,\d+)* and (?:(\d+x\d+),?)+ -> (\d+x\d+)(?:,(\d+x\d+))*
        if (name === "VK" && typeof rule?.img === "string" && rule.img.includes("(?:\\d+,?)+")) {
            rule.img = rule.img
                .replaceAll("(?:\\d+,?)+", "\\d+(?:,\\d+)*")
                .replace("(?:(\\d+x\\d+),?)+", "(\\d+x\\d+)(?:,(\\d+x\\d+))*");
            applied.push({ rule: name, fix: "Replaced nested ReDoS quantifier (?:\\d+,?)+ with delimited \\d+(?:,\\d+)*" });
        }

        // Fix exponential ReDoS in [Cloudinary] img: optional trailing comma inside repeated transform group
        if (name === "[Cloudinary]" && typeof rule?.img === "string" && rule.img.includes("_[^,/]+,?)+")) {
            const imgTok = "(?:[eghloqrtuwxyz]|\\$\\w+|ar?|bo?|c[os]?|d(?:l|n|pr)?|fl?|if|pg)_[^,/]+";
            const vidTok = "(?:[ghloqwxyr]|a[cfr]?|b[or]?|co?|d[lu]|eo?|fl?|s[op]|v[cs])_[^,/]+";
            rule.img = rule.img
                .replace(`(?:${imgTok},?)+`, `${imgTok}(?:,${imgTok})*`)
                .replace(`(?:${vidTok},?)+`, `${vidTok}(?:,${vidTok})*`);
            applied.push({ rule: name, fix: "Replaced optional-comma nested quantifier _[^,/]+,?)+ with comma-delimited sequence" });
        }

        out[name] = rule;
    }

    return { sieve: out, applied };
}

/**
 * Deterministic build-time sieve composer.
 */
export function buildBundledSieve({
    baseSieve,
    rescueSources = [],
    patchSieve = null,
    dropKeys = [],
    fixKnown = false,
    dateTag = null,
}) {
    const dropSet = new Set(dropKeys);
    let result = {};
    const provenance = {
        date: dateTag || null,
        fromBase: 0,
        rescued: [],
        patched: [],
        dropped: [],
        fixes: [],
    };

    // Preserve date sentinel first (or inject dateTag)
    for (const [k, v] of Object.entries(baseSieve)) {
        if (isDateSentinel(k, v)) {
            const dk = dateTag || k;
            result[dk] = { link: "^sieve_date$", note: v?.note || "" };
            provenance.date = dk;
            break;
        }
    }
    if (!provenance.date && dateTag) {
        result[dateTag] = { link: "^sieve_date$", note: "" };
        provenance.date = dateTag;
    }

    // Separate catch-all tail rules (bracketed rules at the end like [LinkedMedia], [WordPress], [Chevereto])
    // so rescued site-specific rules are inserted BEFORE generic catch-alls.
    const TAIL_CATCHALLS = new Set([
        "[Resize]", "[Audio Formats]", "[Video_formats]", "[LinkedMedia]",
        "[Local_Files]", "[phpGraphy]", "[WordPress]", "[Chevereto]", "[MediaGrabber]",
    ]);

    const tailEntries = [];
    for (const [k, v] of Object.entries(baseSieve)) {
        if (isDateSentinel(k, v)) continue;
        if (dropSet.has(k)) {
            provenance.dropped.push(k);
            continue;
        }
        if (TAIL_CATCHALLS.has(k)) {
            tailEntries.push([k, canonicalizeRule(v)]);
        } else {
            result[k] = canonicalizeRule(v);
            provenance.fromBase++;
        }
    }

    // Rescue explicitly named rules from secondary sources (e.g., DeviantArt, Newgrounds, CivitAI)
    for (const { source, keys, renameMap = {} } of rescueSources) {
        for (const k of keys) {
            if (!(k in source)) continue;
            const targetName = renameMap[k] || k;
            if (targetName in result || dropSet.has(targetName)) continue;
            result[targetName] = canonicalizeRule(source[k]);
            provenance.rescued.push({ from: k, as: targetName });
        }
    }

    // Re-append generic catch-all rules in canonical priority order
    for (const [k, v] of tailEntries) {
        result[k] = v;
        provenance.fromBase++;
    }

    // Apply BAIM overlay patches (exact overrides or additions)
    if (patchSieve && typeof patchSieve === "object") {
        for (const [k, v] of Object.entries(patchSieve)) {
            if (v === null) {
                if (k in result) {
                    delete result[k];
                    provenance.dropped.push(k);
                }
            } else {
                result[k] = canonicalizeRule(v);
                provenance.patched.push(k);
            }
        }
    }

    if (fixKnown) {
        const fixed = applyKnownHygieneFixes(result);
        result = fixed.sieve;
        provenance.fixes = fixed.applied;
    }

    const validation = validateSieve(result, { repoRoot: REPO_ROOT });
    const serialized = JSON.stringify(result, null, 2) + "\n";
    const sha256 = crypto.createHash("sha256").update(serialized, "utf8").digest("hex");

    return {
        sieve: result,
        serialized,
        sha256,
        byteLength: Buffer.byteLength(serialized, "utf8"),
        provenance,
        validation,
    };
}

/**
 * 3-way merge of (base = last-applied upstream, local = user's current sieve, upstream = new upstream).
 *
 * Guarantees:
 *  - User `_`-prefixed rules always survive at top (in user's order), never overwritten.
 *  - User-added non-`_` rules (absent from base and upstream) survive without needing `_` prefix.
 *  - User `off` toggles survive WITHOUT re-enabling rules that upstream newly disabled (`off: 1`).
 *  - User body edits when upstream didn't change the rule survive silently.
 *  - True conflicts (both user and upstream modified body, or user modified & upstream deleted)
 *    keep user's version active by default and return structured conflict entries for UI diffing.
 */
export function mergeSieveThreeWay(baseSieve = {}, localSieve = {}, upstreamSieve = {}) {
    const merged = {};
    const conflicts = [];
    const summary = {
        preservedUnderscore: 0,
        preservedCustomNonUnderscore: 0,
        preservedLocalEdit: 0,
        preservedOffToggle: 0,
        fastForwarded: 0,
        addedFromUpstream: 0,
        removedByUpstream: 0,
        conflictsCount: 0,
    };

    // 1. Place upstream date sentinel first
    for (const [k, v] of Object.entries(upstreamSieve)) {
        if (isDateSentinel(k, v)) {
            merged[k] = v;
            break;
        }
    }

    // 2. Preserve all user `_`-prefixed rules first (priority order)
    for (const [k, v] of Object.entries(localSieve)) {
        if (isDateSentinel(k, v)) continue;
        if (k.startsWith("_")) {
            merged[k] = v;
            summary.preservedUnderscore++;
        }
    }

    // 3. Preserve non-`_` user-created custom rules (not in base, not in upstream)
    for (const [k, v] of Object.entries(localSieve)) {
        if (isDateSentinel(k, v) || k.startsWith("_")) continue;
        if (!(k in baseSieve) && !(k in upstreamSieve)) {
            merged[k] = v;
            summary.preservedCustomNonUnderscore++;
        }
    }

    // 4. Walk upstream rules in upstream's priority order
    for (const [k, upRule] of Object.entries(upstreamSieve)) {
        if (isDateSentinel(k, upRule) || k in merged) continue;

        const baseRule = baseSieve[k];
        const locRule = localSieve[k];

        // Brand-new rule in upstream (not in user's local sieve)
        if (!locRule) {
            // Did user explicitly delete a rule that existed in base?
            if (baseRule && ruleHash(baseRule) === ruleHash(upRule)) {
                // Upstream did not change it; respect user deletion unless user wants restore
                continue;
            }
            merged[k] = upRule;
            summary.addedFromUpstream++;
            continue;
        }

        // Rule exists in both local and upstream
        const baseBodyHash = baseRule ? ruleHash(baseRule, { ignoreOff: true, ignoreNote: true }) : null;
        const locBodyHash = ruleHash(locRule, { ignoreOff: true, ignoreNote: true });
        const upBodyHash = ruleHash(upRule, { ignoreOff: true, ignoreNote: true });

        const userChangedBody = baseRule ? locBodyHash !== baseBodyHash : locBodyHash !== upBodyHash;
        const upstreamChangedBody = baseRule ? upBodyHash !== baseBodyHash : true;

        const baseOff = !!baseRule?.off;
        const locOff = !!locRule?.off;
        const upOff = !!upRule?.off;
        const userChangedOff = baseRule ? locOff !== baseOff : (locOff && !upOff);

        if (!userChangedBody) {
            // Fast-forward body to upstream
            const nextRule = { ...upRule };
            if (userChangedOff) {
                if (locOff) nextRule.off = 1;
                else delete nextRule.off;
                summary.preservedOffToggle++;
            } else if (upOff) {
                // Respect upstream newly disabling a rule (fixes Reborn's service.js:153 bug!)
                nextRule.off = 1;
            }
            merged[k] = nextRule;
            summary.fastForwarded++;
        } else if (!upstreamChangedBody) {
            // Only user modified the rule — keep user's edit silently
            merged[k] = locRule;
            summary.preservedLocalEdit++;
        } else {
            // True 3-way conflict: BOTH user and upstream modified body
            merged[k] = locRule; // safe default: never silently destroy user code
            conflicts.push({
                name: k,
                kind: "both-modified",
                base: baseRule || null,
                local: locRule,
                upstream: upRule,
            });
            summary.conflictsCount++;
        }
    }

    // 5. Check rules removed by upstream that user had modified
    for (const [k, locRule] of Object.entries(localSieve)) {
        if (isDateSentinel(k, locRule) || k.startsWith("_") || k in merged) continue;
        if (k in baseSieve && !(k in upstreamSieve)) {
            const userChangedBody = ruleHash(locRule, { ignoreOff: true, ignoreNote: true }) !==
                ruleHash(baseSieve[k], { ignoreOff: true, ignoreNote: true });
            if (userChangedBody) {
                merged[k] = locRule;
                conflicts.push({
                    name: k,
                    kind: "modified-deleted",
                    base: baseSieve[k],
                    local: locRule,
                    upstream: null,
                });
                summary.conflictsCount++;
            } else {
                summary.removedByUpstream++;
            }
        }
    }

    return { merged, conflicts, summary };
}

function runSelfTest() {
    // 1. Test buildBundledSieve on Reborn baseline + hygiene fixes
    const rebornRaw = fs.readFileSync(path.join(REPO_ROOT, "src/data/sieve.json"), "utf8");
    const reborn = JSON.parse(rebornRaw);
    const rebornVal = validateSieve(reborn, { repoRoot: REPO_ROOT });
    const built = buildBundledSieve({ baseSieve: reborn, fixKnown: true });
    if (!built.validation.ok) {
        throw new Error("Self-test build failed validation: " + JSON.stringify(built.validation.errors));
    }
    if (!built.sieve["TWITCH_Clips"] || built.sieve["TWITCH_\u0421lips"]) {
        throw new Error("Expected Cyrillic homograph TWITCH_Сlips to be normalized");
    }
    if (built.validation.stats.redosHigh >= rebornVal.stats.redosHigh) {
        throw new Error(`Expected ReDoS high count to drop below ${rebornVal.stats.redosHigh}, got ${built.validation.stats.redosHigh}`);
    }

    // 2. Test 3-way merge across all 6 conflict/preservation scenarios
    const base = {
        "2026-11-01": { link: "^sieve_date$", note: "" },
        "Unchanged": { link: "^a\\.com/", to: "$&" },
        "UserDisabled": { link: "^b\\.com/", to: "$&" },
        "UpstreamDisabled": { link: "^c\\.com/", to: "$&" },
        "UserEditedOnly": { link: "^d\\.com/", to: "$&" },
        "BothEdited": { link: "^e\\.com/", to: "$&" },
        "UpstreamRemovedUnedited": { link: "^f\\.com/", to: "$&" },
        "UpstreamRemovedUserEdited": { link: "^g\\.com/", to: "$&" },
    };
    const local = {
        "2026-11-01": { link: "^sieve_date$", note: "" },
        "_MyPinned": { link: "^pinned\\.test/", to: "$&" },
        "MyCustomRule": { link: "^custom\\.test/", to: "$&" },
        "Unchanged": { link: "^a\\.com/", to: "$&" },
        "UserDisabled": { link: "^b\\.com/", to: "$&", off: 1 },
        "UpstreamDisabled": { link: "^c\\.com/", to: "$&" },
        "UserEditedOnly": { link: "^d\\.com/v2", to: "$&" },
        "BothEdited": { link: "^e\\.com/mine", to: "$&" },
        "UpstreamRemovedUnedited": { link: "^f\\.com/", to: "$&" },
        "UpstreamRemovedUserEdited": { link: "^g\\.com/mine", to: "$&" },
    };
    const upstream = {
        "2026-12-01": { link: "^sieve_date$", note: "" },
        "Unchanged": { link: "^a\\.com/new", to: "$&" },
        "UserDisabled": { link: "^b\\.com/new", to: "$&" },
        "UpstreamDisabled": { link: "^c\\.com/", to: "$&", off: 1 },
        "UserEditedOnly": { link: "^d\\.com/", to: "$&" },
        "BothEdited": { link: "^e\\.com/upstream", to: "$&" },
        "BrandNew": { link: "^new\\.com/", to: "$&" },
    };

    const m = mergeSieveThreeWay(base, local, upstream);
    const assert = (cond, msg) => { if (!cond) throw new Error("Assertion failed: " + msg); };
    assert("2026-12-01" in m.merged && !("2026-11-01" in m.merged), "Date sentinel updated");
    assert("_MyPinned" in m.merged, "_-prefixed rule preserved");
    assert("MyCustomRule" in m.merged, "Non-_ custom rule preserved");
    assert(m.merged["Unchanged"].link === "^a\\.com/new", "Unchanged rule fast-forwarded");
    assert(m.merged["UserDisabled"].link === "^b\\.com/new" && m.merged["UserDisabled"].off === 1, "User off toggle preserved with updated body");
    assert(m.merged["UpstreamDisabled"].off === 1, "Newly-disabled upstream rule stays off (Reborn bug fixed)");
    assert(m.merged["UserEditedOnly"].link === "^d\\.com/v2", "User-only edit preserved silently");
    assert(m.merged["BothEdited"].link === "^e\\.com/mine", "Both-modified kept user copy as safe default");
    assert(!("UpstreamRemovedUnedited" in m.merged), "Unedited upstream-deleted rule removed");
    assert("UpstreamRemovedUserEdited" in m.merged, "Edited upstream-deleted rule retained & flagged");
    assert("BrandNew" in m.merged, "Brand-new upstream rule added");
    assert(m.conflicts.length === 2, `Expected 2 conflicts, got ${m.conflicts.length}`);

    console.log("self-test PASSED:");
    console.log("  build:", {
        sha256: built.sha256.slice(0, 16) + "...",
        keys: built.validation.totalKeys,
        redosHighBefore: rebornVal.stats.redosHigh,
        redosHighAfter: built.validation.stats.redosHigh,
        fixes: built.provenance.fixes,
    });
    console.log("  merge3:", m.summary, "conflicts:", m.conflicts.map(c => `${c.name}(${c.kind})`));
}

// CLI entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
    const [cmd, ...rest] = process.argv.slice(2);
    const argVal = (flag) => {
        const idx = rest.indexOf(flag);
        return idx !== -1 ? rest[idx + 1] : null;
    };

    if (cmd === "self-test") {
        runSelfTest();
        process.exit(0);
    }

    if (cmd === "build") {
        const basePath = argVal("--base");
        if (!basePath) {
            console.error("Missing --base <sieve.json>");
            process.exit(2);
        }
        const baseSieve = JSON.parse(fs.readFileSync(basePath, "utf8"));
        const rescuePath = argVal("--rescue");
        const rescueKeys = (argVal("--rescue-keys") || "").split(",").filter(Boolean);
        const rescueSources = rescuePath && rescueKeys.length
            ? [{ source: JSON.parse(fs.readFileSync(rescuePath, "utf8")), keys: rescueKeys }]
            : [];
        const patchPath = argVal("--patch");
        const patchSieve = patchPath ? JSON.parse(fs.readFileSync(patchPath, "utf8")) : null;
        const dropKeys = (argVal("--drop") || "").split(",").filter(Boolean);
        const fixKnown = rest.includes("--fix-known");
        const dateTag = argVal("--date");

        const built = buildBundledSieve({ baseSieve, rescueSources, patchSieve, dropKeys, fixKnown, dateTag });
        if (!built.validation.ok) {
            console.error("Build REJECTED by validator:", built.validation.errors);
            process.exit(1);
        }
        const outPath = argVal("--out");
        if (outPath) fs.writeFileSync(outPath, built.serialized, "utf8");
        const manifestObj = {
            sha256: built.sha256,
            byteLength: built.byteLength,
            totalKeys: built.validation.totalKeys,
            activeRules: built.validation.activeRules,
            disabledRules: built.validation.disabledRules,
            provenance: built.provenance,
            validationStats: built.validation.stats,
            warnings: built.validation.warnings,
        };
        const manifestPath = argVal("--manifest");
        if (manifestPath) fs.writeFileSync(manifestPath, JSON.stringify(manifestObj, null, 2) + "\n", "utf8");
        console.log(JSON.stringify(manifestObj, null, 2));
        process.exit(0);
    }

    if (cmd === "merge3") {
        const baseSieve = JSON.parse(fs.readFileSync(argVal("--base"), "utf8"));
        const localSieve = JSON.parse(fs.readFileSync(argVal("--local"), "utf8"));
        const upstreamSieve = JSON.parse(fs.readFileSync(argVal("--upstream"), "utf8"));
        const res = mergeSieveThreeWay(baseSieve, localSieve, upstreamSieve);
        const outPath = argVal("--out");
        if (outPath) fs.writeFileSync(outPath, JSON.stringify(res.merged, null, 2) + "\n", "utf8");
        const confPath = argVal("--conflicts");
        if (confPath) fs.writeFileSync(confPath, JSON.stringify(res.conflicts, null, 2) + "\n", "utf8");
        console.log(JSON.stringify({ summary: res.summary, conflicts: res.conflicts.map(c => ({ name: c.name, kind: c.kind })) }, null, 2));
        process.exit(0);
    }

    console.error("Usage: node merge-sieve.mjs <build|merge3|self-test> ...");
    process.exit(2);
}
