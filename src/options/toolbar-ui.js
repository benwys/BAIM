"use strict";

(function (root) {
    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const options = baim.options && typeof baim.options === "object" ? baim.options : (baim.options = {});

    const DEFAULT_CORNER = "tr";
    const CORNER_PICKER_ENABLED = false;
    const CORNERS = Object.freeze([
        { id: "tl", labelKey: "TOOLBAR_CORNER_TL" },
        { id: "tr", labelKey: "TOOLBAR_CORNER_TR" },
        { id: "bl", labelKey: "TOOLBAR_CORNER_BL" },
        { id: "br", labelKey: "TOOLBAR_CORNER_BR" },
    ]);
    const CORNER_SET = new Set(CORNERS.map(c => c.id));
    const CORNER_RE = /^@(tl|tr|bl|br):/i;

    const BUTTON_DEFS = Object.freeze([
        { ch: "X", id: "x", sym: "≡", labelKey: "HIDE_TOOLBAR" },
        { ch: "+", id: "plus", sym: "+", labelKey: "TOOLBAR_ZOOM_IN" },
        { ch: "-", id: "minus", sym: "−", labelKey: "TOOLBAR_ZOOM_OUT" },
        { ch: "F", id: "f", sym: "⤢", labelKey: "TOOLBAR_FIT_CYCLE" },
        { ch: "H", id: "h", sym: "⇄", labelKey: "SC_FLIPH" },
        { ch: "V", id: "v", sym: "⇅", labelKey: "SC_FLIPV" },
        { ch: "L", id: "l", sym: "↺", labelKey: "SC_ROTL" },
        { ch: "R", id: "r", sym: "↻", labelKey: "ROTATE_RIGHT" },
        { ch: "?", id: "info", sym: "ℹ", labelKey: "TOOLBAR_INFO" },
        { ch: "U", id: "u", sym: "⟳", labelKey: "TOOLBAR_LOOP" },
        { ch: "K", id: "k", sym: "⧉", labelKey: "TOOLBAR_PIP" },
        { ch: "S", id: "s", sym: "S", labelKey: "SAVE" },
        { ch: "O", id: "o", sym: "O", labelKey: "OPEN_IN_NEW_TAB" },
        { ch: "C", id: "c", sym: "C", labelKey: "COPY_URL" },
        { ch: "T", id: "t", sym: "T", labelKey: "COPY_CAPTION" },
        { ch: "I", id: "i", sym: "I", labelKey: "COPY_IMG" },
        { ch: "G", id: "g", sym: "G", labelKey: "GALLERY" },
        { ch: "#", id: "hash", sym: "#", labelKey: "GOTO_SEARCH" },
        { ch: "B", id: "b", sym: "↗", labelKey: "SC_SENDTO" },
        { ch: "P", id: "p", sym: "P", labelKey: "PREFERENCES" },
        { ch: "Z", id: "z", sym: "✕", labelKey: "TOOLBAR_CLOSE" },
    ]);

    const CANONICAL_ORDER = BUTTON_DEFS.map(b => b.ch);
    const DEFAULT_BUTTONS = CANONICAL_ORDER.join("");
    const KNOWN_CHARS = new Set(CANONICAL_ORDER);

    let initialized = false;
    let syncing = false;

    function t(key) {
        if (typeof _ === "function") return _(key);
        return key;
    }

    function firstLine(text) {
        return String(text || "").split("\n")[0].trim();
    }

    function parseToolbarButtons(raw) {
        const str = typeof raw === "string" ? raw.trim() : "";
        const m = CORNER_RE.exec(str);
        const corner = m ? m[1].toLowerCase() : DEFAULT_CORNER;
        const body = (m ? str.slice(m[0].length) : str).toUpperCase();
        const letters = [];
        const seen = new Set();
        for (const ch of body) {
            if (!KNOWN_CHARS.has(ch) || seen.has(ch)) continue;
            seen.add(ch);
            letters.push(ch);
        }
        return { corner, letters };
    }

    function formatToolbarButtons(corner, letters) {
        const safeCorner = CORNER_SET.has(corner) ? corner : DEFAULT_CORNER;
        const seen = new Set();
        let body = "";
        for (const ch of letters || []) {
            const up = String(ch || "").toUpperCase();
            if (!KNOWN_CHARS.has(up) || seen.has(up)) continue;
            seen.add(up);
            body += up;
        }
        const prefix = (!CORNER_PICKER_ENABLED || safeCorner === DEFAULT_CORNER) ? "" : `@${safeCorner}:`;
        return prefix + body;
    }

    function insertLetterInOrder(currentLetters, ch) {
        const up = String(ch || "").toUpperCase();
        if (!KNOWN_CHARS.has(up) || currentLetters.includes(up)) return currentLetters.slice();
        const targetIdx = CANONICAL_ORDER.indexOf(up);
        const next = currentLetters.slice();
        for (let i = 0; i < next.length; i++) {
            if (CANONICAL_ORDER.indexOf(next[i]) > targetIdx) {
                next.splice(i, 0, up);
                return next;
            }
        }
        next.push(up);
        return next;
    }

    function getInput() {
        return $("hz_toolbarButtons");
    }

    function getRoot() {
        return $("toolbar_configurator");
    }

    function syncFromInput() {
        const rootEl = getRoot();
        const input = getInput();
        if (!rootEl || !input) return;

        syncing = true;
        try {
            const { corner, letters } = parseToolbarButtons(input.value);
            const displayCorner = CORNER_PICKER_ENABLED ? corner : DEFAULT_CORNER;
            const active = new Set(letters);
            for (const radio of rootEl.querySelectorAll('input[type="radio"][data-tb-corner]')) {
                radio.checked = radio.value === displayCorner;
            }
            for (const chk of rootEl.querySelectorAll('input[type="checkbox"][data-tb-letter]')) {
                chk.checked = active.has(chk.dataset.tbLetter);
            }
        } finally {
            syncing = false;
        }
    }

    function writeToInput(nextValue) {
        const input = getInput();
        if (!input) return;
        input.value = nextValue;
        if (typeof onValueChange === "function") {
            onValueChange({ target: input });
        }
        syncFromInput();
    }

    function buildUI(rootEl) {
        rootEl.textContent = "";

        const cornerNodes = CORNERS.map(c => {
            const radioAttrs = {
                type: "radio",
                id: `toolbar_corner_${c.id}`,
                name: "toolbarCornerPicker",
                value: c.id,
                "data-tb-corner": c.id,
            };
            if (!CORNER_PICKER_ENABLED) {
                radioAttrs.disabled = "";
            }
            return {
                tag: "label",
                attrs: {
                    class: CORNER_PICKER_ENABLED ? "tb_corner_opt" : "tb_corner_opt tb_corner_disabled",
                    "data-corner-opt": c.id,
                },
                nodes: [
                    { tag: "input", attrs: radioAttrs },
                    { tag: "span", text: t(c.labelKey) },
                ],
            };
        });

        const btnNodes = BUTTON_DEFS.map(def => {
            const chkId = `tb_btn_${def.id}`;
            return {
                tag: "div",
                attrs: { class: "tb_btn_item", "data-tb-item": def.ch },
                nodes: [
                    {
                        tag: "input",
                        attrs: {
                            type: "checkbox",
                            id: chkId,
                            "data-tb-letter": def.ch,
                        },
                    },
                    {
                        tag: "label",
                        attrs: { for: chkId, class: "checkbox", "aria-hidden": "true" },
                    },
                    {
                        tag: "label",
                        attrs: { for: chkId, class: "tb_btn_label" },
                        nodes: [
                            { tag: "kbd", attrs: { class: "tb_btn_sym", "aria-hidden": "true" }, text: def.sym },
                            { tag: "span", text: firstLine(t(def.labelKey)) },
                        ],
                    },
                ],
            };
        });

        buildNodes(rootEl, [
            {
                tag: "div",
                attrs: { class: "tb_cfg_header" },
                nodes: [
                    { tag: "span", attrs: { class: "tb_cfg_title" }, text: t("TOOLBAR_CFG_TITLE") },
                    {
                        tag: "button",
                        attrs: { type: "button", id: "toolbar_cfg_reset", class: "inline_btn" },
                        text: t("TOOLBAR_CFG_RESET"),
                    },
                ],
            },
            {
                tag: "fieldset",
                attrs: { id: "toolbar_corner_group", class: "tb_cfg_group" },
                nodes: [
                    { tag: "legend", text: t("TOOLBAR_CFG_CORNER") },
                    { tag: "div", attrs: { class: "tb_corner_grid" }, nodes: cornerNodes },
                    ...(CORNER_PICKER_ENABLED ? [] : [
                        { tag: "p", attrs: { class: "tb_corner_note" }, text: t("TOOLBAR_CFG_CORNER_PENDING") },
                    ]),
                ],
            },
            {
                tag: "fieldset",
                attrs: { class: "tb_cfg_group" },
                nodes: [
                    { tag: "legend", text: t("TOOLBAR_CFG_BUTTONS") },
                    { tag: "div", attrs: { id: "toolbar_btn_list", class: "tb_btn_grid" }, nodes: btnNodes },
                ],
            },
        ]);
    }

    function init() {
        if (initialized) return;
        const rootEl = getRoot();
        const input = getInput();
        if (!rootEl || !input) return;
        initialized = true;

        buildUI(rootEl);

        rootEl.addEventListener("change", function (e) {
            if (syncing) return;
            const target = e.target;
            if (!target) return;
            e.stopPropagation();

            const parsed = parseToolbarButtons(input.value);
            if (target.dataset?.tbCorner) {
                if (!CORNER_PICKER_ENABLED) {
                    syncFromInput();
                    return;
                }
                writeToInput(formatToolbarButtons(target.value, parsed.letters));
            } else if (target.dataset?.tbLetter) {
                const ch = target.dataset.tbLetter;
                const nextLetters = target.checked
                    ? insertLetterInOrder(parsed.letters, ch)
                    : parsed.letters.filter(c => c !== ch);
                writeToInput(formatToolbarButtons(parsed.corner, nextLetters));
            }
        });

        $("toolbar_cfg_reset")?.addEventListener("click", function () {
            writeToInput(DEFAULT_BUTTONS);
        });

        input.addEventListener("input", function () {
            if (!syncing) syncFromInput();
        });
        input.addEventListener("change", function () {
            if (!syncing) syncFromInput();
        });

        syncFromInput();
    }

    options.toolbarUI = Object.freeze({
        init,
        syncFromInput,
        parseToolbarButtons,
        formatToolbarButtons,
        CORNER_PICKER_ENABLED,
        DEFAULT_BUTTONS,
        BUTTON_DEFS,
    });
})(globalThis);
