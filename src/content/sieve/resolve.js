"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;

    const resolveTimeoutMs = 20_000;
    const maxResponseBytes = 8 * 1024 * 1024;

    function parseDataUrl(rawUrl) {
        const comma = rawUrl.indexOf(",");
        if (comma < 5) throw new Error("Invalid resolve data URL");
        const meta = rawUrl.slice(5, comma);
        const payload = rawUrl.slice(comma + 1);
        if (payload.length > maxResponseBytes * 2) {
            throw new Error("Resolve response exceeds 8 MiB");
        }
        const parts = meta ? meta.split(";") : [];
        const isBase64 = parts.length > 0 && parts[parts.length - 1].toLowerCase() === "base64";
        if (isBase64) parts.pop();
        const type = parts.join(";") || "text/plain;charset=US-ASCII";
        if (/^(image|video|audio)\//i.test(type)) {
            return { status: 200, finalUrl: rawUrl, type, body: "" };
        }
        let body;
        if (isBase64) {
            const binary = atob(payload.replace(/\s+/g, ""));
            if (binary.length > maxResponseBytes) throw new Error("Resolve response exceeds 8 MiB");
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
            body = new TextDecoder().decode(bytes);
        } else {
            try {
                body = decodeURIComponent(payload);
            } catch {
                body = payload;
            }
            if (new TextEncoder().encode(body).byteLength > maxResponseBytes) {
                throw new Error("Resolve response exceeds 8 MiB");
            }
        }
        return { status: 200, finalUrl: rawUrl, type, body };
    }

    async function fetchPage({ url, postData, deadline, frameOrigin }) {
        if (frameOrigin !== undefined && frameOrigin !== window.location.origin) {
            throw new Error("The resolving frame navigated to another origin");
        }
        const remaining = Number.isFinite(deadline) ? Math.min(resolveTimeoutMs, deadline - Date.now()) : resolveTimeoutMs;
        if (remaining <= 0) throw new Error("The frame resolve request timed out");
        const parsed = new URL(url);
        if (parsed.protocol === "data:") {
            return parseDataUrl(url);
        }
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            throw new Error("Unsupported resolve URL");
        }
        const response = await fetch(parsed, {
            credentials: "include",
            signal: AbortSignal.timeout(remaining),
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

    let chains = new WeakMap();
    let continuation;
    const selectionByTarget = new WeakMap();

    function forgetChain(target) {
        chains.delete(target);
    }

    function resetChains() {
        chains = new WeakMap();
    }

    function selection(target) {
        return selectionByTarget.get(target) ?? 0;
    }

    function gallerySelected(target) {
        selectionByTarget.set(target, selection(target) + 1);
    }

    function follow(chain, url) {
        continuation = chain;
        try {
            return PVI.find({ href: url, IMGS_TRG: chain.target });
        } finally {
            continuation = undefined;
        }
    }

    function current(request) {
        return PVI.state >= 0 && request.list === PVI.resolving && chains.get(request.target) === request.chain &&
            request.gallerySelection === selection(request.target);
    }

    async function resolveTarget(url, params, request) {
        if (!current(request)) return;
        const id = PVI.resolving.push(request) - 1;
        try {
            const result = await runtime.messaging.send({ cmd: "resolve", url, ruleId: params.rule.id, params });
            if (current(request)) await PVI.onMessage({ ...result, cmd: "resolved", id });
        } catch (error) {
            console.error("[BAIM] Could not apply a resolver reply", error);
            if (current(request)) {
                delete request.target.IMGS_c_resolved;
                if (request.target === PVI.TRG) PVI.show("R_res");
            }
        } finally {
            delete request.list[id];
            while (request.list.length && !request.list.at(-1)) request.list.pop();
        }
    }

    Object.assign(runtime.resolve, { fetchPage, forgetChain, resetChains, current, follow, gallerySelected });

    Object.assign(PVI, {
        resolve: function (URL, rule, trg, nowait) {
            if (!trg || trg.IMGS_c) return false;
            if (trg.IMGS_c_resolved && typeof trg.IMGS_c_resolved.URL !== "string") return false;
            URL = URL.replace(runtime.state.rgxHash, "");
            const cached = PVI.stack[URL];
            if (Array.isArray(cached)) {
                trg.IMGS_album = URL;
                return cached[cached[0]][0];
            }
            const active = chains.get(trg);
            const chain = continuation?.target === trg ? continuation
                : active?.key === URL ? active
                : { target: trg, key: URL, ruleId: undefined, accumulator: undefined };
            chains.set(trg, chain);
            const request = { target: trg, chain, gallerySelection: selection(trg), list: PVI.resolving };
            var params, i;
            if (rule.rule) {
                params = rule;
                rule = params.rule;
            } else {
                params = {};
                i = 0;
                while (i < rule.$.length) params[i] = rule.$[i++];
                params.length = rule.$.length;
                delete rule.$;
                params.rule = rule;
            }
            if (typeof runtime.cfg.current.sieve[rule.id].res !== "function" && runtime.cfg.current.sieve[rule.id].res !== 1) {
                delete rule.skip_resolve;
            }
            if (!runtime.cfg.current.hz.waitHide && ((PVI.fireHide && PVI.state > 2) || PVI.state === 2 || (PVI.hideTime && Date.now() - PVI.hideTime < 200))) nowait = true;
            if (!PVI.resolve_delay) runtime.lifecycle.cancelTimer(PVI.timers.resolver);
            trg.IMGS_c_resolved = { URL: URL, params: params };
            PVI.timers.resolver = runtime.lifecycle.timeout(function () {
                PVI.timers.resolver = null;
                resolveTarget(URL, params, request);
            }, PVI.resolve_delay || (nowait ? 50 : Math.max(50, runtime.cfg.current.hz.delay)));
            return null;
        },
    });
})();
