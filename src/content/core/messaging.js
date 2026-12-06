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
                return runtime.runtime.applyResolved(d);
            } else if (d.cmd === "ignore_element") {
                const event = PVI.contextEvent;
                const target = PVI.TRG || event?.target;
                let url = target && PVI.find(target, event?.clientX, event?.clientY, true);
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
                    if (runtime.cfg.current?.hz && result.hz) {
                        for (const key of d.changed) {
                            const name = key.slice(3);
                            if (Object.hasOwn(result.hz, name)) runtime.cfg.current.hz[name] = result.hz[name];
                        }
                        runtime.bridge.prefsChanged();
                    }
                    return;
                }
                await runtime.lifecycle.reinit();

            } else if (d.cmd === "disable") {
                if (PVI.state !== -1) {
                    PVI.reset();
                    PVI.setState(-1, true);
                }

            } else if (d.cmd === "enable") {
                if (PVI.state === -1) {
                    PVI.setState(0, true);
                    if (runtime.cfg.current?.hz.preload === 3) PVI.preload();
                    PVI.create();
                }

            } else if (d.cmd === "download") {
                await runtime.download.download(d);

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
