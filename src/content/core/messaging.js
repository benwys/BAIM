"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;

    function send(message) {
        return browser.runtime.sendMessage(message).catch(error => {
            console.warn("[BAIM] Background message failed", message.cmd, error);
            return { error: "message_failed", message: error.message };
        });
    }

    function receive(message) {
        if (message?.cmd === "resolve_in_page") {
            return runtime.resolve.fetchPage(message).catch(error => ({ error: error.message }));
        }
        PVI.onMessage(message).catch(error => console.error("[BAIM] Content message failed", message?.cmd, error));
    }

    Object.assign(runtime.messaging, { send, receive });

    Object.assign(PVI, {
        onMessage: async function (d) {
            if (!d) return;
            if (d.cmd === "resolved") {
                const trg = PVI.resolving[d.id];
                if (!trg) return;
                delete PVI.resolving[d.id];
                if (d.error) {
                    delete trg.IMGS_c_resolved;
                    if (trg === PVI.TRG) PVI.show("R_res");
                    return;
                }
                const activeSieve = runtime.cfg.current.sieve;
                const rule = activeSieve[d.params.rule.id];
                if (!rule) return;
                if (!d.return_url) PVI.create();
                if (!d.cache && (d.m === true || d.params.rule.skip_resolve)) {
                    try {
                        if (rule.res === 1) {
                            const { code, error } = await runtime.messaging.send({ cmd: "rule_code", ruleId: d.params.rule.id, field: "res" });
                            if (error) throw new Error(error);
                            if (activeSieve !== runtime.cfg.current?.sieve) return;
                            const AsyncFunction = (async function() {}).constructor;
                            const debug = runtime.cfg.current.hz.debugRules ? "debugger;\n" : "";
                            try {
                                // TODO: this async translation and all related code can be removed when
                                // XMLHttpRequest is replaced with fetch in all rules
                                const asyncCode = await runtime.runtime.transformToAsync(code);
                                rule.res = AsyncFunction("$", `${debug}${asyncCode}`);
                            } catch (ex) {
                                if (runtime.cfg.current.hz.debugRules) PVI.showMsg("❓ " + ex.message);
                                rule.res = AsyncFunction("$", `${debug}${code}`);
                            }
                        }
                        if (activeSieve !== runtime.cfg.current?.sieve) return;
                        PVI.node = trg;
                        d.m = await rule.res.call(PVI, d.params);
                        if (activeSieve !== runtime.cfg.current?.sieve) return;

                        if (PVI.CNT?.filename) trg.IMGS_filename = PVI.CNT.filename;

                    } catch (ex) {
                        if (runtime.cfg.current.hz.debugRules) PVI.showMsg("❌ " + ex.message);
                        console.error(runtime.cfg.current.app?.name + ": [rule " + d.params.rule.id + "] " + ex.message);
                        if (!d.return_url && trg === PVI.TRG) PVI.show("R_js");
                        return 1;
                    }

                    if (PVI.TRG?.IMGS_ext_data &&
                        (typeof d.m === "string" && d.m.trim().toLowerCase() === "imagus://extension" ||
                        typeof d.m?.loop === "string" && d.m.loop.trim().toLowerCase() === "imagus://extension"))
                    {
                        // prevent Extension rule from executing on Videojs item
                        const ext = PVI.parseExtensionItem(PVI.TRG.IMGS_ext_data);
                        if (ext) {
                            d.m = ext;
                            d.noloop = true;
                        }
                    }
                    if (d.params.url) d.params.url = d.params.url.join("");
                }
                if (d.m && !Array.isArray(d.m) && typeof d.m === "object")
                    if (d.m[""]) {
                        if (typeof d.m.idx === "number") d.idx = d.m.idx + 1;
                        d.m = d.m[""];
                    } else if (typeof d.m.loop === "string") {
                        d.loop = true;
                        d.m = d.m.loop;
                    }
                if (Array.isArray(d.m))
                    if (d.m.length) {
                        if (Array.isArray(d.m[0])) {
                            d.m.forEach(function (el) {
                                if (Array.isArray(el[0]) && el[0].length === 1) el[0] = el[0][0];
                            });
                            if (d.m.length > 1) {
                                trg.IMGS_album = d.params.url;
                                if (PVI.stack[d.params.url]) {
                                    d.m = PVI.stack[d.params.url];
                                    d.m = d.m[d.m[0]];
                                } else {
                                    PVI.createCAP();
                                    d.idx = Math.max(1, Math.min(d.idx, d.m.length)) || 1;
                                    d.m.unshift(d.idx);
                                    PVI.stack[d.params.url] = d.m;
                                    d.m = d.m[d.idx];
                                    d.idx += "";
                                }
                            } else d.m = d.m[0];
                        }
                        if (runtime.cfg.current.hz.capText && d.m[0]) {
                            if (d.m[1]) PVI.prepareCaption(trg, d.m[1]);
                            else if (/* cfg.hz.capLinkText && */ trg.IMGS_caption) d.m[1] = trg.IMGS_caption;
                        } else if (d.m[0] && d.m[1]) {
                            PVI.prepareCaption(trg, d.m[1]);
                        }
                        if (d.m[3]) {
                            trg.IMGS_filename = d.m[3];
                        }
                        d.m = d.m[0];
                    } else d.m = null;
                else if (typeof d.m !== "object" && typeof d.m !== "string") d.m = false;
                if (d.m) {
                    if (
                        !d.noloop &&
                        !trg.IMGS_album &&
                        typeof d.m === "string" &&
                        (d.loop || (rule.loop && rule.loop & (d.params.rule.loop_param === "img" ? 2 : 1)))
                    ) {
                        d.m = PVI.find({ href: d.m, IMGS_TRG: trg });
                        if (d.m === null || d.m === 1) return d.m;
                        else if (d.m === false) {
                            if (!d.return_url) PVI.show("R_res");
                            return d.m;
                        }
                    }
                    if (d.return_url) return d.m;
                    if (trg === PVI.TRG)
                        if (trg.IMGS_album) PVI.album(d.idx || "1");
                        else PVI.set(d.m);
                    else {
                        if (runtime.cfg.current.hz.preload > 1 || PVI.preloading) PVI._preload(d.m);
                        trg.IMGS_c_resolved = d.m;
                    }
                } else if (d.return_url) {
                    delete PVI.TRG.IMGS_c_resolved;
                    return d.m;
                } else if (trg === PVI.TRG) {
                    if (trg.IMGS_fallback_zoom) {
                        PVI.set(trg.IMGS_fallback_zoom);
                        delete trg.IMGS_fallback_zoom;
                        return;
                    }
                    if (d.m === false) {
                        PVI.m_over({ relatedTarget: trg });
                        trg.IMGS_c = true;
                        delete trg.IMGS_c_resolved;
                    } else PVI.show("R_res");
                }

            } else if (d.cmd === "ignore_element") {
                let url = PVI.find(PVI.TRG || PVI.contextEvent.target, PVI.contextEvent.clientX, PVI.contextEvent.clientY, true);
                if (!url) {
                    window.alert(runtime.i18n._("CANNOT_FIND_URL"));
                    return;
                }
                url = window.prompt(runtime.i18n._("ADD_TO_IGNORE_LIST"), `!:${url}`);
                const grant = /(!{1,2}):(.+)/.exec(url);
                if (!grant) return;

                const result = await runtime.messaging.send({
                    cmd: "ignore_url",
                    rule: { op: grant[1], url: grant[2] },
                });

                if (result.error) PVI.showMsg(result.message || result.error);

            } else if (d.cmd === "reinit" || d.cmd === "prefs_changed") {
                const runtimeKeys = new Set(["hz.lockedZoom", "hz.galleryGridSize"]);
                if (d.changed?.length && (d.runtimeOnly || d.changed.every(key => runtimeKeys.has(key)))) {
                    const result = await runtime.messaging.send({ cmd: "prefs_get", keys: ["hz"] });
                    if (runtime.cfg.current?.hz && result.hz) Object.assign(runtime.cfg.current.hz, result.hz);
                    return;
                }
                await runtime.cfg.refresh();

            } else if (d.cmd === "disable") {
                if (PVI.state !== -1) {
                    PVI.reset();
                    PVI.setState(-1, true);
                }

            } else if (d.cmd === "enable") {
                if (PVI.state === -1) {
                    PVI.setState(0, true);
                }

            } else if (d.cmd === "download") {
                runtime.download.download(d);

            } else if (d.cmd === "download_state") {
                PVI.showMsg(runtime.i18n._(d.state === "complete" ? "DOWNLOAD_DONE" : "DOWNLOAD_FAILED"));

            } else if (d.cmd === "from_frame") {
                PVI.onIframeMessage?.(d);

            } else if (d.cmd === "to_frame") {
                if (!PVI.iFrame) return;
                if (d.state !== undefined) {
                    PVI.setState(d.state, true);
                } else if (d.reset) {
                    PVI.reset(undefined, undefined, false);
                } else if (d.fullZm) {
                    PVI.fzEnable();
                }
            }
        },
    });
})();
