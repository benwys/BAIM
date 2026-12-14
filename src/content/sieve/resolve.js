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
            const binary = atob(decodeURIComponent(payload).replace(/\s+/g, ""));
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
    let retryingHover;
    const staleSieve = Symbol("stale_sieve");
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
        if (request.sieveRev !== runtime.cfg.current?.sieveRev) return false;
        if (request.isActive) return request.isActive();
        return PVI.state >= 0 && request.list === PVI.resolving && chains.get(request.target) === request.chain &&
            request.gallerySelection === selection(request.target);
    }

    function capturePendingHover() {
        const target = PVI.TRG;
        const chain = chains.get(target);
        if (!target?.isConnected || !chain || chain.retried || PVI.fullZm ||
            typeof target.IMGS_c_resolved?.URL !== "string") return null;
        const { x, y } = PVI;
        const { hz } = runtime.cfg.current;
        const heldKey = !hz.deactivate && PVI.keyup_freeze_on && PVI.freeze === false ? hz.actTrigger : undefined;
        return Number.isFinite(x) && Number.isFinite(y) ? { target, x, y, heldKey } : null;
    }

    function retryHover({ target, x, y, heldKey }) {
        if (!target.isConnected || PVI.state < 0) return;
        const hit = target.getRootNode().elementFromPoint?.(x, y);
        if (!hit || !target.contains(hit)) return;
        const { hz } = runtime.cfg.current;
        if (heldKey && heldKey === hz.actTrigger && !hz.deactivate) {
            PVI.freeze = false;
            PVI.keyup_freeze_on = true;
            runtime.lifecycle.listen(runtime.state.win, "keyup", PVI.keyup_freeze, true);
        }
        retryingHover = target;
        try {
            PVI.m_over({ target, clientX: x, clientY: y });
        } finally {
            retryingHover = undefined;
        }
    }

    async function resolveTarget(url, params, request) {
        if (!current(request)) return;
        const id = PVI.resolving.push(request) - 1;
        const { sieveRev } = request;
        const ruleId = params.rule.id;
        const ruleName = runtime.cfg.current.sieve[ruleId]?.name ?? "unknown";
        try {
            const result = await runtime.messaging.send({ cmd: "resolve", url, ruleId, params, sieveRev });
            if (result?.error === "stale_sieve") throw staleSieve;
            if (current(request)) await PVI.onMessage({ ...result, cmd: "resolved", id });
        } catch (error) {
            if (error === staleSieve) {
                if (!current(request)) return;
                if (!request.chain.retried) {
                    await runtime.cfg.refreshSieve(sieveRev);
                    return;
                }
            }
            console.error(`[BAIM sieve ${ruleName}] Could not apply a resolver reply`, error);
            if (current(request)) {
                delete request.target.IMGS_c_resolved;
                if (request.target === PVI.TRG) PVI.show("R_res");
            }
        } finally {
            delete request.list[id];
            while (request.list.length && !request.list.at(-1)) request.list.pop();
        }
    }

    function resolveParams(rule) {
        let params;
        if (rule.rule) {
            params = rule;
        } else {
            const { $, ...settings } = rule;
            params = { ...$, length: $.length, rule: settings };
        }
        const res = runtime.cfg.current.sieve[params.rule.id].res;
        if (typeof res !== "function" && res !== 1) delete params.rule.skip_resolve;
        return params;
    }

    function discover(target, source = target) {
        let pending;
        const previousNode = PVI.node;
        const previousHref = PVI.HLP?.getAttribute("href");
        try {
            const result = PVI.find(source, undefined, undefined, false, (url, rule) => {
                url = url.replace(runtime.state.rgxHash, "");
                const cached = PVI.stack[url];
                pending = Array.isArray(cached) ? { album: cached } : { url, params: resolveParams(rule) };
                return null;
            });
            return { result, pending };
        } finally {
            PVI.node = previousNode;
            if (PVI.HLP) {
                if (previousHref === null) PVI.HLP.removeAttribute("href");
                else if (previousHref !== undefined) PVI.HLP.setAttribute("href", previousHref);
            }
        }
    }

    Object.assign(runtime.resolve, {
        fetchPage, forgetChain, resetChains, current, follow, gallerySelected, discover,
        capturePendingHover, retryHover, staleSieve,
    });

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
            // The idle preview can replay the cached params after the resolver timer
            // has fired. Only join an active request, since movement can cancel a timer.
            if (rule === trg.IMGS_c_resolved?.params &&
                PVI.resolving.some(request => request.target === trg && request.params === rule && current(request))) {
                return null;
            }
            const active = chains.get(trg);
            const chain = continuation?.target === trg ? continuation
                : active?.key === URL ? active
                : { target: trg, key: URL, ruleId: undefined, accumulator: undefined, retried: retryingHover === trg };
            chains.set(trg, chain);
            const params = resolveParams(rule);
            const request = {
                target: trg, chain, params, gallerySelection: selection(trg), list: PVI.resolving,
                sieveRev: runtime.cfg.current.sieveRev,
            };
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
