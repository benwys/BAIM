"use strict";

(function (root) {
    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const options = baim.options && typeof baim.options === "object" ? baim.options : (baim.options = {});

    const MSG = baim.lib?.msg || {};
    const CMD_PREFS_GET = MSG.PREFS_GET || "prefs_get";
    const CMD_PREFS_PATCH = MSG.PREFS_PATCH || "prefs_patch";
    const CMD_PREFS_CHANGED = MSG.PREFS_CHANGED || "prefs_changed";

    function t(key) {
        try {
            if (typeof _ === "function") return _(key);
            return browser.i18n.getMessage(key) || key;
        } catch {
            return key;
        }
    }

    function parseExtensions(raw) {
        if (Array.isArray(raw)) {
            return parseExtensions(raw.join(","));
        }
        const parts = String(raw || "").split(/[\s,;]+/);
        const seen = new Set();
        const out = [];
        for (let i = 0; i < parts.length; i++) {
            const cleaned = parts[i].trim().replace(/^\.+/, "").toLowerCase();
            if (cleaned && !seen.has(cleaned)) {
                seen.add(cleaned);
                out.push(cleaned);
            }
        }
        return out;
    }

    function formatExtensions(list) {
        if (!Array.isArray(list)) return "";
        return list.filter(item => typeof item === "string" && item.trim()).join(", ");
    }

    function bytesToKb(bytes) {
        const n = typeof bytes === "number" ? bytes : Number(bytes);
        if (!Number.isFinite(n) || n <= 0) return 0;
        return Math.round(n / 1024);
    }

    function kbToBytes(kb) {
        const n = typeof kb === "number" ? kb : Number(kb);
        if (!Number.isFinite(n) || n <= 0) return 0;
        return Math.round(n * 1024);
    }

    function parseKeywords(raw) {
        if (Array.isArray(raw)) {
            return parseKeywords(raw.join("\n"));
        }
        const parts = String(raw || "").split(/[\r\n,]+/);
        const seen = new Set();
        const out = [];
        for (let i = 0; i < parts.length; i++) {
            const cleaned = parts[i].trim().toLowerCase();
            if (cleaned && !seen.has(cleaned)) {
                seen.add(cleaned);
                out.push(cleaned);
            }
        }
        return out;
    }

    function formatKeywords(list) {
        if (!Array.isArray(list)) return "";
        return list.filter(item => typeof item === "string" && item.trim()).join("\n");
    }

    function checkboxRow(id, labelKey, tipKey, defaultChecked) {
        const nodes = [];
        if (tipKey) {
            nodes.push({ tag: "div", attrs: { class: "tip", "data-lng": tipKey } });
        }
        const inputAttrs = { id, name: id, type: "checkbox" };
        if (defaultChecked) inputAttrs.checked = "";
        nodes.push(
            { tag: "label", attrs: { for: id, "data-lng": labelKey } },
            {
                tag: "span",
                nodes: [
                    { tag: "input", attrs: inputAttrs },
                    { tag: "label", attrs: { for: id, class: "checkbox", "aria-hidden": "true" } },
                ],
            }
        );
        return {
            tag: "div",
            attrs: { class: tipKey ? "prow tiptop" : "prow" },
            nodes,
        };
    }

    function numberRow(id, labelKey, tipKey, attrs) {
        return fieldRow(id, labelKey, tipKey, { tag: "input", attrs: { type: "number", ...attrs } });
    }

    function fieldRow(id, labelKey, tipKey, field) {
        const nodes = [];
        if (tipKey) {
            nodes.push({ tag: "div", attrs: { class: "tip", "data-lng": tipKey } });
        }
        nodes.push(
            { tag: "label", attrs: { for: id, "data-lng": labelKey } },
            {
                tag: "span",
                nodes: [
                    { ...field, attrs: { id, name: id, ...field.attrs } },
                ],
            }
        );
        return {
            tag: "div",
            attrs: { class: tipKey ? "prow tiptop" : "prow" },
            nodes,
        };
    }

    function buildFieldsNodes(isStandalone) {
        return [
            { tag: "h2", attrs: { class: "md_section_title", "data-lng": "MD_TITLE" } },
            { tag: "p", attrs: { class: "md_intro", "data-lng": "MD_INTRO" } },
            {
                tag: "div",
                attrs: { class: "prow md_enable_row" },
                nodes: [
                    { tag: "label", attrs: { for: "md_enabled", "data-lng": "MD_ENABLED" } },
                    {
                        tag: "span",
                        attrs: { class: "md_enable_ctrl" },
                        nodes: [
                            { tag: "span", attrs: { id: "md_status_pill", class: "md_status_pill", role: "status", "aria-live": "polite" } },
                            { tag: "input", attrs: { id: "md_enabled", name: "md_enabled", type: "checkbox" } },
                            { tag: "label", attrs: { for: "md_enabled", class: "checkbox", "aria-hidden": "true" } },
                        ],
                    },
                ],
            },
            {
                tag: "div",
                attrs: { id: "md_dependent_group", class: "md_dependent md_inactive" },
                nodes: [
                    { tag: "h3", attrs: { "data-lng": "MD_SECTION_GENERAL" } },
                    fieldRow("md_saveDir", "MD_SAVEDIR", "MD_SAVEDIR_TIP", {
                        tag: "input", attrs: { type: "text", value: "" },
                    }),
                    fieldRow("md_filename", "MD_FILENAME", "MD_FILENAME_TIP", {
                        tag: "input", attrs: { type: "text", value: "{name}.{ext}" },
                    }),
                    fieldRow("md_conflictAction", "MD_CONFLICT_ACTION", "", {
                        tag: "select",
                        nodes: [
                            { tag: "option", attrs: { value: "uniquify", selected: "", "data-lng": "MD_CONFLICT_UNIQUIFY" } },
                            { tag: "option", attrs: { value: "overwrite", "data-lng": "MD_CONFLICT_OVERWRITE" } },
                            { tag: "option", attrs: { value: "prompt", "data-lng": "MD_CONFLICT_PROMPT" } },
                        ],
                    }),
                    checkboxRow("md_crossSessionDedup", "MD_CROSS_SESSION_DEDUP", "MD_CROSS_SESSION_DEDUP_TIP", false),
                    fieldRow("md_albumMode", "MD_ALBUM_MODE", "MD_ALBUM_MODE_TIP", {
                        tag: "select",
                        nodes: [
                            { tag: "option", attrs: { value: "visible", selected: "", "data-lng": "MD_ALBUM_VISIBLE" } },
                            { tag: "option", attrs: { value: "current", "data-lng": "MD_ALBUM_CURRENT" } },
                            { tag: "option", attrs: { value: "all", "data-lng": "MD_ALBUM_ALL" } },
                        ],
                    }),
                    { tag: "h3", attrs: { "data-lng": "MD_SECTION_FILTERS" } },
                    numberRow("md_minImageSize", "MD_MIN_IMAGE_SIZE", "MD_MIN_IMAGE_SIZE_TIP", {
                        min: "0", max: "1048576", step: "1", value: "0",
                    }),
                    numberRow("md_minVideoSize", "MD_MIN_VIDEO_SIZE", "MD_MIN_VIDEO_SIZE_TIP", {
                        min: "0", max: "1048576", step: "1", value: "0",
                    }),
                    {
                        tag: "div",
                        attrs: { class: "prow tiptop" },
                        nodes: [
                            { tag: "div", attrs: { class: "tip", "data-lng": "MD_EXCLUDED_EXT_TIP" } },
                            { tag: "label", attrs: { for: "md_excludedExtensions", "data-lng": "MD_EXCLUDED_EXT" } },
                            {
                                tag: "span",
                                nodes: [
                                    {
                                        tag: "input",
                                        attrs: {
                                            id: "md_excludedExtensions",
                                            name: "md_excludedExtensions",
                                            type: "text",
                                            value: "",
                                            "data-lng": "MD_EXCLUDED_EXT_PH",
                                            "data-lngattr": "placeholder",
                                        },
                                    },
                                ],
                            },
                        ],
                    },
                    {
                        tag: "div",
                        attrs: { class: "prow tiptop wrap" },
                        nodes: [
                            { tag: "div", attrs: { class: "tip", "data-lng": "MD_EXCLUDED_KEYWORDS_TIP" } },
                            { tag: "label", attrs: { for: "md_excludedKeywords", "data-lng": "MD_EXCLUDED_KEYWORDS" } },
                            {
                                tag: "textarea",
                                attrs: {
                                    id: "md_excludedKeywords",
                                    name: "md_excludedKeywords",
                                    rows: "3",
                                    "data-lng": "MD_EXCLUDED_KEYWORDS_PH",
                                    "data-lngattr": "placeholder",
                                },
                            },
                        ],
                    },
                    checkboxRow("md_downloadOnUnknown", "MD_DOWNLOAD_UNKNOWN", "MD_DOWNLOAD_UNKNOWN_TIP", true),
                    { tag: "h3", attrs: { "data-lng": "MD_SECTION_QUEUE" } },
                    numberRow("md_concurrency", "MD_CONCURRENCY", "MD_CONCURRENCY_TIP", {
                        min: "1", max: "10", step: "1", value: "3",
                    }),
                    numberRow("md_delayMs", "MD_DELAY_MS", "MD_DELAY_MS_TIP", {
                        min: "0", max: "60000", step: "10", value: "0",
                    }),
                    checkboxRow("md_showProgressTab", "MD_SHOW_PROGRESS_TAB", "", true),
                    numberRow("md_maxProgressRecords", "MD_MAX_PROGRESS_RECORDS", "MD_MAX_PROGRESS_RECORDS_TIP", {
                        min: "10", max: "5000", step: "10", value: "500",
                    }),
                    {
                        tag: "p",
                        attrs: { class: "md_hotkey_note" },
                        nodes: [
                            { tag: "span", attrs: { "data-lng": "MD_HOTKEY_NOTE" } },
                            " ",
                            {
                                tag: "a",
                                attrs: {
                                    href: isStandalone ? "./options.html#tools" : "#tools",
                                    "data-lng": "SHORTCUTS",
                                },
                            },
                            " · ",
                            {
                                tag: "a",
                                attrs: {
                                    id: "md_open_progress_link",
                                    href: "./mass-download-progress.html",
                                    target: "_blank",
                                    rel: "noopener noreferrer",
                                    "data-lng": "MD_PROG_TITLE",
                                },
                            },
                        ],
                    },
                ],
            },
        ];
    }

    function updateEnabledState(rootEl) {
        const scope = rootEl || document;
        const enabledEl = scope.querySelector("#md_enabled");
        const group = scope.querySelector("#md_dependent_group");
        const pill = scope.querySelector("#md_status_pill");
        const isEnabled = Boolean(enabledEl && enabledEl.checked);
        if (group) {
            group.classList.toggle("md_inactive", !isEnabled);
        }
        if (pill) {
            pill.textContent = isEnabled ? t("MD_STATUS_ON") : t("MD_STATUS_OFF");
            pill.classList.toggle("is_enabled", isEnabled);
        }
    }

    function render(container, { standalone = false } = {}) {
        if (!container) return;
        container.textContent = "";
        buildNodes(container, buildFieldsNodes(standalone));
        const enabledEl = container.querySelector("#md_enabled");
        if (enabledEl) {
            enabledEl.addEventListener("change", function () {
                updateEnabledState(container);
            });
        }
        updateEnabledState(container);
    }

    function applyToDom(container, md) {
        if (!container || !md || typeof md !== "object") return;
        const setVal = (id, val) => {
            const el = container.querySelector("#" + id);
            if (!el) return;
            if (el.type === "checkbox") {
                el.checked = el.defChecked = Boolean(val);
            } else {
                el.value = el.defValue = val == null ? "" : String(val);
            }
        };
        setVal("md_enabled", md.enabled);
        setVal("md_saveDir", md.saveDir || "");
        setVal("md_filename", md.filename ?? "{name}.{ext}");
        setVal("md_conflictAction", md.conflictAction || "uniquify");
        setVal("md_crossSessionDedup", md.crossSessionDedup);
        setVal("md_albumMode", md.albumMode || "visible");
        setVal("md_minImageSize", bytesToKb(md.minImageSize));
        setVal("md_minVideoSize", bytesToKb(md.minVideoSize));
        setVal("md_excludedExtensions", formatExtensions(md.excludedExtensions));
        setVal("md_excludedKeywords", formatKeywords(md.excludedKeywords));
        setVal("md_downloadOnUnknown", md.downloadOnUnknown !== false);
        setVal("md_concurrency", md.concurrency ?? 3);
        setVal("md_delayMs", md.delayMs ?? 0);
        setVal("md_showProgressTab", md.showProgressTab !== false);
        setVal("md_maxProgressRecords", md.maxProgressRecords ?? 500);
        updateEnabledState(container);
    }

    function readFromDom(container) {
        const getEl = id => container.querySelector("#" + id);
        const readNum = (id, min, max, fallback) => {
            const el = getEl(id);
            let n = el ? parseFloat(el.value) : NaN;
            if (!Number.isFinite(n)) n = fallback;
            if (min !== undefined) n = Math.max(min, n);
            if (max !== undefined) n = Math.min(max, n);
            if (el) el.value = String(n);
            return n;
        };
        return {
            enabled: Boolean(getEl("md_enabled")?.checked),
            saveDir: String(getEl("md_saveDir")?.value || ""),
            filename: getEl("md_filename")?.value ?? "{name}.{ext}",
            conflictAction: getEl("md_conflictAction")?.value || "uniquify",
            crossSessionDedup: Boolean(getEl("md_crossSessionDedup")?.checked),
            albumMode: String(getEl("md_albumMode")?.value || "visible"),
            minImageSize: kbToBytes(readNum("md_minImageSize", 0, 1048576, 0)),
            minVideoSize: kbToBytes(readNum("md_minVideoSize", 0, 1048576, 0)),
            excludedExtensions: parseExtensions(getEl("md_excludedExtensions")?.value || ""),
            excludedKeywords: parseKeywords(getEl("md_excludedKeywords")?.value || ""),
            downloadOnUnknown: Boolean(getEl("md_downloadOnUnknown")?.checked),
            concurrency: Math.round(readNum("md_concurrency", 1, 10, 3)),
            delayMs: Math.round(readNum("md_delayMs", 0, 60000, 0)),
            showProgressTab: Boolean(getEl("md_showProgressTab")?.checked),
            maxProgressRecords: Math.round(readNum("md_maxProgressRecords", 10, 5000, 500)),
        };
    }

    function initOptionsTab(container) {
        if (!container) return;
        render(container, { standalone: false });
    }

    function localizeStandalone(rootNode) {
        const els = rootNode.querySelectorAll("[data-lng]");
        for (let i = 0; i < els.length; i++) {
            const el = els[i];
            const str = t(el.dataset.lng);
            const attrs = el.dataset.lngattr;
            if (attrs) {
                for (const name of attrs.split(",")) {
                    const trimmed = name.trim();
                    if (/^(title|placeholder|aria-label)$/i.test(trimmed)) {
                        el.setAttribute(trimmed, str);
                    }
                }
                el.removeAttribute("data-lngattr");
            } else {
                el.textContent = str;
            }
            el.removeAttribute("data-lng");
        }
    }

    function applyStandaloneLocale() {
        try {
            const i18n = typeof browser !== "undefined" ? browser.i18n : (typeof chrome !== "undefined" ? chrome.i18n : null);
            if (!i18n) return;
            if (typeof i18n.getUILanguage === "function") {
                const lang = i18n.getUILanguage();
                if (lang) document.documentElement.lang = lang;
            }
            if (typeof i18n.getMessage === "function") {
                const dir = i18n.getMessage("@@bidi_dir");
                document.documentElement.dir = dir === "rtl" ? "rtl" : "ltr";
            }
        } catch (err) {
            console.warn("[BAIM mass-download] Failed to apply document locale:", err);
        }
    }

    async function initStandalone() {
        const body = document.body;
        if (!body || body.dataset.mdStandalone !== "true") return;

        applyStandaloneLocale();
        const container = document.getElementById("md_form_body");
        const statusEl = document.getElementById("md_page_status");
        const errorEl = document.getElementById("md_page_error");
        const saveBtn = document.getElementById("save_button");
        const form = document.getElementById("md_standalone_form");

        render(container, { standalone: true });
        localizeStandalone(document);

        document.title = `${t("MD_TITLE")} — ${t("APP_NAME")}`;

        const setStatus = (msg, isError) => {
            if (errorEl) {
                errorEl.textContent = isError ? msg : "";
                errorEl.style.display = isError && msg ? "block" : "none";
            }
            if (statusEl) {
                statusEl.textContent = !isError ? msg : "";
                statusEl.style.display = !isError && msg ? "block" : "none";
            }
        };

        async function loadStandalone() {
            try {
                const res = await browser.runtime.sendMessage({ cmd: CMD_PREFS_GET, keys: ["md", "ui"] });
                if (res && !res.error) {
                    if (res.ui?.theme && baim.options?.theme?.apply) {
                        baim.options.theme.apply(res.ui.theme);
                    }
                    const defMd = baim.lib?.schema?.defaults?.().md || {};
                    applyToDom(container, Object.assign({}, defMd, res.md || {}));
                    saveBtn?.classList.remove("alert");
                }
            } catch (err) {
                console.error("[BAIM mass-download] Failed to load md prefs:", err);
                setStatus(err?.message || t("MD_SAVE_FAILED"), true);
            }
        }

        async function saveStandalone() {
            const md = readFromDom(container);
            try {
                const res = await browser.runtime.sendMessage({ cmd: CMD_PREFS_PATCH, patch: { md } });
                if (!res || res.error) {
                    throw new Error(res?.message || res?.error || t("MD_SAVE_FAILED"));
                }
                await loadStandalone();
                setStatus(t("MD_SAVE_DONE"), false);
                return true;
            } catch (err) {
                console.error("[BAIM mass-download] Failed to save md prefs:", err);
                setStatus(err?.message || t("MD_SAVE_FAILED"), true);
                return false;
            }
        }

        form?.addEventListener("change", function () {
            saveBtn?.classList.add("alert");
        });
        form?.addEventListener("input", function () {
            saveBtn?.classList.add("alert");
        });
        form?.addEventListener("submit", function (e) {
            e.preventDefault();
            saveStandalone();
        });

        document.addEventListener("keydown", function (e) {
            if (e.code === "KeyS" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                saveStandalone();
            }
        }, true);

        browser.runtime?.onMessage?.addListener(function (msg) {
            if (!msg || msg.cmd !== CMD_PREFS_CHANGED || !Array.isArray(msg.changed)) return;
            if (msg.changed.includes("ui") || msg.changed.includes("ui.theme") || msg.changed.includes("md")) {
                loadStandalone();
            }
        });

        await loadStandalone();
        body.style.display = "";
    }

    if (typeof document !== "undefined") {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", initStandalone, { once: true });
        } else {
            initStandalone();
        }
    }

    options.massDownload = Object.freeze({
        bytesToKb,
        kbToBytes,
        parseExtensions,
        formatExtensions,
        parseKeywords,
        formatKeywords,
        render,
        applyToDom,
        readFromDom,
        updateEnabledState,
        initOptionsTab,
    });
})(globalThis);
