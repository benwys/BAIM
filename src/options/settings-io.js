"use strict";

(function (root) {
    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const options = baim.options && typeof baim.options === "object" ? baim.options : (baim.options = {});

    let initialized = false;
    let currentExportJson = "";

    function getExporter() {
        return $("exporter");
    }

    function getFilename() {
        const prefix = (typeof app !== "undefined" && app.shortName) ? app.shortName : "BAIM";
        return `${prefix}-settings.json`;
    }

    async function buildExportData({ includeSieve = false } = {}) {
        await readPrefs(PREFS_KEYS);
        return BAIM.lib.schema.exportFile(cfg, { includeSieve: Boolean(includeSieve) });
    }

    async function refreshExportPreview() {
        const exporter = getExporter();
        const chk = $("export_include_sieve");
        const preview = $("exprt_text");
        if (!exporter || !preview) return "";

        const includeSieve = Boolean(chk && chk.checked);
        try {
            const payload = await buildExportData({ includeSieve });
            currentExportJson = JSON.stringify(payload, null, 2);
            preview.value = currentExportJson;
            return currentExportJson;
        } catch (err) {
            console.error("[BAIM options] Failed to build export data:", err);
            showOptionsError(err?.message || _("INVALIDFORMAT"));
            return "";
        }
    }

    async function exportSettings({ includeSieve = false, openAsText = false } = {}) {
        const payload = await buildExportData({ includeSieve });
        const json = JSON.stringify(payload, null, 2);
        download(json, getFilename(), openAsText);
        return payload;
    }

    async function openExportDialog(triggerEl) {
        const exporter = getExporter();
        if (!exporter) return;
        const opener = triggerEl || document.activeElement;
        const importer = $("importer");
        if (importer && typeof importer.visible === "function") {
            importer.visible(false, { restoreFocus: false });
        }
        const chk = $("export_include_sieve");
        if (chk) chk.checked = false;
        exporter.style.display = "block";
        options.modal?.activate(exporter, opener);
        await refreshExportPreview();
        $("exprt_download")?.focus();
    }

    function closeExportDialog({ restoreFocus = true } = {}) {
        const exporter = getExporter();
        if (!exporter) return;
        const wasOpen = exporter.style.display === "block";
        exporter.style.display = "none";
        if (wasOpen) {
            options.modal?.deactivate(exporter, { restoreFocus });
        }
    }

    async function importSettings(rawData, opts) {
        clearOptionsError();
        clearOptionsNotice();

        const imported = BAIM.lib.schema.importFile(rawData);
        const validation = BAIM.lib.schema.validate(imported.data, { partial: true });
        if (!validation.ok) {
            throw new Error(validation.errors.join("\n"));
        }

        const replace = Boolean(opts && opts.clear);
        const res = await patchPrefs(imported.data, { replace });
        if (!res.ok) {
            showOptionsError(res.message || res.error || _("IMPR_FAILED"));
            return false;
        }

        await readPrefs(PREFS_KEYS);
        load();
        BAIM.options.theme.apply(cfg.ui?.theme);
        applyCustomCssOptions();
        if (typeof SieveUI !== "undefined" && SieveUI.loaded && typeof SieveUI.reloadFromCfg === "function") {
            SieveUI.reloadFromCfg();
        }
        updateSavedValues();
        $("save_button")?.classList.remove("alert");

        const hasSieve = Object.prototype.hasOwnProperty.call(imported.data, "sieve");
        const summary = hasSieve ? _("IMPR_DONE_WITH_SIEVE") : _("IMPR_DONE");
        showOptionsNotice(summary, imported.notes);
        return "saved";
    }

    function init() {
        if (initialized) return;
        const exporter = getExporter();
        if (!exporter) return;
        initialized = true;

        $("exprt_close")?.addEventListener("click", closeExportDialog);

        $("export_include_sieve")?.addEventListener("change", function () {
            refreshExportPreview().catch(err => {
                console.error("[BAIM options] Failed to refresh export preview:", err);
            });
        });

        $("exprt_download")?.addEventListener("click", async function (e) {
            const btn = this;
            const includeSieve = Boolean($("export_include_sieve")?.checked);
            try {
                await exportSettings({ includeSieve, openAsText: Boolean(e.ctrlKey || e.metaKey) });
                closeExportDialog();
            } catch (err) {
                console.error("[BAIM options] Export failed:", err);
                showOptionsError(err?.message || _("INVALIDFORMAT"));
                color_trans(btn, "red");
            }
        });

        $("exprt_copy")?.addEventListener("click", async function () {
            const btn = this;
            try {
                const text = currentExportJson || await refreshExportPreview();
                if (!text) return;
                await navigator.clipboard.writeText(text);
                clearOptionsError();
                showOptionsNotice(_("EXPR_COPIED"));
                color_trans(btn, "green");
            } catch (err) {
                console.error("[BAIM options] Failed to copy settings JSON:", err);
                showOptionsError(_("COPY_FAIL"));
                color_trans(btn, "red");
            }
        });

        document.addEventListener("mousedown", function (e) {
            if (exporter.style.display === "block" && !e.target.closest("#exporter, [data-action]")) {
                closeExportDialog();
            }
        });

        document.addEventListener("keydown", function (e) {
            if (e.key === "Escape" && exporter.style.display === "block") {
                e.preventDefault();
                closeExportDialog();
            }
        });
    }

    options.settingsIO = Object.freeze({
        init,
        buildExportData,
        exportSettings,
        openExportDialog,
        closeExportDialog,
        importSettings,
    });
})(globalThis);
