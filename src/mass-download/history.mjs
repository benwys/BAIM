// Keep download history separate from preference migration, replacement and export.
// Only the digest of the container and normalized file key reaches disk.
const LIMIT = 5000;
const STORE = "completed";

export function createHistory() {
    let opening;

    function database() {
        opening ??= new Promise((resolve, reject) => {
            const request = globalThis.indexedDB.open("baim-md-history", 1);
            request.onupgradeneeded = () => {
                request.result.createObjectStore(STORE).createIndex("time", "time");
            };
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
                const db = request.result;
                db.onversionchange = () => {
                    db.close();
                    opening = undefined;
                };
                db.onclose = () => { opening = undefined; };
                resolve(db);
            };
        });
        return opening;
    }

    async function lookup(fileKey, container = "firefox-default") {
        const input = new TextEncoder().encode(JSON.stringify([container, fileKey]));
        const key = await globalThis.crypto.subtle.digest("SHA-256", input);
        const db = await database();
        return new Promise((resolve, reject) => {
            const request = db.transaction(STORE).objectStore(STORE).getKey(key);
            request.onsuccess = () => resolve({ key, found: request.result !== undefined });
            request.onerror = () => reject(request.error);
        });
    }

    async function remember(key) {
        const db = await database();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, "readwrite");
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
            const store = tx.objectStore(STORE);
            store.put({ time: Date.now() }, key);
            const count = store.count();
            count.onsuccess = () => {
                if (count.result <= LIMIT) return;
                const oldest = store.index("time").openCursor();
                oldest.onsuccess = () => oldest.result.delete();
            };
        });
    }

    async function clear() {
        const db = await database();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, "readwrite");
            tx.oncomplete = () => resolve();
            tx.onabort = () => reject(tx.error);
            tx.objectStore(STORE).clear();
        });
    }

    return { lookup, remember, clear };
}
