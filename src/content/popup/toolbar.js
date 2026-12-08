"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win } = runtime.state;

    const TOOLBAR_ACTIONS = new Set([
        "toolbarHide", "zoomIn", "zoomOut", "fitCycle", "flipH", "flipV",
        "rotL", "rotR", "infoToggle", "hz_save", "openTab", "hz_copy",
        "copyCaption", "copyImg", "gallery", "albumGoto", "send", "prefs",
        "hz_reset", "pip", "videoLoop",
    ]);

    const LEGACY_ACTION_MAP = Object.freeze({
        hide: "toolbarHide",
        download: "hz_save",
        open: "openTab",
        copy: "hz_copy",
        copy_caption: "copyCaption",
        copy_image: "copyImg",
        goto: "albumGoto",
        rotate: "rotR",
        preferences: "prefs",
        close: "hz_reset",
    });

    const buttonActions = new WeakMap();
    const boundToolbars = new WeakSet();

    const EXT_TO_MIME = Object.freeze({
        png: "image/png",
        jpg: "image/jpeg",
        jpeg: "image/jpeg",
        jpe: "image/jpeg",
        jfif: "image/jpeg",
        gif: "image/gif",
        webp: "image/webp",
        avif: "image/avif",
        bmp: "image/bmp",
        ico: "image/x-icon",
        svg: "image/svg+xml",
        svgz: "image/svg+xml",
        tif: "image/tiff",
        tiff: "image/tiff",
        mp4: "video/mp4",
        m4v: "video/mp4",
        webm: "video/webm",
        ogv: "video/ogg",
        mov: "video/quicktime",
        m3u8: "application/vnd.apple.mpegurl",
        mpd: "application/dash+xml",
        mp3: "audio/mpeg",
        m4a: "audio/mp4",
        ogg: "audio/ogg",
        oga: "audio/ogg",
        opus: "audio/opus",
        wav: "audio/wav",
        flac: "audio/flac",
    });

    const INFO_CACHE_LIMIT = 50;
    const HEAD_TIMEOUT_MS = 5000;
    const infoCache = new Map();
    let infoSeq = 0;
    let infoAbort = null;

    function resolveAction(rawAction) {
        if (!rawAction) return "";
        return LEGACY_ACTION_MAP[rawAction] || rawAction;
    }

    function registerButton(button, rawAction) {
        const action = resolveAction(rawAction);
        if (!button || !TOOLBAR_ACTIONS.has(action)) return false;
        buttonActions.set(button, action);
        return true;
    }

    function syncPipButton() {
        const pipBtn = PVI.TBAR?.querySelector('button[data-action="pip"]');
        if (!pipBtn) return;
        pipBtn.hidden = !runtime.video?.isPipSupported?.();
    }

    function bindToolbar(tbar) {
        if (!tbar || boundToolbars.has(tbar)) return;
        boundToolbars.add(tbar);
        for (const btn of tbar.querySelectorAll("button")) {
            registerButton(btn, btn.dataset.action);
        }
        syncPipButton();
    }

    function dispatchAction(action, event) {
        if (!action || !TOOLBAR_ACTIONS.has(action)) return false;
        if (BAIM.actions?.run) {
            return BAIM.actions.run(action, { event });
        }
        return false;
    }

    function setInfoExpanded(expanded) {
        const btn = PVI.TBAR?.querySelector('[data-action="infoToggle"]');
        if (btn) btn.setAttribute("aria-expanded", expanded ? "true" : "false");
    }

    function cancelInfoProbe() {
        infoSeq++;
        if (infoAbort) {
            infoAbort.abort();
            infoAbort = null;
        }
    }

    function mimeFromUrl(src) {
        if (!src || typeof src !== "string") return "";
        try {
            const parsed = new URL(src, win.location.href);
            const match = /\.([a-z0-9]{2,5})$/i.exec(parsed.pathname);
            return match ? (EXT_TO_MIME[match[1].toLowerCase()] || "") : "";
        } catch {
            return "";
        }
    }

    function parseDataUrlMeta(src) {
        const match = /^data:([^;,]+)?(;base64)?,(.*)$/i.exec(src);
        if (!match) return { type: "", bytes: null };
        const type = (match[1] || "").trim().toLowerCase();
        const payload = match[3] || "";
        let bytes = null;
        if (match[2]) {
            const cleaned = payload.replace(/\s+/g, "").replace(/=+$/, "");
            bytes = Math.floor((cleaned.length * 3) / 4);
        } else {
            try {
                bytes = new TextEncoder().encode(decodeURIComponent(payload)).length;
            } catch {
                bytes = payload.length;
            }
        }
        return { type, bytes };
    }

    function formatBytes(bytes) {
        if (!Number.isFinite(bytes) || bytes < 0) return "";
        if (bytes < 1024) return `${bytes} B`;
        const units = ["KB", "MB", "GB", "TB"];
        let value = bytes / 1024;
        let idx = 0;
        while (value >= 1024 && idx < units.length - 1) {
            value /= 1024;
            idx++;
        }
        const rounded = value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2);
        return `${rounded} ${units[idx]} (${bytes} B)`;
    }

    function getDimensions() {
        if (PVI.isVideo?.()) {
            const w = PVI.PLAYER?.videoWidth?.() || PVI.VIDEOJS?.naturalWidth || PVI.VID?.videoWidth || 0;
            const h = PVI.PLAYER?.videoHeight?.() || PVI.VIDEOJS?.naturalHeight || PVI.VID?.videoHeight || 0;
            return [w, h];
        }
        if (PVI.TRG?.IMGS_SVG && Array.isArray(PVI.stack[PVI.IMG?.src])) {
            return PVI.stack[PVI.IMG.src].slice(0, 2);
        }
        const w = PVI.IMG?.naturalWidth || PVI.CNT?.naturalWidth || 0;
        const h = PVI.IMG?.naturalHeight || PVI.CNT?.naturalHeight || 0;
        return [w, h];
    }

    function cachePut(src, meta) {
        if (!src || !meta || (!meta.type && meta.bytes === null)) return;
        infoCache.delete(src);
        infoCache.set(src, meta);
        if (infoCache.size > INFO_CACHE_LIMIT) {
            infoCache.delete(infoCache.keys().next().value);
        }
    }

    async function probeMediaMeta(src, signal) {
        if (/^blob:/i.test(src)) {
            try {
                const res = await fetch(src, { signal });
                if (!res.ok) return null;
                const blob = await res.blob();
                return {
                    type: (blob.type || "").split(";")[0].trim().toLowerCase(),
                    bytes: Number.isFinite(blob.size) ? blob.size : null,
                };
            } catch (error) {
                if (!signal?.aborted) console.warn("[BAIM info] blob probe failed", error);
                return null;
            }
        }
        if (!/^https?:/i.test(src)) return null;

        let timer = null;
        const controller = signal ? null : (typeof AbortController === "function" ? new AbortController() : null);
        const activeSignal = signal || controller?.signal;
        if (controller) {
            timer = runtime.lifecycle.timeout(() => controller.abort(), HEAD_TIMEOUT_MS);
        }
        try {
            let response;
            try {
                response = await fetch(src, { method: "HEAD", credentials: "include", signal: activeSignal });
            } catch (error) {
                if (activeSignal?.aborted) throw error;
                response = await fetch(src, { method: "HEAD", signal: activeSignal });
            }
            if (!response.ok) return null;
            const rawType = (response.headers.get("Content-Type") || "").split(";")[0].trim().toLowerCase();
            const rawLen = response.headers.get("Content-Length");
            const trimmedLen = rawLen === null ? "" : rawLen.trim();
            const bytes = /^\d+$/.test(trimmedLen) ? Number(trimmedLen) : null;
            return {
                type: rawType,
                bytes: Number.isFinite(bytes) && bytes >= 0 ? bytes : null,
            };
        } catch (error) {
            if (!activeSignal?.aborted) console.warn("[BAIM info] HEAD probe failed", error);
            return null;
        } finally {
            runtime.lifecycle.cancelTimer(timer);
        }
    }

    function setField(field, value) {
        const el = PVI.INFO?.querySelector(`[data-info="${field}"]`);
        if (el) el.textContent = value;
    }

    function pickMime(headType, fallbackType) {
        if (headType && headType !== "text/html" && headType !== "application/octet-stream") {
            return headType;
        }
        return fallbackType || headType || "";
    }

    const TYPE_LABELS = Object.freeze({
        "image/jpeg": "JPEG",
        "image/svg+xml": "SVG",
        "image/x-icon": "ICO",
        "image/vnd.microsoft.icon": "ICO",
        "video/quicktime": "MOV",
        "video/ogg": "OGV",
        "audio/mpeg": "MP3",
        "application/vnd.apple.mpegurl": "HLS",
        "application/x-mpegurl": "HLS",
        "application/dash+xml": "DASH",
    });

    function typeLabel(type) {
        if (!type || type === "text/html" || type === "application/octet-stream") return "";
        if (TYPE_LABELS[type]) return TYPE_LABELS[type];
        const subtype = type.split("/")[1] || "";
        return subtype.replace(/^x-/, "").split(/[+;.]/)[0].toUpperCase();
    }

    // N20: hover badge such as `640 × 360 · PNG`; the type comes from the
    // data: URL, a cached info probe or the file extension (no new request).
    function mediaBadge() {
        const src = runtime.open.getSrc() || "";
        const [w, h] = getDimensions();
        const type = /^data:/i.test(src)
            ? parseDataUrlMeta(src).type
            : pickMime(infoCache.get(src)?.type || "", mimeFromUrl(src));
        return [w > 0 && h > 0 ? `${w} × ${h}` : "", typeLabel(type)].filter(Boolean).join(" · ");
    }

    function renderMeta({ type, dimensions, size, url }) {
        const unknown = runtime.i18n._("INFO_UNKNOWN");
        setField("type", type || unknown);
        setField("dimensions", dimensions || unknown);
        setField("size", size || unknown);
        setField("url", url || unknown);
    }

    function hideInfo() {
        cancelInfoProbe();
        const restoreInfoBtn = Boolean(
            PVI.INFO && !PVI.INFO.hidden &&
            PVI.INFO.contains(PVI.ROOT?.shadowRoot?.activeElement)
        );
        if (PVI.INFO) {
            PVI.INFO.hidden = true;
            PVI.INFO.dataset.loading = "false";
        }
        setInfoExpanded(false);
        if (restoreInfoBtn && PVI.DIV?.classList.contains("show")) {
            const btn = PVI.TBAR?.querySelector('[data-action="infoToggle"]');
            try { btn?.focus({ preventScroll: true }); } catch { /* ignore */ }
        }
    }

    function refreshInfo() {
        if (!PVI.INFO || !PVI.INFO.isConnected) return false;
        cancelInfoProbe();
        const seq = infoSeq;
        const src = runtime.open.getSrc() || "";
        const [w, h] = getDimensions();
        const dimensions = w > 0 && h > 0 ? `${w} \u00d7 ${h}` : "";
        const fallbackType = mimeFromUrl(src);

        if (/^data:/i.test(src)) {
            const dataMeta = parseDataUrlMeta(src);
            PVI.INFO.dataset.loading = "false";
            renderMeta({
                type: dataMeta.type || fallbackType,
                dimensions,
                size: dataMeta.bytes !== null ? formatBytes(dataMeta.bytes) : "",
                url: src,
            });
            return true;
        }

        const cached = infoCache.get(src);
        if (cached) {
            PVI.INFO.dataset.loading = "false";
            renderMeta({
                type: pickMime(cached.type, fallbackType),
                dimensions,
                size: cached.bytes !== null ? formatBytes(cached.bytes) : "",
                url: src,
            });
            return true;
        }

        renderMeta({
            type: fallbackType,
            dimensions,
            size: "",
            url: src,
        });

        if (!src || !/^(?:https?|blob):/i.test(src)) {
            PVI.INFO.dataset.loading = "false";
            return true;
        }

        PVI.INFO.dataset.loading = "true";
        const controller = typeof AbortController === "function" ? new AbortController() : null;
        infoAbort = controller;
        const timer = controller ? runtime.lifecycle.timeout(() => controller.abort(), HEAD_TIMEOUT_MS) : null;
        probeMediaMeta(src, controller?.signal).then(meta => {
            runtime.lifecycle.cancelTimer(timer);
            if (infoAbort === controller) infoAbort = null;
            if (seq !== infoSeq || !PVI.INFO || PVI.INFO.hidden || !PVI.INFO.isConnected) return;
            if ((runtime.open.getSrc() || "") !== src) return;
            PVI.INFO.dataset.loading = "false";
            if (!meta) return;
            cachePut(src, meta);
            const [curW, curH] = getDimensions();
            renderMeta({
                type: pickMime(meta.type, fallbackType),
                dimensions: curW > 0 && curH > 0 ? `${curW} \u00d7 ${curH}` : dimensions,
                size: meta.bytes !== null ? formatBytes(meta.bytes) : "",
                url: src,
            });
        }).catch(error => {
            runtime.lifecycle.cancelTimer(timer);
            if (infoAbort === controller) infoAbort = null;
            if (seq === infoSeq && PVI.INFO) PVI.INFO.dataset.loading = "false";
            console.warn("[BAIM info] Could not update media info", error);
        });
        return true;
    }

    runtime.toolbar ||= {};
    Object.assign(runtime.toolbar, { bindToolbar, registerButton, syncPipButton, hideInfo, refreshInfo, formatBytes, mediaBadge });

    Object.assign(PVI, {
        hideToolbar: function () {
            if (!PVI.TBAR) return false;
            PVI.TBAR.style.display = "none";
            return true;
        },

        cycleFit: function (event) {
            if (PVI.state !== 4) return false;
            const modes = runtime.state.RESIZE_MODE;
            const order = [modes.ORIG, modes.FITBOTH, modes.FITW, modes.FITH, modes.FIT];
            const current = PVI.resizeMode || runtime.cfg.current?.hz?.resizeMode || modes.ORIG;
            const idx = order.indexOf(current);
            const next = order[(idx + 1) % order.length];
            const hz = runtime.cfg.current.hz;
            PVI.resizeMode = hz.resizeMode = next;
            if (hz.resizeModeType === "memory") {
                runtime.messaging.send({ cmd: "prefs_patch", patch: { hz: { resizeMode: next } } });
            }
            if (PVI.fullZm) {
                runtime.show.transitionOnce();
                PVI.resize(next);
            } else {
                PVI.fzEnable(event ?? {}, next);
            }
            return true;
        },

        toggleInfo: function () {
            if (!PVI.INFO || !PVI.INFO.isConnected || PVI.state !== 4) return false;
            if (!PVI.INFO.hidden) {
                hideInfo();
                return true;
            }
            PVI.INFO.hidden = false;
            setInfoExpanded(true);
            refreshInfo();
            return true;
        },

        tbarClick: function (e) {
            if (!e?.isTrusted) return;
            const btn = e.target?.closest?.("button");
            const action = btn && PVI.TBAR?.contains(btn) ? buttonActions.get(btn) : undefined;
            if (!action || !TOOLBAR_ACTIONS.has(action)) {
                return runtime.dom.pdsp(e);
            }
            if (e.type === "mousedown") {
                if (e.button === 1 && action === "openTab") {
                    dispatchAction("openTab", e);
                }
                return runtime.dom.pdsp(e);
            }
            if (e.type === "mouseup") {
                return runtime.dom.pdsp(e);
            }

            dispatchAction(action, e);
            runtime.dom.pdsp(e);
        },
    });

    if (BAIM.actions?.register) {
        BAIM.actions.register("fitCycle", ({ event } = {}) => (PVI.state === 4 ? PVI.cycleFit(event) : false));
        BAIM.actions.register("infoToggle", () => (PVI.state === 4 ? PVI.toggleInfo() : false));
        BAIM.actions.register("toolbarHide", () => (PVI.state === 4 ? PVI.hideToolbar() : false));
    }
})();
