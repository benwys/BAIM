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
        if (typeof PVI.freeze === "number") {
            PVI.freeze = !cfg.hz.deactivate;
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
    var onMouseDown = function (e) {
        if (!cfg || !e.isTrusted || e.target === PVI.ROOT || PVI.state < 0) return;
        const root = doc.compatMode && doc.compatMode[0] === "B" ? doc.body : doc.documentElement;
        if (e.clientX >= root.clientWidth || e.clientY >= root.clientHeight) return;

        const isRightButton = e.button === 2;
        const shouldFreeze = isRightButton && PVI.freeze && PVI.SRC !== undefined && !cfg.hz.deactivate;

        if (PVI.fireHide && PVI.state < 3 && !shouldFreeze) {
            PVI.m_over({ relatedTarget: PVI.TRG });
            if (!PVI.freeze || PVI.lastScrollTRG) PVI.freeze = 1;
            return;
        }
        if (e.button === 0) {
            if (PVI.isVideo() && e.target?.closest(".vjs-control-bar")) return;

            if (PVI.fullZm) {
                if (e.ctrlKey || PVI.CAP.contains(e.target) || PVI.fullZm === 2) {
                    runtime.state.mdownstart = true;
                    runtime.dom.pdsp(e);
                    PVI.fullZm = 3;
                    PVI.setCursor("grabbing");
                    PVI.DIV.classList.add("dragging");
                    win.addEventListener("mouseup", PVI.fzDragEnd, true);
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
                (PVI.TBAR.contains(e.target) || // on the toolbar
                PVI.state === 4 && Object.values(cfg.keys).some(k => k === "M1")) // visible and M1 key is assigned
        ) {
            e.preventDefault();
            return;
        }

        if (!isRightButton) return;
        if (cfg.hz.actTrigger === "m2") {
            if (PVI.fireHide && shouldFreeze) {
                PVI.SRC = { m2: PVI.SRC === null ? PVI.TRG.IMGS_c_resolved : PVI.SRC.m2 || PVI.SRC };
            }
            PVI.freeze = cfg.hz.deactivate;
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

        if (PVI.state > 2 && (cfg.hz.fzOnPress === 1 || cfg.hz.fzOnPress === 2) && !PVI.fullZm) {
            clearTimeout(PVI.timers.cursor_hide);
            clearTimeout(PVI.timers.cursor_wait);
            if (e.target) {
                const oldCursor = e.target.style.cursor;
                const oldTarget = e.target;
                oldTarget.style.cursor = "progress";
                PVI.timers.cursor_wait = setTimeout(() => oldTarget.style.cursor = oldCursor, 300);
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
                cfg.hz.actTrigger === "m2" &&
                !cfg.hz.deactivate
            ) {
                runtime.dom.pdsp(e);
            }
            return;
        }

        const elapsed = e.timeStamp - runtime.state.mdownstart >= 300;
        runtime.state.mdownstart = null;

        const shouldFullZoom = PVI.state > 2 && ((elapsed && cfg.hz.fzOnPress === 2) || (!elapsed && !PVI.fullZm && cfg.hz.fzOnPress === 1));

        if (shouldFullZoom) {
            PVI.key_action({ which: 13, shiftKey: PVI.fullZm ? true : e.shiftKey });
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

        if (elapsed && PVI.state > 2 && !PVI.fullZm && cfg.hz.fzOnPress === 1) {
            return;
        }

        if (PVI.DIV.contains(e.target) || e.target === PVI.ROOT) {
            runtime.dom.pdsp(e, false);
        } else if (e.ctrlKey && !elapsed && !e.shiftKey && !e.altKey && cfg.tls.opzoom && PVI.state < 2) {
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
    function applyAccumulatedZoom() {
        runtime.state.wheelRAF = null;
        const delta = runtime.state.wheelDeltaAccum;
        runtime.state.wheelDeltaAccum = 0;
        if (delta === 0 || !PVI.fullZm) return;
        PVI.resize(delta, runtime.state.wheelLastXY);
    }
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

    Object.assign(runtime.mouse, { savePointerPos, releaseFreeze, onMouseDown, onContextMenu });

    Object.assign(runtime.wheel, { applyAccumulatedZoom });
    Object.assign(runtime.frames, { serializeEvent });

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
            PVI.mutObserver?.observe(node, PVI.mutObserverConf);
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
            delete node.IMGS_c;
            delete node.IMGS_c_resolved;
            delete node.IMGS_thumb;
            delete node.IMGS_thumb_ok;
            delete node.IMGS_SVG;
            delete node.IMGS_HD;
            delete node.IMGS_HD_stack;
            delete node.IMGS_fallback_zoom;
            delete node.IMGS_ext;
            if (!keepAlbum) delete node.IMGS_album;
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
            if (!PVI.TRG || (!reset && (cfg.hz.capWH || PVI.TRG.IMGS_HD === undefined))) return;
            if (reset) {
                if (PVI.DIV) PVI.DIV.style.cursor = "";
                if (PVI.lastTRGStyle.cursor !== null) {
                    PVI.TRG.style.cursor = PVI.lastTRGStyle.cursor;
                    PVI.lastTRGStyle.cursor = null;
                }
            } else {
                if (PVI.lastTRGStyle.cursor === null) PVI.lastTRGStyle.cursor = PVI.TRG.style.cursor;
                PVI.DIV.style.cursor = PVI.TRG.style.cursor = "crosshair";
            }
        },

        mover: function (e) {
            if (PVI.x === e.clientX && PVI.y === e.clientY) return;
            win.removeEventListener("mousemove", PVI.mover, true);
            if (PVI.keyup_freeze_on) {
                PVI.lastScrollTRG = null;
                return;
            }
            if (PVI.freeze === true) PVI.freeze = !cfg.hz.deactivate;
            if (PVI.lastScrollTRG !== e.target) {
                PVI.hideTime -= 1e3;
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
            if (cfg.hz.deactivate && (PVI.freeze || e[cfg._freezeTriggerEventKey]) || PVI.fullZm || doc.fullscreenElement || PVI.state < 0) return;

            var src, trg, cache;

            if (e.target === PVI.ROOT) return;

            if (PVI.fireHide) {
                if (e.target && (e.target.IMGS_ || ((e.relatedTarget || e).IMGS_ && e.target === PVI.TRG))
                    || e.target === PVI.ROOT || e.relatedTarget === PVI.ROOT
                ) {
                    if (cfg.hz.capNoSBar) e.preventDefault();
                    return;
                }
                if (PVI.CAP) {
                    PVI.CAP.style.display = "none";
                    PVI.CAP.children[0].style.display = "none";
                    PVI.CAP_TIME.style.display = "none";
                }
                clearTimeout(PVI.timers.preview);
                clearInterval(PVI.timers.onReady);
                if (PVI.timers.resolver) {
                    clearTimeout(PVI.timers.resolver);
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
                        e.relatedTarget.style.cursor = ls.cursor;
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

            if (e.target?.clientWidth > runtime.state.topWinW * 0.8 && e.target?.clientHeight > runtime.state.topWinH * 0.8 && !e.target.shadowRoot) return;
            if (trg.IMGS_c && trg.IMGS_c !== true) {
                cache = trg.IMGS_c;
            }
            if (!cache)
                if (trg.IMGS_c_resolved) src = trg.IMGS_c_resolved;
                else PVI.TRG = trg;
            if (cache || src || (src = PVI.find(trg, e.clientX, e.clientY)) || src === null) {
                if (src === 1) src = false;
                if (cfg.hz.capNoSBar) e.preventDefault();
                clearTimeout(PVI.timers.preview);
                if (!cfg.hz.waitHide) clearTimeout(PVI.timers.anim_end);
                if (!PVI.iFrame) win.addEventListener("mousemove", PVI.m_move, true);
                if (!cache && src && !trg.IMGS_c_resolved) {
                    if (cfg.hz.preload === 2 && !PVI.stack[src]) PVI._preload(src);
                    trg.IMGS_c_resolved = src;
                }
                PVI.TRG = trg;
                PVI.SRC = cache || src;
                runtime.mouse.savePointerPos(e);
                var isFrozen = PVI.freeze && !cfg.hz.deactivate && !e[cfg._freezeTriggerEventKey];
                if (
                    !isFrozen &&
                    (!cfg.hz.waitHide || cfg.hz.delay < 15) &&
                    ((PVI.fireHide && PVI.state > 2) || PVI.state === 2 || (PVI.hideTime && Date.now() - PVI.hideTime < 200))
                ) {
                    if (PVI.hideTime) PVI.hideTime = 0;
                    PVI.fireHide = 1;
                    PVI.load(PVI.SRC);
                    return;
                }
                if (PVI.fireHide && PVI.state > 2 && (cfg.hz.waitHide || !cfg.hz.deactivate)) {
                    PVI.hide(e);
                    if (!PVI.anim.maxDelay && !PVI.iFrame) win.addEventListener("mousemove", PVI.m_move, true);
                    if (PVI.hideTime) PVI.hideTime = 0;
                }
                PVI.fireHide = true;
                if (cfg.hz.markOnHovered && (isFrozen || cfg.hz.delay >= 25))
                    if (cfg.hz.markOnHovered === "cr" || cfg.hz.markOnHovered === "both") {
                        PVI.lastTRGStyle.cursor = trg.style.cursor;
                        trg.style.cursor = "zoom-in";
                    }
                    if (cfg.hz.markOnHovered === "styled" || cfg.hz.markOnHovered === "both") {
                        PVI.showHVR(true);
                    }
                if (isFrozen) {
                    clearTimeout(PVI.timers.resolver);
                    return;
                }
                var delay = (PVI.state === 2 || PVI.hideTime) && cfg.hz.waitHide ? Math.max(PVI.anim.maxDelay, cfg.hz.delay) : cfg.hz.delay;
                if (delay) PVI.timers.preview = setTimeout(PVI.load, delay);
                else PVI.load(PVI.SRC);

            } else if (trg.shadowRoot) {
                if (!trg.IMGS_m_over) {
                    trg.shadowRoot.addEventListener("mouseover", PVI.m_over, true);
                    trg.IMGS_m_over = true;
                }

            } else {
                trg.IMGS_c = true;
                PVI.TRG = null;
                if (PVI.fireHide) PVI.hide(e);
                PVI.showHVR(false);
            }
        },

        m_move: function (e) {
            if (e && PVI.x === e.clientX && PVI.y === e.clientY || doc.fullscreenElement || PVI.state < 0) return;
            runtime.zoom.rotate(0);
            let trg = e?.target;
            while (trg?.shadowRoot && trg !== PVI.TRG && e.clientX && e.clientY) {
                const newTrg = trg.shadowRoot.elementsFromPoint(e.clientX, e.clientY)?.[0];
                if (!newTrg || newTrg === trg) break;
                trg = newTrg;
            }

            if (PVI.fullZm) {
                const target = e?.clientX >= 0 && PVI.ROOT.shadowRoot.elementsFromPoint(e.clientX, e.clientY)?.[0] || trg;
                if (PVI.shouldScroll(e, target) && (PVI.TRG.IMGS_album || PVI.isVideo() && (!cfg.hz.scrollVideoWithCtrl || e?.ctrlKey))) {
                    PVI.setCursor();
                } else if (trg) {
                    if (PVI.fullZm !== 3) {
                        PVI.setCursor("zoom-in");
                    }
                }
                // that's keydown event
                if (trg && !e.clientX) {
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
                    if (PVI.BOX === PVI.DIV) {
                        if (PVI.TRG.IMGS_SVG) {
                            h = PVI.stack[PVI.IMG.src];
                            h = h[1] / h[0];
                        }
                        w = e[2] || parseInt(PVI.DIV.style.width, 10);
                        h = parseInt(w * (h || PVI.CNT.naturalHeight / PVI.CNT.naturalWidth), 10);
                        w += PVI.DBOX["hpb"];
                        h += PVI.DBOX["wpb"];
                    } else {
                        w = PVI.LDR.wh[0];
                        h = PVI.LDR.wh[1];
                    }
                    let shift = 0;
                    if (rot) {
                        [w, h] = [h, w];
                        shift = (w - h) / 2;
                    }
                    x = (w - PVI.DBOX["wpb"] > runtime.state.winW ? -((PVI.x * (w - runtime.state.winW + 80)) / runtime.state.winW) + 40 : (runtime.state.winW - w) / 2) + shift - PVI.DBOX["ml"];
                    y = (h - PVI.DBOX["hpb"] > runtime.state.winH ? -((PVI.y * (h - runtime.state.winH + 80)) / runtime.state.winH) + 40 : (runtime.state.winH - h) / 2) - shift - PVI.DBOX["mt"] + (PVI.getCapHeight() / 2);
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
            runtime.mouse.savePointerPos(e);
            if (PVI.freeze && !cfg.hz.deactivate && !e[cfg._freezeTriggerEventKey]) return;
            if (PVI.state < 3) {
                if (cfg.hz.delayOnIdle && PVI.fireHide !== 1 && PVI.state < 2) {
                    if (PVI.timers.resolver) clearTimeout(PVI.timers.resolver);
                    clearTimeout(PVI.timers.preview);
                    PVI.timers.preview = setTimeout(PVI.load, cfg.hz.delay);
                }
            } else if (
                ((trg?.IMGS_ || trg === PVI.ROOT || PVI.DIV.contains(trg)) && PVI.TBOX &&
                    (PVI.TBOX.Left > e.pageX || PVI.TBOX.Right < e.pageX || PVI.TBOX.Top > e.pageY || PVI.TBOX.Bottom < e.pageY)
                ) ||
                (!trg?.IMGS_ && trg !== PVI.ROOT && PVI.TRG !== trg && !PVI.DIV.contains(trg))
            )
                PVI.m_over({ relatedTarget: PVI.TRG, clientX: e.clientX, clientY: e.clientY });
            else if (cfg.hz.move && PVI.state > 2 && !PVI.timers.m_move && (PVI.state === 3 || cfg.hz.placement < 2 || cfg.hz.placement > 3))
                PVI.timers.m_move = win.requestAnimationFrame(PVI.m_move_show);
        },

        m_move_show: function () {
            if (PVI.state > 2) PVI.show();
            PVI.timers.m_move = null;
        },

        setCursor: function (cursor) {
            win.document.documentElement.style.setProperty("cursor", cursor || "", "important");
            PVI.DIV.style.setProperty("cursor", cursor || "");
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

        key_action: function (e) {
            var pv;
            if (!cfg) return;

            if (PVI.iFrame) {
                if (PVI.state >= 0 && !e.defaultPrevented) {
                    runtime.messaging.send({
                        cmd: "from_frame",
                        action: "key_action",
                        event: runtime.frames.serializeEvent(e),
                    });
                }
                return;
            }

            if (shortcut.isModifier(e)) {
                if (PVI.keyup_freeze_on || typeof PVI.freeze === "number") return;
                if (!e.repeat && PVI.fullZm && (e.shiftKey || e.altKey || e.ctrlKey)) PVI.m_move(e);
                if (e.repeat || shortcut.key(e)[0] !== cfg.hz.actTrigger) return;
                if (PVI.fireHide && PVI.state < 3)
                    if (cfg.hz.deactivate) PVI.m_over({ relatedTarget: PVI.TRG });
                    else PVI.load(PVI.SRC === null ? PVI.TRG.IMGS_c_resolved : PVI.SRC);
                PVI.freeze = !!cfg.hz.deactivate;
                PVI.keyup_freeze_on = true;
                win.addEventListener("keyup", PVI.keyup_freeze, true);
                return;
            }

            if (!e.repeat) {
                if (PVI.keyup_freeze_on) PVI.keyup_freeze();
            } else if (PVI.freeze === false && !PVI.fullZm && PVI.lastScrollTRG) {
                PVI.mover({ target: PVI.lastScrollTRG });
            }

            let [key, sc] = shortcut.key(e);
            if (PVI.state < 3 && PVI.fireHide && key === "Esc") {
                PVI.m_over({ relatedTarget: PVI.TRG });
            }
            pv = e.target;

            if (cfg.hz.scOffInInput && pv && (pv.isContentEditable || ((pv = pv.nodeName.toUpperCase()) && (pv[2] === "X" || pv === "INPUT")))) {
                return;
            }

            if (PVI.state === 4 && PVI.isVideo() && !e.shiftKey &&
                (key === cfg.keys.pause && !e.ctrlKey || key === "Space" && e.ctrlKey)
            ) {
                if (e.repeat) {
                    if (PVI.pauseIsDown === 1) {
                        PVI.pauseIsDown = 2;
                        PVI.playerIsPaused = PVI.PLAYER.paused();
                        PVI.PLAYER.play();
                        PVI.PLAYER.playbackRate(2);
                        PVI.PLAYER.options({ inactivityTimeout: 0 });
                        PVI.PLAYER.controls(true);
                        PVI.PLAYER.userActive(true);
                    }
                } else {
                    PVI.pauseIsDown = 1;
                    win.addEventListener("keyup", PVI.keyup_pause, true);
                }

            } else if (e.altKey && e.shiftKey) {
                pv = true;
                if (key === cfg.keys.hz_preload) {
                    PVI.preload();
                } else if (key === cfg.keys.hz_toggle) {
                    runtime.messaging.send({ cmd: "site_toggle" });
                } else {
                    pv = false;
                }

            } else if (!(e.altKey || e.metaKey) && (PVI.state > 2 || PVI.LDR_msg)) {
                pv = !e.ctrlKey;
                if (e.ctrlKey && !e.shiftKey && key === "S" || !e.ctrlKey && !e.shiftKey && key === cfg.keys.hz_save) {
                    if (!e.repeat) {
                        runtime.download.download(null, e);
                    }
                    pv = true;

                } else if (PVI.state === 4 && sc === cfg.keys.copyImg) {
                    pv = true;
                    runtime.clipboard.copyImg();
                } else if (PVI.state === 4 && !e.shiftKey &&
                    (e.ctrlKey && key === "C" || !e.ctrlKey && key === cfg.keys.hz_copy)
                ) {
                    pv = true;
                    runtime.clipboard.copyUrls(e);
                } else if (e.ctrlKey) {
                    if (PVI.state === 4) {
                        if (key === cfg.keys.openTab) {
                            runtime.open.openTab(e);
                            pv = true;
                        } else if (PVI.isVideo()) {
                            if (key === "Left" || key === "Right") {
                                let delta = (key === "Left" ? -5 : 5) * (e.shiftKey ? 3 : 1);
                                let time = PVI.PLAYER.currentTime() + delta;
                                PVI.PLAYER.currentTime(Math.max(0, time));
                                PVI.PLAYER.userActive(true);
                                e.preventDefault?.();
                            } else if (key === "Up" || key === "Down") {
                                const delta = key === "Down" ? -0.05 : 0.05;
                                PVI.PLAYER.volume(Math.max(0, Math.min(1, PVI.PLAYER.volume() + delta)));
                                PVI.PLAYER.userActive(true);
                                if (delta > 0) {
                                    PVI.PLAYER.muted(false);
                                }
                            }
                        }
                    }

                } else if (key === "-" || key === "+" || key === "=") {
                    PVI.resize(key === "-" ? "-" : "+");

                } else if (key === cfg.keys.gallery) {
                    PVI.gallery();

                } else if (key === cfg.keys.hiResToggle) {
                    PVI.hiResToggle(e);

                } else if (key === "Esc" || key === cfg.keys.hz_reset) {
                    if (PVI.isVideo() && (win.fullScreen || doc.fullscreenElement || (runtime.state.topWinW === win.screen.width && runtime.state.topWinH === win.screen.height))) {
                        pv = false;
                    } else {
                        PVI.reset(true);
                    }

                } else if (key === cfg.keys.hz_fullZm || key === "Enter") {
                    if (PVI.fullZm && !e.shiftKey)
                        PVI.reset(true);
                    else {
                        PVI.fzEnable(e);
                    }
                } else if (e.which > 31 && e.which < 41) {
                    pv = null;
                    if (PVI.isVideo()) {
                        pv = true;
                        if (key === "Space" && e.shiftKey) {
                            PVI.PLAYER.controls(!PVI.PLAYER.controls());
                        } else if (key === "Space" && e.ctrlKey) {
                            PVI.PLAYER.controls(!PVI.PLAYER.controls());
                        } else if (
                            (key === "Right" || key === "Left") &&
                            (!PVI.TRG.IMGS_album || PVI.TRG.IMGS_album && (e.ctrlKey || cfg.hz.singleArrowTimeJumpInAlbum))
                        ) {
                            let delta = (key === "Left" ? -5 : 5) * (e.shiftKey ? 3 : 1);
                            let time = PVI.PLAYER.currentTime() + delta;
                            PVI.PLAYER.currentTime(Math.max(0, time));
                            PVI.PLAYER.userActive(true);
                            e.preventDefault?.();

                        } else if (key === "Up" || key === "Down") {
                            if (e.shiftKey) {
                                let rate = PVI.PLAYER.playbackRate() + (key === "Up" ? 0.05 : -0.05);
                                rate = Math.round(rate * 100) / 100;
                                PVI.PLAYER.playbackRate(rate);
                            } else {
                                const delta = key === "Down" ? -0.05 : 0.05;
                                PVI.PLAYER.volume(Math.max(0, Math.min(1, PVI.PLAYER.volume() + delta)));
                                PVI.PLAYER.userActive(true);
                                if (delta > 0) {
                                    PVI.PLAYER.muted(false);
                                }
                            }

                        } else pv = null;
                    }
                    if (!pv && PVI.TRG.IMGS_album) {
                        switch (key) {
                            case "End":
                                if (e.shiftKey && (pv = prompt("#", PVI.stack[PVI.TRG.IMGS_album].search || "") || null))
                                    PVI.stack[PVI.TRG.IMGS_album].search = pv;
                                else pv = false;
                                break;
                            case "Home":
                                pv = true;
                                break;
                            case "Up":
                            case "Down":
                                pv = null;
                                break;
                            default:
                                pv = ((key === "Space" && !e.shiftKey) || key === "Right" || key === "PgDn" ? 1 : -1) * (e.shiftKey && key !== "Space" ? 5 : 1);
                        }
                        if (pv !== null) {
                            PVI.album(pv, true);
                            pv = true;
                        }
                    }

                } else if (key === cfg.keys.frameNext || key === cfg.keys.framePrev) {
                    if (PVI.isVideo()) {
                        if (PVI.isAudio) {
                            PVI.PLAYER.currentTime(PVI.PLAYER.currentTime() + (key === cfg.keys.frameNext ? 4 : -4));
                        } else {
                            PVI.PLAYER.pause();
                            PVI.PLAYER.currentTime(PVI.PLAYER.currentTime() + (key === cfg.keys.frameNext ? 1 : -1) / 30);
                        }
                        pv = true;
                    }

                // Shift + 0-9
                } else if (e.shiftKey && e.keyCode >= 48 && e.keyCode <= 57 && PVI.isVideo()) {
                    PVI.PLAYER.currentTime(PVI.PLAYER.duration() * ((e.keyCode - 48) / 10));
                    PVI.PLAYER.userActive(true);

                } else if (runtime.zoom.keyToResizeMode(key)) {
                    PVI.resizeMode = cfg.hz.resizeMode = runtime.zoom.keyToResizeMode(key);
                    if (cfg.hz.resizeModeType === "memory") {
                        runtime.messaging.send({ cmd: "prefs_patch", patch: { hz: { resizeMode: PVI.resizeMode } } });
                    }

                    if (PVI.fullZm) {
                        runtime.show.transitionOnce();
                        PVI.resize(PVI.resizeMode);
                    } else {
                        PVI.fzEnable(e, PVI.resizeMode);
                    }
                } else if (key === cfg.keys.toggleScaleUp) {
                    if (!PVI.fullZm && PVI.state > 2) {
                        cfg.hz.scaleUp = !cfg.hz.scaleUp;
                        runtime.messaging.send({ cmd: "prefs_patch", patch: { hz: { scaleUp: cfg.hz.scaleUp } } });
                        PVI.show();
                    }
                } else if (key === cfg.keys.hz_fullSpace) {
                    cfg.hz.fullspace = !cfg.hz.fullspace;
                    runtime.messaging.send({ cmd: "prefs_patch", patch: { hz: { fullspace: cfg.hz.fullspace } } });
                    PVI.show();
                } else if (key === cfg.keys.flipH) runtime.zoom.flip(PVI.CNT, 0);
                else if (key === cfg.keys.flipV) runtime.zoom.flip(PVI.CNT, 1);
                else if (key === cfg.keys.rotL || key === cfg.keys.rotR) {
                    runtime.zoom.rotate(key === cfg.keys.rotR);
                } else if (key === cfg.keys.hz_caption)
                    if (e.shiftKey) {
                        PVI.createCAP();
                        switch (PVI.CAP.state) {
                            case 0:
                                key = cfg.hz.capWH || cfg.hz.capText ? 1 : 2;
                                break;
                            case 2:
                                key = 0;
                                break;
                            default:
                                key = cfg.hz.capWH && cfg.hz.capText ? 0 : 2;
                        }
                        PVI.CAP.state = key;
                        PVI.CAP.style.display = "none";
                        PVI.updateCaption();
                        PVI.show();
                    } else {
                        if (PVI.CAP) PVI.CAP.style.whiteSpace = PVI.CAP.style.whiteSpace === "nowrap" ? "normal" : "nowrap";
                        cfg.hz.capWrapByDef = !cfg.hz.capWrapByDef;
                        runtime.messaging.send({ cmd: "prefs_patch", patch: { hz: { capWrapByDef: cfg.hz.capWrapByDef } } });
                    }
                else if (key === cfg.keys.hz_history) PVI.history(e.shiftKey);
                else if (key === cfg.keys.send) {
                    if (PVI.CNT === PVI.IMG) runtime.open.imageSendTo({ url: PVI.CNT.src, active: !e.shiftKey });
                } else if (key === cfg.keys.openTab) {
                    runtime.open.openTab(e);
                } else if (key === cfg.keys.prefs) {
                    runtime.messaging.send({ cmd: "options" });
                    if (!PVI.fullZm) PVI.reset();

                } else if (key === "M" && PVI.CNT === PVI.VIDEOJS) {
                    PVI.PLAYER.muted(!PVI.PLAYER.muted());

                } else pv = false;
            } else pv = false;
            if (pv) runtime.dom.pdsp(e);
        },

        keyup_freeze: function (e) {
            if (!e || shortcut.key(e)[0] === cfg.hz.actTrigger) {
                PVI.freeze = !cfg.hz.deactivate;
                PVI.keyup_freeze_on = false;
                win.removeEventListener("keyup", PVI.keyup_freeze, true);
            }
        },

        keyup_pause: function (e) {
            if (!PVI.pauseIsDown) return;
            const k = shortcut.key(e)[0];
            if (k !== cfg.keys.pause && !(k === "Space" && e.ctrlKey)) return;

            PVI.PLAYER.options({ inactivityTimeout: PVI.PLAYER._isAudio ? 0 : cfg.hz.hideControlsDelay });
            PVI.PLAYER.controls(cfg.hz.hideControlsDelay >= 0 || PVI.PLAYER._isAudio);
            PVI.PLAYER.userActive(PVI.PLAYER._isAudio || cfg.hz.hideControlsDelay === 0);
            if (PVI.pauseIsDown === 1) {
                PVI.playerIsPaused = !PVI.PLAYER.paused();
            } else if (PVI.pauseIsDown === 2) {
                PVI.PLAYER.playbackRate(1);
            }
            if (PVI.playerIsPaused) {
                PVI.PLAYER.pause();
            } else {
                PVI.PLAYER.play();
            }
            PVI.pauseIsDown = 0;
            win.removeEventListener("keyup", PVI.keyup_pause, true);
        },

        onPageScroll: function (e) {
            if (e) {
                if (PVI.fullZm) return;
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
            win.addEventListener("mousemove", PVI.mover, true);
        },

        shouldScroll: function (e, target) {
            const gap = 100;
            let x = e?.clientX || PVI.x;
            let y = e?.clientY || PVI.y;
            target ||= e?.target;
            if (
                PVI.TRG &&
                cfg.hz.pileWheel &&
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

        onWheel: function (e) {
            if (e.clientX >= runtime.state.winW || e.clientY >= runtime.state.winH || PVI.state < 0) return;
            const target =
                PVI.ROOT.shadowRoot.elementsFromPoint?.(e.clientX, e.clientY)?.[0] ||
                doc.elementsFromPoint(e.clientX, e.clientY)?.[0];
            // const target = getElementsFromPoint(e.clientX, e.clientY)?.[0];
            if (!target) return;

            if (PVI.DIV.contains(target) &&
                target.closest(".imagus-sidebar, .vjs-control-bar") &&
                !target.closest(".vjs-progress-control, .vjs-volume-panel")
            ) {
                return;
            }

            var d = cfg.hz.scrollDelay;
            if (PVI.state > 2 && d >= 20)
                if (e.timeStamp - (PVI.lastScrollTime || 0) < d) d = null;
                else PVI.lastScrollTime = e.timeStamp;

            const isScroll = PVI.shouldScroll(e, target);
            if (PVI.isVideo() && (
                    e.ctrlKey ||
                    !PVI.TRG?.IMGS_album && !cfg.hz.scrollVideoWithCtrl && isScroll ||
                    target.closest(".vjs-progress-control, .vjs-volume-panel")
                )
            ) {
                runtime.dom.pdsp(e);
                if (e.timeStamp - runtime.state.lastZoomScrollTime < 500) {
                    return;
                }
                let wheelDown = cfg.hz.invertWheel ? e.deltaY < 0 : e.deltaY > 0;
                if (target.closest(".vjs-volume-panel")) {
                    if (cfg.hz.mediaVolOrient === "vertical" && !cfg.hz.invertWheel) wheelDown = !wheelDown;
                    PVI.key_action({ which: wheelDown ? 38 : 40, target: PVI.CNT });
                } else {
                    PVI.key_action({ which: wheelDown ? 39 : 37, ctrlKey: true, target: PVI.CNT });
                }
                return;

            } else if (PVI.galleryState === 2 && PVI.GLR.contains(target) && e.ctrlKey) {
                runtime.dom.pdsp(e);
                cfg.hz.galleryGridSize = Math.round(cfg.hz.galleryGridSize * (e.deltaY < 0 ? 1.25 : (1 / 1.25)));
                runtime.messaging.send({ cmd: "prefs_patch", patch: { hz: { galleryGridSize: cfg.hz.galleryGridSize } } });
                PVI.gallery(2);
                return;

            } else if (PVI.galleryState === 2 && PVI.GLR.contains(target) && !e.altKey) {
                // scroll over gallery
                return;

            } else if (isScroll && PVI.TRG.IMGS_album) {
                if (d !== null) {
                    if (e.timeStamp - runtime.state.lastZoomScrollTime < 500) {
                        runtime.dom.pdsp(e);
                        return;
                    }
                    if (cfg.hz.smoothScroll) {
                        let rawDelta;
                        if (cfg.hz.pileWheel === 2) {
                            if (!e.deltaX && !e.wheelDeltaX) return;
                            rawDelta = e.deltaX || -e.wheelDeltaX || 0;
                        } else {
                            rawDelta = e.deltaY || -e.wheelDelta || 0;
                        }
                        runtime.state.albumDeltaAccum += rawDelta;
                        clearTimeout(runtime.state.albumDeltaTimer);
                        runtime.state.albumDeltaTimer = setTimeout(() => runtime.state.albumDeltaAccum = 0, 200);
                        if (Math.abs(runtime.state.albumDeltaAccum) >= 80) {
                            PVI.album(runtime.state.albumDeltaAccum > 0 ? 1 : -1, true);
                            runtime.state.albumDeltaAccum = 0;
                        }
                    } else {
                        if (cfg.hz.pileWheel === 2) {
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

                    if (cfg.hz.smoothScroll) {
                        runtime.state.wheelDeltaAccum += (e.deltaY || -e.wheelDelta || 0);
                        if (!runtime.state.wheelRAF) {
                            runtime.state.wheelRAF = requestAnimationFrame(runtime.wheel.applyAccumulatedZoom);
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
                PVI.hide({ target: PVI.TRG, clientX: PVI.DIV.offsetWidth / 2 + cfg.hz.margin, clientY: PVI.DIV.offsetHeight / 2 + cfg.hz.margin });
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

        _preload: function (srcs) {
            if (!Array.isArray(srcs)) {
                if (typeof srcs !== "string") return;
                srcs = [srcs];
            }
            for (var i = 0, lastIdx = srcs.length - 1; i <= lastIdx; ++i) {
                var url = srcs[i];
                var isHDUrl = url[0] === "#";
                if (!((cfg.hz.hiRes && isHDUrl) || (!cfg.hz.hiRes && !isHDUrl))) {
                    if (i !== lastIdx) continue;
                    if (i !== 0) {
                        url = srcs[0];
                        isHDUrl = url[0] === "#";
                    }
                }
                if (isHDUrl) url = url.slice(1);
                if (typeof url !== "string") return;
                if (url.indexOf("&amp;") !== -1) url = url.replace(/&amp;/g, "&");
                new Image().src = url[1] === "/" ? PVI.httpPrepend(url) : url;
                return;
            }
        },

        preload: function (e) {
            if (PVI.state < 0) return;

            if (PVI.preloading) {
                if (!e || e.type !== "DOMNodeInserted") {
                    if (e === false) {
                        delete PVI.preloading;
                        doc.body.removeEventListener("DOMNodeInserted", PVI.preload, true);
                    }
                    return;
                }
            } else {
                e = null;
                PVI.preloading = [];
                doc.body.addEventListener("DOMNodeInserted", PVI.preload, true);
            }
            var nodes = (e && e.target) || doc.body;
            if (
                !nodes ||
                nodes.IMGS_ ||
                nodes.nodeType !== 1 ||
                !(nodes = nodes.querySelectorAll('img[src], :not(img)[style*="background-image"], a[href]')) ||
                !nodes.length
            )
                return;
            nodes = [].slice.call(nodes);
            PVI.preloading = PVI.preloading ? PVI.preloading.concat(nodes) : PVI.preloading;
            nodes = function () {
                var node, src;
                var process_amount = 50;
                var onImgError = function () {
                    this.src = this.IMGS_src_arr.shift().replace(/^#/, "");
                    if (!this.IMGS_src_arr.length) this.onerror = null;
                };
                PVI.resolve_delay = 200;
                while ((node = PVI.preloading.shift())) {
                    if (
                        (node.nodeName.toUpperCase() === "A" && node.childElementCount) ||
                        node.IMGS_c_resolved ||
                        node.IMGS_c ||
                        typeof node.IMGS_caption === "string" ||
                        node.IMGS_thumb
                    )
                        continue;
                    if ((src = PVI.find(node))) {
                        node.IMGS_c_resolved = src;
                        if (Array.isArray(src)) {
                            var i,
                                img = new Image();
                            img.IMGS_src_arr = [];
                            for (i = 0; i < src.length; ++i)
                                if (cfg.hz.hiRes && src[i][0] === "#") img.IMGS_src_arr.push(src[i].slice(1));
                                else if (src[i][0] !== "#") img.IMGS_src_arr.push(src[i]);
                            if (!img.IMGS_src_arr.length) return;
                            img.onerror = onImgError;
                            img.onerror();
                        } else if (typeof src === "string" && !runtime.state.rgxIsSVG.test(src)) new Image().src = src;
                        break;
                    }
                    if (src === null || process_amount-- < 1) break;
                }
                PVI.resolve_delay = 0;
                if (PVI.preloading.length) PVI.timers.preload = setTimeout(nodes, 300);
                else delete PVI.timers.preload;
            };
            if (PVI.timers.preload) {
                clearTimeout(PVI.timers.preload);
                PVI.timers.preload = setTimeout(nodes, 300);
            } else nodes();
        },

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
                    cfg = { ...e.prefs, app: e.app, messages: e.messages };
                    Object.assign(app, e.app);
                    if (!cfg.hz.deactivate && cfg.hz.actTrigger === "0") {
                        PVI.initOnMouseMoveEnd();
                        return;
                    }
                    if (!e.enabled) PVI.setState(-1, true);
                    PVI.freeze = !cfg.hz.deactivate;
                    cfg._freezeTriggerEventKey = cfg.hz.actTrigger.toLowerCase() + "Key";
                    PVI.convertSieveRegexes();
                    var pageLoaded = function () {
                        doc.removeEventListener("DOMContentLoaded", pageLoaded);
                        if (doc.body) doc.body.IMGS_c = true;
                        if (cfg.hz.preload === 3) PVI.preload();
                        PVI.create();
                    };
                    if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", pageLoaded);
                    else pageLoaded();
                } else if (!cfg?.sieve) {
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
            if (cfg && triggerMouseover && (!PVI.x || PVI.state !== null)) PVI.m_over(PVI.capturedMoveEvent);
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
