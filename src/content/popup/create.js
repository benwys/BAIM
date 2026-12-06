"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;

    async function injectCss(file, text, inHead) {
        let css = "";
        if (file) {
            const name = file === "content/styles.css" ? "styles.css" : "videojs.css";
            const result = await runtime.messaging.send({ cmd: "get_asset", name });
            if (result.error) throw new Error(result.message || result.error);
            css = result.text;
        }
        if (text) {
            css += text;
        }

        let style = document.createElement('style');
        style.textContent = css;
        if (inHead) {
            document.head.appendChild(style);
        } else {
            PVI.ROOT?.shadowRoot?.appendChild(style);
        }
    }

    Object.assign(runtime.create, { injectCss });

    Object.assign(PVI, {
        create: async function () {
            if (PVI.DIV || PVI.state < 0) return;

            PVI.ROOT = doc.createElement("div");
            PVI.ROOT.classList.add("imagus");
            PVI.ROOT.attachShadow({ mode: "open" });
            doc.documentElement.appendChild(PVI.ROOT);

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

            await runtime.create.injectCss("content/styles.css")
            await runtime.create.injectCss("", runtime.cfg.current.hz.customCss);

            PVI.DIV.id = "imagus-popup";
            PVI.DIV.IMGS_ = PVI.DIV.IMGS_c = PVI.LDR.IMGS_ = PVI.LDR.IMGS_c = PVI.VID.IMGS_ = PVI.VID.IMGS_c = PVI.IMG.IMGS_ = PVI.IMG.IMGS_c = true;
            PVI.DIV.curdeg = 0;
            PVI.LDR.wh = [35, 35];
            var onLDRLoad = function () {
                this.removeEventListener("load", onLDRLoad, false);
                onLDRLoad = null;
                var x = win.getComputedStyle(this);
                this.wh = [
                    x.width ? parseInt(x.width, 10) : this.naturalWidth || this.wh[0],
                    x.height ? parseInt(x.height, 10) : this.naturalHeight || this.wh[1],
                ];
            };
            PVI.LDR.addEventListener("load", onLDRLoad, false);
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
            PVI.IMG.addEventListener("error", PVI.content_onerror);
            PVI.IMG.addEventListener("load", PVI.content_onload);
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
                PVI.DIV.addEventListener("mousemove", function (e) {
                    if (!PVI.CNT.contains(e.target) || (PVI.isVideo() && PVI.VIDEOJS.clientHeight - 35 < (e.offsetY || e.layerY || 0))) {
                        clearTimeout(PVI.timers.cursor_hide);
                        return;
                    }
                    if (PVI.timers.cursor_hide) clearTimeout(PVI.timers.cursor_hide);
                    PVI.CNT.style.cursor = "";
                    PVI.timers.cursor_hide = setTimeout(PVI.DIV.cursor_hide, runtime.cfg.current.hz.hideIdleCursor);
                });
                PVI.DIV.addEventListener(
                    "mouseout",
                    function (e) {
                        if (e.target !== PVI.CNT) return;
                        clearTimeout(PVI.timers.cursor_hide);
                        PVI.CNT.style.cursor = "";
                    },
                    false
                );
            } else if (runtime.cfg.current.hz.hideIdleCursor >= 0) PVI.IMG.style.cursor = "none";

            PVI.DIV.addEventListener("mousedown", runtime.mouse.onMouseDown, true);
            PVI.DIV.addEventListener(
                "dragstart",
                function (e) {
                    runtime.dom.pdsp(e, false);
                },
                true
            );

            let docEl = PVI.ROOT.shadowRoot;
            docEl.appendChild(PVI.LDR);
            docEl.appendChild(PVI.DIV);
            PVI.DBOX = {};
            x = win.getComputedStyle(PVI.DIV);

            // temporarely until EXT rule is updated
            PVI.DIV.style.border = x.border;
            PVI.DIV.style.boxShadow = x.boxShadow;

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
            if (runtime.cfg.current.hz.capText || runtime.cfg.current.hz.capWH) PVI.createCAP();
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
            PVI.GLR.style.display = 'none';
            PVI.DIV.appendChild(PVI.GLR);
            PVI.GLR.addEventListener('mousedown', runtime.dom.pdsp, true);
            PVI.GLR.addEventListener('click', PVI.galleryClick, true);

            // create popup toolbar
            const BOTTONS = {
                "X": { tag: "button", text: "≡", attrs: { "data-action": "hide", title: runtime.i18n._("HIDE_TOOLBAR") }, nodes: [
                    { tag: "span", text: "≡" },
                    { tag: "span", text: "⨉" },
                ]},
                "S": { tag: "button", text: "S", attrs: { "data-action": "download", title: runtime.i18n._("SAVE") } },
                "O": { tag: "button", text: "O", attrs: { "data-action": "open", title: runtime.i18n._("OPEN_IN_NEW_TAB") } },
                "C": { tag: "button", text: "C", attrs: { "data-action": "copy", title: runtime.i18n._("COPY_URL") } },
                "T": { tag: "button", text: "T", attrs: { "data-action": "copy_caption", title: runtime.i18n._("COPY_CAPTION") } },
                "I": { tag: "button", text: "I", attrs: { "data-action": "copy_image", title: runtime.i18n._("COPY_IMG") } },
                "G": { tag: "button", text: "G", attrs: { "data-action": "gallery", title: runtime.i18n._("GALLERY") } },
                "#": { tag: "button", text: "#", attrs: { "data-action": "goto", title: runtime.i18n._("GOTO_SEARCH") } },
                "R": { tag: "button", text: "↻", attrs: { "data-action": "rotate", title: runtime.i18n._("ROTATE_RIGHT") } },
                "P": { tag: "button", text: "P", attrs: { "data-action": "preferences", title: runtime.i18n._("PREFERENCES") } },
            };
            const btns = runtime.cfg.current.hz.toolbarButtons.toUpperCase().split("").map(b => BOTTONS[b] || null).filter(Boolean);
            runtime.dom.buildNodes(PVI.DIV, [{
                tag: "div",
                attrs: { id: "imagus-toolbar", "data-mode": runtime.cfg.current.hz.toolbar },
                nodes: btns,
            }]);
            PVI.TBAR = PVI.DIV.querySelector("#imagus-toolbar");
            PVI.TBAR.addEventListener("click", PVI.tbarClick);
            PVI.TBAR.addEventListener("mousedown", PVI.tbarClick);

            // append message container
            PVI.MSG.id = "imagus-message-area";
            docEl.appendChild(PVI.MSG);

            PVI.reset();
        },

        showHVR: function (visible = true, target) {
            PVI.create();
            if (!PVI.HVR) return;
            clearTimeout(PVI.timers.hvr_hide);
            if (!visible){
                if (PVI.HVR?.style.opacity !== "0" && (!target || target === PVI.TRG || PVI.ROOT.contains(target))) {
                    PVI.timers.hvr_hide = setTimeout(() => PVI.HVR.style.opacity = "0", 0);
                }
                win.removeEventListener("scrollend", PVI.updateHVR, { passive: true });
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
            win.addEventListener("scrollend", PVI.updateHVR, { passive: true });
        },

        updateHVR: function () {
            PVI.showHVR();
        },
    });
})();
