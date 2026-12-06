"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;

    async function transformToAsync(code) {
        const m = /\bXMLHttpRequest\b[\s\S]+\.open\([^(),]+,[^(),]+,/.exec(code);
        if (!runtime.cfg.current.hz.asyncRules || !m) return code;

        const result = await runtime.messaging.send({ cmd: "transform_async", code });
        if (result?.error) {
            throw new Error(result.error);
        }

        return result.code;
    }

    const compiledResolvers = new WeakMap();
    let resolvingAlbum = Promise.resolve();

    function resolverFor(rule, ruleId) {
        if (!compiledResolvers.has(rule)) {
            const compiled = (async () => {
                const { code, error } = await runtime.messaging.send({ cmd: "rule_code", ruleId, field: "res" });
                if (error) throw new Error(error);
                const AsyncFunction = (async function () {}).constructor;
                const debug = runtime.cfg.current?.hz.debugRules ? "debugger;\n" : "";
                let run;
                try {
                    run = AsyncFunction("$", debug + await transformToAsync(code));
                } catch (error) {
                    if (runtime.cfg.current?.hz.debugRules) PVI.showMsg(error.message);
                    run = AsyncFunction("$", debug + code);
                }
                return { run, accumulates: /\b(?:this|that)\s*(?:\.\s*res\b|\[\s*["']res["']\s*\])/.test(code) };
            })();
            compiledResolvers.set(rule, compiled);
            compiled.catch(() => compiledResolvers.delete(rule));
        }
        return compiledResolvers.get(rule);
    }

    function runResolver(resolver, request, params) {
        if (!resolver.accumulates) {
            if (!runtime.resolve.current(request)) return;
            PVI.node = request.target;
            return resolver.run.call(PVI, params);
        }
        const run = resolvingAlbum.then(async () => {
            if (!runtime.resolve.current(request)) return;
            const { chain } = request;
            const previous = PVI.res;
            PVI.node = request.target;
            PVI.res = chain.ruleId === params.rule.id ? chain.accumulator : undefined;
            try {
                const result = await resolver.run.call(PVI, params);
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

        const { params } = reply;
        const rule = runtime.cfg.current.sieve[params.rule.id];
        if (!rule) return;
        let result = reply.m;
        let noLoop = reply.noloop;
        if (result === true || params.rule.skip_resolve) {
            try {
                const resolver = await resolverFor(rule, params.rule.id);
                result = await runResolver(resolver, request, params);
                if (!runtime.resolve.current(request)) return;
                if (isHovered() && PVI.CNT?.filename) target.IMGS_filename = PVI.CNT.filename;
            } catch (error) {
                if (!runtime.resolve.current(request)) return;
                delete target.IMGS_c_resolved;
                if (runtime.cfg.current.hz.debugRules) PVI.showMsg(error.message);
                console.error("[BAIM] Sieve rule failed", params.rule.id, error);
                if (isHovered()) PVI.show("R_js");
                return;
            }

            const extensionUrl = typeof result === "string" ? result : result?.loop;
            if (target.IMGS_ext_data && typeof extensionUrl === "string" &&
                extensionUrl.trim().toLowerCase() === "imagus://extension") {
                const item = PVI.parseExtensionItem(target.IMGS_ext_data);
                if (item) {
                    result = item;
                    noLoop = true;
                }
            }
        }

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
                (loop || rule.loop & (params.rule.loop_param === "img" ? 2 : 1))) {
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

    Object.assign(runtime.runtime, { applyResolved });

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
                    console.warn("[BAIM] Ignoring invalid sieve regular expression", i, error);
                    delete s[i].link;
                    delete s[i].img;
                }
            }
        },

        toFunction: function (rule, param, inline) {
            if (typeof rule[param] !== "function" && (inline ? /^:\s*\S/ : /^:\n\s*\S/).test(rule[param])) {
                try {
                    rule[param] = Function(
                        (runtime.cfg.current.hz.debugRules ? "debugger;\n" : "") +
                        "var $ = arguments; " +
                        (inline ? "return " : "") +
                        rule[param].slice(1)
                    ).bind(PVI);
                } catch (ex) {
                    console.error(runtime.cfg.current.app?.name + ": " + param + " - " + ex.message);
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
