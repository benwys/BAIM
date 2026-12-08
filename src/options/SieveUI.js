"use strict";

var sieve_sec,
    sieve_container,
    SieveUI = {
        loaded: false,
        lastClicked: null,
        lastXY: [],
        cntr: 0,
        sieve: {},
        sieveBase: null,
        sieveBaseStatus: "pending",
        sieveBaseSha: "",
        bundledSieveCache: null,
        bundledMetaCache: null,
        activeFilters: new Set(),
        lastError: "",
        init: function () {
            this.loaded = true;
            this.search_f = document.getElementById("sieve_search");
            this.info_container = sieve_sec.querySelector(".container_info");
            this.countRules();
            this.checkUpdate();
            this.search_f.onkeydown = function (e) {
                clearTimeout(this.timer);
                if (e.keyCode === 27) {
                    this.value = "";
                    SieveUI.search();
                    e.preventDefault();
                    return;
                } else if (e.keyCode === 13) {
                    e.preventDefault();
                    SieveUI.search();
                    var visibles = document.querySelectorAll("#sieve_container > div:not(.hidden)");
                    if (visibles.length === 1) {
                        const isOpen = SieveUI.setRowOpened(visibles[0], !visibles[0].classList.contains("opened"));
                        if (isOpen && !visibles[0].lastElementChild.textContent) SieveUI.genData(visibles[0]);
                    }
                    return;
                }
                if (e.which >= 33 && e.which <= 40) return;
                this.timer = setTimeout(SieveUI.search, 200);
            };
            document.querySelector(".clear_search").addEventListener("click", function () {
                SieveUI.search_f.value = "";
                SieveUI.search_f.focus();
                SieveUI.search();
            });
            document.addEventListener("keydown", function (e) {
                if (document.location.hash !== "#sieve") return;
                let t = e.target;
                if (
                    e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
                    (e.key === "ArrowUp" || e.key === "ArrowDown") &&
                    t && t.dataset?.action === "rule" && !t.isContentEditable
                ) {
                    const row = t.closest("#sieve_container > div");
                    if (row) {
                        e.preventDefault();
                        SieveUI.moveRowByKey(row, e.key === "ArrowUp" ? -1 : 1);
                    }
                    return;
                }
                if (e.shiftKey || e.altKey) return;
                if (t.nodeName === "SPAN" && t.isContentEditable && (e.key === "Escape" || e.key === "Enter")) {
                    e.preventDefault();
                    let rname = t.textContent.trim();
                    if (
                        e.key === "Escape" &&
                        rname === "" &&
                        t.nextElementSibling.textContent &&
                        [].every.call(t.parentNode.querySelectorAll('input[type="text"], textarea, pre'), function (el) {
                            const val = el.env?.editor ? el.env.editor.getValue() : (el.value ?? "");
                            return val.trim() === "";
                        })
                    ) {
                        SieveUI.destroyEditors(t.parentNode);
                        t.parentNode.parentNode.removeChild(t.parentNode);
                        SieveUI.countRules();

                    } else {
                        if (e.key === "Escape" && t.parentNode.rule) {
                            rname = t.parentNode.rule;
                        }

                        if (rname) {
                            rname = rname.replace(/[\s,\r\n]+/g, "_").substring(0, 50);
                        if (t.parentNode.rule !== rname) {
                            if (SieveUI.sieve[rname]) {
                                color_trans(t, "red");
                                return;
                            }
                            if (t.parentNode.rule && SieveUI.sieve[t.parentNode.rule]) {
                                SieveUI.sieve[rname] = SieveUI.sieve[t.parentNode.rule];
                                delete SieveUI.sieve[t.parentNode.rule];
                            }
                            if (typeof markDirty === "function") markDirty("sieve");
                            else $("save_button").classList.add("alert");
                        }
                        t.textContent = t.parentNode.rule = rname;
                        t.removeAttribute("aria-label");
                        t.contentEditable = false;
                        t.className = "";
                        if (e.key === "Enter") {
                            t = t.parentNode.querySelector('input[type="text"]');
                            if (t) t.focus();
                            }
                        }
                    }
                } else if (e.code === "KeyI" && (e.ctrlKey || e.metaKey) || e.key === "Insert" && !(e.ctrlKey || e.metaKey || e.shiftKey)) {
                    e.preventDefault();
                    document.querySelector("[data-action='import-rules']").click();
                } else if (e.code === "KeyE" && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    SieveUI.export();
                } else if (e.code === "Space" && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    SieveUI.disable();
                } else if (e.key === "Delete" && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    SieveUI.remove();
                } else if (t.isContentEditable || t.nodeName === "INPUT" || t.nodeName === "TEXTAREA") {
                    return;
                } else if ((e.key === "Enter" || e.key === " ") && t.dataset?.action === "rule") {
                    e.preventDefault();
                    t.click();
                } else if (e.key === "Escape" && !(e.ctrlKey || e.metaKey)) {
                    sieve_container.querySelectorAll("div.selected").forEach(el => el.classList.remove("selected"));
                } else if (e.key === "Delete" && !(e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    SieveUI.remove();
                }
            });
            sieve_container.onmousedown = SieveUI.move;
            sieve_container.onclick = SieveUI.click;
            sieve_container.oncontextmenu = SieveUI.rightClick;
            sieve_sec.querySelector(".action_buttons").onclick = function (e) {
                const actionBtn = e.target.closest("[data-action]");
                if (!actionBtn) return;
                switch (actionBtn.dataset.action) {
                    case "●":
                        SieveUI.select("add");
                        break;
                    case "○":
                        SieveUI.select("remove");
                        break;
                    case "◐":
                        SieveUI.select("toggle");
                        break;
                    case "new-rule":
                        SieveUI.add();
                        break;
                    case "delete-rules":
                        SieveUI.remove();
                        break;
                    case "toggle-rules":
                        SieveUI.disable();
                        break;
                    case "import-rules":
                        ImprtHandler(_("NAV_SIEVE"), SieveUI.importViaPreview, { rawTextOnly: true, clear: 1, overwrite: 1 });
                        break;
                    case "export-rules":
                        SieveUI.export(e);
                        break;
                    case "copy-rules":
                        SieveUI.export(e, null, true);
                        break;
                    case "update-rules":
                        SieveUI.update();
                        break;
                    case "undo-rules":
                        if (BAIM.options.sieveUpdateUI) BAIM.options.sieveUpdateUI.undo();
                        break;
                    case "show-details":
                        var t = $("sieve_tips").style;
                        t.display = "none" === t.display ? "block" : "none";
                }
            };
            $("sieve_filter_chips")?.addEventListener("click", async function (e) {
                const clearBtn = e.target.closest("#sieve_filter_clear");
                if (clearBtn) {
                    SieveUI.activeFilters.clear();
                    SieveUI.syncFilterChipsUI();
                    SieveUI.search();
                    return;
                }
                const chip = e.target.closest(".sieve_chip[data-filter]");
                if (!chip) return;
                const key = chip.dataset.filter;
                if (SieveUI.activeFilters.has(key)) {
                    SieveUI.activeFilters.delete(key);
                } else {
                    if (key === "modified") {
                        await SieveUI.resolveSieveBase();
                    }
                    SieveUI.activeFilters.add(key);
                }
                SieveUI.syncFilterChipsUI();
                SieveUI.search();
            });
            SieveUI.syncFilterChipsUI();
            SieveUI.updateDateDisplay();
            BAIM.options.sieveUpdateUI?.refreshConflictBanner();
            BAIM.options.sieveUpdateUI?.refreshUndoState();
        },
        getSieveDate: function () {
            const metaDate = typeof cfg?.sieveMeta?.date === "string" ? cfg.sieveMeta.date.trim() : "";
            if (/^\d{4}-\d{2}-\d{2}/.test(metaDate)) {
                return metaDate.slice(0, 10);
            }
            const source = (SieveUI.sieve && Object.keys(SieveUI.sieve).length) ? SieveUI.sieve : (cfg?.sieve || {});
            for (const [name, rule] of Object.entries(source)) {
                if (rule && typeof rule === "object" && rule.link === "^sieve_date$") {
                    const match = /(\d{4}-\d{2}-\d{2})/.exec(name) || /(\d{4}-\d{2}-\d{2})/.exec(rule.note || "");
                    return match ? match[1] : name.trim();
                }
            }
            return "";
        },
        updateDateDisplay: function () {
            const el = $("sieve_date");
            if (!el) return;
            const date = SieveUI.getSieveDate();
            el.textContent = date || "";
        },
        getExportFilename: function (singleRuleName) {
            const now = new Date();
            const yyyy = String(now.getFullYear());
            const mm = String(now.getMonth() + 1).padStart(2, "0");
            const dd = String(now.getDate()).padStart(2, "0");
            const dateStr = `${yyyy}-${mm}-${dd}`;
            const prefix = app.shortName || "BAIM";
            if (singleRuleName) {
                const safeRule = String(singleRuleName).replace(/[^\w.-]+/g, "_");
                return `${prefix}_${safeRule}_${dateStr}.json`;
            }
            return `${prefix}_sieve_${dateStr}.json`;
        },
        importViaPreview: async function (rawText, options) {
            const text = typeof rawText === "string" ? rawText : JSON.stringify(rawText);
            if (BAIM.options.sieveUpdateUI) {
                const res = await BAIM.options.sieveUpdateUI.openPreview({ source: "file", text });
                if (res && !res.unsupported) {
                    return res.ok ? "preview" : false;
                }
            }
            let parsed;
            try {
                parsed = typeof rawText === "string" ? JSON.parse(rawText) : rawText;
            } catch (err) {
                console.error("[BAIM options] Invalid sieve JSON:", err);
                if (typeof showOptionsError === "function") showOptionsError(_("INVALIDFORMAT"));
                return false;
            }
            return SieveUI.load(parsed, options);
        },
        destroyEditors: function (rootEl) {
            if (!rootEl) return;
            if (rootEl._valTimer) {
                clearTimeout(rootEl._valTimer);
                rootEl._valTimer = null;
            }
            const rowsWithTimers = rootEl.querySelectorAll ? rootEl.querySelectorAll("#sieve_container > div") : [];
            for (let i = 0; i < rowsWithTimers.length; ++i) {
                if (rowsWithTimers[i]._valTimer) {
                    clearTimeout(rowsWithTimers[i]._valTimer);
                    rowsWithTimers[i]._valTimer = null;
                }
            }
            const pres = rootEl.querySelectorAll("pre");
            for (let i = 0; i < pres.length; ++i) {
                const editor = pres[i].env?.editor;
                if (editor) {
                    try {
                        editor.destroy();
                    } catch (err) {
                        console.warn("[BAIM options] Failed to destroy Ace editor:", err);
                    }
                    if (pres[i].env) delete pres[i].env.editor;
                }
            }
        },
        reloadFromCfg: function () {
            if (!this.loaded || !sieve_container) return;
            this.load(cfg?.sieve || {}, { clear: true, overwrite: true });
            this.resolveSieveBase().then(() => {
                if (this.hasActiveFilter()) {
                    this.search();
                }
            });
        },
        isRuleRowBlank: function (row) {
            if (!row || row.rule) return false;
            const form = row.querySelector(":scope > [data-form]");
            if (!form || !form.textContent) return false;
            const fields = row.querySelectorAll("[data-name]");
            for (let j = 0; j < fields.length; ++j) {
                const el = fields[j];
                if (el.nodeName === "PRE") {
                    const val = el.env?.editor ? el.env.editor.getValue() : "";
                    if (val.trim() !== "") return false;
                } else if (el.type === "checkbox") {
                    if (el.checked) return false;
                } else if (typeof el.value === "string" && el.value.trim() !== "") {
                    return false;
                }
            }
            return true;
        },
        load: function (local_sieve, options) {
            if (local_sieve === undefined && SieveUI.loaded) return;
            if (local_sieve !== undefined && local_sieve !== null) {
                if (typeof local_sieve !== "object" || Array.isArray(local_sieve)) return false;
                if (!options?.clear && !Object.keys(local_sieve).length) return false;
            }
            try {
                var ignored_rules, name, rule, sfrag, visible_rules, i;
                sieve_sec = $("sieve_sec");
                sieve_container = $("sieve_container");
                if (local_sieve) ignored_rules = [];
                else local_sieve = cfg.sieve || {};
                if (options && options.clear) {
                    SieveUI.destroyEditors(sieve_container);
                    sieve_container.textContent = "";
                    SieveUI.sieve = {};
                }
                if (Object.keys(local_sieve).length) {
                    sfrag = document.createDocumentFragment();
                    visible_rules = {};
                    i = sieve_container.childElementCount;
                    while (i--) {
                        rule = sieve_container.children[i];
                        if (rule.rule) visible_rules[rule.rule] = rule;
                    }
                    for (name in local_sieve) {
                        if (visible_rules[name] && options && !options.overwrite) {
                            ignored_rules.push(name);
                            continue;
                        }
                        rule = SieveUI.genEntry(name, local_sieve[name], visible_rules[name]?.classList.contains("opened"));
                        if (visible_rules[name]) {
                            SieveUI.destroyEditors(visible_rules[name]);
                            sieve_container.replaceChild(rule, visible_rules[name]);
                        } else sfrag.appendChild(rule);
                        SieveUI.sieve[name] = local_sieve[name];
                    }
                    if (sfrag.childNodes.length)
                        if (sieve_container.firstElementChild) sieve_container.insertBefore(sfrag, sieve_container.firstElementChild);
                        else sieve_container.appendChild(sfrag);
                }
                if (SieveUI.loaded) {
                    SieveUI.countRules();
                    const prepared = SieveUI.prepareRules();
                    if (prepared) SieveUI.sieve = prepared;
                } else SieveUI.sieve = local_sieve;
                if (ignored_rules && ignored_rules.length) console.log("[BAIM options] Ignored rules:", ignored_rules);
            } catch (ex) {
                console.error("[BAIM options]", ex);
            }
            if (!SieveUI.loaded) SieveUI.init();
        },
        prepareRules: function (ignore_dupes) {
            SieveUI.lastError = "";
            var rgxWhitespace = /\s+/g,
                output = {},
                dupes = [],
                rules = sieve_sec.querySelectorAll("#sieve_container > div");
            for (let i = 0; i < rules.length; ++i) {
                const rule = rules[i].querySelector(":scope > [data-action='rule']");
                if (!rule) continue;
                const opt_name = rule.textContent.trim().replace(rgxWhitespace, " ");
                rule.textContent = opt_name;
                if (!opt_name) {
                    if (SieveUI.isRuleRowBlank(rules[i])) continue;
                    SieveUI.lastError = _("SIV_ERR_EMPTYNAME");
                    if (typeof showOptionsError === "function") showOptionsError(SieveUI.lastError);
                    rule.contentEditable = true;
                    rule.focus();
                    return null;
                }
                if (!ignore_dupes && output[opt_name]) dupes.push(opt_name.replace(/[[\]{}()*+?.\\^$|]/g, "\\$&"));
                output[opt_name] = true;
            }
            if (!ignore_dupes && dupes.length) {
                SieveUI.lastError = _("SIV_ERR_DUPENAME");
                if (typeof showOptionsError === "function") showOptionsError(SieveUI.lastError);
                SieveUI.search_f.value = dupes
                    .filter(function (el, idx, s) {
                        return s.indexOf(el, idx + 1) < 0;
                    })
                    .join("|");
                SieveUI.search();
                return null;
            }
            output = {};
            for (let i = 0; i < rules.length; ++i) {
                let opt_name = rules[i].querySelector(":scope > [data-action='rule']").textContent;
                if (!opt_name) continue;
                output[opt_name] = {};
                let rule = output[opt_name];
                if (rules[i].classList.contains("disabled")) rule.off = 1;

                const params = rules[i].querySelectorAll("[data-name]");
                if (!params.length) {
                    if (SieveUI.sieve[rules[i].rule]) {
                        rule = SieveUI.sieve[rules[i].rule];
                        if (rules[i].classList.contains("disabled")) rule.off = 1;
                        else delete rule.off;
                        output[opt_name] = rule;
                        if (rules[i].rule === opt_name) rules[i].rule = opt_name;
                    }
                    continue;
                }

                rules[i].rule = opt_name;
                for (let j = 0; j < params.length; ++j) {
                    let name = params[j].dataset.name;
                    switch (name) {
                        case "useimg":
                            if (params[j].checked) rule[name] = 1;
                            break;
                        case "note":
                            params[j].value = params[j].value.trim();
                            rule[name] = params[j].value.replace(/\r\n?/g, "\n");
                            break;
                        case "link":
                        case "url":
                        case "res":
                        case "img":
                        case "to": {
                            let value = params[j].env?.editor?.getValue();
                            if (typeof value === "string" && value !== "") {
                                rule[name] = value.replace(/\r\n?/g, "\n");
                            }
                            break;
                        }
                        case "link_ci":
                        case "img_ci":
                        case "link_dc":
                        case "img_dc":
                        case "link_loop":
                        case "img_loop":
                            opt_name = name.split("_");
                            name = opt_name[1];
                            opt_name = opt_name[0];
                            if (rule[opt_name] && params[j].checked) {
                                opt_name = (rule[name] || 0) | (opt_name === "link" ? 1 : 2);
                                if (opt_name) rule[name] = opt_name;
                            }
                            break;
                    }
                }
            }
            return output;
        },
        isPlainObj: function (val) {
            if (val === null || typeof val !== "object") return false;
            if (Object.prototype.toString.call(val) !== "[object Object]") return false;
            const proto = Object.getPrototypeOf(val);
            return proto === null || Object.getPrototypeOf(proto) === null;
        },
        isBundledRef: function (val) {
            if (!this.isPlainObj(val)) return false;
            const keys = Object.keys(val);
            return keys.length === 1 && keys[0] === "$bundledRef" &&
                typeof val.$bundledRef === "string" && /^[0-9a-f]{64}$/i.test(val.$bundledRef);
        },
        sha256Text: async function (text) {
            if (!globalThis.crypto?.subtle?.digest) return "";
            const bytes = new TextEncoder().encode(String(text));
            const buf = await globalThis.crypto.subtle.digest("SHA-256", bytes);
            return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, "0")).join("");
        },
        sha256Sieve: async function (sieveObj) {
            if (!this.isPlainObj(sieveObj) || this.isBundledRef(sieveObj)) return "";
            return this.sha256Text(`${JSON.stringify(sieveObj, null, 2)}\n`);
        },
        cloneSieveMap: function (map) {
            if (!this.isPlainObj(map)) return null;
            const out = Object.create(null);
            for (const [k, v] of Object.entries(map)) {
                out[k] = this.isPlainObj(v) ? Object.assign({}, v) : v;
            }
            return out;
        },
        loadBundledSnapshot: async function () {
            if (!this.bundledSieveCache) {
                const resp = await fetch(browser.runtime.getURL("data/sieve.json"));
                if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                this.bundledSieveCache = await resp.json();
            }
            if (!this.bundledMetaCache) {
                try {
                    const metaResp = await fetch(browser.runtime.getURL("data/sieve-meta.json"));
                    if (metaResp.ok) {
                        this.bundledMetaCache = await metaResp.json();
                    }
                } catch (err) {
                    console.warn("[BAIM options] Failed to load bundled sieve metadata:", err);
                }
            }
            return { bundledObj: this.bundledSieveCache, bundledMeta: this.bundledMetaCache };
        },
        syncBaseNoticeUI: function () {
            const el = $("sieve_base_notice");
            if (!el) return;
            el.hidden = !(this.activeFilters.has("modified") && this.sieveBaseStatus === "unresolved");
        },
        resolveSieveBase: async function () {
            const rawBase = cfg?.sieveBase;
            if (this.isPlainObj(rawBase) && !this.isBundledRef(rawBase) && Object.keys(rawBase).length > 0) {
                this.sieveBase = this.cloneSieveMap(rawBase);
                this.sieveBaseSha = "";
                this.sieveBaseStatus = "resolved";
                this.syncBaseNoticeUI();
                return this.sieveBase;
            }
            if (this.isBundledRef(rawBase)) {
                const targetSha = rawBase.$bundledRef.toLowerCase();
                if (this.sieveBase && this.sieveBaseStatus === "resolved" && this.sieveBaseSha === targetSha) {
                    this.syncBaseNoticeUI();
                    return this.sieveBase;
                }
                try {
                    const { bundledObj, bundledMeta } = await this.loadBundledSnapshot();
                    const metaSha = typeof bundledMeta?.sha256 === "string" ? bundledMeta.sha256.trim().toLowerCase() : "";
                    if (
                        (metaSha && metaSha === targetSha) ||
                        (await this.sha256Sieve(bundledObj)) === targetSha
                    ) {
                        this.sieveBase = bundledObj;
                        this.sieveBaseSha = targetSha;
                        this.sieveBaseStatus = "resolved";
                        this.syncBaseNoticeUI();
                        return this.sieveBase;
                    }
                } catch (err) {
                    console.error("[BAIM options] Failed to verify bundled sieve baseline:", err);
                }
                const liveSnapshot = cfg?.sieve;
                if (this.isPlainObj(liveSnapshot) && !this.isBundledRef(liveSnapshot)) {
                    try {
                        if ((await this.sha256Sieve(liveSnapshot)) === targetSha) {
                            this.sieveBase = this.cloneSieveMap(liveSnapshot);
                            this.sieveBaseSha = targetSha;
                            this.sieveBaseStatus = "resolved";
                            this.syncBaseNoticeUI();
                            return this.sieveBase;
                        }
                    } catch (err) {
                        console.error("[BAIM options] Failed to verify live sieve baseline:", err);
                    }
                }
                this.sieveBase = null;
                this.sieveBaseSha = "";
                this.sieveBaseStatus = "unresolved";
                this.syncBaseNoticeUI();
                return null;
            }
            this.sieveBase = null;
            this.sieveBaseSha = "";
            this.sieveBaseStatus = "unresolved";
            this.syncBaseNoticeUI();
            return null;
        },
        hasActiveFilter: function () {
            return Boolean(this.search_f?.value?.trim() || this.activeFilters.size > 0);
        },
        readRowRule: function (row) {
            if (!row) return {};
            const params = row.querySelectorAll("[data-name]");
            if (!params.length) {
                const existing = (SieveUI.sieve && SieveUI.sieve[row.rule]) || (cfg?.sieve && cfg.sieve[row.rule]);
                if (existing && typeof existing === "object") {
                    const copy = Object.assign({}, existing);
                    if (row.classList.contains("disabled")) copy.off = 1;
                    else delete copy.off;
                    return copy;
                }
                return row.classList.contains("disabled") ? { off: 1 } : {};
            }
            const rule = {};
            if (row.classList.contains("disabled")) rule.off = 1;
            for (let j = 0; j < params.length; ++j) {
                const fieldName = params[j].dataset.name;
                switch (fieldName) {
                    case "useimg":
                        if (params[j].checked) rule.useimg = 1;
                        break;
                    case "note": {
                        const val = (params[j].value || "").trim().replace(/\r\n?/g, "\n");
                        if (val) rule.note = val;
                        break;
                    }
                    case "link":
                    case "url":
                    case "res":
                    case "img":
                    case "to": {
                        const val = params[j].env?.editor?.getValue();
                        if (typeof val === "string" && val !== "") {
                            rule[fieldName] = val.replace(/\r\n?/g, "\n");
                        }
                        break;
                    }
                    case "link_ci":
                    case "img_ci":
                    case "link_dc":
                    case "img_dc":
                    case "link_loop":
                    case "img_loop": {
                        const [side, flag] = fieldName.split("_");
                        const bit = side === "img" ? 2 : 1;
                        if (params[j].checked) {
                            rule[flag] = (rule[flag] || 0) | bit;
                        }
                        break;
                    }
                }
            }
            return rule;
        },
        ruleEqualsBase: function (liveRule, baseRule) {
            if (!liveRule || !baseRule) return false;
            const strFields = ["link", "img", "url", "res", "to", "note"];
            for (let i = 0; i < strFields.length; i++) {
                const k = strFields[i];
                const a = typeof liveRule[k] === "string" ? liveRule[k].replace(/\r\n?/g, "\n") : "";
                const b = typeof baseRule[k] === "string" ? baseRule[k].replace(/\r\n?/g, "\n") : "";
                if (k === "note" ? a.trim() !== b.trim() : a !== b) return false;
            }
            const bitFields = ["ci", "dc", "loop"];
            for (let i = 0; i < bitFields.length; i++) {
                const k = bitFields[i];
                if ((Number(liveRule[k]) || 0) !== (Number(baseRule[k]) || 0)) return false;
            }
            if (Boolean(liveRule.useimg) !== Boolean(baseRule.useimg)) return false;
            if (Boolean(liveRule.off) !== Boolean(baseRule.off)) return false;
            return true;
        },
        isRuleModified: function (name, liveRule) {
            if (!name || !this.sieveBase) return false;
            if (liveRule && liveRule.link === "^sieve_date$") return false;
            if (Object.prototype.hasOwnProperty.call(this.sieveBase, name)) {
                return !this.ruleEqualsBase(liveRule, this.sieveBase[name]);
            }
            return !name.startsWith("_");
        },
        isRuleJs: function (liveRule) {
            if (!liveRule || typeof liveRule !== "object") return false;
            return (
                (typeof liveRule.url === "string" && liveRule.url.startsWith(":")) ||
                (typeof liveRule.res === "string" && liveRule.res.startsWith(":")) ||
                (typeof liveRule.to === "string" && liveRule.to.startsWith(":"))
            );
        },
        matchesFilterChips: function (row, name) {
            if (!this.activeFilters.size) return true;
            if (this.activeFilters.has("disabled") && !row.classList.contains("disabled")) {
                return false;
            }
            if (this.activeFilters.has("custom") && !name.startsWith("_")) {
                return false;
            }
            if (this.activeFilters.has("js") || this.activeFilters.has("modified")) {
                const liveRule = this.readRowRule(row);
                if (this.activeFilters.has("js") && !this.isRuleJs(liveRule)) {
                    return false;
                }
                if (this.activeFilters.has("modified") && !this.isRuleModified(name, liveRule)) {
                    return false;
                }
            }
            return true;
        },
        syncFilterChipsUI: function () {
            const bar = $("sieve_filter_chips");
            if (!bar) return;
            for (const chip of bar.querySelectorAll(".sieve_chip[data-filter]")) {
                const active = this.activeFilters.has(chip.dataset.filter);
                chip.classList.toggle("active", active);
                chip.setAttribute("aria-pressed", active ? "true" : "false");
            }
            const clearBtn = $("sieve_filter_clear");
            if (clearBtn) clearBtn.hidden = this.activeFilters.size === 0;
            this.syncBaseNoticeUI();
        },
        localizeFieldLabel: function (field) {
            const map = {
                link: "SIV_FIELD_LINK",
                img: "SIV_FIELD_IMG",
                url: "SIV_FIELD_URL",
                res: "SIV_FIELD_RES",
                to: "SIV_FIELD_TO",
                note: "SIV_FIELD_NOTE",
            };
            return map[field] ? _(map[field]) : "";
        },
        localizeDiagnostic: function (entry) {
            const stage = entry?.stage;
            const raw = String(entry?.message || "");
            if (stage === 4 || /^Invalid\b.*\bregex\b/i.test(raw)) {
                return _("SIV_VAL_INVALID_REGEX");
            }
            if (stage === 5 || /^ReDoS\b/i.test(raw)) {
                return _("SIV_VAL_REDOS");
            }
            if (stage === 6 || /^JS syntax error\b/i.test(raw)) {
                if (typeof entry?.line === "number") {
                    return _("SIV_VAL_JS_SYNTAX_AT", [String(entry.line), String(entry.column ?? 0)]);
                }
                return _("SIV_VAL_JS_SYNTAX");
            }
            if (stage === 3 && /look-alike/i.test(raw)) {
                return _("SIV_VAL_LOOKALIKE");
            }
            if (stage === 2 && /link or img pattern/i.test(raw)) {
                return _("SIV_VAL_NO_MATCHER");
            }
            return _("SIV_VAL_GENERIC");
        },
        validateRow: function (row) {
            if (!row || !row.isConnected) return { ok: true, errors: [], warnings: [] };
            const valEl = row.querySelector(".sieve_inline_validation");
            if (!valEl) return { ok: true, errors: [], warnings: [] };
            const validator = BAIM.lib?.sieveValidate;
            if (!validator || typeof validator.validate !== "function" || this.isRuleRowBlank(row)) {
                for (const fieldEl of row.querySelectorAll("[data-name]")) {
                    fieldEl.classList.remove("sieve_field_error");
                }
                valEl.textContent = "";
                valEl.hidden = true;
                return { ok: true, errors: [], warnings: [] };
            }

            const hdr = row.querySelector(':scope > [data-action="rule"]');
            const rawName = (hdr ? hdr.textContent.trim() : row.rule) || "_draft";
            const liveRule = this.readRowRule(row);
            const result = validator.validate(
                { [rawName]: liveRule },
                { parse: globalThis.acorn || undefined }
            );

            const badFields = new Set();
            for (const err of result.errors || []) {
                if (err.field) badFields.add(err.field);
            }
            for (const fieldEl of row.querySelectorAll("[data-name]")) {
                fieldEl.classList.toggle("sieve_field_error", badFields.has(fieldEl.dataset.name));
            }

            valEl.textContent = "";
            const errPrefix = _("SIV_VALID_ERR_PREFIX");
            const warnPrefix = _("SIV_VALID_WARN_PREFIX");
            let count = 0;

            const appendDiag = (entry, cls, prefix) => {
                const item = document.createElement("div");
                item.className = `sieve_val_item ${cls}`;
                const fieldLabel = this.localizeFieldLabel(entry.field);
                const summary = this.localizeDiagnostic(entry);
                item.textContent = fieldLabel
                    ? `${prefix} (${fieldLabel}): ${summary}`
                    : `${prefix}: ${summary}`;
                if (entry.message) {
                    item.dataset.rawDetail = String(entry.message);
                }
                valEl.appendChild(item);
                count++;
            };

            for (const err of result.errors || []) {
                appendDiag(err, "sieve_val_error", errPrefix);
            }
            for (const warn of result.warnings || []) {
                appendDiag(warn, "sieve_val_warn", warnPrefix);
            }
            valEl.hidden = count === 0;
            return result;
        },
        scheduleValidateRow: function (row) {
            if (!row) return;
            if (row._valTimer) clearTimeout(row._valTimer);
            row._valTimer = setTimeout(() => {
                row._valTimer = null;
                this.validateRow(row);
            }, 100);
        },
        moveRowByKey: function (row, direction) {
            if (!row || !sieve_container || !sieve_container.contains(row)) return false;
            let target = direction < 0 ? row.previousElementSibling : row.nextElementSibling;
            while (target && target.classList.contains("hidden")) {
                target = direction < 0 ? target.previousElementSibling : target.nextElementSibling;
            }
            if (!target) return false;
            if (direction < 0) {
                sieve_container.insertBefore(row, target);
            } else {
                sieve_container.insertBefore(row, target.nextElementSibling);
            }
            const hdr = row.querySelector(':scope > [data-action="rule"]');
            if (hdr) {
                hdr.focus();
                hdr.scrollIntoView?.({ block: "nearest" });
            }
            if (typeof markDirty === "function") markDirty("sieve");
            else $("save_button").classList.add("alert");

            const statusEl = $("sieve_reorder_status");
            if (statusEl) {
                const visible = Array.from(sieve_container.querySelectorAll(":scope > div:not(.hidden)"));
                const pos = visible.indexOf(row) + 1;
                const name = (hdr ? hdr.textContent.trim() : row.rule) || _("SIV_RULE_UNNAMED");
                statusEl.textContent = _("SIV_REORDER_MOVED", [name, String(pos), String(visible.length)]);
            }
            return true;
        },
        getSnapshot: function () {
            const output = {};
            if (!sieve_sec) return Object.assign({}, SieveUI.sieve || cfg?.sieve || {});
            const rules = sieve_sec.querySelectorAll("#sieve_container > div");
            for (let i = 0; i < rules.length; ++i) {
                const row = rules[i];
                const header = row.querySelector(":scope > [data-action='rule']");
                const optName = header ? header.textContent.trim().replace(/\s+/g, " ") : "";
                if (!optName) continue;
                output[optName] = this.readRowRule(row);
            }
            return output;
        },
        countRules: function (msg) {
            const countTotal = sieve_sec.querySelectorAll("#sieve_container > div:not(.hidden)")?.length;
            const countActive = sieve_sec.querySelectorAll("#sieve_container > div:not(.hidden, .disabled)")?.length;
            const cntEl = $("sieve_count");
            cntEl.textContent = `${countTotal} (${countActive})`;
            if (countTotal) {
                this.info_container.style.display = "none";
            } else if (!msg && this.activeFilters.has("modified") && this.sieveBaseStatus === "unresolved") {
                this.info_container.style.display = "none";
            } else {
                const isFiltered = this.hasActiveFilter();
                this.info_container.textContent = _(msg || (isFiltered ? "NOMATCH" : "EMPTY"));
                this.info_container.style.display = "block";
            }
            this.updateDateDisplay();
        },
        genData: function (container, data) {
            ++this.cntr;
            var vals = container.lastChild,
                c = "[" + this.cntr + "]",
                sd = data || this.sieve[container.rule] || {};

            buildNodes(container, [
                {
                    tag: "div", attrs: { class: "action_buttons" },
                    nodes: [
                        { tag: "button", attrs: { type: "button", title: _("SIV_REN_RULE"), "aria-label": _("SIV_REN_RULE"), "data-action": "rename" },  nodes: ["✏️"] },
                        { tag: "button", attrs: { type: "button", title: _("SIV_TOG_RULE"), "aria-label": _("SIV_TOG_RULE"), "data-action": "toggle", class: "bold" },  nodes: ["Ø"] },
                        { tag: "button", attrs: { type: "button", title: _("SIV_DEL_RULE"), "aria-label": _("SIV_DEL_RULE"), "data-action": "delete", class: "bold" },  nodes: ["-"] },
                        { tag: "button", attrs: { type: "button", title: _("SIV_EXP_RULE"), "aria-label": _("SIV_EXP_RULE"), "data-action": "export", class: "bold" },  nodes: ["↑"] },
                        { tag: "button", attrs: { type: "button", title: _("SIV_COPY_RULE"), "aria-label": _("SIV_COPY_RULE"), "data-action": "copy" },  nodes: ["📋"] },
                        { tag: "button", attrs: { type: "button", title: _("SIV_FORMAT_JS"), "aria-label": _("SIV_FORMAT_JS"), "data-action": "format" },  nodes: ["{}"] },
                    ]
                }
            ]);

            buildNodes(vals, [
                { tag: "div", attrs: { class: "sieve_inline_validation", role: "alert", "aria-live": "polite", hidden: "" } },
                {
                    tag: "div",
                    attrs: { class: "rule_line" },
                    nodes: [
                        { tag: "label", nodes: ["Link:"] },
                        { tag: "pre", attrs: { "data-name": "link", placeholder: "link", class: "tar_small" } },
                        { tag: "input", attrs: { type: "checkbox", id: "link_ci", "data-name": "link_ci" } },
                        { tag: "label", attrs: { class: "checkbox", "aria-hidden": "true" } },
                        { tag: "input", attrs: { type: "checkbox", id: "link_dc", "data-name": "link_dc" } },
                        { tag: "label", attrs: { class: "checkbox", "aria-hidden": "true" } },
                        { tag: "input", attrs: { type: "checkbox", id: "link_loop", "data-name": "link_loop" } },
                        { tag: "label", attrs: { class: "checkbox", "aria-hidden": "true" } },
                    ]
                },
                {
                    tag: "div",
                    attrs: { class: "rule_line" },
                    nodes: [
                        { tag: "label", nodes: ["Url:"] },
                        { tag: "pre", attrs: { "data-name": "url", placeholder: "url", class: "tar_small" } },
                    ]
                },
                {
                    tag: "div",
                    attrs: { class: "rule_line" },
                    nodes: [
                        { tag: "label", nodes: ["Res:"] },
                        { tag: "pre", attrs: { "data-name": "res", placeholder: "res", class: "tar_code" } },
                    ]
                },
                { tag: "hr" },
                {
                    tag: "div",
                    attrs: { class: "rule_line" },
                    nodes: [
                        { tag: "span", attrs: { class: "rule_spacer" } },
                        {
                            tag: "span",
                            attrs: { class: "useimg_wrap" },
                            nodes: [
                                { tag: "input", attrs: { type: "checkbox", id: "useimg" + c, "data-name": "useimg" } },
                                { tag: "label", attrs: { for: "useimg" + c, class: "checkbox", "aria-hidden": "true" } },
                                { tag: "label", attrs: { for: "useimg" + c }, nodes: [" " + _("SIV_USEIMG")] },
                            ]
                        }
                    ]
                },
                {
                    tag: "div",
                    attrs: { class: "rule_line" },
                    nodes: [
                        { tag: "label", nodes: ["Img:"] },
                        { tag: "pre", attrs: { "data-name": "img", placeholder: "img", class: "tar_small" } },
                        { tag: "input", attrs: { type: "checkbox", id: "img_ci", "data-name": "img_ci" } },
                        { tag: "label", attrs: { class: "checkbox", "aria-hidden": "true" } },
                        { tag: "input", attrs: { type: "checkbox", id: "img_dc", "data-name": "img_dc" } },
                        { tag: "label", attrs: { class: "checkbox", "aria-hidden": "true" } },
                        { tag: "input", attrs: { type: "checkbox", id: "img_loop", "data-name": "img_loop" } },
                        { tag: "label", attrs: { class: "checkbox", "aria-hidden": "true" } },
                    ]
                },
                {
                    tag: "div",
                    attrs: { class: "rule_line" },
                    nodes: [
                        { tag: "label", nodes: ["To:"] },
                        { tag: "pre", attrs: { "data-name": "to", placeholder: "to", class: "tar_code" } },
                    ]
                },
                { tag: "hr" },
                {
                    tag: "div",
                    attrs: { class: "rule_line" },
                    nodes: [
                        { tag: "label", attrs: { for: "note" + c }, nodes: [_("SIV_FIELD_NOTE")] },
                        { tag: "textarea", attrs: { id: "note" + c, "data-name": "note", placeholder: _("SIV_FIELD_NOTE"), class: "" } },
                    ]
                }
            ]);
            const aceFieldLabels = {
                link: _("SIV_FIELD_LINK"),
                url: _("SIV_FIELD_URL"),
                res: _("SIV_FIELD_RES"),
                img: _("SIV_FIELD_IMG"),
                to: _("SIV_FIELD_TO"),
            };
            vals = vals.querySelectorAll("input, textarea, [data-name]");
            for (const el of vals) {
                if (el.id?.includes('_')) {
                    const inp_name = el.id.split("_");
                    el.defChecked = el.checked = !!(sd[inp_name[1]] && sd[inp_name[1]] & (inp_name[0] === "img" ? 2 : 1));
                    el.id += c;
                    el.nextSibling.setAttribute("for", el.id);
                    const flagTitle = inp_name[1] === "ci" ? _("SIV_CI")
                        : inp_name[1] === "dc" ? _("SIV_DC")
                        : _("SIV_LOOP");
                    el.nextSibling.title = flagTitle;
                    el.setAttribute("aria-label", `${inp_name[0]}: ${flagTitle}`);

                } else if (el.nodeName === 'PRE' && el.dataset.name) {
                    let value = sd[el.dataset.name] || "";
                    let small = el.classList.contains("tar_small");
                    let isCode = value.startsWith(":");
                    let editor = ace.edit(el, {
                        mode: !isCode ? "ace/mode/regex" : "ace/mode/javascript",
                        theme: "ace/theme/chrome",
                        useWorker: false,
                        selectionStyle: "text",
                        wrap: true,
                        cursorStyle: "slim",
                        animatedScroll: true,
                        printMargin: false,
                        showGutter: !small,
                        highlightActiveLine: !small,
                        // minLines: small ? 1 : 5,
                        // maxLines: small ? 10 : 300,
                        value: value,
                        tabSize: 2,
                        indentedSoftWrap: isCode,
                        enableBasicAutocompletion: true,
                        enableSnippets: true,
                        enableLiveAutocompletion: !small,
                    });
                    editor.session.setOptions({
                        wrap: true,
                        wrapMethod: isCode ? "code" : "text",
                    });
                    editor.renderer.setScrollMargin(4, 4, 0, 0);
                    editor.setKeyboardHandler("ace/keyboard/vscode");
                    editor.commands.bindKey({ win: "Ctrl-\\", mac: "Command-\\" }, "jumptomatching");

                    const textArea = el.querySelector(":scope > textarea");
                    textArea.defValue = value || "";
                    textArea.dataset.id = el.dataset.name + c;
                    if (aceFieldLabels[el.dataset.name]) {
                        textArea.setAttribute("aria-label", aceFieldLabels[el.dataset.name]);
                    }

                    let currentIsCode = isCode;
                    let modeSyncQueued = false;
                    const applyMode = function () {
                        modeSyncQueued = false;
                        if (!el.env?.editor) return;
                        const nextVal = editor.getValue() || "";
                        const nextIsCode = nextVal.startsWith(":");
                        if (nextIsCode !== currentIsCode) {
                            currentIsCode = nextIsCode;
                            editor.session.setMode(nextIsCode ? "ace/mode/javascript" : "ace/mode/regex");
                            editor.setOption("indentedSoftWrap", nextIsCode);
                            editor.session.setOptions({
                                wrap: true,
                                wrapMethod: nextIsCode ? "code" : "text",
                            });
                        }
                    };
                    const syncModeAndDirty = function () {
                        onValueChange({ target: textArea });
                        SieveUI.scheduleValidateRow(container);
                        if (!modeSyncQueued) {
                            modeSyncQueued = true;
                            queueMicrotask(applyMode);
                        }
                    };
                    editor.session.on("change", syncModeAndDirty);
                    editor.on("blur", function () {
                        syncModeAndDirty();
                        SieveUI.validateRow(container);
                    });

                } else if (el.dataset.name) {
                    if (el.type === "checkbox") {
                        el.defChecked = el.checked = !!sd[el.dataset.name];
                        el.addEventListener("change", () => SieveUI.validateRow(container));
                    } else {
                        el.defValue = el.value = sd[el.dataset.name] || "";
                        el.addEventListener("input", () => SieveUI.scheduleValidateRow(container));
                        el.addEventListener("blur", () => SieveUI.validateRow(container));
                    }
                }
            }
            this.validateRow(container);
        },
        setRowOpened: function (row, open) {
            if (!row) return false;
            const isOpen = Boolean(open);
            row.classList.toggle("opened", isOpen);
            const hdr = row.querySelector(':scope > [data-action="rule"]');
            if (hdr) hdr.setAttribute("aria-expanded", isOpen ? "true" : "false");
            return isOpen;
        },
        genEntry: function (name, data, open) {
            var container = document.createElement("div");
            if (data?.off) container.classList.add("disabled");
            if (open) container.classList.add("opened");
            container.rule = name;
            buildNodes(container, [
                {
                    tag: "span",
                    attrs: Object.assign(
                        { "data-action": "rule", tabindex: "0", role: "button", "aria-expanded": open ? "true" : "false" },
                        name ? {} : { "aria-label": _("SIV_RULE_UNNAMED") }
                    ),
                },
                { tag: "div", attrs: { "data-form": "1" } },
            ]);
            if (name) container.firstChild.textContent = name;
            if (open) this.genData(container, data);
            return container;
        },
        add: function () {
            sieve_container.insertBefore(this.genEntry(), sieve_container.firstElementChild);
            var rd = sieve_container.firstElementChild,
            rd_fc = rd.querySelector(':scope > [data-action="rule"]');
            rd_fc.click();
            rd.querySelector('[data-action="rename"]').click();
            this.countRules();
            if (typeof markDirty === "function") markDirty("sieve");
            else $("save_button").classList.add("alert");
        },
        select: function (type, i, until) {
            var cl;
            i = i || 0;
            until = until || sieve_container.childElementCount;
            for (; i < until; ++i) {
                cl = sieve_container.children[i].classList;
                if (!cl.contains("hidden")) cl[type]("selected");
            }
        },
        click: function (e) {
            e.stopPropagation();
            const target = e.target.closest("[data-action]");
            const action = target?.dataset?.action;
            if (!action || e.button !== 0) return;

            if (action === "rule") {
                if (e.shiftKey && SieveUI.lastClicked !== null) {
                    let child = target.parentNode;
                    let currentIndex = 0;
                    while ((child = child.previousElementSibling)) currentIndex++;
                    SieveUI.select(
                        sieve_container.children[SieveUI.lastClicked].classList.contains("selected") ? "add" : "remove",
                        Math.min(SieveUI.lastClicked, currentIndex),
                        Math.max(SieveUI.lastClicked, currentIndex) + 1
                    );
                } else if (e.ctrlKey || e.metaKey) {
                    SieveUI.lastClicked = 0;
                    let child = target.parentNode;
                    while ((child = child.previousElementSibling)) SieveUI.lastClicked++;
                    target.parentNode.classList.toggle("selected");
                    e.preventDefault();
                } else if (!target.isContentEditable &&
                    (!e.clientX || Math.abs(SieveUI.lastXY[0] - e.clientX) < 4) &&
                    (!e.clientY || Math.abs(SieveUI.lastXY[1] - e.clientY) < 4)
                ) {
                    const isOpen = SieveUI.setRowOpened(target.parentNode, !target.parentNode.classList.contains("opened"));
                    if (isOpen && !target.nextElementSibling.textContent) SieveUI.genData(target.parentNode);
                }

            } else if (action === "delete") {
                SieveUI.remove([target.closest(".opened")]);

            } else if (action === "toggle") {
                SieveUI.disable([target.closest(".opened")]);

            } else if (action === "export") {
                SieveUI.export(e, [target.closest(".opened")]);

            } else if (action === "copy") {
                SieveUI.export(e, [target.closest(".opened")], true);

            } else if (action === "rename") {
                SieveUI.renameRule(target.closest(".opened"));

            } else if (action === "format") {
                target.closest(".opened")?.querySelectorAll(".ace_editor").forEach(pre => SieveUI.formatEditor(pre));
            }
        },
        move: function (e) {
            e.stopPropagation();
            SieveUI.lastXY = [e.clientX, e.clientY];
            var div = e.target.closest("#sieve_container > div"),
                list;
            if (e.target.isContentEditable || !e.target.matches("[data-action='rule']") ||
                div.classList.contains("opened") || e.button !== 0
            ) {
                return;
            }
            if (div.classList.contains("selected")) {
                div = sieve_container.querySelector(".selected");
            }
            const placeholder = document.createElement("div");
            placeholder.className = "move-target";
            e.preventDefault();

            document.onmousemove = function (e) {
                if (Math.abs(SieveUI.lastXY[0] - e.clientX) < 4 &&
                    Math.abs(SieveUI.lastXY[1] - e.clientY) < 4
                ) {
                    return;
                }
                div.style.cssText = `left: ${e.clientX + 15}px; top: ${e.clientY + 15}px`;
                if (e.target === placeholder) return;
                const target = e.target.closest("#sieve_container > div:not(.opened)") || div;
                if (target) {
                    sieve_container.insertBefore(
                        placeholder,
                        target.previousElementSibling === placeholder ? target.nextElementSibling : target
                    );
                }
                if (div.classList.contains("move")) return;
                sieve_container.classList.add("moving");
                div.classList.add("move");
                list = sieve_container.querySelectorAll((div.classList.contains("selected") ? ".selected, " : "") + ".move");
                for (let i = 0; i < list.length; ++i) if (div !== list[i]) {
                    list[i].classList.add("move_multi");
                    SieveUI.setRowOpened(list[i], false);
                }
            };

            document.onmouseup = function (e) {
                let target = e.target.closest("#sieve_container > div:not(.opened)");
                if (div.classList.contains("move") && target) {
                    var dcfr = document.createDocumentFragment();
                    for (let i = 0; i < list.length; ++i) {
                        sieve_container.removeChild(list[i]);
                        dcfr.appendChild(list[i]);
                    }
                    sieve_container.insertBefore(dcfr, target.nextElementSibling);
                    if (typeof markDirty === "function") markDirty("sieve");
                    else $("save_button").classList.add("alert");
                }
                sieve_container.classList.remove("moving");
                placeholder.remove();
                div.classList.remove("move");
                div.style.top = div.style.left = null;
                list = sieve_container.querySelectorAll(".move_multi");
                for (let i = 0; i < list.length; ++i) list[i].classList.remove("move_multi");
                document.onmouseup = document.onmousemove = null;
            };
        },
        export: function (e, rules, copy) {
            if (!sieve_container.childElementCount) return;
            var selected = rules || sieve_container.querySelectorAll("div.selected:not(.hidden)"),
                sieve,
                exp = {};

            if (!selected?.length) {
                selected = sieve_container.querySelectorAll(":scope > div:not(.hidden)");
                if (!selected.length) return;
            }

            sieve = SieveUI.prepareRules(true);
            if (!sieve) return;
            if (selected.length) {
                for (let i = 0; i < selected.length; ++i) {
                    exp[selected[i].rule] = sieve[selected[i].rule];
                }
            } else {
                exp = sieve;
            }
            exp = JSON.stringify(exp, null, 2);
            const singleName = selected.length === 1 && (rules?.length === 1 || sieve_container.childElementCount > 1)
                ? selected[0].rule
                : null;
            if (exp !== "{}") {
                if (copy) {
                    navigator.clipboard.writeText(exp)
                    .catch(err => {
                        console.error("[BAIM options] Failed to copy to clipboard:", err);
                        if (typeof showOptionsError === "function") showOptionsError(_("SIV_COPY_FAIL"));
                    });
                } else {
                    download(exp, SieveUI.getExportFilename(singleName), e?.ctrlKey || e?.metaKey);
                }
            }
        },
        disable: function (rules) {
            let list = rules || sieve_container.querySelectorAll("div.selected:not(.hidden)");
            if (!list?.length) {
                list = sieve_container.querySelectorAll(":scope > div:not(.hidden)");
            }
            if (!list?.length) return;
            for (let i = 0; i < list.length; ++i) {
                list[i].classList.toggle("disabled");
                list[i].classList.remove("selected");
            }
            if (typeof markDirty === "function") markDirty("sieve");
            else $("save_button").classList.add("alert");
            if (this.activeFilters.has("disabled") || this.activeFilters.has("modified")) {
                this.search();
            } else {
                this.countRules();
            }
        },
        remove: function (rules) {
            if (!sieve_container.childElementCount) return;
            var list = rules || sieve_container.querySelectorAll("div.selected:not(.hidden)");
            if (!list?.length) {
                const visible = sieve_container.querySelectorAll(":scope > div:not(.hidden)");
                if (this.hasActiveFilter() && !visible.length) {
                    return;
                }
                if (!visible.length) {
                    return;
                }
                if (!this.hasActiveFilter() && visible.length === sieve_container.children.length) {
                    // no search/filter and no selected rules - all will be removed
                    list = [];
                } else {
                    list = visible;
                }
            }
            let names = [...list].map(d => d.querySelector('[data-action="rule"]').textContent).join(", ") || _("ALLRULES");
            if (!confirm(_("DELITEMS") + "\n\n" + names)) return;

            if (list?.length) {
                for (let i = 0; i < list.length; ++i) {
                    SieveUI.destroyEditors(list[i]);
                    sieve_container.removeChild(list[i]);
                    delete SieveUI.sieve[list[i].rule];
                }
            } else {
                SieveUI.destroyEditors(sieve_container);
                sieve_container.textContent = "";
                SieveUI.sieve = {};
            }
            if (typeof markDirty === "function") markDirty("sieve");
            else $("save_button").classList.add("alert");
            this.countRules();
        },
        rightClick: function (e) {
            e.stopPropagation();
            let target = e.target;
            let action = target.dataset?.action;

            if (action === "rule") {
                e.preventDefault();
                document.getSelection().removeAllRanges();
                if (e.shiftKey) {
                    SieveUI.disable([target.parentElement]);
                } else if (e.ctrlKey || e.metaKey) {
                    SieveUI.remove([target.parentNode]);
                } else if (e.altKey) {
                    SieveUI.export(e, [target.parentNode]);
                } else {
                    SieveUI.renameRule(target.parentNode);
                }
            }
        },
        renameRule: function (ruleNode) {
            let span = ruleNode.querySelector("[data-action='rule']");
            span.textContent = span.textContent.trim();
            span.contentEditable = !span.isContentEditable;
            span.className = span.isContentEditable ? "focus" : "";
            if (span.isContentEditable) {
                span.focus();
                let sel = window.getSelection();
                sel.selectAllChildren(span);
                sel.collapseToEnd();
            }
        },
        formatEditor: function (pre) {
            const editor = pre?.env?.editor;
            if (!editor) return;
            const value = editor.getValue() || "";
            if (!value.startsWith(":")) return;

            const cur = editor.selection.getCursor();
            editor.setValue(
                // options: https://beautifier.io
                js_beautify(value, {
                    "indent_size": "2",
                    "keep_array_indentation": true,
                    "space_before_conditional": true,
                    "brace_style": "none,preserve-inline",
                }),
                -1
            );
            editor.gotoLine(cur.row + 1, cur.column);
        },

        search: function () {
            try {
                let str = SieveUI.search_f.value;
                const invert = str.startsWith("!");
                str = invert ? str.slice(1) : str;
                const what = RegExp(str.trim() || ".", "i");

                const list = sieve_container.children;
                let i = list.length;

                const isOneSpaceAdded = str.endsWith(" ");
                const isTwoSpaceAdded = str.endsWith("  ");
                while (i--) {
                    let name = list[i].querySelector(":scope > [data-action='rule']")?.textContent;
                    if (name) {
                        const rule = (SieveUI.sieve && SieveUI.sieve[name]) || (cfg?.sieve && cfg.sieve[name]) || {};
                        let matched =
                            isTwoSpaceAdded ?
                                what.test([name, rule.to, rule.url, rule.img, rule.link, rule.res, rule.note]
                                    .filter(Boolean).join(" ").replace(/\n/g, " ")) :
                            isOneSpaceAdded ?
                                what.test(`${name} ${rule.note}`.replace(/\n/g, " ")) :
                                what.test(name);
                        if (invert) matched = !matched;
                        if (matched && !SieveUI.matchesFilterChips(list[i], name)) {
                            matched = false;
                        }
                        list[i].classList[matched ? "remove" : "add"]("hidden");
                    } else if (SieveUI.activeFilters.size > 0) {
                        const matchedChip = SieveUI.matchesFilterChips(list[i], "");
                        list[i].classList[matchedChip ? "remove" : "add"]("hidden");
                    }
                }
                if (/^\d+$/.test(str) && SieveUI.activeFilters.size === 0) {
                    sieve_container.querySelectorAll(":scope > div:not(.disabled)")?.[parseInt(str, 10)]?.classList.remove("hidden");
                }
                SieveUI.countRules();
                document.querySelector(".clear_search").style.visibility = str ? "visible" : "hidden";
                SieveUI.search_f.style.color = "";
            } catch (error) {
                console.error("[BAIM options]", error);
                SieveUI.search_f.style.color = "red";
            }
        },

        update: async function (local) {
            if ($("save_button").classList.contains("alert")) {
                if (typeof showOptionsError === "function") showOptionsError(_("SAVE_ALERT"));
                return;
            }

            if (BAIM.options.sieveUpdateUI) {
                const useRemote = !local && BAIM.options.sieveUpdateUI.isRemoteEnabled() && cfg?.tls?.sieveConsent === true;
                const res = await BAIM.options.sieveUpdateUI.openPreview({ source: useRemote ? "remote" : "bundled" });
                if (res && !res.unsupported) {
                    return;
                }
            }

            if (local || !cfg.sieve || !Object.keys(cfg.sieve).length || confirm(_("SIV_UPDALERT"))) {
                if (!local) {
                    if (typeof showOptionsNotice === "function") showOptionsNotice(_("SIV_REMOTE_PREVIEW_W2"));
                    if (confirm(_("SIV_LOCALALERT"))) {
                        await SieveUI.update(true);
                    }
                    return;
                }

                try {
                    const resp = await fetch(browser.runtime.getURL("data/sieve.json"));
                    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                    const bundled = await resp.json();
                    const current = cfg.sieve || {};
                    const merged = Object.create(null);
                    for (const [name, rule] of Object.entries(current)) {
                        if (name.startsWith("_")) merged[name] = rule;
                    }
                    for (const [name, rule] of Object.entries(bundled)) {
                        const off = current[name]?.off;
                        merged[name] = merged[name] || (off === undefined ? rule : { ...rule, off });
                    }
                    const patchRes = await patchPrefs({ sieve: merged });
                    if (!patchRes.ok) {
                        throw new Error(patchRes.message || patchRes.error || _("SIV_ERR_SAVE"));
                    }
                    await readPrefs(["sieve", "sieveBase", "sieveUpdate", "sieveMeta", "sieveBackup", "tls"]);
                    SieveUI.reloadFromCfg();
                    if (typeof updateSavedValues === "function") updateSavedValues();
                    $("save_button")?.classList.remove("alert");
                    if (typeof clearOptionsError === "function") clearOptionsError();
                    if (typeof showOptionsNotice === "function") showOptionsNotice(_("SIV_LOCAL_RESTORED"));
                    await SieveUI.checkUpdate();
                } catch (err) {
                    console.error("[BAIM options] Failed to restore bundled sieve:", err);
                    if (typeof showOptionsError === "function") showOptionsError(err?.message || _("SIV_ERR_SAVE"));
                }
            }
        },

        checkUpdate: async function () {
            if (BAIM.options.sieveUpdateUI) {
                return BAIM.options.sieveUpdateUI.checkRemoteStatus();
            }
            return null;
        }
    };
