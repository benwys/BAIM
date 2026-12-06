class XMLHttpRequest {
    #xhr;
    #handlers = Object.create(null);
    #pending;
    #waitForSend = false;

    static UNSENT = 0;
    static OPENED = 1;
    static HEADERS_RECEIVED = 2;
    static LOADING = 3;
    static DONE = 4;

    constructor(options, NativeRequest = window.XMLHttpRequest) {
        this.#xhr = options === undefined ? new NativeRequest() : new NativeRequest(options);
    }

    static using(NativeRequest) {
        return class extends XMLHttpRequest {
            constructor(options) {
                super(options, NativeRequest);
            }
        };
    }

    get UNSENT() { return XMLHttpRequest.UNSENT; }
    get OPENED() { return XMLHttpRequest.OPENED; }
    get HEADERS_RECEIVED() { return XMLHttpRequest.HEADERS_RECEIVED; }
    get LOADING() { return XMLHttpRequest.LOADING; }
    get DONE() { return XMLHttpRequest.DONE; }

    open(method, url, async = true, user, password) {
        if (this.#pending) this.#xhr.abort();
        this.#waitForSend = !async;
        this.#xhr.open(method, url, true, user, password);
    }

    send(data) {
        if (!this.#waitForSend) return this.#xhr.send(data);
        if (this.#pending) {
            return Promise.reject(new DOMException("The request is already sending", "InvalidStateError"));
        }
        return this.#sendAndWait(data);
    }

    async #sendAndWait(data) {
        const pending = { callbacks: [], handled: new Set() };
        this.#pending = pending;
        const errorNames = { error: "NetworkError", abort: "AbortError", timeout: "TimeoutError" };
        let failure;
        await new Promise((resolve, reject) => {
            const captureFailure = event => { failure = event.type; };
            const cleanup = () => {
                for (const name of Object.keys(errorNames)) this.#xhr.removeEventListener(name, captureFailure);
                this.#xhr.removeEventListener("loadend", finish);
                if (this.#pending === pending) this.#pending = null;
            };
            const finish = () => {
                cleanup();
                resolve();
            };

            for (const name of Object.keys(errorNames)) this.#xhr.addEventListener(name, captureFailure);
            this.#xhr.addEventListener("loadend", finish);
            try {
                this.#xhr.send(data);
            } catch (error) {
                cleanup();
                reject(error);
            }
        });
        await Promise.all(pending.callbacks);
        if (failure && !pending.handled.has(failure)) {
            throw new DOMException(`The request ended with ${failure}`, errorNames[failure]);
        }
    }

    #setHandler(name, callback) {
        if (typeof callback !== "function") {
            delete this.#handlers[name];
            this.#xhr[`on${name}`] = null;
            return;
        }
        this.#handlers[name] = callback;
        this.#xhr[`on${name}`] = event => {
            const pending = this.#pending;
            if (!pending || name === "readystatechange") return callback.call(this, event);
            pending.handled.add(name);
            // Start the callback during the native event and preserve its result for send().
            let result;
            try {
                result = Promise.resolve(callback.call(this, event));
            } catch (error) {
                result = Promise.reject(error);
            }
            result.catch(() => {});
            pending.callbacks.push(result);
        };
    }

    set onload(callback) { this.#setHandler("load", callback); }
    get onload() { return this.#handlers.load ?? null; }
    set onerror(callback) { this.#setHandler("error", callback); }
    get onerror() { return this.#handlers.error ?? null; }
    set onloadend(callback) { this.#setHandler("loadend", callback); }
    get onloadend() { return this.#handlers.loadend ?? null; }
    set onabort(callback) { this.#setHandler("abort", callback); }
    get onabort() { return this.#handlers.abort ?? null; }
    set ontimeout(callback) { this.#setHandler("timeout", callback); }
    get ontimeout() { return this.#handlers.timeout ?? null; }
    set onreadystatechange(callback) { this.#setHandler("readystatechange", callback); }
    get onreadystatechange() { return this.#handlers.readystatechange ?? null; }

    setRequestHeader(name, value) { this.#xhr.setRequestHeader(name, value); }
    getResponseHeader(name) { return this.#xhr.getResponseHeader(name); }
    getAllResponseHeaders() { return this.#xhr.getAllResponseHeaders(); }
    overrideMimeType(mime) { this.#xhr.overrideMimeType(mime); }
    abort() { this.#xhr.abort(); }
    addEventListener(...args) { this.#xhr.addEventListener(...args); }
    removeEventListener(...args) { this.#xhr.removeEventListener(...args); }

    get upload() { return this.#xhr.upload; }
    set timeout(value) { this.#xhr.timeout = value; }
    get timeout() { return this.#xhr.timeout; }
    set withCredentials(value) { this.#xhr.withCredentials = value; }
    get withCredentials() { return this.#xhr.withCredentials; }
    set responseType(value) { this.#xhr.responseType = value; }
    get responseType() { return this.#xhr.responseType; }
    get responseURL() { return this.#xhr.responseURL; }
    get status() { return this.#xhr.status; }
    get statusText() { return this.#xhr.statusText; }
    get readyState() { return this.#xhr.readyState; }
    get response() { return this.#xhr.response; }
    get responseText() { return this.#xhr.responseText; }
    get responseXML() { return this.#xhr.responseXML; }
}

// Resolvers run in Firefox's isolated content sandbox. Use its private Array prototype.
(() => {
    const methods = {
        async mapAsync(callback, thisArg) {
            const length = this.length;
            const mapped = new Array(length);
            for (let i = 0; i < length; i++) {
                if (i in this) mapped[i] = await callback.call(thisArg, this[i], i, this);
            }
            return mapped;
        },
        async forEachAsync(callback, thisArg) {
            const length = this.length;
            for (let i = 0; i < length; i++) {
                if (i in this) await callback.call(thisArg, this[i], i, this);
            }
        },
        async filterAsync(callback, thisArg) {
            const length = this.length;
            const filtered = [];
            for (let i = 0; i < length; i++) {
                if (!(i in this)) continue;
                const value = this[i];
                if (await callback.call(thisArg, value, i, this)) filtered.push(value);
            }
            return filtered;
        },
        async someAsync(callback, thisArg) {
            const length = this.length;
            for (let i = 0; i < length; i++) {
                if (i in this && await callback.call(thisArg, this[i], i, this)) return true;
            }
            return false;
        },
        async everyAsync(callback, thisArg) {
            const length = this.length;
            for (let i = 0; i < length; i++) {
                if (i in this && !await callback.call(thisArg, this[i], i, this)) return false;
            }
            return true;
        },
        async findAsync(callback, thisArg) {
            const length = this.length;
            for (let i = 0; i < length; i++) {
                const value = this[i];
                if (await callback.call(thisArg, value, i, this)) return value;
            }
            return undefined;
        },
        async reduceAsync(callback, ...initial) {
            const length = this.length;
            let [result] = initial;
            let haveResult = initial.length > 0;
            for (let i = 0; i < length; i++) {
                if (!(i in this)) continue;
                result = haveResult ? await callback(result, this[i], i, this) : this[i];
                haveResult = true;
            }
            if (!haveResult) throw new TypeError("Reduce of empty array with no initial value");
            return result;
        },
        async flatMapAsync(callback, thisArg) {
            return (await this.mapAsync(callback, thisArg)).flat();
        },
    };
    for (const [name, value] of Object.entries(methods)) {
        if (!Object.hasOwn(Array.prototype, name)) {
            Object.defineProperty(Array.prototype, name, { value, writable: true, configurable: true });
        }
    }
})();
