"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;

    runtime.cfg.current = undefined;
    runtime.cfg.app = {};

    function refresh() {
        if (runtime.state.settingsRequest) return runtime.state.settingsRequest;
        runtime.state.settingsRequest = (async () => {
            const settings = await runtime.messaging.send({ cmd: "hello" });
            if (settings.error) {
                console.error("[BAIM] Content initialization failed", settings);
                PVI.initOnMouseMoveEnd();
                return;
            }
            if (runtime.cfg.current) {
                PVI.reset();
                PVI.resetAllNodes();
                PVI.resetExtension();
                PVI.stack = {};
                PVI.resolving = [];
                PVI.init(null, true);
            }
            PVI.init(settings);
        })().finally(() => { runtime.state.settingsRequest = null; });
        return runtime.state.settingsRequest;
    }

    Object.assign(runtime.cfg, { refresh });
})();
