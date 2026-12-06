import { sendTabMessage } from "./tabs.mjs";

const { filename, msg, url } = BAIM.lib;
const downloads = new Map();

function downloadDirectory(prefs, ctx) {
    const template = prefs.hz.saveDir?.trim();
    if (!template) return "";
    const legacyTokens = { page_domain: "page_host", link_domain: "link_host", file_domain: "file_host" };
    return filename.expand(template.replace(/\{(page_domain|link_domain|file_domain)\}/gi, (_, key) =>
        `{${legacyTokens[key.toLowerCase()]}}`
    ), ctx);
}

function filenameFromUrl(value) {
    const pathname = url.parse(value)?.pathname;
    const name = pathname?.slice(pathname.lastIndexOf("/") + 1);
    if (!name) return "";
    try { return decodeURIComponent(name); } catch { return name; }
}

async function filenameFromHeaders(value) {
    try {
        const response = await fetch(value, { method: "HEAD", signal: AbortSignal.timeout(5_000) });
        if (!response.ok) return "";
        const disposition = response.headers.get("Content-Disposition") || "";
        return /\bfilename\s*=\s*"?([^";]+)"?/i.exec(disposition)?.[1] || "";
    } catch (error) {
        console.debug("[BAIM] Download filename lookup failed", error);
        return "";
    }
}

export async function download(message, sender, prefs) {
    const { tab, frameId = 0 } = sender;
    const parsed = url.parse(message.url);
    if (!tab || !parsed || !["http:", "https:", "data:", "blob:"].includes(parsed.protocol)) {
        return { error: "invalid_url" };
    }
    const context = message.filenameCtx || message;
    const ext = message.priorityExt || url.extension(message.url) || context.ext;
    const directory = downloadDirectory(prefs, context);
    let name = filename.sanitizeSegment(context.filename || context.name || context.urlName);
    if (name) {
        name = filename.sanitizeSegment(filename.withExtension(name, ext));
    } else if (directory) {
        const headerName = !tab.incognito && tab.cookieStoreId === "firefox-default" && url.isHttpUrl(message.url)
            ? await filenameFromHeaders(message.url) : "";
        name = filename.sanitizeSegment(headerName || filenameFromUrl(message.url));
        name ||= filename.withExtension("download", ext);
    }

    const objectUrl = message.blob ? URL.createObjectURL(message.blob) : undefined;
    const referer = url.parse(message.referer);
    let id;
    try {
        id = await browser.downloads.download({
            url: objectUrl || message.url,
            filename: name ? [directory, name].filter(Boolean).join("/") : undefined,
            conflictAction: "uniquify",
            incognito: tab.incognito,
            cookieStoreId: tab.cookieStoreId,
            headers: !objectUrl && url.isHttpUrl(message.url) && url.isHttpUrl(referer?.href)
                ? [{ name: "Referer", value: referer.href }] : undefined,
        });
    } catch (error) {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        throw error;
    }
    downloads.set(id, { message, tabId: tab.id, frameId, objectUrl });
    // A small cached file can complete before downloads.download resolves.
    try {
        const [item] = await browser.downloads.search({ id });
        if (item?.state && item.state !== "in_progress") {
            await onDownloadChange({
                id, state: { current: item.state }, error: { current: item.error }, filename: { current: item.filename },
            });
        }
    } catch (error) {
        console.warn("[BAIM] Could not read initial download state", id, error);
    }
    return { ok: true, id };
}

export async function onDownloadChange(delta) {
    const item = downloads.get(delta.id);
    if (!item) return;
    const state = delta.state?.current;
    const error = delta.error?.current;
    const retry = !item.message.alterDownload && (
        (error && !error.startsWith("USER_")) ||
        /\.html?$/i.test(delta.filename?.current || "")
    );
    if (!retry && state !== "complete" && state !== "interrupted") return;

    downloads.delete(delta.id);
    if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
    const target = { frameId: item.frameId };
    if (retry) {
        await browser.downloads.cancel(delta.id).catch(() => {});
        await browser.downloads.erase({ id: delta.id }).catch(() => {});
        await sendTabMessage(item.tabId, { ...item.message, cmd: msg.DOWNLOAD, alterDownload: true }, target);
    } else {
        await sendTabMessage(item.tabId, { cmd: msg.DOWNLOAD_STATE, id: delta.id, state, error }, target);
    }
}
