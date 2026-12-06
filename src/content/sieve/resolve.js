"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;

    async function fetchPage({ url, postData }) {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            throw new Error("Unsupported resolve URL");
        }
        const response = await fetch(parsed, {
            credentials: "include",
            signal: AbortSignal.timeout(20_000),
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
            if (length > 8 * 1024 * 1024) {
                await reader.cancel();
                throw new Error("Resolve response exceeds 8 MiB");
            }
            result.body += decoder.decode(value, { stream: true });
        }
        result.body += decoder.decode();
        return result;
    }

    async function resolveTarget(url, params, target) {
        const id = PVI.resolving.push(target) - 1;
        const activeRequests = PVI.resolving;
        const result = await runtime.messaging.send({ cmd: "resolve", url, ruleId: params.rule.id, params });
        if (activeRequests === PVI.resolving) await PVI.onMessage({ ...result, cmd: "resolved", id });
    }

    Object.assign(runtime.resolve, { fetchPage, resolveTarget });

    Object.assign(PVI, {
        resolve: function (URL, rule, trg, nowait) {
            if (!trg || trg.IMGS_c) return false;
            if (trg.IMGS_c_resolved && typeof trg.IMGS_c_resolved.URL !== "string") return false;
            URL = URL.replace(runtime.state.rgxHash, "");
            if (PVI.stack[URL]) {
                trg.IMGS_album = URL;
                URL = PVI.stack[URL];
                return URL[URL[0]][0];
            }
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
            if (!PVI.resolve_delay) clearTimeout(PVI.timers.resolver);
            trg.IMGS_c_resolved = { URL: URL, params: params };
            PVI.timers.resolver = setTimeout(function () {
                PVI.timers.resolver = null;
                runtime.resolve.resolveTarget(URL, params, trg);
            }, PVI.resolve_delay || (nowait ? 50 : Math.max(50, runtime.cfg.current.hz.delay)));
            return null;
        },
    });
})();
