"use strict";
(() => {
    const runtime = BAIM.content;

    Object.defineProperties(globalThis, {
        cfg: { get: () => runtime.cfg.current },
        app: { get: () => runtime.cfg.app },
        platform: { value: "firefox" },
        catchEvent: { value: {} },
        Port: { value: Object.freeze({
            send(message) {
                if (message?.cmd === "open") return runtime.messaging.send(message);
                console.warn("[BAIM sieve] unsupported Port command", message?.cmd);
                return Promise.resolve({ error: "unsupported" });
            },
            listen() {
                console.warn("[BAIM sieve] unsupported Port.listen");
            },
        }) },
    });
})();
