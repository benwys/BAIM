"use strict";

(function (root) {
    // Top-frame only when running in a browser window context.
    if (typeof root.window !== "undefined" && root.top && root.top !== root.self) {
        return;
    }

    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const md = baim.md && typeof baim.md === "object" ? baim.md : (baim.md = {});
    if (md.galleryLoaded) return;
    md.galleryLoaded = true;

    const ext = typeof root.browser !== "undefined"
        ? root.browser
        : (typeof root.chrome !== "undefined" ? root.chrome : null);
    const getI18nMessage = ext && ext.i18n && typeof ext.i18n.getMessage === "function"
        ? ext.i18n.getMessage.bind(ext.i18n)
        : null;

    const STYLE_ID = "baim-md-gallery-style";
    const BAR_CLASS = "baim-md-gal-bar";
    const CHECK_CLASS = "baim-md-gcheck";
    const SELECTED_CLASS = "baim-md-selected";
    const ENQUEUE_CHUNK_SIZE = 25;
    const SEND_TIMEOUT_MS = 15_000;

    let currentGallery = null;
    let barEl = null;
    let selectAllBtn = null;
    let saveSelectedBtn = null;
    let saveAllBtn = null;
    let statusEl = null;
    let checkboxByIdx = new Map();
    let tileByIdx = new Map();
    const selectedIndices = new Set();

    let saving = false;
    let activeSaveSeq = 0;
    let mdEnabled = true;

    function getBridge() {
        return root.BAIM && root.BAIM.bridge ? root.BAIM.bridge : null;
    }

    function getKeys() {
        return root.BAIM && root.BAIM.md && root.BAIM.md.keys ? root.BAIM.md.keys : null;
    }

    function _(key, subs, fallback) {
        const list = subs === undefined || subs === null
            ? undefined
            : (Array.isArray(subs) ? subs.map(String) : [String(subs)]);
        if (getI18nMessage) {
            try {
                const msg = list ? getI18nMessage(key, list) : getI18nMessage(key);
                if (msg) return msg;
            } catch {
                // Fall back to formatted default text.
            }
        }
        let text = fallback || key;
        if (list) {
            for (let i = 0; i < list.length; i++) {
                text = text.replace(`$${i + 1}`, list[i]);
            }
        }
        return text;
    }

    function ensureAbsoluteUrl(rawUrl, baseUrl) {
        const keysApi = getKeys();
        if (keysApi && typeof keysApi.ensureAbsoluteUrl === "function") {
            return keysApi.ensureAbsoluteUrl(rawUrl, baseUrl);
        }
        if (typeof rawUrl !== "string") return "";
        const cleaned = rawUrl.trim().replace(/^#(?=(?:https?:|\/\/|data:|blob:))/i, "");
        if (!cleaned) return "";
        try {
            const u = baseUrl ? new URL(cleaned, baseUrl) : new URL(cleaned);
            if (!["http:", "https:", "data:", "blob:"].includes(u.protocol)) return "";
            if (u.protocol === "http:" || u.protocol === "https:") u.hash = "";
            return u.href;
        } catch {
            return "";
        }
    }

    function candidateKey(absUrl) {
        const keysApi = getKeys();
        if (keysApi && typeof keysApi.candidateKey === "function") {
            return keysApi.candidateKey(absUrl) || absUrl;
        }
        return absUrl;
    }

    function sendRuntimeMessageWithTimeout(payload, timeoutMs = SEND_TIMEOUT_MS) {
        if (!ext || !ext.runtime || typeof ext.runtime.sendMessage !== "function") {
            return Promise.resolve({ error: "no_runtime" });
        }
        let timer = null;
        const timeoutPromise = new Promise((resolve) => {
            timer = setTimeout(() => {
                timer = null;
                resolve({ error: "send_timeout", message: "Mass Download request timed out" });
            }, timeoutMs);
        });
        let sendPromise;
        try {
            sendPromise = Promise.resolve(ext.runtime.sendMessage(payload)).catch((err) => ({
                error: "send_failed",
                message: err?.message || String(err),
            }));
        } catch (err) {
            sendPromise = Promise.resolve({
                error: "send_failed",
                message: err?.message || String(err),
            });
        }
        return Promise.race([sendPromise, timeoutPromise]).finally(() => {
            if (timer !== null) clearTimeout(timer);
        });
    }

    function ensureStyles(gridEl) {
        const rootNode = (gridEl && typeof gridEl.getRootNode === "function" ? gridEl.getRootNode() : null) ||
            getBridge()?.getOverlayRoot?.() ||
            null;
        if (!rootNode || typeof rootNode.getElementById !== "function") return;
        if (rootNode.getElementById(STYLE_ID)) return;

        const doc = rootNode.ownerDocument || gridEl?.ownerDocument || root.document;
        if (!doc) return;

        const style = doc.createElement("style");
        style.id = STYLE_ID;
        style.textContent = [
            `#imagus-gallery > .${BAR_CLASS}{flex:0 0 100% !important;width:100% !important;height:auto !important;position:sticky;top:0;z-index:10;display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:6px 10px;border-radius:6px;box-sizing:border-box;background:var(--baim-toolbar-bg,rgba(20,26,42,0.94));color:var(--baim-toolbar-fg,#eef2ff);border:1px solid var(--baim-border,rgba(148,163,184,0.35));font:13px/1.3 system-ui,-apple-system,sans-serif;}`,
            `#imagus-gallery > .${BAR_CLASS} button{padding:5px 10px;border-radius:6px;border:1px solid rgba(148,163,184,0.45);background:rgba(51,65,85,0.9);color:#f8fafc;font:600 12px/1.2 inherit;cursor:pointer;}`,
            `#imagus-gallery > .${BAR_CLASS} button:hover:not(:disabled){background:rgba(71,85,105,0.98);}`,
            `#imagus-gallery > .${BAR_CLASS} button.baim-md-gal-primary{background:#2563eb;border-color:#3b82f6;color:#ffffff;}`,
            `#imagus-gallery > .${BAR_CLASS} button.baim-md-gal-primary:hover:not(:disabled){background:#1d4ed8;}`,
            `#imagus-gallery > .${BAR_CLASS} button:disabled{opacity:0.48;cursor:not-allowed;}`,
            `#imagus-gallery > .${BAR_CLASS} button:focus-visible,#imagus-gallery input.${CHECK_CLASS}:focus-visible{outline:2px solid #93c5fd;outline-offset:2px;}`,
            `#imagus-gallery > .${BAR_CLASS} .baim-md-gal-status{margin-left:auto;font-size:12px;color:#cbd5e1;}`,
            `#imagus-gallery > .${BAR_CLASS} .baim-md-gal-status[data-state="error"]{color:#fca5a5;font-weight:600;}`,
            `#imagus-gallery input.${CHECK_CLASS}{position:absolute;top:6px;left:6px;z-index:4;width:20px;height:20px;margin:0;cursor:pointer;accent-color:#2563eb;background:rgba(15,23,42,0.75);border-radius:4px;}`,
            `#imagus-gallery > .${SELECTED_CLASS}{outline:3px solid #38bdf8;outline-offset:-3px;}`,
        ].join("");
        rootNode.appendChild(style);
    }

    function setStatus(text, state = "") {
        if (!statusEl) return;
        statusEl.textContent = text || "";
        if (state) statusEl.dataset.state = state;
        else delete statusEl.dataset.state;
    }

    function updateBarUI() {
        const total = checkboxByIdx.size;
        const selectedCount = selectedIndices.size;
        const allSelected = total > 0 && selectedCount >= total;

        if (selectAllBtn) {
            selectAllBtn.textContent = allSelected
                ? _("MD_GAL_DESELECT_ALL", null, "Deselect all")
                : _("MD_GAL_SELECT_ALL", null, "Select all");
            selectAllBtn.disabled = saving || total === 0;
        }
        if (saveSelectedBtn) {
            saveSelectedBtn.textContent = _("MD_GAL_SAVE_SELECTED", [selectedCount], "Save selected ($1)");
            saveSelectedBtn.disabled = saving || selectedCount === 0;
        }
        if (saveAllBtn) {
            saveAllBtn.textContent = _("MD_GAL_SAVE_ALL", null, "Save all");
            saveAllBtn.disabled = saving || total === 0;
        }
        for (const box of checkboxByIdx.values()) {
            box.disabled = saving;
        }
    }

    function toggleSelectAll() {
        if (saving || checkboxByIdx.size === 0) return;
        const selectAll = selectedIndices.size < checkboxByIdx.size;
        selectedIndices.clear();
        for (const [listIdx, box] of checkboxByIdx.entries()) {
            box.checked = selectAll;
            const tile = tileByIdx.get(listIdx);
            if (tile) tile.classList.toggle(SELECTED_CLASS, selectAll);
            if (selectAll) selectedIndices.add(listIdx);
        }
        updateBarUI();
    }

    function extractCandidatesFromEntry(entry, listIdx, gridEl, pageUrl) {
        const rawUrls = [];
        let caption = "";
        let filename = "";

        if (typeof entry === "string") {
            rawUrls.push(entry);
        } else if (Array.isArray(entry)) {
            const first = entry[0];
            if (typeof first === "string") {
                rawUrls.push(first);
            } else if (Array.isArray(first)) {
                const hd = [];
                const rest = [];
                for (let i = 0; i < first.length; i++) {
                    const u = first[i];
                    if (typeof u !== "string" || !u.trim()) continue;
                    if (u.trim().startsWith("#")) hd.push(u);
                    else rest.push(u);
                }
                rawUrls.push(...hd, ...rest);
            }
            if (typeof entry[1] === "string") caption = entry[1];
            if (typeof entry[3] === "string") filename = entry[3];
        } else if (entry && typeof entry === "object") {
            if (Array.isArray(entry.candidates)) rawUrls.push(...entry.candidates);
            if (Array.isArray(entry.urls)) rawUrls.push(...entry.urls);
            if (typeof entry.url === "string") rawUrls.push(entry.url);
            caption = typeof entry.title === "string"
                ? entry.title
                : (typeof entry.caption === "string" ? entry.caption : "");
            if (typeof entry.filename === "string") filename = entry.filename;
        }

        // Fall back to rendered tile media URL if list entry had no URL.
        if (rawUrls.length === 0 && gridEl) {
            const mediaEl = gridEl.querySelector(`[data-idx="${listIdx + 1}"]`);
            const domSrc = mediaEl ? (mediaEl.currentSrc || mediaEl.src || mediaEl.getAttribute?.("src")) : "";
            if (domSrc) rawUrls.push(domSrc);
        }

        const seen = new Set();
        const candidates = [];
        for (let i = 0; i < rawUrls.length; i++) {
            const abs = ensureAbsoluteUrl(rawUrls[i], pageUrl);
            if (!abs) continue;
            const ck = candidateKey(abs);
            if (!seen.has(ck)) {
                seen.add(ck);
                candidates.push(abs);
            }
        }

        if (candidates.length === 0) return null;
        return {
            url: candidates[0],
            candidates,
            title: caption,
            filename,
            album: root.document?.title || "",
        };
    }

    async function saveIndices(indices, gallerySnapshot) {
        if (saving || !Array.isArray(indices) || indices.length === 0 || !gallerySnapshot) {
            return { ok: false, error: saving ? "busy" : "empty" };
        }
        saving = true;
        const saveToken = ++activeSaveSeq;
        updateBarUI();
        setStatus(_("MD_GAL_SAVING", null, "Saving..."), "info");

        try {
            const pageUrl = root.location?.href || "";
            const sorted = [...new Set(indices)].filter((i) => Number.isInteger(i) && i >= 0 && i < gallerySnapshot.list.length);
            sorted.sort((a, b) => a - b);

            const items = [];
            const skipped = [];
            for (let i = 0; i < sorted.length; i++) {
                const listIdx = sorted[i];
                const item = extractCandidatesFromEntry(gallerySnapshot.list[listIdx], listIdx, gallerySnapshot.gridEl, pageUrl);
                if (item) {
                    items.push(await md.scan.resolveAlbumItem(item));
                    if (saveToken !== activeSaveSeq) return { ok: false, error: "canceled" };
                } else {
                    skipped.push({ url: "", reason: "no_media" });
                }
            }

            if (items.length === 0) {
                if (skipped.length > 0) {
                    await sendRuntimeMessageWithTimeout({ cmd: "md:reportSkipped", items: skipped }, SEND_TIMEOUT_MS);
                }
                throw new Error("no_valid_items");
            }

            let totalEnqueued = 0;
            for (let offset = 0; offset < items.length; offset += ENQUEUE_CHUNK_SIZE) {
                if (saveToken !== activeSaveSeq) {
                    return { ok: false, error: "canceled" };
                }
                const batch = items.slice(offset, offset + ENQUEUE_CHUNK_SIZE);
                const res = await sendRuntimeMessageWithTimeout({
                    cmd: "md:enqueueItems",
                    documentKey: md.scan.documentKey,
                    items: batch,
                    pageUrl,
                    referer: pageUrl,
                    reset: offset === 0,
                    openProgress: offset === 0,
                }, SEND_TIMEOUT_MS);

                if (saveToken !== activeSaveSeq) {
                    return { ok: false, error: "canceled" };
                }
                if (!res || res.error) {
                    throw new Error(res?.message || res?.error || "enqueue_failed");
                }
                totalEnqueued += Number(res.enqueued) || 0;
                if (offset === 0 && skipped.length > 0) {
                    await sendRuntimeMessageWithTimeout({ cmd: "md:reportSkipped", items: skipped }, SEND_TIMEOUT_MS);
                }
            }

            setStatus("", "");
            return { ok: true, enqueued: totalEnqueued };
        } catch (err) {
            console.warn("[BAIM md] Gallery save failed:", err);
            setStatus(_("MD_GAL_SAVE_FAILED", null, "Failed to start gallery download."), "error");
            return { ok: false, error: err?.message || "save_failed" };
        } finally {
            if (saveToken === activeSaveSeq) {
                saving = false;
                updateBarUI();
            }
        }
    }

    function stopEventPropagation(ev) {
        ev.stopPropagation();
    }

    function cancelActiveSave() {
        activeSaveSeq += 1;
        if (saving) {
            saving = false;
            updateBarUI();
        }
    }

    function teardownGalleryUI(gridEl) {
        selectedIndices.clear();
        checkboxByIdx.clear();
        tileByIdx.clear();
        if (barEl) {
            barEl.remove();
            barEl = null;
        }
        selectAllBtn = null;
        saveSelectedBtn = null;
        saveAllBtn = null;
        statusEl = null;

        const targetGrid = gridEl || currentGallery?.gridEl || null;
        if (targetGrid && typeof targetGrid.querySelectorAll === "function") {
            const oldBoxes = targetGrid.querySelectorAll(`input.${CHECK_CLASS}`);
            for (let i = 0; i < oldBoxes.length; i++) oldBoxes[i].remove();
            const oldSelected = targetGrid.querySelectorAll(`.${SELECTED_CLASS}`);
            for (let i = 0; i < oldSelected.length; i++) oldSelected[i].classList.remove(SELECTED_CLASS);
            const oldBars = targetGrid.querySelectorAll(`.${BAR_CLASS}`);
            for (let i = 0; i < oldBars.length; i++) oldBars[i].remove();
        }
        currentGallery = null;
    }

    function decorateGallery(gallery) {
        if (!gallery || !gallery.gridEl || !Array.isArray(gallery.list) || gallery.list.length === 0) {
            teardownGalleryUI();
            return;
        }
        if (!mdEnabled) {
            teardownGalleryUI(gallery.gridEl);
            return;
        }

        const gridEl = gallery.gridEl;
        const doc = gridEl.ownerDocument || root.document;
        if (!doc) return;

        ensureStyles(gridEl);

        // If already decorated for this exact connected grid with matching item count, keep selection state.
        const existingBar = gridEl.querySelector(`:scope > .${BAR_CLASS}`);
        const mediaNodes = gridEl.querySelectorAll("[data-idx]");
        if (existingBar && existingBar === barEl && checkboxByIdx.size === mediaNodes.length && mediaNodes.length > 0) {
            currentGallery = gallery;
            updateBarUI();
            return;
        }

        teardownGalleryUI(gridEl);
        currentGallery = gallery;

        barEl = doc.createElement("div");
        barEl.className = BAR_CLASS;
        barEl.setAttribute("role", "toolbar");
        barEl.addEventListener("mousedown", stopEventPropagation);
        barEl.addEventListener("mouseup", stopEventPropagation);
        barEl.addEventListener("click", stopEventPropagation);

        selectAllBtn = doc.createElement("button");
        selectAllBtn.type = "button";
        selectAllBtn.className = "baim-md-gal-btn md-select-all";
        selectAllBtn.dataset.mdAction = "select-all";
        selectAllBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            if (!ev.isTrusted) return;
            toggleSelectAll();
        });

        saveSelectedBtn = doc.createElement("button");
        saveSelectedBtn.type = "button";
        saveSelectedBtn.className = "baim-md-gal-btn baim-md-gal-primary md-save-selected";
        saveSelectedBtn.dataset.mdAction = "save-selected";
        saveSelectedBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            if (!ev.isTrusted) return;
            saveIndices([...selectedIndices], currentGallery);
        });

        saveAllBtn = doc.createElement("button");
        saveAllBtn.type = "button";
        saveAllBtn.className = "baim-md-gal-btn md-save-all";
        saveAllBtn.dataset.mdAction = "save-all";
        saveAllBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            if (!ev.isTrusted) return;
            const allIndices = Array.from(checkboxByIdx.keys());
            saveIndices(allIndices, currentGallery);
        });

        statusEl = doc.createElement("span");
        statusEl.className = "baim-md-gal-status";
        statusEl.setAttribute("role", "status");
        statusEl.setAttribute("aria-live", "polite");

        barEl.appendChild(selectAllBtn);
        barEl.appendChild(saveSelectedBtn);
        barEl.appendChild(saveAllBtn);
        barEl.appendChild(statusEl);
        gridEl.prepend(barEl);

        for (let i = 0; i < mediaNodes.length; i++) {
            const mediaEl = mediaNodes[i];
            const dataIdx = Number(mediaEl.dataset ? mediaEl.dataset.idx : mediaEl.getAttribute?.("data-idx"));
            const listIdx = Number.isInteger(dataIdx) && dataIdx >= 1 ? dataIdx - 1 : i;
            if (listIdx < 0 || listIdx >= gallery.list.length) continue;

            const tile = mediaEl.parentElement;
            if (!tile || tile === gridEl) continue;

            const checkbox = doc.createElement("input");
            checkbox.type = "checkbox";
            checkbox.className = CHECK_CLASS;
            checkbox.dataset.mdItemIdx = String(listIdx);
            const entry = gallery.list[listIdx];
            const caption = Array.isArray(entry) && typeof entry[1] === "string" && entry[1].trim()
                ? entry[1].trim().slice(0, 80)
                : `#${listIdx + 1}`;
            checkbox.setAttribute("aria-label", caption);

            function applySelection(nextChecked) {
                if (nextChecked) {
                    selectedIndices.add(listIdx);
                    tile.classList.add(SELECTED_CLASS);
                } else {
                    selectedIndices.delete(listIdx);
                    tile.classList.remove(SELECTED_CLASS);
                }
                updateBarUI();
            }

            function syncCheckboxChecked() {
                if (checkboxByIdx.get(listIdx) === checkbox) {
                    checkbox.checked = selectedIndices.has(listIdx);
                }
            }

            checkbox.addEventListener("mousedown", stopEventPropagation);
            checkbox.addEventListener("mouseup", stopEventPropagation);
            checkbox.addEventListener("pointerdown", stopEventPropagation);
            checkbox.addEventListener("click", (ev) => {
                ev.stopPropagation();
                if (!ev.isTrusted || saving) {
                    ev.preventDefault();
                    setTimeout(syncCheckboxChecked, 0);
                    return;
                }
                // #imagus-gallery registers a capture-phase click listener that may call
                // ev.preventDefault(), canceling native checkbox activation and reverting
                // checkbox.checked after dispatch (including after microtasks). Apply the
                // toggle directly and restore native .checked after Gecko completes rollback.
                if (ev.defaultPrevented) {
                    const nextChecked = !selectedIndices.has(listIdx);
                    applySelection(nextChecked);
                    setTimeout(syncCheckboxChecked, 0);
                }
            });
            checkbox.addEventListener("change", (ev) => {
                if (!ev.isTrusted || saving) {
                    syncCheckboxChecked();
                    return;
                }
                applySelection(Boolean(checkbox.checked));
            });

            tile.appendChild(checkbox);
            checkboxByIdx.set(listIdx, checkbox);
            tileByIdx.set(listIdx, tile);
        }

        updateBarUI();
    }

    function handleGalleryState(gallery) {
        if (!gallery) {
            teardownGalleryUI();
            return;
        }
        decorateGallery(gallery);
    }

    function handlePrefsChanged(prefs) {
        if (prefs && prefs.md && typeof prefs.md.enabled === "boolean") {
            mdEnabled = prefs.md.enabled;
            if (!mdEnabled) {
                cancelActiveSave();
                teardownGalleryUI();
            } else if (!currentGallery) {
                const open = getBridge()?.getOpenGallery?.();
                if (open) decorateGallery(open);
            }
        }
    }

    const bridge = getBridge();
    if (bridge) {
        const initialPrefs = typeof bridge.getPrefs === "function" ? bridge.getPrefs() : null;
        if (initialPrefs && initialPrefs.md && typeof initialPrefs.md.enabled === "boolean") {
            mdEnabled = initialPrefs.md.enabled;
        }
        if (typeof bridge.onPrefsChanged === "function") {
            bridge.onPrefsChanged(handlePrefsChanged);
        }
        if (typeof bridge.onGalleryState === "function") {
            bridge.onGalleryState(handleGalleryState);
        }
        if (mdEnabled && typeof bridge.getOpenGallery === "function") {
            const open = bridge.getOpenGallery();
            if (open) decorateGallery(open);
        }
    }

    if (ext && ext.runtime && ext.runtime.onMessage && typeof ext.runtime.onMessage.addListener === "function") {
        ext.runtime.onMessage.addListener((message) => {
            if (!message || typeof message !== "object") return undefined;
            if (message.cmd === "md:stopScan") {
                cancelActiveSave();
                return undefined;
            }
            if (message.cmd === "md:prefsChanged" && message.md) {
                handlePrefsChanged({ md: message.md });
            }
            return undefined;
        });
    }

    md.gallery = Object.freeze({
        decorateGallery,
        teardownGalleryUI,
        saveIndices,
        extractCandidatesFromEntry,
        getState: () => ({
            saving,
            selected: [...selectedIndices].sort((a, b) => a - b),
            total: checkboxByIdx.size,
        }),
    });
})(globalThis);
