import { onChange, patch, preferenceGroups } from "./store.mjs";
import {
    compactSieveRef, compileSieve, isBundledRef, loadBundledMeta, makeBundledRef, onAddonUpdate, onSieveAlarm, resolveSieveRef,
    sieveApply, sieveCheck, sievePreview, sieveUndo, validateSieve,
} from "./sieve.mjs";
import { resolvePage } from "./resolve.mjs";
import { download, onDownloadChange } from "./downloads.mjs";
import { broadcast, sendTabMessage, updateBadge } from "./tabs.mjs";
import {
    installMenus, massDownloadMenuId, onMenuClick as onStandardMenuClick, updateMassDownloadMenu, updateMenus,
} from "./menus.mjs";
import { loadTransform } from "./transform.mjs";
import { onPlayerConnect, openPlayer } from "./player.mjs";
import {
    disableHeaderAdapter, enableHeaderAdapter, isHeaderPermissionChange, reportHeaderMarker, sieveHeaderSettings,
} from "./headers.mjs";

const { grants, msg, schema, url } = BAIM.lib;
const defaults = schema.defaults();
const manifest = browser.runtime.getManifest();
const app = { name: "BAIM", version: manifest.version };
const extensionRoot = browser.runtime.getURL("");
const messageKeys = [
    "INVALID_URL", "DOWNLOAD_FAILED", "HIDE_TOOLBAR", "SAVE", "OPEN_IN_NEW_TAB", "GALLERY", "GOTO_SEARCH",
    "ROTATE_RIGHT", "PREFERENCES", "CANNOT_FIND_URL", "ADD_TO_IGNORE_LIST", "COPY_URL", "COPY_CAPTION",
    "DOWNLOAD_START", "DOWNLOAD_DONE", "COPY_IMG", "COPY_IMG_START", "COPY_IMG_DONE", "COPY_IMG_FAIL",
    "COPY_URL_DONE", "COPY_URLS_DONE", "COPY_CAPTION_DONE",
];
const messages = Object.fromEntries(messageKeys.map(key => [key, browser.i18n.getMessage(key) || key]));
const assets = new Map([
    ["styles.css", "content/styles.css"],
    ["videojs.css", "lib/video-js.css"],
]);
const assetTexts = new Map();
let bundledSieve;
let bundledMeta;
let bundledRef;
let prefs;
let siteGrants;
let sieve;
let sieveRev = 0;
let transformAsync;
let historyAllowed;
let mdEngine;
let mdEngineLoad;
let mdCleanup = Promise.resolve();

async function massDownloadRequest(message, sender) {
    if (!prefs.md.enabled) return { error: "md_disabled" };
    const cleanupAtStart = mdCleanup;
    await cleanupAtStart;
    if (!prefs.md.enabled || cleanupAtStart !== mdCleanup) return { error: "md_disabled" };
    mdEngineLoad ??= import("../mass-download/engine.mjs").then(engine => {
        mdEngine = engine;
        return engine;
    }, error => {
        mdEngineLoad = undefined;
        throw error;
    });
    const engine = await mdEngineLoad;
    if (!prefs.md.enabled || cleanupAtStart !== mdCleanup) return { error: "md_disabled" };
    return engine.handleMessage(message, sender, prefs);
}

async function onMenuClick(info, tab) {
    if (info.menuItemId !== massDownloadMenuId) return onStandardMenuClick(info, tab);
    if (tab?.id === undefined) return;
    const result = await massDownloadRequest({ cmd: "md:start", tabId: tab.id }, { tab });
    if (result?.error) console.warn("[BAIM md] Could not start scan from the menu", result.error, result.message);
}

async function asset(path, type = "json") {
    const response = await fetch(browser.runtime.getURL(path));
    if (!response.ok) throw new Error(`Failed to load ${path} (HTTP ${response.status})`);
    return response[type]();
}

function mergeSettings(before, partial, replace) {
    const settings = {};
    const keys = replace ? Object.keys(defaults) : Object.keys(partial).filter(key => Object.hasOwn(defaults, key));
    for (const key of keys) {
        const fallback = defaults[key];
        if (preferenceGroups.includes(key)) {
            settings[key] = { ...fallback, ...before[key], ...partial[key] };
        } else {
            settings[key] = Object.hasOwn(partial, key) ? partial[key] : fallback;
        }
    }
    return settings;
}

function selectPrefs(keys) {
    if (keys == null) return prefs;
    return Object.fromEntries([].concat(keys).filter(key => Object.hasOwn(prefs, key)).map(key => [key, prefs[key]]));
}

function bundledPrefsMeta() {
    if (!bundledMeta) return defaults.sieveMeta;
    const { date, sha256, upstreamCommit } = bundledMeta;
    return { source: "bundled", date, sha256, upstreamCommit, appliedAt: Date.now() };
}

const unresolvedSieveBase = Symbol("unresolved sieve base");

function sameSieveSnapshot(a, b) {
    return a === b || JSON.stringify(a) === JSON.stringify(b);
}

async function prepareSieveBaseForWrite(before, next) {
    const live = next.sieve ?? before.sieve;
    const base = next.sieveBase ?? before.sieveBase;
    if (isBundledRef(base)) {
        const resolved = await resolveSieveRef(base, {
            bundledObj: bundledSieve, bundledSha: bundledMeta?.sha256, fallbackSieve: live,
        }) ?? (live !== before.sieve && await resolveSieveRef(base, { fallbackSieve: before.sieve }));
        if (!resolved) throw unresolvedSieveBase;
        if (!sameSieveSnapshot(live, resolved)) next.sieveBase = resolved;
    } else if (sameSieveSnapshot(live, bundledSieve)) {
        next.sieveBase = compactSieveRef(base, bundledSieve, bundledMeta?.sha256);
    }
}

async function materializeOldRef(value, primary, secondary) {
    if (!isBundledRef(value) || value.$bundledRef === bundledRef?.$bundledRef) return value;
    const resolved = await resolveSieveRef(value, { fallbackSieve: primary });
    if (resolved) return resolved;
    return (secondary !== primary && await resolveSieveRef(value, { fallbackSieve: secondary })) || value;
}

async function preserveBackupSieve(backup, before) {
    if (isBundledRef(backup)) return materializeOldRef(backup, before.sieve, before.sieveBase);
    if (!backup) return backup;
    const restoredSieve = await materializeOldRef(backup.sieve, before.sieve, before.sieveBase);
    const sharedRef = isBundledRef(backup.sieve) && isBundledRef(backup.sieveBase) &&
        backup.sieve.$bundledRef === backup.sieveBase.$bundledRef;
    const restoredBase = sharedRef
        ? backup.sieveBase
        : await materializeOldRef(backup.sieveBase, before.sieveBase, before.sieve);
    if (restoredSieve === backup.sieve && restoredBase === backup.sieveBase) return backup;
    return { ...backup, sieve: restoredSieve, sieveBase: restoredBase };
}

function canWriteRuntimePrefs(partial, replace) {
    if (replace !== false || !partial || typeof partial !== "object" || Array.isArray(partial)) return false;
    const hz = partial.hz;
    return Object.hasOwn(partial, "hz") && Object.keys(partial).length === 1 &&
        hz && typeof hz === "object" && !Array.isArray(hz) &&
        Object.keys(hz).every(key => writeRuntimeKeys.has(key));
}

async function applyPrefs(partial, sender, replace = false) {
    if (!sender?.url?.startsWith(extensionRoot) && (!sender?.tab || !canWriteRuntimePrefs(partial, replace))) {
        console.warn("[BAIM prefs] Rejected a preference write outside the sender's scope");
        return { error: "forbidden" };
    }
    if (!partial || typeof partial !== "object" || Array.isArray(partial)) return { error: "invalid_prefs" };
    const validation = schema.validate(partial, { partial: true });
    if (!validation.ok) {
        return { error: "invalid_prefs", message: validation.errors.join("\n"), details: validation.errors };
    }
    const suppliedSieve = Object.hasOwn(partial, "sieve");
    if (suppliedSieve) {
        const validation = validateSieve(partial.sieve);
        if (!validation.ok) {
            const message = validation.errors[0]?.message || "The sieve could not be validated";
            return { error: "invalid_sieve", message, validation };
        }
    }
    if (replace) {
        partial = { sieve: bundledSieve, sieveBase: bundledRef ?? bundledSieve, ...partial };
        if (!suppliedSieve) partial.sieveMeta = bundledPrefsMeta();
    }
    try {
        await patch(async before => {
            const next = mergeSettings(replace ? {} : before, partial, replace);
            if (Object.hasOwn(next, "sieve") || Object.hasOwn(next, "sieveBase")) {
                await prepareSieveBaseForWrite(before, next);
            }
            if (!replace && !Object.hasOwn(next, "sieveBackup") &&
                (Object.hasOwn(next, "sieve") || Object.hasOwn(next, "sieveBase"))) {
                const backup = await preserveBackupSieve(before.sieveBackup, before);
                if (backup !== before.sieveBackup) next.sieveBackup = backup;
            }
            if (next.tls && next.tls.sieveRepository !== before.tls?.sieveRepository) {
                next.tls.sieveConsent = false;
                next.sieveUpdate = {
                    ...defaults.sieveUpdate, ...(replace ? {} : before.sieveUpdate), ...next.sieveUpdate,
                    etag: "", lastModified: "", available: false, lastCheck: 0,
                };
            }
            return next;
        }, {
            origin: replace ? "replace" : sender?.tab ? "content" : "options",
            replace,
        });
    } catch (error) {
        if (error === unresolvedSieveBase) return { error: "invalid_prefs", message: "Stored sieve base reference cannot be resolved" };
        throw error;
    }
    return { ok: true };
}

function optionsRequest(handler) {
    return (message, sender) => sender.url?.startsWith(extensionRoot)
        ? handler(message)
        : { error: "invalid_sender" };
}

const writeRuntimeKeys = new Set([
    "lockedZoom", "galleryGridSize", "resizeMode", "scaleUp", "fullspace", "capWrapByDef",
    "mediaVolume", "videoLoop", "videoRate",
]);

function rebuildSieve() {
    sieve = compileSieve(prefs.sieve);
    sieveRev++;
}

function onPrefsChange({ changed, after, origin }) {
    const previous = prefs;
    prefs = after;
    if (changed.includes("sieve")) rebuildSieve();
    if (changed.includes("grants")) siteGrants = compileGrants(prefs.grants);

    const keys = changed.flatMap(key => {
        if (key !== "hz" && key !== "ui" && key !== "md") return key;
        return Object.keys({ ...previous[key], ...prefs[key] })
            .filter(name => JSON.stringify(previous[key][name]) !== JSON.stringify(prefs[key][name]))
            .map(name => `${key}.${name}`);
    });
    const replaced = origin === "replace";
    if (!keys.length && !replaced) return;
    if (keys.includes("md.enabled")) {
        reportFailure(updateMassDownloadMenu(prefs.md.enabled));
        if (!prefs.md.enabled) {
            mdCleanup = mdCleanup.then(() => mdEngine?.onDisabled?.()).catch(error => {
                console.error("[BAIM md] Could not stop Mass Download", error);
            });
        }
    }
    if (keys.includes("hz.grantUrlsEnabled")) reportFailure(updateMenus(prefs.hz.grantUrlsEnabled));
    if (keys.includes("grants")) reportFailure(refreshTabStates());
    const contentKeys = keys.filter(key => key === "ui.theme" || key.startsWith("hz.") || key.startsWith("md.") ||
        ["tls", "keys", "grants", "grantUrls", "sieve"].includes(key));
    if (origin !== "toggle" && (contentKeys.length || replaced)) {
        const runtimeOnly = !replaced && contentKeys.every(key => msg.isLivePreference(key) ||
            origin === "content" && key.startsWith("hz.") && writeRuntimeKeys.has(key.slice(3)));
        reportFailure(broadcast({ cmd: msg.PREFS_CHANGED, changed: contentKeys, runtimeOnly, replaced, sieveRev }));
    }
    reportFailure(browser.runtime.sendMessage({ cmd: msg.PREFS_CHANGED, changed }), true);
}

function compileGrants(rules) {
    const compiled = grants.compile(rules);
    for (const error of compiled.errors) console.warn("[BAIM] Ignoring invalid site grant", error);
    return compiled;
}

function isBlocked(tabUrl) {
    return grants.evaluate(siteGrants, tabUrl) === "block";
}

async function refreshTabStates(tabs) {
    tabs ??= await browser.tabs.query({ url: "<all_urls>" });
    await Promise.all(tabs.map(async tab => {
        const blocked = isBlocked(tab.url);
        await Promise.all([
            sendTabMessage(tab.id, { cmd: blocked ? msg.DISABLE : msg.ENABLE }),
            updateBadge(tab.id, blocked),
        ]);
    }));
}

async function toggleSite(tab) {
    if (!url.isHttpUrl(tab?.url)) return { error: "invalid_url" };
    await patch(before => ({ grants: grants.toggleOriginRule(before.grants, tab.url) }), { origin: "toggle" });
    return { enabled: !isBlocked(tab.url) };
}

function hello(sender) {
    if (!sender.tab) return { error: "no_tab" };
    const frameId = sender.frameId ?? 0;
    return {
        enabled: !isBlocked(sender.tab.url),
        isTop: frameId === 0,
        frameId,
        incognito: !!sender.tab.incognito,
        headers: sieveHeaderSettings(),
        sieveRev,
        prefs: {
            hz: prefs.hz, keys: prefs.keys, tls: prefs.tls, grantUrls: prefs.grantUrls,
            ui: { theme: prefs.ui.theme }, md: prefs.md, sieve: sieve.rules,
        },
        app,
        messages,
    };
}

function ruleCode(message) {
    if (message.sieveRev !== sieveRev) return { error: "stale_sieve" };
    const code = sieve.resolvers[message.ruleId];
    if (message.field !== "res" || typeof code !== "string") return { error: "invalid_rule" };
    return { code };
}

async function resolveWithSieve(message, sender) {
    const revision = message.sieveRev;
    if (revision !== sieveRev) return { error: "stale_sieve" };
    const compiled = sieve;
    const ruleId = message.ruleId ?? message.params?.rule?.id;
    const label = `[BAIM sieve ${compiled.rules[ruleId]?.name ?? "unknown"}]`;
    try {
        const result = await resolvePage(message, sender, compiled);
        if (revision !== sieveRev) return { error: "stale_sieve" };
        if (result.error) console.warn(`${label} Resolve failed`, result.message || result.error);
        return result;
    } catch (error) {
        if (revision !== sieveRev) return { error: "stale_sieve" };
        console.warn(`${label} Resolve failed`, error);
        throw error;
    }
}

async function getAsset(name) {
    const path = assets.get(name);
    if (!path) return { error: "invalid_asset" };
    if (!assetTexts.has(name)) {
        assetTexts.set(name, asset(path, "text").catch(error => {
            assetTexts.delete(name);
            throw error;
        }));
    }
    return { text: await assetTexts.get(name) };
}

async function historyAdd(message, sender) {
    if (sender.tab?.incognito) return { error: "incognito" };
    if (!historyAllowed) return { error: "no_permission" };
    const details = { url: message.url };
    if (message.toggle && (await browser.history.getVisits(details)).length) {
        await browser.history.deleteUrl(details);
    } else {
        await browser.history.addUrl(details);
    }
    return { ok: true };
}

async function ignoreUrl(rule) {
    if (typeof rule === "string") {
        const match = /^(!{1,2}):(.+)$/.exec(rule);
        if (match) rule = { op: match[1], url: match[2] };
    }
    if (!rule || !["!", "!!"].includes(rule.op) || typeof rule.url !== "string" || !rule.url) {
        return { error: "invalid_grant" };
    }
    if (grants.compile([rule]).errors.length) return { error: "invalid_grant" };
    await patch(before => ({ grantUrls: [...before.grantUrls, rule] }), { origin: "content" });
    return { ok: true };
}

async function openUrl(message, sender) {
    const urls = message.urls ?? (Array.isArray(message.url) ? message.url : [message.url]);
    const active = message.active ?? !message.nf;
    const { tab, frameId = 0 } = sender;
    const store = tab?.cookieStoreId ? { cookieStoreId: tab.cookieStoreId } : {};
    for (const url of urls) {
        if (typeof url !== "string" || !url) continue;
        try {
            if (message.inWindow) {
                const { top, left, width, height } = message;
                const options = { type: "popup", url, incognito: Boolean(tab?.incognito), ...store };
                await browser.windows.create({ ...options, top, left, width, height })
                    .catch(() => browser.windows.create(options));
            } else if (tab) {
                const options = { url, active, windowId: tab.windowId, ...store };
                await browser.tabs.create({ ...options, openerTabId: tab.id, index: tab.index + 1 })
                    .catch(() => browser.tabs.create(options));
            } else {
                await browser.tabs.create({ url, active });
            }
        } catch (error) {
            console.warn("[BAIM] Could not open media", error);
            if (tab) await sendTabMessage(tab.id, { cmd: msg.OPEN_FAILED }, { frameId });
            return;
        }
    }
}

const REQUEST = new Map([
    [msg.HELLO, (_, sender) => hello(sender)],
    [msg.RULE_CODE, ruleCode],
    [msg.RESOLVE, resolveWithSieve],
    [msg.TRANSFORM_ASYNC, msg => transformAsync(msg.code)],
    [msg.PLAYER_OPEN, (msg, sender) => openPlayer(msg, sender, prefs.hz)],
    [msg.GET_ASSET, msg => getAsset(msg.name)],
    [msg.DOWNLOAD, (msg, sender) => download(msg, sender, prefs)],
    [msg.HISTORY_ADD, historyAdd],
    [msg.SITE_TOGGLE, (_, sender) => sender.frameId === 0 && toggleSite(sender.tab)],
    [msg.IGNORE_URL, msg => ignoreUrl(msg.rule)],
    [msg.PREFS_GET, message => selectPrefs(message.keys)],
    [msg.PREFS_PATCH, (msg, sender) => applyPrefs(msg.patch, sender, msg.replace)],
    [msg.SIEVE_CHECK, optionsRequest(sieveCheck)],
    [msg.SIEVE_PREVIEW, optionsRequest(sievePreview)],
    [msg.SIEVE_APPLY, optionsRequest(sieveApply)],
    [msg.SIEVE_UNDO, optionsRequest(sieveUndo)],
]);

const NOTIFY = new Map([
    [msg.OPEN, openUrl],
    ["options", () => browser.runtime.openOptionsPage()],
    [msg.SIEVE_HEADERS, (message, sender) => sender.tab && reportHeaderMarker(message.marker)],
    [msg.FROM_FRAME, (message, sender) => sender.tab && sender.frameId > 0 && sendTabMessage(
        sender.tab.id, { ...message, frameId: sender.frameId }, { frameId: 0 }
    )],
    [msg.TO_FRAME, (msg, sender) => sender.tab && sender.frameId === 0 && msg.frameId && sendTabMessage(
        sender.tab.id, msg, { frameId: msg.frameId }
    )],
]);

function reportFailure(operation, ignoreMissingReceiver = false) {
    Promise.resolve(operation).catch(error => {
        if (ignoreMissingReceiver && /Receiving end does not exist/.test(error.message)) return;
        console.error("[BAIM]", error);
    });
}

async function request(handler, message, sender) {
    try {
        await ready;
    } catch {
        return { error: "not_ready" };
    }
    try {
        return await handler(message, sender);
    } catch (error) {
        if (message.cmd === msg.RESOLVE) return { error: "resolve_failed", message: error.message };
        console.warn("[BAIM] Request failed", message.cmd, error);
        return { error: `${message.cmd}_failed`, message: error.message };
    }
}

function whenReady(handler) {
    return (...args) => reportFailure(ready.then(() => handler(...args), () => {}));
}

const sieveAlarm = "alarm-sieve-update";
const weeklyMinutes = 7 * 24 * 60;
const alarms = browser.alarms;
function checkSieve(alarm) {
    if (alarm.name === sieveAlarm) return onSieveAlarm();
}

async function refreshHistoryPermission() {
    historyAllowed = await browser.permissions.contains({ permissions: ["history"] });
}

function broadcastSieveHeaderSettings() {
    return broadcast({ cmd: msg.SIEVE_HEADERS, headers: sieveHeaderSettings() });
}

async function onPermissionAdded(change) {
    await refreshHistoryPermission();
    if (isHeaderPermissionChange(change) && await enableHeaderAdapter()) await broadcastSieveHeaderSettings();
}

async function initialize() {
    [bundledSieve, bundledMeta, transformAsync] = await Promise.all([
        asset("data/sieve.json"), loadBundledMeta(), loadTransform(),
    ]);
    bundledRef = makeBundledRef(bundledMeta?.sha256);
    prefs = await patch(async before => {
        const migrated = schema.migrate(before, { bundledSieve, bundledMeta }).data;
        // An explicitly stored empty sieve is a valid user preference.
        let storedSieve = before.sieve;
        if (before.schemaVersion !== 1 && typeof storedSieve === "string") {
            try { storedSieve = JSON.parse(storedSieve); } catch { storedSieve = null; }
        }
        if (!storedSieve || typeof storedSieve !== "object" || Array.isArray(storedSieve)) {
            migrated.sieve = bundledSieve;
            if (!migrated.sieveMeta.sha256) migrated.sieveMeta = bundledPrefsMeta();
        }
        // C1 can replace the last full copy of the old bundle carried by the live sieve or base.
        migrated.sieveBackup = await preserveBackupSieve(migrated.sieveBackup, { sieve: storedSieve, sieveBase: migrated.sieveBase });
        return migrated;
    }, { origin: "startup", replace: true });
    rebuildSieve();
    siteGrants = compileGrants(prefs.grants);
    onChange(onPrefsChange);
    await Promise.all([
        installMenus(),
        updateMenus(prefs.hz.grantUrlsEnabled),
        updateMassDownloadMenu(prefs.md.enabled),
        refreshHistoryPermission(),
        enableHeaderAdapter(),
    ]);
    if (alarms) {
        const existingSieveAlarm = await alarms.get(sieveAlarm);
        if (existingSieveAlarm?.periodInMinutes !== weeklyMinutes) {
            alarms.create(sieveAlarm, { periodInMinutes: weeklyMinutes });
        }
    }
}

const ready = initialize();
ready.catch(error => {
    console.error("[BAIM] Background initialization failed", error);
    reportFailure(browser.browserAction.setBadgeText({ text: "!" }));
});

browser.runtime.onMessage.addListener((message, sender) => {
    const handler = REQUEST.get(message?.cmd);
    if (handler) return request(handler, message, sender);
    if (typeof message?.cmd === "string" && message.cmd.startsWith("md:")) {
        return request(massDownloadRequest, message, sender);
    }
    const notify = NOTIFY.get(message?.cmd);
    if (notify) whenReady(notify)(message, sender);
});
browser.runtime.onConnect.addListener(whenReady(onPlayerConnect));
browser.menus.onClicked.addListener(whenReady(onMenuClick));
browser.browserAction.onClicked.addListener(whenReady(toggleSite));
browser.tabs.onUpdated.addListener(whenReady(async (tabId, change, tab) => {
    if (change.status === "loading") {
        reportFailure(mdEngine?.onTabNavigated?.(tabId));
    }
    if (change.url) {
        await sendTabMessage(tabId, { cmd: isBlocked(change.url) ? msg.DISABLE : msg.ENABLE });
    }
    if (tab.active && tab.url) await updateBadge(tabId, isBlocked(tab.url));
}));
browser.tabs.onActivated.addListener(whenReady(async ({ tabId }) => {
    const tab = await browser.tabs.get(tabId);
    if (tab.url) await updateBadge(tabId, isBlocked(tab.url));
}));
browser.tabs.onRemoved.addListener(whenReady(tabId => mdEngine?.onTabRemoved(tabId)));
browser.downloads.onChanged.addListener(whenReady(delta => Promise.all([
    onDownloadChange(delta), mdEngine?.onDownloadChange(delta),
])));
alarms?.onAlarm.addListener(whenReady(checkSieve));
browser.runtime.onInstalled.addListener(whenReady(async ({ reason }) => {
    if (reason === "update") return onAddonUpdate();
    if (reason === "install") {
        await browser.tabs.create({ url: browser.runtime.getURL("options/onboarding.html") });
    }
}));
browser.permissions.onAdded.addListener(whenReady(onPermissionAdded));
browser.permissions.onRemoved.addListener(change => {
    if (isHeaderPermissionChange(change) && disableHeaderAdapter()) reportFailure(broadcastSieveHeaderSettings());
    whenReady(refreshHistoryPermission)();
});
