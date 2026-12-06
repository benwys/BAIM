import { onChange, patch } from "./store.mjs";
import { compileSieve } from "./sieve.mjs";
import { resolvePage } from "./resolve.mjs";
import { download, onDownloadChange } from "./downloads.mjs";
import { broadcast, forgetTab, injectVideojs, sendTabMessage, updateBadge } from "./tabs.mjs";
import { installMenus, onMenuClick, updateMenus } from "./menus.mjs";
import { loadTransform } from "./transform.mjs";

const { grants, msg, schema, url } = BAIM.lib;
const defaults = schema.defaults();
const manifest = browser.runtime.getManifest();
const app = { name: "BAIM", version: manifest.version };
const messageKeys = [
    "INVALID_URL", "DOWNLOAD_FAILED", "HIDE_TOOLBAR", "SAVE", "OPEN_IN_NEW_TAB", "GALLERY", "GOTO_SEARCH",
    "ROTATE_RIGHT", "PREFERENCES", "CANNOT_FIND_URL", "ADD_TO_IGNORE_LIST", "COPY_URL", "COPY_CAPTION",
    "DOWNLOAD_START", "DOWNLOAD_DONE", "COPY_IMG", "COPY_IMG_START", "COPY_IMG_DONE", "COPY_IMG_FAIL",
    "COPY_URL_DONE", "COPY_URLS_DONE", "COPY_CAPTION_DONE",
];
const messages = Object.fromEntries(messageKeys.map(key => [key, browser.i18n.getMessage(key) || key]));
const assets = new Map([
    ["styles.css", "content/styles.css"],
    ["videojs.css", "lib/videojs_mod.css"],
]);
const assetTexts = new Map();
let bundledSieve;
let prefs;
let siteGrants;
let sieve;
let transformAsync;
let historyAllowed;

async function asset(path, type = "json") {
    const response = await fetch(browser.runtime.getURL(path));
    if (!response.ok) throw new Error(`Failed to load ${path} (HTTP ${response.status})`);
    return response[type]();
}

function mergeSettings(before, partial) {
    const settings = {};
    for (const [key, fallback] of Object.entries(defaults)) {
        if (["hz", "keys", "tls", "sieveUpdate", "ui", "onboarding", "md"].includes(key)) {
            settings[key] = { ...fallback, ...before[key], ...partial[key] };
        } else {
            settings[key] = partial[key] ?? before[key] ?? fallback;
        }
    }
    return settings;
}

function selectPrefs(keys, legacy = false) {
    const values = legacy ? {
        ...prefs,
        sieveRepository: prefs.tls.sieveRepository,
        sieveUpdateLast: prefs.sieveUpdate.lastApplied || 0,
    } : prefs;
    if (keys == null) return values;
    return Object.fromEntries([].concat(keys).filter(key => Object.hasOwn(values, key)).map(key => [key, values[key]]));
}

async function applyPrefs(partial, sender, replace = false, legacy = false) {
    if (!partial || typeof partial !== "object" || Array.isArray(partial)) return { error: "invalid_prefs" };
    if (legacy) {
        const { sieveRepository, sieveUpdateLast, ...rest } = partial;
        partial = rest;
        if (sieveRepository !== undefined) partial.tls = { ...partial.tls, sieveRepository };
        if (sieveUpdateLast !== undefined) partial.sieveUpdate = { ...partial.sieveUpdate, lastApplied: sieveUpdateLast };
        if (typeof partial.sieve === "string") {
            try {
                partial.sieve = JSON.parse(partial.sieve);
            } catch (error) {
                return { error: "invalid_sieve", message: error.message };
            }
        }
    }
    const validation = schema.validate(partial, { partial: true });
    if (!validation.ok) {
        return { error: "invalid_prefs", message: validation.errors.join("\n"), details: validation.errors };
    }
    if (replace) {
        partial = { sieve: bundledSieve, sieveBase: bundledSieve, ...partial };
    }
    await patch(before => mergeSettings(replace ? {} : before, partial), {
        origin: replace ? "replace" : sender?.tab ? "content" : "options",
        replace,
    });
    return { ok: true };
}

const writeRuntimeKeys = new Set(["lockedZoom", "galleryGridSize", "resizeMode", "scaleUp", "fullspace", "capWrapByDef"]);

function onPrefsChange({ changed, after, origin }) {
    const previous = prefs;
    prefs = after;
    if (changed.includes("sieve")) sieve = compileSieve(prefs.sieve);
    if (changed.includes("grants")) siteGrants = compileGrants(prefs.grants);

    const keys = changed.flatMap(key => {
        if (key !== "hz" && key !== "ui") return key;
        return Object.keys({ ...previous[key], ...prefs[key] })
            .filter(name => JSON.stringify(previous[key][name]) !== JSON.stringify(prefs[key][name]))
            .map(name => `${key}.${name}`);
    });
    const replaced = origin === "replace";
    if (!keys.length && !replaced) return;
    if (keys.includes("hz.grantUrlsEnabled")) reportFailure(updateMenus(prefs.hz.grantUrlsEnabled));
    if (keys.includes("grants")) reportFailure(refreshTabStates());
    const contentKeys = keys.filter(key => key === "ui.theme" || key.startsWith("hz.") ||
        ["tls", "keys", "grants", "grantUrls", "sieve"].includes(key));
    if (origin !== "toggle" && (contentKeys.length || replaced)) {
        const runtimeOnly = contentKeys.every(key => key === "ui.theme" ||
            origin === "content" && key.startsWith("hz.") && writeRuntimeKeys.has(key.slice(3)));
        reportFailure(broadcast({ cmd: msg.PREFS_CHANGED, changed: contentKeys, runtimeOnly, replaced }));
    }
    reportFailure(browser.runtime.sendMessage({ cmd: msg.PREFS_CHANGED, changed: keys }), true);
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
        prefs: {
            hz: prefs.hz, keys: prefs.keys, tls: prefs.tls, grantUrls: prefs.grantUrls,
            ui: { theme: prefs.ui.theme }, sieve: sieve.rules,
        },
        app,
        messages,
    };
}

function ruleCode(message) {
    const code = sieve.resolvers[message.ruleId];
    if (message.field !== "res" || typeof code !== "string") return { error: "invalid_rule" };
    return { code };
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
    if (sender.tab?.incognito || !historyAllowed) return { error: "no_permission" };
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
    for (const url of urls) {
        if (typeof url !== "string" || !url) continue;
        if (message.inWindow) {
            const { top, left, width, height } = message;
            await browser.windows.create({ type: "popup", url, top, left, width, height })
                .catch(() => browser.windows.create({ type: "popup", url }));
        } else {
            const tab = sender.tab;
            await browser.tabs.create({ url, active, openerTabId: tab?.id, index: tab && tab.index + 1 })
                .catch(error => tab ? browser.tabs.create({ url, active }) : Promise.reject(error));
        }
    }
}

async function restoreBundledSieve() {
    let updatedSieve;
    await patch(before => {
        updatedSieve = Object.create(null);
        for (const [name, rule] of Object.entries(before.sieve || {})) {
            if (name.startsWith("_")) updatedSieve[name] = rule;
        }
        for (const [name, rule] of Object.entries(bundledSieve)) {
            const off = before.sieve?.[name]?.off;
            updatedSieve[name] ??= off === undefined ? rule : { ...rule, off };
        }
        return { sieve: updatedSieve };
    }, { origin: "options" });
    return { updated_sieve: updatedSieve };
}

const REQUEST = new Map([
    [msg.HELLO, (_, sender) => hello(sender)],
    [msg.RULE_CODE, ruleCode],
    [msg.RESOLVE, (msg, sender) => resolvePage(msg, sender, sieve)],
    [msg.TRANSFORM_ASYNC, msg => transformAsync(msg.code)],
    [msg.INJECT_VIDEOJS, (msg, sender) => injectVideojs(sender, msg.frameToken)],
    [msg.GET_ASSET, msg => getAsset(msg.name)],
    [msg.DOWNLOAD, (msg, sender) => download(msg, sender, prefs)],
    [msg.HISTORY_ADD, historyAdd],
    [msg.SITE_TOGGLE, (_, sender) => toggleSite(sender.tab)],
    [msg.IGNORE_URL, msg => ignoreUrl(msg.rule)],
    [msg.PREFS_GET, message => selectPrefs(message.keys)],
    [msg.PREFS_PATCH, (msg, sender) => applyPrefs(msg.patch, sender, msg.replace)],
    ["cfg_get", message => ({ cfg: selectPrefs(message.keys, true) })],
    ["cfg_del", async message => {
        const reset = Object.fromEntries([].concat(message.keys || [])
            .filter(key => Object.hasOwn(defaults, key) && key !== "schemaVersion")
            .map(key => [key, key === "sieve" || key === "sieveBase" ? bundledSieve : defaults[key]]));
        await patch(reset, { origin: "options" });
        return { ok: true };
    }],
    ["savePrefs", (message, sender) => applyPrefs(message.prefs, sender, false, true)],
    ["update_sieve", msg => msg.local ? restoreBundledSieve() : { error: "preview_required" }],
    ["getLocaleList", () => asset("data/locales.json", "text")],
]);

const NOTIFY = new Map([
    [msg.OPEN, openUrl],
    ["options", () => browser.runtime.openOptionsPage()],
    ["deinit_tabs", () => broadcast({ cmd: "reinit" })],
    [msg.FROM_FRAME, (msg, sender) => sender.tab && sendTabMessage(
        sender.tab.id, { ...msg, frameId: sender.frameId }, { frameId: 0 }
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
async function checkSieve(alarm) {
    if (alarm.name !== sieveAlarm || !prefs.tls.autoUpdateSieve || !prefs.tls.sieveConsent) return;
    // W2 adds update metadata and a preview. Scheduled checks never apply new rules.
}

async function refreshHistoryPermission() {
    historyAllowed = await browser.permissions.contains({ permissions: ["history"] });
}

async function initialize() {
    [bundledSieve, transformAsync] = await Promise.all([asset("data/sieve.json"), loadTransform()]);
    let reopenOptions;
    prefs = await patch(before => {
        reopenOptions = before.open_settings === true || before.open_settings === "true";
        const migrated = schema.migrate(before, { bundledSieve }).data;
        // An explicitly stored empty sieve is a valid user preference.
        let storedSieve = before.sieve;
        if (before.schemaVersion !== 1 && typeof storedSieve === "string") {
            try { storedSieve = JSON.parse(storedSieve); } catch { storedSieve = null; }
        }
        if (!storedSieve || typeof storedSieve !== "object" || Array.isArray(storedSieve)) {
            migrated.sieve = bundledSieve;
        }
        return migrated;
    }, { origin: "startup", replace: true });
    sieve = compileSieve(prefs.sieve);
    siteGrants = compileGrants(prefs.grants);
    onChange(onPrefsChange);
    await Promise.all([
        installMenus(),
        updateMenus(prefs.hz.grantUrlsEnabled),
        refreshHistoryPermission(),
    ]);
    if (!(await browser.alarms.get(sieveAlarm))) {
        browser.alarms.create(sieveAlarm, { periodInMinutes: 60 });
    }
    return reopenOptions;
}

const ready = initialize();
ready.catch(error => {
    console.error("[BAIM] Background initialization failed", error);
    reportFailure(browser.browserAction.setBadgeText({ text: "!" }));
});
reportFailure(ready.then(reopenOptions => {
    if (reopenOptions) return browser.runtime.openOptionsPage();
}, () => {}));

browser.runtime.onMessage.addListener((message, sender) => {
    const handler = REQUEST.get(message?.cmd);
    if (handler) return request(handler, message, sender);
    const notify = NOTIFY.get(message?.cmd);
    if (notify) whenReady(notify)(message, sender);
});
browser.menus.onClicked.addListener(whenReady(onMenuClick));
browser.browserAction.onClicked.addListener(whenReady(toggleSite));
browser.tabs.onUpdated.addListener(whenReady(async (tabId, change, tab) => {
    // A navigation can replace a frame even when its URL does not change.
    if (change.status === "loading") forgetTab(tabId);
    if (change.url) {
        await sendTabMessage(tabId, { cmd: isBlocked(change.url) ? msg.DISABLE : msg.ENABLE });
    }
    if (tab.active && tab.url) await updateBadge(tabId, isBlocked(tab.url));
}));
browser.tabs.onActivated.addListener(whenReady(async ({ tabId }) => {
    const tab = await browser.tabs.get(tabId);
    if (tab.url) await updateBadge(tabId, isBlocked(tab.url));
}));
browser.tabs.onRemoved.addListener(whenReady(forgetTab));
browser.downloads.onChanged.addListener(whenReady(onDownloadChange));
browser.alarms.onAlarm.addListener(whenReady(checkSieve));
browser.runtime.onInstalled.addListener(whenReady(async ({ reason }) => {
    if (reason !== "install") return;
    await browser.tabs.create({ url: browser.runtime.getURL("options/onboarding.html") });
}));
browser.permissions.onAdded.addListener(whenReady(refreshHistoryPermission));
browser.permissions.onRemoved.addListener(whenReady(refreshHistoryPermission));
