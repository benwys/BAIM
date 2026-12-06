"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;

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

    Object.assign(runtime.frames, { serializeEvent });

    Object.assign(PVI, {
        onIframeMessage: function (d) {
            PVI.frameId = PVI.frameId || d.frameId;
            if (d.event) {
                const event = {
                    ...d.event,
                    preventDefault: () => {},
                    stopPropagation: () => {},
                    stopImmediatePropagation: () => {},
                };
                if (event.type === "keydown" || d.action === "key_action") {
                    PVI.key_action(event);
                } else if (event.type === "mousedown") {
                    runtime.mouse.onMouseDown(event);
                } else if (event.type === "contextmenu") {
                    runtime.mouse.onContextMenu(event);
                }
                return;
            }

            if (d.message) {
                PVI.showMsg(d.message);
                return;
            }

            if (PVI.fullZm) return;

            if (d.reset) {
            PVI.frameId = undefined;
                PVI.reset();
                return;
            }

            PVI.create();
            PVI.fireHide = true;
            PVI.TRG = PVI.HLP;
            PVI.resetNode(PVI.TRG);
            if (d.hide) {
                PVI.hide({ target: PVI.TRG, clientX: PVI.DIV.offsetWidth / 2 + runtime.cfg.current.hz.margin, clientY: PVI.DIV.offsetHeight / 2 + runtime.cfg.current.hz.margin });
                return;
            }

            if (d.x) {
                const iRect = {
                    x: (d.x0 - PVI.x0) || 0,
                    y: (d.y0 - PVI.y0) || 0,
                };
                PVI.x = d.x + iRect.x;
                PVI.y = d.y + iRect.y;
                if (d.tbox) {
                    PVI.TBOX = {
                        left: d.tbox.left + iRect.x,
                        right: d.tbox.right + iRect.x,
                        top: d.tbox.top + iRect.y,
                        bottom: d.tbox.bottom + iRect.y,
                    }
                }
            }

            if (typeof d.msg === "string") {
                PVI.show(d.msg);
                return;
            }

            if (!d.src) return;
            PVI.TRG.IMGS_caption = d.caption;
            if (d.album) {
                PVI.TRG.IMGS_album = d.album.id;
                if (!PVI.stack[d.album.id]) PVI.stack[d.album.id] = d.album.list;
                d.album = "" + PVI.stack[d.album.id][0];
            }
            if (d.thumb && d.thumb[0]) {
                PVI.TRG.IMGS_thumb = d.thumb[0];
                PVI.TRG.IMGS_thumb_ok = d.thumb[1];
            }
            if (d.album) PVI.album(d.album);
            else PVI.set(d.src);
        },
    });
})();
