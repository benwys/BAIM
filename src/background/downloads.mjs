import { sendTabMessage } from "./tabs.mjs";

function getDownloadDirectory(msg, prefs) {
    let dir = (prefs.hz?.saveDir ?? "").trim();
    if (!dir) return "";

    if (msg.pageDomain) {
        dir = dir.replace(/\{page_domain\}/gi, msg.pageDomain);
    }
    if (msg.linkDomain) {
        dir = dir.replace(/\{link_domain\}/gi, msg.linkDomain);
    }
    if (msg.fileDomain) {
        dir = dir.replace(/\{file_domain\}/gi, msg.fileDomain);
    }

    const now = new Date();
    dir = dir.replace(/\{Y\}/gi, now.getFullYear());
    dir = dir.replace(/\{M\}/gi, String(now.getMonth() + 1).padStart(2, "0"));
    dir = dir.replace(/\{D\}/gi, String(now.getDate()).padStart(2, "0"));

    dir = dir.replace(/^[/.]+/, "").replace(/\/+$/, "");
    dir = dir.replace(/\{[^}]+\}/g, "unknown");

    return dir;
}

function getFilenameFromUrl(url) {
    try {
        const urlObj = new URL(url);
        const pathname = urlObj.pathname;
        const lastSegment = pathname.substring(pathname.lastIndexOf('/') + 1);
        return lastSegment || undefined;
    } catch (error) {
        return undefined;
    }
}

async function getFilenameFromHeaders(url) {
    try {
        const resp = await fetch(url, { method: "HEAD" });
        const disposition = resp.headers.get("Content-Disposition") || "";
        const match = /filename[^;=\n]*=["']?([^"';\n]*)/.exec(disposition);
        return match?.[1];
    } catch (error) {
        return undefined;
    }
}

const downloads = new Map();

function sanitizeFilename(filename) {
    return globalThis.BAIM?.lib.filename.sanitizeSegment(filename) ??
        filename.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim().replace(/[. ]+$/, "");
}

export async function download(message, sender, prefs) {
    const { tab, frameId = 0 } = sender;
    if (!message.url || !tab) return { error: "invalid_url" };
    const context = message.filenameCtx || message;
    const ext = message.priorityExt ?? context.ext;
    let filename = context.filename || context.name || context.urlName;
    if (filename && ext && !filename.toLowerCase().endsWith(`.${ext.toLowerCase()}`)) {
        filename = `${filename}.${ext}`;
    }
    const directory = getDownloadDirectory(context, prefs).split("/").map(sanitizeFilename).filter(Boolean).join("/");
    if (directory && !filename) {
        filename = !tab.incognito && tab.cookieStoreId === "firefox-default"
            ? await getFilenameFromHeaders(message.url) : undefined;
        filename ||= getFilenameFromUrl(message.url);
    }
    if (filename) filename = [directory, sanitizeFilename(filename)].filter(Boolean).join("/");

    const objectUrl = message.blob ? URL.createObjectURL(message.blob) : undefined;
    try {
        const id = await browser.downloads.download({
            url: objectUrl || message.url,
            filename: filename || undefined,
            conflictAction: "uniquify",
            incognito: tab.incognito,
            cookieStoreId: tab.cookieStoreId,
            headers: !objectUrl && message.referer && /^https?:/i.test(message.url)
                ? [{ name: "Referer", value: message.referer }] : undefined,
        });
        downloads.set(id, { message, tabId: tab.id, frameId, objectUrl });
        // A small cached file can complete before downloads.download resolves.
        const [item] = await browser.downloads.search({ id });
        if (item?.state && item.state !== "in_progress") {
            await onDownloadChange({ id, state: { current: item.state }, error: { current: item.error } });
        }
        return { ok: true, id };
    } catch (error) {
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        throw error;
    }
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
        await sendTabMessage(item.tabId, { ...item.message, cmd: "download", alterDownload: true }, target);
    } else {
        await sendTabMessage(item.tabId, { cmd: "download_state", id: delta.id, state, error }, target);
    }
}
