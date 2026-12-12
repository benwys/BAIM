"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;

    function sendNow(message) {
        return browser.runtime.sendMessage(message).catch(error => {
            console.warn("[BAIM] Background message failed", message.cmd, error);
            return { error: "message_failed", message: error.message };
        });
    }

    const softSaveKeys = new Set(["lockedZoom", "galleryGridSize"]);
    let runtimeSave;

    function takeRuntimeSave() {
        const save = runtimeSave;
        runtimeSave = undefined;
        if (save) runtime.lifecycle.cancelTimer(save.timer);
        return save;
    }

    function flushRuntimePrefs() {
        const save = takeRuntimeSave();
        if (save) sendNow({ cmd: "prefs_patch", patch: { hz: save.hz } }).then(save.finish);
    }

    function cancelRuntimePrefs() {
        takeRuntimeSave()?.finish({ error: "prefs_replaced" });
    }

    function send(message) {
        if (message.cmd === "from_frame") return sendNow(runtime.frames.withFrameGeometry(message));
        if (message.cmd !== "prefs_patch" || message.replace || !message.patch?.hz ||
            Object.keys(message.patch).length !== 1) return sendNow(message);

        const keys = Object.keys(message.patch.hz);
        if (!keys.length || !keys.every(key => softSaveKeys.has(key))) return sendNow(message);
        if (!runtimeSave) {
            const save = { hz: {} };
            save.promise = new Promise(resolve => { save.finish = resolve; });
            runtimeSave = save;
        }
        Object.assign(runtimeSave.hz, message.patch.hz);
        runtime.lifecycle.cancelTimer(runtimeSave.timer);
        runtimeSave.timer = runtime.lifecycle.timeout(flushRuntimePrefs, 500);
        return runtimeSave.promise;
    }

    function receive(message) {
        if (message?.cmd === "resolve_in_page") {
            return runtime.resolve.fetchPage(message).catch(error => ({ error: error.message }));
        }
        PVI.onMessage(message).catch(error => console.error("[BAIM] Content message failed", message?.cmd, error));
    }

    async function applyLivePrefs(changed) {
        const current = runtime.cfg.current;
        if (!current) return;
        const paths = changed.map(path => path.split("."));
        const keys = [...new Set(paths.map(([group]) => group))];
        const values = await send({ cmd: "prefs_get", keys });
        if (values.error || runtime.cfg.current !== current) return;
        for (const [group, key] of paths) {
            if (group === "hz" && runtimeSave && Object.hasOwn(runtimeSave.hz, key)) continue;
            if (values[group] && Object.hasOwn(values[group], key)) {
                current[group] ??= {};
                current[group][key] = values[group][key];
            }
        }
        runtime.bridge.prefsChanged();
    }

    Object.assign(runtime.messaging, { send, receive, flushRuntimePrefs });

    Object.assign(PVI, {
        onMessage: async function (d) {
            if (!d) return;
            if (d.cmd === "resolved") {
                return runtime.runtime.applyResolved(d);
            } else if (d.cmd === BAIM.lib.msg.SIEVE_HEADERS) {
                runtime.setSieveHeaderSettings(d.headers);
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
                if (d.replaced) cancelRuntimePrefs();
                // A stale reply may have already refreshed and rematched the hover.
                if (d.changed?.includes("sieve") && runtime.cfg.current?.sieveRev >= d.sieveRev) return;
                if (!d.replaced && d.changed?.length && (d.runtimeOnly || d.changed.every(BAIM.lib.msg.isLivePreference))) {
                    await applyLivePrefs(d.changed);
                    return;
                }
                await runtime.lifecycle.reinit();

            } else if (d.cmd === "disable") {
                if (PVI.state !== -1) {
                    PVI.reset();
                    PVI.setState(-1, true);
                    PVI.preload(false);
                }

            } else if (d.cmd === "enable") {
                if (PVI.state === -1) {
                    PVI.setState(0, true);
                    if (runtime.cfg.current?.hz.preload === 3) PVI.preload();
                    if (!PVI.iFrame || runtime.cfg.current?.hz.preload === 3) PVI.create();
                }

            } else if (d.cmd === "download") {
                await runtime.download.download(d);

            } else if (d.cmd === "download_state") {
                PVI.showMsg(runtime.i18n._(d.state === "complete" ? "DOWNLOAD_DONE" : "DOWNLOAD_FAILED"));

            } else if (d.cmd === "open_failed") {
                PVI.showMsg(runtime.i18n._("OPEN_FAILED"));

            } else if (d.cmd === "from_frame") {
                PVI.onIframeMessage?.(d);

            } else if (d.cmd === "to_frame") {
                if (!PVI.iFrame) return;
                if (d.state !== undefined) {
                    PVI.setState(d.state, true);
                } else if (d.reset) {
                    PVI.reset(undefined, undefined, false);
                } else if (d.fullZm === false) {
                    PVI.exitFullZoom();
                } else if (d.fullZm) {
                    PVI.fzEnable();
                }
            }
        },
    });
})();
