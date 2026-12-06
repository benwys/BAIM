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

    Object.assign(runtime.runtime, { transformToAsync });

    Object.assign(PVI, {
        convertSieveRegexes: function () {
            let s = runtime.cfg.current.sieve,
                i;
            if (!Array.isArray(s) || !(i = s.length) || typeof (s[0].link || s[0].img) !== "string") return;
            while (i--) {
                if (s[i].link) s[i].link = RegExp(s[i].link, s[i].ci && s[i].ci & 1 ? "i" : "");
                if (s[i].img) s[i].img = RegExp(s[i].img, s[i].ci && s[i].ci & 2 ? "i" : "");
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
