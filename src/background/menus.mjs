import { sendTabMessage } from "./tabs.mjs";

function createMenu(details) {
    return new Promise((resolve, reject) => {
        browser.menus.create(details, () => {
            const error = browser.runtime.lastError;
            if (error) reject(new Error(error.message));
            else resolve();
        });
    });
}

let ignoreEnabled;
export async function updateMenus(enabled) {
    if (ignoreEnabled === enabled) return;
    await browser.menus.remove("ignore-element").catch(() => {});
    if (enabled) {
        await createMenu({
            id: "ignore-element",
            title: browser.i18n.getMessage("IGNORE_ELEMENT"),
            contexts: ["page", "link", "image", "video", "audio", "editable"],
        });
    }
    ignoreEnabled = enabled;
}

export async function installMenus() {
    await browser.menus.remove("open-options").catch(() => {});
    await createMenu({
        id: "open-options",
        title: browser.i18n.getMessage("OPTIONS"),
        contexts: ["browser_action"],
    });
}

export function onMenuClick(info, tab) {
    if (info.menuItemId === "open-options") return browser.runtime.openOptionsPage();
    if (info.menuItemId === "ignore-element" && tab?.id !== undefined) {
        return sendTabMessage(tab.id, { cmd: "ignore_element" }, { frameId: info.frameId ?? 0 });
    }
}
