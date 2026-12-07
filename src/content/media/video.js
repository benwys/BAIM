"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;

    const SPEED_STEP = 0.25;
    const MIN_SPEED = 0.25;
    const MAX_SPEED = 4;
    const VOLUME_SAVE_DEBOUNCE_MS = 200;

    let playerSeq = 0;
    let applyingInitialVolume = false;
    let lastVolumePct = null;
    let lastPersistedVolumePct = null;
    let pendingVolumePct = null;
    let volumeSaveTimer = null;
    let pipVideo = null;
    let pipDeferredCleanup = null;

    function sourceType(src) {
        if (/(?:^|[/?#])[^?#]*\.m3u8(?:$|[?#])/i.test(src) || /#m3u8$/i.test(src)) return "application/x-mpegURL";
        if (/(?:^|[/?#])[^?#]*\.mpd(?:$|[?#])/i.test(src) || /#mpd$/i.test(src)) return "application/dash+xml";
        if (/(#mp4|\.(f4v|mka|mp4)(?:$|[?#]))/i.test(src)) return "video/mp4";
        if (/(#mp3|\.(wav)(?:$|[?#]))/i.test(src)) return "audio/mp3";
        return undefined;
    }

    function configuredVolume() {
        const raw = Number(runtime.cfg.current?.hz?.mediaVolume);
        const pct = Number.isFinite(raw) ? Math.max(0, Math.min(100, raw)) : 40;
        return pct / 100;
    }

    function configuredRate() {
        const raw = Number(runtime.cfg.current?.hz?.videoRate);
        return Number.isFinite(raw) && raw >= MIN_SPEED && raw <= 16 ? raw : 1;
    }

    function shouldLoop(duration) {
        const hz = runtime.cfg.current?.hz;
        if (!hz) return true;
        if (hz.videoLoop === false || hz.mediaLoop === "never") return false;
        if (hz.mediaLoop === "always") return true;
        return !Number.isFinite(duration) || duration <= 0 || duration < 60;
    }

    function getVideoElement() {
        return PVI.PLAYER?.el?.()?.querySelector("video") || PVI.VID || null;
    }

    function isPipSupported() {
        return Boolean(
            doc.pictureInPictureEnabled &&
            typeof win.HTMLVideoElement?.prototype?.requestPictureInPicture === "function"
        );
    }

    function isVideoInPip(videoEl = getVideoElement()) {
        if (!videoEl) return false;
        if (pipVideo === videoEl) return true;
        const srPip = PVI.ROOT?.shadowRoot?.pictureInPictureElement;
        if (srPip && srPip === videoEl) return true;
        if (doc.pictureInPictureElement && doc.pictureInPictureElement === videoEl) return true;
        return false;
    }

    function isPipActive() {
        if (pipVideo && isVideoInPip(pipVideo)) return true;
        return isVideoInPip(getVideoElement());
    }

    function syncToolbarButtonState(action, pressed) {
        const btn = PVI.TBAR?.querySelector(`[data-action="${action}"]`);
        if (btn) btn.setAttribute("aria-pressed", pressed ? "true" : "false");
    }

    function flushPendingVolumeSave() {
        if (volumeSaveTimer !== null) {
            runtime.lifecycle.cancelTimer(volumeSaveTimer);
            volumeSaveTimer = null;
        }
        if (pendingVolumePct === null) return;
        const pct = pendingVolumePct;
        pendingVolumePct = null;
        if (pct === lastPersistedVolumePct) return;
        lastPersistedVolumePct = pct;
        if (runtime.cfg.current?.hz?.videoRememberVolume) {
            runtime.messaging.send({ cmd: "prefs_patch", patch: { hz: { mediaVolume: pct } } });
        }
    }

    function scheduleVolumeSave(pct) {
        pendingVolumePct = pct;
        if (volumeSaveTimer !== null) {
            runtime.lifecycle.cancelTimer(volumeSaveTimer);
        }
        volumeSaveTimer = runtime.lifecycle.timeout(() => {
            volumeSaveTimer = null;
            flushPendingVolumeSave();
        }, VOLUME_SAVE_DEBOUNCE_MS);
    }

    function applyVolumeSilently(player, vol) {
        applyingInitialVolume = true;
        try {
            player.volume(vol);
        } finally {
            applyingInitialVolume = false;
        }
        const pct = Math.round(Math.max(0, Math.min(1, player.volume())) * 100);
        lastVolumePct = pct;
        if (pendingVolumePct === null) {
            lastPersistedVolumePct = pct;
        }
    }

    function attachPipListeners(videoEl, player) {
        if (!videoEl || videoEl._baimPipBound) return;
        videoEl._baimPipBound = true;
        videoEl.addEventListener("enterpictureinpicture", () => {
            pipVideo = videoEl;
            PVI.DIV?.classList.add("pip-active");
            syncToolbarButtonState("pip", true);
        });
        videoEl.addEventListener("leavepictureinpicture", () => {
            if (pipVideo === videoEl) pipVideo = null;
            PVI.DIV?.classList.remove("pip-active");
            syncToolbarButtonState("pip", false);
            if (pipDeferredCleanup) {
                const cleanup = pipDeferredCleanup;
                pipDeferredCleanup = null;
                cleanup();
                return;
            }
            const stillShowingThisVideo = PVI.PLAYER === player && PVI.CNT === PVI.VIDEOJS &&
                PVI.state === 4 && PVI.DIV?.classList.contains("show");
            if (!stillShowingThisVideo) {
                try {
                    player.pause?.();
                    player.poster?.("");
                    if (PVI.PLAYER === player && PVI.VIDEOJS) {
                        player._isAudio = false;
                        PVI.VIDEOJS.IMGS_src = undefined;
                    }
                } catch (error) {
                    console.warn("[BAIM video] Post-PiP cleanup failed", error);
                }
            }
        });
    }

    function deferDisposeIfPip() {
        flushPendingVolumeSave();
        if (!isPipActive()) return false;
        const root = PVI.ROOT;
        const player = PVI.PLAYER;
        const videoEl = pipVideo || getVideoElement();
        if (!root || !player || !videoEl) return false;
        if (PVI.DIV) PVI.DIV.classList.remove("show", "fz", "fz1", "fz2");
        pipDeferredCleanup = () => {
            try {
                player.pause?.();
                player.dispose?.();
            } catch (error) {
                console.warn("[BAIM video] Deferred PiP dispose failed", error);
            }
            root.remove();
        };
        return true;
    }

    function changeSpeed(delta) {
        if (PVI.state !== 4 || !PVI.isVideo?.() || !PVI.PLAYER) return false;
        const current = Number(PVI.PLAYER.playbackRate?.()) || 1;
        const next = Math.round((current + delta) * 100) / 100;
        const clamped = Math.max(MIN_SPEED, Math.min(MAX_SPEED, next));
        PVI.PLAYER.playbackRate(clamped);
        PVI.PLAYER.userActive?.(true);
        return true;
    }

    function resetSpeed() {
        if (PVI.state !== 4 || !PVI.isVideo?.() || !PVI.PLAYER) return false;
        PVI.PLAYER.playbackRate(1);
        PVI.PLAYER.userActive?.(true);
        return true;
    }

    function toggleVideoLoop() {
        if (PVI.state !== 4 || !PVI.isVideo?.() || !PVI.PLAYER) return false;
        const next = !PVI.PLAYER.loop();
        PVI.PLAYER.loop(next);
        syncToolbarButtonState("videoLoop", next);
        if (runtime.cfg.current?.hz) {
            runtime.cfg.current.hz.videoLoop = next;
            runtime.messaging.send({ cmd: "prefs_patch", patch: { hz: { videoLoop: next } } });
        }
        PVI.showMsg(runtime.i18n._(next ? "VIDEO_LOOP_ON" : "VIDEO_LOOP_OFF"));
        PVI.PLAYER.userActive?.(true);
        return true;
    }

    async function togglePip() {
        if (PVI.state !== 4 || !PVI.isVideo?.() || !PVI.PLAYER) return false;
        const videoEl = getVideoElement();
        if (!videoEl || !isPipSupported()) {
            PVI.showMsg(runtime.i18n._("VIDEO_PIP_UNSUPPORTED"));
            return false;
        }
        try {
            if (isVideoInPip(videoEl)) {
                await doc.exitPictureInPicture();
            } else {
                await videoEl.requestPictureInPicture();
            }
            return true;
        } catch (error) {
            console.warn("[BAIM video] Picture-in-Picture failed", error);
            PVI.showMsg(runtime.i18n._("VIDEO_PIP_FAILED"));
            return false;
        }
    }

    Object.assign(runtime.video, {
        isVideoUrl: BAIM.lib.url.isVideoUrl,
        sourceType,
        configuredVolume,
        configuredRate,
        shouldLoop,
        isPipSupported,
        isPipActive,
        deferDisposeIfPip,
        flushPendingVolumeSave,
    });

    Object.assign(PVI, {
        openVideojs: async function(src) {
            if (!PVI.VID) return;
            // if called multiple times while Videojs still loading then only the newest `src` will be opened
            PVI.onVideojsReady = () => {
                PVI.onVideojsReady = null;
                PVI.CNT = PVI.VIDEOJS;
                if (PVI.isPipActive() && PVI.VIDEOJS.IMGS_src === src) {
                    PVI.show(true);
                    return;
                }
                PVI.VIDEOJS.IMGS_src = src;
                const cleanSrc = src.split("#")[0];
                const type = sourceType(src);
                PVI.PLAYER.src(type ? { src: cleanSrc, type } : { src: cleanSrc });
            };

            if (PVI.VIDEOJS) {
                PVI.onVideojsReady?.();
                return;
            }

            if (PVI.videojsLoading) {
                return;
            }
            PVI.videojsLoading = true;

            PVI.VID.style.display = "";
            const video = PVI.VID;
            try {
                await runtime.create.injectVideoStyle(PVI.ROOT);
                if (PVI.VID !== video) return;
                if (typeof videojs === "undefined") {
                    const result = await runtime.messaging.send({ cmd: "inject_videojs", frameToken: runtime.state.frameToken });
                    if (!result.ok || typeof videojs !== "function") {
                        throw new Error(result.message || result.error || "Video.js did not initialize");
                    }
                }
            } catch (error) {
                console.warn("[BAIM video] Failed to initialize Video.js", error);
                if (PVI.VID === video) {
                    PVI.videojsLoading = false;
                    PVI.showMsg(runtime.i18n._("VIDEO_LOAD_ERROR"));
                }
                return;
            }
            if (PVI.VID !== video) return;

            const existingPlayer = video.id && videojs.getPlayer?.(video.id);
            if (existingPlayer && existingPlayer.el?.() !== video && !existingPlayer.isDisposed?.()) {
                if (pipDeferredCleanup) {
                    video.id = `imagus-videojs-${++playerSeq}`;
                } else {
                    try {
                        existingPlayer.dispose();
                    } catch (error) {
                        console.warn("[BAIM video] Could not dispose stale player", error);
                    }
                }
            }

            const playerOptions = {
                autoplay: runtime.cfg.current.hz.autoplay ? "any" : false,
                muted: false,
                controls: runtime.cfg.current.hz.hideControlsDelay >= 0,
                experimentalSvgIcons: true,
                liveui: true,
                playbackRates: [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2],
                loop: shouldLoop(NaN),
                preload: "auto",
                inactivityTimeout: runtime.cfg.current.hz.hideControlsDelay,
                plugins: {},
                // volume slider orientation, set by the "Volume control orientation" option
                controlBar: {
                    volumePanel: {
                        inline: runtime.cfg.current.hz.mediaVolOrient === "horizontal"
                    }
                },
                html5: {
                    vhs: {
                        // VideoJs will select an optimal quality for the given dimensions
                        bandwidth: 100 * 1024 * 1024, // 100 Mbps
                        useDevicePixelRatio: true,
                        overrideNative: true,
                        enableLowInitialPlaylist: false,
                        useNetworkInformationApi: false,
                    },
                    nativeAudioTracks: false,
                    nativeVideoTracks: false,
                },
            };

            // videojs.log.level('all');
            videojs.log.history.disable();
            PVI.PLAYER = videojs(video, playerOptions, () => {
                if (PVI.VID !== video) return;
                PVI.VIDEOJS = PVI.VID.parentElement;
                PVI.VIDEOJS.classList.add("content");
                PVI.PLAYER = videojs.getPlayer(PVI.VID) || PVI.VIDEOJS.player;
                const player = PVI.PLAYER;
                PVI.setPlayerSize(400, 300);
                attachPipListeners(getVideoElement(), player);
                const qLevels = player.qualityLevels();
                const mqSelector = player.maxQualitySelector({
                    autoLabel: "Auto ",
                    disableAuto: true,
                    displayMode: 1,
                    defaultQuality: 0,
                    filterDuplicateHeights: false,
                    filterDuplicates: false,
                    showBitrates: true
                });

                const setSize = (width, height) => {
                    if (!player.isFullscreen() && width && height) {
                        PVI.setPlayerSize(width, height);
                    }
                };

                player.on("loadstart", () => {
                    flushPendingVolumeSave();
                    player._isAudio = false;
                    PVI.DIV?.classList.remove("audio");
                    delete mqSelector.selectedIndexPrevious;
                    applyVolumeSilently(player, configuredVolume());
                    player.playbackRate(configuredRate());
                    const initialLoop = shouldLoop(NaN);
                    player.loop(initialLoop);
                    syncToolbarButtonState("videoLoop", initialLoop);
                    syncToolbarButtonState("pip", isVideoInPip(getVideoElement()));
                    runtime.toolbar?.syncPipButton?.();
                    PVI.show(true);
                    player.muted(false);
                });

                player.on("loadedmetadata", e => {
                    // select original audio
                    for (let aud of player.audioTracks()?.tracks_ || []) {
                        if (aud?.id?.toLowerCase().includes("original")) {
                            aud.enabled = true;
                            break;
                        }
                    }

                    const loopEnabled = shouldLoop(player.duration());
                    player.loop(loopEnabled);
                    syncToolbarButtonState("videoLoop", loopEnabled);

                    const vid =
                        PVI.TRG?.IMGS_MEDIA?.nodeName === "VIDEO" ? PVI.TRG.IMGS_MEDIA :
                        PVI.TRG?.nodeName === "VIDEO" ? PVI.TRG : null;
                    if (vid) {
                        // pause the hovered video if it is not muted
                        if (!(vid.attributes?.muted || vid.muted || vid.volume === 0)) {
                            vid.pause();
                        }
                        const totalTime = vid.duration || 0;
                        let curTime = vid.currentTime || 0;
                        curTime = curTime < totalTime * 0.9 ? curTime : 0;
                        player.currentTime(curTime);
                    }

                    player._isAudio = player.videoHeight() === 0;
                    PVI.DIV?.classList.toggle("audio", player._isAudio);
                    PVI.content_onready(e);
                    PVI.updateCaption(e);
                    player.audioPosterMode(player._isAudio);
                    player.poster(!player._isAudio ? "" :
                        `data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMTAwIDc1IiB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjxyZWN0IHdpZHRoPSIxMDAiIGhlaWdodD0iNzUiIGZpbGw9IiNmZmYiLz48cGF0aCBkPSJtMjkuNzYgMThoMi41MTg2djAuODE1MDNjNi4zMDI1IDEuMzkzOCA3LjAyMjcgNC4zMzExIDMuMzY4OSA4LjkzNzggMC4zODY1My00LjU3OTEtMC4wODk1MS01LjU1OTUtMy4zNjg5LTUuNzcyMnYxMS41NzZhMS40NzI5IDEuNDI1MyAwIDAgMSAwIDAuMTg1MDZjMCAxLjUwNDEtMS42Mjc1IDIuOTk2My0zLjY0MTYgMy4zMzQ5cy0zLjYzNzUtMC42MTAyOS0zLjYzNzUtMi4xMTgzYzAtMi4wNTE0IDIuOTEzMi0zLjgzNSA0Ljc2MDUtMy4yMDV6bTM3LjE0OCAwaDIuNTE4NnYwLjgxNTAzYzYuMjk4NSAxLjM5MzggNy4wMTg2IDQuMzMxMSAzLjM2NDkgOC45Mzc4IDAuNDA2ODgtNC41NzkxLTAuMDg5NTEtNS41NTk1LTMuMzY0OS01Ljc3MjJ2MTEuNTc2IDAuMTg1MDZjMCAxLjUwNDEtMS42Mjc1IDIuOTk2My0zLjY2MTkgMy4zMzQ5LTIuMDM0NCAwLjMzODYxLTMuNjYxOS0wLjYxMDI5LTMuNjYxOS0yLjExODMgMC0yLjA1MTQgMi45MTMyLTMuODM1IDQuNzYwNS0zLjIwNXYtMTMuNzUzem0tMTMuMjE5IDI3LjAyNmE0LjU4MTQgNC40MzM1IDAgMCAxIDEuODMwOSAwLjAzMTV2LTEyLjQzOGwtMTMuNjAyIDMuNzc1OXEwIDcuMzQ3MSAwIDE0LjY4NmMwIDIuMjkxNS0yLjYxMjIgMy45NjEtNC43MDc2IDQuMzMxMS0yLjU5OTkgMC40MzMxMS00LjcxMTYtMC43ODc0Ny00LjcxMTYtMi43NTYyczIuMTIzOS0zLjg3NDQgNC43MDc2LTQuMzA3NWE1LjI4OTQgNS4xMTg2IDAgMCAxIDIuNjQwNiAwLjE2NTM3di0xNy43ODFsMTcuNzE1LTMuOTAxOXYyMC4wMzNjMC4xOTUzIDIuMTI2Mi0yLjAzNDQgMy43MzY2LTMuODg5NyA0LjA0NzYtMi4xNzI3IDAuMzYyMjQtMy45MzA0LTAuNjYxNDgtMy45MzA0LTIuMjg3NiAwLTEuNjI2MSAxLjc1NzctMy4yMzY1IDMuOTMwNC0zLjU5ODd6Ii8+PC9zdmc+`,
                    );
                    const controlsTimeout = player._isAudio ? 0 : runtime.cfg.current.hz.hideControlsDelay;
                    player.controls(player._isAudio || runtime.cfg.current.hz.hideControlsDelay >= 0);
                    player.options({
                        inactivityTimeout: controlsTimeout,
                    });
                    player.cache_.inactivityTimeout = controlsTimeout;
                    player.userActive(false);
                });

                player.on("volumechange", () => {
                    if (applyingInitialVolume || PVI.PLAYER !== player) return;
                    if (!runtime.cfg.current?.hz?.videoRememberVolume) return;
                    const vol = player.volume();
                    if (!Number.isFinite(vol)) return;
                    const pct = Math.round(Math.max(0, Math.min(1, vol)) * 100);
                    if (pct === lastVolumePct) return;
                    lastVolumePct = pct;
                    runtime.cfg.current.hz.mediaVolume = pct;
                    scheduleVolumeSave(pct);
                });

                player.on("error", PVI.content_onerror);

                qLevels.on("change", () => {
                    const idx = qLevels.selectedIndex;
                    const level = idx >= 0 ? qLevels[idx] : undefined;
                    if (level) setSize(level.width, level.height);
                });

                player.on("playing", () => {
                    player.controls(player._isAudio || runtime.cfg.current.hz.hideControlsDelay >= 0);
                    player.options({
                        inactivityTimeout: player._isAudio ? 0 : runtime.cfg.current.hz.hideControlsDelay,
                    });
                    player.userActive(true);
                });

                player.on("pause", () => {
                    flushPendingVolumeSave();
                    player.controls(true);
                });

                player.on("dispose", () => {
                    flushPendingVolumeSave();
                });

                player.on("resize", () => {
                    const vWidth = player.videoWidth();
                    const vHeight = player.videoHeight();
                    player.width(vWidth);
                    player.height(vHeight);
                    setSize(vWidth, vHeight);
                });
                player.on("fullscreenchange", () => {
                    if (mqSelector.selectedIndexPrevious === undefined) {
                        if (mqSelector.qualityLevels?.length && mqSelector.selectedIndex !== undefined) {
                            mqSelector.selectedIndexPrevious = mqSelector.selectedIndex;
                            mqSelector.options.disableAuto = false;
                            mqSelector.changeLevel(-1); // auto
                        }
                    } else {
                        const previous = mqSelector.selectedIndexPrevious;
                        delete mqSelector.selectedIndexPrevious;
                        if (mqSelector.qualityLevels?.length) {
                            mqSelector.changeLevel(previous);
                        }
                    }
                });
                player.on("timeupdate", PVI.updateCaption);

                applyVolumeSilently(player, configuredVolume());
                player.playbackRate(configuredRate());

                PVI.videojsLoading = false;
                PVI.onVideojsReady?.();
            });
        },

        setPlayerSize: function(width, height) {
            PVI.VIDEOJS.naturalWidth = width || PVI.PLAYER.videoWidth();
            PVI.VIDEOJS.naturalHeight = height || PVI.PLAYER.videoHeight();
            PVI.onWinResize();
        },

        parseExtensionItem(item) {
            if (typeof item?.[1] !== "string") return;
            const m = /<imagus-extension type="videojs" url="(.+)">.*<\/imagus-extension>(.*)/i.exec(item[1]);
            if (!m) return;
            let src = m[1].replace(/&amp;/g, "&").trim();
            if (src && !/^(?:https?:|blob:|data:|\/\/)/i.test(src)) {
                src = PVI.httpPrepend(src);
            }
            return [src, m[2], item[2]];
        },

        isVideo: function() {
            return PVI.CNT === PVI.VID || PVI.CNT === PVI.VIDEOJS;
        },

        isPipActive,
        togglePip,
        toggleVideoLoop,
    });

    Object.defineProperty(PVI, "isAudio", {
        get() {
            return !!(PVI.isVideo() && PVI.PLAYER?._isAudio);
        },
        enumerable: true,
        configurable: true,
    });

    if (BAIM.actions?.register) {
        BAIM.actions.register("videoSpeedUp", () => changeSpeed(SPEED_STEP));
        BAIM.actions.register("videoSpeedDown", () => changeSpeed(-SPEED_STEP));
        BAIM.actions.register("videoSpeedReset", () => resetSpeed());
        BAIM.actions.register("videoLoop", () => PVI.toggleVideoLoop());
        BAIM.actions.register("pip", () => PVI.togglePip());
    }
})();
