"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;

    async function transformToAsync(code) {
        if (!runtime.cfg.current?.hz.asyncRules || !code.includes("XMLHttpRequest")) return code;

        const result = await runtime.messaging.send({ cmd: "transform_async", code });
        if (!result || result.error) {
            throw new Error(result?.message || result?.error || "The async sieve transform did not respond");
        }

        return result.code;
    }

    const compiledResolvers = new WeakMap();
    let resolvingAlbum = Promise.resolve();

    function resolverFor(rule, ruleId, sieveRev) {
        if (!compiledResolvers.has(rule)) {
            const compiled = (async () => {
                const { code, error } = await runtime.messaging.send({ cmd: "rule_code", ruleId, field: "res", sieveRev });
                if (error === "stale_sieve") throw runtime.resolve.staleSieve;
                if (error) throw new Error(error);
                const AsyncFunction = (async function () {}).constructor;
                const debug = runtime.cfg.current?.hz.debugRules ? "debugger;\n" : "";
                // Keep the resolver's single argument and allow rules to declare a local fetch.
                const compile = AsyncFunction("fetch", "return async function ($) {\n" +
                    debug + await transformToAsync(code) + "\n}");
                const run = await compile(runtime.sieveFetch);
                return { run, accumulates: /\b(?:this|that)\s*(?:\.\s*res\b|\[\s*["']res["']\s*\])/.test(code) };
            })();
            compiledResolvers.set(rule, compiled);
            compiled.catch(() => compiledResolvers.delete(rule));
        }
        return compiledResolvers.get(rule);
    }

    async function runForTarget(resolver, request, params) {
        const previousNode = PVI.node;
        PVI.node = request.target;
        try {
            return await resolver.run.call(PVI, params);
        } finally {
            if (request.isActive && PVI.node === request.target) PVI.node = previousNode;
        }
    }

    function runResolver(resolver, request, params) {
        if (!resolver.accumulates && !request.isActive) {
            if (!runtime.resolve.current(request)) return;
            return runForTarget(resolver, request, params);
        }
        const run = resolvingAlbum.then(async () => {
            if (!runtime.resolve.current(request)) return;
            const { chain } = request;
            const previous = PVI.res;
            PVI.res = chain.ruleId === params.rule.id ? chain.accumulator : undefined;
            try {
                const result = await runForTarget(resolver, request, params);
                if (typeof result?.loop === "string") {
                    chain.ruleId = params.rule.id;
                    chain.accumulator = PVI.res;
                } else {
                    chain.accumulator = undefined;
                }
                return result;
            } catch (error) {
                if (chain.ruleId === params.rule.id) chain.accumulator = undefined;
                throw error;
            } finally {
                PVI.res = previous;
            }
        });
        resolvingAlbum = run.catch(() => {});
        return run;
    }

    async function evaluateResolved(reply, request) {
        if (!runtime.resolve.current(request)) return null;
        const { params } = reply;
        const rule = runtime.cfg.current?.sieve[params?.rule?.id];
        if (!rule) return null;
        let result = reply.m;
        let noLoop = reply.noloop;
        if (result === true || params.rule.skip_resolve) {
            try {
                const resolver = await resolverFor(rule, params.rule.id, request.sieveRev);
                result = await runResolver(resolver, request, params);
            } catch (error) {
                if (error !== runtime.resolve.staleSieve) {
                    console.error(`[BAIM sieve ${rule.name ?? "unknown"}] Resolver failed`, error);
                }
                throw error;
            }
            if (!runtime.resolve.current(request)) return null;
            if (!request.isActive && PVI.TRG === request.target && PVI.CNT?.filename) {
                request.target.IMGS_filename = PVI.CNT.filename;
            }
            const extensionUrl = typeof result === "string" ? result : result?.loop;
            if (request.target.IMGS_ext_data && typeof extensionUrl === "string" &&
                extensionUrl.trim().toLowerCase() === "imagus://extension") {
                const item = PVI.parseExtensionItem(request.target.IMGS_ext_data);
                if (item) {
                    result = item;
                    noLoop = true;
                }
            }
        }
        return { result, rule, noLoop, loopParam: params.rule.loop_param };
    }

    async function applyResolved(reply) {
        const request = PVI.resolving[reply.id];
        if (!request || !runtime.resolve.current(request)) return;
        const { target, chain } = request;
        const isHovered = () => PVI.TRG === target;
        if (reply.error) {
            delete target.IMGS_c_resolved;
            if (isHovered()) PVI.show("R_res");
            return;
        }

        let outcome;
        try {
            outcome = await evaluateResolved(reply, request);
        } catch (error) {
            if (error === runtime.resolve.staleSieve) throw error;
            if (!runtime.resolve.current(request)) return;
            delete target.IMGS_c_resolved;
            if (runtime.cfg.current?.hz.debugRules) PVI.showMsg(error.message);
            if (isHovered()) PVI.show("R_js");
            return;
        }
        if (!outcome || !runtime.resolve.current(request)) return;
        let { result } = outcome;
        const { rule, noLoop, loopParam } = outcome;

        let loop = false;
        let index;
        if (result && typeof result === "object" && !Array.isArray(result)) {
            if (Array.isArray(result[""])) {
                if (Number.isFinite(result.idx)) index = Math.trunc(result.idx) + 1;
                result = result[""];
            } else if (typeof result.loop === "string") {
                loop = true;
                result = result.loop;
            }
        }

        if (Array.isArray(result)) {
            if (Array.isArray(result[0])) {
                for (const item of result) {
                    if (Array.isArray(item?.[0]) && item[0].length === 1) item[0] = item[0][0];
                }
                if (result.length > 1) {
                    target.IMGS_album = chain.key;
                    const cached = PVI.stack[chain.key];
                    if (Array.isArray(cached)) {
                        index = cached[0];
                        result = cached[index];
                    } else {
                        index = Math.max(1, Math.min(index || 1, result.length));
                        result.unshift(index);
                        PVI.stack[chain.key] = result;
                        result = result[index];
                    }
                } else result = result[0];
            }
            if (result?.[0]) {
                if (result[1]) PVI.prepareCaption(target, result[1]);
                if (result[3]) target.IMGS_filename = result[3];
            }
            result = result?.[0] ?? null;
        } else if (result !== null && typeof result !== "string") {
            result = false;
        }

        if (result) {
            if (!noLoop && !target.IMGS_album && typeof result === "string" &&
                (loop || rule.loop & (loopParam === "img" ? 2 : 1))) {
                result = runtime.resolve.follow(chain, result);
                if (result === null || result === 1) return;
                if (!result) {
                    if (isHovered()) PVI.show("R_res");
                    return;
                }
            }
            if (isHovered()) {
                if (target.IMGS_album) {
                    PVI.createCAP();
                    PVI.album(String(index || 1));
                } else PVI.set(result);
            } else {
                if (runtime.cfg.current.hz.preload > 1 || PVI.preloading) PVI._preload(result);
                target.IMGS_c_resolved = result;
            }
        } else if (isHovered()) {
            if (target.IMGS_fallback_zoom) {
                PVI.set(target.IMGS_fallback_zoom);
                delete target.IMGS_fallback_zoom;
            } else if (result === false) {
                PVI.m_over({ relatedTarget: target });
                target.IMGS_c = true;
                delete target.IMGS_c_resolved;
            } else {
                delete target.IMGS_c_resolved;
                PVI.show("R_res");
            }
        } else {
            delete target.IMGS_c_resolved;
        }
    }

    Object.assign(runtime.runtime, { applyResolved, evaluateResolved });

    Object.assign(PVI, {
        convertSieveRegexes: function () {
            let s = runtime.cfg.current.sieve,
                i;
            if (!Array.isArray(s) || !(i = s.length) || typeof (s[0].link || s[0].img) !== "string") return;
            while (i--) {
                try {
                    if (s[i].link) s[i].link = RegExp(s[i].link, s[i].ci & 1 ? "i" : "");
                    if (s[i].img) s[i].img = RegExp(s[i].img, s[i].ci & 2 ? "i" : "");
                } catch (error) {
                    console.warn(`[BAIM sieve ${s[i].name ?? "unknown"}] Invalid regular expression`, error);
                    delete s[i].link;
                    delete s[i].img;
                }
            }
        },

        toFunction: function (rule, param, inline) {
            if (typeof rule[param] !== "function" && (inline ? /^:\s*\S/ : /^:\n\s*\S/).test(rule[param])) {
                const label = `[BAIM sieve ${rule.name ?? "unknown"}]`;
                try {
                    if (param === "to" && rule[param].includes("XMLHttpRequest")) {
                        console.warn(`${label} Synchronous XHR in a to rule is not converted`);
                    }
                    const run = Function(
                        (runtime.cfg.current.hz.debugRules ? "debugger;\n" : "") +
                        "var $ = arguments; " +
                        (inline ? "return " : "") +
                        rule[param].slice(1)
                    ).bind(PVI);
                    rule[param] = (...args) => {
                        try {
                            return run(...args);
                        } catch (error) {
                            console.error(`${label} ${param} failed`, error);
                            throw error;
                        }
                    };
                } catch (ex) {
                    console.error(`${label} Could not compile ${param}`, ex);
                    return false;
                }
            }
        },

        resetExtension: function () {
            if (!PVI.EXTENSION) return;
            PVI.EXTENSION = undefined;
            for (const k of Object.keys(PVI)) {
                if (k.endsWith("_original") && typeof PVI[k] === "function") {
                    const originalKey = k.slice(0, -9);
                    if (typeof PVI[originalKey] === "function") {
                        PVI[originalKey] = PVI[k];
                        delete PVI[k];
                    }
                }
            }
        },
    });
})();
