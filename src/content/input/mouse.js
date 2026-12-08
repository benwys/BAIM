"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;

    function savePointerPos(e) {
        PVI.x = e.clientX;
        PVI.y = e.clientY;

        if (e.screenX !== undefined && e.screenY !== undefined) {
            PVI.x0 = e.screenX - e.clientX;
            PVI.y0 = e.screenY - e.clientY;
        }
    }

    var releaseFreeze = function (e) {
        if (e.isTrusted !== true) return;
        if (typeof PVI.freeze === "number") {
            PVI.freeze = !runtime.cfg.current.hz.deactivate;
            return;
        }
        if (e.type === "mouseup") {
            if ([1, 3, 4].includes(e.button)) {
                if (e.button === 1 && PVI.TBAR?.contains(e.target)) {
                    // middle click on the toolbar
                    PVI.tbarClick(e);
                } else {
                    PVI.key_action(e);
                }
                return;
            }
            if (e.target !== PVI.ROOT || PVI.fullZm || e.button !== 0) return;
            if (e.ctrlKey || e.shiftKey || e.altKey) return;
            if (PVI.md_x !== e.clientX || PVI.md_y !== e.clientY) return;
            PVI.reset(true);
            return;
        }
        if (PVI.keyup_freeze_on) PVI.keyup_freeze();
    };

    let cursorWait;
    let documentCursor;
    let pointerFrame;
    let queuedPointer;
    let captionGesture = false;

    function cancelPointerMove() {
        if (pointerFrame !== undefined) runtime.lifecycle.cancelFrame(pointerFrame);
        pointerFrame = queuedPointer = undefined;
    }

    function queuePointerMove(event) {
        queuedPointer = { event, target: PVI.TRG, state: PVI.state, fullZoom: PVI.fullZm };
        if (pointerFrame !== undefined) return;
        pointerFrame = runtime.lifecycle.animationFrame(() => {
            pointerFrame = undefined;
            flushPointerMove();
        });
    }

    function flushPointerMove() {
        const latest = queuedPointer;
        cancelPointerMove();
        if (latest && PVI.TRG === latest.target && PVI.state === latest.state && PVI.fullZm === latest.fullZoom) {
            PVI.m_move(latest.event, true);
        }
    }

    function finishDrag() {
        runtime.lifecycle.unlisten(win, "mouseup", finishDrag, true);
        flushPointerMove();
        PVI.fzDragEnd();
    }

    function setCursorStyle(style, cursor, priority = "") {
        if (style && (style.getPropertyValue("cursor") !== cursor || style.getPropertyPriority("cursor") !== priority)) {
            style.setProperty("cursor", cursor, priority);
        }
    }

    function restoreDocumentCursor() {
        if (!documentCursor) return;
        const style = doc.documentElement.style;
        if (style.cursor === documentCursor.applied && style.getPropertyPriority("cursor") === "important") {
            setCursorStyle(style, documentCursor.value, documentCursor.priority);
        }
        documentCursor = undefined;
    }
    function restoreCursor() {
        runtime.lifecycle.cancelTimer(PVI.timers.cursor_wait);
        if (!cursorWait) return;
        setCursorStyle(cursorWait.target.style, cursorWait.cursor, cursorWait.priority);
        cursorWait = null;
    }

    function isCaptionClick(event) {
        const target = event.composedPath?.()[0] ?? event.target;
        // A selection released outside the caption can still produce a click on the popup.
        return PVI.CAP?.contains(target) || (event.isTrusted && event.detail > 0 && captionGesture);
    }

    function hasCaptionSelection() {
        if (!PVI.fullZm || !PVI.CAP) return false;
        const root = PVI.CAP.getRootNode();
        const selection = root.getSelection?.() ?? win.getSelection();
        if (!selection || selection.isCollapsed) return false;
        const range = selection.getComposedRanges?.({ shadowRoots: [root] })[0];
        return PVI.CAP.contains(range?.startContainer ?? selection.anchorNode) ||
            PVI.CAP.contains(range?.endContainer ?? selection.focusNode);
    }

    var onMouseDown = function (e) {
        if (!runtime.cfg.current || !e.isTrusted || PVI.state < 0) return;
        if (e.button === 0) captionGesture = false;
        if (e.target === PVI.ROOT) return;
        const root = doc.compatMode && doc.compatMode[0] === "B" ? doc.body : doc.documentElement;
        if (e.clientX >= root.clientWidth || e.clientY >= root.clientHeight) return;

        const isRightButton = e.button === 2;
        const shouldFreeze = isRightButton && PVI.freeze && PVI.SRC !== undefined && !runtime.cfg.current.hz.deactivate;

        if (PVI.fireHide && PVI.state < 3 && !shouldFreeze) {
            PVI.m_over({ relatedTarget: PVI.TRG });
            if (!PVI.freeze || PVI.lastScrollTRG) PVI.freeze = 1;
            return;
        }
        if (e.button === 0) {
            if (PVI.isVideo() && e.target?.closest(".vjs-control-bar")) return;

            if (PVI.fullZm) {
                if (PVI.CAP?.contains(e.target)) {
                    captionGesture = true;
                    cancelPointerMove();
                    return;
                }
                if (e.ctrlKey || PVI.fullZm === 2) {
                    runtime.state.mdownstart = true;
                    runtime.dom.pdsp(e);
                    PVI.fullZm = 3;
                    PVI.setCursor("grabbing");
                    PVI.DIV.classList.add("dragging");
                    runtime.lifecycle.listen(win, "mouseup", finishDrag, true);
                }
                return;
            }
            if (e.target === PVI.CNT) {
                PVI.md_x = e.clientX;
                PVI.md_y = e.clientY;
                return;
            }
            if (PVI.fireHide) PVI.m_over({ relatedTarget: PVI.TRG, clientX: e.clientX, clientY: e.clientY });
            if (!PVI.freeze || PVI.lastScrollTRG) PVI.freeze = 1;

            if (PVI.iFrame) {
                runtime.messaging.send({
                    cmd: "from_frame",
                    event: runtime.frames.serializeEvent(e),
                });
            }

            return;
        }

        // middle button pressed
        if (e.button === 1 &&
                (PVI.TBAR?.contains(e.target) || // on the toolbar
                PVI.state === 4 && Object.values(runtime.cfg.current.keys).some(k => k === "M1")) // visible and M1 key is assigned
        ) {
            e.preventDefault();
            return;
        }

        if (!isRightButton) return;
        if (runtime.cfg.current.hz.actTrigger === "m2") {
            if (PVI.fireHide && shouldFreeze) {
                PVI.SRC = { m2: PVI.SRC === null ? PVI.TRG.IMGS_c_resolved : PVI.SRC.m2 || PVI.SRC };
            }
            PVI.freeze = runtime.cfg.current.hz.deactivate;
        } else if (PVI.keyup_freeze_on) {
            PVI.keyup_freeze();
            PVI.freeze = PVI.freeze ? 1 : 0;
        }
        runtime.state.mdownstart = e.timeStamp;
        PVI.md_x = e.clientX;
        PVI.md_y = e.clientY;

        if (e.target?.href || e.target?.parentNode?.href) {
            e.preventDefault();
        }

        if (PVI.iFrame) {
            runtime.messaging.send({
                cmd: "from_frame",
                event: runtime.frames.serializeEvent(e),
            });
            return;
        }

        if (PVI.state > 2 && (runtime.cfg.current.hz.fzOnPress === 1 || runtime.cfg.current.hz.fzOnPress === 2) && !PVI.fullZm) {
            runtime.lifecycle.cancelTimer(PVI.timers.cursor_hide);
            restoreCursor();
            if (e.target?.style) {
                const { style } = e.target;
                cursorWait = { target: e.target, cursor: style.cursor, priority: style.getPropertyPriority("cursor") };
                setCursorStyle(style, "progress");
                PVI.timers.cursor_wait = runtime.lifecycle.timeout(restoreCursor, 300);
            }
        }
    };

    var onContextMenu = function (e) {
        if (PVI.state < 0) return;

        if (e.button === 2) {
            PVI.contextEvent = e;
        }

        const isCursorMoved = Math.abs(PVI.md_x - e.clientX) > 5 || Math.abs(PVI.md_y - e.clientY) > 5;
        if (!runtime.state.mdownstart || e.button !== 2 || isCursorMoved) {
            if (runtime.state.mdownstart) runtime.state.mdownstart = null;

            if (
                e.button === 2 &&
                (!PVI.fireHide || PVI.state > 2) &&
                isCursorMoved &&
                runtime.cfg.current.hz.actTrigger === "m2" &&
                !runtime.cfg.current.hz.deactivate
            ) {
                runtime.dom.pdsp(e);
            }
            return;
        }

        const elapsed = e.timeStamp - runtime.state.mdownstart >= 300;
        runtime.state.mdownstart = null;

        const shouldFullZoom = PVI.state > 2 && ((elapsed && runtime.cfg.current.hz.fzOnPress === 2) || (!elapsed && !PVI.fullZm && runtime.cfg.current.hz.fzOnPress === 1));

        if (shouldFullZoom) {
            BAIM.actions.run("hz_fullZm", { event: e, alternate: !!PVI.fullZm || e.shiftKey });
            runtime.dom.pdsp(e);
            return;
        }

        var hasAltSrc = PVI.state < 3 && PVI.SRC && PVI.SRC.m2 !== undefined;

        if (hasAltSrc) {
            if (elapsed) return;
            PVI.load(PVI.SRC.m2);
            PVI.SRC = undefined;
            runtime.dom.pdsp(e);
            return;
        }

        if (elapsed && PVI.state > 2 && !PVI.fullZm && runtime.cfg.current.hz.fzOnPress === 1) {
            return;
        }

        if (PVI.DIV?.contains(e.target) || e.target === PVI.ROOT) {
            runtime.dom.pdsp(e, false);
        } else if (e.ctrlKey && !elapsed && !e.shiftKey && !e.altKey && runtime.cfg.current.tls.opzoom && PVI.state < 2) {
            const tags = ['IMG', 'VIDEO', 'SVG', 'CANVAS', 'EMBED', 'OBJECT', 'AREA'];
            const elements = runtime.dom.getElementsFromPoint(e.clientX, e.clientY) || [];
            const target = elements.find(e => tags.includes(e?.nodeName?.toUpperCase())) || elements[0];
            if (!target) return;
            const imgSrc = runtime.find.checkIMG(target) || runtime.find.checkBG(win.getComputedStyle(target).backgroundImage);

            if (imgSrc) {
                PVI.TRG = PVI.nodeToReset = target;
                PVI.fireHide = true;
                runtime.mouse.savePointerPos(e);
                PVI.set(Array.isArray(imgSrc) ? imgSrc[0] : imgSrc);
                runtime.dom.pdsp(e);
            }
        }
    };

    Object.assign(runtime.mouse, {
        savePointerPos, releaseFreeze, onMouseDown, onContextMenu, restoreCursor, restoreDocumentCursor, cancelPointerMove,
        isCaptionClick, hasCaptionSelection,
    });

    Object.assign(PVI, {
        attrObserver: function (target, isStyle, oldValue) {
            if (isStyle) {
                var bgImage = target.style.backgroundImage;
                if (
                    (!bgImage || oldValue.indexOf(bgImage.slice(5, -2)) !== -1) &&
                    oldValue &&
                    oldValue.indexOf("opacity") === -1 &&
                    target.style.cssText.indexOf("opacity") === -1
                )
                    return;
            }
            PVI.resetNode(target);
        },

        onAttrChange: function (e) {
            if (e.attrChange !== 1) return;
            var target = e.target;
            switch (e.attrName) {
                case "style":
                    var bgImg = target.style.backgroundImage;
                    if (
                        (!bgImg || e.prevValue.indexOf(bgImg.slice(5, -2)) !== -1) &&
                        e.prevValue.indexOf("opacity") === -1 &&
                        target.style.cssText.indexOf("opacity") === -1
                    )
                        return;
                // eslint-disable-next-line no-fallthrough
                case "href":
                case "src":
                case "title":
                case "alt":
                    if (target === PVI.TRG) PVI.nodeToReset = target;
                    else PVI.resetNode(target);
            }
            e.stopPropagation();
        },

        listen_attr_changes: function (node) {
            runtime.lifecycle.watchAttributes(node);
        },

        resetAllNodes: function () {
            const nodes = doc.querySelectorAll('a, img[src], :not(img)[style*="background-image"], a, b, i, u, strong, em, span, div, button');
            nodes.forEach(function (el) {
                if (el.IMGS_c !== undefined || el.IMGS_c_resolved !== undefined) {
                    PVI.resetNode(el);
                }
            });
        },

        resetNode: function (node, keepAlbum) {
            if (!node) return;
            delete node.IMGS_c;
            delete node.IMGS_c_resolved;
            delete node.IMGS_thumb;
            delete node.IMGS_thumb_ok;
            delete node.IMGS_SVG;
            delete node.IMGS_HD;
            delete node.IMGS_HD_stack;
            delete node.IMGS_fallback_zoom;
            delete node.IMGS_ext;
            if (!keepAlbum) {
                delete node.IMGS_album;
                runtime.resolve.forgetChain(node);
            }
            if (node.localName !== "a") return;
            var childNodes = node.querySelectorAll('img[src], :not(img)[style*="background-image"], b, i, u, strong, em, span, div, button');
            if (childNodes.length)
                [].forEach.call(childNodes, function (el) {
                    if (el.IMGS_c) PVI.resetNode(el);
                });
        },

        onVisibilityChange: function (e) {
            if (PVI.fullZm) return;
            if (doc.hidden) {
                if (PVI.fireHide) PVI.m_over({ relatedTarget: PVI.TRG });
            } else runtime.mouse.releaseFreeze(e);
        },

        HD_cursor: function (reset) {
            if (!PVI.TRG || (!reset && (runtime.cfg.current.hz.capWH || PVI.TRG.IMGS_HD === undefined))) return;
            if (reset) {
                setCursorStyle(PVI.DIV?.style, "");
                if (PVI.lastTRGStyle.cursor !== null) {
                    setCursorStyle(PVI.TRG.style, PVI.lastTRGStyle.cursor);
                    PVI.lastTRGStyle.cursor = null;
                }
            } else {
                if (PVI.lastTRGStyle.cursor === null) PVI.lastTRGStyle.cursor = PVI.TRG.style.cursor;
                setCursorStyle(PVI.TRG.style, "crosshair");
                setCursorStyle(PVI.DIV?.style, "crosshair");
            }
        },

        mover: function (e) {
            if (PVI.x === e.clientX && PVI.y === e.clientY) return;
            runtime.lifecycle.unlisten(win, "mousemove", PVI.mover, true);
            if (PVI.keyup_freeze_on) {
                PVI.lastScrollTRG = null;
                return;
            }
            if (PVI.freeze === true) PVI.freeze = !runtime.cfg.current.hz.deactivate;
            if (PVI.lastScrollTRG !== e.target) {
                if (PVI.hideTime) PVI.hideTime -= 1e3;
                PVI.m_over(e);
            }
            PVI.lastScrollTRG = null;
        },

        m_leave: function (e) {
            if (!PVI.fireHide || e.relatedTarget) return;
            if (PVI.x === e.clientX && PVI.y === e.clientY) return;
            PVI.m_over({ relatedTarget: PVI.TRG, clientX: e.clientX, clientY: e.clientY });
        },

        m_over: function (e) {
            if (runtime.bridge.hoverSuppressed || !runtime.cfg.current) return;
            if (runtime.cfg.current.hz.deactivate && (PVI.freeze || e[runtime.cfg.current._freezeTriggerEventKey]) || PVI.fullZm || doc.fullscreenElement || PVI.state < 0) return;

            var src, trg, cache;

            if (e.target === PVI.ROOT) return;

            if (PVI.fireHide) {
                if (e.target && (e.target.IMGS_ || ((e.relatedTarget || e).IMGS_ && e.target === PVI.TRG))
                    || e.target === PVI.ROOT || e.relatedTarget === PVI.ROOT
                ) {
                    if (runtime.cfg.current.hz.capNoSBar) e.preventDefault();
                    return;
                }
                if (PVI.CAP) {
                    PVI.CAP.style.display = "none";
                    PVI.CAP.children[0].style.display = "none";
                    PVI.CAP_TIME.style.display = "none";
                }
                runtime.lifecycle.cancelTimer(PVI.timers.preview);
                runtime.lifecycle.cancelTimer(PVI.timers.onReady);
                if (PVI.timers.resolver) {
                    runtime.lifecycle.cancelTimer(PVI.timers.resolver);
                    PVI.timers.resolver = null;
                }
                if (e.relatedTarget) {
                    PVI.showHVR(false, e.relatedTarget);
                    const ls = PVI.lastTRGStyle;
                    if (ls.outline !== null) {
                        e.relatedTarget.style.outline = ls.outline;
                        ls.outline = null;
                    }
                    if (ls.cursor !== null) {
                        setCursorStyle(e.relatedTarget.style, ls.cursor);
                        ls.cursor = null;
                    }
                }
                if (PVI.nodeToReset) {
                    PVI.resetNode(PVI.nodeToReset);
                    PVI.nodeToReset = null;
                }
                if (PVI.TRG) {
                    if (PVI.DIV)
                        if (PVI.timers.no_anim_in_album) {
                            PVI.timers.no_anim_in_album = null;
                            PVI.DIV.style.transition = PVI.anim.css;
                        }
                    PVI.TRG = null;
                }
                if (PVI.hideTime === 0 && PVI.state < 3) PVI.hideTime = Date.now();
                if (!e.target) {
                    PVI.hide(e);
                    return;
                }
            }

            trg = e.target;
            if (trg.IMGS_c === true || trg.IMGS_m_over) {
                if (PVI.fireHide) PVI.hide(e);
                PVI.showHVR(false);
                return;
            }

            if (trg.clientWidth > runtime.state.topWinW * 0.8 &&
                trg.clientHeight > runtime.state.topWinH * 0.8 && !trg.shadowRoot) {
                if (PVI.fireHide) PVI.hide(e);
                return;
            }
            if (trg.IMGS_album && !Array.isArray(PVI.stack[trg.IMGS_album])) PVI.resetNode(trg);
            if (trg.IMGS_c && trg.IMGS_c !== true) {
                cache = trg.IMGS_c;
            }
            if (!cache)
                if (trg.IMGS_c_resolved) src = trg.IMGS_c_resolved;
                else PVI.TRG = trg;
            if (cache || src || (src = PVI.find(trg, e.clientX, e.clientY)) || src === null) {
                if (src === 1) src = false;
                if (runtime.cfg.current.hz.capNoSBar) e.preventDefault();
                runtime.lifecycle.cancelTimer(PVI.timers.preview);
                if (!runtime.cfg.current.hz.waitHide) runtime.lifecycle.cancelTimer(PVI.timers.anim_end);
                if (!PVI.iFrame) runtime.lifecycle.listen(win, "mousemove", PVI.m_move, true);
                if (!cache && src && !trg.IMGS_c_resolved) {
                    if (runtime.cfg.current.hz.preload === 2 && !PVI.stack[src]) PVI._preload(src);
                    trg.IMGS_c_resolved = src;
                }
                PVI.TRG = trg;
                PVI.SRC = cache || src;
                runtime.mouse.savePointerPos(e);
                var isFrozen = PVI.freeze && !runtime.cfg.current.hz.deactivate && !e[runtime.cfg.current._freezeTriggerEventKey];
                if (
                    !isFrozen &&
                    (!runtime.cfg.current.hz.waitHide || runtime.cfg.current.hz.delay < 15) &&
                    ((PVI.fireHide && PVI.state > 2) || PVI.state === 2 || (PVI.hideTime && Date.now() - PVI.hideTime < 200))
                ) {
                    if (PVI.hideTime) PVI.hideTime = 0;
                    PVI.fireHide = 1;
                    PVI.load(PVI.SRC);
                    return;
                }
                if (PVI.fireHide && PVI.state > 2 && (runtime.cfg.current.hz.waitHide || !runtime.cfg.current.hz.deactivate)) {
                    PVI.hide(e);
                    if (!PVI.anim.maxDelay && !PVI.iFrame) runtime.lifecycle.listen(win, "mousemove", PVI.m_move, true);
                    if (PVI.hideTime) PVI.hideTime = 0;
                }
                PVI.fireHide = true;
                if (runtime.cfg.current.hz.markOnHovered && (isFrozen || runtime.cfg.current.hz.delay >= 25))
                    if (runtime.cfg.current.hz.markOnHovered === "cr" || runtime.cfg.current.hz.markOnHovered === "both") {
                        PVI.lastTRGStyle.cursor = trg.style.cursor;
                        setCursorStyle(trg.style, "zoom-in");
                    }
                    if (runtime.cfg.current.hz.markOnHovered === "styled" || runtime.cfg.current.hz.markOnHovered === "both") {
                        PVI.showHVR(true);
                    }
                if (isFrozen) {
                    runtime.lifecycle.cancelTimer(PVI.timers.resolver);
                    return;
                }
                var delay = (PVI.state === 2 || PVI.hideTime) && runtime.cfg.current.hz.waitHide ? Math.max(PVI.anim.maxDelay, runtime.cfg.current.hz.delay) : runtime.cfg.current.hz.delay;
                if (delay) PVI.timers.preview = runtime.lifecycle.timeout(PVI.load, delay);
                else PVI.load(PVI.SRC);

            } else if (trg.shadowRoot) {
                if (!trg.IMGS_m_over) {
                    runtime.lifecycle.listen(trg.shadowRoot, "mouseover", PVI.m_over, true);
                    trg.IMGS_m_over = true;
                }

            } else {
                trg.IMGS_c = true;
                PVI.TRG = null;
                if (PVI.fireHide) PVI.hide(e);
                PVI.showHVR(false);
            }
        },

        m_move: function (e, onAnimationFrame = false) {
            if (!PVI.DIV || doc.fullscreenElement || PVI.state < 0) return;
            if (PVI.fullZm && captionGesture && e?.type === "mousemove" && (e.buttons & 1)) return;
            if (e?.type === "mousemove" && !onAnimationFrame) {
                queuePointerMove(e);
                return;
            }
            const hasCoordinates = Number.isFinite(e?.clientX) && Number.isFinite(e?.clientY);
            if (hasCoordinates && PVI.x === e.clientX && PVI.y === e.clientY && PVI.fullZm !== 3) return;
            let trg = e?.target;
            while (trg?.shadowRoot && trg !== PVI.TRG && hasCoordinates) {
                const newTrg = trg.shadowRoot.elementsFromPoint(e.clientX, e.clientY)?.[0];
                if (!newTrg || newTrg === trg) break;
                trg = newTrg;
            }

            if (PVI.fullZm) {
                const target = hasCoordinates && PVI.ROOT.shadowRoot.elementsFromPoint(e.clientX, e.clientY)?.[0] || trg;
                if (PVI.shouldScroll(e, target) && (PVI.TRG?.IMGS_album || PVI.isVideo() && (!runtime.cfg.current.hz.scrollVideoWithCtrl || e?.ctrlKey))) {
                    PVI.setCursor();
                } else if (trg) {
                    if (PVI.fullZm !== 3) {
                        PVI.setCursor("zoom-in");
                    }
                }
                // that's keydown event
                if (trg && !hasCoordinates) {
                    e.preventDefault();
                    return;
                }

                var x = PVI.x,
                    y = PVI.y,
                    w,
                    h;
                if (!e) e = {};
                const rot = PVI.state === 4 && PVI.DIV.curdeg % 180;
                if (runtime.state.mdownstart === true) runtime.state.mdownstart = false;
                if (trg) {
                    runtime.mouse.savePointerPos(e);
                }
                if (PVI.fullZm > 1 && e[0] !== true) {
                    w = PVI.BOX.style;
                    if (PVI.fullZm === 3 && trg) {
                        x = parseFloat(w.left) - x + e.clientX;
                        y = parseFloat(w.top) - y + e.clientY;
                    } else if (e[1] !== undefined) {
                        x = parseFloat(w.left) + e[0];
                        y = parseFloat(w.top) + e[1];
                    } else x = null;
                } else {
                    const box = PVI.DBOX;
                    const anchor = PVI.fzPlacementPoint;
                    if (PVI.BOX === PVI.DIV) {
                        if (PVI.TRG?.IMGS_SVG) {
                            const dimensions = PVI.stack[PVI.IMG.src];
                            if (dimensions?.[0]) h = dimensions[1] / dimensions[0];
                        }
                        w = e[2] || parseInt(PVI.DIV.style.width, 10);
                        if (anchor) {
                            h = e[3] ?? parseInt(PVI.DIV.style.height, 10);
                            w += box.wpb;
                            h += box.hpb;
                        } else {
                            h = parseInt(w * (h || PVI.CNT.naturalHeight / PVI.CNT.naturalWidth), 10);
                            w += box.hpb;
                            h += box.wpb;
                        }
                    } else {
                        w = PVI.LDR.wh[0];
                        h = PVI.LDR.wh[1];
                    }
                    let shift = 0;
                    if (rot) {
                        [w, h] = [h, w];
                        shift = (w - h) / 2;
                    }
                    const { winW, winH } = runtime.state;
                    const caption = PVI.getCapHeight();
                    const above = runtime.cfg.current.hz.capPos === 0 ? caption : 0;
                    const below = caption - above;
                    const captionOffset = above - below;
                    let left = (winW - w) / 2;
                    let top = (winH - h + captionOffset) / 2;
                    if (anchor) {
                        const minTop = above ? above + box.mt : 0;
                        const maxTop = winH - h - (below ? below + box.mb : 0);
                        if (w <= winW) left = Math.max(0, Math.min(winW - w, anchor.x - w / 2));
                        top = maxTop >= minTop
                            ? Math.max(minTop, Math.min(maxTop, anchor.y - (h + below - above) / 2))
                            : (minTop + maxTop) / 2;
                    }
                    const widthPadding = anchor && rot ? box.hpb : box.wpb;
                    const heightPadding = anchor && rot ? box.wpb : box.hpb;
                    x = (w - widthPadding > winW ? 40 - PVI.x * (w - winW + 80) / winW : left) + shift - box.ml;
                    y = (h - heightPadding > winH
                        ? 40 - PVI.y * (h - winH + 80) / winH + captionOffset / 2
                        : top) - shift - box.mt;
                }
                if (e[2] !== undefined) {
                    w = Math.floor(e[2]);
                    h = Math.ceil(e[3]);
                    PVI.BOX.style.width = w + "px";
                    PVI.BOX.style.height = h + "px";
                    PVI.updateCaption(null, w, h);
                }
                if (x !== null) {
                    PVI.BOX.style.left = Math.floor(x) + "px";
                    PVI.BOX.style.top = Math.floor(y) + "px";
                }
                return;
            }
            if (!hasCoordinates) return;
            runtime.mouse.savePointerPos(e);
            if (PVI.freeze && !runtime.cfg.current.hz.deactivate && !e[runtime.cfg.current._freezeTriggerEventKey]) return;
            if (PVI.state < 3) {
                if (runtime.cfg.current.hz.delayOnIdle && PVI.fireHide !== 1 && PVI.state < 2) {
                    if (PVI.timers.resolver) runtime.lifecycle.cancelTimer(PVI.timers.resolver);
                    runtime.lifecycle.cancelTimer(PVI.timers.preview);
                    PVI.timers.preview = runtime.lifecycle.timeout(PVI.load, runtime.cfg.current.hz.delay);
                }
            } else if (
                ((trg?.IMGS_ || trg === PVI.ROOT || PVI.DIV.contains(trg)) && PVI.TBOX &&
                    (PVI.TBOX.Left > e.pageX || PVI.TBOX.Right < e.pageX || PVI.TBOX.Top > e.pageY || PVI.TBOX.Bottom < e.pageY)
                ) ||
                (!trg?.IMGS_ && trg !== PVI.ROOT && PVI.TRG !== trg && !PVI.DIV.contains(trg))
            )
                PVI.m_over({ relatedTarget: PVI.TRG, clientX: e.clientX, clientY: e.clientY });
            else if (runtime.cfg.current.hz.move && PVI.state > 2 && !PVI.timers.m_move && (PVI.state === 3 || runtime.cfg.current.hz.placement < 2 || runtime.cfg.current.hz.placement > 3))
                PVI.timers.m_move = runtime.lifecycle.animationFrame(PVI.m_move_show);
        },

        m_move_show: function () {
            if (PVI.state > 2) PVI.show();
            PVI.timers.m_move = null;
        },

        setCursor: function (cursor) {
            if (cursor) {
                const style = doc.documentElement.style;
                if (!documentCursor || style.cursor !== documentCursor.applied ||
                    style.getPropertyPriority("cursor") !== "important") {
                    documentCursor = { value: style.cursor, priority: style.getPropertyPriority("cursor") };
                }
                documentCursor.applied = cursor;
                setCursorStyle(style, cursor, "important");
            } else {
                restoreDocumentCursor();
            }
            setCursorStyle(PVI.DIV?.style, cursor || "");
        },

        onWinResize: function () {
            runtime.geometry.viewportDimensions();
            if (PVI.state < 3) return;
            if (!PVI.fullZm) {
                PVI.show();
            } else if (PVI.fullZm === 1) {
                if (PVI.resizeMode) {
                    PVI.resize(PVI.resizeMode);
                } else {
                    PVI.m_move();
                }
            }
        },
    });
})();
