"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;
    const listeners = new Map();
    const timers = new Set();
    const frames = new Set();
    const watched = new Set();
    const watchLimit = 256;

    function captureOf(options) {
        return typeof options === "boolean" ? options : !!options?.capture;
    }

    function listen(target, type, handler, options) {
        const capture = captureOf(options);
        let entries = listeners.get(target);
        if (!entries) listeners.set(target, entries = []);
        if (!entries.some(entry => entry.type === type && entry.handler === handler && entry.capture === capture)) {
            target.addEventListener(type, handler, options);
            entries.push({ type, handler, capture });
        }
    }

    function unlisten(target, type, handler, options) {
        const capture = captureOf(options);
        target?.removeEventListener(type, handler, capture);
        const entries = listeners.get(target);
        const index = entries?.findIndex(entry => entry.type === type && entry.handler === handler && entry.capture === capture);
        if (index >= 0) entries.splice(index, 1);
        if (!entries?.length) listeners.delete(target);
    }

    function timeout(callback, delay, ...args) {
        const id = win.setTimeout(() => {
            timers.delete(id);
            callback(...args);
        }, delay);
        timers.add(id);
        return id;
    }

    function interval(callback, delay) {
        const id = win.setInterval(callback, delay);
        timers.add(id);
        return id;
    }

    function cancelTimer(id) {
        win.clearTimeout(id);
        timers.delete(id);
    }

    function animationFrame(callback) {
        const id = win.requestAnimationFrame(time => {
            frames.delete(id);
            callback(time);
        });
        frames.add(id);
        return id;
    }

    function cancelFrame(id) {
        win.cancelAnimationFrame(id);
        frames.delete(id);
    }

    function fullZoomClick(event) {
        if (!runtime.mouse.isCaptionClick(event)) PVI.fzClickAct(event);
    }

    function onAttributeChanges(mutations) {
        for (const mutation of mutations) {
            const { target, attributeName, oldValue } = mutation;
            if (!watched.has(target)) continue;
            if (target !== PVI.TRG) {
                if (!PVI.TRG || !target.contains(PVI.TRG) && !PVI.TRG.contains(target)) {
                    PVI.attrObserver(target, attributeName === "style", oldValue || "");
                }
                continue;
            }
            if (attributeName === "style") {
                const image = target.style.backgroundImage;
                if (!image || oldValue?.includes(image)) continue;
            } else if (!target.getAttribute(attributeName)) {
                continue;
            }
            PVI.nodeToReset = target;
        }
    }

    function observeAttributes() {
        PVI.mutObserver = new MutationObserver(onAttributeChanges);
        PVI.mutObserverConf = { attributes: true, attributeOldValue: true, attributeFilter: ["href", "src", "style", "alt", "title"] };
    }

    function removeListeners(target, entries) {
        for (const { type, handler, capture } of entries) target.removeEventListener(type, handler, capture);
        if (target instanceof ShadowRoot) delete target.host.IMGS_m_over;
    }

    function watchAttributes(node) {
        if (!PVI.mutObserver || !node?.isConnected) return;
        const alreadyWatched = watched.delete(node);
        watched.add(node);
        let pruned = false;
        for (const other of watched) {
            if (other.isConnected && (watched.size <= watchLimit || other === PVI.TRG)) continue;
            watched.delete(other);
            PVI.resetNode(other);
            pruned = true;
        }
        if (pruned) {
            // MutationObserver has no unobserve operation. Preserve queued records
            // for the remaining targets before rebuilding the observer registrations.
            onAttributeChanges(PVI.mutObserver.takeRecords());
            PVI.mutObserver.disconnect();
            for (const target of watched) PVI.mutObserver.observe(target, PVI.mutObserverConf);
        } else if (!alreadyWatched) {
            PVI.mutObserver.observe(node, PVI.mutObserverConf);
        }

        for (const [target, entries] of listeners) {
            if (target instanceof ShadowRoot && !target.host.isConnected) {
                removeListeners(target, entries);
                listeners.delete(target);
            }
        }
    }

    function init(settings) {
        if (!settings) return;
        runtime.setSieveHeaderSettings(settings.headers);
        const cfg = runtime.cfg.current = {
            ...settings.prefs,
            app: settings.app,
            messages: settings.messages,
            incognito: settings.incognito,
            sieveRev: settings.sieveRev,
        };
        runtime.cfg.sieveIndex = undefined;
        Object.assign(runtime.cfg.app, settings.app);
        runtime.cfg.elementGrants = BAIM.lib.grants.compile(cfg.grantUrls);
        for (const error of runtime.cfg.elementGrants.errors) console.warn("[BAIM] Ignoring invalid media grant", error);
        PVI.iFrame = !settings.isTop;
        PVI.setState(settings.enabled ? 0 : -1, true);
        PVI.freeze = !cfg.hz.deactivate;
        cfg._freezeTriggerEventKey = cfg.hz.actTrigger.toLowerCase() + "Key";
        runtime.bridge.prefsChanged();

        if (!cfg.hz.deactivate && cfg.hz.actTrigger === "0") {
            PVI.initOnMouseMoveEnd();
            return;
        }
        if (PVI.iFrame) PVI.HLP = doc.createElement("a");
        runtime.geometry.viewportDimensions();
        observeAttributes();
        listen(win, "keydown", PVI.key_action, !PVI.iFrame);
        if (PVI.iFrame) listen(win, "keyup", PVI.keyup_from_frame);
        listen(win, "pagehide", runtime.messaging.flushRuntimePrefs);
        listen(doc, "wheel", PVI.onPageScroll, { capture: true, passive: true });
        if (!PVI.iFrame) listen(doc.documentElement, "mouseleave", PVI.m_leave);
        listen(doc, "visibilitychange", PVI.onVisibilityChange, true);
        listen(win, "contextmenu", runtime.mouse.onContextMenu, true);
        listen(win, "mouseover", PVI.m_over, true);
        listen(win, "mousedown", runtime.mouse.onMouseDown, true);
        listen(win, "mouseup", runtime.mouse.releaseFreeze, true);
        listen(win, "dragend", runtime.mouse.releaseFreeze, true);
        if (!PVI.iFrame) listen(win, "resize", PVI.onWinResize);
        if (doc.body) doc.body.IMGS_c = true;
        if (PVI.state >= 0) {
            if (!PVI.iFrame || cfg.hz.preload === 3) PVI.create();
            if (cfg.hz.preload === 3) PVI.preload();
        }
        PVI.initOnMouseMoveEnd(PVI.state >= 0 && !!PVI.capturedMoveEvent);
    }

    function deinit() {
        try {
            PVI.reset(undefined, undefined, false);
            PVI.resetAllNodes();
        } catch (error) {
            console.warn("[BAIM] Could not reset hover state", error);
        }
        runtime.mouse.restoreCursor();
        runtime.mouse.restoreDocumentCursor();
        runtime.mouse.cancelPointerMove();
        runtime.messaging.flushRuntimePrefs();
        if (PVI.TRG && PVI.lastTRGStyle.outline !== null) PVI.TRG.style.outline = PVI.lastTRGStyle.outline;
        PVI.lastTRGStyle = { cursor: null, outline: null };
        PVI.preload(false);
        PVI.mutObserver?.disconnect();
        PVI.mutObserver = null;
        for (const target of watched) {
            if (target.getRootNode() !== doc) PVI.resetNode(target);
        }
        watched.clear();
        for (const [target, entries] of listeners) removeListeners(target, entries);
        listeners.clear();
        for (const id of timers) win.clearTimeout(id);
        timers.clear();
        for (const id of frames) win.cancelAnimationFrame(id);
        frames.clear();

        if (!runtime.video?.deferDisposeIfPip?.()) {
            try {
                PVI.PLAYER?.dispose();
            } catch (error) {
                console.warn("[BAIM] Could not dispose the video player", error);
            }
            PVI.ROOT?.remove();
        }
        PVI.resetExtension();
        PVI.ROOT = PVI.BOX = PVI.DIV = PVI.HVR = PVI.CNT = PVI.VID = PVI.VIDEOJS = PVI.IMG = PVI.CAP =
            PVI.CAP_TIME = PVI.TBAR = PVI.GLR = PVI.MSG = PVI.LDR = PVI.HLP = PVI.TRG = PVI.interlacer = null;
        PVI.PLAYER = PVI.onVideojsReady = null;
        PVI.videojsLoading = PVI.fullZm = PVI.fireHide = PVI.keyup_freeze_on = false;
        PVI.lastScrollTRG = PVI.nodeToReset = PVI.node = PVI.contextEvent = null;
        PVI.pauseIsDown = 0;
        PVI.frameId = undefined;
        PVI.state = null;
        PVI.galleryState = 0;
        PVI.timers = {};
        PVI.stack = runtime.state.createStack();
        PVI.resolving = [];
        runtime.resolve.resetChains();
        runtime.state.wheelRAF = runtime.state.albumDeltaTimer = runtime.state.mdownstart = null;
        runtime.state.wheelDeltaAccum = runtime.state.albumDeltaAccum = 0;
        runtime.cfg.current = runtime.cfg.sieveIndex = undefined;
        runtime.bridge.galleryChanged();
    }

    function reinit() {
        return runtime.cfg.refresh();
    }

    runtime.lifecycle = { init, deinit, reinit, listen, unlisten, watchAttributes, timeout, interval, cancelTimer, animationFrame, cancelFrame, fullZoomClick };
    BAIM.debug ??= {};
    Object.defineProperty(BAIM.debug, "listenerCount", {
        value: () => [...listeners.values()].reduce((total, entries) => total + entries.length, 0),
    });

    Object.assign(PVI, {
        init(settings, remove) {
            if (remove) deinit();
            else init(settings);
        },
        onInitMouseMove(event) {
            PVI.capturedMoveEvent = event;
        },
        initOnMouseMoveEnd(triggerMouseover) {
            unlisten(win, "mousemove", PVI.onInitMouseMove, true);
            const event = PVI.capturedMoveEvent;
            PVI.capturedMoveEvent = null;
            if (triggerMouseover && event) PVI.m_over(event);
        },
    });

    if (!(doc instanceof win.HTMLDocument)) return;
    const image = doc.images.length === 1 && doc.images[0];
    if (image && image.parentNode === doc.body && image.src === win.location.href) return;

    const video = doc.body?.firstElementChild;
    if (doc.body?.children.length < 5 && video?.localName === "video" && video.currentSrc === win.location.href) {
        const time = /imagus_time=(\d+)/.exec(win.location.hash);
        if (time) video.currentTime = Number(time[1]);
        return;
    }

    browser.runtime.onMessage.addListener(runtime.messaging.receive);
    listen(win, "mousemove", PVI.onInitMouseMove, true);
    reinit().catch(error => console.error("[BAIM] Content initialization failed", error));
})();
