"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;

    Object.assign(PVI, {
        init: function (e, deinit) {
            if (deinit) {
                PVI.reset();
                PVI.setState(0, true);
                PVI.PLAYER?.dispose();
                PVI.PLAYER = null;
                PVI.videojsLoading = false;
                if (PVI.ROOT) {
                    PVI.ROOT.remove();
                    PVI.ROOT = PVI.BOX = PVI.DIV = PVI.HVR = PVI.CNT = PVI.VID = PVI.VIDEOJS = PVI.IMG = PVI.CAP = PVI.TRG = PVI.interlacer = null;
                }
                PVI.lastScrollTRG = null;
            } else {
                if (e) PVI.iFrame = !e.isTop;

                if (e !== undefined) {
                    if (!e) {
                        PVI.initOnMouseMoveEnd();
                        return;
                    }
                    runtime.cfg.current = { ...e.prefs, app: e.app, messages: e.messages };
                    Object.assign(runtime.cfg.app, e.app);
                    if (!runtime.cfg.current.hz.deactivate && runtime.cfg.current.hz.actTrigger === "0") {
                        PVI.initOnMouseMoveEnd();
                        return;
                    }
                    if (!e.enabled) PVI.setState(-1, true);
                    PVI.freeze = !runtime.cfg.current.hz.deactivate;
                    runtime.cfg.current._freezeTriggerEventKey = runtime.cfg.current.hz.actTrigger.toLowerCase() + "Key";
                    PVI.convertSieveRegexes();
                    var pageLoaded = function () {
                        doc.removeEventListener("DOMContentLoaded", pageLoaded);
                        if (doc.body) doc.body.IMGS_c = true;
                        if (runtime.cfg.current.hz.preload === 3) PVI.preload();
                        PVI.create();
                    };
                    if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", pageLoaded);
                    else pageLoaded();
                } else if (!runtime.cfg.current?.sieve) {
                    PVI.initOnMouseMoveEnd();
                    return;
                }
                runtime.geometry.viewportDimensions();
            }
            e = (deinit ? "remove" : "add") + "EventListener";
            win[e]("keydown", PVI.key_action, { capture: !PVI.iFrame });
            doc[e]("wheel", PVI.onPageScroll, { capture: true, passive: true });
            if (!PVI.iFrame) doc.documentElement[e]("mouseleave", PVI.m_leave, false);
            doc[e]("visibilitychange", PVI.onVisibilityChange, true);
            win[e]("contextmenu", runtime.mouse.onContextMenu, true);
            win[e]("mouseover", PVI.m_over, true);
            win[e]("mousedown", runtime.mouse.onMouseDown, true);
            win[e]("mouseup", runtime.mouse.releaseFreeze, true);
            win[e]("dragend", runtime.mouse.releaseFreeze, true);
            if (!PVI.iFrame) win[e]("resize", PVI.onWinResize);
            PVI.initOnMouseMoveEnd(!!PVI.capturedMoveEvent);
            if (!win.MutationObserver) {
                PVI.attrObserver = null;
                return;
            }
            PVI.onAttrChange = null;
            if (PVI.mutObserver) {
                PVI.mutObserver.disconnect();
                PVI.mutObserver = null;
            }
            if (deinit) return;

            PVI.mutObserver = new win.MutationObserver(function (muts) {
                var i = muts.length;
                while (i--) {
                    var m = muts[i];
                    var trg = m.target;
                    var attr = m.attributeName;
                    notTRG: if (trg !== PVI.TRG) {
                        if (PVI.TRG) if (trg.contains(PVI.TRG) || PVI.TRG.contains(trg)) break notTRG;
                        PVI.attrObserver(trg, attr === "style", m.oldValue);
                        continue;
                    }
                    if (attr === "title" || attr === "alt") {
                        if (trg[attr] === "") continue;
                    } else if (attr === "style") {
                        var bgImg = trg.style.backgroundImage;
                        if (!bgImg) continue;
                        if (m.oldValue.indexOf(bgImg) !== -1) continue;
                    }
                    PVI.nodeToReset = trg;
                }
            });
            PVI.mutObserverConf = { attributes: true, attributeOldValue: true, attributeFilter: ["href", "src", "style", "alt", "title"] };
        },

        onInitMouseMove: function (e) {
            if (PVI.state < 0) return;
            if (PVI.capturedMoveEvent) {
                PVI.capturedMoveEvent = e;
                return;
            }
            PVI.capturedMoveEvent = e;
            Port.listen(PVI.onMessage);
            runtime.messaging.send({ cmd: "hello" }, PVI.onMessage);
        },

        initOnMouseMoveEnd: function (triggerMouseover) {
            window.removeEventListener("mousemove", PVI.onInitMouseMove, true);
            if (runtime.cfg.current && triggerMouseover && (!PVI.x || PVI.state !== null)) PVI.m_over(PVI.capturedMoveEvent);
            delete PVI.capturedMoveEvent;
        },
    });

    if (!doc || doc instanceof win.HTMLDocument === false) return;
    var imgDoc = doc.images && doc.images.length === 1 && doc.images[0];
    if (imgDoc && imgDoc.parentNode === doc.body && imgDoc.src === win.location.href) return;

    // handle direct video links
    if (doc.body?.children?.length < 5 && doc.body?.children[0]?.localName === 'video' && doc.body.children[0].currentSrc === win.location.href) {
        // get time position from hash in case the video is opened from Imagus
        const time = /imagus_time=(\d+)/.exec(win.location.hash);
        if (time) {
            const video = doc.body.children[0];
            video.currentTime = parseInt(time[1], 10);
        }
        return;
    }

    browser.runtime.onMessage.addListener(runtime.messaging.receive);
    window.addEventListener("mousemove", PVI.onInitMouseMove, true);
    runtime.cfg.refresh().catch(error => console.error("[BAIM] Content initialization failed", error));
})();
