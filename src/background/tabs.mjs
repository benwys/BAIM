const injectedFrames = new Map();

export async function sendTabMessage(tabId, message, options) {
    try {
        return await browser.tabs.sendMessage(tabId, message, options);
    } catch (error) {
        if (!/Receiving end does not exist|Invalid tab ID|No tab with id|message port closed/i.test(error.message)) {
            console.warn("[BAIM] Could not send message to tab", tabId, error);
        }
    }
}

export async function broadcast(message, tabs) {
    tabs ??= await browser.tabs.query({ url: "<all_urls>" });
    await Promise.all(tabs.map(tab => sendTabMessage(tab.id, message)));
}

export function injectVideojs(sender, frameToken) {
    const tabId = sender.tab.id;
    const frameId = sender.frameId ?? 0;
    const documentId = frameToken;
    let frames = injectedFrames.get(tabId);
    if (!frames) injectedFrames.set(tabId, frames = new Map());

    const current = frames.get(frameId);
    if (current?.documentId === documentId) return current.injection;

    const injection = (async () => {
        for (const file of ["/content/media/videojs-worker-bridge.js", "/lib/video.js", "/player/videojs-baim-adapter.js"]) {
            await browser.tabs.executeScript(tabId, { frameId, matchAboutBlank: true, file });
        }
        return { ok: true };
    })().catch(error => {
        if (frames.get(frameId)?.injection === injection) frames.delete(frameId);
        throw error;
    });
    frames.set(frameId, { documentId, injection });
    return injection;
}

export function forgetTab(tabId) {
    injectedFrames.delete(tabId);
}

export async function updateBadge(tabId, blocked) {
    await browser.browserAction.setBadgeText({ text: blocked ? "X" : "", tabId });
    if (blocked) {
        await browser.browserAction.setBadgeBackgroundColor({ color: "#ff8080", tabId });
        await browser.browserAction.setBadgeTextColor({ color: "#fff", tabId });
    }
}
