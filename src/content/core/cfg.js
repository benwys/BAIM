"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;

    runtime.cfg.current = undefined;
    runtime.cfg.app = {};
    let pending;
    let refreshAgain = false;

    function refresh() {
        if (pending) {
            refreshAgain = true;
            return pending;
        }
        pending = (async () => {
            do {
                refreshAgain = false;
                const [settings] = await Promise.all([
                    runtime.messaging.send({ cmd: "hello" }),
                    runtime.create.prepareStyles(),
                ]);
                if (settings.error) throw new Error(settings.message || settings.error);
                if (runtime.cfg.current) runtime.lifecycle.deinit();
                runtime.lifecycle.init(settings);
            } while (refreshAgain);
        })().catch(error => {
            PVI.initOnMouseMoveEnd();
            console.error("[BAIM] Content initialization failed", error);
        }).finally(() => { pending = null; });
        return pending;
    }

    Object.assign(runtime.cfg, { refresh });
})();
