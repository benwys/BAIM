const TIMEOUT_MS = 10_000;
const MAX_BYTES = 8 * 1024 * 1024;

function parseHttpsUrl(rawUrl) {
    if (typeof rawUrl !== "string") return null;
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    let parsed;
    try {
        parsed = new URL(trimmed);
    } catch {
        return null;
    }
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed;
}

export function buildMirrorUrl(rawUrl) {
    const parsed = parseHttpsUrl(rawUrl);
    if (!parsed || parsed.hostname.toLowerCase() !== "raw.githubusercontent.com") {
        return null;
    }
    const parts = parsed.pathname.split("/").filter(Boolean);
    if (parts.length < 4) return null;
    const [owner, repo] = parts;
    let ref;
    let fileParts;
    if (parts[2] === "refs" && parts[3] === "heads" && parts.length >= 6) {
        ref = parts[4];
        fileParts = parts.slice(5);
    } else {
        ref = parts[2];
        fileParts = parts.slice(3);
    }
    if (!owner || !repo || !ref || fileParts.length === 0) return null;
    return `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${ref}/${fileParts.join("/")}`;
}

async function sha256Hex(bytes) {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const view = new Uint8Array(digest);
    let hex = "";
    for (let i = 0; i < view.length; i++) {
        hex += view[i].toString(16).padStart(2, "0");
    }
    return hex;
}

function extractDateSentinel(text) {
    try {
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
        for (const [key, value] of Object.entries(parsed)) {
            if (value && typeof value === "object" && value.link === "^sieve_date$") {
                return key;
            }
        }
        if (typeof parsed.date === "string" && parsed.date.trim()) {
            return parsed.date.trim();
        }
    } catch {
        return null;
    }
    return null;
}

async function readBoundedBytes(response) {
    const contentLengthHeader = response.headers?.get("Content-Length");
    if (contentLengthHeader !== null && contentLengthHeader !== undefined && contentLengthHeader !== "") {
        const declared = Number(contentLengthHeader);
        if (Number.isFinite(declared) && declared > MAX_BYTES) {
            await response.body?.cancel().catch(() => {});
            return { error: "too_large", message: "Remote sieve exceeds 8 MiB limit" };
        }
    }

    if (response.body && typeof response.body.getReader === "function") {
        const reader = response.body.getReader();
        const chunks = [];
        let total = 0;
        try {
            for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                const chunk = ArrayBuffer.isView(value)
                    ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
                    : new Uint8Array(value);
                total += chunk.byteLength;
                if (total > MAX_BYTES) {
                    await reader.cancel().catch(() => {});
                    return { error: "too_large", message: "Remote sieve exceeds 8 MiB limit" };
                }
                chunks.push(chunk);
            }
        } finally {
            if (typeof reader.releaseLock === "function") {
                try { reader.releaseLock(); } catch { /* already released */ }
            }
        }
        const combined = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
            combined.set(chunk, offset);
            offset += chunk.byteLength;
        }
        return { ok: true, bytes: combined };
    }

    const buf = await response.arrayBuffer();
    if (buf.byteLength > MAX_BYTES) {
        return { error: "too_large", message: "Remote sieve exceeds 8 MiB limit" };
    }
    return { ok: true, bytes: new Uint8Array(buf) };
}

async function requestOnce(urlStr, headers = {}) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, TIMEOUT_MS);

    try {
        const response = await fetch(urlStr, {
            method: "GET",
            headers,
            cache: "no-cache",
            credentials: "omit",
            redirect: "follow",
            signal: controller.signal,
        });

        const finalUrl = response.url || urlStr;
        if (!parseHttpsUrl(finalUrl)) {
            await response.body?.cancel().catch(() => {});
            return {
                error: "insecure_redirect",
                message: "Remote sieve redirected to a non-HTTPS URL",
                retryable: false,
            };
        }

        if (response.status === 304) {
            await response.body?.cancel().catch(() => {});
            return {
                ok: true,
                notModified: true,
                status: 304,
                finalUrl,
                etag: response.headers?.get("ETag") || "",
                lastModified: response.headers?.get("Last-Modified") || "",
            };
        }

        if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            const retryable = response.status === 429 || response.status >= 500;
            return {
                error: "http_error",
                status: response.status,
                message: `Remote sieve request failed (HTTP ${response.status})`,
                retryable,
            };
        }

        const bodyRes = await readBoundedBytes(response);
        if (bodyRes.error) {
            return { error: bodyRes.error, message: bodyRes.message, retryable: false };
        }

        const bytes = bodyRes.bytes;
        const sha256 = await sha256Hex(bytes);
        const text = new TextDecoder("utf-8").decode(bytes);
        return {
            ok: true,
            notModified: false,
            status: response.status,
            finalUrl,
            text,
            sha256,
            byteLength: bytes.byteLength,
            etag: response.headers?.get("ETag") || "",
            lastModified: response.headers?.get("Last-Modified") || "",
        };
    } catch (err) {
        if (timedOut || err?.name === "AbortError") {
            return {
                error: "timeout",
                message: "Remote sieve request timed out after 10 s",
                retryable: true,
            };
        }
        return {
            error: "network_error",
            message: err?.message || "Remote sieve network request failed",
            retryable: true,
        };
    } finally {
        clearTimeout(timer);
    }
}

async function fetchWithMirrorFallback(urlStr, conditionalHeaders = null) {
    const parsed = parseHttpsUrl(urlStr);
    if (!parsed) {
        return {
            error: "invalid_url",
            message: "Remote sieve URL must be a valid HTTPS address",
        };
    }

    const headers = conditionalHeaders ? { ...conditionalHeaders } : {};
    const primary = await requestOnce(parsed.href, headers);
    if (primary.ok || !primary.retryable) {
        return primary;
    }

    const mirrorUrl = buildMirrorUrl(parsed.href);
    if (!mirrorUrl) {
        return primary;
    }

    console.warn("[BAIM sieve] Primary feed failed, trying jsDelivr mirror:", primary.error, primary.status || "");
    const fallback = await requestOnce(mirrorUrl, {});
    if (fallback.ok) {
        return fallback;
    }
    return primary;
}

export async function checkRemote(urlStr, { etag = "", lastModified = "", currentSha256 = "" } = {}) {
    const headers = {};
    if (typeof etag === "string" && etag) headers["If-None-Match"] = etag;
    if (typeof lastModified === "string" && lastModified) headers["If-Modified-Since"] = lastModified;

    const res = await fetchWithMirrorFallback(urlStr, headers);
    if (res.error) {
        return { error: res.error, message: res.message, status: res.status };
    }
    if (res.notModified) {
        return {
            ok: true,
            available: false,
            notModified: true,
            remoteDate: null,
            sha256: currentSha256 || null,
            etag: res.etag || etag,
            lastModified: res.lastModified || lastModified,
            finalUrl: res.finalUrl,
        };
    }

    const remoteDate = extractDateSentinel(res.text);
    const available = currentSha256 ? res.sha256 !== currentSha256 : true;
    return {
        ok: true,
        available,
        notModified: false,
        remoteDate,
        sha256: res.sha256,
        etag: res.etag,
        lastModified: res.lastModified,
        finalUrl: res.finalUrl,
        byteLength: res.byteLength,
    };
}

export async function fetchRemote(urlStr) {
    const res = await fetchWithMirrorFallback(urlStr, null);
    if (res.error) {
        return { error: res.error, message: res.message, status: res.status };
    }
    return {
        ok: true,
        text: res.text,
        sha256: res.sha256,
        etag: res.etag,
        lastModified: res.lastModified,
        finalUrl: res.finalUrl,
        byteLength: res.byteLength,
    };
}
