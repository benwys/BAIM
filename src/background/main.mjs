import { get, onChange, patch } from "./store.mjs";
import { compileSieve } from "./sieve.mjs";
import { resolvePage } from "./resolve.mjs";
import { download, onDownloadChange } from "./downloads.mjs";
import { broadcast, forgetTab, injectVideojs, sendTabMessage, updateBadge } from "./tabs.mjs";
import { installMenus, onMenuClick, updateMenus } from "./menus.mjs";
import { loadTransform } from "./transform.mjs";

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
let defaults;
let prefs;
let sieve;
let transformAsync;
let historyAllowed;

async function asset(path, type = "json") {
    const response = await fetch(browser.runtime.getURL(path));
    if (!response.ok) throw new Error(`Failed to load ${path} (HTTP ${response.status})`);
    return response[type]();
}

function mergeSettings(before, partial) {
    const updated = { ...before, ...partial };
    for (const [key, fallback] of Object.entries(defaults)) {
        if (fallback && typeof fallback === "object" && !Array.isArray(fallback)) {
            const group = { ...fallback, ...before[key], ...partial[key] };
            for (const [name, value] of Object.entries(fallback)) {
                if (typeof group[name] !== typeof value) group[name] = value;
            }
            updated[key] = group;
        } else if (Array.isArray(fallback)) {
            updated[key] = Array.isArray(updated[key]) ? updated[key] : fallback;
        } else if (typeof updated[key] !== typeof fallback) {
            updated[key] = fallback;
        }
    }
    return updated;
}

function parseSieve(value) {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new TypeError("The sieve must be an object");
    }
    return parsed;
}

async function applyPrefs(partial, sender, replace = false) {
    if (!partial || typeof partial !== "object" || Array.isArray(partial)) return { error: "invalid_prefs" };
    if (Object.hasOwn(partial, "sieve")) {
        try {
            partial = { ...partial, sieve: parseSieve(partial.sieve) };
        } catch (error) {
            return { error: "invalid_sieve", message: error.message };
        }
    }
    if (replace && !partial.sieve) partial = { ...partial, sieve: await asset("data/sieve.json") };
    await patch(before => mergeSettings(replace ? {} : before, partial), {
        origin: sender?.tab ? "content" : "options",
        replace,
    });
    return { ok: true };
}

const writeRuntimeKeys = new Set(["lockedZoom", "galleryGridSize", "resizeMode", "scaleUp", "fullspace", "capWrapByDef"]);

function onPrefsChange({ changed, after, origin }) {
    const previous = prefs;
    prefs = mergeSettings({}, after);
    if (changed.includes("sieve")) sieve = compileSieve(prefs.sieve || {});
    if (origin === "startup") return;

    const keys = changed.flatMap(key => key === "hz"
        ? Object.keys({ ...previous.hz, ...prefs.hz })
            .filter(name => JSON.stringify(previous.hz[name]) !== JSON.stringify(prefs.hz[name]))
            .map(name => `hz.${name}`)
        : key);
    if (!keys.length) return;
    if (keys.includes("hz.grantUrlsEnabled")) reportFailure(updateMenus(prefs.hz.grantUrlsEnabled));
    if (keys.includes("grants")) reportFailure(refreshTabStates());
    if (origin !== "toggle") {
        const runtimeOnly = origin === "content" && keys.every(key =>
            key.startsWith("hz.") && writeRuntimeKeys.has(key.slice(3))
        );
        reportFailure(broadcast({ cmd: "prefs_changed", changed: keys, runtimeOnly }));
    }
    reportFailure(browser.runtime.sendMessage({ cmd: "prefs_changed", changed: keys }), true);
}

function isBlocked(url) {
    if (!url) return false;
    let blocked = false;
    for (const grant of prefs.grants) {
        if (!grant || !["!", "!!", "~", "~~"].includes(grant.op) || typeof grant.url !== "string") continue;
        try {
            if (grant.url === "*" || (grant.op.length === 2
                ? new RegExp(grant.url, "i").test(url) : url.includes(grant.url))) {
                blocked = grant.op[0] === "!";
            }
        } catch {
            console.warn("[BAIM] Ignoring invalid grant regular expression", grant.url);
        }
    }
    return blocked;
}

async function refreshTabStates(tabs) {
    tabs ??= await browser.tabs.query({ url: "<all_urls>" });
    await Promise.all(tabs.map(async tab => {
        const blocked = isBlocked(tab.url);
        await Promise.all([
            sendTabMessage(tab.id, { cmd: blocked ? "disable" : "enable" }),
            updateBadge(tab.id, blocked),
        ]);
    }));
}

async function toggleSite(tab) {
    const url = new URL(tab.url);
    if (url.protocol !== "http:" && url.protocol !== "https:") return { error: "invalid_url" };
    await patch(before => ({
        grants: isBlocked(url.href)
            ? before.grants.filter(grant => grant?.op !== "!" ||
                (grant.url !== `${url.host}/` && grant.url !== `${url.origin}/`))
            : [...before.grants, { op: "!", url: `${url.origin}/` }],
    }), { origin: "toggle" });
    return { enabled: !isBlocked(url.href) };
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
            hz: prefs.hz, keys: prefs.keys, tls: prefs.tls, grantUrls: prefs.grantUrls, sieve: sieve.rules,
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
    if (rule.op === "!!") {
        try { new RegExp(rule.url, "i"); } catch { return { error: "invalid_grant" }; }
    }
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
    const bundled = await asset("data/sieve.json");
    let updatedSieve;
    await patch(before => {
        updatedSieve = {};
        for (const [name, rule] of Object.entries(before.sieve || {})) {
            if (name.startsWith("_")) updatedSieve[name] = rule;
        }
        for (const [name, rule] of Object.entries(bundled)) {
            const off = before.sieve?.[name]?.off;
            updatedSieve[name] ??= off === undefined ? rule : { ...rule, off };
        }
        return { sieve: updatedSieve };
    }, { origin: "options" });
    return { updated_sieve: updatedSieve };
}

const REQUEST = new Map([
    ["hello", (_, sender) => hello(sender)],
    ["rule_code", ruleCode],
    ["resolve", (msg, sender) => resolvePage(msg, sender, sieve)],
    ["transform_async", msg => transformAsync(msg.code)],
    ["inject_videojs", (msg, sender) => injectVideojs(sender, msg.frameToken)],
    ["get_asset", msg => getAsset(msg.name)],
    ["download", (msg, sender) => download(msg, sender, prefs)],
    ["history_add", historyAdd],
    ["site_toggle", (_, sender) => toggleSite(sender.tab)],
    ["ignore_url", msg => ignoreUrl(msg.rule)],
    ["prefs_get", msg => msg.keys ? Object.fromEntries(msg.keys.map(key => [key, prefs[key]])) : prefs],
    ["prefs_patch", (msg, sender) => applyPrefs(msg.patch, sender, msg.replace)],
    ["cfg_get", async msg => ({ cfg: await get(msg.keys ?? null) })],
    ["cfg_del", async msg => {
        await patch({}, { remove: [].concat(msg.keys || []), origin: "options" });
        return { ok: true };
    }],
    ["savePrefs", (msg, sender) => applyPrefs(msg.prefs, sender)],
    ["update_sieve", msg => msg.local ? restoreBundledSieve() : { error: "preview_required" }],
    ["getLocaleList", () => asset("data/locales.json", "text")],
]);

const NOTIFY = new Map([
    ["open", openUrl],
    ["options", () => browser.runtime.openOptionsPage()],
    ["deinit_tabs", () => broadcast({ cmd: "reinit" })],
    ["from_frame", (msg, sender) => sender.tab && sendTabMessage(
        sender.tab.id, { ...msg, frameId: sender.frameId }, { frameId: 0 }
    )],
    ["to_frame", (msg, sender) => sender.tab && sender.frameId === 0 && msg.frameId && sendTabMessage(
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
        if (message.cmd === "resolve") return { error: "resolve_failed", message: error.message };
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
    const [bundledDefaults, loadedTransform] = await Promise.all([asset("data/defaults.json"), loadTransform()]);
    defaults = bundledDefaults;
    transformAsync = loadedTransform;
    onChange(onPrefsChange);
    const stored = await get();
    let installedSieve;
    try {
        installedSieve = parseSieve(stored.sieve);
    } catch {
        installedSieve = await asset("data/sieve.json");
    }
    await patch(before => mergeSettings(before, { sieve: installedSieve }), { origin: "startup" });
    if (!prefs) prefs = mergeSettings({}, await get());
    sieve ??= compileSieve(prefs.sieve);
    await Promise.all([
        updateMenus(prefs.hz.grantUrlsEnabled),
        refreshHistoryPermission(),
    ]);
    if (!(await browser.alarms.get(sieveAlarm))) {
        browser.alarms.create(sieveAlarm, { periodInMinutes: 60 });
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
    const notify = NOTIFY.get(message?.cmd);
    if (notify) whenReady(notify)(message, sender);
});
browser.menus.onClicked.addListener(whenReady(onMenuClick));
browser.browserAction.onClicked.addListener(whenReady(toggleSite));
browser.tabs.onUpdated.addListener(whenReady(async (tabId, change, tab) => {
    // A navigation can replace a frame even when its URL does not change.
    if (change.status === "loading") forgetTab(tabId);
    if (change.url) {
        await sendTabMessage(tabId, { cmd: isBlocked(change.url) ? "disable" : "enable" });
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
    installMenus();
    if (reason !== "install") return;
    const url = browser.runtime.getURL("options/onboarding.html");
    // M1-A can ship in the queue before the onboarding page lands.
    const page = await fetch(url).catch(() => null);
    if (page?.ok) await browser.tabs.create({ url });
}));
browser.permissions.onAdded.addListener(whenReady(refreshHistoryPermission));
browser.permissions.onRemoved.addListener(whenReady(refreshHistoryPermission));
