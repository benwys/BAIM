"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;

    // N20: a caption taller than two lines leaves the image. It sits in a box
    // of at most 30 % of the viewport height outside the image (above for the
    // top position, below for the bottom one), scrolls, and the layout
    // reserves its height through getCapHeight().
    const CAPTION_LINE_PX = 18;
    const LONG_CAPTION_PX = CAPTION_LINE_PX * 2 + 2;
    const LONG_CAPTION_VIEWPORT_SHARE = 0.3;
    const MAX_WIDTH_RELAYOUTS = 3;
    let relayoutPending = false;

    function captionSide() {
        return runtime.cfg.current.hz.capPos ? "bottom" : "top";
    }

    function borderWidth(side) {
        const box = PVI.DBOX || {};
        return side === "top" ? (box.tbm || 0) - (box.mt || 0) : (box.bbm || 0) - (box.mb || 0);
    }

    function placeCaption(c, long) {
        const side = captionSide();
        const other = side === "top" ? "bottom" : "top";
        if (long) {
            c.style[side] = "auto";
            c.style[other] = `calc(100% + ${borderWidth(side)}px)`;
        } else {
            c.style[other] = "";
            c.style[side] = c.baseOffset + "px";
        }
    }

    // keepSize: in full zoom only re-place the popup (as rotation does), so a
    // caption change caused by the user's own zoom does not undo that zoom.
    function relayout(keepSize) {
        if (relayoutPending) return;
        relayoutPending = true;
        runtime.lifecycle.animationFrame(() => {
            relayoutPending = false;
            if (PVI.state !== 4 || PVI.galleryState === 2 || !PVI.CAP) return;
            if (!PVI.fullZm) PVI.show();
            else if (keepSize) PVI.m_move();
            else PVI.resize(PVI.resizeMode || false);
        });
    }

    // Zoom steps animate the popup width, so the current layout can still be
    // mid-transition. Measure the wrap at the target width instead (F123).
    function naturalHeight(c, width) {
        const { width: savedWidth, maxWidth: savedMaxWidth } = c.style;
        if (width > 0) {
            const box = win.getComputedStyle(PVI.DIV);
            const padding = (parseFloat(box.paddingLeft) || 0) + (parseFloat(box.paddingRight) || 0);
            c.style.maxWidth = "none";
            c.style.width = width + padding + "px";
        }
        const height = c.scrollHeight;
        c.style.width = savedWidth;
        c.style.maxWidth = savedMaxWidth;
        return height;
    }

    function fitLongCaption(c) {
        if (c.style.display === "none") return;
        const span = c.lastChild;
        const text = span.style.display === "none" ? "" : span.textContent;
        const key = [text, c.style.whiteSpace, runtime.state.winH, captionSide()].join("\n");
        // The wrap depends on the popup width too (zoom, fit modes, F123).
        const width = Math.round(parseFloat(PVI.DIV.style.width) || PVI.DIV.clientWidth || 0);
        const sameText = c.longKey === key;
        if (sameText && c.longWidth === width) return;
        if (!sameText) c.longRelayouts = 0;
        c.longKey = key;
        c.longWidth = width;
        const previous = c.longReserve || 0;
        c.classList.remove("long");
        c.style.maxHeight = "";
        placeCaption(c, false);
        const natural = text && win.getComputedStyle(c).whiteSpace !== "nowrap" ? naturalHeight(c, width) : 0;
        c.longText = text;
        c.longReserve = natural > LONG_CAPTION_PX
            ? Math.min(natural, Math.floor(runtime.state.winH * LONG_CAPTION_VIEWPORT_SHARE))
            : 0;
        if (c.longReserve) {
            c.classList.add("long");
            c.style.maxHeight = c.longReserve + "px";
            placeCaption(c, true);
        }
        if (c.longReserve === previous) return;
        if (!sameText) {
            relayout(false);
            return;
        }
        // In hover mode a relayout refits the popup, which changes the width
        // again; bound that feedback. Full zoom only re-places the popup.
        if (!PVI.fullZm && c.longRelayouts >= MAX_WIDTH_RELAYOUTS) return;
        c.longRelayouts++;
        relayout(true);
    }

    function updateBadge(c) {
        const badge = c.querySelector(".badge");
        if (!badge) return false;
        const text = runtime.cfg.current.hz.capMediaBadge && !PVI.fullZm && PVI.galleryState < 2
            ? runtime.toolbar?.mediaBadge?.() || ""
            : "";
        badge.textContent = text;
        badge.style.display = text ? "inline-block" : "none";
        return !!text;
    }

    Object.assign(PVI, {
        createCAP: function () {
            if (PVI.CAP) return;
            PVI.CAP = doc.createElement("div");
            PVI.CAP.id = "imagus-caption";
            runtime.dom.buildNodes(PVI.CAP, [
                { tag: "b", attrs: { style: "display: none;" } },
                { tag: "b", attrs: { style: `display: ${runtime.cfg.current.hz.capWH ? "inline-block" : "none"}` } },
                { tag: "b", attrs: { class: "time", style: "display: none;" } },
                { tag: "b", attrs: { class: "badge", style: "display: none;" } },
                { tag: "b", attrs: { class: "side" } },
                { tag: "span", attrs: { style: "color: inherit; display: " + (runtime.cfg.current.hz.capText ? "inline-block" : "none") } },
            ]);
            PVI.CAP_TIME = PVI.CAP.children[2];
            var e = PVI.CAP.firstElementChild;
            do {
                e.IMGS_ = e.IMGS_c = true;
            } while ((e = e.nextElementSibling));
            PVI.CAP.IMGS_ = PVI.CAP.IMGS_c = true;
            PVI.create();
            e = runtime.cfg.current.hz.capStyle;
            PVI.palette.wh_fg = e ? "rgb(100, 0, 0)" : "rgb(204, 238, 255)";
            PVI.palette.wh_fg_hd = e ? "rgb(255, 0, 0)" : "rgb(120, 210, 255)";
            PVI.CAP.style.cssText = `white-space: ${runtime.cfg.current.hz.capWrapByDef ? "pre-line" : "nowrap"};`;
            e = runtime.cfg.current.hz.capPos ? "bottom" : "top";
            const capShift = runtime.cfg.current.hz.capOver ? 0 : -18;
            PVI.CAP.overhead = Math.max(capShift, Math.min(0, PVI.DBOX[e[0] + "p"] + capShift));
            PVI.CAP.baseOffset = PVI.CAP.overhead;
            PVI.CAP.style[e] = PVI.CAP.overhead + "px";
            PVI.CAP.overhead = Math.max(0, -PVI.CAP.overhead - PVI.DBOX[e[0] + "bm"]);

            PVI.CAP.classList.toggle("bottom", runtime.cfg.current.hz.capPos === 1);
            PVI.CAP.classList.toggle("outside", !runtime.cfg.current.hz.capOver);
            PVI.CAP.classList.toggle("light", runtime.cfg.current.hz.capStyle === 1);
            PVI.DIV.appendChild(PVI.CAP);
        },

        prepareCaption: function (trg, caption) {
            if (caption && typeof caption === "string") {
                if (caption.includes("<")) {
                    caption = caption.replace(/<[^>]+>/g, "");
                }
                if (caption.includes("&")) {
                    PVI.domParser = PVI.domParser || new win.DOMParser();
                    caption = PVI.domParser.parseFromString(caption, "text/html").body.textContent || "";
                }
                trg.IMGS_caption = caption.trim().replace(/[\n\r]+/g, " ");
            } else trg.IMGS_caption = "";
        },

        getCapHeight() {
            const c = PVI.CAP;
            const hz = runtime.cfg.current.hz;
            if (!c || PVI.DIV.curdeg % 360 || c.state === 0) return 0;
            if (!(c.state === 2 || (PVI.TRG?.IMGS_caption && hz.capText) || PVI.TRG?.IMGS_album ||
                hz.capWH || hz.capMediaBadge)) return 0;
            if (c.longReserve > 0 && c.longText === (PVI.TRG?.IMGS_caption || "")) {
                const margin = captionSide() === "top" ? PVI.DBOX.mt : PVI.DBOX.mb;
                return Math.max(0, c.longReserve - (margin || 0));
            }
            return c.overhead || 0;
        },

        flash_caption: function () {
            PVI.timers.pileflicker = 0;
            PVI.timers.pile_flash = runtime.lifecycle.interval(PVI.flick_caption, 150);
        },

        flick_caption: function () {
            if (PVI.timers.pileflicker++ >= runtime.cfg.current.hz.capFlashCount * 2) {
                PVI.timers.pileflicker = null;
                runtime.lifecycle.cancelTimer(PVI.timers.pile_flash);
                return;
            }
            var s = PVI.CAP.firstChild.style;
            s.backgroundColor = s.backgroundColor === PVI.palette.pile_bg ? "red" : PVI.palette.pile_bg;
        },

        updateCaption: function (e, width, height) {
            var c = PVI.CAP,
                h;
            if (!c || c.state === 0 || !PVI.TRG) return;

            if (e?.type === "timeupdate" || e?.type === "loadedmetadata") {
                // display video remaining time
                if (PVI.PLAYER.duration()) {
                    let remain = Math.floor(PVI.PLAYER.duration() - PVI.PLAYER.currentTime());
                    if (Number.isFinite(remain) && (PVI.PLAYER._remain !== remain || e.type === "loadedmetadata")) {
                        PVI.PLAYER._remain = remain;
                        const text = `[-${Math.floor(remain / 60)}:${('0' + (remain % 60)).slice(-2)}]`;
                        PVI.CAP_TIME.textContent = text;
                        PVI.CAP_TIME.style.display = "inline-block";
                    }
                }
                if (e.type === "loadedmetadata" && updateBadge(c)) c.children[1].style.display = "none";
                return;
            }

            if (PVI.TRG?.IMGS_album)
                if (c.firstChild.style.display === "none" && (h = PVI.stack[PVI.TRG.IMGS_album]) && h[2]) {
                    h = c.firstChild.style;
                    h.color = PVI.palette.pile_fg;
                    h.backgroundColor = PVI.palette.pile_bg;
                    h.display = "inline-block";
                    if (runtime.cfg.current.hz.capFlashCount) {
                        if (runtime.cfg.current.hz.capFlashCount > 5) runtime.cfg.current.hz.capFlashCount = 5;
                        runtime.lifecycle.cancelTimer(PVI.timers.pile_flash);
                        PVI.timers.pile_flash = runtime.lifecycle.timeout(PVI.flash_caption, PVI.anim.maxDelay);
                    }
                }
            if (PVI.CNT !== PVI.IFR) {
                h = c.children[1];
                if (runtime.cfg.current.hz.capWH || c.state === 2) {
                    h.style.display = "inline-block";
                    h.style.color = PVI.palette[PVI.TRG.IMGS_HD === false ? "wh_fg_hd" : "wh_fg"];
                    h.textContent = (PVI.TRG.IMGS_SVG ? PVI.stack[PVI.IMG.src] : [PVI.CNT.naturalWidth, PVI.CNT.naturalHeight]).join("×");
                    const scale = Math.round((height || PVI.CNT.offsetHeight) / PVI.CNT.naturalHeight * 100);
                    if (scale !== 100 && Number.isFinite(scale) && PVI.galleryState < 2) {
                        h.textContent += ` (${scale}%)`;
                    }
                } else h.style.display = "none";
            }
            // The badge already carries the dimensions, so it replaces them in hover mode.
            if (updateBadge(c)) c.children[1].style.display = "none";

            h = c.lastChild;
            if (runtime.cfg.current.hz.capText || c.state === 2) {
                h.textContent = PVI.TRG.IMGS_caption || "";
                h.style.display = "inline";
            } else h.style.display = "none";
            c.style.display = PVI.DIV.curdeg % 360 ? "none" : "block";
            fitLongCaption(c);
        },
    });
})();
