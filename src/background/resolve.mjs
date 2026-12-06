const resolveTimeoutMs = 20_000;
const maxResponseBytes = 8 * 1024 * 1024;
let nextRequestId = 0;

function withBaseURI(base, relative, secure) {
    if (relative[0] === '/' && relative[1] === '/') {
        return secure ? base.slice(0, base.indexOf(":") + 1) + relative : relative;
    } else if (/^[\w-]{2,20}:/i.test(relative)) {
        return relative;
    } else {
        const regex = relative[0] === '/' ? /(\/\/[^/]+)\/.*/ : /(\/)[^/]*(?:[?#].*)?$/;
        return base.replace(regex, "$1") + relative;
    }
}

export async function fetchPage({ url, postData }) {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("Unsupported resolve URL");
    }
    const response = await fetch(parsed, {
        signal: AbortSignal.timeout(resolveTimeoutMs),
        method: postData ? "POST" : "GET",
        body: postData ?? null,
        headers: postData ? { "Content-Type": "application/x-www-form-urlencoded" } : {},
    });
    const result = {
        status: response.status,
        finalUrl: response.url,
        type: response.headers.get("Content-Type") || "",
        body: "",
    };
    if (!response.ok || /^(image|video|audio)\//i.test(result.type)) {
        await response.body?.cancel();
        return result;
    }

    const reader = response.body?.getReader();
    if (!reader) return result;
    const decoder = new TextDecoder();
    let length = 0;
    for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > maxResponseBytes) {
            await reader.cancel();
            throw new Error("Resolve response exceeds 8 MiB");
        }
        result.body += decoder.decode(value, { stream: true });
    }
    result.body += decoder.decode();
    return result;
}

async function fetchInFrame(url, postData, sender) {
    const request = {
        cmd: "resolve_in_page",
        reqId: ++nextRequestId,
        url,
        postData,
        frameOrigin: URL.parse(sender.url)?.origin,
        deadline: Date.now() + resolveTimeoutMs,
    };
    let timer;
    const expiry = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("The frame resolve request timed out")), resolveTimeoutMs);
    });
    try {
        return await Promise.race([
            browser.tabs.sendMessage(sender.tab.id, request, { frameId: sender.frameId ?? 0 }),
            expiry,
        ]);
    } finally {
        clearTimeout(timer);
    }
}

export async function resolvePage(message, sender, sieve) {
    const { params } = message;
    const ruleId = message.ruleId ?? params?.rule?.id;
    const rule = sieve.rules[ruleId];
    if (!rule?.res || !params?.rule) return { error: "invalid_rule" };
    const result = { m: null, params };
    const resolver = sieve.resolvers[ruleId];

    if (params.rule.skip_resolve) {
        if (rule.res !== 1) return { error: "invalid_rule" };
        params.url = [message.url];
        result.m = true;
        return result;
    }

    const urlParts = /^([^\s]+)(?: +:(.+)?)?/.exec(message.url);
    if (!urlParts) return { error: "invalid_url" };
    const [, url, postData] = urlParts;
    const { tab } = sender;
    const separateCookieStore = tab && tab.cookieStoreId !== "firefox-default";
    // An unavailable frame cannot be retried from the background's default store.
    const page = tab?.incognito || separateCookieStore
        ? await fetchInFrame(url, postData, sender)
        : await fetchPage({ url, postData });
    if (!page || page.error || page.status < 200 || page.status >= 400) {
        return { error: "resolve_failed", message: page?.error || (page?.status ? `HTTP ${page.status}` : undefined) };
    }
    const finalUrl = page.finalUrl || url;
    if (/^(image|video|audio)\//i.test(page.type)) return { m: finalUrl, params, noloop: true };

    const body = page.body;
    const baseHref = /<base\s+href\s*=\s*("[^"]+"|'[^']+')/i.exec(body.slice(0, 4096));
    const base = baseHref
        ? new URL(baseHref[1].slice(1, -1).replace(/&amp;/g, "&"), finalUrl).href
        : finalUrl;

    if (rule.res === 1) {
        params._ = body;
        params.url = [url, postData || null];
        params.base = new URL(".", base).href;
        result.m = true;
        return result;
    }

    const patterns = (Array.isArray(resolver) ? resolver : [resolver]).map(pattern => {
        const source = pattern.source.replace(/(^|[^\\])\$(\d+)/g, (placeholder, prefix, index) => {
            if (Number(index) >= params.length) return placeholder;
            const value = params[index] || "";
            return prefix + value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        });
        return source === pattern.source ? pattern : new RegExp(source, pattern.flags);
    });

    let match = patterns[0].exec(body);
    if (match?.[1]) {
        const loopParam = params.rule.loop_param;
        if (rule.dc && ((loopParam === "link" && rule.dc !== 2) || (loopParam === "img" && rule.dc > 1))) {
            match[1] = decodeURIComponent(decodeURIComponent(match[1]));
        }
        result.m = withBaseURI(base, match[1].replace(/&amp;/g, "&"));
        if ((match[2] && (match = match.slice(1))) || (patterns[1] && (match = patterns[1].exec(body)))) {
            result.m = [result.m, match.slice(1).filter(Boolean).join(" - ")];
        }
    }
    return result;
}
