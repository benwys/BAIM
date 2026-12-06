"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;

    runtime.video.isVideoUrl = BAIM.lib.url.isVideoUrl;

    Object.assign(PVI, {
        openVideojs: async function(src) {
            if (!PVI.VID) return;
            // if called multiple times while Videojs still loading then only the newest `src` will be opened
            PVI.onVideojsReady = () => {
                PVI.onVideojsReady = null;
                PVI.CNT = PVI.VIDEOJS;
                PVI.VIDEOJS.IMGS_src = src;
                PVI.PLAYER.src({
                    src: src.split('#')[0],
                    type: /(#mp4|\.(f4v|mka|mp4)($|\?))/i.test(src) ? 'video/mp4' :
                        /(#mp3|\.(wav))$/i.test(src) ? 'audio/mp3' :
                        undefined
                });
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
                    PVI.showMsg(error.message);
                }
                return;
            }
            if (PVI.VID !== video) return;
            const playerOptions = {
                autoplay: runtime.cfg.current.hz.autoplay ? "any" : false,
                muted: false,
                controls: runtime.cfg.current.hz.hideControlsDelay >= 0,
                experimentalSvgIcons: true,
                liveui: true,
                playbackRates: [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2],
                loop: runtime.cfg.current.hz.mediaLoop === "always" || runtime.cfg.current.hz.mediaLoop === "default",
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
                PVI.setPlayerSize(400, 300);
                const qLevels = PVI.PLAYER.qualityLevels();
                const mqSelector = PVI.PLAYER.maxQualitySelector({
                    autoLabel: "Auto ",
                    disableAuto: true,
                    displayMode: 1,
                    defaultQuality: 0,
                    filterDuplicateHeights: false,
                    filterDuplicates: false,
                    showBitrates: true
                });

                const setSize = (width, height) => {
                    if (!PVI.PLAYER.isFullscreen() && width && height) {
                        PVI.setPlayerSize(width, height);
                    }
                }

                PVI.PLAYER.on("loadstart", () => {
                    PVI.PLAYER._isAudio = false;
                    delete mqSelector.selectedIndexPrevious;
                    PVI.show(true);
                    PVI.PLAYER.muted(false);
                });

                PVI.PLAYER.on("loadedmetadata", e => {
                    // select original audio
                    for (let aud of PVI.PLAYER.audioTracks()?.tracks_ || []) {
                        if (aud?.id?.toLowerCase().includes("original")) {
                            aud.enabled = true;
                            break;
                        }
                    }

                    if (runtime.cfg.current.hz.mediaLoop === "default") {
                        PVI.PLAYER.loop(PVI.PLAYER.duration() < 60);
                    }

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
                        PVI.PLAYER.currentTime(curTime);
                    }

                    PVI.PLAYER._isAudio = PVI.PLAYER.videoHeight() === 0;
                    PVI.content_onready(e);
                    PVI.updateCaption(e);
                    PVI.PLAYER.audioPosterMode(PVI.PLAYER._isAudio);
                    PVI.PLAYER.poster(!PVI.PLAYER._isAudio ? "" :
                        `data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMTAwIDc1IiB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjxyZWN0IHdpZHRoPSIxMDAiIGhlaWdodD0iNzUiIGZpbGw9IiNmZmYiLz48cGF0aCBkPSJtMjkuNzYgMThoMi41MTg2djAuODE1MDNjNi4zMDI1IDEuMzkzOCA3LjAyMjcgNC4zMzExIDMuMzY4OSA4LjkzNzggMC4zODY1My00LjU3OTEtMC4wODk1MS01LjU1OTUtMy4zNjg5LTUuNzcyMnYxMS41NzZhMS40NzI5IDEuNDI1MyAwIDAgMSAwIDAuMTg1MDZjMCAxLjUwNDEtMS42Mjc1IDIuOTk2My0zLjY0MTYgMy4zMzQ5cy0zLjYzNzUtMC42MTAyOS0zLjYzNzUtMi4xMTgzYzAtMi4wNTE0IDIuOTEzMi0zLjgzNSA0Ljc2MDUtMy4yMDV6bTM3LjE0OCAwaDIuNTE4NnYwLjgxNTAzYzYuMjk4NSAxLjM5MzggNy4wMTg2IDQuMzMxMSAzLjM2NDkgOC45Mzc4IDAuNDA2ODgtNC41NzkxLTAuMDg5NTEtNS41NTk1LTMuMzY0OS01Ljc3MjJ2MTEuNTc2IDAuMTg1MDZjMCAxLjUwNDEtMS42Mjc1IDIuOTk2My0zLjY2MTkgMy4zMzQ5LTIuMDM0NCAwLjMzODYxLTMuNjYxOS0wLjYxMDI5LTMuNjYxOS0yLjExODMgMC0yLjA1MTQgMi45MTMyLTMuODM1IDQuNzYwNS0zLjIwNXYtMTMuNzUzem0tMTMuMjE5IDI3LjAyNmE0LjU4MTQgNC40MzM1IDAgMCAxIDEuODMwOSAwLjAzMTV2LTEyLjQzOGwtMTMuNjAyIDMuNzc1OXEwIDcuMzQ3MSAwIDE0LjY4NmMwIDIuMjkxNS0yLjYxMjIgMy45NjEtNC43MDc2IDQuMzMxMS0yLjU5OTkgMC40MzMxMS00LjcxMTYtMC43ODc0Ny00LjcxMTYtMi43NTYyczIuMTIzOS0zLjg3NDQgNC43MDc2LTQuMzA3NWE1LjI4OTQgNS4xMTg2IDAgMCAxIDIuNjQwNiAwLjE2NTM3di0xNy43ODFsMTcuNzE1LTMuOTAxOXYyMC4wMzNjMC4xOTUzIDIuMTI2Mi0yLjAzNDQgMy43MzY2LTMuODg5NyA0LjA0NzYtMi4xNzI3IDAuMzYyMjQtMy45MzA0LTAuNjYxNDgtMy45MzA0LTIuMjg3NiAwLTEuNjI2MSAxLjc1NzctMy4yMzY1IDMuOTMwNC0zLjU5ODd6Ii8+PC9zdmc+`,
                    );
                    const controlsTimeout = PVI.PLAYER._isAudio ? 0 : runtime.cfg.current.hz.hideControlsDelay;
                    PVI.PLAYER.controls(PVI.PLAYER._isAudio || runtime.cfg.current.hz.hideControlsDelay >= 0);
                    PVI.PLAYER.options({
                        inactivityTimeout: controlsTimeout,
                    });
                    PVI.PLAYER.cache_.inactivityTimeout = controlsTimeout;
                    PVI.PLAYER.userActive(false);
                });

                PVI.PLAYER.on("error", PVI.content_onerror);

                qLevels.on("change", () => {
                    const idx = qLevels.selectedIndex;
                    const level = idx >= 0 ? qLevels[idx] : undefined;
                    if (level) setSize(level.width, level.height);
                });

                PVI.PLAYER.on("playing", () => {
                    PVI.PLAYER.controls(PVI.PLAYER._isAudio || runtime.cfg.current.hz.hideControlsDelay >= 0);
                    PVI.PLAYER.options({
                        inactivityTimeout: PVI.PLAYER._isAudio ? 0 : runtime.cfg.current.hz.hideControlsDelay,
                    });
                    PVI.PLAYER.userActive(true);
                });

                PVI.PLAYER.on("pause", () => {
                    PVI.PLAYER.controls(true);
                });

                PVI.PLAYER.on("resize", () => {
                    const vWidth = PVI.PLAYER.videoWidth();
                    const vHeight = PVI.PLAYER.videoHeight();
                    PVI.PLAYER.width(vWidth);
                    PVI.PLAYER.height(vHeight);
                    setSize(vWidth, vHeight);
                });
                PVI.PLAYER.on("fullscreenchange", () => {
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
                PVI.PLAYER.on("timeupdate", PVI.updateCaption);

                PVI.PLAYER.volume(runtime.cfg.current.hz.mediaVolume / 100);

                PVI.videojsLoading = false;
                PVI.onVideojsReady?.();
            });
        },

        setPlayerSize: function(width, height) {
            PVI.VIDEOJS.naturalWidth = width || PVI.PLAYER.videoWidth();
            PVI.VIDEOJS.naturalHeight = height ||  PVI.PLAYER.videoHeight();
            PVI.onWinResize();
        },

        parseExtensionItem(item) {
            if (typeof item?.[1] !== "string") return;
            const m = /<imagus-extension type="videojs" url="(.+)">.*<\/imagus-extension>(.*)/i.exec(item[1]);
            if (m) return [m[1], m[2], item[2]];
        },

        isVideo: function() {
            return PVI.CNT === PVI.VID || PVI.CNT === PVI.VIDEOJS;
        },
    });

    Object.defineProperty(PVI, "isAudio", {
        get() {
            return !!(PVI.isVideo() && PVI.PLAYER?._isAudio);
        },
        enumerable: true,
        configurable: true,
    });
})();
