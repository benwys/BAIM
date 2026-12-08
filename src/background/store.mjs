const storage = browser.storage.local;
const subscribers = new Set();
export const preferenceGroups = Object.freeze(["hz", "keys", "tls", "sieveUpdate", "sieveMeta", "ui", "onboarding", "md"]);
let pending = Promise.resolve();
let snapshot;
let loading;

function freezeSnapshot(value) {
    if (value && typeof value === "object" && !Object.isFrozen(value) && !ArrayBuffer.isView(value)) {
        Object.freeze(value);
        for (const child of Object.values(value)) freezeSnapshot(child);
    }
    return value;
}

async function readSnapshot() {
    if (snapshot) return snapshot;
    loading ??= storage.get().then(values => {
        snapshot = freezeSnapshot(values);
        return snapshot;
    }).finally(() => { loading = undefined; });
    return loading;
}

export async function get(keys) {
    const values = await readSnapshot();
    if (keys == null) return structuredClone(values);
    if (typeof keys === "string" || Array.isArray(keys)) {
        return structuredClone(Object.fromEntries([].concat(keys)
            .filter(key => Object.hasOwn(values, key)).map(key => [key, values[key]])));
    }
    return structuredClone(Object.fromEntries(Object.entries(keys)
        .map(([key, fallback]) => [key, Object.hasOwn(values, key) ? values[key] : fallback])));
}

async function removeReplacedKeys(before, written, removed) {
    try {
        await storage.remove(removed);
    } catch (error) {
        // Replace may have written new values before removing legacy keys.
        try {
            const restored = Object.fromEntries([...written, ...removed]
                .filter(key => Object.hasOwn(before, key)).map(key => [key, before[key]]));
            const added = written.filter(key => !Object.hasOwn(before, key));
            if (Object.keys(restored).length) await storage.set(restored);
            if (added.length) await storage.remove(added);
        } catch (rollbackError) {
            snapshot = undefined;
            console.error("[BAIM prefs] Could not restore settings after a failed replace", rollbackError);
        }
        throw error;
    }
}

export function patch(partial, { origin, replace = false } = {}) {
    const write = pending.then(async () => {
        const before = await readSnapshot();
        const isUpdater = typeof partial === "function";
        const updates = isUpdater ? await partial(before) : partial;
        const entries = [];
        for (const [key, value] of Object.entries(updates)) {
            const merge = !replace && !isUpdater && preferenceGroups.includes(key) && value &&
                typeof value === "object" && !Array.isArray(value);
            const next = merge ? { ...before[key], ...value } : value;
            if (next !== before[key] && JSON.stringify(next) !== JSON.stringify(before[key])) {
                entries.push([key, freezeSnapshot(structuredClone(next))]);
            }
        }
        const changes = Object.fromEntries(entries);
        const written = entries.map(([key]) => key);
        const removed = replace ? Object.keys(before).filter(key => !Object.hasOwn(updates, key)) : [];
        const changed = [...written, ...removed];
        if (written.length) await storage.set(changes);
        if (removed.length) await removeReplacedKeys(before, written, removed);
        if (changed.length) {
            const after = { ...before, ...changes };
            for (const key of removed) delete after[key];
            snapshot = Object.freeze(after);
        }
        if (changed.length || origin === "replace") {
            for (const subscriber of subscribers) subscriber({ changed, after: snapshot, origin });
        }
        return snapshot;
    });
    pending = write.catch(() => {});
    return write;
}

export function onChange(subscriber) {
    subscribers.add(subscriber);
    return () => subscribers.delete(subscriber);
}
