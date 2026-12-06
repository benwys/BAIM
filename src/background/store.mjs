const storage = browser.storage.local;
const subscribers = new Set();
let pending = Promise.resolve();

export function get(keys) {
    return storage.get(keys);
}

export function patch(partial, { origin, replace = false } = {}) {
    const write = pending.then(async () => {
        const before = await get();
        const updates = typeof partial === "function" ? partial(before) : partial;
        const changes = {};
        for (const [key, value] of Object.entries(updates)) {
            if (JSON.stringify(value) !== JSON.stringify(before[key])) changes[key] = value;
        }
        const removed = replace ? Object.keys(before).filter(key => !Object.hasOwn(updates, key)) : [];
        const changed = [...Object.keys(changes), ...removed];
        if (changed.length) {
            if (Object.keys(changes).length) await storage.set(changes);
            if (removed.length) await storage.remove(removed);
        }
        const after = { ...before, ...changes };
        for (const key of removed) delete after[key];
        if (changed.length || origin === "replace") {
            for (const subscriber of subscribers) subscriber({ changed, after, origin });
        }
        return after;
    });
    pending = write.catch(() => {});
    return write;
}

export function onChange(subscriber) {
    subscribers.add(subscriber);
    return () => subscribers.delete(subscriber);
}
