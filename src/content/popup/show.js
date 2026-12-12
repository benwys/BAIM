"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;

    let motionSubscribed = false;

    function normalizeReduceMotion(value) {
        return value === "on" || value === "off" ? value : "system";
    }

    function isReducedMotion() {
        const mode = normalizeReduceMotion(runtime.cfg.current?.hz?.reduceMotion);
        if (mode === "on") return true;
        if (mode === "off") return false;
        return Boolean(win.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    }

    function applyReduceMotion(value) {
        if (!motionSubscribed && BAIM.bridge?.onPrefsChanged) {
            motionSubscribed = true;
            BAIM.bridge.onPrefsChanged(prefs => {
                applyReduceMotion(prefs?.hz?.reduceMotion ?? runtime.cfg.current?.hz?.reduceMotion);
            });
        }
        if (!PVI.ROOT) return;
        const mode = normalizeReduceMotion(value ?? runtime.cfg.current?.hz?.reduceMotion);
        if (PVI.ROOT.dataset.reduceMotion !== mode) {
            PVI.ROOT.dataset.reduceMotion = mode;
        }
        if (PVI.DIV && isReducedMotion()) {
            PVI.DIV.classList.remove("transition-all");
            if (PVI.DIV.style.transition) PVI.DIV.style.transition = "";
        }
    }

    function transitionOnce() {
        if (!PVI.DIV || isReducedMotion()) return;
        runtime.lifecycle.cancelTimer(PVI.timers.transitionOnce);
        PVI.DIV.classList.add("transition-all");
        PVI.timers.transitionOnce = runtime.lifecycle.timeout(() => PVI.DIV.classList.remove("transition-all"), 100);
    }

    function videoError(text) {
        if (PVI.fullZm) PVI.exitFullZoom();
        PVI.CNT = PVI.IMG;
        if (PVI.CAP) PVI.CAP.style.display = "none";
        PVI.DIV.classList.remove("video1", "video2", "audio");
        PVI.show("R_load");
        PVI.LDR.classList.remove("show");
        PVI.LDR.classList.add("video-error");

        const alert = doc.createElement("p");
        alert.className = "imagus-video-error";
        alert.setAttribute("role", "alert");
        alert.style.setProperty("--loader-left", PVI.LDR.style.left);
        alert.style.setProperty("--loader-top", PVI.LDR.style.top);
        alert.textContent = text;
        PVI.ROOT.shadowRoot.appendChild(alert);
        return alert;
    }

    function openFailedVideo(event) {
        const source = runtime.video.failedStreamSource();
        if (!source || !event.isTrusted) return false;
        const link = PVI.TRG.closest("a[href]")?.href;
        const url = BAIM.lib.url.isHttpUrl(link) ? link : source;
        if (!BAIM.lib.url.isHttpUrl(url)) return false;
        const active = !event.shiftKey;
        runtime.messaging.send({ cmd: "open", url, active });
        if (active) PVI.reset(true);
        return true;
    }

    function attachPlayerFrame(frame) {
        if (PVI.PLAYER === frame.player) return;
        frame.inlinePlayer = PVI.PLAYER;
        frame.inlineElement = PVI.VIDEOJS;
        if (frame.inlinePlayer && !runtime.video.isInlinePipActive()) frame.inlinePlayer.pause();
        if (frame.inlineElement) frame.inlineElement.style.display = "none";
        PVI.PLAYER = frame.player;
        PVI.CNT = PVI.VIDEOJS = frame.element;
    }

    function detachPlayerFrame(frame) {
        if (PVI.PLAYER === frame.player) {
            if (PVI.CNT === frame.element) PVI.CNT = PVI.IMG;
            PVI.PLAYER = frame.inlinePlayer;
            PVI.VIDEOJS = frame.inlineElement;
            PVI.DIV?.classList.remove("pip-active");
        }
        frame.element.style.display = "none";
        frame.inlinePlayer = frame.inlineElement = null;
    }

    Object.assign(runtime.show, {
        transitionOnce, isReducedMotion, applyReduceMotion, videoError, openFailedVideo, attachPlayerFrame, detachPlayerFrame,
    });

    Object.assign(PVI, {
        show: function (msg) {
            if (PVI.iFrame) {
                runtime.messaging.send({
                    cmd: "from_frame",
                    msg: msg,
                    x: PVI.x,
                    y: PVI.y,
                    x0: PVI.x0,
                    y0: PVI.y0,
                });
                return;
            }
            applyReduceMotion();
            if (typeof msg === "string") {
                PVI.DIV.classList.remove("show");
                runtime.create.updateBackdrop(false);
                PVI.HD_cursor(true);
                PVI.BOX = PVI.LDR;
                PVI.LDR.style.backgroundColor = PVI.palette[msg];
                if (msg[0] !== "R" && PVI.state !== 3 && !PVI.fullZm) {
                    PVI.setState(3);
                    PVI.LDR_msg = msg;
                }
            }
            var box;
            if (msg) {
                if (PVI.state === 2 && runtime.cfg.current.hz.waitHide) return;
                runtime.geometry.viewportDimensions();
                if (PVI.state < 3 || PVI.LDR_msg) {
                    PVI.LDR_msg = null;
                    runtime.lifecycle.listen(win, "wheel", PVI.onWheel, { capture: true, passive: false });
                }
                if (msg === true) {
                    PVI.BOX = PVI.DIV;
                    PVI.LDR.classList.remove("show");
                    PVI.CNT.style.display = "block";
                    const el = (PVI.CNT === PVI.IMG ? PVI.VIDEOJS : PVI.IMG);
                    if (el) el.style.display = "none";
                    if (typeof PVI.DIV.cursor_hide === "function") PVI.DIV.cursor_hide();
                } else if (PVI.state < 4) {
                    if (PVI.anim.left || PVI.anim.top) {
                        PVI.DIV.style.left = PVI.x + "px";
                        PVI.DIV.style.top = PVI.y + "px";
                    }
                    if (PVI.anim.width || PVI.anim.height) PVI.DIV.style.width = PVI.DIV.style.height = "0";
                }
                box = PVI.BOX.style;
                if (
                    (PVI.state < 3 || PVI.BOX === PVI.LDR) &&
                    !PVI.BOX.classList.contains("show") &&
                    (((PVI.anim.left || PVI.anim.top) && PVI.BOX === PVI.DIV) || PVI.BOX === PVI.LDR)
                )
                    PVI.show(null);
                PVI.BOX.classList.add("show");
                runtime.create.updateBackdrop(PVI.BOX === PVI.DIV);
                PVI.setState(PVI.BOX === PVI.LDR ? 3 : 4);

                if (runtime.cfg.current.hz.fzDefault && PVI.state === 4) {
                    runtime.lifecycle.animationFrame(() => PVI.fzEnable());
                }
                PVI.DIV.classList.toggle("album", !!PVI.TRG.IMGS_album);
                runtime.gallery?.syncFilmstrip?.();
            }
            var x = PVI.x;
            var y = PVI.y;
            var rSide = runtime.state.winW - x;
            var bSide = runtime.state.winH - y;
            var left, top, rot, w, h, ratio;

            if ((msg === undefined && PVI.state === 4) || msg === true) {
                msg = false;
                if (PVI.TRG.IMGS_SVG) {
                    h = PVI.stack[PVI.IMG.src];
                    w = h[0];
                    h = h[1];
                } else {
                    w = PVI.CNT.naturalWidth;
                    h = PVI.CNT.naturalHeight;
                    if (!w) {
                        msg = true;
                    }
                }
            }

            if (PVI.fullZm) {
                if (!PVI.BOX) PVI.BOX = PVI.LDR;
                if (msg === false) {
                    box = PVI.DIV.style;
                    PVI.resize(PVI.resizeMode || false);
                    PVI.updateCaption();
                } else PVI.m_move();
                return;
            }

            if (msg === false) {
                const hoverSize = runtime.zoom.hoverSize?.(w, h);
                if (hoverSize) [w, h] = hoverSize;
                rot = PVI.DIV.curdeg % 180 !== 0;
                if (rot) {
                    ratio = w;
                    w = h;
                    h = ratio;
                }
                if (runtime.cfg.current.hz.placement === 3) {
                    box = PVI.TBOX;
                    x = box.left;
                    y = box.top;
                    rSide = runtime.state.winW - box.right;
                    bSide = runtime.state.winH - box.bottom;
                }
                box = PVI.DBOX;
                ratio = w / h;
                let lrMax = Math.max(rSide, x);
                let tbMax = Math.max(bSide, y);
                let fs = runtime.cfg.current.hz.fullspace || runtime.cfg.current.hz.placement === 2,
                    cap_size = PVI.getCapHeight(),
                    wPad = rot ? box["hpb"] : box["wpb"],
                    hPad = rot ? box["wpb"] : box["hpb"],
                    wBor = box["wm"] + wPad,
                    hBor = box["hm"] + hPad + cap_size,
                    maxW = runtime.cfg.current.hz.maxW > 0 ? Math.max(1, runtime.cfg.current.hz.maxW - wPad) : Infinity,
                    maxH = runtime.cfg.current.hz.maxH > 0 ? Math.max(1, runtime.cfg.current.hz.maxH - hPad) : Infinity,
                    wImageAreaMin = Math.min(w, (fs ? runtime.state.winW : lrMax) - wBor, maxW),
                    wImageWinMin = Math.min(w, runtime.state.winW - wBor, maxW),
                    hImageWinMin = Math.min(h, runtime.state.winH - hBor, maxH),
                    hImageAreaMin = Math.min(h, (fs ? runtime.state.winH : tbMax) - hBor, maxH);

                if (runtime.cfg.current.hz.scaleUp && !hoverSize) {
                    wImageAreaMin = wImageWinMin = Math.min(runtime.state.winW - wBor, maxW);
                    hImageAreaMin = hImageWinMin = Math.min(runtime.state.winH - hBor, maxH);
                }

                if ((fs = wImageAreaMin / ratio) > hImageWinMin) wImageAreaMin = hImageWinMin * ratio;
                else hImageWinMin = fs;
                if ((fs = hImageAreaMin * ratio) > wImageWinMin) hImageAreaMin = wImageWinMin / ratio;
                else wImageWinMin = fs;
                let rawW, rawH;
                if (hoverSize) {
                    rawW = w;
                    rawH = h;
                    w = Math.max(16, Math.floor(rawW));
                    h = Math.max(16, Math.ceil(rawH));
                } else {
                    if (wImageWinMin > wImageAreaMin) {
                        rawW = wImageWinMin;
                        rawH = hImageAreaMin;
                    } else {
                        rawW = wImageAreaMin;
                        rawH = hImageWinMin;
                    }
                    w = Math.max(1, Math.min(maxW, Math.floor(rawW)));
                    h = Math.max(1, Math.min(maxH, Math.ceil(rawH)));
                }

                wImageAreaMin = w + wBor;
                hImageWinMin = h + hBor;
                wImageWinMin = runtime.cfg.current.hz.minPopupDistance;
                switch (runtime.cfg.current.hz.placement) {
                    case 1: // cursor at pop-up side
                        hImageAreaMin = lrMax < wImageAreaMin;
                        if (hImageAreaMin && runtime.cfg.current.hz.fullspace && (runtime.state.winH - hImageWinMin <= runtime.state.winW - wImageAreaMin || wImageAreaMin <= lrMax)) hImageAreaMin = false;
                        left = x - (hImageAreaMin ? wImageAreaMin / 2 : x < rSide ? 0 : wImageAreaMin);
                        top = y - (hImageAreaMin ? (y < bSide ? 0 : hImageWinMin) : hImageWinMin / 2);
                        break;
                    case 2: // pop-up at the center of the screen
                        left = (runtime.state.winW - wImageAreaMin) / 2;
                        top = (runtime.state.winH - hImageWinMin) / 2;
                        wImageWinMin = false;
                        break;
                    case 3: // no cover
                        left = x < rSide || (wImageAreaMin >= PVI.x && runtime.state.winW - PVI.x >= wImageAreaMin) ? PVI.TBOX.right : x - wImageAreaMin;
                        top = y < bSide || (hImageWinMin >= PVI.y && runtime.state.winH - PVI.y >= hImageWinMin) ? PVI.TBOX.bottom : y - hImageWinMin;
                        hImageAreaMin =
                            lrMax < wImageAreaMin ||
                            ((tbMax) >= hImageWinMin && runtime.state.winW >= wImageAreaMin && (PVI.TBOX.width >= runtime.state.winW / 2 || Math.abs(PVI.x - left) >= runtime.state.winW / 3.5));
                        if (!runtime.cfg.current.hz.fullspace || (hImageAreaMin ? hImageWinMin <= (tbMax) : wImageAreaMin <= lrMax)) {
                            fs = PVI.TBOX.width / PVI.TBOX.height;
                            if (hImageAreaMin) {
                                left = (PVI.TBOX.left + PVI.TBOX.right - wImageAreaMin) / 2;
                                if (fs > 10) left = x < rSide ? Math.max(left, PVI.TBOX.left) : Math.min(left, PVI.TBOX.right - wImageAreaMin);
                            } else {
                                top = (PVI.TBOX.top + PVI.TBOX.bottom - hImageWinMin) / 2;
                                if (fs < 0.1) top = y < bSide ? Math.min(top, PVI.TBOX.top) : Math.min(top, PVI.TBOX.bottom - hImageWinMin);
                            }
                        }
                        break;
                    case 4: // cursor at pop-up center
                        left = x - wImageAreaMin / 2;
                        top = y - hImageWinMin / 2;
                        wImageWinMin = false;
                        break;
                    default: // cursor at pop-up corner
                        hImageAreaMin = null;
                        left = x - (x < rSide ? Math.max(0, wImageAreaMin - rSide) : wImageAreaMin);
                        top = y - (y < bSide ? Math.max(0, hImageWinMin - bSide) : hImageWinMin);
                }
                if (wImageWinMin)
                    if (hImageAreaMin || lrMax < wImageAreaMin || runtime.state.winH < hImageWinMin) {
                        hImageAreaMin = 0;
                        if (wImageWinMin > hImageAreaMin) {
                            wImageWinMin -= hImageAreaMin;
                            top += y < bSide ? wImageWinMin : -wImageWinMin;
                        }
                    } else {
                        hImageAreaMin = 0;
                        if (wImageWinMin > hImageAreaMin) {
                            wImageWinMin -= hImageAreaMin;
                            left += x < rSide ? wImageWinMin : -wImageWinMin;
                        }
                    }
                if (wImageAreaMin > runtime.state.winW) {
                    left = (runtime.state.winW - wImageAreaMin) / 2;
                } else {
                    left = left < 0 ? 0 : left > runtime.state.winW - wImageAreaMin ? runtime.state.winW - wImageAreaMin : left;
                }
                if (hImageWinMin > runtime.state.winH) {
                    top = (runtime.state.winH - hImageWinMin) / 2;
                } else {
                    top = top < 0 ? 0 : top > runtime.state.winH - hImageWinMin ? runtime.state.winH - hImageWinMin : top;
                }
                if (cap_size && !runtime.cfg.current.hz.capPos) top += cap_size;
                if (rot) {
                    rot = w;
                    w = h;
                    h = rot;
                    [rawW, rawH] = [rawH, rawW];
                    rot = (wImageAreaMin - hImageWinMin) / 2;
                    left += rot;
                    top -= rot;
                }
                PVI.DIV.style.width = Math.floor(w) + "px";
                PVI.DIV.style.height = Math.ceil(h) + "px";
                runtime.zoom.updatePixelated(rawW, rawH);
                PVI.updateCaption();
            } else {
                if (runtime.cfg.current.hz.placement === 1) {
                    left = runtime.cfg.current.hz.minPopupDistance;
                    top = PVI.LDR.wh[1] / 2;
                } else {
                    left = 13;
                    top = y < bSide ? -13 : PVI.LDR.wh[1] + 13;
                }
                left = x - (x < rSide ? -left : PVI.LDR.wh[0] + left);
                top = y - top;
            }
            if (left !== undefined) {
                PVI.BOX.style.left = Math.floor(left) + "px";
                PVI.BOX.style.top = Math.floor(top) + "px";
            }
            PVI.showHVR();
        },

        set: function (src) {
            var i, src_left, src_HD;
            if (!src) return;
            if (PVI.iFrame) {
                i = PVI.TRG;
                runtime.messaging.send({
                    cmd: "from_frame",
                        src: src,
                        thumb: i.IMGS_thumb ? [i.IMGS_thumb, i.IMGS_thumb_ok] : null,
                        album: i.IMGS_album ? { id: i.IMGS_album, list: PVI.stack[i.IMGS_album] } : null,
                        caption: i.IMGS_caption,
                        x: PVI.x,
                        y: PVI.y,
                    x0: PVI.x0,
                    y0: PVI.y0,
                        tbox: PVI.TBOX,
                });
                return;
            }
            runtime.lifecycle.cancelTimer(PVI.timers.onReady);
            PVI.create();
            PVI.DIV.classList.remove("video1", "video2");
            if (Array.isArray(src)) {
                if (!src.length) {
                    PVI.show("R_load");
                    return;
                }
                src_left = [];
                src_HD = [];
                for (i = 0; i < src.length; ++i) {
                    if (!src[i]) continue;
                    if (src[i][0] === "#") src_HD.push(PVI.httpPrepend(src[i].slice(1)));
                    else src_left.push(PVI.httpPrepend(src[i]));
                }
                if (!src_left.length) src_left = src_HD;
                else if (src_HD.length) {
                    PVI.TRG.IMGS_HD = runtime.cfg.current.hz.hiRes;
                    i = runtime.cfg.current.hz.hiRes ? src_left : src_HD;
                    PVI.TRG.IMGS_HD_stack = i.length > 1 ? i : i[0];
                    src_left = runtime.cfg.current.hz.hiRes ? src_HD : src_left;
                }
                PVI.TRG.IMGS_c_resolved = src_left;
                src = src_left[0];
            } else if (src[0] === "#") src = src.slice(1);
            if (src[1] === "/") src = PVI.httpPrepend(src);
            if (typeof src === "string" && src.includes("&amp;")) src = src.replace(/&amp;/g, "&");
            if (runtime.state.rgxIsSVG.test(src)) PVI.TRG.IMGS_SVG = true;
            else delete PVI.TRG.IMGS_SVG;
            if (src === PVI.CNT.src) {
                if (PVI.CNT === PVI.IMG) runtime.video.endStream();
                PVI.checkContentRediness(src);
                return;
            }
            runtime.zoom.clearHoverSize?.();
            if (runtime.video.isVideoUrl(src) || runtime.video.isExtensionSource(src)) {
                if (!PVI.VIDEOJS) PVI.show("load");
                PVI.openVideojs(src);
                return;
            }
            runtime.video.endStream();
            if (!runtime.video.isInlinePipActive()) PVI.PLAYER?.pause();
            PVI.onVideojsReady = null;
            if (PVI.CNT !== PVI.IMG) {
                PVI.CNT = PVI.IMG;
            }
                if (PVI.interlacer) PVI.interlacer.style.display = "none";
                PVI.CNT.loaded = PVI.TRG.IMGS_SVG || PVI.stack[src] === 1;
            if (!PVI.TRG.IMGS_SVG && !PVI.stack[src] && runtime.cfg.current.hz.preload === 1) new Image().src = src;
            PVI.CNT.removeAttribute("src");
            if (PVI.TRG.IMGS_SVG && !PVI.stack[src]) {
                var svg = doc.createElement("img");
                svg.style.cssText = ["position: fixed", "visibility: hidden", "max-width: 500px", ""].join(" !important;");
                svg.onerror = PVI.content_onerror;
                svg.src = src;
                svg.counter = 0;
                PVI.timers.onReady = runtime.lifecycle.interval(function () {
                    if (svg.width || svg.counter++ > 300) {
                        var ratio = svg.width / svg.height;
                        runtime.lifecycle.cancelTimer(PVI.timers.onReady);
                        doc.body.removeChild(svg);
                        if (ratio) {
                            // PVI.stack[src] = [win.screen.width, Math.round(win.screen.width / ratio)];
                            PVI.stack[src] = [svg.naturalWidth, svg.naturalHeight];
                            PVI.IMG.src = src;
                            PVI.assign_src();
                        } else PVI.show("R_load");
                        svg = null;
                    }
                }, 100);
                doc.body.appendChild(svg);
                PVI.show("load");
                return;
            }
            PVI.CNT.src = src;
            PVI.checkContentRediness(src, !src.startsWith("data:image/"));
        },

        checkContentRediness: function (src, showLoader) {
            if (PVI.CNT.naturalWidth || (PVI.TRG.IMGS_SVG && PVI.stack[src])) {
                PVI.assign_src();
                return;
            }
            if (showLoader) PVI.show("load");
            PVI.timers.onReady = runtime.lifecycle.interval(PVI.content_onready, PVI.CNT === PVI.IMG ? 100 : 300);
        },

        content_onready: function () {
            if (!PVI.CNT || !PVI.fireHide) {
                runtime.lifecycle.cancelTimer(PVI.timers.onReady);
                if (!PVI.fireHide) PVI.reset();
                return;
            }
            if (PVI.CNT === PVI.VIDEOJS) {
                PVI.VIDEOJS.naturalWidth = PVI.PLAYER.videoWidth() || 640;
                PVI.VIDEOJS.naturalHeight = PVI.PLAYER.videoHeight() || 480;
                const streaming = PVI.VIDEOJS.classList.contains("imagus-player-frame") ||
                    PVI.PLAYER.tech_?.src()?.startsWith("blob:");
                PVI.DIV.classList.add(streaming ? "video2" : "video1");

            } else if (!PVI.IMG.naturalWidth) return;
            runtime.lifecycle.cancelTimer(PVI.timers.onReady);
            PVI.assign_src();
        },

        content_onerror: function (e) {
            runtime.lifecycle.cancelTimer(PVI.timers.onReady);
            if (!PVI.TRG || (this !== PVI.CNT && this !== PVI.PLAYER)) return;
            var src_left;
            var t = PVI.TRG;
            var src_res_arr = t.IMGS_c_resolved;
            var src = typeof this.src === "function" ? this.src() : this.src;
            if (!src) return;
            this.removeAttribute("src");
            do src_left = Array.isArray(src_res_arr) ? src_res_arr.shift() : null;
            while (src_left === src);
            if (!src_res_arr || !src_res_arr.length)
                if (src_left) t.IMGS_c_resolved = src_left;
                else delete t.IMGS_c_resolved;
            if (src_left && !src_left.URL) PVI.set(src_left);
            else if (t.IMGS_HD_stack) {
                src_left = t.IMGS_HD_stack;
                delete t.IMGS_HD_stack;
                delete t.IMGS_HD;
                PVI.set(src_left);
            } else if (t.IMGS_fallback_zoom) {
                PVI.set(t.IMGS_fallback_zoom);
                delete t.IMGS_fallback_zoom;
            } else {
                if (PVI.CAP) PVI.CAP.style.display = "none";
                delete t.IMGS_c_resolved;
                if (this !== PVI.PLAYER) {
                    PVI.show("R_load");
                }
            }
            console.info(`${runtime.cfg.current.app?.name}: Load error > ${src}`, e);
        },

        content_onload: function (e) {
            /* if (cfg.hz.thumbAsBG) */ this.loaded = true;
            if (PVI.TRG) delete PVI.TRG.IMGS_c_resolved;
            if (PVI.stack[this.src] && !(PVI.TRG || e).IMGS_SVG) PVI.stack[this.src] = 1;
            if (PVI.interlacer) PVI.interlacer.style.display = "none";
        },

        assign_src: function () {
            if (!PVI.TRG || PVI.switchToHiResInFZ()) return;
            if (!PVI.TRG.IMGS_SVG) {
                if (PVI.TRG !== PVI.HLP && PVI.TRG.IMGS_thumb && !PVI.isEnlargeable(PVI.TRG, PVI.IMG)) {
                    if (PVI.TRG.IMGS_HD_stack && !PVI.TRG.IMGS_HD) {
                        PVI.show("load");
                        PVI.hiResToggle();
                        return;
                    }
                    if (!PVI.TRG.IMGS_fallback_zoom) {
                        PVI.not_enlargeable();
                        return;
                    }
                    PVI.TRG.IMGS_thumb = false;
                }
                if (PVI.CNT === PVI.IMG && !PVI.IMG.loaded && PVI.TRG.IMGS_thumb !== false) {
                    var inner_thumb, w, h;
                    if (PVI.TRG.IMGS_album) {
                        const album = PVI.stack[PVI.TRG.IMGS_album] || [];
                        const thumb = album[album[0]]?.[2];
                        if (thumb && thumb !== PVI.IMG.src) {
                            PVI.TRG.IMGS_thumb = thumb;
                            PVI.TRG.IMGS_thumb_ok = true;
                        } else {
                            delete PVI.TRG.IMGS_thumb;
                            delete PVI.TRG.IMGS_thumb_ok;
                            if (PVI.interlacer) PVI.interlacer.style.display = "none";
                        }
                    } else if (typeof PVI.TRG.IMGS_thumb !== "string") {
                        PVI.TRG.IMGS_thumb = PVI.TRG?.src || PVI.TRG?.IMGS_MEDIA?.src || null;
                        if (!PVI.TRG.IMGS_thumb && PVI.TRG.childElementCount) {
                            inner_thumb = PVI.TRG.querySelector("img[src]");
                            if (inner_thumb) PVI.TRG.IMGS_thumb = inner_thumb.src;
                        }
                    }
                    if (PVI.TRG.IMGS_thumb === PVI.IMG.src) {
                        delete PVI.TRG.IMGS_thumb;
                        delete PVI.TRG.IMGS_thumb_ok;
                    } else if (PVI.TRG.IMGS_thumb) {
                        w = true;
                        if (!PVI.TRG.IMGS_thumb_ok) {
                            const thumb = inner_thumb || PVI.TRG;
                            w = thumb.naturalWidth || thumb.clientWidth;
                            h = thumb.naturalHeight || thumb.clientHeight;
                            PVI.TRG.IMGS_thumb_ok = Math.abs(PVI.IMG.naturalWidth / PVI.IMG.naturalHeight - w / h) <= 0.2;
                            w = (w < 1024 || h < 1024) && w < PVI.IMG.naturalWidth && h < PVI.IMG.naturalHeight;
                        }
                        if (w && PVI.TRG.IMGS_thumb_ok) {
                            if (PVI.interlacer) w = PVI.interlacer.style;
                            else {
                                PVI.interlacer = doc.createElement("div");
                                PVI.interlacer.id = "imagus-preview";
                                PVI.DIV.insertBefore(PVI.interlacer, PVI.IMG);
                            }
                            PVI.interlacer.style.backgroundImage = "url(" + PVI.TRG.IMGS_thumb + ")";
                            PVI.interlacer.style.display = "block";
                        }
                        delete PVI.TRG.IMGS_thumb;
                        delete PVI.TRG.IMGS_thumb_ok;
                    }
                }
            }
            delete PVI.TRG.IMGS_c_resolved;
            PVI.TRG.IMGS_c = PVI.CNT === PVI.VIDEOJS ? PVI.VIDEOJS.IMGS_src : PVI.CNT.src;
            if (!PVI.TRG.IMGS_SVG) PVI.stack[PVI.IMG.src] = true;
            PVI.show(true);
            PVI.HD_cursor(PVI.TRG.IMGS_HD !== false);
            if (runtime.cfg.current.hz.history) PVI.history();
            if (!PVI.fullZm && PVI.anim.maxDelay && PVI.TRG.IMGS_album && !isReducedMotion())
                PVI.timers.no_anim_in_album = runtime.lifecycle.timeout(function () {
                    PVI.DIV.style.transition = PVI.anim.css;
                }, 100);
        },

        hide: function (e) {
            PVI.HD_cursor(true);
            PVI.fireHide = false;
            if (PVI.iFrame) {
                runtime.messaging.send({ cmd: "from_frame", hide: true });
                return;
            } else runtime.lifecycle.unlisten(win, "mousemove", PVI.m_move, true);
            if (PVI.state < 3 || PVI.LDR_msg || PVI.state === null) {
                if (PVI.state >= 2) PVI.reset();
                return;
            }
            if (PVI.fullZm) {
                if (!runtime.cfg.current.hz.waitHide) PVI.hideTime = Date.now();
                PVI.reset();
                return;
            }
            PVI.setState(2);
            PVI.LDR.classList.remove("show");
            PVI.DIV.classList.remove("show");
            runtime.create.updateBackdrop(false);
            const hideDelay = isReducedMotion() ? 0 : PVI.anim.maxDelay;
            if (hideDelay > 0) {
                PVI.timers.anim_end = runtime.lifecycle.timeout(() => PVI.reset(null, e?.relatedTarget), hideDelay);
            } else {
                PVI.reset(null, e?.relatedTarget);
            }
        },

        reset: function (preventImmediateHover, target, buble = true) {
            runtime.zoom.clearHoverSize?.();
            if (!PVI.DIV) return;
            const shouldRestoreFocus = runtime.gallery?.shouldRestoreFocus?.();
            applyReduceMotion();
            if (PVI.iFrame && buble) runtime.messaging.send({ cmd: "from_frame", reset: true });
            if (PVI.state > 0) runtime.lifecycle.unlisten(win, "mousemove", PVI.m_move, true);
            PVI.node = null;
            PVI.LDR_msg = null;
            runtime.lifecycle.unlisten(win, "wheel", PVI.onWheel, true);

            if (runtime.state.wheelRAF) {
                runtime.lifecycle.cancelFrame(runtime.state.wheelRAF);
                runtime.state.wheelRAF = null;
            }
            runtime.state.wheelDeltaAccum = 0;
            runtime.state.albumDeltaAccum = 0;
            runtime.lifecycle.cancelTimer(runtime.state.albumDeltaTimer);

            PVI.LDR.classList.remove("show");
            PVI.DIV.classList.remove("show");
            runtime.create.updateBackdrop(false);
            PVI.DIV.classList.remove("video1", "video2", "audio", "album");
            runtime.gallery?.clearFilmstrip?.();
            runtime.download?.cancelDrag?.();
            if (PVI.CNT === PVI.IMG) PVI.CNT.removeAttribute("src");
            runtime.toolbar?.bindToolbar?.(PVI.TBAR);
            PVI.TBAR.style.display = "";
            PVI.onVideojsReady = null;
            runtime.video.endStream();
            const pipActive = runtime.video.isInlinePipActive();
            if (PVI.VIDEOJS && !pipActive) {
                PVI.PLAYER?.pause();
                PVI.PLAYER?.poster("");
                if (PVI.PLAYER) PVI.PLAYER._isAudio = false;
                PVI.VIDEOJS.IMGS_src = undefined;
            }
            if (PVI.anim.left || PVI.anim.top) PVI.DIV.style.left = PVI.DIV.style.top = "auto";
            if (PVI.CAP) {
                PVI.CAP.style.display = "none";
                PVI.CAP.children[0].style.display = "none";
                PVI.CAP_TIME.style.display = "none";
            }
            if (PVI.IMG.scale) {
                delete PVI.IMG.scale;
                PVI.IMG.style.transform = "";
            }
            PVI.IMG.style.imageRendering = "";
            PVI.CNT.filename = PVI.VID.filename = PVI.IMG.filename = undefined;

            PVI.DIV.curdeg = 0;
            PVI.DIV.style.transform = "";
            PVI.DIV.dataset.rotate = "0";
            PVI.DIV.classList.remove("fz", "fz1", "fz2");
            PVI.HD_cursor(true);
            if (PVI.fullZm) {
                PVI.fullZm = false;
                PVI.hideTime = null;
                runtime.lifecycle.unlisten(win, "click", runtime.lifecycle.fullZoomClick, true);
                runtime.lifecycle.unlisten(PVI.DIV, "click", runtime.lifecycle.fullZoomClick, true);
                runtime.lifecycle.listen(win, "mouseover", PVI.m_over, true);
                runtime.lifecycle.listen(doc, "wheel", PVI.onPageScroll, { capture: true, passive: true });
                runtime.lifecycle.listen(doc.documentElement, "mouseleave", PVI.m_leave);
            }
            if (preventImmediateHover) {
                PVI.lastScrollTRG = PVI.TRG;
                PVI.onPageScroll();
            }
            PVI.showHVR(false, target);
            PVI.setCursor();
            PVI.gallery(0);
            if (shouldRestoreFocus) runtime.gallery?.restoreReturnFocus?.(true);
            else runtime.gallery?.clearReturnFocus?.();
            PVI.setState(1);

            // send reset event to the latest iframe we communicated with
            if (PVI.frameId !== undefined) {
                runtime.messaging.send({ cmd: "to_frame", frameId: PVI.frameId, reset: true });
                PVI.frameId = undefined;
            }
        },

        load: function (src) {
            if ((runtime.cfg.current.hz.waitHide || !runtime.cfg.current.hz.deactivate) && PVI.anim.maxDelay && !PVI.iFrame) runtime.lifecycle.listen(win, "mousemove", PVI.m_move, true);
            if (!PVI.TRG) return;
            runtime.video.beginVideoHover();
            if (src === undefined) src = (runtime.cfg.current.hz.delayOnIdle && PVI.TRG.IMGS_c_resolved) || PVI.SRC;
            if (PVI.SRC !== undefined) PVI.SRC = undefined;
            PVI.TBOX = (PVI.TRG.IMGS_overflowParent || PVI.TRG).getBoundingClientRect();
            PVI.TBOX.Left = PVI.TBOX.left + win.pageXOffset;
            PVI.TBOX.Right = PVI.TBOX.Left + PVI.TBOX.width;
            PVI.TBOX.Top = PVI.TBOX.top + win.pageYOffset;
            PVI.TBOX.Bottom = PVI.TBOX.Top + PVI.TBOX.height;

            if ((runtime.cfg.current.hz.markOnHovered === "cr" || runtime.cfg.current.hz.markOnHovered === "both") && PVI.lastTRGStyle.cursor !== null) {
                if (PVI.DIV) PVI.DIV.style.cursor = "";
                PVI.TRG.style.cursor = PVI.lastTRGStyle.cursor;
                PVI.lastTRGStyle.cursor = null;
            }
            if (src === null || (src && src.params) || src === false) {
                if (src === false || (src && (src = PVI.resolve(src.URL, src.params, PVI.TRG)) === 1)) {
                    PVI.create();
                    PVI.show("R_js");
                    return;
                }
                if (src === false) {
                    PVI.reset();
                    return;
                }
                if (src === null) {
                    if (PVI.state < 4 || !PVI.TRG.IMGS_c) {
                        if (PVI.state > 3) PVI.IMG.removeAttribute("src");
                        PVI.create();
                        PVI.show("res");
                    }
                    return;
                }
            }
            if (PVI.TRG.IMGS_album) {
                PVI.createCAP();
                const idx = PVI.TRG.IMGS_album_idx ?? PVI.stack[PVI.TRG.IMGS_album][0];
                PVI.album(String(idx));
                return;
            }
            PVI.set(src);
        },
    });
})();
