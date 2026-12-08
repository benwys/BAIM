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

export async function updateBadge(tabId, blocked) {
    await browser.browserAction.setBadgeText({ text: blocked ? "X" : "", tabId });
    if (blocked) {
        await browser.browserAction.setBadgeBackgroundColor({ color: "#ff8080", tabId });
        await browser.browserAction.setBadgeTextColor({ color: "#fff", tabId });
    }
}
