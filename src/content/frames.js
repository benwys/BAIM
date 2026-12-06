"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;

    function serializeEvent(e) {
        return {
            type: e.type,
            isTrusted: e.isTrusted,
            timeStamp: e.timeStamp,
            key: e.key,
            keyCode: e.keyCode,
            code: e.code,
            charCode: e.charCode,
            which: e.which,
            ctrlKey: e.ctrlKey,
            shiftKey: e.shiftKey,
            altKey: e.altKey,
            metaKey: e.metaKey,
            repeat: e.repeat,
            clientX: e.clientX,
            clientY: e.clientY,
            pageX: e.pageX,
            pageY: e.pageY,
            screenX: e.screenX,
            screenY: e.screenY,
            offsetX: e.offsetX,
            offsetY: e.offsetY,
            button: e.button,
            buttons: e.buttons,
            x: e.x,
            y: e.y
        };
    }

    function viewportOrigin() {
        const { mozInnerScreenX: x, mozInnerScreenY: y } = win;
        return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined;
    }

    function withFrameGeometry(message) {
        if (!message.event && !Number.isFinite(message.x) && !Number.isFinite(message.y)) return message;
        return {
            ...message,
            frameOrigin: viewportOrigin(),
            tbox: message.tbox ?? PVI.TBOX,
        };
    }

    function frameOffset(message) {
        const here = viewportOrigin() ?? { x: PVI.x0, y: PVI.y0 };
        const there = message.frameOrigin ?? { x: message.x0, y: message.y0 };
        return {
            x: Number.isFinite(here.x) && Number.isFinite(there.x) ? there.x - here.x : 0,
            y: Number.isFinite(here.y) && Number.isFinite(there.y) ? there.y - here.y : 0,
        };
    }

    function translateHover(message) {
        const offset = frameOffset(message);
        const x = Number.isFinite(message.x) ? message.x + offset.x : (PVI.x ?? win.innerWidth / 2);
        const y = Number.isFinite(message.y) ? message.y + offset.y : (PVI.y ?? win.innerHeight / 2);
        const { tbox } = message;
        const hasBox = tbox && [tbox.left, tbox.right, tbox.top, tbox.bottom].every(Number.isFinite);
        const left = hasBox ? tbox.left + offset.x : x;
        const right = hasBox ? tbox.right + offset.x : x;
        const top = hasBox ? tbox.top + offset.y : y;
        const bottom = hasBox ? tbox.bottom + offset.y : y;
        PVI.x = x;
        PVI.y = y;
        PVI.TBOX = {
            left, right, top, bottom, width: right - left, height: bottom - top,
            Left: left + win.scrollX, Right: right + win.scrollX,
            Top: top + win.scrollY, Bottom: bottom + win.scrollY,
        };
    }

    function relayEvent(message) {
        if (PVI.frameId !== undefined && PVI.frameId !== message.frameId) return;
        const { x, y } = frameOffset(message);
        const event = {
            ...message.event,
            fromFrame: true,
            preventDefault() {},
            stopPropagation() {},
            stopImmediatePropagation() {},
        };
        if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
            event.clientX += x;
            event.clientY += y;
            event.pageX = event.clientX + win.scrollX;
            event.pageY = event.clientY + win.scrollY;
            event.target = doc.elementFromPoint(event.clientX, event.clientY);
        } else {
            event.target = doc.activeElement;
        }
        if (message.action === "keyup_pause") PVI.keyup_pause(event);
        else if (event.type === "keydown" || message.action === "key_action") PVI.key_action(event);
        else if (event.type === "mousedown") runtime.mouse.onMouseDown(event);
        else if (event.type === "contextmenu") runtime.mouse.onContextMenu(event);
    }

    let coveredFramePointer;

    function pageElementAt(x, y) {
        return doc.elementsFromPoint(x, y).find(node => node !== PVI.ROOT);
    }

    function releaseCoveredFrame() {
        PVI.timers.coveredFrame = null;
        const { frameId, x, y } = coveredFramePointer;
        if (PVI.frameId !== frameId || PVI.fullZm || PVI.state !== 4) return;
        const hit = pageElementAt(x, y);
        if (hit?.localName === "iframe" && hit !== pageElementAt(PVI.x, PVI.y)) {
            // Removing the old overlay lets Firefox deliver mouseover to the frame beneath it.
            PVI.reset();
        }
    }

    function checkCoveredFrame(event) {
        if (PVI.frameId === undefined || PVI.fullZm || PVI.state !== 4) return;
        coveredFramePointer = { frameId: PVI.frameId, x: event.clientX, y: event.clientY };
        PVI.timers.coveredFrame ??= runtime.lifecycle.animationFrame(releaseCoveredFrame);
    }

    Object.assign(runtime.frames, { serializeEvent, viewportOrigin, withFrameGeometry });

    Object.assign(PVI, {
        onIframeMessage(message) {
            const { frameId } = message;
            if (!Number.isInteger(frameId) || frameId <= 0 || PVI.iFrame || PVI.state < 0 || !runtime.cfg.current) return;

            if (message.event) {
                relayEvent(message);
                return;
            }
            if (typeof message.message === "string" && message.message) {
                PVI.showMsg(message.message);
                return;
            }
            if (PVI.fullZm) return;

            if (message.reset || message.hide) {
                if (PVI.frameId !== frameId) return;
                if (message.reset) {
                    PVI.frameId = undefined;
                    PVI.reset(false, undefined, false);
                } else {
                    PVI.hide({ target: PVI.TRG, clientX: PVI.x, clientY: PVI.y });
                }
                return;
            }

            const showLoader = typeof message.msg === "string";
            if (!showLoader && !message.src) return;
            PVI.create();
            if (!PVI.DIV) return;
            runtime.lifecycle.listen(PVI.ROOT, "mousemove", checkCoveredFrame);
            runtime.lifecycle.cancelTimer(PVI.timers.anim_end);
            PVI.timers.anim_end = null;

            if (PVI.frameId !== frameId && PVI.frameId !== undefined) {
                runtime.messaging.send({ cmd: "to_frame", frameId: PVI.frameId, reset: true });
            }
            PVI.frameId = frameId;
            PVI.fireHide = true;
            PVI.TRG = PVI.HLP;
            PVI.resetNode(PVI.TRG);
            translateHover(message);

            if (showLoader) {
                PVI.show(message.msg);
                return;
            }

            PVI.TRG.IMGS_caption = message.caption;
            const { album, thumb } = message;
            if (thumb?.[0]) {
                PVI.TRG.IMGS_thumb = thumb[0];
                PVI.TRG.IMGS_thumb_ok = thumb[1];
            }
            if (album?.id && Array.isArray(album.list) && album.list.length > 1) {
                PVI.TRG.IMGS_album = album.id;
                PVI.stack[album.id] ??= album.list;
                PVI.album(String(PVI.stack[album.id][0]));
            } else PVI.set(message.src);
        },
    });
})();
