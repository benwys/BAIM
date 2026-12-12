"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;

    const styles = new Map();
    let popupCss;
    let themeSubscribed = false;
    let lastAutoBorder = "";
    let lastAutoBoxShadow = "";

    function normalizeTheme(theme) {
        return theme === "light" || theme === "dark" ? theme : "system";
    }

    function applyTheme(theme) {
        if (!PVI.ROOT) return;
        const next = normalizeTheme(theme);
        if (PVI.ROOT.dataset.theme === next) return;
        PVI.ROOT.dataset.theme = next;
        if (PVI.DIV) {
            const syncBorder = !PVI.DIV.style.border || PVI.DIV.style.border === lastAutoBorder;
            const syncShadow = !PVI.DIV.style.boxShadow || PVI.DIV.style.boxShadow === lastAutoBoxShadow;
            if (syncBorder) PVI.DIV.style.border = "";
            if (syncShadow) PVI.DIV.style.boxShadow = "";
            if (syncBorder || syncShadow) {
                const computed = win.getComputedStyle(PVI.DIV);
                if (syncBorder) PVI.DIV.style.border = lastAutoBorder = computed.border;
                if (syncShadow) PVI.DIV.style.boxShadow = lastAutoBoxShadow = computed.boxShadow;
            }
        }
    }

    function updateBackdrop(visible) {
        const backdrop = PVI.ROOT?._backdrop;
        if (backdrop) {
            const raw = Number(runtime.cfg.current?.hz?.backdrop) || 0;
            const pct = Math.min(90, Math.max(0, raw));
            if (visible && pct > 0) {
                backdrop.style.setProperty("--baim-backdrop-opacity", String(pct / 100));
                backdrop.classList.add("show");
            } else {
                backdrop.classList.remove("show");
                backdrop.style.removeProperty("--baim-backdrop-opacity");
            }
        }
        if (!visible || PVI.galleryState === 2) {
            runtime.toolbar?.hideInfo?.();
        } else if (PVI.INFO && !PVI.INFO.hidden) {
            runtime.toolbar?.refreshInfo?.();
        }
    }

    function loadCss(name) {
        if (!styles.has(name)) {
            const pending = runtime.messaging.send({ cmd: "get_asset", name }).then(result => {
                if (result.error) throw new Error(result.message || result.error);
                return result.text;
            }).catch(error => {
                styles.delete(name);
                throw error;
            });
            styles.set(name, pending);
        }
        return styles.get(name);
    }

    function appendCss(root, text) {
        const style = doc.createElement("style");
        style.textContent = text;
        root.appendChild(style);
    }

    const TOOLBAR_CORNERS = Object.freeze({
        tl: "top-left",
        tr: "top-right",
        bl: "bottom-left",
        br: "bottom-right",
    });
    const TOOLBAR_CORNER_RE = /^@(tl|tr|bl|br):/i;

    // N17: `hz.toolbarButtons` may start with an optional corner prefix
    // (`@tl:`, `@tr:`, `@bl:`, `@br:`); top-right stays prefixless.
    function parseToolbarButtons(raw, fallback) {
        const text = typeof raw === "string" ? raw.trim() : fallback;
        const match = TOOLBAR_CORNER_RE.exec(text);
        return {
            corner: match ? TOOLBAR_CORNERS[match[1].toLowerCase()] : TOOLBAR_CORNERS.tr,
            buttons: match ? text.slice(match[0].length) : text,
        };
    }

    async function prepareStyles() {
        popupCss ??= await loadCss("styles.css");
    }

    async function injectVideoStyle(root) {
        const css = await loadCss("videojs.css");
        if (root === PVI.ROOT) appendCss(root.shadowRoot, css);
    }

    Object.assign(runtime.create, { prepareStyles, injectVideoStyle, applyTheme, updateBackdrop, parseToolbarButtons });

    Object.assign(PVI, {
        create: function () {
            if (PVI.DIV || PVI.state < 0 || popupCss === undefined || !runtime.cfg.current) return;

            if (!themeSubscribed && BAIM.bridge?.onPrefsChanged) {
                themeSubscribed = true;
                BAIM.bridge.onPrefsChanged(prefs => {
                    applyTheme(prefs?.ui?.theme ?? runtime.cfg.current?.ui?.theme);
                });
            }

            PVI.ROOT = doc.createElement("div");
            PVI.ROOT.classList.add("imagus");
            PVI.ROOT.dataset.theme = normalizeTheme(runtime.cfg.current.ui?.theme);
            PVI.ROOT.style.visibility = "hidden";
            const shadow = PVI.ROOT.attachShadow({ mode: "open" });
            appendCss(shadow, popupCss);
            appendCss(shadow, runtime.cfg.current.hz.customCss);
            doc.documentElement.appendChild(PVI.ROOT);

            const backdrop = doc.createElement("div");
            backdrop.id = "imagus-backdrop";
            backdrop.IMGS_ = backdrop.IMGS_c = true;
            PVI.ROOT._backdrop = backdrop;

            var x, y, z, p;
            PVI.HLP = doc.createElement("a");
            PVI.DIV = doc.createElement("div");
            PVI.VID = doc.createElement("video");
            PVI.IMG = doc.createElement("img");
            PVI.CNT = PVI.IMG;
            PVI.LDR = PVI.IMG.cloneNode(false);
            PVI.HVR = doc.createElement("div");
            PVI.GLR = doc.createElement("div");
            PVI.MSG = doc.createElement("div");

            PVI.DIV.id = "imagus-popup";
            PVI.DIV.tabIndex = -1;
            PVI.DIV.IMGS_ = PVI.DIV.IMGS_c = PVI.LDR.IMGS_ = PVI.LDR.IMGS_c = PVI.VID.IMGS_ = PVI.VID.IMGS_c = PVI.IMG.IMGS_ = PVI.IMG.IMGS_c = true;
            PVI.DIV.curdeg = 0;
            PVI.DIV.dataset.rotate = "0";
            PVI.LDR.wh = [35, 35];
            var onLDRLoad = function () {
                runtime.lifecycle.unlisten(this, "load", onLDRLoad, false);
                onLDRLoad = null;
                const view = this.ownerDocument.defaultView;
                if (PVI.LDR !== this || !this.isConnected || !view) return;
                let style;
                try {
                    style = view.getComputedStyle(this);
                } catch (error) {
                    if (
                        error?.name !== "SecurityError" &&
                        error?.name !== "NS_ERROR_XPC_SECURITY_MANAGER_VETO"
                    ) throw error;
                    return;
                }
                if (!style) return;
                this.wh = [
                    Number.parseInt(style.width, 10) || this.naturalWidth || this.wh[0],
                    Number.parseInt(style.height, 10) || this.naturalHeight || this.wh[1],
                ];
            };
            runtime.lifecycle.listen(PVI.LDR, "load", onLDRLoad, false);
            PVI.LDR.alt = "";
            PVI.LDR.id = "imagus-loader";
            PVI.LDR.draggable = false;
            PVI.LDR.src =
                "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHhtbG5zOng9Imh0dHA6Ly93d3cudzMub3JnLzE5OTkveGxpbmsiIHZpZXdCb3g9IjAgMCAxMDAgMTAwIiBwcmVzZXJ2ZUFzcGVjdFJhdGlvPSJ4TWluWU1pbiBub25lIj48Zz48cGF0aCBpZD0icCIgZD0iTTMzIDQyYTEgMSAwIDAgMSA1NS0yMCAzNiAzNiAwIDAgMC01NSAyMCIvPjx1c2UgeDpocmVmPSIjcCIgdHJhbnNmb3JtPSJyb3RhdGUoNzIgNTAgNTApIi8+PHVzZSB4OmhyZWY9IiNwIiB0cmFuc2Zvcm09InJvdGF0ZSgxNDQgNTAgNTApIi8+PHVzZSB4OmhyZWY9IiNwIiB0cmFuc2Zvcm09InJvdGF0ZSgyMTYgNTAgNTApIi8+PHVzZSB4OmhyZWY9IiNwIiB0cmFuc2Zvcm09InJvdGF0ZSgyODggNTAgNTApIi8+PGFuaW1hdGVUcmFuc2Zvcm0gYXR0cmlidXRlTmFtZT0idHJhbnNmb3JtIiB0eXBlPSJyb3RhdGUiIHZhbHVlcz0iMzYwIDUwIDUwOzAgNTAgNTAiIGR1cj0iMS44cyIgcmVwZWF0Q291bnQ9ImluZGVmaW5pdGUiLz48L2c+PC9zdmc+";
            x =
                "display: none; visibility: inherit !important; background: none; position: relative; width: 100%; height: 100%; max-width: inherit; max-height: inherit; margin: 0; padding: 0; border: 0; ";

            PVI.IMG.alt = "";
            PVI.IMG.style.cssText = x + "; image-orientation: initial !important";
            PVI.IMG.classList.add("content");
            runtime.lifecycle.listen(PVI.IMG, "error", PVI.content_onerror);
            runtime.lifecycle.listen(PVI.IMG, "load", PVI.content_onload);
            PVI.DIV.appendChild(PVI.IMG);

            PVI.VID.style.display = "none";
            PVI.VID.id = "imagus-videojs";
            PVI.VID.classList.add("content", "video-js");
            PVI.DIV.appendChild(PVI.VID);

            if (runtime.cfg.current.hz.hideIdleCursor >= 50) {
                PVI.DIV.cursor_hide = function () {
                    PVI.CNT.style.cursor = "none";
                    PVI.timers.cursor_hide = null;
                };
                runtime.lifecycle.listen(PVI.DIV, "mousemove", function (e) {
                    if (!PVI.CNT.contains(e.target) || (PVI.VIDEOJS && PVI.VIDEOJS.clientHeight - 35 < (e.offsetY || e.layerY || 0))) {
                        runtime.lifecycle.cancelTimer(PVI.timers.cursor_hide);
                        return;
                    }
                    if (PVI.timers.cursor_hide) runtime.lifecycle.cancelTimer(PVI.timers.cursor_hide);
                    PVI.CNT.style.cursor = "";
                    PVI.timers.cursor_hide = runtime.lifecycle.timeout(PVI.DIV.cursor_hide, runtime.cfg.current.hz.hideIdleCursor);
                });
                runtime.lifecycle.listen(PVI.DIV, "mouseout",
                    function (e) {
                        if (e.target !== PVI.CNT) return;
                        runtime.lifecycle.cancelTimer(PVI.timers.cursor_hide);
                        PVI.CNT.style.cursor = "";
                    },
                    false
                );
            } else if (runtime.cfg.current.hz.hideIdleCursor >= 0) PVI.IMG.style.cursor = "none";

            runtime.lifecycle.listen(PVI.DIV, "mousedown", function (e) {
                if (PVI.INFO?.contains(e.target)) return;
                if (e.button === 0 && PVI.fullZm && (PVI.TBAR?.contains(e.target) || PVI.STRIP?.contains(e.target))) return;
                return runtime.mouse.onMouseDown(e);
            }, true);
            runtime.lifecycle.listen(PVI.DIV, "click", function (e) {
                if (PVI.INFO?.contains(e.target)) {
                    e.stopImmediatePropagation();
                }
            }, true);
            runtime.lifecycle.listen(PVI.DIV, "dragstart",
                function (e) {
                    runtime.download.dragStart(e);
                    runtime.dom.pdsp(e, false);
                },
                true
            );

            let docEl = PVI.ROOT.shadowRoot;
            docEl.appendChild(backdrop);
            docEl.appendChild(PVI.LDR);
            docEl.appendChild(PVI.DIV);
            PVI.DBOX = {};
            x = win.getComputedStyle(PVI.DIV);

            // temporarely until EXT rule is updated
            PVI.DIV.style.border = lastAutoBorder = x.border;
            PVI.DIV.style.boxShadow = lastAutoBoxShadow = x.boxShadow;

            y = {
                mt: "marginTop",
                mr: "marginRight",
                mb: "marginBottom",
                ml: "marginLeft",
                bt: "borderTopWidth",
                br: "borderRightWidth",
                bb: "borderBottomWidth",
                bl: "borderLeftWidth",
                pt: "paddingTop",
                pr: "paddingRight",
                pb: "paddingBottom",
                pl: "paddingLeft",
            };
            for (z in y) {
                if (z[0] === "m") PVI.DBOX[z] = parseInt(x[y[z]], 10);
                if (z[1] === "t" || z[1] === "b") {
                    p = z[1] + (z[0] === "p" ? "p" : "bm");
                    PVI.DBOX[p] = (PVI.DBOX[p] || 0) + parseInt(x[y[z]], 10);
                }
                p = (z[1] === "l" || z[1] === "r" ? "w" : "h") + (z[0] === "m" ? "m" : "pb");
                PVI.DBOX[p] = (PVI.DBOX[p] || 0) + parseInt(x[y[z]], 10);
            }
            PVI.anim = {
                maxDelay: 0,
            };
            y = "transition";
            if (x[y + "Property"]) {
                p = /,\s*/;
                p = [x[y + "Property"].split(p), x[y + "Duration"].replace(/initial/g, "0s").split(p)];
                PVI.anim.css = x[y] || PVI.DIV.style[y];
                ["opacity", "left", "top", "width", "height"].forEach(function (el) {
                    var idx = p[0].indexOf(el),
                        val = parseFloat(p[1][idx]) * 1e3;
                    if (val > 0 && idx > -1) {
                        PVI.anim[el] = val;
                        if (val > PVI.anim.maxDelay) PVI.anim.maxDelay = val;
                        if (el === "opacity" && x.opacity) PVI.DIV.opacity = "" + Math.max(0.01, x.opacity);
                    }
                });
            }
            const { capText, capWH, capMediaBadge } = runtime.cfg.current.hz;
            if (capText || capWH || capMediaBadge) PVI.createCAP();
            if (doc.querySelector("embed, object")) {
                PVI.DIV.insertBefore(doc.createElement("iframe"), PVI.DIV.firstElementChild);
                PVI.DIV.firstChild.style.cssText = "z-index: -1; width: 100%; height: 100%; position: absolute; left: 0; top: 0; border: 0";
            }

            // mark over the hovered object
            PVI.HVR.id = "imagus-hover";
            PVI.HVR.style.cssText = `display: none;`;
            docEl.appendChild(PVI.HVR);

            // gallery container
            PVI.GLR.id = 'imagus-gallery';
            PVI.GLR.classList.add("content");
            PVI.GLR.setAttribute("role", "region");
            PVI.GLR.setAttribute("aria-label", runtime.i18n._("GALLERY"));
            PVI.GLR.style.display = 'none';
            PVI.DIV.appendChild(PVI.GLR);
            runtime.lifecycle.listen(PVI.GLR, 'mousedown', runtime.dom.pdsp, true);
            runtime.lifecycle.listen(PVI.GLR, 'click', PVI.galleryClick, true);
            runtime.lifecycle.listen(PVI.GLR, 'keydown', PVI.galleryKeydown, true);

            // create popup toolbar
            const LEGACY_DEFAULT_TOOLBAR = "XSOCTIG#RP";
            const DEFAULT_TOOLBAR = "X+-FHVLR?UKSOCTIG#BPZ";
            const makeBtn = (action, title, text, extraAttrs, nodes) => {
                const ariaLabel = title.split("\n")[0].trim() || title;
                const def = {
                    tag: "button",
                    attrs: {
                        type: "button",
                        "data-action": action,
                        title,
                        "aria-label": ariaLabel,
                        ...extraAttrs,
                    },
                };
                if (nodes) def.nodes = nodes;
                else def.text = text;
                return def;
            };
            const BUTTONS = {
                "X": makeBtn("toolbarHide", runtime.i18n._("HIDE_TOOLBAR"), "≡", null, [
                    { tag: "span", text: "≡" },
                    { tag: "span", text: "⨉" },
                ]),
                "+": makeBtn("zoomIn", runtime.i18n._("TOOLBAR_ZOOM_IN"), "+"),
                "-": makeBtn("zoomOut", runtime.i18n._("TOOLBAR_ZOOM_OUT"), "−"),
                "F": makeBtn("fitCycle", runtime.i18n._("TOOLBAR_FIT_CYCLE"), "⤢"),
                "H": makeBtn("flipH", runtime.i18n._("SC_FLIPH"), "⇄"),
                "V": makeBtn("flipV", runtime.i18n._("SC_FLIPV"), "⇅"),
                "L": makeBtn("rotL", runtime.i18n._("SC_ROTL"), "↺"),
                "R": makeBtn("rotR", runtime.i18n._("ROTATE_RIGHT"), "↻"),
                "?": makeBtn("infoToggle", runtime.i18n._("TOOLBAR_INFO"), "ℹ", {
                    "aria-expanded": "false",
                    "aria-controls": "imagus-info",
                }),
                "U": makeBtn("videoLoop", runtime.i18n._("TOOLBAR_LOOP"), "⟳", {
                    "aria-pressed": "false",
                }),
                "K": makeBtn("pip", runtime.i18n._("TOOLBAR_PIP"), "⧉", {
                    "aria-pressed": "false",
                }),
                "S": makeBtn("hz_save", runtime.i18n._("SAVE"), "S"),
                "O": makeBtn("openTab", runtime.i18n._("OPEN_IN_NEW_TAB"), "O"),
                "C": makeBtn("hz_copy", runtime.i18n._("COPY_URL"), "C"),
                "T": makeBtn("copyCaption", runtime.i18n._("COPY_CAPTION"), "T"),
                "I": makeBtn("copyImg", runtime.i18n._("COPY_IMG"), "I"),
                "G": makeBtn("gallery", runtime.i18n._("GALLERY"), "G"),
                "#": makeBtn("albumGoto", runtime.i18n._("GOTO_SEARCH"), "#"),
                "B": makeBtn("send", runtime.i18n._("SC_SENDTO"), "↗"),
                "P": makeBtn("prefs", runtime.i18n._("PREFERENCES"), "P"),
                "Z": makeBtn("hz_reset", runtime.i18n._("TOOLBAR_CLOSE"), "✕"),
            };
            const { corner, buttons: rawBtns } = parseToolbarButtons(runtime.cfg.current.hz.toolbarButtons, DEFAULT_TOOLBAR);
            const upperBtns = rawBtns.toUpperCase();
            const effectiveBtns = upperBtns === LEGACY_DEFAULT_TOOLBAR
                ? DEFAULT_TOOLBAR
                : upperBtns;
            const pipSupported = Boolean(runtime.video?.isPipSupported?.());
            const seen = new Set();
            const btns = [];
            for (const ch of effectiveBtns) {
                if (seen.has(ch)) continue;
                seen.add(ch);
                if (ch === "K" && !pipSupported) continue;
                const def = BUTTONS[ch];
                if (def) btns.push(def);
            }
            runtime.dom.buildNodes(PVI.DIV, [{
                tag: "div",
                attrs: { id: "imagus-toolbar", "data-mode": runtime.cfg.current.hz.toolbar, "data-corner": corner },
                nodes: btns,
            }]);
            PVI.TBAR = PVI.DIV.querySelector("#imagus-toolbar");
            runtime.toolbar?.bindToolbar?.(PVI.TBAR);
            runtime.lifecycle.listen(PVI.TBAR, "click", PVI.tbarClick);
            runtime.lifecycle.listen(PVI.TBAR, "mousedown", PVI.tbarClick);

            // N22: album filmstrip (filled by gallery.js when hz.albumFilmstrip is on)
            PVI.STRIP = doc.createElement("nav");
            PVI.STRIP.id = "imagus-filmstrip";
            PVI.STRIP.setAttribute("aria-label", runtime.i18n._("GALLERY"));
            PVI.STRIP.hidden = true;
            PVI.DIV.appendChild(PVI.STRIP);
            runtime.lifecycle.listen(PVI.STRIP, "mousedown", PVI.filmstripMouseDown);
            runtime.lifecycle.listen(PVI.STRIP, "click", PVI.filmstripClick);

            // create media info panel
            const infoLabel = runtime.i18n._("TOOLBAR_INFO");
            runtime.dom.buildNodes(PVI.DIV, [{
                tag: "section",
                attrs: {
                    id: "imagus-info",
                    role: "region",
                    "aria-label": infoLabel,
                    hidden: "",
                },
                nodes: [
                    { tag: "div", attrs: { class: "baim-info-title" }, text: infoLabel },
                    {
                        tag: "dl",
                        attrs: { class: "baim-info-list" },
                        nodes: [
                            { tag: "dt", text: runtime.i18n._("INFO_TYPE") },
                            { tag: "dd", attrs: { "data-info": "type" } },
                            { tag: "dt", text: runtime.i18n._("INFO_DIMENSIONS") },
                            { tag: "dd", attrs: { "data-info": "dimensions" } },
                            { tag: "dt", text: runtime.i18n._("INFO_SIZE") },
                            { tag: "dd", attrs: { "data-info": "size" } },
                            { tag: "dt", text: runtime.i18n._("INFO_URL") },
                            { tag: "dd", attrs: { "data-info": "url" } },
                        ],
                    },
                ],
            }]);
            PVI.INFO = PVI.DIV.querySelector("#imagus-info");

            // append message container
            PVI.MSG.id = "imagus-message-area";
            PVI.MSG.setAttribute("role", "status");
            PVI.MSG.setAttribute("aria-live", "polite");
            PVI.MSG.setAttribute("aria-atomic", "false");
            docEl.appendChild(PVI.MSG);

            PVI.reset();
            PVI.ROOT.style.removeProperty("visibility");
        },

        showHVR: function (visible = true, target) {
            PVI.create();
            if (!PVI.HVR) return;
            runtime.lifecycle.cancelTimer(PVI.timers.hvr_hide);
            if (!visible){
                if (PVI.HVR?.style.opacity !== "0" && (!target || target === PVI.TRG || PVI.ROOT.contains(target))) {
                    PVI.timers.hvr_hide = runtime.lifecycle.timeout(() => PVI.HVR.style.opacity = "0", 0);
                }
                runtime.lifecycle.unlisten(win, "scrollend", PVI.updateHVR, { passive: true });
                return;
            }
            if (!PVI.TRG || runtime.cfg.current.hz.markOnHovered !== "styled" && runtime.cfg.current.hz.markOnHovered !== "both") return;
            PVI.HVR.TRG = PVI.TRG;
            const rect = PVI.TRG.getBoundingClientRect();
            const style = win.getComputedStyle(PVI.TRG);
            PVI.HVR.style.width = rect.width + "px";
            PVI.HVR.style.height = rect.height + "px";
            PVI.HVR.style.left = rect.x + "px";
            PVI.HVR.style.top = rect.y + "px";
            PVI.HVR.style.borderTopLeftRadius     = (parseInt(style.borderTopLeftRadius, 10) || 2) + "px";
            PVI.HVR.style.borderTopRightRadius    = (parseInt(style.borderTopRightRadius, 10) || 2) + "px";
            PVI.HVR.style.borderBottomLeftRadius  = (parseInt(style.borderBottomLeftRadius, 10) || 2) + "px";
            PVI.HVR.style.borderBottomRightRadius = (parseInt(style.borderBottomRightRadius, 10) || 2) + "px";
            PVI.HVR.style.display = "block";
            PVI.HVR.style.opacity = "1";
            runtime.lifecycle.listen(win, "scrollend", PVI.updateHVR, { passive: true });
        },

        updateHVR: function () {
            PVI.showHVR();
        },
    });
})();
