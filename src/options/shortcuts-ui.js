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

    function defaultForKey(keyName, input) {
        const defKeys = BAIM.lib?.schema?.defaults?.()?.keys;
        if (defKeys && Object.prototype.hasOwnProperty.call(defKeys, keyName)) {
            return String(defKeys[keyName] ?? "");
        }
        return String(input?.defaultValue ?? "");
    }

    function labelForInput(input) {
        if (!input) return "";
        if (input.id) {
            const label = document.querySelector(`label[for="${input.id}"]`);
            if (label) {
                const clone = label.cloneNode(true);
                clone.querySelectorAll("input, .shortcut_btn").forEach(el => el.remove());
                const txt = clone.textContent.replace(/^[\s,/]+|[\s,:]+$/g, "").trim();
                if (txt) return txt;
            }
        }
        const parentLabel = input.closest("label");
        if (parentLabel) {
            const clone = parentLabel.cloneNode(true);
            clone.querySelectorAll("input, .shortcut_btn").forEach(el => el.remove());
            const txt = clone.textContent.replace(/^[\s,/]+|[\s,:]+$/g, "").trim();
            if (txt) return txt;
        }
        const ariaLabel = input.getAttribute("aria-label");
        if (ariaLabel && ariaLabel.trim()) return ariaLabel.trim();
        return keyNameFromInput(input);
    }

    function syncActionButtons(targetInputs) {
        const inputs = targetInputs ? [targetInputs] : getShortcutInputs();
        for (const inp of inputs) {
            if (!inp || !inp.id) continue;
            const field = inp.closest(".shortcut_field");
            if (!field) continue;
            const k = keyNameFromInput(inp);
            const cur = (inp.value || "").trim();
            const def = defaultForKey(k, inp);
            const clearBtn = field.querySelector('button[data-shortcut-action="clear"]');
            const resetBtn = field.querySelector('button[data-shortcut-action="reset"]');
            if (clearBtn) clearBtn.disabled = cur === "";
            if (resetBtn) resetBtn.disabled = cur === def;
        }
    }

    function mountPerKeyButtons() {
        for (const inp of getShortcutInputs()) {
            if (!inp.id || inp.closest(".shortcut_field")) continue;
            const label = labelForInput(inp);
            const clearLabel = _("SC_CLEAR_KEY", [label]);
            const resetLabel = _("SC_RESET_KEY", [label]);

            const field = document.createElement("span");
            field.className = "shortcut_field";

            const parentLabel = inp.closest("label");
            if (parentLabel && parentLabel.parentNode) {
                parentLabel.parentNode.insertBefore(field, parentLabel);
            } else if (inp.parentNode) {
                inp.parentNode.insertBefore(field, inp);
            }
            field.appendChild(inp);

            buildNodes(field, [
                {
                    tag: "button",
                    attrs: {
                        type: "button",
                        class: "shortcut_btn shortcut_clear",
                        "data-shortcut-action": "clear",
                        "data-shortcut-target": inp.id,
                        title: clearLabel,
                        "aria-label": clearLabel,
                    },
                    text: "×",
                },
                {
                    tag: "button",
                    attrs: {
                        type: "button",
                        class: "shortcut_btn shortcut_reset",
                        "data-shortcut-action": "reset",
                        "data-shortcut-target": inp.id,
                        title: resetLabel,
                        "aria-label": resetLabel,
                    },
                    text: "↺",
                },
            ]);
        }
        syncActionButtons();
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
            syncActionButtons(target);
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
        syncActionButtons(target);
        return true;
    }

    async function resetAllShortcuts() {
        const btn = $("shortcuts_reset_all");
        const schemaDefs = BAIM.lib?.schema?.defaults?.();
        const defaultKeys = Object.assign({}, schemaDefs?.keys || {});
        defaultKeys.hz_open = "";

        const res = await patchPrefs({ keys: defaultKeys });
        if (!res.ok) {
            showOptionsError(res.message || res.error || _("RESET_FAILED"));
            console.error("[BAIM options] Reset shortcuts failed:", res.error);
            if (btn) color_trans(btn, "red");
            return false;
        }

        clearOptionsError();
        await readPrefs(["keys"]);
        const nextKeys = cfg.keys || defaultKeys;
        for (const inp of getShortcutInputs()) {
            const k = keyNameFromInput(inp);
            const val = Object.prototype.hasOwnProperty.call(nextKeys, k) ? String(nextKeys[k] ?? "") : "";
            inp.value = inp.defValue = val;
            inp.classList.remove("shortcut-reserved", "shortcut-conflict");
            inp.removeAttribute("aria-invalid");
            delete input_changes[inp.id];
            delete input_changes[inp.name];
        }
        if (typeof updateFzExtraKeys === "function") updateFzExtraKeys();
        if (typeof syncDirtyIndicator === "function") {
            syncDirtyIndicator();
        } else {
            $("save_button")?.classList.toggle("alert", !!Object.keys(input_changes).length);
        }
        setWarning("");
        refreshConflicts();
        syncActionButtons();
        if (btn) color_trans(btn, "green");
        showOptionsNotice(_("SC_RESET_ALL_DONE"));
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

        const combo = BAIM.lib.shortcuts.fromEvent(e, { numpadAsNav: isNumpadAsNavEnabled() });
        if (!combo) return;

        e.preventDefault();
        e.stopPropagation();
        applyCombo(target, combo);
    }

    function handleActionClick(e) {
        const btn = e.target.closest("button[data-shortcut-action]");
        if (!btn) return;
        e.preventDefault();
        e.stopPropagation();
        const targetId = btn.dataset.shortcutTarget;
        const target = targetId ? $(targetId) : null;
        if (!target) return;
        const action = btn.dataset.shortcutAction;
        if (action === "clear") {
            applyCombo(target, "");
        } else if (action === "reset") {
            const def = defaultForKey(keyNameFromInput(target), target);
            applyCombo(target, def);
        }
        if (btn.disabled) {
            target.focus();
        }
    }

    function init() {
        if (initialized) return;
        const form = document.forms[0];
        if (!form) return;
        initialized = true;

        mountPerKeyButtons();

        form.addEventListener("keydown", handleCaptureEvent, false);
        form.addEventListener("mousedown", handleCaptureEvent, false);
        form.addEventListener("click", handleActionClick, false);
        form.addEventListener("input", function (e) {
            if (e.target && e.target.name?.startsWith("keys_")) {
                setWarning("");
                refreshConflicts();
                syncActionButtons(e.target);
            }
        }, false);

        $("shortcuts_reset_all")?.addEventListener("click", function () {
            resetAllShortcuts().catch(err => {
                console.error("[BAIM options] Reset shortcuts error:", err);
                showOptionsError(_("RESET_FAILED"));
            });
        });
    }

    options.shortcutsUI = Object.freeze({
        init,
        refreshConflicts,
        syncActionButtons,
        applyCombo,
        resetAllShortcuts,
        setWarning,
    });
})(globalThis);
