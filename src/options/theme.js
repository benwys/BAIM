"use strict";

(function (root) {
    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const options = baim.options && typeof baim.options === "object" ? baim.options : (baim.options = {});

    const VALID_THEMES = new Set(["system", "light", "dark"]);
    const mediaQuery = typeof root.matchMedia === "function"
        ? root.matchMedia("(prefers-color-scheme: dark)")
        : null;

    let currentMode = "system";

    function normalizeTheme(value) {
        return VALID_THEMES.has(value) ? value : "system";
    }

    function resolveTheme(mode) {
        if (mode === "light" || mode === "dark") return mode;
        return mediaQuery && mediaQuery.matches ? "dark" : "light";
    }

    function apply(value) {
        currentMode = normalizeTheme(value);
        const docEl = document.documentElement;
        if (!docEl) return resolveTheme(currentMode);

        if (currentMode === "light" || currentMode === "dark") {
            docEl.dataset.theme = currentMode;
        } else {
            delete docEl.dataset.theme;
        }

        const resolved = resolveTheme(currentMode);
        docEl.dataset.resolvedTheme = resolved;
        return resolved;
    }

    function getMode() {
        return currentMode;
    }

    function getResolved() {
        return resolveTheme(currentMode);
    }

    if (mediaQuery && typeof mediaQuery.addEventListener === "function") {
        mediaQuery.addEventListener("change", function () {
            if (currentMode === "system") {
                apply("system");
            }
        });
    }

    apply("system");

    options.theme = Object.freeze({
        apply,
        getMode,
        getResolved,
        normalizeTheme,
    });
})(globalThis);
