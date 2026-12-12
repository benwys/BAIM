import { sendTabMessage } from "./tabs.mjs";

const { filename, msg, url } = BAIM.lib;
const downloads = new Map();

const LEGACY_TOKENS = {
    page_domain: "page_host",
    link_domain: "link_host",
    file_domain: "file_host",
};

function normalizeTemplate(template) {
    if (typeof template !== "string") return "";
    return template.trim().replace(/\{(page_domain|link_domain|file_domain)\}/gi, (_, key) =>
        `{${LEGACY_TOKENS[key.toLowerCase()]}}`
    );
}

function normalizeRuleHost(raw) {
    if (typeof raw !== "string") return "";
    const trimmed = raw.trim().toLowerCase();
    if (!trimmed) return "";
    if (trimmed === "*") return "*";
    if (trimmed.includes("://")) return url.host(trimmed);
    const withoutWildcard = trimmed.startsWith("*.") ? trimmed.slice(2) : trimmed;
    const slash = withoutWildcard.indexOf("/");
    const hostPort = slash >= 0 ? withoutWildcard.slice(0, slash) : withoutWildcard;
    return hostPort.startsWith("[") ? hostPort : hostPort.replace(/:\d+$/, "");
}

function matchesSaveRuleHost(ruleHost, pageHost) {
    const pattern = normalizeRuleHost(ruleHost);
    const target = (pageHost || "").trim().toLowerCase();
    if (!pattern || !target) return false;
    if (pattern === "*") return true;
    return target === pattern || target.endsWith(`.${pattern}`);
}

function selectDirectoryTemplate(prefs, pageHost) {
    const rules = Array.isArray(prefs?.saveRules) ? prefs.saveRules : [];
    for (const rule of rules) {
        if (!rule || typeof rule !== "object") continue;
        if (typeof rule.dir !== "string") continue;
        if (matchesSaveRuleHost(rule.host, pageHost)) {
            return normalizeTemplate(rule.dir);
        }
    }
    return normalizeTemplate(prefs?.hz?.saveDir || "");
}

function filenameFromUrl(value) {
    // A data: URL "path" is its payload and a blob: path is a UUID: neither is a name.
    if (!url.isHttpUrl(value)) return "";
    const pathname = url.parse(value)?.pathname;
    const name = pathname?.slice(pathname.lastIndexOf("/") + 1);
    if (!name) return "";
    try { return decodeURIComponent(name); } catch { return name; }
}

function mimeFromDataUrl(value) {
    if (typeof value !== "string" || !value.startsWith("data:")) return "";
    return /^data:([^;,]+)/i.exec(value)?.[1] || "";
}

function parseContentDispositionFilename(disposition) {
    if (typeof disposition !== "string" || !disposition) return "";
    const extMatch = /\bfilename\*\s*=\s*(?:UTF-8''|utf-8'')?([^;\s]+)/i.exec(disposition);
    if (extMatch?.[1]) {
        const raw = extMatch[1].replace(/^["']|["']$/g, "");
        try { return decodeURIComponent(raw); } catch { return raw; }
    }
    const plainMatch = /\bfilename\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i.exec(disposition);
    return plainMatch?.[1] || plainMatch?.[2] || plainMatch?.[3] || "";
}

async function probeHeaders(value) {
    try {
        const response = await fetch(value, { method: "HEAD", signal: AbortSignal.timeout(5_000) });
        if (!response.ok) return { filename: "", mime: "" };
        return {
            filename: parseContentDispositionFilename(response.headers.get("Content-Disposition") || ""),
            mime: response.headers.get("Content-Type") || "",
        };
    } catch (error) {
        console.debug("[BAIM download] Header lookup failed", error);
        return { filename: "", mime: "" };
    }
}

function splitNameAndExt(candidate) {
    const clean = filename.sanitizeSegment(candidate);
    if (!clean) return { stem: "", ext: "" };
    const dot = clean.lastIndexOf(".");
    if (dot > 0 && dot < clean.length - 1) {
        // Only treat trailing suffix as a file extension when recognized by filename.withExtension.
        if (filename.withExtension(clean, "__probe__") === clean) {
            return { stem: clean.slice(0, dot), ext: clean.slice(dot + 1).toLowerCase() };
        }
    }
    return { stem: clean, ext: "" };
}

function buildDownloadPath(prefs, ctx, resolvedName, resolvedExt) {
    const pageHost = ctx.page_host || "";
    const expandCtx = {
        ...ctx,
        name: resolvedName || "download",
        ext: resolvedExt,
    };

    const dirTemplate = selectDirectoryTemplate(prefs, pageHost);
    const directory = dirTemplate ? filename.expand(dirTemplate, expandCtx) : "";

    const nameTemplate = normalizeTemplate(prefs?.hz?.saveFilename || "") || "{name}.{ext}";
    let expandedName = filename.expand(nameTemplate, expandCtx);
    if (!expandedName) {
        expandedName = filename.sanitizeSegment(resolvedName || "download") || "download";
    }
    expandedName = filename.withExtension(expandedName, resolvedExt);

    return [directory, expandedName].filter(Boolean).join("/");
}

export async function download(message, sender, prefs) {
    const { tab, frameId = 0 } = sender;
    const parsed = url.parse(message.url);
    if (!tab || !parsed || !["http:", "https:", "data:", "blob:"].includes(parsed.protocol)) {
        return { error: "invalid_url" };
    }

    const rawCtx = message.filenameCtx || message;
    const pageHost = rawCtx.page_host || url.host(tab.url || "");
    const context = {
        ...rawCtx,
        page_host: pageHost,
        link_host: rawCtx.link_host || "",
        file_host: rawCtx.file_host || url.host(message.url),
    };

    const explicitRaw = context.filename || context.name || context.urlName || "";
    const urlName = filenameFromUrl(message.url);
    const urlExt = url.extension(message.url);
    const initialCandidate = splitNameAndExt(explicitRaw || urlName);

    let headerFilename = parseContentDispositionFilename(message.disposition || "");
    let mime = message.mime || message.blob?.type || mimeFromDataUrl(message.url);
    if (message.blob && isHtmlDownload("", mime)) {
        return { error: "html_response", message: "The server returned an HTML page" };
    }

    const needsName = !initialCandidate.stem && !headerFilename;
    const needsExt = !message.priorityExt && !initialCandidate.ext && !urlExt && !filename.extFromMime(mime);
    const canProbeHeaders = !message.blob && !tab.incognito && tab.cookieStoreId === "firefox-default" && url.isHttpUrl(message.url);
    if (canProbeHeaders && (needsName || needsExt)) {
        const probed = await probeHeaders(message.url);
        headerFilename ||= probed.filename;
        mime ||= probed.mime;
    } else if ((needsName || needsExt) && !message.blob && !message.probed && url.isHttpUrl(message.url)) {
        // P8: a private or container tab; the content script probes in its own cookie jar.
        return { needProbe: true };
    }

    const finalCandidate = splitNameAndExt(explicitRaw || headerFilename || urlName);
    const mimeExt = filename.extFromMime(mime);
    const resolvedExt = String(
        message.priorityExt ||
        finalCandidate.ext ||
        urlExt ||
        mimeExt ||
        context.ext ||
        ""
    ).trim().replace(/^\.+/, "").toLowerCase();

    const targetPath = buildDownloadPath(prefs, context, finalCandidate.stem, resolvedExt);

    const objectUrl = message.blob ? URL.createObjectURL(message.blob) : undefined;
    const referer = url.parse(message.referer);
    if (referer) referer.hash = "";
    let id;
    try {
        const options = {
            url: objectUrl || message.url,
            filename: targetPath || undefined,
            conflictAction: "uniquify",
            incognito: Boolean(tab.incognito),
        };
        if (tab.cookieStoreId) {
            options.cookieStoreId = tab.cookieStoreId;
        }
        if (!objectUrl && url.isHttpUrl(message.url) && url.isHttpUrl(referer?.href)) {
            options.headers = [{ name: "Referer", value: referer.href }];
        }
        id = await browser.downloads.download(options);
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
                mime: { current: item.mime },
            });
        }
    } catch (error) {
        console.warn("[BAIM download] Could not read initial download state", id, error);
    }
    return { ok: true, id };
}

const HTML_MIME_RE = /^\s*(?:text\/html|application\/xhtml\+xml)\s*(?:;|$)/i;

// SPEC §4 / Q6: a server can answer a media URL with an HTML page. Firefox
// keeps BAIM's requested name (e.g. `.png`) and reports the page only through
// the item's MIME type, so the name and the MIME type are both checked.
function isHtmlDownload(name, mime) {
    return /\.html?$/i.test(name || "") || HTML_MIME_RE.test(mime || "");
}

async function readDownload(id) {
    try {
        const [found] = await browser.downloads.search({ id });
        return found;
    } catch (error) {
        console.warn("[BAIM download] Could not read the download", id, error);
        return undefined;
    }
}

async function removeHtmlFile(id) {
    try {
        await browser.downloads.removeFile(id);
    } catch (error) {
        console.warn("[BAIM download] Could not remove the HTML page saved in place of media", id, error);
    }
}

// Cancelling stops a running download and removes its partial file; a
// finished HTML page has to be deleted from disk explicitly.
async function discardDownload(id, html) {
    if ((await readDownload(id))?.state === "complete") {
        if (html) await removeHtmlFile(id);
        return;
    }
    try {
        await browser.downloads.cancel(id);
    } catch {
        // It may have finished in the meantime.
        if (html && (await readDownload(id))?.state === "complete") await removeHtmlFile(id);
    }
}

export async function onDownloadChange(delta) {
    const item = downloads.get(delta.id);
    if (!item) return;
    const state = delta.state?.current;
    const error = delta.error?.current;
    let html = isHtmlDownload(delta.filename?.current, delta.mime?.current);
    if (!html && state === "complete" && !item.message.alterDownload) {
        const found = await readDownload(delta.id);
        // Another change event may have handled this download meanwhile.
        if (downloads.get(delta.id) !== item) return;
        html = isHtmlDownload(found?.filename, found?.mime);
    }
    const retry = !item.message.alterDownload && ((error && !error.startsWith("USER_")) || html);
    if (!retry && state !== "complete" && state !== "interrupted") return;

    downloads.delete(delta.id);
    if (item.objectUrl) URL.revokeObjectURL(item.objectUrl);
    const target = { frameId: item.frameId };
    if (retry) {
        await discardDownload(delta.id, html);
        await browser.downloads.erase({ id: delta.id }).catch(() => {});
        await sendTabMessage(item.tabId, { ...item.message, cmd: msg.DOWNLOAD, alterDownload: true }, target);
    } else {
        await sendTabMessage(item.tabId, { cmd: msg.DOWNLOAD_STATE, id: delta.id, state, error }, target);
    }
}
