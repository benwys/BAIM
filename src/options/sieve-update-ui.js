"use strict";

(function (root) {
    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const options = baim.options && typeof baim.options === "object" ? baim.options : (baim.options = {});

    let initialized = false;
    let remoteEnabled = true;
    let activePreview = null;
    let activeChoices = {};
    let activeFilter = "all";
    let openerEl = null;

    function getMsgCmd(key, fallback) {
        return (root.BAIM?.lib?.msg && root.BAIM.lib.msg[key]) || fallback;
    }

    function sendMessage(payload) {
        return browser.runtime.sendMessage(payload);
    }

    function setRemoteVisibility(enabled) {
        remoteEnabled = Boolean(enabled);
        document.querySelectorAll('[data-remote-control="true"]').forEach(el => {
            el.classList.toggle("remote_disabled_hidden", !remoteEnabled);
            if (!remoteEnabled) {
                el.setAttribute("hidden", "");
            } else {
                el.removeAttribute("hidden");
            }
        });
    }

    function isRemoteEnabled() {
        return remoteEnabled;
    }

    function isJsField(val) {
        return typeof val === "string" && val.startsWith(":");
    }

    function hasRuleJsChanged(localRule, remoteRule) {
        const fields = ["url", "to", "res"];
        for (const field of fields) {
            const lVal = localRule && typeof localRule[field] === "string" ? localRule[field] : "";
            const rVal = remoteRule && typeof remoteRule[field] === "string" ? remoteRule[field] : "";
            if ((isJsField(lVal) || isJsField(rVal)) && lVal !== rVal) {
                return true;
            }
        }
        return false;
    }

    function formatRuleJson(rule, emptyLabel) {
        if (!rule || typeof rule !== "object") return emptyLabel;
        try {
            return JSON.stringify(rule, null, 2);
        } catch {
            return String(rule);
        }
    }

    function kindLabel(kind) {
        switch (kind) {
            case "added": return _("SIV_KIND_ADDED");
            case "updated": return _("SIV_KIND_UPDATED");
            case "removed": return _("SIV_KIND_REMOVED");
            case "conflict": return _("SIV_KIND_CONFLICT");
            case "kept-local": return _("SIV_KIND_KEPT_LOCAL");
            case "local-only": return _("SIV_KIND_LOCAL_ONLY");
            case "off-kept": return _("SIV_KIND_OFF_KEPT");
            default: return String(kind || "");
        }
    }

    function sourceLabel(source) {
        switch (source) {
            case "bundled": return _("SIV_SOURCE_BUNDLED");
            case "remote": return _("SIV_SOURCE_REMOTE");
            case "file": return _("SIV_SOURCE_FILE");
            default: return String(source || "");
        }
    }

    function refreshConflictBanner() {
        const banner = $("sieve_conflict_banner");
        const textEl = $("sieve_conflict_text");
        if (!banner || !textEl) return;
        const conflicts = Array.isArray(cfg?.sieveUpdate?.conflicts) ? cfg.sieveUpdate.conflicts : [];
        if (conflicts.length > 0) {
            textEl.textContent = _("SIV_CONFLICT_BANNER", [String(conflicts.length)]);
            banner.style.display = "flex";
        } else {
            textEl.textContent = "";
            banner.style.display = "none";
        }
    }

    function refreshUndoState() {
        const btn = $("sieve_undo_btn");
        if (!btn) return;
        const hasBackup = Boolean(cfg?.sieveBackup && typeof cfg.sieveBackup === "object");
        btn.classList.toggle("disabled_action", !hasBackup);
        btn.setAttribute("aria-disabled", hasBackup ? "false" : "true");
    }

    async function checkRemoteStatus() {
        try {
            const res = await sendMessage({ cmd: getMsgCmd("SIEVE_CHECK", "sieve_check") });
            if (!res || typeof res !== "object") {
                return null;
            }
            if (res.error === "remote_disabled") {
                setRemoteVisibility(false);
                return res;
            }
            setRemoteVisibility(true);
            const updBtn = document.querySelector("#sieve_sec [data-action='update-rules']");
            if (updBtn && !res.error) {
                updBtn.title = updBtn.title.split("\n")[0];
                const avail = Boolean(res.available);
                updBtn.classList.toggle("update-available", avail);
                const statusLine = avail ? _("SIV_UPD_AVAILABLE") : _("SIV_UPD_UPTODATE");
                updBtn.title += "\n" + (res.remoteDate ? `${statusLine} (${res.remoteDate})` : statusLine);
            }
            return res;
        } catch (err) {
            console.warn("[BAIM options] sieve_check failed:", err);
            return null;
        }
    }

    function closePreview({ restoreFocus = true } = {}) {
        const modal = $("sieve_update_modal");
        const wasOpen = Boolean(modal && modal.style.display === "block");
        if (modal) modal.style.display = "none";
        activePreview = null;
        activeChoices = {};
        activeFilter = "all";
        openerEl = null;
        if (wasOpen) {
            options.modal?.deactivate(modal, { restoreFocus });
        }
    }

    function renderChangesList() {
        const listEl = $("sieve_preview_changes");
        const filtersEl = $("sieve_preview_filters");
        if (!listEl || !activePreview) return;

        const changes = Array.isArray(activePreview.changes) ? activePreview.changes : [];
        const counts = { all: changes.length, conflict: 0, added: 0, updated: 0, removed: 0, other: 0 };
        for (const ch of changes) {
            if (ch.kind === "conflict") counts.conflict++;
            else if (ch.kind === "added") counts.added++;
            else if (ch.kind === "updated") counts.updated++;
            else if (ch.kind === "removed") counts.removed++;
            else counts.other++;
        }

        if (filtersEl) {
            filtersEl.textContent = "";
            const defs = [
                { id: "all", label: `${_("SIV_FILTER_ALL")} (${counts.all})` },
                { id: "conflict", label: `${_("SIV_KIND_CONFLICT")} (${counts.conflict})` },
                { id: "added", label: `${_("SIV_KIND_ADDED")} (${counts.added})` },
                { id: "updated", label: `${_("SIV_KIND_UPDATED")} (${counts.updated})` },
                { id: "removed", label: `${_("SIV_KIND_REMOVED")} (${counts.removed})` },
                { id: "other", label: `${_("SIV_FILTER_OTHER")} (${counts.other})` },
            ];
            buildNodes(filtersEl, defs.map(def => ({
                tag: "button",
                attrs: {
                    type: "button",
                    class: "sieve_filter_btn" + (activeFilter === def.id ? " active" : ""),
                    "data-filter": def.id,
                },
                text: def.label,
            })));
        }

        const filtered = changes.filter(ch => {
            if (activeFilter === "all") return true;
            if (activeFilter === "other") {
                return !["conflict", "added", "updated", "removed"].includes(ch.kind);
            }
            return ch.kind === activeFilter;
        });

        listEl.textContent = "";
        if (!filtered.length) {
            buildNodes(listEl, [{
                tag: "div",
                attrs: { class: "sieve_preview_empty" },
                text: changes.length ? _("NOMATCH") : _("SIV_PREVIEW_NO_CHANGES"),
            }]);
            return;
        }

        const nodes = [];
        for (let i = 0; i < filtered.length; i++) {
            const ch = filtered[i];
            const name = ch.name || "";
            const kind = ch.kind || "";
            const localRule = ch.local !== undefined ? ch.local : (cfg?.sieve?.[name] ?? null);
            const remoteRule = ch.remote !== undefined ? ch.remote : null;
            const jsChanged = typeof ch.jsChanged === "boolean" ? ch.jsChanged : hasRuleJsChanged(localRule, remoteRule);

            const headerNodes = [
                { tag: "span", attrs: { class: `sieve_kind_badge kind_${kind}` }, text: kindLabel(kind) },
                { tag: "strong", attrs: { class: "sieve_change_name" }, text: name },
            ];
            if (jsChanged) {
                headerNodes.push({
                    tag: "span",
                    attrs: { class: "sieve_js_badge" },
                    text: _("SIV_JS_CHANGED_BADGE"),
                });
            }

            if (kind === "conflict") {
                const chosen = activeChoices[name] === "remote" ? "remote" : "local";
                const itemNodes = [
                    {
                        tag: "div",
                        attrs: { class: "sieve_change_header" },
                        nodes: [
                            ...headerNodes,
                            {
                                tag: "div",
                                attrs: { class: "sieve_conflict_choices" },
                                nodes: [
                                    {
                                        tag: "button",
                                        attrs: {
                                            type: "button",
                                            class: "sieve_choice_btn" + (chosen === "local" ? " active" : ""),
                                            "data-conflict-rule": name,
                                            "data-choice": "local",
                                            "aria-pressed": chosen === "local" ? "true" : "false",
                                        },
                                        text: _("SIV_CONFLICT_KEEP_MINE"),
                                    },
                                    {
                                        tag: "button",
                                        attrs: {
                                            type: "button",
                                            class: "sieve_choice_btn" + (chosen === "remote" ? " active" : ""),
                                            "data-conflict-rule": name,
                                            "data-choice": "remote",
                                            "aria-pressed": chosen === "remote" ? "true" : "false",
                                        },
                                        text: _("SIV_CONFLICT_TAKE_INCOMING"),
                                    },
                                ],
                            },
                        ],
                    },
                    {
                        tag: "div",
                        attrs: { class: "sieve_diff_grid" },
                        nodes: [
                            {
                                tag: "div",
                                attrs: { class: "sieve_diff_col" },
                                nodes: [
                                    { tag: "div", attrs: { class: "sieve_diff_label" }, text: _("SIV_DIFF_LOCAL") },
                                    {
                                        tag: "pre",
                                        attrs: { class: "sieve_diff_code" },
                                        text: formatRuleJson(localRule, _("SIV_DIFF_ABSENT")),
                                    },
                                ],
                            },
                            {
                                tag: "div",
                                attrs: { class: "sieve_diff_col" },
                                nodes: [
                                    { tag: "div", attrs: { class: "sieve_diff_label" }, text: _("SIV_DIFF_INCOMING") },
                                    {
                                        tag: "pre",
                                        attrs: { class: "sieve_diff_code" },
                                        text: formatRuleJson(remoteRule, _("SIV_DIFF_REMOVED")),
                                    },
                                ],
                            },
                        ],
                    },
                ];
                nodes.push({
                    tag: "div",
                    attrs: { class: "sieve_change_item is_conflict", "data-rule": name, "data-kind": kind },
                    nodes: itemNodes,
                });
            } else {
                const diffChildren = [];
                if (localRule || remoteRule) {
                    diffChildren.push({
                        tag: "div",
                        attrs: { class: "sieve_diff_grid" },
                        nodes: [
                            {
                                tag: "div",
                                attrs: { class: "sieve_diff_col" },
                                nodes: [
                                    { tag: "div", attrs: { class: "sieve_diff_label" }, text: _("SIV_DIFF_LOCAL") },
                                    {
                                        tag: "pre",
                                        attrs: { class: "sieve_diff_code" },
                                        text: formatRuleJson(localRule, _("SIV_DIFF_ABSENT")),
                                    },
                                ],
                            },
                            {
                                tag: "div",
                                attrs: { class: "sieve_diff_col" },
                                nodes: [
                                    { tag: "div", attrs: { class: "sieve_diff_label" }, text: _("SIV_DIFF_INCOMING") },
                                    {
                                        tag: "pre",
                                        attrs: { class: "sieve_diff_code" },
                                        text: formatRuleJson(remoteRule, _("SIV_DIFF_REMOVED")),
                                    },
                                ],
                            },
                        ],
                    });
                }
                nodes.push({
                    tag: "details",
                    attrs: { class: "sieve_change_item", "data-rule": name, "data-kind": kind },
                    nodes: [
                        { tag: "summary", attrs: { class: "sieve_change_header" }, nodes: headerNodes },
                        ...diffChildren,
                    ],
                });
            }
        }

        buildNodes(listEl, nodes);
    }

    function renderPreview(preview, source) {
        activePreview = preview;
        activeChoices = {};
        activeFilter = "all";

        const changes = Array.isArray(preview.changes) ? preview.changes : [];
        for (const ch of changes) {
            if (ch.kind === "conflict" && ch.name) {
                activeChoices[ch.name] = "local";
            }
        }

        const meta = preview.meta || {};
        const metaEl = $("sieve_preview_meta");
        if (metaEl) {
            metaEl.textContent = "";
            buildNodes(metaEl, [
                {
                    tag: "div",
                    attrs: { class: "sieve_meta_row" },
                    nodes: [
                        { tag: "span", nodes: [{ tag: "strong", text: _("SIV_META_SOURCE") + ": " }, sourceLabel(meta.source || source)] },
                        { tag: "span", nodes: [{ tag: "strong", text: _("SIV_META_DATE") + ": " }, String(meta.date || "—")] },
                        { tag: "span", nodes: [{ tag: "strong", text: _("SIV_META_COUNT") + ": " }, String(meta.ruleCount ?? "—")] },
                    ],
                },
                {
                    tag: "div",
                    attrs: { class: "sieve_meta_sha" },
                    nodes: [
                        { tag: "strong", text: "SHA-256: " },
                        { tag: "code", attrs: { id: "sieve_preview_sha256" }, text: String(meta.sha256 || "—") },
                    ],
                },
            ]);
        }

        // JS-changed rules summary (SPEC §6.7)
        const jsEl = $("sieve_preview_js");
        if (jsEl) {
            jsEl.textContent = "";
            const jsChangedRules = Array.isArray(preview.jsChanged)
                ? preview.jsChanged.filter(Boolean)
                : changes
                    .filter(ch => {
                        if (typeof ch.jsChanged === "boolean") return ch.jsChanged;
                        const l = ch.local !== undefined ? ch.local : (cfg?.sieve?.[ch.name] ?? null);
                        return hasRuleJsChanged(l, ch.remote ?? null);
                    })
                    .map(ch => ch.name)
                    .filter(Boolean);
            if (jsChangedRules.length) {
                buildNodes(jsEl, [
                    { tag: "strong", text: _("SIV_PREVIEW_JS_CHANGED", [String(jsChangedRules.length)]) },
                    { tag: "div", attrs: { class: "sieve_js_list" }, text: jsChangedRules.join(", ") },
                ]);
                jsEl.style.display = "block";
            } else {
                jsEl.style.display = "none";
            }
        }

        // Validation list (errors, quarantined, warnings)
        const valEl = $("sieve_preview_validation");
        const validation = preview.validation || {};
        const valErrors = Array.isArray(validation.errors) ? validation.errors : [];
        const valQuarantined = Array.isArray(validation.quarantined) ? validation.quarantined : [];
        const valWarnings = Array.isArray(validation.warnings) ? validation.warnings : [];

        if (valEl) {
            valEl.textContent = "";
            const items = [];
            const formatEntry = (severity, entry) => {
                const sevLabel = severity === "error"
                    ? _("SIV_VAL_ERROR")
                    : severity === "quarantined"
                        ? _("SIV_VAL_QUARANTINED")
                        : _("SIV_VAL_WARNING");
                const loc = [entry.rule, entry.field, entry.stage ? `S${entry.stage}` : ""].filter(Boolean).join(" · ");
                const pos = entry.line ? ` (${entry.line}:${entry.column || 0})` : "";
                return {
                    tag: "li",
                    attrs: { class: `val_${severity}` },
                    text: `[${sevLabel}] ${loc ? loc + ": " : ""}${entry.message || ""}${pos}`,
                };
            };
            for (const e of valErrors) items.push(formatEntry("error", e));
            for (const q of valQuarantined) items.push(formatEntry("quarantined", q));
            for (const w of valWarnings) items.push(formatEntry("warning", w));

            if (items.length) {
                buildNodes(valEl, [
                    {
                        tag: "div",
                        attrs: { class: "sieve_validation_heading" },
                        text: _("SIV_VALIDATION_HEADING", [
                            String(valErrors.length),
                            String(valQuarantined.length),
                            String(valWarnings.length),
                        ]),
                    },
                    { tag: "ul", attrs: { class: "sieve_validation_list" }, nodes: items },
                ]);
                valEl.style.display = "block";
            } else {
                valEl.style.display = "none";
            }
        }

        const applyBtn = $("sieve_preview_apply");
        if (applyBtn) {
            applyBtn.disabled = valErrors.length > 0 || !preview.token;
        }

        renderChangesList();

        const modal = $("sieve_update_modal");
        if (modal) {
            modal.style.display = "block";
            options.modal?.activate(modal, openerEl);
            (applyBtn && !applyBtn.disabled ? applyBtn : $("sieve_preview_cancel"))?.focus();
        }
    }

    async function openPreview({ source, text, triggerEl } = {}) {
        clearOptionsError();
        openerEl = triggerEl || document.activeElement;
        try {
            const payload = { cmd: getMsgCmd("SIEVE_PREVIEW", "sieve_preview"), source };
            if (text !== undefined) payload.text = text;
            const res = await sendMessage(payload);
            if (res === undefined) {
                return { unsupported: true };
            }
            if (!res || typeof res !== "object" || res.error) {
                if (res?.error === "remote_disabled") {
                    setRemoteVisibility(false);
                    showOptionsError(_("SIV_REMOTE_DISABLED"));
                } else if (res?.error === "no_consent") {
                    showOptionsError(_("SIV_NO_CONSENT_ERR"));
                } else if (res?.error === "invalid_sieve" && res.validation) {
                    renderPreview(res, source);
                    showOptionsError(res.message || _("SIV_PREVIEW_FAILED"));
                    return { ok: true, preview: res };
                } else {
                    showOptionsError(res?.message || res?.error || _("SIV_PREVIEW_FAILED"));
                }
                return { ok: false, error: res?.error || "preview_failed" };
            }
            renderPreview(res, source);
            return { ok: true, preview: res };
        } catch (err) {
            console.error("[BAIM options] sieve_preview failed:", err);
            showOptionsError(err?.message || _("SIV_PREVIEW_FAILED"));
            return { ok: false, error: err?.message };
        }
    }

    async function applyPreview() {
        if (!activePreview || !activePreview.token) return false;
        const applyBtn = $("sieve_preview_apply");
        if (applyBtn) applyBtn.disabled = true;
        try {
            const res = await sendMessage({
                cmd: getMsgCmd("SIEVE_APPLY", "sieve_apply"),
                token: activePreview.token,
                choices: { ...activeChoices },
            });
            if (!res || typeof res !== "object" || res.error || !res.ok) {
                showOptionsError(res?.message || res?.error || _("SIV_APPLY_FAILED"));
                if (applyBtn) applyBtn.disabled = false;
                return false;
            }
            closePreview();
            clearOptionsError();
            await readPrefs(PREFS_KEYS);
            if (typeof SieveUI !== "undefined" && SieveUI.loaded) {
                SieveUI.reloadFromCfg();
            }
            if (typeof updateSavedValues === "function") updateSavedValues();
            $("save_button")?.classList.remove("alert");
            refreshConflictBanner();
            refreshUndoState();
            const counts = res.counts || {};
            const summary = _("SIV_APPLY_DONE", [
                String(counts.added ?? 0),
                String(counts.updated ?? 0),
                String(counts.removed ?? 0),
            ]);
            showOptionsNotice(summary);
            return true;
        } catch (err) {
            console.error("[BAIM options] sieve_apply failed:", err);
            showOptionsError(err?.message || _("SIV_APPLY_FAILED"));
            if (applyBtn) applyBtn.disabled = false;
            return false;
        }
    }

    async function undo() {
        clearOptionsError();
        try {
            const res = await sendMessage({ cmd: getMsgCmd("SIEVE_UNDO", "sieve_undo") });
            if (!res || typeof res !== "object" || res.error || !res.ok) {
                const msg = res?.error === "no_backup" ? _("SIV_UNDO_NONE") : (res?.message || res?.error || _("SIV_UNDO_FAILED"));
                showOptionsError(msg);
                return false;
            }
            await readPrefs(PREFS_KEYS);
            if (typeof SieveUI !== "undefined" && SieveUI.loaded) {
                SieveUI.reloadFromCfg();
            }
            if (typeof updateSavedValues === "function") updateSavedValues();
            $("save_button")?.classList.remove("alert");
            refreshConflictBanner();
            refreshUndoState();
            showOptionsNotice(_("SIV_UNDO_DONE"));
            return true;
        } catch (err) {
            console.error("[BAIM options] sieve_undo failed:", err);
            showOptionsError(err?.message || _("SIV_UNDO_FAILED"));
            return false;
        }
    }

    function init() {
        if (initialized) return;
        initialized = true;

        $("sieve_preview_close")?.addEventListener("click", closePreview);
        $("sieve_preview_cancel")?.addEventListener("click", closePreview);
        $("sieve_preview_apply")?.addEventListener("click", function () {
            applyPreview();
        });

        $("sieve_preview_filters")?.addEventListener("click", function (e) {
            const btn = e.target.closest("button[data-filter]");
            if (!btn) return;
            activeFilter = btn.dataset.filter || "all";
            renderChangesList();
        });

        $("sieve_preview_changes")?.addEventListener("click", function (e) {
            const btn = e.target.closest("button[data-conflict-rule]");
            if (!btn) return;
            const ruleName = btn.dataset.conflictRule;
            const choice = btn.dataset.choice === "remote" ? "remote" : "local";
            activeChoices[ruleName] = choice;
            const row = btn.closest(".sieve_change_item");
            if (row) {
                row.querySelectorAll("button[data-conflict-rule]").forEach(b => {
                    const isSelected = b.dataset.choice === choice;
                    b.classList.toggle("active", isSelected);
                    b.setAttribute("aria-pressed", isSelected ? "true" : "false");
                });
            }
        });

        $("sieve_conflict_review")?.addEventListener("click", function () {
            openPreview({ source: "bundled" });
        });

        $("sieve_preview_bundled_btn")?.addEventListener("click", function () {
            if ($("save_button")?.classList.contains("alert")) {
                showOptionsError(_("SAVE_ALERT"));
                return;
            }
            openPreview({ source: "bundled" });
        });

        $("sieve_preview_remote_btn")?.addEventListener("click", function () {
            if ($("save_button")?.classList.contains("alert")) {
                showOptionsError(_("SAVE_ALERT"));
                return;
            }
            openPreview({ source: "remote" });
        });

        // SPEC §6.7: changing sieveRepository resets sieveConsent to false
        const repoInput = $("tls_sieveRepository");
        if (repoInput) {
            repoInput.addEventListener("change", function () {
                const orig = cfg?.tls?.sieveRepository || "";
                const consentEl = $("tls_sieveConsent");
                if (this.value.trim() !== orig.trim() && consentEl && consentEl.checked) {
                    consentEl.checked = false;
                    if (typeof onValueChange === "function") onValueChange({ target: consentEl });
                }
            });
        }

        document.addEventListener("keydown", function (e) {
            const modal = $("sieve_update_modal");
            if (e.key === "Escape" && modal && modal.style.display === "block") {
                e.preventDefault();
                closePreview();
            }
        });
    }

    options.sieveUpdateUI = Object.freeze({
        init,
        checkRemoteStatus,
        isRemoteEnabled,
        setRemoteVisibility,
        refreshConflictBanner,
        refreshUndoState,
        openPreview,
        applyPreview,
        closePreview,
        undo,
    });
})(globalThis);
