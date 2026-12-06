import { sendTabMessage } from "./tabs.mjs";

let ignoreEnabled;
export async function updateMenus(enabled) {
    if (ignoreEnabled === enabled) return;
    if (enabled) {
        await browser.menus.remove("ignore-element").catch(() => {});
        await new Promise((resolve, reject) => {
            browser.menus.create({
                id: "ignore-element",
                title: browser.i18n.getMessage("IGNORE_ELEMENT"),
                contexts: ["page", "link", "image", "video", "audio", "editable"],
            }, () => {
                const error = browser.runtime.lastError;
                if (error) reject(new Error(error.message));
                else resolve();
            });
        });
    } else {
        await browser.menus.remove("ignore-element").catch(() => {});
    }
    ignoreEnabled = enabled;
}

export function installMenus() {
    chrome.menus.create({
        id: "open-options",
        title: browser.i18n.getMessage("OPTIONS"),
        contexts: ["browser_action"],
    }, () => {
        const error = chrome.runtime.lastError;
        if (error && !/duplicate/i.test(error.message)) console.error("[BAIM] Could not create options menu", error);
    });
}

export function onMenuClick(info, tab) {
    if (info.menuItemId === "open-options") return browser.runtime.openOptionsPage();
    if (info.menuItemId === "ignore-element" && tab?.id !== undefined) {
        return sendTabMessage(tab.id, { cmd: "ignore_element" }, { frameId: info.frameId ?? 0 });
    }
}
