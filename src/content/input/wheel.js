"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;

    function applyAccumulatedZoom() {
        runtime.state.wheelRAF = null;
        const delta = runtime.state.wheelDeltaAccum;
        runtime.state.wheelDeltaAccum = 0;
        if (delta === 0 || !PVI.fullZm) return;
        PVI.resize(delta, runtime.state.wheelLastXY);
    }

    Object.assign(runtime.wheel, { applyAccumulatedZoom });

    Object.assign(PVI, {
        onPageScroll: function (e) {
            if (e) {
                if (e.isTrusted !== true || PVI.fullZm) return;
                if (!e.target.IMGS_ && e.target !== PVI.ROOT) {
                    if (PVI.lastScrollTRG && PVI.lastScrollTRG !== e.target) {
                        PVI.lastScrollTRG = false;
                    } else if (PVI.lastScrollTRG !== false) {
                        PVI.lastScrollTRG = e.target;
                    }
                }
            }
            if (PVI.freeze || PVI.keyup_freeze_on) return;
            if (e) {
                if (PVI.fireHide) PVI.m_over({ relatedTarget: PVI.TRG });
                runtime.mouse.savePointerPos(e);
            }
            PVI.freeze = true;
            runtime.lifecycle.listen(win, "mousemove", PVI.mover, true);
        },

        shouldScroll: function (e, target) {
            const gap = 100;
            let x = e?.clientX || PVI.x;
            let y = e?.clientY || PVI.y;
            target ||= e?.target;
            if (
                PVI.TRG &&
                runtime.cfg.current.hz.pileWheel &&
                !e?.altKey &&
                (
                    !PVI.fullZm ||
                    e?.shiftKey ||
                    x < gap ||
                    y < gap ||
                    win.innerWidth - x < gap ||
                    win.innerHeight - y < gap ||
                    target && !PVI.DIV.contains(target) && (e?.clientX >= 0 || e?.ctrlKey) ||
                    e?.ctrlKey && PVI.isVideo()
                )
            ) {
                return true;
            }
            return false;
        },

        wheeler: function () {},

        onWheel: function (e, frameControl) {
            if (e.isTrusted !== true) return;
            if (e.clientX >= runtime.state.winW || e.clientY >= runtime.state.winH || PVI.state < 0) return;
            const fromPlayerFrame = frameControl !== undefined;
            const target = fromPlayerFrame ? e.target :
                PVI.ROOT.shadowRoot.elementsFromPoint?.(e.clientX, e.clientY)?.[0] ||
                doc.elementsFromPoint(e.clientX, e.clientY)?.[0];
            // const target = getElementsFromPoint(e.clientX, e.clientY)?.[0];
            if (!target) return;
            if (PVI.CAP?.contains(target) && PVI.CAP.scrollHeight > PVI.CAP.clientHeight) return;
            // N22: the wheel scrolls an overflowing filmstrip instead of zooming or paging.
            if (PVI.STRIP?.contains(target)) {
                const strip = PVI.STRIP;
                if (strip.scrollWidth > strip.clientWidth && !e.deltaX) {
                    const unit = e.deltaMode === 1 ? 20 : e.deltaMode === 2 ? strip.clientWidth : 1;
                    strip.scrollLeft += e.deltaY * unit;
                }
                runtime.dom.pdsp(e);
                return;
            }

            const classes = frameControl?.split(/\s+/) ?? [];
            const progress = classes.includes("vjs-progress-control") || target.closest(".vjs-progress-control");
            const volume = classes.includes("vjs-volume-panel") || target.closest(".vjs-volume-panel");
            const controlBar = classes.includes("vjs-control-bar") || target.closest(".imagus-sidebar, .vjs-control-bar");
            if (PVI.DIV.contains(target) && controlBar && !progress && !volume) {
                return;
            }

            var d = runtime.cfg.current.hz.scrollDelay;
            if (PVI.state > 2 && d >= 20)
                if (e.timeStamp - (PVI.lastScrollTime || 0) < d) d = null;
                else PVI.lastScrollTime = e.timeStamp;

            const isScroll = PVI.shouldScroll(e, target);
            if (PVI.isVideo() && (
                    e.ctrlKey ||
                    !PVI.TRG?.IMGS_album && !runtime.cfg.current.hz.scrollVideoWithCtrl && isScroll ||
                    progress || volume
                )
            ) {
                runtime.dom.pdsp(e);
                if (runtime.state.lastZoomScrollTime && e.timeStamp - runtime.state.lastZoomScrollTime < 500) {
                    return;
                }
                let wheelDown = runtime.cfg.current.hz.invertWheel ? e.deltaY < 0 : e.deltaY > 0;
                if (volume) {
                    const vertical = fromPlayerFrame ? classes.includes("vjs-volume-panel-vertical")
                        : runtime.cfg.current.hz.mediaVolOrient === "vertical";
                    if (vertical && !runtime.cfg.current.hz.invertWheel) wheelDown = !wheelDown;
                    BAIM.actions.run(wheelDown ? "videoVolumeUp" : "videoVolumeDown", { event: e });
                } else if (runtime.cfg.current.hz.wheelVolume && !progress) {
                    BAIM.actions.run(wheelDown ? "videoVolumeDown" : "videoVolumeUp", { event: e });
                } else {
                    BAIM.actions.run(wheelDown ? "videoSeekForward" : "videoSeekBack", { event: e });
                }
                return;

            } else if (PVI.galleryState === 2 && PVI.GLR.contains(target) && e.ctrlKey) {
                runtime.dom.pdsp(e);
                runtime.cfg.current.hz.galleryGridSize = Math.round(runtime.cfg.current.hz.galleryGridSize * (e.deltaY < 0 ? 1.25 : (1 / 1.25)));
                runtime.messaging.send({ cmd: "prefs_patch", patch: { hz: { galleryGridSize: runtime.cfg.current.hz.galleryGridSize } } });
                PVI.gallery(2);
                return;

            } else if (PVI.galleryState === 2) {
                // The grid and the page keep their normal scrolling while the grid is open.
                return;

            } else if (isScroll && PVI.TRG.IMGS_album) {
                if (d !== null) {
                    if (e.timeStamp - runtime.state.lastZoomScrollTime < 500) {
                        runtime.dom.pdsp(e);
                        return;
                    }
                    if (runtime.cfg.current.hz.smoothScroll) {
                        let rawDelta;
                        if (runtime.cfg.current.hz.pileWheel === 2) {
                            if (!e.deltaX && !e.wheelDeltaX) return;
                            rawDelta = e.deltaX || -e.wheelDeltaX || 0;
                        } else {
                            rawDelta = e.deltaY || -e.wheelDelta || 0;
                        }
                        runtime.state.albumDeltaAccum += rawDelta;
                        runtime.lifecycle.cancelTimer(runtime.state.albumDeltaTimer);
                        runtime.state.albumDeltaTimer = runtime.lifecycle.timeout(() => runtime.state.albumDeltaAccum = 0, 200);
                        if (Math.abs(runtime.state.albumDeltaAccum) >= 80) {
                            PVI.album(runtime.state.albumDeltaAccum > 0 ? 1 : -1, true);
                            runtime.state.albumDeltaAccum = 0;
                        }
                    } else {
                        if (runtime.cfg.current.hz.pileWheel === 2) {
                            if (!e.deltaX && !e.wheelDeltaX) return;
                            d = (e.deltaX || -e.wheelDeltaX) > 0;
                        } else d = (e.deltaY || -e.wheelDelta) > 0;
                        PVI.album(d ? 1 : -1, true);
                    }
                }
                runtime.dom.pdsp(e);
                return;

            } else if (PVI.fullZm) {
                if (d !== null) {
                    runtime.state.lastZoomScrollTime = e.timeStamp;
                    const xy_img = PVI.DIV.contains(target) ? [e.clientX, e.clientY] : [];
                    runtime.state.wheelLastXY = PVI.fullZm > 1 ? xy_img : null;

                    if (runtime.cfg.current.hz.smoothScroll) {
                        runtime.state.wheelDeltaAccum += (e.deltaY || -e.wheelDelta || 0);
                        if (!runtime.state.wheelRAF) {
                            runtime.state.wheelRAF = runtime.lifecycle.animationFrame(runtime.wheel.applyAccumulatedZoom);
                        }
                    } else {
                        PVI.resize((e.deltaY || -e.wheelDelta) > 0 ? "-" : "+", xy_img);
                    }
                }
                runtime.dom.pdsp(e);
                return;
            }
            PVI.lastScrollTRG = PVI.TRG;
            PVI.reset();
        },
    });
})();
