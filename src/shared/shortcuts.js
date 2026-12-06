"use strict";

(function (root) {
    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const lib = baim.lib && typeof baim.lib === "object" ? baim.lib : (baim.lib = {});

    const MODIFIER_KEYS = new Set([
        "Control", "Shift", "Alt", "Meta", "OS", "AltGraph",
        "CapsLock", "NumLock", "ScrollLock",
    ]);

    const MODIFIER_CODES = new Set([
        "ControlLeft", "ControlRight",
        "ShiftLeft", "ShiftRight",
        "AltLeft", "AltRight",
        "MetaLeft", "MetaRight",
        "OSLeft", "OSRight",
    ]);

    const NUMPAD_DIGIT_MAP = Object.freeze({
        Numpad0: "0",
        Numpad1: "1",
        Numpad2: "2",
        Numpad3: "3",
        Numpad4: "4",
        Numpad5: "5",
        Numpad6: "6",
        Numpad7: "7",
        Numpad8: "8",
        Numpad9: "9",
        NumpadDecimal: ".",
        NumpadAdd: "+",
        NumpadSubtract: "-",
        NumpadMultiply: "*",
        NumpadDivide: "/",
        NumpadEnter: "Enter",
    });

    const NUMPAD_NAV_MAP = Object.freeze({
        Numpad0: "Insert",
        Numpad1: "End",
        Numpad2: "ArrowDown",
        Numpad3: "PageDown",
        Numpad4: "ArrowLeft",
        Numpad5: "Clear",
        Numpad6: "ArrowRight",
        Numpad7: "Home",
        Numpad8: "ArrowUp",
        Numpad9: "PageUp",
        NumpadDecimal: "Delete",
        NumpadAdd: "+",
        NumpadSubtract: "-",
        NumpadMultiply: "*",
        NumpadDivide: "/",
        NumpadEnter: "Enter",
    });

    const CODE_TO_KEY = Object.freeze({
        Space: "Space",
        Enter: "Enter",
        Escape: "Escape",
        Tab: "Tab",
        Backspace: "Backspace",
        Delete: "Delete",
        Insert: "Insert",
        Home: "Home",
        End: "End",
        PageUp: "PageUp",
        PageDown: "PageDown",
        ArrowUp: "ArrowUp",
        ArrowDown: "ArrowDown",
        ArrowLeft: "ArrowLeft",
        ArrowRight: "ArrowRight",
        Minus: "-",
        Equal: "=",
        BracketLeft: "[",
        BracketRight: "]",
        Backslash: "\\",
        IntlBackslash: "\\",
        Semicolon: ";",
        Quote: "'",
        Backquote: "`",
        Comma: ",",
        Period: ".",
        Slash: "/",
    });

    const NAMED_KEY_ALIASES = Object.freeze({
        " ": "Space",
        space: "Space",
        spacebar: "Space",
        esc: "Escape",
        escape: "Escape",
        enter: "Enter",
        return: "Enter",
        tab: "Tab",
        bs: "Backspace",
        backspace: "Backspace",
        del: "Delete",
        delete: "Delete",
        ins: "Insert",
        insert: "Insert",
        home: "Home",
        end: "End",
        pgup: "PageUp",
        pageup: "PageUp",
        pgdn: "PageDown",
        pagedown: "PageDown",
        up: "ArrowUp",
        arrowup: "ArrowUp",
        down: "ArrowDown",
        arrowdown: "ArrowDown",
        left: "ArrowLeft",
        arrowleft: "ArrowLeft",
        right: "ArrowRight",
        arrowright: "ArrowRight",
        clear: "Clear",
        minus: "-",
        equal: "=",
        "equal(add)": "+",
        plus: "+",
    });

    const RESERVED_COMBOS = new Set([
        "Ctrl+Q",
        "Ctrl+Shift+Q",
        "Ctrl+W",
        "Ctrl+Shift+W",
        "Ctrl+T",
        "Ctrl+Shift+T",
        "Ctrl+N",
        "Ctrl+Shift+N",
        "Ctrl+Shift+P",
        "Ctrl+L",
        "Ctrl+R",
        "Ctrl+Shift+R",
        "Ctrl+Tab",
        "Ctrl+Shift+Tab",
        "Ctrl+F4",
        "Alt+F4",
        "Meta+Q",
        "Meta+W",
        "Meta+T",
        "Meta+N",
    ]);

    function canonicalizeKeyName(rawKey) {
        if (typeof rawKey !== "string" || !rawKey) return null;
        if (rawKey === " ") return "Space";

        const trimmed = rawKey.trim();
        if (!trimmed) return null;

        if (/^[a-zA-Z]$/.test(trimmed)) {
            return trimmed.toUpperCase();
        }
        if (/^[0-9]$/.test(trimmed)) {
            return trimmed;
        }
        if (/^[fF]([1-9]|1\d|2[0-4])$/.test(trimmed)) {
            return "F" + trimmed.slice(1);
        }
        if (/^[mM][134]$/.test(trimmed)) {
            return "M" + trimmed.slice(1);
        }
        const lower = trimmed.toLowerCase();
        if (Object.prototype.hasOwnProperty.call(NAMED_KEY_ALIASES, lower)) {
            return NAMED_KEY_ALIASES[lower];
        }
        if (/^[\x21-\x2f\x3a-\x40\x5b-\x60\x7b-\x7e]$/.test(trimmed)) {
            return trimmed;
        }
        return null;
    }

    function keyFromCode(code, numpadAsNav) {
        if (typeof code !== "string" || !code) return null;
        if (MODIFIER_CODES.has(code)) return null;

        const numMap = numpadAsNav ? NUMPAD_NAV_MAP : NUMPAD_DIGIT_MAP;
        if (Object.prototype.hasOwnProperty.call(numMap, code)) {
            return numMap[code];
        }
        if (/^Key([A-Z])$/.test(code)) {
            return code.slice(3);
        }
        if (/^Digit([0-9])$/.test(code)) {
            return code.slice(5);
        }
        if (/^F([1-9]|1\d|2[0-4])$/.test(code)) {
            return code;
        }
        if (Object.prototype.hasOwnProperty.call(CODE_TO_KEY, code)) {
            return CODE_TO_KEY[code];
        }
        return null;
    }

    function formatCombo(mods, key) {
        const parts = [];
        if (mods.ctrl) parts.push("Ctrl");
        if (mods.alt) parts.push("Alt");
        if (mods.shift) parts.push("Shift");
        if (mods.meta) parts.push("Meta");
        parts.push(key);
        return parts.join("+");
    }

    function fromEvent(ev, opts) {
        if (!ev || typeof ev !== "object") return null;
        const numpadAsNav = Boolean(opts && opts.numpadAsNav);

        const mods = {
            ctrl: Boolean(ev.ctrlKey),
            alt: Boolean(ev.altKey),
            shift: Boolean(ev.shiftKey),
            meta: Boolean(ev.metaKey),
        };

        if (typeof ev.button === "number" && ev.key === undefined && ev.code === undefined) {
            if (ev.button === 1 || ev.button === 3 || ev.button === 4) {
                return formatCombo(mods, "M" + ev.button);
            }
            return null;
        }

        const key = typeof ev.key === "string" ? ev.key : "";
        const code = typeof ev.code === "string" ? ev.code : "";

        if (MODIFIER_KEYS.has(key) || MODIFIER_CODES.has(code)) {
            return null;
        }

        let baseKey = null;

        if (code && code.startsWith("Numpad")) {
            baseKey = keyFromCode(code, numpadAsNav);
        }

        if (!baseKey && key) {
            baseKey = canonicalizeKeyName(key);
        }

        if (!baseKey && code) {
            baseKey = keyFromCode(code, numpadAsNav);
        }

        if (!baseKey) return null;
        return formatCombo(mods, baseKey);
    }

    function normalizeCombo(combo) {
        if (typeof combo !== "string") return null;
        if (combo === " ") return "Space";
        const trimmed = combo.trim();
        if (!trimmed) return null;

        const mods = { ctrl: false, alt: false, shift: false, meta: false };
        let rest = trimmed;

        while (true) {
            const match = /^(ctrl|control|alt|shift|meta|cmd|command|os|win)\s*\+\s*(.+)$/i.exec(rest);
            if (!match) break;
            const mod = match[1].toLowerCase();
            if (mod === "ctrl" || mod === "control") mods.ctrl = true;
            else if (mod === "alt") mods.alt = true;
            else if (mod === "shift") mods.shift = true;
            else mods.meta = true;
            rest = match[2];
        }

        const baseKey = canonicalizeKeyName(rest);
        if (!baseKey) return null;
        return formatCombo(mods, baseKey);
    }

    function matches(combo, binding) {
        const a = normalizeCombo(combo);
        const b = normalizeCombo(binding);
        return a !== null && b !== null && a === b;
    }

    function conflicts(bindings) {
        if (!bindings || typeof bindings !== "object") return [];
        const byCombo = new Map();
        const names = Object.keys(bindings);
        for (let i = 0; i < names.length; i++) {
            const name = names[i];
            const normalized = normalizeCombo(bindings[name]);
            if (!normalized) continue;
            let group = byCombo.get(normalized);
            if (!group) {
                group = [];
                byCombo.set(normalized, group);
            }
            group.push(name);
        }

        const pairs = [];
        for (const [combo, group] of byCombo) {
            // The default arrows select album navigation or seeking based on the current media.
            const sharedArrow = combo === "ArrowLeft" ? ["albumPrev", "videoSeekBack"]
                : combo === "ArrowRight" ? ["albumNext", "videoSeekForward"] : [];
            for (let i = 0; i < group.length; i++) {
                for (let j = i + 1; j < group.length; j++) {
                    if (sharedArrow.includes(group[i]) && sharedArrow.includes(group[j])) continue;
                    pairs.push([group[i], group[j]]);
                }
            }
        }
        return pairs;
    }

    function isReserved(combo) {
        const normalized = normalizeCombo(combo);
        return normalized !== null && RESERVED_COMBOS.has(normalized);
    }

    lib.shortcuts = Object.freeze({
        fromEvent,
        matches,
        conflicts,
        isReserved,
    });
})(globalThis);
