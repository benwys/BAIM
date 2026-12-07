"use strict";

(function (root) {
    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const options = baim.options && typeof baim.options === "object" ? baim.options : (baim.options = {});

    let initialized = false;

    function getShortcutInputs() {
        return Array.from(document.querySelectorAll('input[name^="keys_"]'));
    }

    function keyNameFromInput(input) {
        if (!input || typeof input.name !== "string" || !input.name.startsWith("keys_")) return "";
        return input.name.slice(5).replace(/-/g, "_");
    }

    function labelForInput(input) {
        if (!input) return "";
        if (input.id) {
            const label = document.querySelector(`label[for="${input.id}"]`);
            if (label) {
                const clone = label.cloneNode(true);
                clone.querySelectorAll("input").forEach(el => el.remove());
                const txt = clone.textContent.replace(/^[\s,/]+|[\s,:]+$/g, "").trim();
                if (txt) return txt;
            }
        }
        const parentLabel = input.closest("label");
        if (parentLabel) {
            const clone = parentLabel.cloneNode(true);
            clone.querySelectorAll("input").forEach(el => el.remove());
            const txt = clone.textContent.replace(/^[\s,/]+|[\s,:]+$/g, "").trim();
            if (txt) return txt;
        }
        const ariaLabel = input.getAttribute("aria-label");
        if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();
        return keyNameFromInput(input);
    }

    function hasModifier(combo) {
        return /^(?:Ctrl|Alt|Shift|Meta)\+/i.test(String(combo || ""));
    }

    function isNumpadAsNavEnabled() {
        const el = $("hz_numpadAsNav");
        return Boolean(el ? el.checked : cfg?.hz?.numpadAsNav);
    }

    function setWarning(message) {
        const el = $("shortcuts_warning");
        if (!el) return;
        el.textContent = String(message || "");
        el.style.display = message ? "block" : "none";
    }

    function refreshConflicts() {
        const inputs = getShortcutInputs();
        const byName = new Map();
        const albumBucket = {};
        const mediaBucket = {};

        for (const inp of inputs) {
            inp.classList.remove("shortcut-conflict");
            inp.removeAttribute("aria-invalid");
            const k = keyNameFromInput(inp);
            if (!k) continue;
            byName.set(k, inp);
            const val = (inp.value || "").trim();
            if (!val) continue;
            const ctx = inp.dataset.scContext || "popup";
            if (ctx === "album") {
                albumBucket[k] = val;
            } else if (ctx === "media") {
                mediaBucket[k] = val;
            } else {
                albumBucket[k] = val;
                mediaBucket[k] = val;
            }
        }

        const conflictsEl = $("shortcuts_conflicts");
        if (!BAIM.lib?.shortcuts || typeof BAIM.lib.shortcuts.conflicts !== "function") {
            if (conflictsEl) conflictsEl.style.display = "none";
            return [];
        }

        const seen = new Set();
        const pairs = [];
        for (const bucket of [albumBucket, mediaBucket]) {
            for (const pair of BAIM.lib.shortcuts.conflicts(bucket)) {
                const sig = pair[0] < pair[1] ? `${pair[0]}::${pair[1]}` : `${pair[1]}::${pair[0]}`;
                if (!seen.has(sig)) {
                    seen.add(sig);
                    pairs.push(pair);
                }
            }
        }
        if (!pairs.length) {
            if (conflictsEl) {
                conflictsEl.textContent = "";
                conflictsEl.style.display = "none";
            }
            return pairs;
        }

        const items = [];
        for (const [a, b] of pairs) {
            const inpA = byName.get(a);
            const inpB = byName.get(b);
            if (inpA) {
                inpA.classList.add("shortcut-conflict");
                inpA.setAttribute("aria-invalid", "true");
            }
            if (inpB) {
                inpB.classList.add("shortcut-conflict");
                inpB.setAttribute("aria-invalid", "true");
            }
            const combo = (inpA?.value || inpB?.value || "").trim();
            items.push(`${labelForInput(inpA) || a} / ${labelForInput(inpB) || b} (${combo})`);
        }

        if (conflictsEl) {
            conflictsEl.textContent = "";
            buildNodes(conflictsEl, [
                { tag: "strong", text: _("SC_CONFLICT_HEADING") },
                {
                    tag: "ul",
                    attrs: { class: "shortcuts_conflict_list" },
                    nodes: items.map(text => ({ tag: "li", text })),
                },
            ]);
            conflictsEl.style.display = "block";
        }
        return pairs;
    }

    function applyCombo(target, combo) {
        target.classList.remove("shortcut-reserved");
        setWarning("");

        if (combo === "") {
            target.value = "";
            if (typeof onValueChange === "function") onValueChange({ target });
            refreshConflicts();
            return true;
        }

        if (BAIM.lib?.shortcuts?.isReserved(combo)) {
            target.classList.add("shortcut-reserved");
            color_trans(target, "red");
            setWarning(_("SC_RESERVED_WARN", [combo]));
            return false;
        }

        if (target.dataset.requireModifier === "true" && !hasModifier(combo)) {
            target.classList.add("shortcut-reserved");
            color_trans(target, "red");
            setWarning(_("SC_MODIFIER_REQUIRED"));
            return false;
        }

        target.value = combo;
        if (typeof onValueChange === "function") onValueChange({ target });
        refreshConflicts();
        return true;
    }

    function handleCaptureEvent(e) {
        const target = e.target;
        if (!target || target.nodeName !== "INPUT" || !target.name?.startsWith("keys_")) return;

        if (e.type === "mousedown") {
            if (![1, 3, 4].includes(e.button)) return;
            e.preventDefault();
            e.stopPropagation();
            const combo = BAIM.lib.shortcuts.fromEvent(
                { button: e.button, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, metaKey: e.metaKey },
                { numpadAsNav: isNumpadAsNavEnabled() }
            );
            if (combo) applyCombo(target, combo);
            return;
        }

        if (e.repeat) return;

        // Allow Tab / Shift+Tab for keyboard accessibility navigation across inputs
        if (e.key === "Tab" && !e.ctrlKey && !e.altKey && !e.metaKey) {
            return;
        }

        // Plain Escape clears the focused shortcut (or blurs if already empty)
        if ((e.key === "Escape" || e.code === "Escape") && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey) {
            e.preventDefault();
            e.stopPropagation();
            if (!target.value) {
                target.blur();
                return;
            }
            applyCombo(target, "");
            return;
        }

        const combo = BAIM.lib.shortcuts.fromEvent(e, { numpadAsNav: isNumpadAsNavEnabled() });
        if (!combo) return;

        e.preventDefault();
        e.stopPropagation();
        applyCombo(target, combo);
    }

    function init() {
        if (initialized) return;
        const form = document.forms[0];
        if (!form) return;
        initialized = true;

        form.addEventListener("keydown", handleCaptureEvent, false);
        form.addEventListener("mousedown", handleCaptureEvent, false);
        form.addEventListener("input", function (e) {
            if (e.target && e.target.name?.startsWith("keys_")) {
                setWarning("");
                refreshConflicts();
            }
        }, false);
    }

    options.shortcutsUI = Object.freeze({
        init,
        refreshConflicts,
        applyCombo,
        setWarning,
    });
})(globalThis);
