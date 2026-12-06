const storage = browser.storage.local;
const subscribers = new Set();
let pending = Promise.resolve();

export async function get(keys) {
    const values = await storage.get(keys);
    // The staged options page and existing profiles use JSON strings.
    if (values.schemaVersion === 1) return values;
    for (const [key, value] of Object.entries(values)) {
        if (typeof value !== "string") continue;
        try {
            values[key] = JSON.parse(value);
        } catch {
            // Direct writes from the options page can contain a plain string.
        }
    }
    return values;
}

export function patch(partial, { origin, replace = false, remove = [] } = {}) {
    const write = pending.then(async () => {
        const before = await get();
        const updates = typeof partial === "function" ? partial(before) : partial;
        const changes = {};
        for (const [key, value] of Object.entries(updates)) {
            if (JSON.stringify(value) !== JSON.stringify(before[key]) || remove.includes(key)) {
                changes[key] = value;
            }
        }
        const removed = (replace ? Object.keys(before) : remove)
            .filter(key => Object.hasOwn(before, key) && !Object.hasOwn(updates, key));
        const changed = [...Object.keys(changes), ...removed];
        if (!changed.length) return;

        const stored = before.schemaVersion === 1 ? changes : Object.fromEntries(
            Object.entries(changes).map(([key, value]) => [key, JSON.stringify(value)])
        );
        if (Object.keys(stored).length) await storage.set(stored);
        if (removed.length) await storage.remove(removed);
        const after = { ...before, ...changes };
        for (const key of removed) delete after[key];
        for (const subscriber of subscribers) subscriber({ changed, after, origin });
    });
    pending = write.catch(() => {});
    return write;
}

export function onChange(subscriber) {
    subscribers.add(subscriber);
    return () => subscribers.delete(subscriber);
}
