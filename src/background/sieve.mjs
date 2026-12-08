import { get, patch } from "./store.mjs";
import { transformToAsync } from "./async_transform.js";

const MAX_SIEVE_BYTES = 8 * 1024 * 1024;
const PREVIEW_TTL_MS = 30 * 60 * 1000;
const PREVIEW_MAX_ENTRIES = 16;
const WEEKLY_CHECK_MS = 7 * 24 * 60 * 60 * 1000;

const previewCache = new Map();
let remoteModulePromise = null;

const BACKUP_ENVELOPE_KEYS = new Set(["sieve", "sieveBase", "sieveMeta", "sieveUpdate"]);
const BUNDLED_REF_KEY = "$bundledRef";
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

function isPlainObject(val) {
    if (val === null || typeof val !== "object") return false;
    if (Object.prototype.toString.call(val) !== "[object Object]") return false;
    const proto = Object.getPrototypeOf(val);
    return proto === null || Object.getPrototypeOf(proto) === null;
}

export function isBundledRef(val) {
    if (!isPlainObject(val)) return false;
    const keys = Object.keys(val);
    return keys.length === 1 && keys[0] === BUNDLED_REF_KEY &&
        typeof val[BUNDLED_REF_KEY] === "string" && SHA256_HEX_RE.test(val[BUNDLED_REF_KEY]);
}

export function makeBundledRef(sha256) {
    if (typeof sha256 !== "string") return null;
    const normalized = sha256.trim().toLowerCase();
    if (!SHA256_HEX_RE.test(normalized)) return null;
    return { [BUNDLED_REF_KEY]: normalized };
}

function sievesEqualExact(a, b) {
    if (!isPlainObject(a) || !isPlainObject(b)) return false;
    if (a === b) return true;
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (let i = 0; i < keysA.length; i++) {
        const k = keysA[i];
        if (k !== keysB[i]) return false;
        if (JSON.stringify(canonicalRuleForCompare(a[k])) !==
            JSON.stringify(canonicalRuleForCompare(b[k]))) {
            return false;
        }
    }
    return true;
}

export function compactSieveRef(sieveObj, bundledObj, bundledSha) {
    if (isBundledRef(sieveObj)) return sieveObj;
    const ref = makeBundledRef(bundledSha);
    if (!ref || !isPlainObject(sieveObj) || !isPlainObject(bundledObj)) {
        return isPlainObject(sieveObj) ? sieveObj : {};
    }
    return sievesEqualExact(sieveObj, bundledObj) ? ref : sieveObj;
}

function compactBaseForStorage(baseObj, companionSieve, bundledObj, bundledSha) {
    const ref = makeBundledRef(bundledSha);
    if (
        ref &&
        isPlainObject(baseObj) &&
        isPlainObject(companionSieve) &&
        isPlainObject(bundledObj) &&
        !isBundledRef(companionSieve) &&
        sievesEqualExact(baseObj, bundledObj) &&
        sievesEqualExact(companionSieve, bundledObj) &&
        JSON.stringify(companionSieve) === JSON.stringify(bundledObj)
    ) {
        return ref;
    }
    return isPlainObject(baseObj) ? baseObj : {};
}

async function sha256Sieve(sieveObj) {
    if (!isPlainObject(sieveObj) || isBundledRef(sieveObj)) return "";
    return sha256Text(`${JSON.stringify(sieveObj, null, 2)}\n`);
}

export async function resolveSieveRef(stored, { bundledObj = null, bundledSha = "", fallbackSieve = null } = {}) {
    if (!isBundledRef(stored)) {
        return isPlainObject(stored) ? stored : null;
    }
    const targetSha = stored[BUNDLED_REF_KEY];
    if (isPlainObject(bundledObj)) {
        const normalizedSha = typeof bundledSha === "string" ? bundledSha.trim().toLowerCase() : "";
        if (SHA256_HEX_RE.test(normalizedSha) && normalizedSha === targetSha) {
            return bundledObj;
        }
        if (await sha256Sieve(bundledObj) === targetSha) {
            return bundledObj;
        }
    }
    if (isPlainObject(fallbackSieve) && !isBundledRef(fallbackSieve)) {
        if (await sha256Sieve(fallbackSieve) === targetSha) {
            return fallbackSieve;
        }
    }
    return null;
}

function defaultSieveMeta() {
    return {
        source: "bundled",
        date: "",
        sha256: "",
        appliedAt: 0,
    };
}

function normalizeBackupMeta(rawMeta) {
    if (!isPlainObject(rawMeta)) return defaultSieveMeta();
    const out = {
        source: ["bundled", "remote", "file"].includes(rawMeta.source) ? rawMeta.source : "bundled",
        date: typeof rawMeta.date === "string" ? rawMeta.date : "",
        sha256: typeof rawMeta.sha256 === "string" ? rawMeta.sha256 : "",
        appliedAt: typeof rawMeta.appliedAt === "number" && Number.isFinite(rawMeta.appliedAt) && rawMeta.appliedAt >= 0
            ? rawMeta.appliedAt : 0,
    };
    if (typeof rawMeta.upstreamCommit === "string" && rawMeta.upstreamCommit) {
        out.upstreamCommit = rawMeta.upstreamCommit;
    }
    return out;
}

function makeBackupSnapshot(before, { bundledObj = null, bundledSha = "", resolvedBeforeBase = null } = {}) {
    const prevUpdate = isPlainObject(before.sieveUpdate) ? before.sieveUpdate : {};
    const rawSieve = isPlainObject(before.sieve) ? before.sieve : {};
    const compactedSieve = compactSieveRef(rawSieve, bundledObj, bundledSha);
    const normalizedSha = typeof bundledSha === "string" ? bundledSha.trim().toLowerCase() : "";

    let backupBase;
    if (isBundledRef(before.sieveBase)) {
        if (normalizedSha && before.sieveBase[BUNDLED_REF_KEY] === normalizedSha) {
            backupBase = before.sieveBase;
        } else if (
            isPlainObject(resolvedBeforeBase) &&
            !isBundledRef(compactedSieve) &&
            sievesEqualExact(resolvedBeforeBase, rawSieve) &&
            JSON.stringify(resolvedBeforeBase) === JSON.stringify(rawSieve)
        ) {
            // Retain old-version $bundledRef only when backup.sieve is stored full and
            // hashes identically to the referenced snapshot so Undo stays verifiable.
            backupBase = before.sieveBase;
        } else if (isPlainObject(resolvedBeforeBase)) {
            backupBase = compactSieveRef(resolvedBeforeBase, bundledObj, normalizedSha);
        } else {
            backupBase = {};
        }
    } else {
        const rawBase = isPlainObject(before.sieveBase) ? before.sieveBase : {};
        backupBase = compactSieveRef(rawBase, bundledObj, normalizedSha);
    }

    return {
        sieve: compactedSieve,
        sieveBase: backupBase,
        sieveMeta: normalizeBackupMeta(before.sieveMeta),
        sieveUpdate: {
            lastApplied: typeof prevUpdate.lastApplied === "number" && Number.isFinite(prevUpdate.lastApplied)
                ? prevUpdate.lastApplied : 0,
            etag: typeof prevUpdate.etag === "string" ? prevUpdate.etag : "",
            lastModified: typeof prevUpdate.lastModified === "string" ? prevUpdate.lastModified : "",
            conflicts: Array.isArray(prevUpdate.conflicts)
                ? prevUpdate.conflicts.filter(c => typeof c === "string") : [],
        },
    };
}

function isStructuredBackup(backup) {
    if (!isPlainObject(backup)) return false;
    if (!Object.hasOwn(backup, "sieve") || !Object.hasOwn(backup, "sieveBase") || !Object.hasOwn(backup, "sieveMeta")) {
        return false;
    }
    const keys = Object.keys(backup);
    if (!keys.every(k => BACKUP_ENVELOPE_KEYS.has(k) && isPlainObject(backup[k]))) {
        return false;
    }
    const meta = backup.sieveMeta;
    return typeof meta.source === "string" && typeof meta.sha256 === "string" && typeof meta.appliedAt === "number";
}

function canonicalRuleForCompare(rule) {
    if (!isPlainObject(rule)) return rule;
    const out = {};
    for (const k of Object.keys(rule).sort()) {
        if (rule[k] !== undefined) out[k] = rule[k];
    }
    return out;
}

function canonicalBodyWithoutOff(rule) {
    if (!isPlainObject(rule)) return JSON.stringify(rule);
    const out = {};
    for (const k of Object.keys(rule).sort()) {
        if (k === "off") continue;
        if (rule[k] !== undefined) out[k] = rule[k];
    }
    return JSON.stringify(out);
}

function sievesEqual(a, b) {
    const entriesA = Object.entries(isPlainObject(a) ? a : {}).filter(([k, v]) => !isDateSentinel(k, v));
    const entriesB = Object.entries(isPlainObject(b) ? b : {}).filter(([k, v]) => !isDateSentinel(k, v));
    if (entriesA.length !== entriesB.length) return false;
    for (let i = 0; i < entriesA.length; i++) {
        if (entriesA[i][0] !== entriesB[i][0]) return false;
        if (JSON.stringify(canonicalRuleForCompare(entriesA[i][1])) !==
            JSON.stringify(canonicalRuleForCompare(entriesB[i][1]))) {
            return false;
        }
    }
    return true;
}

function isDateSentinel(name, rule) {
    if (name === "date" && typeof rule === "string") return true;
    return Boolean(rule && typeof rule === "object" && rule.link === "^sieve_date$");
}

function extractSieveDate(sieveObj) {
    if (!isPlainObject(sieveObj)) return null;
    for (const [key, rule] of Object.entries(sieveObj)) {
        if (rule && typeof rule === "object" && rule.link === "^sieve_date$") {
            return key;
        }
    }
    if (typeof sieveObj.date === "string" && sieveObj.date.trim()) {
        return sieveObj.date.trim();
    }
    return null;
}

function countRules(sieveObj) {
    if (!isPlainObject(sieveObj)) return 0;
    let count = 0;
    for (const [key, rule] of Object.entries(sieveObj)) {
        if (!isDateSentinel(key, rule)) count++;
    }
    return count;
}

function isJsField(field, value) {
    if (typeof value !== "string") return false;
    if (field === "res" || field === "to") return /^:\n/.test(value);
    if (field === "url") return /^:\s*\S/.test(value);
    return false;
}

function hasNewOrChangedJs(localRule, remoteRule) {
    if (!isPlainObject(remoteRule)) return false;
    for (const field of ["res", "to", "url"]) {
        if (isJsField(field, remoteRule[field])) {
            const localVal = isPlainObject(localRule) ? localRule[field] : undefined;
            if (localVal !== remoteRule[field]) return true;
        }
    }
    return false;
}

function isOlderIsoDate(candidate, existing) {
    if (typeof candidate !== "string" || typeof existing !== "string") return false;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(candidate) || !/^\d{4}-\d{2}-\d{2}$/.test(existing)) {
        return false;
    }
    return candidate < existing;
}

function getSieveMerge() {
    const mergeLib = globalThis.BAIM?.lib?.sieveMerge;
    if (!mergeLib) throw new Error("BAIM.lib.sieveMerge is not loaded");
    return mergeLib;
}

function getSieveValidate() {
    const validateLib = globalThis.BAIM?.lib?.sieveValidate;
    if (!validateLib) throw new Error("BAIM.lib.sieveValidate is not loaded");
    return validateLib;
}

function getAcornParse() {
    const acorn = globalThis.acorn;
    if (acorn && typeof acorn.parse === "function") {
        return (code, opts) => acorn.parse(code, opts);
    }
    return null;
}

async function sha256Text(text) {
    const bytes = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const view = new Uint8Array(digest);
    let hex = "";
    for (let i = 0; i < view.length; i++) {
        hex += view[i].toString(16).padStart(2, "0");
    }
    return hex;
}

function generateToken() {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    let out = "";
    for (let i = 0; i < bytes.length; i++) {
        out += bytes[i].toString(16).padStart(2, "0");
    }
    return out;
}

function prunePreviewCache() {
    const now = Date.now();
    for (const [token, entry] of previewCache.entries()) {
        if (now - entry.createdAt > PREVIEW_TTL_MS) {
            previewCache.delete(token);
        }
    }
    while (previewCache.size >= PREVIEW_MAX_ENTRIES) {
        const oldestKey = previewCache.keys().next().value;
        if (oldestKey === undefined) break;
        previewCache.delete(oldestKey);
    }
}

async function loadRemoteModule() {
    if (!remoteModulePromise) {
        remoteModulePromise = import("./sieve-remote.mjs").catch(err => {
            remoteModulePromise = null;
            console.info("[BAIM sieve] Remote sieve module unavailable:", err?.message || err);
            return null;
        });
    }
    return remoteModulePromise;
}

async function loadBundledSieveText() {
    const response = await fetch(browser.runtime.getURL("data/sieve.json"));
    if (!response.ok) {
        throw new Error(`Failed to load bundled sieve (HTTP ${response.status})`);
    }
    return response.text();
}

export async function loadBundledMeta() {
    try {
        const response = await fetch(browser.runtime.getURL("data/sieve-meta.json"));
        if (!response.ok) {
            return null;
        }
        const meta = await response.json();
        return isPlainObject(meta) ? meta : null;
    } catch (err) {
        console.debug("[BAIM sieve] Bundled sieve-meta.json not available:", err?.message || err);
        return null;
    }
}

async function tryLoadBundledSnapshot() {
    try {
        const [rawText, bundledMeta] = await Promise.all([loadBundledSieveText(), loadBundledMeta()]);
        const bundledObj = JSON.parse(rawText);
        if (!isPlainObject(bundledObj)) return null;
        const metaSha = typeof bundledMeta?.sha256 === "string" ? bundledMeta.sha256.trim().toLowerCase() : "";
        const bundledSha = SHA256_HEX_RE.test(metaSha) ? metaSha : await sha256Text(rawText);
        return { bundledObj, bundledSha, bundledMeta, rawText };
    } catch {
        return null;
    }
}

function applyRenamesShallow(sieveObj, renames) {
    const out = {};
    if (!isPlainObject(sieveObj)) return out;
    const hasRenames = isPlainObject(renames);
    for (const [origKey, val] of Object.entries(sieveObj)) {
        let targetKey = origKey;
        if (hasRenames && Object.hasOwn(renames, origKey)) {
            const candidate = renames[origKey];
            if (
                typeof candidate === "string" &&
                candidate &&
                candidate !== origKey &&
                !Object.hasOwn(sieveObj, candidate) &&
                !Object.hasOwn(out, candidate)
            ) {
                targetKey = candidate;
            }
        }
        out[targetKey] = val;
    }
    return out;
}

function buildQuarantineSafeInputs(base, local, incoming, quarantinedNames, renames) {
    const renamedBase = applyRenamesShallow(base, renames);
    const renamedLocal = applyRenamesShallow(local, renames);

    const effectiveBase = { ...renamedBase };
    const effectiveRemote = {};
    const safeIncomingForBase = {};

    for (const [name, rule] of Object.entries(incoming)) {
        if (quarantinedNames.has(name)) {
            // SPEC §6.9: quarantined incoming rules are not applied (L's version stays, or rule is not added).
            if (Object.hasOwn(renamedLocal, name)) {
                effectiveBase[name] = renamedLocal[name];
                effectiveRemote[name] = renamedLocal[name];
            } else {
                delete effectiveBase[name];
            }
            continue;
        }
        effectiveRemote[name] = rule;
        safeIncomingForBase[name] = rule;
    }

    return {
        effectiveBase,
        effectiveLocal: renamedLocal,
        effectiveRemote,
        safeIncomingForBase,
        renamedBase,
    };
}

function summarizeChanges(changes, quarantinedCount) {
    const counts = {
        added: 0,
        updated: 0,
        removed: 0,
        conflict: 0,
        keptLocal: 0,
        localOnly: 0,
        offKept: 0,
        jsChanged: 0,
        quarantined: quarantinedCount,
    };
    for (const ch of changes) {
        if (ch.kind === "added") counts.added++;
        else if (ch.kind === "updated") counts.updated++;
        else if (ch.kind === "removed") counts.removed++;
        else if (ch.kind === "conflict") counts.conflict++;
        else if (ch.kind === "kept-local") counts.keptLocal++;
        else if (ch.kind === "local-only") counts.localOnly++;
        else if (ch.kind === "off-kept") counts.offKept++;
        if (ch.jsChanged) counts.jsChanged++;
    }
    return counts;
}

async function setConflictTitle(conflictCount) {
    if (!browser.browserAction?.setTitle) return;
    try {
        const conflictTitle = browser.i18n?.getMessage("ACTION_TITLE_SIEVE_CONFLICTS");
        const baseTitle = conflictTitle || browser.i18n?.getMessage("ACTION_TITLE") || "BAIM";
        const title = conflictCount > 0 ? `${baseTitle} (${conflictCount})` : baseTitle;
        await browser.browserAction.setTitle({ title });
    } catch (err) {
        console.warn("[BAIM sieve] Could not update toolbar title:", err);
    }
}

async function resetConflictTitle() {
    if (!browser.browserAction?.setTitle) return;
    try {
        const title = browser.i18n?.getMessage("ACTION_TITLE") || "BAIM";
        await browser.browserAction.setTitle({ title });
    } catch (err) {
        console.warn("[BAIM sieve] Could not reset toolbar title:", err);
    }
}

async function setUpdateAvailableBadge() {
    if (!browser.browserAction?.setBadgeText) return;
    try {
        // Reserve "!" exclusively for ready failure (SPEC §6.7).
        const current = await browser.browserAction.getBadgeText?.({});
        if (current === "!") return;
        await browser.browserAction.setBadgeText({ text: "↑" });
        await browser.browserAction.setBadgeBackgroundColor?.({ color: "#2563eb" });
        await browser.browserAction.setBadgeTextColor?.({ color: "#ffffff" });
    } catch (err) {
        console.warn("[BAIM sieve] Could not set update badge:", err);
    }
}

async function clearUpdateAvailableBadge() {
    if (!browser.browserAction?.setBadgeText) return;
    try {
        const current = await browser.browserAction.getBadgeText?.({});
        if (current === "↑") {
            await browser.browserAction.setBadgeText({ text: "" });
        }
    } catch (err) {
        console.warn("[BAIM sieve] Could not clear update badge:", err);
    }
}

export function compileSieve(newSieve) {
    if (typeof newSieve === "string") newSieve = JSON.parse(newSieve);
    else newSieve = JSON.parse(JSON.stringify(newSieve || {}));
    const cachedSieve = [];
    const cachedSieveRes = [];

    for (const ruleName in newSieve) {
        if (!Object.hasOwn(newSieve, ruleName)) continue;
        const rule = newSieve[ruleName];
        if (!rule || typeof rule !== "object" || isDateSentinel(ruleName, rule)) continue;
        if ((!rule.link && !rule.img) || (rule.img && !rule.to && !rule.res)) continue;
        if (rule.off) continue;
        try {
            if (rule.res) {
                if (/^:\n/.test(rule.res)) {
                    cachedSieveRes[cachedSieve.length] = rule.res.slice(2);
                    rule.res = 1;
                } else {
                    if (rule.res.indexOf("\n") > -1) {
                        const lines = rule.res.split(/\n+/);
                        rule.res = RegExp(lines[0]);
                        if (lines[1]) rule.res = [rule.res, RegExp(lines[1])];
                    } else {
                        rule.res = RegExp(rule.res);
                    }
                    cachedSieveRes[cachedSieve.length] = rule.res;
                    rule.res = true;
                }
            }
        } catch (ex) {
            console.error(`[BAIM sieve ${ruleName}]`, rule, ex);
            continue;
        }
        if (rule.to && rule.to.indexOf("\n") > 0 && rule.to.indexOf(":\n") !== 0) {
            rule.to = rule.to.split("\n");
        }
        delete rule.note;
        rule.name = ruleName;
        cachedSieve.push(rule);
    }
    return { rules: cachedSieve, resolvers: cachedSieveRes };
}

export function validateSieve(input, opts = {}) {
    const sieveValidate = getSieveValidate();
    const parse = opts.parse ?? getAcornParse();
    const transform = opts.transform ?? (parse ? transformToAsync : null);
    return sieveValidate.validate(input, { ...opts, parse, transform });
}

export async function sieveCheck() {
    const remote = await loadRemoteModule();
    if (!remote) return { error: "remote_disabled" };

    const prefs = await get(["tls", "sieveUpdate", "sieveMeta"]);
    if (prefs.tls?.sieveConsent !== true) {
        return { error: "no_consent" };
    }

    const repoUrl = prefs.tls?.sieveRepository || "";
    const prevUpdate = prefs.sieveUpdate || {};
    const prevMeta = prefs.sieveMeta || {};
    const result = await remote.checkRemote(repoUrl, {
        etag: prevUpdate.etag || "",
        lastModified: prevUpdate.lastModified || "",
        currentSha256: prevMeta.sha256 || "",
    });
    if (result.error) {
        return { error: result.error, message: result.message };
    }

    const now = Date.now();
    const available = Boolean(result.available);
    await patch(before => {
        const current = before.sieveUpdate || {};
        const nextUpdate = {
            ...current,
            lastCheck: now,
            available,
        };
        // Only advance conditional validators when remote matches current applied snapshot
        // so a later 304 never masks an unapplied update.
        if (!available) {
            if (result.etag) nextUpdate.etag = result.etag;
            if (result.lastModified) nextUpdate.lastModified = result.lastModified;
        }
        return { sieveUpdate: nextUpdate };
    }, { origin: "sieve_check" });

    if (available) {
        await setUpdateAvailableBadge();
    } else {
        await clearUpdateAvailableBadge();
    }

    return {
        available,
        remoteDate: result.remoteDate ?? null,
        sha256: result.sha256 ?? null,
        etag: result.etag ?? "",
        lastModified: result.lastModified ?? "",
    };
}

export async function sievePreview(message = {}) {
    const source = message?.source;
    if (!["remote", "bundled", "file"].includes(source)) {
        return { error: "invalid_source", message: "Unsupported sieve source" };
    }

    const prefs = await get(["tls", "sieve", "sieveBase"]);
    let rawText;
    let sha256;
    let renames = null;
    let bundledMeta = null;
    let etag = "";
    let lastModified = "";

    if (source === "bundled") {
        [rawText, bundledMeta] = await Promise.all([loadBundledSieveText(), loadBundledMeta()]);
        sha256 = bundledMeta?.sha256 || await sha256Text(rawText);
        renames = isPlainObject(bundledMeta?.renames) ? bundledMeta.renames : null;
    } else if (source === "file") {
        if (typeof message.text !== "string" || !message.text.trim()) {
            return { error: "invalid_sieve", message: "Sieve input is empty" };
        }
        if (new TextEncoder().encode(message.text).byteLength > MAX_SIEVE_BYTES) {
            return { error: "too_large", message: "Sieve input exceeds 8 MiB limit" };
        }
        rawText = message.text;
        sha256 = await sha256Text(rawText);
    } else {
        const remote = await loadRemoteModule();
        if (!remote) return { error: "remote_disabled" };
        if (prefs.tls?.sieveConsent !== true) {
            return { error: "no_consent" };
        }
        const fetched = await remote.fetchRemote(prefs.tls?.sieveRepository || "");
        if (fetched.error) {
            return { error: fetched.error, message: fetched.message };
        }
        rawText = fetched.text;
        sha256 = fetched.sha256;
        etag = fetched.etag || "";
        lastModified = fetched.lastModified || "";
    }

    const validation = validateSieve(rawText);
    const stage2Errors = validation.errors.filter(e => e.stage === 2);
    if (stage2Errors.length > 0) {
        return {
            error: "invalid_sieve",
            message: stage2Errors[0].message,
            validation: {
                errors: validation.errors,
                warnings: validation.warnings,
                quarantined: validation.quarantined,
            },
            changes: [],
            meta: { source, date: null, sha256, ruleCount: 0 },
        };
    }

    const incomingObj = JSON.parse(rawText);
    let resolvedBase;
    if (isBundledRef(prefs.sieveBase)) {
        const snap = source === "bundled"
            ? { bundledObj: incomingObj, bundledSha: sha256 }
            : await tryLoadBundledSnapshot();
        resolvedBase = await resolveSieveRef(prefs.sieveBase, {
            bundledObj: snap?.bundledObj || null,
            bundledSha: snap?.bundledSha || "",
            fallbackSieve: prefs.sieve,
        });
        if (!resolvedBase) {
            console.warn("[BAIM sieve] Could not resolve stored sieveBase reference during preview; using empty base");
            resolvedBase = {};
        }
    } else {
        resolvedBase = isPlainObject(prefs.sieveBase) ? prefs.sieveBase : {};
    }

    const quarantinedNames = new Set(validation.quarantined.map(q => q.rule));
    const prepared = buildQuarantineSafeInputs(
        resolvedBase,
        prefs.sieve || {},
        incomingObj,
        quarantinedNames,
        renames
    );

    const validRuleCount = countRules(prepared.safeIncomingForBase);
    const date = extractSieveDate(incomingObj) || (source === "bundled" ? bundledMeta?.date || null : null);
    if (validRuleCount === 0) {
        return {
            error: "invalid_sieve",
            message: "All rules in incoming sieve failed validation",
            validation: {
                errors: validation.errors,
                warnings: validation.warnings,
                quarantined: validation.quarantined,
            },
            changes: [],
            meta: { source, date, sha256, ruleCount: 0 },
        };
    }

    const sieveMerge = getSieveMerge();
    const mergeOutput = sieveMerge.merge({
        base: prepared.effectiveBase,
        local: prepared.effectiveLocal,
        remote: prepared.effectiveRemote,
        renames: null, // already applied cleanly in prepared inputs
    });

    const jsChanged = [];
    const changes = mergeOutput.changes.map(ch => {
        const ruleJsChanged = hasNewOrChangedJs(ch.local, ch.remote);
        if (ruleJsChanged) jsChanged.push(ch.name);
        return { ...ch, jsChanged: ruleJsChanged };
    });
    const counts = summarizeChanges(changes, validation.quarantined.length);

    const meta = {
        source,
        date,
        sha256,
        ruleCount: validRuleCount,
    };
    if (source === "bundled" && bundledMeta?.upstreamCommit) {
        meta.upstreamCommit = bundledMeta.upstreamCommit;
    }

    prunePreviewCache();
    const token = generateToken();
    previewCache.set(token, {
        source,
        mergeOutput,
        safeIncomingForBase: prepared.safeIncomingForBase,
        renamedBase: prepared.renamedBase,
        bundledObj: source === "bundled" ? incomingObj : null,
        quarantinedNames,
        counts,
        meta,
        etag,
        lastModified,
        createdAt: Date.now(),
    });

    return {
        token,
        changes,
        counts,
        jsChanged,
        validation: {
            errors: validation.errors,
            warnings: validation.warnings,
            quarantined: validation.quarantined,
        },
        meta,
    };
}

export async function sieveApply(message = {}) {
    prunePreviewCache();
    const token = message?.token;
    if (typeof token !== "string" || !previewCache.has(token)) {
        return { error: "invalid_token", message: "Preview token is missing or expired" };
    }
    const choices = message?.choices === undefined ? {} : message.choices;
    if (!isPlainObject(choices)) {
        return { error: "invalid_choices", message: "Conflict choices must be an object" };
    }

    const entry = previewCache.get(token);
    const sieveMerge = getSieveMerge();
    const finalSieve = sieveMerge.applyChoices(entry.mergeOutput, choices);

    // SPEC §6.9: validate every sieve before it enters storage.
    const finalVal = validateSieve(finalSieve);
    if (!finalVal.ok) {
        return {
            error: "validation_failed",
            message: finalVal.errors[0]?.message || "Merged sieve failed validation",
            validation: {
                errors: finalVal.errors,
                warnings: finalVal.warnings,
                quarantined: finalVal.quarantined,
            },
        };
    }

    const snap = entry.source === "bundled" && isPlainObject(entry.bundledObj)
        ? { bundledObj: entry.bundledObj, bundledSha: entry.meta.sha256 || "" }
        : await tryLoadBundledSnapshot();
    const preApplyPrefs = await get(["sieve", "sieveBase"]);
    const resolvedBeforeBase = await resolveSieveRef(preApplyPrefs.sieveBase, {
        bundledObj: snap?.bundledObj || null,
        bundledSha: snap?.bundledSha || "",
        fallbackSieve: preApplyPrefs.sieve,
    });

    const now = Date.now();
    await patch(before => {
        const nextSieveBase = { ...entry.safeIncomingForBase };
        const fallbackBase = isPlainObject(resolvedBeforeBase)
            ? resolvedBeforeBase
            : (isPlainObject(before.sieveBase) && !isBundledRef(before.sieveBase) ? before.sieveBase : null);
        for (const qName of entry.quarantinedNames) {
            if (entry.renamedBase && Object.hasOwn(entry.renamedBase, qName)) {
                nextSieveBase[qName] = entry.renamedBase[qName];
            } else if (fallbackBase && Object.hasOwn(fallbackBase, qName)) {
                nextSieveBase[qName] = fallbackBase[qName];
            }
        }
        const storedSieveBase = compactBaseForStorage(
            nextSieveBase,
            finalSieve,
            snap?.bundledObj || null,
            snap?.bundledSha || ""
        );

        const nextMeta = {
            source: entry.source,
            date: entry.meta.date || "",
            sha256: entry.meta.sha256 || "",
            appliedAt: now,
        };
        if (entry.meta.upstreamCommit) {
            nextMeta.upstreamCommit = entry.meta.upstreamCommit;
        }

        const prevUpdate = before.sieveUpdate || {};
        const nextUpdate = {
            ...prevUpdate,
            lastApplied: now,
            conflicts: [],
        };
        if (entry.source === "remote") {
            nextUpdate.available = false;
            nextUpdate.etag = entry.etag || "";
            nextUpdate.lastModified = entry.lastModified || "";
        }

        const updates = {
            sieve: finalSieve,
            sieveBase: storedSieveBase,
            sieveMeta: nextMeta,
            sieveUpdate: nextUpdate,
        };
        if (!sievesEqual(before.sieve, finalSieve)) {
            updates.sieveBackup = makeBackupSnapshot(before, {
                bundledObj: snap?.bundledObj || null,
                bundledSha: snap?.bundledSha || "",
                resolvedBeforeBase: fallbackBase,
            });
        }
        return updates;
    }, { origin: "options" });

    previewCache.delete(token);
    await Promise.all([resetConflictTitle(), clearUpdateAvailableBadge()]);
    return { ok: true, counts: entry.counts };
}

export async function sieveUndo() {
    const prefs = await get(["sieveBackup"]);
    if (!isPlainObject(prefs.sieveBackup)) {
        return { error: "no_backup" };
    }

    const initialStructured = isStructuredBackup(prefs.sieveBackup);
    const initialSieve = initialStructured ? prefs.sieveBackup.sieve : prefs.sieveBackup;
    const snap = await tryLoadBundledSnapshot();
    const resolvedSieve = await resolveSieveRef(initialSieve, {
        bundledObj: snap?.bundledObj || null,
        bundledSha: snap?.bundledSha || "",
    });
    if (!resolvedSieve) {
        return {
            error: "invalid_backup",
            message: "Stored sieve backup reference cannot be resolved",
        };
    }

    const val = validateSieve(resolvedSieve);
    if (!val.ok) {
        return {
            error: "invalid_backup",
            message: val.errors[0]?.message || "Stored sieve backup failed validation",
        };
    }

    let restoredBase = null;
    if (initialStructured) {
        const rawBackupBase = prefs.sieveBackup.sieveBase;
        const resolvedBackupBase = await resolveSieveRef(rawBackupBase, {
            bundledObj: snap?.bundledObj || null,
            bundledSha: snap?.bundledSha || "",
            fallbackSieve: resolvedSieve,
        });
        if (isBundledRef(rawBackupBase) && !resolvedBackupBase) {
            return {
                error: "invalid_backup",
                message: "Stored sieve base backup reference cannot be resolved",
            };
        }
        if (isBundledRef(rawBackupBase)) {
            const matchesCurrentBundle = snap?.bundledSha &&
                rawBackupBase[BUNDLED_REF_KEY] === snap.bundledSha;
            if (matchesCurrentBundle) {
                restoredBase = compactBaseForStorage(
                    resolvedBackupBase,
                    resolvedSieve,
                    snap.bundledObj,
                    snap.bundledSha
                );
            } else {
                // Old-version ref verified against resolvedSieve: remains verifiable via sieve.
                restoredBase = rawBackupBase;
            }
        } else {
            restoredBase = compactBaseForStorage(
                resolvedBackupBase || {},
                resolvedSieve,
                snap?.bundledObj || null,
                snap?.bundledSha || ""
            );
        }
    }

    let undone = false;
    let restoredConflicts = [];
    await patch(before => {
        const rawBackup = before.sieveBackup;
        if (!isPlainObject(rawBackup)) return {};
        const structured = isStructuredBackup(rawBackup);
        const updates = {
            sieve: resolvedSieve,
            sieveBackup: null,
        };
        if (structured) {
            updates.sieveBase = restoredBase ?? (isPlainObject(rawBackup.sieveBase) ? rawBackup.sieveBase : {});
            updates.sieveMeta = normalizeBackupMeta(rawBackup.sieveMeta);
            if (isPlainObject(rawBackup.sieveUpdate)) {
                const prevUpdate = isPlainObject(before.sieveUpdate) ? before.sieveUpdate : {};
                restoredConflicts = Array.isArray(rawBackup.sieveUpdate.conflicts)
                    ? rawBackup.sieveUpdate.conflicts.filter(c => typeof c === "string") : [];
                updates.sieveUpdate = {
                    ...prevUpdate,
                    lastApplied: typeof rawBackup.sieveUpdate.lastApplied === "number"
                        ? rawBackup.sieveUpdate.lastApplied : (prevUpdate.lastApplied || 0),
                    etag: typeof rawBackup.sieveUpdate.etag === "string"
                        ? rawBackup.sieveUpdate.etag : (prevUpdate.etag || ""),
                    lastModified: typeof rawBackup.sieveUpdate.lastModified === "string"
                        ? rawBackup.sieveUpdate.lastModified : (prevUpdate.lastModified || ""),
                    conflicts: restoredConflicts,
                };
            }
        }
        undone = true;
        return updates;
    }, { origin: "options" });

    if (!undone) {
        return { error: "no_backup" };
    }

    if (restoredConflicts.length > 0) {
        await setConflictTitle(restoredConflicts.length);
    } else {
        await resetConflictTitle();
    }

    return { ok: true };
}

function collectHygienePatches(bundledMeta) {
    const hygieneRenames = {};
    const hygieneReplaces = [];
    const appliedFilter = Array.isArray(bundledMeta?.patchesApplied)
        ? new Set(bundledMeta.patchesApplied.filter(id => typeof id === "string"))
        : null;

    if (isPlainObject(bundledMeta?.renames)) {
        for (const [fromName, toName] of Object.entries(bundledMeta.renames)) {
            if (typeof fromName === "string" && typeof toName === "string" && fromName && toName && fromName !== toName) {
                hygieneRenames[fromName] = toName;
            }
        }
    }

    if (Array.isArray(bundledMeta?.patches)) {
        for (const entry of bundledMeta.patches) {
            if (!isPlainObject(entry) || typeof entry.kind !== "string") continue;
            if (appliedFilter && typeof entry.id === "string" && !entry.optional && !appliedFilter.has(entry.id)) {
                continue;
            }
            if (entry.kind === "rename") {
                if (typeof entry.from === "string" && typeof entry.to === "string" && entry.from && entry.to && entry.from !== entry.to) {
                    hygieneRenames[entry.from] = entry.to;
                }
            } else if (entry.kind === "replace" || entry.kind === "replaceAll") {
                if (
                    typeof entry.rule === "string" && entry.rule &&
                    typeof entry.field === "string" && entry.field &&
                    typeof entry.find === "string" && entry.find &&
                    typeof entry.replace === "string"
                ) {
                    hygieneReplaces.push(entry);
                }
            }
        }
    }

    return { hygieneRenames, hygieneReplaces };
}

async function applyBundledHygienePatches(prefs, bundledMeta, { resolvedBase = null, bundledObj = null, bundledSha = "" } = {}) {
    const { hygieneRenames, hygieneReplaces } = collectHygienePatches(bundledMeta);
    if (Object.keys(hygieneRenames).length === 0 && hygieneReplaces.length === 0) {
        return { skipped: true, reason: "older_date" };
    }

    const baseObj = isPlainObject(resolvedBase)
        ? resolvedBase
        : (isPlainObject(prefs.sieveBase) && !isBundledRef(prefs.sieveBase) ? prefs.sieveBase : {});
    const localObj = isPlainObject(prefs.sieve) ? prefs.sieve : {};

    // Only apply hygiene renames to rules the user did not edit locally (SPEC §12.2 B11).
    const applicableRenames = {};
    const appliedRenameIds = [];
    const renameIdByPair = new Map();
    if (Array.isArray(bundledMeta?.patches)) {
        for (const entry of bundledMeta.patches) {
            if (isPlainObject(entry) && entry.kind === "rename" && typeof entry.id === "string") {
                renameIdByPair.set(`${entry.from}\0${entry.to}`, entry.id);
            }
        }
    }
    for (const [fromName, toName] of Object.entries(hygieneRenames)) {
        if (!Object.hasOwn(baseObj, fromName) || Object.hasOwn(baseObj, toName) || Object.hasOwn(localObj, toName)) {
            continue;
        }
        if (Object.hasOwn(localObj, fromName) &&
            canonicalBodyWithoutOff(localObj[fromName]) !== canonicalBodyWithoutOff(baseObj[fromName])) {
            continue;
        }
        applicableRenames[fromName] = toName;
        const renameId = renameIdByPair.get(`${fromName}\0${toName}`);
        if (renameId) appliedRenameIds.push(renameId);
    }

    const renamedAny = Object.keys(applicableRenames).length > 0;
    const renamedBase = renamedAny ? applyRenamesShallow(baseObj, applicableRenames) : baseObj;
    const renamedLocal = renamedAny ? applyRenamesShallow(localObj, applicableRenames) : localObj;

    const patchedRemote = { ...renamedBase };
    const clonedRules = new Set();
    const patchIdsByRule = new Map();
    const patchedRuleNames = new Set();

    for (const entry of hygieneReplaces) {
        const currentRule = patchedRemote[entry.rule];
        if (!isPlainObject(currentRule)) continue;
        const currentVal = currentRule[entry.field];
        if (typeof currentVal !== "string" || !currentVal.includes(entry.find)) continue;
        const nextVal = entry.kind === "replaceAll"
            ? currentVal.replaceAll(entry.find, entry.replace)
            : currentVal.replace(entry.find, entry.replace);
        if (nextVal === currentVal) continue;

        let targetRule = currentRule;
        if (!clonedRules.has(entry.rule)) {
            targetRule = { ...currentRule };
            patchedRemote[entry.rule] = targetRule;
            clonedRules.add(entry.rule);
        }
        targetRule[entry.field] = nextVal;
        if (typeof entry.id === "string" && entry.id) {
            if (!patchIdsByRule.has(entry.rule)) patchIdsByRule.set(entry.rule, []);
            patchIdsByRule.get(entry.rule).push(entry.id);
        }
        patchedRuleNames.add(entry.rule);
    }

    if (patchedRuleNames.size === 0 && !renamedAny) {
        return { skipped: true, reason: "older_date" };
    }

    const patchedVal = validateSieve(patchedRemote);
    const stage2Errors = patchedVal.errors.filter(e => e.stage === 2);
    if (stage2Errors.length > 0) {
        console.error("[BAIM sieve] Hygiene-patched sieve failed stage 2 validation:", stage2Errors[0].message);
        return { error: "invalid_sieve", message: stage2Errors[0].message };
    }
    const quarantinedNames = new Set(patchedVal.quarantined.map(q => q.rule));
    for (const name of [...patchedRuleNames]) {
        if (quarantinedNames.has(name)) {
            patchedRemote[name] = renamedBase[name];
            patchedRuleNames.delete(name);
            patchIdsByRule.delete(name);
        }
    }
    if (patchedRuleNames.size === 0 && !renamedAny) {
        return { skipped: true, reason: "older_date" };
    }

    const sieveMerge = getSieveMerge();
    const mergeOutput = sieveMerge.merge({
        base: renamedBase,
        local: renamedLocal,
        remote: patchedRemote,
        renames: null,
    });

    const finalVal = validateSieve(mergeOutput.result);
    if (!finalVal.ok) {
        console.error("[BAIM sieve] Hygiene-merged sieve failed validation:", finalVal.errors[0]?.message);
        return { error: "validation_failed", message: finalVal.errors[0]?.message };
    }

    const updatedNames = mergeOutput.changes.filter(ch => ch.kind === "updated").map(ch => ch.name);
    const conflicts = mergeOutput.changes.filter(ch => ch.kind === "conflict");
    const conflictNames = conflicts.map(ch => ch.name);
    const appliedPatchIds = [...appliedRenameIds];
    for (const name of updatedNames) {
        for (const id of patchIdsByRule.get(name) || []) {
            appliedPatchIds.push(id);
        }
    }

    if (sievesEqual(localObj, mergeOutput.result)) {
        return {
            ok: true,
            applied: false,
            hygieneOnly: true,
            changed: false,
            updated: [],
            patchesApplied: [],
            conflicts: conflictNames,
            quarantined: 0,
        };
    }

    const nextSieveBase = { ...patchedRemote };
    for (const ch of conflicts) {
        if (ch.base !== null && ch.base !== undefined) {
            nextSieveBase[ch.name] = ch.base;
        } else {
            delete nextSieveBase[ch.name];
        }
    }

    const storedSieveBase = compactBaseForStorage(nextSieveBase, mergeOutput.result, bundledObj, bundledSha);

    let sieveChanged = false;
    await patch(before => {
        sieveChanged = !sievesEqual(before.sieve, mergeOutput.result);
        const updates = {
            sieve: mergeOutput.result,
            sieveBase: storedSieveBase,
        };
        if (sieveChanged) {
            updates.sieveBackup = makeBackupSnapshot(before, {
                bundledObj,
                bundledSha,
                resolvedBeforeBase: baseObj,
            });
        }
        return updates;
    }, { origin: "addon_update" });

    return {
        ok: true,
        applied: true,
        hygieneOnly: true,
        changed: sieveChanged,
        updated: updatedNames,
        patchesApplied: appliedPatchIds,
        conflicts: conflictNames,
        quarantined: 0,
    };
}

export async function onAddonUpdate() {
    const [rawText, bundledMeta] = await Promise.all([loadBundledSieveText(), loadBundledMeta()]);
    const bundledSha = bundledMeta?.sha256 || await sha256Text(rawText);

    const validation = validateSieve(rawText);
    const stage2Errors = validation.errors.filter(e => e.stage === 2);
    if (stage2Errors.length > 0) {
        console.error("[BAIM sieve] Bundled sieve failed stage 2 validation:", stage2Errors[0].message);
        return { error: "invalid_sieve", message: stage2Errors[0].message };
    }

    const bundledObj = JSON.parse(rawText);
    const bundledDate = bundledMeta?.date || extractSieveDate(bundledObj) || "";
    const renames = isPlainObject(bundledMeta?.renames) ? bundledMeta.renames : null;

    const prefs = await get(["sieve", "sieveBase", "sieveMeta", "sieveUpdate"]);
    const prevMeta = prefs.sieveMeta || {};
    if (prevMeta.sha256 && prevMeta.sha256 === bundledSha) {
        return { skipped: true, reason: "same_sha256" };
    }

    let resolvedBase = await resolveSieveRef(prefs.sieveBase, {
        bundledObj,
        bundledSha,
        fallbackSieve: prefs.sieve,
    });
    if (isBundledRef(prefs.sieveBase) && !resolvedBase) {
        console.warn("[BAIM sieve] Could not resolve stored sieveBase reference during update; using empty base");
        resolvedBase = {};
    }

    if (prevMeta.date && bundledDate && isOlderIsoDate(bundledDate, prevMeta.date)) {
        return applyBundledHygienePatches(prefs, bundledMeta, { resolvedBase, bundledObj, bundledSha });
    }

    const quarantinedNames = new Set(validation.quarantined.map(q => q.rule));
    const prepared = buildQuarantineSafeInputs(
        resolvedBase || {},
        prefs.sieve || {},
        bundledObj,
        quarantinedNames,
        renames
    );
    if (countRules(prepared.safeIncomingForBase) === 0) {
        console.error("[BAIM sieve] Bundled sieve has no valid rules after quarantine");
        return { error: "invalid_sieve", message: "Bundled sieve has no valid rules" };
    }

    const sieveMerge = getSieveMerge();
    const mergeOutput = sieveMerge.merge({
        base: prepared.effectiveBase,
        local: prepared.effectiveLocal,
        remote: prepared.effectiveRemote,
        renames: null,
    });

    const finalVal = validateSieve(mergeOutput.result);
    if (!finalVal.ok) {
        console.error("[BAIM sieve] Merged bundled sieve failed validation:", finalVal.errors[0]?.message);
        return { error: "validation_failed", message: finalVal.errors[0]?.message };
    }

    const conflicts = mergeOutput.changes.filter(ch => ch.kind === "conflict");
    const conflictNames = conflicts.map(ch => ch.name);

    const nextSieveBase = { ...prepared.safeIncomingForBase };
    for (const qName of quarantinedNames) {
        if (Object.hasOwn(prepared.renamedBase, qName)) {
            nextSieveBase[qName] = prepared.renamedBase[qName];
        }
    }
    // Retain pre-conflict base entries so sieve_preview({ source: "bundled" }) reconstructs
    // the exact 3-way conflict diff when the user opens the conflict banner.
    for (const ch of conflicts) {
        if (ch.base !== null && ch.base !== undefined) {
            nextSieveBase[ch.name] = ch.base;
        } else {
            delete nextSieveBase[ch.name];
        }
    }

    const storedSieveBase = compactBaseForStorage(nextSieveBase, mergeOutput.result, bundledObj, bundledSha);

    const now = Date.now();
    let sieveChanged = false;
    await patch(before => {
        const nextMeta = {
            source: "bundled",
            date: bundledDate,
            sha256: bundledSha,
            appliedAt: now,
        };
        if (bundledMeta?.upstreamCommit) {
            nextMeta.upstreamCommit = bundledMeta.upstreamCommit;
        }
        sieveChanged = !sievesEqual(before.sieve, mergeOutput.result);
        const updates = {
            sieve: mergeOutput.result,
            sieveBase: storedSieveBase,
            sieveMeta: nextMeta,
            sieveUpdate: {
                ...(before.sieveUpdate || {}),
                lastApplied: now,
                conflicts: conflictNames,
            },
        };
        if (sieveChanged) {
            updates.sieveBackup = makeBackupSnapshot(before, {
                bundledObj,
                bundledSha,
                resolvedBeforeBase: resolvedBase,
            });
        }
        return updates;
    }, { origin: "addon_update" });

    if (conflictNames.length > 0) {
        await setConflictTitle(conflictNames.length);
    } else {
        await resetConflictTitle();
    }

    return {
        ok: true,
        applied: true,
        changed: sieveChanged,
        conflicts: conflictNames,
        quarantined: validation.quarantined.length,
    };
}

export async function onSieveAlarm() {
    const prefs = await get(["tls", "sieveUpdate"]);
    if (!prefs.tls?.autoUpdateSieve || prefs.tls?.sieveConsent !== true) {
        return { skipped: true, reason: "disabled_or_no_consent" };
    }
    const lastCheck = Number(prefs.sieveUpdate?.lastCheck) || 0;
    if (lastCheck > 0 && Date.now() - lastCheck < WEEKLY_CHECK_MS) {
        return { skipped: true, reason: "cadence" };
    }
    const res = await sieveCheck();
    if (res.error) {
        if (res.error !== "remote_disabled" && res.error !== "no_consent") {
            console.warn("[BAIM sieve] Scheduled update check failed:", res.error, res.message || "");
        }
        return res;
    }
    if (res.available) {
        await setUpdateAvailableBadge();
    }
    return res;
}
