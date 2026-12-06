"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;

    Object.assign(PVI, {
        createCAP: function () {
            if (PVI.CAP) return;
            PVI.CAP = doc.createElement("div");
            PVI.CAP.id = "imagus-caption";
            runtime.dom.buildNodes(PVI.CAP, [
                { tag: "b", attrs: { style: "display: none;" } },
                { tag: "b", attrs: { style: `display: ${runtime.cfg.current.hz.capWH ? "inline-block" : "none"}` } },
                { tag: "b", attrs: { class: "time", style: "display: none;" } },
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
            return PVI.CAP?.overhead &&
                   !(PVI.DIV.curdeg % 360) &&
                   PVI.CAP.state !== 0 &&
                   (PVI.CAP.state === 2 || (PVI.TRG?.IMGS_caption && runtime.cfg.current.hz.capText) || PVI.TRG?.IMGS_album || runtime.cfg.current.hz.capWH)
                       ? PVI.CAP.overhead
                       : 0;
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

            h = c.lastChild;
            if (runtime.cfg.current.hz.capText || c.state === 2) {
                h.textContent = PVI.TRG.IMGS_caption || "";
                h.style.display = "inline";
            } else h.style.display = "none";
            c.style.display = PVI.DIV.curdeg % 360 ? "none" : "block";
        },
    });
})();
