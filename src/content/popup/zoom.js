"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;

    let hoverWidth;
    let hoverFitMode;

    // N19: Shift+Tab flips hz.hiRes for this page only and never writes it.
    // A settings reload rebuilds cfg.current, so the override is applied again
    // until the page reloads or the stored value itself changes.
    let hiResOverride;
    let hiResStored;
    let hiResSubscribed = false;

    function syncHiResOverride() {
        const hz = runtime.cfg.current?.hz;
        if (!hz || hiResOverride === undefined || !!hz.hiRes === hiResOverride) return;
        if (!!hz.hiRes !== hiResStored) {
            hiResOverride = undefined;
            return;
        }
        hz.hiRes = hiResOverride;
    }

    function toggleSessionHiRes() {
        const hz = runtime.cfg.current.hz;
        if (hiResOverride === undefined) hiResStored = !!hz.hiRes;
        hz.hiRes = !hz.hiRes;
        hiResOverride = hz.hiRes === hiResStored ? undefined : hz.hiRes;
        if (!hiResSubscribed && BAIM.bridge?.onPrefsChanged) {
            hiResSubscribed = true;
            BAIM.bridge.onPrefsChanged(syncHiResOverride);
        }
        PVI.showMsg(runtime.i18n._(hz.hiRes ? "TOAST_HIRES_ON" : "TOAST_HIRES_OFF"));
    }

    function hoverSize(width, height) {
        if (!(width > 0) || !(height > 0)) return null;
        if (hoverFitMode !== undefined) return hoverFitSize(width, height);
        return hoverWidth === undefined ? null : [hoverWidth, hoverWidth * height / width];
    }

    function clearHoverSize() {
        hoverWidth = undefined;
        hoverFitMode = undefined;
    }

    function keyboardZoomFactor(direction) {
        const step = 1 + runtime.cfg.current.hz.zoomStep / 100;
        return direction === "+" ? step : 1 / step;
    }

    function resizeHover(direction) {
        if (!runtime.cfg.current.hz.zoomInHover || (direction !== "+" && direction !== "-")) return false;
        const width = parseFloat(PVI.DIV.style.width);
        if (!(width > 0)) return false;
        hoverFitMode = undefined;
        hoverWidth = Math.max(16, width * keyboardZoomFactor(direction));
        runtime.show.transitionOnce();
        PVI.show();
        return true;
    }

    function hoverFitSize(width, height) {
        const { RESIZE_MODE, winW, winH } = runtime.state;
        const { hz } = runtime.cfg.current;
        const rotated = PVI.DIV.curdeg % 180 !== 0;
        const box = PVI.DBOX;
        const viewW = rotated ? height : width;
        const viewH = rotated ? width : height;
        const wPad = rotated ? box.hpb : box.wpb;
        const hPad = rotated ? box.wpb : box.hpb;
        const fitWidth = (winW - wPad - box.wm) / viewW;
        const fitHeight = (winH - hPad - box.hm - PVI.getCapHeight()) / viewH;
        const maxW = hz.maxW > 0 ? Math.floor(hz.maxW - wPad) : Infinity;
        const maxH = hz.maxH > 0 ? Math.floor(hz.maxH - hPad) : Infinity;
        // The regular hover sizing path supports limits below the zoom minimum.
        if (maxW < 16 || maxH < 16) return null;
        const scales = {
            [RESIZE_MODE.ORIG]: 1,
            [RESIZE_MODE.FIT]: Math.min(1, fitWidth, fitHeight),
            [RESIZE_MODE.FITBOTH]: Math.min(fitWidth, fitHeight),
            [RESIZE_MODE.FITW]: fitWidth,
            [RESIZE_MODE.FITH]: fitHeight,
        };
        const scale = Math.min(scales[hoverFitMode], maxW / viewW, maxH / viewH);
        if (!(scale > 0)) return null;
        return [
            Math.min(width * scale, rotated ? maxH : maxW),
            Math.min(height * scale, rotated ? maxW : maxH),
        ];
    }

    function resizeHoverFit(mode) {
        const dimensions = PVI.TRG?.IMGS_SVG ? PVI.stack[PVI.IMG.src] : [PVI.CNT.naturalWidth, PVI.CNT.naturalHeight];
        if (!(dimensions?.[0] > 0) || !(dimensions[1] > 0)) return false;
        runtime.geometry.viewportDimensions();
        hoverWidth = undefined;
        hoverFitMode = mode;
        runtime.show.transitionOnce();
        PVI.show();
        return true;
    }

    var flip = function (el, ori) {
        if (!el.scale) el.scale = { h: 1, v: 1 };
        el.scale[ori ? "h" : "v"] *= -1;
        ori = el.scale.h !== 1 || el.scale.v !== 1 ? "scale(" + el.scale.h + "," + el.scale.v + ")" : "";
        if (el.curdeg) ori += " rotate(" + el.curdeg + "deg)";
        el.style.transform = ori;
    };

    var rotate = function (deg) {
        if (!PVI.DIV) return;
        deg = typeof deg === 'number' ? deg : (deg ? 90 : -90);
        const prevDeg = PVI.DIV.curdeg || 0;
        const nextDeg = ((prevDeg + deg) % 360 + 360) % 360;
        PVI.DIV.curdeg = nextDeg;
        if (deg === 0 && prevDeg === nextDeg && PVI.DIV.dataset.rotate === String(nextDeg)) return;
        if (PVI.CAP && PVI.CAP.textContent && PVI.CAP.state !== 0) {
            PVI.CAP.style.display = nextDeg ? "none" : "block";
        }
        PVI.DIV.style.transform = nextDeg ? "rotate(" + nextDeg + "deg)" : "";
        PVI.DIV.dataset.rotate = String(nextDeg);
        if (deg === 0) return;
        if (PVI.fullZm) {
            PVI.m_move();
        } else {
            PVI.show();
        }
    };

    function updatePixelated(width, height) {
        if (!PVI.IMG) return;
        const enabled = !!runtime.cfg.current?.hz?.pixelated;
        const isImage = PVI.CNT === PVI.IMG && !PVI.TRG?.IMGS_SVG && PVI.galleryState < 2;
        const natW = PVI.IMG.naturalWidth;
        const natH = PVI.IMG.naturalHeight;
        const w = width ?? parseFloat(PVI.DIV?.style.width);
        const h = height ?? parseFloat(PVI.DIV?.style.height);
        const zoomedIn = enabled && isImage && natW > 0 && natH > 0 &&
            Number.isFinite(w) && Number.isFinite(h) &&
            (w / natW > 1.001 || h / natH > 1.001);
        const next = zoomedIn ? "pixelated" : "";
        if (PVI.IMG.style.imageRendering !== next) {
            PVI.IMG.style.imageRendering = next;
        }
    }

    Object.assign(runtime.zoom, { flip, rotate, updatePixelated, hoverSize, clearHoverSize, resizeHoverFit });

    Object.assign(PVI, {
        hiResToggle: function(e) {
            if (PVI.galleryState === 2) return false;
            let changed = false;
            if (PVI.TRG?.IMGS_HD_stack) {
                if (PVI.CAP) PVI.CAP.style.display = "none";
                PVI.TRG.IMGS_HD = !PVI.TRG.IMGS_HD;
                const stack = PVI.TRG.IMGS_c || PVI.TRG.IMGS_c_resolved;
                delete PVI.TRG.IMGS_c;
                PVI.set(PVI.TRG.IMGS_HD_stack);
                PVI.TRG.IMGS_HD_stack = stack;
                changed = true;
            }
            if (e?.shiftKey) {
                toggleSessionHiRes();
                changed = true;
            }
            return changed;
        },

        switchToHiResInFZ: function () {
            if (!PVI.fullZm || !PVI.TRG || runtime.cfg.current.hz.hiResOnFZ < 1) return false;
            if (PVI.TRG.IMGS_HD !== false) return false;
            if (PVI.IMG.naturalWidth < 800 && PVI.IMG.naturalHeight < 800) return false;
            var ratio = PVI.IMG.naturalWidth / PVI.IMG.naturalHeight;
            if ((ratio < 1 ? 1 / ratio : ratio) < runtime.cfg.current.hz.hiResOnFZ) return false;
            PVI.show("load");
            PVI.hiResToggle();
            return true;
        },

        fzEnable: function (e, mode) {
            if (!e && PVI.fullZm) return;
            const entering = !PVI.fullZm;
            if (entering) {
                PVI.fzPlacementPoint = runtime.cfg.current.hz.fzPlacement === "cursor" &&
                    Number.isFinite(PVI.x) && Number.isFinite(PVI.y) ? { x: PVI.x, y: PVI.y } : null;
            }
            runtime.gallery?.captureReturnFocus?.();
            runtime.lifecycle.unlisten(win, "mouseover", PVI.m_over, true);
            runtime.lifecycle.unlisten(doc, "wheel", PVI.onPageScroll, true);
            runtime.lifecycle.unlisten(doc.documentElement, "mouseleave", PVI.m_leave, false);
            if (!PVI.fullZm && !runtime.cfg.current.hz.fzDefault && (e || !PVI.galleryState)) runtime.show.transitionOnce();
            PVI.fullZm = PVI.fullZm || runtime.cfg.current.hz.fzMode;
            if (e?.shiftKey) PVI.fullZm = PVI.fullZm === 1 ? 2 : 1;
            PVI.switchToHiResInFZ();
            if (PVI.anim.maxDelay && !runtime.show.isReducedMotion?.())
                runtime.lifecycle.timeout(function () {
                    if (PVI.fullZm) PVI.DIV.style.transition = "all 0s";
                }, PVI.anim.maxDelay);
            if (PVI.state > 2) {
                if (!mode && runtime.cfg.current.hz.resizeModeType === "memory") {
                    mode = runtime.cfg.current.hz.resizeMode;
                }
                PVI.resizeMode = mode || runtime.cfg.current.hz.resizeModeType || runtime.state.RESIZE_MODE.ORIG;
                if (PVI.fullZm !== 2 || entering) {
                    PVI.resize(PVI.resizeMode || false);
                } else {
                    PVI.resize(PVI.resizeMode || false, [0, 0]);
                }
            }
            if (!PVI.iFrame) runtime.lifecycle.listen(win, "mousemove", PVI.m_move, true);
            runtime.lifecycle.listen(win, "click", runtime.lifecycle.fullZoomClick, true);
            runtime.lifecycle.listen(PVI.DIV, "click", runtime.lifecycle.fullZoomClick, true);
            PVI.DIV.classList.remove(`fz${PVI.fullZm === 1 ? 2 : 1}`);
            PVI.DIV.classList.add("fz", `fz${PVI.fullZm}`);
            if (PVI.frameId) {
                runtime.messaging.send({ cmd: "to_frame", frameId: PVI.frameId, fullZm: PVI.fullZm });
            }
        },

        exitFullZoom() {
            if (!PVI.fullZm) return false;
            const shouldRestore = runtime.gallery?.shouldRestoreFocus?.();
            const { listen, unlisten, fullZoomClick } = runtime.lifecycle;
            PVI.fullZm = false;
            PVI.fzPlacementPoint = null;
            runtime.state.mdownstart = null;
            PVI.DIV.classList.remove("fz", "fz1", "fz2", "dragging");
            PVI.DIV.style.transition = runtime.show.isReducedMotion?.() ? "" : PVI.anim.css;
            unlisten(win, "click", fullZoomClick, true);
            unlisten(PVI.DIV, "click", fullZoomClick, true);
            unlisten(win, "mouseup", PVI.fzDragEnd, true);
            listen(win, "mouseover", PVI.m_over, true);
            listen(doc, "wheel", PVI.onPageScroll, { capture: true, passive: true });
            if (!PVI.iFrame) listen(doc.documentElement, "mouseleave", PVI.m_leave);
            PVI.setCursor();
            if (PVI.frameId !== undefined) {
                runtime.messaging.send({ cmd: "to_frame", frameId: PVI.frameId, fullZm: false });
            }
            if (!PVI.iFrame) {
                if (PVI.galleryState === 2) PVI.gallery();
                else PVI.show();
            }
            if (shouldRestore) runtime.gallery?.restoreReturnFocus?.(true);
            else runtime.gallery?.clearReturnFocus?.();
            return true;
        },

        fzDragEnd: function () {
            PVI.fullZm = PVI.fullZm > 1 ? 2 : 1;
            runtime.lifecycle.unlisten(win, "mouseup", PVI.fzDragEnd, true);
            PVI.setCursor();
            PVI.DIV.classList.remove("dragging");
        },

        fzClickAct: function (e) {
            if (!e?.isTrusted || e.button !== 0) return;

            // clicked inside the root element but handler is attached to the window
            if (PVI.ROOT === e.target) {
                return;
            }

            if (runtime.state.mdownstart === false) {
                runtime.state.mdownstart = null;
                runtime.dom.pdsp(e);
                return;
            }

            if (PVI.GLR.contains(e.target) || PVI.TBAR?.contains(e.target) || PVI.STRIP?.contains(e.target)) {
                // clicking inside the gallery, toolbar or filmstrip - ignore
                return;
            }

            if (PVI.VIDEOJS?.contains(e.target)) {
                if (e.target.matches("video, .vjs-poster, .vjs-poster *")) {
                    if ((e.offsetY || e.layerY || 0) < Math.min(PVI.CNT.clientHeight - 40, (2 * PVI.CNT.clientHeight) / 3)) {
                        if (PVI.GLR.childElementCount > 0) {
                            PVI.gallery();
                        } else {
                            PVI.reset(true);
                        }

                    } else if (
                        (e.offsetY || e.layerY || 0) < PVI.CNT.clientHeight - 40 &&
                        (e.offsetY || e.layerY || 0) > (2 * PVI.CNT.clientHeight) / 3
                    ) {
                        if (PVI.PLAYER.paused()) {
                            PVI.PLAYER.play();
                        } else {
                            PVI.PLAYER.pause();
                        }
                    }
                    runtime.dom.pdsp(e);
                }

            } else if (PVI.DIV.contains(e.target) && PVI.GLR.childElementCount > 0) {
                PVI.gallery();

            } else {
                runtime.dom.pdsp(e);
                PVI.reset(true);
            }

            if (e.target.IMGS_ || e.target === PVI.ROOT) runtime.dom.pdsp(e);
        },

        resize: function (x, xy_img) {
            if (PVI.state !== 4) return false;
            if (!PVI.fullZm) return resizeHover(x);
            var s = PVI.TRG.IMGS_SVG ? PVI.stack[PVI.IMG.src].slice() : [PVI.CNT.naturalWidth, PVI.CNT.naturalHeight];
            var rot = PVI.DIV.curdeg % 180;
            runtime.geometry.viewportDimensions();
            if (rot) s.reverse();
            let winWI = runtime.state.winW - PVI.DBOX["wpb"] - PVI.DBOX["wm"];
            let winHI = runtime.state.winH - PVI.DBOX["hpb"] - PVI.DBOX["hm"] - PVI.getCapHeight();
            if (x === runtime.state.RESIZE_MODE.ZOOMLOCK) {
                s[0] *= runtime.cfg.current.hz.lockedZoom || 1;
                s[1] *= runtime.cfg.current.hz.lockedZoom || 1;
            } else if (x === runtime.state.RESIZE_MODE.FIT || x === false) {
                if (winWI / winHI < s[0] / s[1]) {
                    x = winWI > s[0] ? false : runtime.state.RESIZE_MODE.FITW;
                } else {
                    x = winHI > s[1] ? false : runtime.state.RESIZE_MODE.FITH;
                }
            } else if (x === runtime.state.RESIZE_MODE.FITBOTH) {
                if (winWI / winHI < s[0] / s[1]) {
                    x = runtime.state.RESIZE_MODE.FITW;
                } else {
                    x = runtime.state.RESIZE_MODE.FITH;
                }
            }
            switch (typeof x === "number" ? "num" : x) {
                case runtime.state.RESIZE_MODE.FITW:
                    s[1] *= winWI / s[0];
                    s[0] = winWI;
                    if (PVI.fullZm > 1) PVI.y = 0;
                    break;
                case runtime.state.RESIZE_MODE.FITH:
                    s[0] *= winHI / s[1];
                    s[1] = winHI;
                    if (PVI.fullZm > 1) PVI.y = 0;
                    break;
                case "+":
                case "-":
                case "num": {
                    let k = [parseInt(PVI.DIV.style.width, 10), 0];
                    k[1] = (k[0] * s[rot ? 0 : 1]) / s[rot ? 1 : 0];
                    if (xy_img) {
                        if (PVI.fullZm > 1 && xy_img.length) {
                            xy_img[0] -= parseFloat(PVI.BOX.style.left) || 0;
                            xy_img[1] -= parseFloat(PVI.BOX.style.top) || 0;
                        }
                        if (xy_img[1] === undefined) {
                            xy_img[0] = k[0] / 2;
                            xy_img[1] = k[1] / 2;
                        }
                        xy_img[0] /= k[rot ? 1 : 0];
                        xy_img[1] /= k[rot ? 0 : 1];
                    }
                    x = typeof x === "number" ?
                        Math.max(0.25, Math.min(4, Math.exp(-x * 0.002877))) :
                        keyboardZoomFactor(x);
                    s[0] = x * Math.max(16, k[rot ? 1 : 0]);
                    s[1] = x * Math.max(16, k[rot ? 0 : 1]);
                    if (xy_img) {
                        xy_img[0] *= k[rot ? 1 : 0] - s[0];
                        xy_img[1] *= k[rot ? 0 : 1] - s[1];
                    }
                    runtime.show.transitionOnce();
                    break;
                }
            }

            if (PVI.resizeMode === runtime.state.RESIZE_MODE.ZOOMLOCK) {
                const natW = PVI.TRG.IMGS_SVG ? PVI.stack[PVI.IMG.src][0] : PVI.CNT.naturalWidth;
                const zoom = natW > 0 ? s[rot ? 1 : 0] / natW : 1;
                if (zoom !== runtime.cfg.current.hz.lockedZoom) {
                    runtime.cfg.current.hz.lockedZoom = zoom;
                    runtime.messaging.send({ cmd: "prefs_patch", patch: { hz: { lockedZoom: runtime.cfg.current.hz.lockedZoom } } });
                }
            }
            const targetW = s[rot ? 1 : 0];
            const targetH = s[rot ? 0 : 1];
            updatePixelated(targetW, targetH);
            if (!xy_img) xy_img = [true, null];
            xy_img.push(Math.floor(targetW), Math.ceil(targetH));
            PVI.m_move(xy_img);
        },
    });
})();
