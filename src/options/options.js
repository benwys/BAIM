"use strict";

var input_changes = {};
var $ = function (id) {
    return document.getElementById(id);
};

const _ = function (msg, substitutions) {
    try {
        return browser.i18n.getMessage(msg, substitutions) || msg;
    } catch (err) {
        return msg;
    }
};

function applyDocumentLocale() {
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
        console.warn("[BAIM options] Failed to apply document locale:", err);
    }
}

applyDocumentLocale();

const MSG = BAIM.lib.msg;
const PREFS_KEYS = ["hz", "keys", "tls", "grants", "grantUrls", "sieve", "sieveBase", "sieveUpdate", "sieveMeta", "sieveBackup", "saveRules", "ui", "md"];

(function () {
    const baim = globalThis.BAIM && typeof globalThis.BAIM === "object" ? globalThis.BAIM : (globalThis.BAIM = {});
    const opts = baim.options && typeof baim.options === "object" ? baim.options : (baim.options = {});

    let activeModal = null;
    let returnFocusEl = null;

    function getFocusable(container) {
        if (!container) return [];
        const sel = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
        return Array.from(container.querySelectorAll(sel)).filter(el => {
            if (el.closest("[hidden], .hidden")) return false;
            const st = getComputedStyle(el);
            return st.display !== "none" && st.visibility !== "hidden" && el.getClientRects().length > 0;
        });
    }

    function onModalKeydown(e) {
        if (!activeModal || e.key !== "Tab") return;
        const st = getComputedStyle(activeModal);
        if (st.display === "none" || st.visibility === "hidden") {
            deactivate(activeModal, { restoreFocus: false });
            return;
        }
        const focusables = getFocusable(activeModal);
        if (!focusables.length) {
            e.preventDefault();
            activeModal.focus();
            return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey) {
            if (document.activeElement === first || !activeModal.contains(document.activeElement)) {
                e.preventDefault();
                last.focus();
            }
        } else if (document.activeElement === last || !activeModal.contains(document.activeElement)) {
            e.preventDefault();
            first.focus();
        }
    }

    document.addEventListener("keydown", onModalKeydown, true);

    function activate(modalEl, triggerEl) {
        if (!modalEl) return;
        const candidate = triggerEl || document.activeElement;
        if (!returnFocusEl || activeModal !== modalEl) {
            returnFocusEl = (candidate && candidate !== document.body && !modalEl.contains(candidate))
                ? candidate
                : returnFocusEl;
        }
        activeModal = modalEl;
    }

    function deactivate(modalEl, { restoreFocus = true } = {}) {
        if (modalEl && activeModal && activeModal !== modalEl) return;
        const prev = returnFocusEl;
        activeModal = null;
        returnFocusEl = null;
        if (!restoreFocus || !prev || !prev.isConnected) return;
        const st = getComputedStyle(prev);
        if (st.display !== "none" && st.visibility !== "hidden" && !prev.disabled && prev.getClientRects().length > 0) {
            prev.focus();
        } else if (prev.closest("#menu_dropdown")) {
            $("menu_button")?.focus();
        }
    }

    opts.modal = Object.freeze({
        activate,
        deactivate,
        getFocusable,
    });
})();

function showOptionsError(message) {
    const el = $("options_error");
    if (!el) return;
    el.textContent = String(message || "");
    el.style.display = message ? "block" : "none";
}

function clearOptionsError() {
    showOptionsError("");
}

function showOptionsNotice(message, notes) {
    const el = $("options_notice");
    if (!el) return;
    el.textContent = "";
    const hasNotes = Array.isArray(notes) && notes.length > 0;
    if (!message && !hasNotes) {
        el.style.display = "none";
        return;
    }
    const nodes = [];
    if (message) {
        nodes.push({ tag: "div", attrs: { class: "notice_title" }, text: String(message) });
    }
    if (hasNotes) {
        nodes.push({ tag: "div", attrs: { class: "notice_notes_heading" }, text: _("IMPR_MIGRATION_NOTES") });
        nodes.push({
            tag: "ul",
            attrs: { class: "notice_notes" },
            nodes: notes.map(note => ({ tag: "li", text: String(note) })),
        });
    }
    buildNodes(el, nodes);
    el.style.display = "block";
}

function clearOptionsNotice() {
    showOptionsNotice("");
}

async function readPrefs(keys = PREFS_KEYS) {
    const resp = await browser.runtime.sendMessage({ cmd: MSG.PREFS_GET, keys });
    if (!resp || typeof resp !== "object" || resp.error) {
        throw new Error(resp?.message || resp?.error || "prefs_get failed");
    }
    if (!cfg || typeof cfg !== "object") cfg = {};
    Object.assign(cfg, resp);
    return cfg;
}

async function patchPrefs(patch, { replace = false } = {}) {
    const resp = await browser.runtime.sendMessage({ cmd: MSG.PREFS_PATCH, patch, replace });
    if (!resp || typeof resp !== "object" || resp.error) {
        return { ok: false, error: resp?.error || "prefs_patch_failed", message: resp?.message || resp?.error };
    }
    return { ok: true };
}

const insertHTML = (function () {
    const allowedTags = /^(a|b|i|em|strong|span|small|code|pre|br|hr|p|ul|ol|li|div|kbd)$/i;
    const voidTags = /^(br|hr)$/i;
    const allowedAttrs = /^(data-[a-z0-9_-]+|class|style)$/i;
    const entityMap = { "&gt;": ">", "&lt;": "<", "&amp;": "&", "&quot;": '"', "&#39;": "'", "&nbsp;": "\u00a0" };

    function decodeEntities(text) {
        return text.replace(/&(gt|lt|amp|quot|#39|nbsp);/g, m => entityMap[m] || m);
    }

    function parseAttrs(raw, el) {
        const attrRegex = /([a-zA-Z0-9_-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
        let m;
        while ((m = attrRegex.exec(raw))) {
            const name = m[1];
            if (!allowedAttrs.test(name)) continue;
            const value = m[2] ?? m[3] ?? m[4] ?? "";
            if (name === "style") {
                el.style.cssText = decodeEntities(value);
            } else {
                el.setAttribute(name, decodeEntities(value));
            }
        }
    }

    return function (element, html) {
        if (!element || typeof html !== "string") return;
        if (html.indexOf("<") === -1) {
            element.appendChild(element.ownerDocument.createTextNode(decodeEntities(html)));
            return;
        }
        const doc = element.ownerDocument;
        const fragment = doc.createDocumentFragment();
        const stack = [fragment];
        const tokenRegex = /<(\/)?([a-zA-Z][a-zA-Z0-9]*)([^>]*)>|([^<]+)/g;
        let match;
        while ((match = tokenRegex.exec(html))) {
            const [, isClose, tagName, rawAttrs, text] = match;
            if (text !== undefined) {
                stack[stack.length - 1].appendChild(doc.createTextNode(decodeEntities(text)));
            } else if (isClose) {
                const lower = tagName.toLowerCase();
                for (let idx = stack.length - 1; idx > 0; idx--) {
                    if (stack[idx].nodeName.toLowerCase() === lower) {
                        stack.length = idx;
                        break;
                    }
                }
            } else if (allowedTags.test(tagName)) {
                const el = doc.createElement(tagName.toLowerCase());
                if (rawAttrs && rawAttrs.trim()) parseAttrs(rawAttrs, el);
                stack[stack.length - 1].appendChild(el);
                if (!voidTags.test(tagName) && !/\/\s*$/.test(rawAttrs || "")) {
                    stack.push(el);
                }
            }
        }
        element.appendChild(fragment);
    };
})();

var processLNG = function (nodes) {
    var els, l, args, attrs, attrnode, string;
    var i = nodes.length;
    while (i--) {
        if (nodes[i].lng_loaded) continue;
        els = nodes[i].querySelectorAll("[data-lng]");
        l = els.length;
        while (l--) {
            string = _(els[l].dataset["lng"]);
            attrs = els[l].dataset["lngattr"];
            if (attrs) {
                for (const attrName of attrs.split(",")) {
                    const trimmed = attrName.trim();
                    if (/^(title|placeholder|aria-label)$/i.test(trimmed)) {
                        els[l].setAttribute(trimmed, string);
                    }
                }
                els[l].removeAttribute("data-lngattr");
            } else insertHTML(els[l], string);
            els[l].removeAttribute("data-lng");
            if (els[l].dataset["lngargs"] === void 0) continue;
            args = els[l].dataset["lngargs"].split(" ");
            args.idx = args.length;
            while (args.idx--) {
                args[args.idx] = args[args.idx].split(":");
                args[args.idx][0] = "data-" + args[args.idx][0];
                attrnode = els[l].querySelector("[" + args[args.idx][0] + "]");
                if (!attrnode) continue;
                attrs = args[args.idx][1].split(",");
                attrs.idx = attrs.length;
                while (attrs.idx--) {
                    if (!/^(href|style|target|rel)$/i.test(attrs[attrs.idx])) continue;
                    attrnode.setAttribute(attrs[attrs.idx], els[l].getAttribute(args[args.idx][0] + "-" + attrs[attrs.idx]));
                }
            }
            els[l].removeAttribute("data-lngargs");
        }
        nodes[i].lng_loaded = true;
    }
};

var color_trans = function (node, color, time) {
    clearTimeout(node.col_trans_timer);
    if (color === null) {
        node.style.color = "";
        delete node.col_trans_timer;
        return;
    }
    node.style.color = color;
    node.col_trans_timer = setTimeout(function () {
        color_trans(node, null);
    }, time || 2e3);
};

var ImprtHandler = function (caption, data_handler, hide_opts) {
    var x,
        importer = $("importer"),
        textArea = importer.querySelector("textarea"),
        triggerEl = document.activeElement;
    hide_opts = hide_opts || {};
    importer._triggerEl = hide_opts.triggerEl || triggerEl;
    importer.rawTextOnly = Boolean(hide_opts.rawTextOnly);
    if (importer.data_handler !== data_handler) {
        importer.data_handler = data_handler;
        textArea.value = "";
        importer.firstElementChild.textContent = caption + " - " + _("IMPR_IMPORT");
        x = importer.querySelectorAll(".op_buttons div > div > input[id]");
        x[0].parentNode.style.display = hide_opts.clear ? "none" : "";
        x[1].parentNode.style.display = hide_opts.overwrite ? "none" : "";
        x[0].checked = x[1].checked = false;
    }
    var imprt_file = $("imprt_file");
    if (imprt_file.onchange) {
        importer.visible(true, { triggerEl: importer._triggerEl });
        return;
    }
    x[0].nextInput = x[1];
    x[0].onchange = function () {
        this.nextInput.disabled = this.checked;
        if (this.checked) this.nextInput.checked = false;
        this.nextInput.parentNode.lastElementChild.classList.toggle("disabled_label", this.checked);
    };
    importer.visible = function (show, opts) {
        const nextShow = show === true;
        const wasOpen = importer.style.display === "block";
        importer.style.display = nextShow ? "block" : "none";
        if (nextShow) {
            BAIM.options.modal?.activate(importer, opts?.triggerEl || importer._triggerEl);
            textArea.focus();
        } else if (wasOpen) {
            BAIM.options.modal?.deactivate(importer, { restoreFocus: opts?.restoreFocus !== false });
        }
    };
    const imprtClose = $("imprt_close") || importer.querySelector("b");
    if (imprtClose) imprtClose.onclick = () => importer.visible(false);
    importer.ondata = async function (data, button) {
        var options = this.querySelectorAll('input[type="checkbox"]');
        options = { clear: options[0].checked, overwrite: options[1].checked };
        try {
            const result = await importer.data_handler(data, options);
            if (result === false) color_trans(button, "red");
            else {
                importer.visible(false, { restoreFocus: result !== "preview" });
                if (result !== "saved" && result !== "preview") markDirty("sieve");
            }
        } catch (err) {
            console.error("[BAIM options] Import failed:", err);
            showOptionsError(err?.message || _("INVALIDFORMAT"));
            color_trans(button, "red");
        }
    };
    importer.readfile = function (file) {
        if (file.size > 8388608) color_trans(imprt_file.parentNode, "red");
        else {
            var reader = new FileReader();
            reader.onerror = function () {
                color_trans(imprt_file.parentNode, "red");
            };
            reader.onload = function (e) {
                const rawText = e.target.result;
                if (importer.rawTextOnly) {
                    importer.ondata(rawText, imprt_file.parentNode);
                    return;
                }
                let parsed;
                try {
                    parsed = JSON.parse(rawText);
                } catch (ex) {
                    console.error("[BAIM options] Invalid JSON file:", ex);
                    showOptionsError(_("INVALIDFORMAT"));
                    color_trans(imprt_file.parentNode, "red");
                    return;
                }
                importer.ondata(parsed, imprt_file.parentNode);
            };
            reader.readAsText(file);
        }
    };
    imprt_file.onchange = function () {
        if (this.files && this.files[0]) {
            importer.readfile(this.files[0]);
            this.value = "";
        }
    };
    imprt_file.ondragover = function (e) {
        e.preventDefault();
    };
    imprt_file.ondragenter = function (e) {
        e.preventDefault();
        if ([].slice.call(e.dataTransfer.types, 0).indexOf("Files") > -1) this.parentNode.style.boxShadow = "0 2px 4px green";
    };
    imprt_file.ondragleave = function () {
        this.parentNode.style.boxShadow = "";
    };
    imprt_file.ondrop = function (e) {
        this.parentNode.style.boxShadow = "";
        if (e.dataTransfer.files.length) importer.readfile(e.dataTransfer.files[0]);
        e.preventDefault();
    };
    $("imprt_clear").onclick = function () {
        textArea.value = "";
        textArea.focus();
    };
    $("imprt_text").onclick = function () {
        var btn = this;
        var val = textArea.value.trim();
        if (!val) {
            textArea.focus();
            return;
        }
        try {
            if (/^https?:\/\//i.test(val)) {
                console.warn("[BAIM options] Rejected URL in import textarea");
                showOptionsError(_("IMPR_NO_URL"));
                color_trans(btn, "red");
                return;
            }
            if (!importer.rawTextOnly) {
                val = JSON.parse(val);
            }
        } catch (ex) {
            console.error("[BAIM options] Invalid import input:", ex);
            showOptionsError(ex.message || _("INVALIDFORMAT"));
            color_trans(btn, "red");
            return;
        }
        clearOptionsError();
        importer.ondata(val, btn);
    };
    document.addEventListener("mousedown", function (e) {
        if (importer.style.display === "block" && !e.target.closest("#importer, [data-action]")) {
            importer.visible(false);
        }
    });
    document.addEventListener("keydown", function (e) {
        if (e.key === "Escape" && importer.style.display === "block") {
            e.preventDefault();
            importer.visible(false);
        }
    });
    textArea.onkeydown = function (e) {
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            $("imprt_text").click();
        } else if (e.code === "KeyR" && e.altKey) {
            e.preventDefault();
            $("impr_chk_overwrite").checked = !$("impr_chk_overwrite").checked;
        } else if (e.code === "KeyC" && e.altKey) {
            e.preventDefault();
            $("impr_chk_clear").checked = !$("impr_chk_clear").checked;
        }
    };
    importer.visible(true);
};

var fill_output = function (e) {
    e = e.target || e;
    var op = e.previousElementSibling;
    op.textContent = op.dataset["as_percent"] ? parseInt(e.value * 100, 10) : e.value;
};

var color_text_input = function (e) {
    e = e.type === "input" ? this : e;
    var v = /^#([\da-f]{3}){1,2}$/i.test(e.value) ? e.value : "#ffffff";
    e.previousElementSibling.value = v.length === 4 ? "#" + v[1] + v[1] + v[2] + v[2] + v[3] + v[3] : v;
};

var color_change = function () {
    this.nextElementSibling.value = this.value;
};

var setDefault = function (query) {
    if (!query) return;
    [].forEach.call(typeof query === "string" ? document.querySelectorAll(query) : [query], function (el) {
        if (el.type === "checkbox") el.checked = el.defaultChecked;
        else if (/^SELECT/i.test(el.type))
            for (var i = el.length; i--; ) {
                if (el[i].hasAttribute("selected")) {
                    el.selectedIndex = i;
                    break;
                }
            }
        else {
            el.value = el.defaultValue;
            if (el.type === "range") fill_output(el);
        }
    });
};

var load = function () {
    if (!cfg || typeof cfg !== "object") cfg = {};
    var fields = document.querySelectorAll("input[name*=_], select[name*=_], textarea[name*=_]"),
        i = fields.length,
        m,
        fld,
        fld_type,
        pref,
        prefs = {};
    while (i--) {
        fld = fields[i];
        if (fld.disabled || fld.readOnly) continue;
        pref = fld.name.split("_");
        if (!prefs[pref[0]]) {
            const raw = cfg[pref[0]];
            if (typeof raw === "string") {
                try {
                    prefs[pref[0]] = JSON.parse(raw);
                } catch (ex) {
                    prefs[pref[0]] = raw;
                }
            } else if (raw !== undefined && raw !== null) {
                prefs[pref[0]] = raw;
            } else {
                prefs[pref[0]] = (pref[0] === "grants" || pref[0] === "grantUrls") ? [] : {};
            }
        }
        if (pref[0] === "tls" && pref[1] === "sendToHosts") {
            if (Array.isArray(prefs.tls?.[pref[1]])) {
                const shosts = [];
                for (const tls of prefs.tls[pref[1]]) {
                    shosts.push(tls.join("|"));
                }
                fld.rows = shosts.length || 1;
                fld.value = fld.defValue = shosts.join("\n");
            }

        } else if (pref[0] === "grants" || pref[0] === "grantUrls") {
            const grantList = Array.isArray(prefs[pref[0]]) ? prefs[pref[0]] : [];
            const shosts = grantList.map(grant => {
                return grant.op === ";" ?
                    ";" + grant.txt :
                    grant.op + (grant.rules || grant.opts || "") + ":" + grant.url;
            });
            fld.value = fld.defValue = shosts.join("\n");

        } else if (pref[0] === "md" && (pref[1] === "minImageSize" || pref[1] === "minVideoSize")) {
            fld.value = fld.defValue = BAIM.options.massDownload
                ? String(BAIM.options.massDownload.bytesToKb(prefs.md?.[pref[1]]))
                : "0";
        } else if (pref[0] === "md" && pref[1] === "excludedExtensions") {
            fld.value = fld.defValue = BAIM.options.massDownload
                ? BAIM.options.massDownload.formatExtensions(prefs.md?.[pref[1]])
                : "";
        } else if (pref[0] === "md" && pref[1] === "excludedKeywords") {
            fld.value = fld.defValue = BAIM.options.massDownload
                ? BAIM.options.massDownload.formatKeywords(prefs.md?.[pref[1]])
                : "";
        } else if (pref[0] === "keys") {
            m = pref[1].replace("-", "_");
            if (prefs.keys && prefs.keys[m] !== void 0) fld.value = fld.defValue = prefs.keys[m];
        } else if (prefs[pref[0]] && prefs[pref[0]][pref[1]] !== void 0) {
            fld_type = fld.getAttribute("type") || "text";
            if (fld.type !== fld_type) fld_type = fld.type;
            if (fld_type === "checkbox") fld.checked = fld.defChecked = !!prefs[pref[0]][pref[1]];
            else {
                fld.value = fld.defValue = prefs[pref[0]][pref[1]];
                if (fld_type === "range") {
                    m = fld.previousElementSibling;
                    if (m && m.nodeName === "OUTPUT") fill_output(fld);
                    m = m && m.previousElementSibling;
                    if (m && m.getAttribute("type") === "color") m.style.opacity = fld.value;
                    if (!fld.dataset.rangeBound) {
                        fld.dataset.rangeBound = "1";
                        fld.addEventListener("input", fill_output, false);
                        fld.addEventListener("wheel", function (e) {
                            const step = parseFloat(e.target.step) || 1;
                            if (e.deltaY < 0) {
                                e.target.valueAsNumber += step;
                            } else {
                                e.target.valueAsNumber -= step;
                            }
                            e.target.dispatchEvent(new Event('change', { bubbles: true }));
                            fill_output(e);
                            e.preventDefault();
                            e.stopPropagation();
                        });
                    }

                } else if (fld_type === "text" && fld.previousElementSibling && fld.previousElementSibling.getAttribute("type") === "color") {
                    if (!fld.dataset.colorBound) {
                        fld.dataset.colorBound = "1";
                        fld.addEventListener("input", color_text_input, false);
                        fld.previousElementSibling.addEventListener("change", color_change, false);
                    }
                    color_text_input(fld);
                }
            }
        }
    }

    updateFzExtraKeys();
    renderSaveRules(cfg.saveRules);
    renderAdvancedNoUi();
    refreshHistoryPermissionNote();
    validateGrantsField($("grants_rules"));
    validateGrantsField($("grantUrls_rules"));
    BAIM.options.shortcutsUI?.refreshConflicts();
    BAIM.options.shortcutsUI?.syncActionButtons();
    BAIM.options.toolbarUI?.syncFromInput();
    BAIM.options.sieveUpdateUI?.refreshConflictBanner();
    BAIM.options.sieveUpdateUI?.refreshUndoState();
    BAIM.options.massDownload?.updateEnabledState();
};

function updateFzExtraKeys() {
    const keys = cfg?.keys || {};
    const fzExtraKeys = [keys.mOrig, keys.mFit, keys.mFitBoth, keys.mFitW, keys.mFitH, keys.mZoomLock].filter(Boolean);
    const extraEl = document.querySelector("label[for='keys_hz-fullZm'] .extra");
    if (extraEl) {
        extraEl.textContent = "";
        if (fzExtraKeys.length) {
            const nodes = [];
            for (const k of fzExtraKeys) {
                nodes.push(", ", { tag: "b", text: k });
            }
            buildNodes(extraEl, nodes);
        }
    }
}

function localizeGrantCompileError(rawMessage) {
    const msg = String(rawMessage || "");
    if (/^Invalid regex:/i.test(msg)) return _("GRNT_ERR_INVALID_REGEX");
    if (/^Empty (?:regex |grant )?pattern/i.test(msg)) return _("GRNT_ERR_EMPTY_PATTERN");
    if (/^Invalid URL grant pattern/i.test(msg)) return _("GRNT_ERR_INVALID_URL");
    if (/^(?:Missing host|Grant pattern must start with a host|Invalid host)/i.test(msg)) return _("GRNT_ERR_INVALID_HOST");
    if (/^Invalid grant operator/i.test(msg)) return _("GRNT_ERR_SYNTAX");
    return _("GRNT_ERR_INVALID");
}

function parseAndValidateGrantsText(rawText) {
    const lines = String(rawText || "").split(/\r?\n/);
    const rules = [];
    const ruleLines = [];
    const errors = [];
    for (let idx = 0; idx < lines.length; idx++) {
        const trimmed = lines[idx].trim();
        if (!trimmed) continue;
        const lineNo = idx + 1;
        if (trimmed.startsWith(";")) {
            rules.push({ op: ";", txt: trimmed.slice(1) });
            ruleLines.push(lineNo);
            continue;
        }
        const m = /^([!~]{1,2}):(.*)$/.exec(trimmed);
        if (!m) {
            errors.push({ line: lineNo, message: _("GRNT_ERR_SYNTAX"), rawMessage: "Invalid syntax" });
            continue;
        }
        rules.push({ op: m[1], url: m[2].trim() });
        ruleLines.push(lineNo);
    }
    if (BAIM.lib?.grants && typeof BAIM.lib.grants.compile === "function") {
        const compiled = BAIM.lib.grants.compile(rules);
        for (const err of compiled.errors || []) {
            const lineNo = ruleLines[err.index] || (err.index + 1);
            const rawMessage = err.message || String(err);
            errors.push({ line: lineNo, message: localizeGrantCompileError(rawMessage), rawMessage });
        }
    }
    errors.sort((a, b) => a.line - b.line);
    return { ok: errors.length === 0, rules, errors };
}

function renderGrantsValidation(fld, result) {
    if (!fld) return;
    const errEl = $(fld.id + "_error");
    if (!result || result.ok) {
        fld.classList.remove("grant-invalid");
        fld.removeAttribute("aria-invalid");
        if (errEl) {
            errEl.textContent = "";
            errEl.style.display = "none";
        }
        return;
    }
    fld.classList.add("grant-invalid");
    fld.setAttribute("aria-invalid", "true");
    if (errEl) {
        errEl.textContent = "";
        buildNodes(errEl, [
            { tag: "strong", text: _("GRNT_ERR_HEADING") },
            {
                tag: "ul",
                attrs: { class: "grants_error_list" },
                nodes: result.errors.map(err => ({
                    tag: "li",
                    text: _("GRNT_ERR_LINE", [String(err.line), err.message]),
                })),
            },
        ]);
        errEl.style.display = "block";
    }
}

function validateGrantsField(fld) {
    if (!fld) return { ok: true, rules: [], errors: [] };
    const result = parseAndValidateGrantsText(fld.value);
    renderGrantsValidation(fld, result);
    return result;
}

function isTrackedFormField(el) {
    if (!el) return false;
    if (
        el.id === "sieve_headers" ||
        el.id === "sieve_search" ||
        el.id === "options_search" ||
        el.id === "sieve_test_url" ||
        el.id === "sieve_test_include_disabled" ||
        el.id === "locale_export_select" ||
        el.closest?.("#toolbar_configurator")
    ) return false;
    return Boolean(el.id || el.name || el.dataset?.id);
}

function isElementDirty(el) {
    if (!isTrackedFormField(el)) return false;
    if (el.type === "checkbox" || el.type === "radio") {
        return el.defChecked !== undefined && el.defChecked !== el.checked;
    }
    if (el.classList.contains("ace_text-input")) {
        const val = el.parentElement?.env?.editor?.getValue();
        return val !== undefined && el.defValue !== undefined && el.defValue != val;
    }
    if (el.defValue === undefined) return false;
    const val = typeof el.value === "string" ? el.value.trim() : el.value;
    const def = typeof el.defValue === "string" ? el.defValue.trim() : el.defValue;
    return val !== undefined && def != val;
}

function hasDirtyFormField() {
    const form = document.forms[0];
    if (!form) return false;
    const elements = form.querySelectorAll("input, textarea, select");
    for (let i = 0; i < elements.length; i++) {
        if (isElementDirty(elements[i])) return true;
    }
    return false;
}

function hasUnsavedChanges() {
    return Boolean(Object.keys(input_changes).length > 0 || hasDirtyFormField());
}

function syncDirtyIndicator() {
    $("save_button")?.classList.toggle("alert", hasUnsavedChanges());
}

function markDirty(key) {
    if (key) input_changes[key] = true;
    syncDirtyIndicator();
}

function createSaveRuleRow(host, dir) {
    const row = document.createElement("div");
    row.className = "save_rule_row";
    buildNodes(row, [
        {
            tag: "input",
            attrs: {
                type: "text",
                class: "save_rule_host",
                "data-field": "host",
                placeholder: _("SAVE_RULE_HOST_PH"),
                "aria-label": _("SAVE_RULE_HOST_PH"),
                value: host || "",
            },
        },
        {
            tag: "input",
            attrs: {
                type: "text",
                class: "save_rule_dir",
                "data-field": "dir",
                placeholder: _("SAVE_RULE_DIR_PH"),
                "aria-label": _("SAVE_RULE_DIR_PH"),
                value: dir || "",
            },
        },
        {
            tag: "button",
            attrs: {
                type: "button",
                class: "inline_btn save_rule_remove",
                title: _("SAVE_RULE_REMOVE"),
                "aria-label": _("SAVE_RULE_REMOVE"),
            },
            text: "×",
        },
    ]);
    return row;
}

function renderSaveRules(rules) {
    const list = $("save_rules_list");
    if (!list) return;
    list.textContent = "";
    const entries = Array.isArray(rules) ? rules : [];
    for (const rule of entries) {
        if (!rule || typeof rule !== "object") continue;
        list.appendChild(createSaveRuleRow(rule.host || "", rule.dir || ""));
    }
}

function collectSaveRules() {
    const list = $("save_rules_list");
    if (!list) return { ok: true, rules: Array.isArray(cfg?.saveRules) ? cfg.saveRules : [] };
    const rows = list.querySelectorAll(".save_rule_row");
    const rules = [];
    for (let i = 0; i < rows.length; ++i) {
        const hostEl = rows[i].querySelector(".save_rule_host");
        const dirEl = rows[i].querySelector(".save_rule_dir");
        const host = (hostEl?.value || "").trim();
        const dir = (dirEl?.value || "").trim();
        if (!host && !dir) continue;
        if (!host) {
            hostEl?.focus();
            return { ok: false, error: _("SAVE_RULE_ERR_HOST") };
        }
        rules.push({ host, dir });
    }
    return { ok: true, rules };
}

async function refreshHistoryPermissionNote() {
    const note = $("hz_history_perm_note");
    const checkbox = $("hz_history");
    if (!note || !checkbox) return;
    if (!checkbox.checked) {
        note.style.display = "none";
        return;
    }
    try {
        const granted = await browser.permissions.contains({ permissions: ["history"] });
        note.style.display = granted ? "none" : "flex";
    } catch (err) {
        console.warn("[BAIM options] Failed to check history permission:", err);
        note.style.display = "none";
    }
}

async function requestHistoryPermission() {
    try {
        await browser.permissions.request({ permissions: ["history"] });
    } catch (err) {
        console.warn("[BAIM options] History permission request declined or unavailable:", err);
    }
    await refreshHistoryPermissionNote();
}

function initHeaderPermissions() {
    const toggle = $("sieve_headers");
    const status = $("sieve_headers_status");
    const grants = { permissions: ["webRequest", "webRequestBlocking"] };
    let revision = 0;
    let pending = false;

    async function refresh(message = "") {
        const current = ++revision;
        try {
            const granted = await browser.permissions.contains(grants);
            if (current !== revision) return;
            toggle.checked = granted;
            toggle.disabled = false;
            status.textContent = message;
        } catch (err) {
            if (current !== revision) return;
            console.error("[BAIM options] Cannot read header permissions:", err);
            toggle.disabled = true;
            status.textContent = _("SIV_HEADERS_CHECK_FAILED");
        }
    }

    toggle.addEventListener("click", async event => {
        // Keep the previous state until Firefox confirms both grants.
        event.preventDefault();
        if (!event.isTrusted || pending) return;
        const enable = toggle.checked;
        pending = true;
        ++revision;
        let message = "";
        try {
            const changed = enable
                ? await browser.permissions.request(grants)
                : await browser.permissions.remove(grants);
            if (!changed) message = enable ? _("SIV_HEADERS_DENIED") : _("SIV_HEADERS_CHANGE_FAILED");
        } catch (err) {
            console.error("[BAIM options] Cannot change header permissions:", err);
            message = _("SIV_HEADERS_CHANGE_FAILED");
        }
        pending = false;
        await refresh(message);
    });

    function onPermissionsChanged(change) {
        if (!pending && change.permissions?.some(p => grants.permissions.includes(p))) refresh();
    }
    browser.permissions.onAdded.addListener(onPermissionsChanged);
    browser.permissions.onRemoved.addListener(onPermissionsChanged);
    refresh();
}

function renderAdvancedNoUi() {
    const pre = $("advanced_no_ui_json");
    if (!pre) return;
    const hz = cfg?.hz || {};
    const tls = cfg?.tls || {};
    const snapshot = {
        hz: {
            thumbAsBG: hz.thumbAsBG,
            thumbAsBGColor: hz.thumbAsBGColor,
            thumbAsBGOpacity: hz.thumbAsBGOpacity,
            capLinkText: hz.capLinkText,
            follow: hz.follow,
            minPopupDistance: hz.minPopupDistance,
            hoverCss: hz.hoverCss,
        },
        tls: {
            advanced: tls.advanced,
        },
    };
    pre.textContent = JSON.stringify(snapshot, null, 2);
}

var save = async function () {
    var i, m, fld, fldType, host, shidx, shosts, pref;
    var fields = document.querySelectorAll("input[name*=_], select[name*=_], textarea[name*=_]");
    var prefs = {};
    var rgxNewLine = /[\r\n]+/;
    if (SieveUI.loaded) {
        const preparedSieve = SieveUI.prepareRules();
        if (!preparedSieve || typeof preparedSieve !== "object") {
            const errMsg = SieveUI.lastError || _("SIV_ERR_SAVE");
            showOptionsError(errMsg);
            console.error("[BAIM options] Save aborted:", errMsg);
            return false;
        }
        prefs.sieve = preparedSieve;
    }

    const grantResults = new Map();
    for (const grantId of ["grants_rules", "grantUrls_rules"]) {
        const fldGrant = $(grantId);
        if (!fldGrant) continue;
        const result = validateGrantsField(fldGrant);
        grantResults.set(grantId, result);
        if (!result.ok) {
            const summary = _("GRNT_ERR_HEADING") + " " + result.errors
                .map(err => _("GRNT_ERR_LINE", [String(err.line), err.message]))
                .join("; ");
            const rawDiag = result.errors
                .map(err => `line ${err.line}: ${err.rawMessage || err.message}`)
                .join("; ");
            showOptionsError(summary);
            console.error("[BAIM options] Save aborted (grants):", rawDiag);
            if (fldGrant.offsetParent !== null) fldGrant.focus();
            return false;
        }
    }
    for (i = 0; i < fields.length; ++i) {
        fld = fields[i];
        if (fld.readOnly) continue;
        // Playback can update the remembered speed while Options is open.
        if (fld.id === "hz_videoRate" && !isElementDirty(fld)) continue;
        pref = fld.name.split("_");
        if (!prefs[pref[0]]) prefs[pref[0]] = {};
        if (pref[0] === "tls" && pref[1] === "sendToHosts") {
            shosts = fld.value.trim().split(rgxNewLine);
            prefs.tls[pref[1]] = [];
            for (shidx = 0; shidx < shosts.length; ++shidx) {
                host = shosts[shidx].split("|");
                if (host.length === 2) prefs.tls[pref[1]].push(host);
            }
        } else if (pref[0] === "grants" || pref[0] === "grantUrls") {
            const result = grantResults.get(fld.id) || parseAndValidateGrantsText(fld.value);
            const parsed = prefs[pref[0]] = result.rules;
            fld.value = parsed
                .map(function (el) {
                    return el.op === ";" ?
                        ";" + el.txt :
                        el.op + (el.rules || el.opts || "") + ":" + el.url;
                })
                .join("\n");
        } else if (pref[0] === "md" && (pref[1] === "minImageSize" || pref[1] === "minVideoSize")) {
            let kb = parseFloat(fld.value);
            if (!Number.isFinite(kb) || kb < 0) kb = 0;
            if (fld.max !== "" && fld.max !== undefined) kb = Math.min(parseFloat(fld.max), kb);
            kb = Math.round(kb);
            fld.value = String(kb);
            prefs.md[pref[1]] = BAIM.options.massDownload ? BAIM.options.massDownload.kbToBytes(kb) : kb * 1024;
        } else if (pref[0] === "md" && pref[1] === "excludedExtensions") {
            const parsed = BAIM.options.massDownload
                ? BAIM.options.massDownload.parseExtensions(fld.value)
                : [];
            prefs.md[pref[1]] = parsed;
            fld.value = BAIM.options.massDownload ? BAIM.options.massDownload.formatExtensions(parsed) : "";
        } else if (pref[0] === "md" && pref[1] === "excludedKeywords") {
            const parsed = BAIM.options.massDownload
                ? BAIM.options.massDownload.parseKeywords(fld.value)
                : [];
            prefs.md[pref[1]] = parsed;
            fld.value = BAIM.options.massDownload ? BAIM.options.massDownload.formatKeywords(parsed) : "";
        } else if (pref[0] === "keys") {
            m = pref[1].replace("-", "_");
            prefs.keys[m] = fld.value;
        } else if (prefs[pref[0]]) {
            fldType = fld.getAttribute("type");
            if (fldType === "checkbox") prefs[pref[0]][pref[1]] = fld.checked;
            else if (fldType === "range" || fldType === "number" || fld.classList.contains("number")) {
                let num = parseFloat(fld.value);
                if (!Number.isFinite(num)) {
                    num = parseFloat(fld.defaultValue);
                    if (!Number.isFinite(num)) num = parseFloat(fld.defValue);
                    if (!Number.isFinite(num)) num = fld.min !== "" && fld.min !== undefined ? parseFloat(fld.min) : 0;
                }
                if (fld.min !== "" && fld.min !== undefined) num = Math.max(parseFloat(fld.min), num);
                if (fld.max !== "" && fld.max !== undefined) num = Math.min(parseFloat(fld.max), num);
                prefs[pref[0]][pref[1]] = num;
                fld.value = num;
            } else prefs[pref[0]][pref[1]] = fld.value;
        }
    }
    // to avoid conflicts with EXTENSION
    prefs.keys.hz_open = "";

    const collectedSaveRules = collectSaveRules();
    if (!collectedSaveRules.ok) {
        showOptionsError(collectedSaveRules.error);
        console.error("[BAIM options] Save aborted:", collectedSaveRules.error);
        return false;
    }
    prefs.saveRules = collectedSaveRules.rules;

    try {
        const res = await patchPrefs(prefs);
        if (!res.ok) {
            showOptionsError(res.message || res.error);
            console.error("[BAIM options] Save failed:", res.error);
            return false;
        }
    } catch (err) {
        showOptionsError(_("SIV_ERR_SAVE"));
        console.error("[BAIM options] Save error:", err);
        return false;
    }
    clearOptionsError();
    await readPrefs();
    $("hz_videoRate").value = cfg.hz.videoRate;
    BAIM.options.theme.apply(cfg.ui?.theme);
    applyCustomCssOptions();
    renderSaveRules(cfg.saveRules);
    renderAdvancedNoUi();
    refreshHistoryPermissionNote();
    updateFzExtraKeys();
    BAIM.options.shortcutsUI?.refreshConflicts();
    BAIM.options.shortcutsUI?.syncActionButtons();
    BAIM.options.toolbarUI?.syncFromInput();
    BAIM.options.massDownload?.updateEnabledState();
    if (typeof SieveUI !== "undefined" && SieveUI.loaded && typeof SieveUI.resolveSieveBase === "function") {
        await SieveUI.resolveSieveBase();
        if (SieveUI.activeFilters?.size) SieveUI.search();
    }
    updateSavedValues();
    return true;
};

var download = function (data, filename, exportAsText) {
    var a = document.createElement("a");
    if (exportAsText || a.download === void 0 || !URL.createObjectURL) {
        browser.runtime.sendMessage({ cmd: MSG.OPEN, url: "data:text/plain;charset=utf-8," + encodeURIComponent(data) })
            .catch(err => console.error("[BAIM options] Failed to open export tab:", err));
        return;
    }
    var blobUrl = URL.createObjectURL(new Blob([data], { type: "text/plain" }));
    a.href = blobUrl;
    a.download = (filename || "").replace(/\s/g, "_");
    a.dispatchEvent(new MouseEvent("click"));
    setTimeout(function () {
        URL.revokeObjectURL(blobUrl);
    }, 1000);
};

function onValueChange (e) {
    if (e.stopPropagation) e.stopPropagation();
    var t = e.target;
    if (!isTrackedFormField(t)) return;

    const id = t.id || t.name || t.dataset.id;
    if (!id) return;

    if (isElementDirty(t)) {
        input_changes[id] = true;
    } else {
        delete input_changes[id];
    }
    syncDirtyIndicator();
}

function applyCustomCssOptions() {
    var styleEl = document.getElementById("customCssOptions_style");
    if (!styleEl) {
        styleEl = document.createElement("style");
        styleEl.id = "customCssOptions_style";
        document.head.appendChild(styleEl);
    }
    styleEl.textContent = cfg?.hz?.customCssOptions || "";
}

function updateSavedValues() {
    input_changes = {};
    const elements = document.querySelectorAll("input, textarea, select");
    for (const el of elements) {
        if(el.matches('input[type="checkbox"]')) {
            el.defChecked = !!el.checked;
        } else {
            let value;
            if (el.matches('textarea.ace_text-input')) {
                value = el.parentElement?.env?.editor?.getValue();
            } else {
                value = el.value;
            }
            el.defValue = value;
        }
    }
}

function buildSearchRegex(raw) {
    try {
        return new RegExp(raw, "i");
    } catch {
        return new RegExp(raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    }
}

function syncTabSelection(activeHash) {
    const tabs = Array.from(document.querySelectorAll('#nav_menu [role="tab"]'));
    let matchedTab = null;
    for (const tab of tabs) {
        const isActive = Boolean(activeHash) && tab.getAttribute("href") === "#" + activeHash;
        tab.classList.toggle("active", isActive);
        tab.setAttribute("aria-selected", isActive ? "true" : "false");
        tab.setAttribute("tabindex", isActive ? "0" : "-1");
        if (isActive) matchedTab = tab;
    }
    if (!matchedTab && tabs[0]) {
        tabs[0].setAttribute("tabindex", "0");
    }
    return matchedTab;
}

function updateSearchSectionHeadings(secEl) {
    if (!secEl) return;
    const directChildren = Array.from(secEl.children);
    for (let i = 0; i < directChildren.length; i++) {
        const el = directChildren[i];
        if (el.tagName === "H4" || el.tagName === "H3" || (el.tagName === "H2" && !el.classList.contains("sr_only"))) {
            let hasVisible = false;
            for (let j = i + 1; j < directChildren.length; j++) {
                const next = directChildren[j];
                if (next.tagName === "H4" || next.tagName === "H3" || next.tagName === "H2") break;
                if (next.matches(".prow:not(.hidden), #advanced_no_ui:not(.hidden)")) {
                    hasVisible = true;
                    break;
                }
                if (next.querySelector?.(".prow:not(.hidden), li:not(.hidden)")) {
                    hasVisible = true;
                    break;
                }
            }
            el.classList.toggle("search_hidden", !hasVisible);
        }
    }
}

function optionsPageSearch() {
    var input = $("options_search");
    if (!input) return;
    var str = input.value;
    if (!str.trim()) {
        clearOptionsSearch();
        return;
    }
    var regex = buildSearchRegex(str.trim());
    input.style.color = "";
    $("clear_options_search").style.visibility = "visible";
    $("sieve_sec").style.display = $("info_sec").style.display = "none";
    syncTabSelection(null);

    document.querySelectorAll(".search_hidden").forEach(el => el.classList.remove("search_hidden"));

    var rows = document.querySelectorAll("#settings_sec .prow, #tools_sec .prow, #grants_sec .prow, #mass-download_sec .prow, .sub_shortcuts li");
    var matchCount = 0;
    for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        var text = (row.textContent || "") + " " +
            [...row.querySelectorAll("input, textarea, select")].map(inp =>
                [
                    inp.id,
                    inp.name,
                    inp.placeholder,
                    inp.title,
                    inp.getAttribute("aria-label"),
                    inp.type !== "checkbox" && inp.type !== "radio" && inp.value || ""
                ].filter(Boolean).join(" ")
            ).join(" ");
        var matched = regex.test(text);
        row.classList.toggle("hidden", !matched);
        row.classList.toggle("search_match", matched);
        if (matched) matchCount++;
    }

    const advDetails = $("advanced_no_ui");
    if (advDetails) {
        if (advDetails.dataset.prevOpen === undefined) {
            advDetails.dataset.prevOpen = advDetails.open ? "1" : "0";
        }
        const advMatched = regex.test(advDetails.textContent || "");
        advDetails.classList.toggle("hidden", !advMatched);
        advDetails.classList.toggle("search_match", advMatched);
        if (advMatched) {
            advDetails.open = true;
            matchCount++;
        }
    }

    const subShortcuts = document.querySelector("#tools_sec .sub_shortcuts");
    if (subShortcuts) {
        subShortcuts.querySelectorAll(":scope > div").forEach(hdr => {
            let hasVisible = false;
            let sib = hdr.nextElementSibling;
            while (sib && !sib.matches("div:has(h3, h4)")) {
                if (sib.matches("li:not(.hidden)") || sib.querySelector?.("li:not(.hidden)")) {
                    hasVisible = true;
                    break;
                }
                sib = sib.nextElementSibling;
            }
            hdr.classList.toggle("search_hidden", !hasVisible);
        });
        subShortcuts.querySelectorAll(":scope > ul, :scope > .shortcuts").forEach(group => {
            const hasVisible = Boolean(group.querySelector("li:not(.hidden)"));
            group.classList.toggle("search_hidden", !hasVisible);
        });
    }

    document.querySelectorAll("#tools_sec .shortcuts_toolbar, #grants_sec .inpbutt, #grants_help, #mass-download_sec .md_banner, #mass-download_sec .md_hotkey_note")
        .forEach(el => el.classList.add("search_hidden"));

    for (const secId of ["settings_sec", "tools_sec", "grants_sec", "mass-download_sec"]) {
        const secEl = $(secId);
        if (!secEl) continue;
        const secHasMatch = Boolean(secEl.querySelector(".prow:not(.hidden), li:not(.hidden), #advanced_no_ui:not(.hidden)"));
        secEl.style.display = secHasMatch ? "" : "none";
        if (secHasMatch) {
            updateSearchSectionHeadings(secEl);
            const mdDep = secEl.querySelector("#md_dependent_group");
            if (mdDep) updateSearchSectionHeadings(mdDep);
        }
    }

    const emptyEl = $("options_search_empty");
    if (emptyEl) {
        emptyEl.style.display = matchCount === 0 ? "block" : "none";
    }
}

function clearOptionsSearch() {
    var input = $("options_search");
    $("clear_options_search").style.visibility = "hidden";
    const emptyEl = $("options_search_empty");
    if (emptyEl) emptyEl.style.display = "none";
    if (!input) return;

    var hiddenRows =
        document.querySelectorAll("#settings_sec .prow.hidden, #tools_sec .prow.hidden, #grants_sec .prow.hidden, #mass-download_sec .prow.hidden, .sub_shortcuts li.hidden, #advanced_no_ui.hidden");
    var matchedRows = document.querySelectorAll(".search_match");
    var hiddenHelpers = document.querySelectorAll(".search_hidden");
    var wasSearching = !!input.value || !!hiddenRows.length || !!matchedRows.length || !!hiddenHelpers.length;
    input.value = "";
    input.style.color = "";
    clearTimeout(input.timer);

    if (!wasSearching) return;

    hiddenRows.forEach(row => row.classList.remove("hidden"));
    matchedRows.forEach(row => row.classList.remove("search_match"));
    hiddenHelpers.forEach(el => el.classList.remove("search_hidden"));

    const advDetails = $("advanced_no_ui");
    if (advDetails && advDetails.dataset.prevOpen !== undefined) {
        advDetails.open = advDetails.dataset.prevOpen === "1";
        delete advDetails.dataset.prevOpen;
    }

    var hash = (location.hash.slice(1) || "settings").split("/")[0];
    if (!$(hash + "_sec")) hash = "settings";

    ["settings", "tools", "sieve", "grants", "mass-download", "info"]
        .forEach(sec => $(sec + "_sec").style.display = sec === hash ? "" : "none");

    syncTabSelection(hash);
}

(function () {
    const baim = globalThis.BAIM && typeof globalThis.BAIM === "object" ? globalThis.BAIM : (globalThis.BAIM = {});
    const opts = baim.options && typeof baim.options === "object" ? baim.options : (baim.options = {});

    function computeMissingKeys(enMessages, targetMessages) {
        const missing = {};
        if (!enMessages || typeof enMessages !== "object") return missing;
        const target = targetMessages && typeof targetMessages === "object" ? targetMessages : {};
        for (const key of Object.keys(enMessages)) {
            const entry = target[key];
            if (!entry || typeof entry.message !== "string" || !entry.message.trim()) {
                missing[key] = enMessages[key];
            }
        }
        return missing;
    }

    async function exportMissingKeys(localeCode, { openAsText = false } = {}) {
        const statusEl = $("locale_export_status");
        const setExportStatus = (text, isError) => {
            if (!statusEl) return;
            statusEl.textContent = text || "";
            statusEl.classList.toggle("error", Boolean(isError));
        };
        try {
            const isNew = localeCode === "__new__";
            if (!isNew && (!localeCode || !/^[a-zA-Z0-9_-]+$/.test(localeCode))) {
                throw new Error("Invalid locale code");
            }
            const enRes = await fetch(browser.runtime.getURL("_locales/en/messages.json"));
            if (!enRes.ok) throw new Error(`HTTP ${enRes.status}`);
            const enMessages = await enRes.json();

            let targetMessages = {};
            if (!isNew) {
                const locRes = await fetch(browser.runtime.getURL(`_locales/${localeCode}/messages.json`));
                if (!locRes.ok) throw new Error(`HTTP ${locRes.status}`);
                targetMessages = await locRes.json();
            }

            const missing = computeMissingKeys(enMessages, targetMessages);
            const count = Object.keys(missing).length;
            if (count === 0) {
                setExportStatus(_("TRANSLATIONS_EXPORT_COMPLETE", [localeCode]), false);
                return { count: 0, missing, filename: null };
            }

            const filename = isNew ? "BAIM_messages_template.json" : `BAIM_missing_keys_${localeCode}.json`;
            download(JSON.stringify(missing, null, 2) + "\n", filename, openAsText);
            const label = isNew ? _("TRANSLATIONS_EXPORT_NEW") : localeCode;
            setExportStatus(_("TRANSLATIONS_EXPORT_DONE", [String(count), label]), false);
            return { count, missing, filename };
        } catch (err) {
            console.error("[BAIM options] Failed to export missing translation keys:", err);
            setExportStatus(_("TRANSLATIONS_EXPORT_FAILED"), true);
            return { count: -1, missing: null, filename: null, error: err };
        }
    }

    opts.i18nExport = Object.freeze({
        computeMissingKeys,
        exportMissingKeys,
    });
})();

window.onhashchange = function () {
    clearOptionsSearch();
    var section,
        args = [],
        menu = $("nav_menu"),
        old = (menu && menu.active && menu.active.hash.slice(1)) || "settings",
        hash = location.hash.slice(1) || "settings";
    if (hash.indexOf("/") > -1) {
        args = hash.split("/");
        hash = args.shift();
    }
    section = $(hash + "_sec") || $("settings_sec");
    if (!section.lng_loaded)
        if (hash === "sieve") {
            readPrefs(["sieve", "sieveBase", "sieveUpdate", "sieveMeta", "sieveBackup"])
            .then(async () => {
                await SieveUI.resolveSieveBase?.();
                SieveUI.load();
                $("sieve_search").focus();
            })
            .catch(err => {
                console.error("[BAIM options] Failed to load sieve:", err);
            });
        } else if (hash === "grants")
            section.querySelector(".action_buttons").onclick = function (e) {
                const btn = e.target.closest("[data-action]");
                if (btn && btn.dataset.action === "show-details") {
                    $("grants_help").style.display = $("grants_help").style.display === "block" ? "none" : "block";
                }
            };
        else if (hash === "info") {
            if (args[0]) $(args[0] === "0" ? "app_installed" : "app_updated").style.display = "block";
            const localesTable = $("locales_table");
            if (localesTable && !localesTable.dataset.loaded) {
                localesTable.dataset.loaded = "1";
                fetch(browser.runtime.getURL("data/locales.json"))
                .then(response => {
                    if (!response.ok) throw new Error(`HTTP ${response.status}`);
                    return response.json();
                })
                .then(locales_json => {
                    var alpha2,
                        td2,
                        locales = [];
                    var lng_map = function (el, idx) {
                        el.name = (el.name || el.fullname || "") + (el.fullname && el.name ? " (" + el.fullname + ")" : "") || el.email || el.web;
                        if (idx) td2.nodes.push(", ");
                        if (el.email) {
                            td2.nodes.push({ tag: "a", attrs: { href: "mailto:" + el.email }, text: el.name });
                        } else if (el.web) {
                            td2.nodes.push({ tag: "a", attrs: { href: el.web, target: "_blank", rel: "noopener noreferrer" }, text: el.name });
                        } else {
                            td2.nodes.push(el.name);
                        }
                    };
                    if (!locales_json) return;
                    const exportSel = $("locale_export_select");
                    let defaultExportLocale = "";
                    if (exportSel) exportSel.textContent = "";
                    for (alpha2 in locales_json) {
                        if (alpha2 === "_") continue;
                        const entry = locales_json[alpha2];
                        const pct = typeof entry["%"] === "number" ? entry["%"] : null;
                        td2 = { tag: "td" };
                        locales.push({
                            tag: "tr",
                            nodes: [
                                {
                                    tag: "td",
                                    attrs: pct !== null ? { title: pct + "%" } : null,
                                    text: alpha2 + ", " + entry.name,
                                },
                                {
                                    tag: "td",
                                    attrs: { class: "locale_pct" },
                                    text: pct !== null ? pct + "%" : "",
                                },
                                td2,
                            ],
                        });
                        if (entry.translators) {
                            td2.nodes = [];
                            entry.translators.forEach(lng_map);
                        } else td2.text = _("TRANSLATOR_ANON");

                        if (exportSel) {
                            const opt = document.createElement("option");
                            opt.value = alpha2;
                            opt.textContent = pct !== null
                                ? `${alpha2} — ${entry.name} (${pct}%)`
                                : `${alpha2} — ${entry.name}`;
                            exportSel.appendChild(opt);
                            if (!defaultExportLocale && pct !== null && pct < 100) {
                                defaultExportLocale = alpha2;
                            }
                        }
                    }
                    if (exportSel) {
                        const newOpt = document.createElement("option");
                        newOpt.value = "__new__";
                        newOpt.textContent = _("TRANSLATIONS_EXPORT_NEW");
                        exportSel.appendChild(newOpt);
                        exportSel.value = defaultExportLocale || "__new__";
                    }
                    buildNodes(localesTable, locales);
                })
                .catch(err => {
                    delete localesTable.dataset.loaded;
                    console.error("[BAIM options] Failed to load locale list:", err);
                });
            }
        }
    if (old !== hash && (old = $(old + "_sec"))) old.style.display = "none";
    if (section) {
        section.style.display = "";
    }
    menu.active = syncTabSelection($(hash + "_sec") ? hash : "settings");
    if ($(hash + "_sec") && cfg?.ui?.optionsSection !== hash) {
        if (cfg?.ui) cfg.ui.optionsSection = hash;
        patchPrefs({ ui: { optionsSection: hash } }).catch(err => {
            console.error("[BAIM options] Failed to save active tab:", err);
        });
    }
};

window.addEventListener(
    "load",
    async function () {
        let manifest = browser.runtime.getManifest();
        app.shortName = manifest.short_name || "BAIM";
        app.name = _("APP_NAME") || manifest.name;
        app.version = manifest.version;

        document.title = `:: ${app.name} ::`;
        var tmp = $("app_version");
        tmp.textContent = `${app.shortName} v${app.version}`;
        const infoHeading = document.querySelector("#info_sec > h2") || document.querySelector("#info_sec > h3");
        if (infoHeading) infoHeading.textContent = `${app.name} v${app.version}`;
        $("options_error")?.addEventListener("click", clearOptionsError);
        $("options_notice")?.addEventListener("click", clearOptionsNotice);
        $("ui_theme")?.addEventListener("change", function () {
            BAIM.options.theme.apply(this.value);
        });

        applyDocumentLocale();
        var menu = $("nav_menu");
        BAIM.options.massDownload?.initOptionsTab($("mass-download_sec"));
        processLNG(document.querySelectorAll('body'));
        $("locale_export_btn")?.addEventListener("click", function (e) {
            const sel = $("locale_export_select");
            if (!sel || !sel.value) return;
            BAIM.options.i18nExport.exportMissingKeys(sel.value, { openAsText: Boolean(e.ctrlKey || e.metaKey) });
        });
        BAIM.options.settingsIO.init();
        BAIM.options.shortcutsUI.init();
        BAIM.options.toolbarUI?.init();
        BAIM.options.sieveUpdateUI.init();
        BAIM.options.sieveTestUI?.init();

        $("save_rules_add")?.addEventListener("click", function () {
            const list = $("save_rules_list");
            if (!list) return;
            const row = createSaveRuleRow("", "");
            list.appendChild(row);
            row.querySelector(".save_rule_host")?.focus();
            markDirty("saveRules");
        });
        $("save_rules_list")?.addEventListener("click", function (e) {
            const btn = e.target.closest(".save_rule_remove");
            if (!btn) return;
            btn.closest(".save_rule_row")?.remove();
            markDirty("saveRules");
        });
        $("save_rules_list")?.addEventListener("input", function () {
            markDirty("saveRules");
        });

        initHeaderPermissions();
        $("hz_history")?.addEventListener("change", function () {
            if (this.checked) {
                requestHistoryPermission();
            } else {
                refreshHistoryPermissionNote();
            }
        });
        $("hz_history_grant_btn")?.addEventListener("click", function () {
            requestHistoryPermission();
        });
        for (const grantId of ["grants_rules", "grantUrls_rules"]) {
            $(grantId)?.addEventListener("input", function () {
                validateGrantsField(this);
                onValueChange({ target: this });
            });
        }
        window.addEventListener("beforeunload", function (e) {
            if (!hasUnsavedChanges()) return;
            e.preventDefault();
            e.returnValue = "";
        });
        browser.permissions?.onAdded?.addListener(refreshHistoryPermissionNote);
        browser.permissions?.onRemoved?.addListener(refreshHistoryPermissionNote);
        if ((tmp = document.querySelectorAll('input[type="color"] + output + input[type="range"], textarea[name="tls_sendToHosts"]'))) {
            var range_onchange = function () {
                this.parentNode.firstElementChild.style.opacity = this.value;
            };
            [].forEach.call(tmp, function (el) {
                if (el.nodeName === "TEXTAREA")
                    el.oninput = function () {
                        this.rows = Math.min((this.value.match(/(?:\n|\r\n?)/g) || []).length + 1, 10);
                    };
                else el.onchange = range_onchange;
            });
        }
        menu.onclick = function (e) {
            const tab = e.target.closest('a[href^="#"]');
            if (tab && tab.hash) {
                e.preventDefault();
                clearOptionsSearch();
                location.hash = tab.hash;
            }
        };
        menu.addEventListener("keydown", function (e) {
            const tab = e.target.closest('[role="tab"]');
            if (!tab) return;
            const tabs = Array.from(menu.querySelectorAll('[role="tab"]'));
            const idx = tabs.indexOf(tab);
            if (idx < 0) return;
            let nextIdx = -1;
            if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
            else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + tabs.length) % tabs.length;
            else if (e.key === "Home") nextIdx = 0;
            else if (e.key === "End") nextIdx = tabs.length - 1;
            if (nextIdx >= 0) {
                e.preventDefault();
                const nextTab = tabs[nextIdx];
                clearOptionsSearch();
                location.hash = nextTab.hash;
                nextTab.focus();
            }
        });

        $("options_search").onkeydown = function (e) {
            if (e.code === 'Escape') {
                if (this.value) {
                    clearOptionsSearch();
                } else {
                    this.blur();
                }
            } else if (e.code === 'Enter') {
                clearTimeout(this.timer);
                optionsPageSearch();
            }
        };
        $("options_search").oninput = function () {
            clearTimeout(this.timer);
            $("clear_options_search").style.visibility = this.value ? "visible" : "hidden";
            if (!this.value.trim()) {
                clearOptionsSearch();
            } else {
                this.timer = setTimeout(optionsPageSearch, 200);
            }
        };
        $("clear_options_search").addEventListener("click", function () {
            clearOptionsSearch();
            $("options_search").focus();
        });

        document.forms[0].addEventListener(
            "contextmenu",
            function (e) {
                e.stopPropagation();
                var t = e.target;
                if (t.classList.contains("checkbox")) t = t.previousElementSibling;
                if (!t.name || t.name.indexOf("_") === -1) return;
                if (e.ctrlKey) {
                    e.preventDefault();
                    setDefault(t);
                    document.forms[0].onchange({ target: t });
                } else if (e.shiftKey && t.name.indexOf("_") > -1) {
                    e.preventDefault();
                    t = t.name.split("_");
                    e = {};
                    const raw = cfg?.[t[0]];
                    let parsed = raw;
                    if (typeof raw === "string") {
                        try {
                            parsed = JSON.parse(raw);
                        } catch {
                            parsed = raw;
                        }
                    }
                    if (t[1]) {
                        const key = t[0] === "keys" ? t[1].replace("-", "_") : t[1];
                        e[t[0]] = {};
                        e[t[0]][key] = parsed?.[key];
                    } else e[t[0]] = parsed;
                    showOptionsNotice(JSON.stringify(e));
                }
            },
            false
        );
        document.forms[0].onchange = onValueChange;
        document.forms[0].addEventListener("input", onValueChange, false);
        $("save_button").addEventListener(
            "click",
            async function (e) {
                e.preventDefault();
                const saved = await save();
                if (!saved) {
                    color_trans(this, "red");
                    return;
                }
                color_trans(this, "green");
                this.classList.remove("alert");
            },
            false
        );
        var menu_button = $("menu_button");
        var menu_dropdown = $("menu_dropdown");
        menu_button.addEventListener("click", function (e) {
            e.stopPropagation();
            const isOpen = menu_dropdown.classList.toggle("open");
            menu_button.setAttribute("aria-expanded", isOpen ? "true" : "false");
        });
        document.addEventListener("click", function (e) {
            if (!e.target.closest("#menu_wrap")) {
                menu_dropdown.classList.remove("open");
                menu_button.setAttribute("aria-expanded", "false");
            }
        });
        menu_dropdown.addEventListener("click", async function (e) {
            var btn = e.target.closest("button[data-action]");
            if (!btn) return;
            var action = btn.dataset.action;
            menu_dropdown.classList.remove("open");
            menu_button.setAttribute("aria-expanded", "false");
            switch (action) {
                case "prefs-import":
                    BAIM.options.settingsIO.closeExportDialog({ restoreFocus: false });
                    ImprtHandler(_("SC_PREFS"), BAIM.options.settingsIO.importSettings, { overwrite: 1, triggerEl: menu_button });
                    break;
                case "prefs-export":
                    await BAIM.options.settingsIO.openExportDialog(menu_button);
                    break;
                case "prefs-reset": {
                    if (!window.confirm(_("RESET_CONFIRM"))) {
                        return;
                    }
                    const res = await patchPrefs({}, { replace: true });
                    if (!res.ok) {
                        showOptionsError(res.message || _("RESET_FAILED"));
                        console.error("[BAIM options] Reset failed:", res.error);
                        return;
                    }
                    clearOptionsError();
                    await readPrefs();
                    load();
                    BAIM.options.theme.apply(cfg.ui?.theme);
                    applyCustomCssOptions();
                    if (SieveUI.loaded && typeof SieveUI.reloadFromCfg === "function") {
                        SieveUI.reloadFromCfg();
                    }
                    updateSavedValues();
                    $("save_button").classList.remove("alert");
                    showOptionsNotice(_("RESET_DONE"));
                    break;
                }
            }
        });

        document.querySelectorAll(".expand").forEach(el => el.addEventListener("click", e => e.target.classList.add("expanded")));
        [].forEach.call(document.body.querySelectorAll(".action_buttons") || [], function (el) {
            el.onmousedown = function (e) {
                e.preventDefault();
            };
        });

        await readPrefs();
        BAIM.options.theme.apply(cfg.ui?.theme);
        load();
        updateSavedValues();
        applyCustomCssOptions();
        BAIM.options.sieveUpdateUI.checkRemoteStatus();

        browser.runtime.onMessage.addListener(function (message) {
            if (!message || message.cmd !== MSG.PREFS_CHANGED || !Array.isArray(message.changed)) return;
            const hasUi = message.changed.includes("ui") || message.changed.includes("ui.theme");
            const hasTls = message.changed.includes("tls");
            const hasMd = message.changed.includes("md") || message.changed.some(k => k.startsWith("md."));
            const hasSieveState = message.changed.some(k => ["sieveBase", "sieveUpdate", "sieveMeta", "sieveBackup"].includes(k));
            if (hasUi || hasTls || hasMd || hasSieveState) {
                const keys = [];
                if (hasUi) keys.push("ui");
                if (hasTls) keys.push("tls");
                if (hasMd) keys.push("md");
                if (hasSieveState) keys.push("sieveBase", "sieveUpdate", "sieveMeta", "sieveBackup");
                readPrefs(keys).then(() => {
                    if (hasUi) {
                        BAIM.options.theme.apply(cfg.ui?.theme);
                        const themeSel = $("ui_theme");
                        if (themeSel && !input_changes["ui_theme"] && cfg.ui?.theme) {
                            themeSel.value = themeSel.defValue = cfg.ui.theme;
                        }
                    }
                    if (hasTls) {
                        const consentEl = $("tls_sieveConsent");
                        if (consentEl && !input_changes["tls_sieveConsent"]) {
                            consentEl.checked = consentEl.defChecked = !!cfg.tls?.sieveConsent;
                        }
                    }
                    if (hasMd && !Object.keys(input_changes).some(k => k.startsWith("md_"))) {
                        const mdSec = $("mass-download_sec");
                        if (mdSec && cfg.md) {
                            BAIM.options.massDownload?.applyToDom(mdSec, cfg.md);
                        }
                    }
                    if (hasSieveState) {
                        BAIM.options.sieveUpdateUI?.refreshConflictBanner();
                        BAIM.options.sieveUpdateUI?.refreshUndoState();
                        if (typeof SieveUI !== "undefined") {
                            if (typeof SieveUI.resolveSieveBase === "function") {
                                SieveUI.resolveSieveBase().then(() => {
                                    if (SieveUI.loaded && SieveUI.activeFilters?.has("modified")) {
                                        SieveUI.search();
                                    }
                                });
                            }
                            if (typeof SieveUI.updateDateDisplay === "function") {
                                SieveUI.updateDateDisplay();
                            }
                        }
                    }
                }).catch(err => console.error("[BAIM options] Failed to refresh changed prefs:", err));
            }
        });

        const savedSection = cfg.ui?.optionsSection;
        if (!location.hash.slice(1) && savedSection && $(savedSection + "_sec")) {
            location.hash = savedSection;
        }

        window.onhashchange();
        document.body.style.display = "";
    },
    false
);

document.addEventListener("keydown", function (e) {
    if (e.code === "KeyS" && (e.ctrlKey || e.metaKey)) {
        if (e.target && e.target.nodeName === "INPUT" && e.target.name?.startsWith("keys_")) return;
        e.preventDefault();
        $("save_button").click();
    }
}, true);
