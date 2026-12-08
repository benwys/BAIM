"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;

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

    runtime.gallery = { stopSlideshow };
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
            runtime.preload.albumNeighbours(album, idx);
        },

        gallery: function (state) {
            if (state !== 1) stopSlideshow();
            let album = PVI.stack[PVI.TRG?.IMGS_album] || [];
            if (album.length < 2) return;

            PVI.galleryState = state ?? (PVI.galleryState === 2 ? 1 : 2);
            PVI.GLR.style.display = PVI.galleryState === 2 ? "" : "none";

            if (PVI.galleryState === 0) {
                PVI.GLR.scrollTop = 0;
                PVI.GLR.textContent = "";

            } else if (PVI.galleryState === 1) {
                if (state === undefined) {
                    PVI.album(0);
                }

            } else {
                PVI.fzEnable();
                PVI.PLAYER?.pause();
                // Opening the grid supersedes any pending hover resolve for this target.
                runtime.resolve.gallerySelected(PVI.TRG);
                PVI.resetNode(PVI.TRG, true);

                if (!PVI.GLR.childElementCount) {
                    let nodes = [];
                    for (let i = 0; i < album.length; i++) {
                        if (!album[i][0]) continue;
                        let src = album[i][0];
                        let preview = album[i][2];
                        if (Array.isArray(src)) src = src[0];
                        if (!src) continue;
                        if (src[0] === "#") src = PVI.httpPrepend(src.slice(1));
                        let video = runtime.video.isVideoUrl(src) || album[i][1]?.includes(` type="videojs"`);

                        nodes.push({
                            tag: "div",
                            attrs: { class: video ? 'vid' : '' },
                            nodes: [{
                                tag: video && !preview ? "video" : "img",
                                attrs: {
                                    loading: "lazy",
                                    preload: "metadata",
                                    "data-idx": i,
                                    src: preview || src
                                }
                            }]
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
            }
            runtime.bridge.galleryChanged();
        },

        galleryClick: function (ev) {
            if (!ev?.isTrusted) return;
            if (ev.target.localName !== "img" && ev.target.localName !== "video") return;
            ev.preventDefault();
            PVI.album(String(ev.target.dataset.idx), true);
        },
    });
})();
