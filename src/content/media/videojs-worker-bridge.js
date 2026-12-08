"use strict";

(() => {
    // This script runs before Video.js in Firefox's isolated content-script
    // world. These intrinsics are available there but absent on Window's Xray.
    for (const name of ["BigInt", "Number", "Symbol", "Infinity", "isNaN", "parseFloat"]) {
        window[name] ??= globalThis[name];
    }

    const installed = Symbol.for("BAIM.videojs.workerBridge");
    if (globalThis[installed]) return;
    const NativeWorker = globalThis.Worker;
    const setOnMessage = Object.getOwnPropertyDescriptor(NativeWorker.prototype, "onmessage").set;

    function copyMessageData(data, seen = new WeakMap()) {
        const isArray = Array.isArray(data);
        if (!isArray && Object.prototype.toString.call(data) !== "[object Object]") return data;
        if (seen.has(data)) return seen.get(data);

        // VHS mutates the message and ID3 metadata objects. Give it writable
        // objects in this realm while keeping transferred media buffers by reference.
        const copy = isArray ? new Array(data.length) : {};
        seen.set(data, copy);
        for (const [key, value] of Object.entries(data)) {
            Object.defineProperty(copy, key, {
                value: copyMessageData(value, seen),
                configurable: true,
                enumerable: true,
                writable: true,
            });
        }
        return copy;
    }

    function bridgeWorker(worker) {
        const callbacks = new WeakMap();
        const messages = new WeakMap();
        const addListener = worker.addEventListener;
        const removeListener = worker.removeEventListener;
        let onMessage = null;

        function wrap(listener) {
            if (!callbacks.has(listener)) {
                callbacks.set(listener, event => {
                    if (!messages.has(event)) messages.set(event, { data: copyMessageData(event.data) });
                    listener.call(worker, messages.get(event));
                });
            }
            return callbacks.get(listener);
        }

        Object.defineProperties(worker, {
            addEventListener: {
                configurable: true,
                value(type, listener, options) {
                    const callback = type === "message" && typeof listener === "function" ? wrap(listener) : listener;
                    return addListener.call(worker, type, callback, options);
                },
            },
            removeEventListener: {
                configurable: true,
                value(type, listener, options) {
                    const callback = type === "message" ? callbacks.get(listener) ?? listener : listener;
                    return removeListener.call(worker, type, callback, options);
                },
            },
            onmessage: {
                configurable: true,
                get: () => onMessage,
                set(listener) {
                    onMessage = typeof listener === "function" ? listener : null;
                    setOnMessage.call(worker, onMessage && wrap(onMessage));
                },
            },
        });
        return worker;
    }

    // VHS creates its classic transmuxing and decryption workers from blob
    // URLs. Only Worker instances made in this content-script world are affected.
    globalThis.Worker = new Proxy(NativeWorker, {
        construct(target, args, newTarget) {
            const worker = Reflect.construct(target, args, newTarget);
            return typeof args[0] === "string" && args[0].startsWith("blob:") ? bridgeWorker(worker) : worker;
        },
    });
    globalThis[installed] = true;
})();
