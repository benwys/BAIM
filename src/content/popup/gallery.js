"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { doc } = runtime.state;

    let returnFocusEl = null;
    let galleryReturnEl = null;
    let focusInsidePopup = false;

    function activeElementInDoc() {
        const active = doc?.activeElement;
        if (!active || active === doc.body || active === doc.documentElement) return null;
        return active;
    }

    function isFocusInPopup() {
        return Boolean(PVI.ROOT && (doc?.activeElement === PVI.ROOT || PVI.ROOT.shadowRoot?.activeElement));
    }

    function captureReturnFocus() {
        if (returnFocusEl?.isConnected) return;
        const active = activeElementInDoc();
        if (active && active !== PVI.ROOT && !PVI.ROOT?.contains?.(active)) {
            returnFocusEl = active;
        }
    }

    function shouldRestoreFocus() {
        return focusInsidePopup || isFocusInPopup();
    }

    function clearReturnFocus() {
        returnFocusEl = null;
        galleryReturnEl = null;
        focusInsidePopup = false;
    }

    function restoreReturnFocus(force = false) {
        const restore = force || shouldRestoreFocus();
        const target = returnFocusEl;
        clearReturnFocus();
        if (!restore || !target || !target.isConnected || typeof target.focus !== "function") return false;
        try {
            target.focus({ preventScroll: true });
            return true;
        } catch {
            return false;
        }
    }

    function stripHtml(text) {
        if (typeof text !== "string" || !text) return "";
        return text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
    }

    function tileLabel(item, index, total) {
        const galleryName = runtime.i18n._("GALLERY");
        const base = `${galleryName} ${index} / ${total}`;
        const caption = stripHtml(item?.[1]);
        return caption ? `${base}: ${caption.slice(0, 120)}` : base;
    }

    function galleryTiles() {
        if (!PVI.GLR) return [];
        return Array.from(PVI.GLR.querySelectorAll("[data-idx]"));
    }

    function focusTileElement(tile) {
        if (!tile || typeof tile.focus !== "function") return false;
        try {
            tile.focus({ preventScroll: true });
            tile.scrollIntoView?.({ block: "nearest", inline: "nearest" });
            focusInsidePopup = true;
            return true;
        } catch {
            return false;
        }
    }

    function focusGalleryTile(preferredIdx) {
        if (PVI.galleryState !== 2 || !PVI.GLR) return false;
        const tile = (preferredIdx != null && PVI.GLR.querySelector(`[data-idx="${preferredIdx}"]`)) ||
            PVI.GLR.querySelector("[data-idx]");
        if (!tile) return false;
        focusTileElement(tile);
        if (PVI.ROOT?.shadowRoot?.activeElement !== tile && typeof runtime.lifecycle?.animationFrame === "function") {
            runtime.lifecycle.animationFrame(() => {
                if (PVI.galleryState !== 2 || !tile.isConnected) return;
                focusTileElement(tile);
            });
        }
        return true;
    }

    function gridColumns(tiles) {
        if (tiles.length < 2) return 1;
        const firstTop = tiles[0].getBoundingClientRect().top;
        let cols = 0;
        for (const tile of tiles) {
            if (Math.abs(tile.getBoundingClientRect().top - firstTop) <= 4) cols++;
            else break;
        }
        return Math.max(1, cols);
    }

    function moveTileFocus(tiles, currentIdx, key) {
        const count = tiles.length;
        if (!count) return false;
        let next = currentIdx;
        if (currentIdx < 0) {
            next = key === "End" ? count - 1 : 0;
        } else if (key === "ArrowRight") {
            next = (currentIdx + 1) % count;
        } else if (key === "ArrowLeft") {
            next = (currentIdx - 1 + count) % count;
        } else if (key === "ArrowDown") {
            next = Math.min(count - 1, currentIdx + gridColumns(tiles));
        } else if (key === "ArrowUp") {
            next = Math.max(0, currentIdx - gridColumns(tiles));
        } else if (key === "Home") {
            next = 0;
        } else if (key === "End") {
            next = count - 1;
        } else {
            return false;
        }
        return focusTileElement(tiles[next]);
    }

    function handleKeydown(event) {
        if (!event || event.isTrusted !== true || event.defaultPrevented || event.isComposing) return null;
        const target = event.composedPath?.()[0] ?? event.target;
        const key = event.key;
        const hasMod = event.ctrlKey || event.altKey || event.metaKey;

        const inPopup = Boolean(target && (PVI.TBAR?.contains?.(target) || PVI.GLR?.contains?.(target) || PVI.DIV?.contains?.(target)));
        if (!inPopup && (target?.isContentEditable ||
            target?.localName === "input" || target?.localName === "textarea" || target?.localName === "select")) {
            return null;
        }

        // Preserve native keyboard activation and Tab traversal on focused popup controls.
        if (target && (PVI.TBAR?.contains?.(target) || PVI.GLR?.contains?.(target) || PVI.STRIP?.contains?.(target))) {
            const tag = target.localName;
            if (tag === "button" || tag === "input") {
                if (!hasMod && (key === "Enter" || key === " " || key === "Spacebar" || key === "Tab")) {
                    focusInsidePopup = true;
                    return "allow";
                }
            }
        }

        if (PVI.galleryState !== 2 || !PVI.GLR) return null;

        if (!hasMod && key === "Tab") {
            focusInsidePopup = true;
            return "allow";
        }

        const isTile = Boolean(target && PVI.GLR.contains(target) && target.matches?.("[data-idx]"));
        if (!hasMod && !event.shiftKey && isTile && (key === "Enter" || key === " " || key === "Spacebar")) {
            const idx = target.dataset?.idx;
            if (idx) {
                PVI.album(String(idx), true);
                return "handled";
            }
        }

        if (!hasMod && !event.shiftKey &&
            (key === "ArrowRight" || key === "ArrowLeft" || key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End")) {
            const tiles = galleryTiles();
            if (!tiles.length) return null;
            const active = isTile ? target : PVI.ROOT?.shadowRoot?.activeElement;
            const currentIdx = tiles.indexOf(active);
            if (moveTileFocus(tiles, currentIdx, key)) {
                return "handled";
            }
        }

        return null;
    }

    function stopSlideshow() {
        if (PVI.timers.slideshow == null) return false;
        runtime.lifecycle.cancelTimer(PVI.timers.slideshow);
        delete PVI.timers.slideshow;
        return true;
    }

    function toggleSlideshow({ event }) {
        const target = PVI.TRG;
        const album = PVI.stack[target?.IMGS_album];
        if (PVI.state < 3 || PVI.galleryState !== 1 || !album || album.length < 3) return false;
        if (event?.repeat || stopSlideshow()) return true;

        function scheduleNext() {
            const { pileCycle, slideshowSec } = runtime.cfg.current.hz;
            if (!pileCycle && album[0] === album.length - 1) return;
            PVI.timers.slideshow = runtime.lifecycle.timeout(advance, slideshowSec * 1000);
        }

        function advance() {
            delete PVI.timers.slideshow;
            if (PVI.TRG !== target || PVI.stack[target.IMGS_album] !== album ||
                PVI.state < 3 || PVI.galleryState !== 1) return;
            PVI.album(1);
            scheduleNext();
        }

        scheduleNext();
        return true;
    }

    function itemThumb(item) {
        let src = item?.[0];
        const preview = item?.[2];
        if (Array.isArray(src)) src = src[0];
        if (!src || typeof src !== "string") return null;
        if (src[0] === "#") src = PVI.httpPrepend(src.slice(1));
        const video = runtime.video.isVideoUrl(src) || Boolean(item[1]?.includes?.(` type="videojs"`));
        return { src: preview || src, video, tag: video && !preview ? "video" : "img" };
    }

    // N22: album filmstrip (hz.albumFilmstrip, off by default). A row of album
    // thumbnails along the bottom of the full-zoom popup; a click shows that
    // item and the strip stays open. Hidden while the gallery grid is open.
    let stripAlbum = null;

    function clearFilmstrip() {
        stripAlbum = null;
        if (!PVI.STRIP) return;
        PVI.STRIP.hidden = true;
        PVI.STRIP.textContent = "";
    }

    function buildFilmstrip(album) {
        const total = album.length - 1;
        const nodes = [];
        for (let i = 1; i < album.length; i++) {
            const thumb = itemThumb(album[i]);
            if (!thumb) continue;
            const label = tileLabel(album[i], i, total);
            const media = { loading: "lazy", preload: "metadata", draggable: "false", src: thumb.src };
            if (thumb.tag === "img") media.alt = "";
            else media.muted = "";
            nodes.push({
                tag: "button",
                attrs: { type: "button", "data-idx": i, title: label, "aria-label": label, class: thumb.video ? "vid" : "" },
                nodes: [{ tag: thumb.tag, attrs: media }],
            });
        }
        PVI.STRIP.textContent = "";
        runtime.dom.buildNodes(PVI.STRIP, nodes);
    }

    function syncFilmstrip() {
        const strip = PVI.STRIP;
        if (!strip) return;
        const album = PVI.TRG?.IMGS_album ? PVI.stack[PVI.TRG.IMGS_album] : null;
        if (!runtime.cfg.current?.hz?.albumFilmstrip || !Array.isArray(album) || album.length < 3) {
            clearFilmstrip();
            return;
        }
        if (stripAlbum !== album) {
            stripAlbum = album;
            buildFilmstrip(album);
        }
        strip.hidden = PVI.galleryState === 2;
        let current = null;
        for (const btn of strip.querySelectorAll("[data-idx]")) {
            const on = Number(btn.dataset.idx) === album[0];
            if (on) {
                btn.setAttribute("aria-current", "true");
                current = btn;
            } else {
                btn.removeAttribute("aria-current");
            }
        }
        // Keep the current item in view without scrolling the page.
        if (current && !strip.hidden && strip.clientWidth) {
            const left = current.offsetLeft - strip.clientLeft;
            if (left < strip.scrollLeft || left + current.offsetWidth > strip.scrollLeft + strip.clientWidth) {
                strip.scrollLeft = Math.max(0, left - (strip.clientWidth - current.offsetWidth) / 2);
            }
        }
    }

    runtime.gallery = {
        syncFilmstrip,
        clearFilmstrip,
        stopSlideshow,
        captureReturnFocus,
        shouldRestoreFocus,
        restoreReturnFocus,
        clearReturnFocus,
        handleKeydown,
    };
    BAIM.actions.register("slideshow", toggleSlideshow);

    Object.assign(PVI, {
        album: function (idx, manual) {
            var s, i;
            if (!PVI.TRG || !PVI.TRG.IMGS_album) return;
            var album = PVI.stack[PVI.TRG.IMGS_album];
            if (!album || album.length < 2) return;
            if (!PVI.fullZm && PVI.timers.no_anim_in_album) {
                runtime.lifecycle.cancelTimer(PVI.timers.no_anim_in_album);
                PVI.timers.no_anim_in_album = null;
                PVI.DIV.style.transition = "all 0s";
            }
            switch (typeof idx) {
                case "boolean":
                    idx = idx ? 1 : album.length - 1;
                    break;
                case "number":
                    idx = album[0] + (idx || 0);
                    break;
                default:
                    if (/^[+-]?\d+$/.test(idx)) {
                        i = parseInt(idx, 10);
                        idx = idx[0] === "+" || idx[0] === "-" ? album[0] + i : i || 1;
                    } else {
                        idx = idx.trim();
                        if (!idx) return;
                        idx = RegExp(idx, "i");
                        s = album[0];
                        i = s + 1;
                        for (i = i < album.length ? i : 1; i !== s; ++i < album.length ? 0 : (i = 1))
                            if (album[i][1] && idx.test(album[i][1])) {
                                idx = i;
                                break;
                            }
                        if (typeof idx !== "number") return;
                    }
            }
            if (runtime.cfg.current.hz.pileCycle) {
                s = album.length - 1;
                idx = idx % s || s;
                idx = idx < 0 ? s + idx : idx;
            } else idx = Math.max(1, Math.min(idx, album.length - 1));
            s = album[0];
            if (s === idx && manual && PVI.state > 3 && PVI.galleryState !== 2) return;
            if (manual) {
                stopSlideshow();
                runtime.resolve.gallerySelected(PVI.TRG);
            }
            album[0] = idx;
            album[idx] = PVI.parseExtensionItem(album[idx]) || album[idx];

            PVI.gallery(1);
            PVI.resetNode(PVI.TRG, true);
            PVI.CAP.style.display = "none";
            PVI.CAP_TIME.style.display = "none";
            PVI.CAP.firstChild.textContent = idx + " / " + (album.length - 1);
            PVI.prepareCaption(PVI.TRG, album[idx][1]);
            PVI.set(album[idx][0]);
            syncFilmstrip();
            runtime.preload.albumNeighbours(album, idx);
        },

        gallery: function (state) {
            if (state !== 1) stopSlideshow();
            let album = PVI.stack[PVI.TRG?.IMGS_album] || [];
            if (album.length < 2) return;

            const prevGalleryState = PVI.galleryState;
            PVI.galleryState = state ?? (PVI.galleryState === 2 ? 1 : 2);
            PVI.GLR.style.display = PVI.galleryState === 2 ? "" : "none";

            if (PVI.galleryState === 0) {
                PVI.GLR.scrollTop = 0;
                PVI.GLR.textContent = "";
                galleryReturnEl = null;

            } else if (PVI.galleryState === 1) {
                const returnToToolbar = state === undefined && galleryReturnEl?.isConnected && PVI.TBAR?.contains?.(galleryReturnEl);
                const toolbarTarget = returnToToolbar ? galleryReturnEl : null;
                galleryReturnEl = null;
                if (state === undefined) {
                    PVI.album(0);
                }
                if (prevGalleryState === 2 && PVI.fullZm) {
                    if (toolbarTarget && typeof toolbarTarget.focus === "function") {
                        try { toolbarTarget.focus({ preventScroll: true }); } catch { /* ignore */ }
                    } else if (PVI.DIV && typeof PVI.DIV.focus === "function") {
                        try { PVI.DIV.focus({ preventScroll: true }); } catch { /* ignore */ }
                    }
                }

            } else {
                captureReturnFocus();
                const shadowActive = PVI.ROOT?.shadowRoot?.activeElement;
                if (shadowActive && PVI.TBAR?.contains?.(shadowActive)) {
                    galleryReturnEl = shadowActive;
                }
                PVI.fzEnable();
                PVI.PLAYER?.pause();
                // Opening the grid supersedes any pending hover resolve for this target.
                runtime.resolve.gallerySelected(PVI.TRG);
                PVI.resetNode(PVI.TRG, true);

                if (!PVI.GLR.childElementCount) {
                    let nodes = [];
                    const total = album.length - 1;
                    for (let i = 0; i < album.length; i++) {
                        if (!album[i][0]) continue;
                        let src = album[i][0];
                        let preview = album[i][2];
                        if (Array.isArray(src)) src = src[0];
                        if (!src) continue;
                        if (src[0] === "#") src = PVI.httpPrepend(src.slice(1));
                        let video = runtime.video.isVideoUrl(src) || album[i][1]?.includes(` type="videojs"`);
                        const tag = video && !preview ? "video" : "img";
                        const label = tileLabel(album[i], i, total);
                        const attrs = {
                            loading: "lazy",
                            preload: "metadata",
                            "data-idx": i,
                            tabindex: "0",
                            role: "button",
                            "aria-label": label,
                            src: preview || src,
                        };
                        if (tag === "img") attrs.alt = label;

                        nodes.push({
                            tag: "div",
                            attrs: { class: video ? 'vid' : '' },
                            nodes: [{ tag, attrs }]
                        });
                    }
                    runtime.dom.buildNodes(PVI.GLR, nodes);
                    runtime.lifecycle.timeout(() => PVI.GLR.scrollTop = 0, 100);

                } else if (state === undefined) {
                    runtime.lifecycle.timeout(() => PVI.GLR.querySelector(`[data-idx="${album[0]}"]`)?.scrollIntoView({ block: "center" }), 100);
                }

                // calculate gallery dimensions
                const GRID_SIZE = runtime.cfg.current.hz.galleryGridSize + 8;
                const ratio = window.innerWidth / window.innerHeight;
                const w = Math.floor(Math.ceil(Math.sqrt(album.length)) * Math.sqrt(ratio));
                const h = Math.max(2, Math.ceil(album.length / w));
                PVI.DIV.style.setProperty('--gallery-grid-size', `${runtime.cfg.current.hz.galleryGridSize}px`);
                PVI.GLR._height = Math.floor(Math.min(h * GRID_SIZE, window.innerHeight / 1.2)) + 16;
                PVI.GLR._width  = Math.floor(Math.min(w * GRID_SIZE, window.innerWidth  / 1.2)) + 16;
                // Size and center the popup for the grid immediately so it does not jump
                // while the placeholder SVG waits for content_onready.
                runtime.geometry.viewportDimensions();
                const dbox = PVI.DBOX || {};
                let boxW = PVI.GLR._width + (dbox.wpb || 0);
                let boxH = PVI.GLR._height + (dbox.hpb || 0);
                let shift = 0;
                if (PVI.DIV.curdeg % 180) {
                    [boxW, boxH] = [boxH, boxW];
                    shift = (boxW - boxH) / 2;
                }
                PVI.DIV.style.width = `${PVI.GLR._width}px`;
                PVI.DIV.style.height = `${PVI.GLR._height}px`;
                PVI.DIV.style.left = `${Math.floor((runtime.state.winW - boxW) / 2 + shift - (dbox.ml || 0))}px`;
                PVI.DIV.style.top = `${Math.floor((runtime.state.winH - boxH) / 2 - shift - (dbox.mt || 0) + PVI.getCapHeight() / 2)}px`;
                PVI.updateCaption(null, PVI.GLR._width, PVI.GLR._height);
                // PVI.GLR._width = Math.floor(PVI.GLR._width / GRID_SIZE) * GRID_SIZE + 30;
                PVI.set(`data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="${PVI.GLR._width}" height="${PVI.GLR._height}"></svg>`);
                focusGalleryTile(album[0]);
            }
            syncFilmstrip();
            runtime.bridge.galleryChanged();
        },

        galleryClick: function (ev) {
            if (!ev?.isTrusted) return;
            if (ev.target.localName !== "img" && ev.target.localName !== "video") return;
            ev.preventDefault();
            PVI.album(String(ev.target.dataset.idx), true);
        },

        filmstripMouseDown: function (ev) {
            if (ev?.button === 0) ev.stopPropagation();
        },

        filmstripClick: function (ev) {
            if (!ev?.isTrusted || ev.button !== 0) return;
            const btn = ev.target?.closest?.("[data-idx]");
            runtime.dom.pdsp(ev);
            if (!btn || !PVI.STRIP?.contains(btn)) return;
            PVI.album(String(btn.dataset.idx), true);
        },

        galleryKeydown: function (ev) {
            const action = handleKeydown(ev);
            if (action === "handled") runtime.dom.pdsp(ev);
        },
    });
})();
