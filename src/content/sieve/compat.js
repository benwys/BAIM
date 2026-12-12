"use strict";
(() => {
    const runtime = BAIM.content;
    const markerPattern = /#([a-z0-9_]{1,48}_header)$/;
    const reported = new Set();
    let headerSettings;

    function setSieveHeaderSettings(settings) {
        // A hello response can arrive while a permission update is being broadcast.
        if (settings && (!headerSettings || settings.revision >= headerSettings.revision)) headerSettings = settings;
    }

    function withSieveMarker(value) {
        const candidate = value instanceof URL ? value.href : value;
        const marker = typeof candidate === "string" && markerPattern.exec(candidate)?.[1];
        if (!marker) return;
        const url = URL.parse(candidate, document.baseURI);
        if (!url || url.hash !== "#" + marker || (url.protocol !== "http:" && url.protocol !== "https:")) return;
        if (!headerSettings?.markers?.includes(marker)) {
            if (!reported.has(marker)) {
                reported.add(marker);
                runtime.messaging.send({ cmd: BAIM.lib.msg.SIEVE_HEADERS, marker });
            }
            return;
        }
        url.hash = `${marker}.${headerSettings.token}`;
        return url.href;
    }

    // Both native requests and the async sieve shim use this constructor's open.
    const xhr = globalThis.XMLHttpRequest.prototype;
    const nativeOpen = xhr.open;
    xhr.open = function (method, url, ...args) {
        const marked = withSieveMarker(url);
        return marked ? nativeOpen.call(this, method, marked, ...args) : Reflect.apply(nativeOpen, this, arguments);
    };

    // Only rule resolvers receive this fetch. Other BAIM features use native fetch.
    function sieveFetch(input, init) {
        // A Request already owns its body. Pass it through to Firefox as-is.
        return fetch(withSieveMarker(input) ?? input, init);
    }

    Object.assign(runtime, { setSieveHeaderSettings, sieveFetch });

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
