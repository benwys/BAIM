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
            let settings;
            do {
                refreshAgain = false;
                [settings] = await Promise.all([
                    runtime.messaging.send({ cmd: "hello" }),
                    runtime.create.prepareStyles(),
                ]);
                if (settings.error) throw new Error(settings.message || settings.error);
            } while (refreshAgain);
            const current = runtime.cfg.current;
            const retry = current && settings.sieveRev !== current.sieveRev
                ? runtime.resolve.capturePendingHover() : null;
            if (current) runtime.lifecycle.deinit();
            runtime.lifecycle.init(settings);
            if (retry) runtime.resolve.retryHover(retry);
        })().catch(error => {
            PVI.initOnMouseMoveEnd();
            console.error("[BAIM] Content initialization failed", error);
        }).finally(() => { pending = null; });
        return pending;
    }

    function refreshSieve(revision) {
        if (runtime.cfg.current?.sieveRev !== revision) return pending;
        return refresh();
    }

    Object.assign(runtime.cfg, { refresh, refreshSieve });
})();
