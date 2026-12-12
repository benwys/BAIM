const headerPermissions = ["webRequest", "webRequestBlocking"];
const allowedHeaders = new Set([
    "referer", "origin", "accept", "accept-language", "user-agent",
    "sec-fetch-dest", "sec-fetch-mode", "sec-fetch-site",
]);
const allowedMethods = new Set(["GET", "HEAD", "POST"]);
const markerPattern = /^[a-z0-9_]{1,48}_header$/;
const hostPattern = /^(?:(\*|https?):\/\/)?(\*\.)?([a-z0-9.-]+)(?:\/\*)?$/;
const warnedMarkers = new Set();
let active;
let permissionRevision = 0;

function parseHost(pattern) {
    const match = typeof pattern === "string" && hostPattern.exec(pattern);
    if (!match) throw new Error("Invalid sieve header host");
    const [, scheme = "*", subdomains = "", hostname] = match;
    if (URL.parse(`http://${hostname}`)?.hostname !== hostname || !hostname.includes(".") ||
        hostname.split(".").some(label => !label || label.startsWith("-") || label.endsWith("-") || label.length > 63)) {
        throw new Error("Invalid sieve header hostname");
    }
    return { scheme, hostname, subdomains: Boolean(subdomains), pattern: `${scheme}://${subdomains}${hostname}/*` };
}

function assertMarker(marker) {
    if (typeof marker !== "string" || !markerPattern.test(marker)) {
        throw new Error("Invalid sieve header marker");
    }
}

export function compileHeaderTable(data) {
    if (!Array.isArray(data?.entries) || !Array.isArray(data.unsupported)) {
        throw new Error("Invalid sieve header table");
    }
    const entries = new Map();
    const patterns = new Set();
    const unsupported = new Set();
    for (const marker of data.unsupported) {
        assertMarker(marker);
        if (unsupported.has(marker)) throw new Error("Duplicate sieve header marker");
        unsupported.add(marker);
    }
    for (const entry of data.entries) {
        const { marker, hosts, methods = ["GET", "HEAD"], headers, source } = entry;
        assertMarker(marker);
        if (entries.has(marker) || unsupported.has(marker)) throw new Error("Duplicate sieve header marker");
        if (!Array.isArray(hosts) || !hosts.length || typeof source !== "string" || URL.parse(source)?.protocol !== "https:") {
            throw new Error(`Invalid host list or source for ${marker}`);
        }
        if (!Array.isArray(methods) || !methods.length || !methods.every(method => allowedMethods.has(method))) {
            throw new Error(`Invalid request methods for ${marker}`);
        }
        if (!headers || typeof headers !== "object" || Array.isArray(headers)) {
            throw new Error(`Invalid headers for ${marker}`);
        }
        const values = new Map();
        for (const [name, value] of Object.entries(headers)) {
            const key = name.toLowerCase();
            if (!allowedHeaders.has(key) || values.has(key) || typeof value !== "string" || /[\r\n\0]/.test(value)) {
                throw new Error(`Invalid header ${name} for ${marker}`);
            }
            values.set(key, { name, value });
        }
        if (!values.size) throw new Error(`Missing headers for ${marker}`);
        const targets = hosts.map(parseHost);
        for (const host of targets) patterns.add(host.pattern);
        entries.set(marker, { hosts: targets, methods: new Set(methods), headers: values });
    }
    return { entries, patterns: [...patterns] };
}

export function rewriteHeaderRequest(table, secret, details) {
    if (details.type !== "xmlhttprequest") return;
    const url = URL.parse(details.url);
    if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) return;
    const [marker, token, extra] = url.hash.slice(1).split(".");
    if (!secret || token !== secret || extra !== undefined) return;
    const entry = table.entries.get(marker);
    if (!entry?.methods.has(details.method) || !entry.hosts.some(host =>
        (host.scheme === "*" || url.protocol === host.scheme + ":") &&
        (url.hostname === host.hostname || (host.subdomains && url.hostname.endsWith("." + host.hostname)))
    )) return;
    url.hash = "";
    url.username = "";
    url.password = "";
    const requestHeaders = (details.requestHeaders ?? []).filter(header => !entry.headers.has(header.name.toLowerCase()));
    for (const { name, value } of entry.headers.values()) {
        requestHeaders.push({ name, value: value === "{url}" ? url.href : value === "{origin}" ? url.origin : value });
    }
    return { requestHeaders };
}

function onBeforeSendHeaders(details) {
    if (active) return rewriteHeaderRequest(active.table, active.token, details);
}

export function sieveHeaderSettings() {
    return active
        ? { revision: permissionRevision, token: active.token, markers: [...active.table.entries.keys()] }
        : { revision: permissionRevision };
}

export function reportHeaderMarker(marker) {
    if (typeof marker !== "string" || !markerPattern.test(marker) || warnedMarkers.has(marker)) return;
    if (active?.table.entries.has(marker)) return;
    warnedMarkers.add(marker);
    console.warn(`[BAIM headers] ${marker} ${active ? "has no supported entry" : "needs the header adapter (Options)"}`);
}

export function disableHeaderAdapter() {
    ++permissionRevision;
    const previous = active;
    active = undefined;
    if (!previous) return false;
    try {
        previous.event.removeListener(onBeforeSendHeaders);
    } catch (error) {
        console.warn("[BAIM headers] Could not remove the listener", error);
    }
    return true;
}

export function isHeaderPermissionChange(change) {
    return headerPermissions.some(permission => change.permissions?.includes(permission));
}

export async function enableHeaderAdapter() {
    if (active) return false;
    const revision = ++permissionRevision;
    try {
        if (!await browser.permissions.contains({ permissions: headerPermissions }) || revision !== permissionRevision) return false;
        const response = await fetch(browser.runtime.getURL("data/sieve-headers.json"));
        if (!response.ok) throw new Error(`Could not load sieve headers (HTTP ${response.status})`);
        const table = compileHeaderTable(await response.json());
        if (revision !== permissionRevision || !table.patterns.length) return false;
        const token = crypto.randomUUID().replaceAll("-", "");
        const event = browser.webRequest.onBeforeSendHeaders;
        event.addListener(onBeforeSendHeaders, { urls: table.patterns, types: ["xmlhttprequest"] }, ["blocking", "requestHeaders"]);
        active = { event, table, token };
        return true;
    } catch (error) {
        if (revision === permissionRevision) console.warn("[BAIM headers] Could not enable the header adapter", error);
        return false;
    }
}
