"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;

    const VIDEO_FRAME_ENABLED = true;
    const WORKER_PROBE_MS = 300;
    const FRAME_READY_MS = 3000;
    // Reserve 50 ms for timer dispatch and painting the five-second hover error.
    const METADATA_MS = 4950;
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
    let workerProbe;
    let stream;
    let pipFrame;
    let hoverLoad;
    const inlineStreams = new WeakMap();

    function sourceType(src) {
        if (/(?:^|[/?#])[^?#]*\.m3u8(?:$|[?#])/i.test(src) || /#m3u8$/i.test(src)) return "application/x-mpegURL";
        if (/(?:^|[/?#])[^?#]*\.mpd(?:$|[?#])/i.test(src) || /#mpd$/i.test(src)) return "application/dash+xml";
        if (/(#mp4|\.(f4v|mka|mp4)(?:$|[?#]))/i.test(src)) return "video/mp4";
        if (/(#mp3|\.(wav)(?:$|[?#]))/i.test(src)) return "audio/mp3";
        return undefined;
    }

    function workersAllowed() {
        return workerProbe ??= new Promise(resolve => {
            let worker, source, timer;
            const onViolation = event => {
                if (event.isTrusted && ["worker-src", "script-src"].includes(event.effectiveDirective) &&
                    (event.blockedURI === source || event.blockedURI === "blob")) finish(false);
            };
            function finish(allowed) {
                clearTimeout(timer);
                doc.removeEventListener("securitypolicyviolation", onViolation, true);
                worker?.terminate();
                if (source) URL.revokeObjectURL(source);
                resolve(allowed);
            }
            try {
                source = URL.createObjectURL(new Blob(["postMessage(1)"], { type: "text/javascript" }));
                doc.addEventListener("securitypolicyviolation", onViolation, true);
                worker = new Worker(source);
                worker.addEventListener("message", event => finish(event.data === 1), { once: true });
                worker.addEventListener("error", event => {
                    event.preventDefault();
                    finish(false);
                }, { once: true });
                timer = setTimeout(() => finish(false), WORKER_PROBE_MS);
            } catch {
                finish(false);
            }
        });
    }

    function isExtensionSource(src) {
        if (typeof src !== "string") return false;
        const album = PVI.TRG?.IMGS_album && PVI.stack[PVI.TRG.IMGS_album];
        const item = album?.[album[0]];
        return /#video$/i.test(src) || (item?.videojs && item[0] === src) ||
            PVI.parseExtensionItem(PVI.TRG?.IMGS_ext_data)?.[0] === src;
    }

    function isCurrentStream(request) {
        return stream === request && request.target === PVI.TRG && request.root === PVI.ROOT && PVI.fireHide;
    }

    function beginVideoHover() {
        if (stream && stream.target !== PVI.TRG) endStream();
        const delay = Math.max(0, Number(runtime.cfg.current.hz.delay) || 0);
        hoverLoad = { target: PVI.TRG, started: performance.now() - delay };
    }

    function beginStream(src, type, hoverStarted) {
        const request = { src, type, target: PVI.TRG, root: PVI.ROOT };
        stream = request;
        const remaining = METADATA_MS - (performance.now() - hoverStarted);
        request.metadataTimer = runtime.lifecycle.timeout(() => failStream(request, "no_metadata"), Math.max(0, remaining));
        return request;
    }

    function closeFrame(frame) {
        if (frame.closed) return;
        frame.closed = true;
        runtime.lifecycle.cancelTimer(frame.readyTimer);
        frame.port.disconnect();
        runtime.show.detachPlayerFrame(frame);
        frame.element.remove();
        if (pipFrame === frame) pipFrame = null;
        frame.onClose?.();
    }

    function endStream() {
        hoverLoad = null;
        const request = stream;
        stream = null;
        if (!request) return;
        runtime.lifecycle.cancelTimer(request.metadataTimer);
        request.error?.remove();
        if (request.error && request.root === PVI.ROOT) PVI.LDR.classList.remove("video-error");
        if (request.frame) flushPendingVolumeSave();
        if (request.frame?.pip) runtime.show.detachPlayerFrame(request.frame);
        else if (request.frame) closeFrame(request.frame);
    }

    function failStream(request, reason) {
        if (!isCurrentStream(request) || request.failed) return;
        request.failed = true;
        runtime.lifecycle.cancelTimer(request.metadataTimer);
        PVI.onVideojsReady = null;
        if (request.frame) closeFrame(request.frame);
        else if (request.inlinePlayer && !isVideoInPip()) request.inlinePlayer.pause();
        console.warn("[BAIM video]", reason);
        const text = runtime.i18n._("VIDEO_BLOCKED_BY_SITE");
        request.error = runtime.show.videoError(text);
        PVI.showMsg(text);
    }

    function failedStreamSource() {
        return stream?.failed && isCurrentStream(stream) ? stream.src : null;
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
        if (pipFrame && pipFrame.element.getRootNode() === PVI.ROOT?.shadowRoot) return true;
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
        recordVolumeBaseline(player.volume());
    }

    function recordVolumeBaseline(volume) {
        const pct = Math.round(Math.max(0, Math.min(1, volume)) * 100);
        lastVolumePct = pct;
        if (pendingVolumePct === null) {
            lastPersistedVolumePct = pct;
        }
    }

    function rememberVolume(player) {
        if (applyingInitialVolume || PVI.PLAYER !== player || !runtime.cfg.current?.hz?.videoRememberVolume) return;
        const volume = player.volume();
        if (!Number.isFinite(volume)) return;
        const pct = Math.round(Math.max(0, Math.min(1, volume)) * 100);
        if (pct === lastVolumePct) return;
        lastVolumePct = pct;
        runtime.cfg.current.hz.mediaVolume = pct;
        scheduleVolumeSave(pct);
    }

    function hoveredVideo() {
        const target = PVI.TRG;
        if (target?.IMGS_MEDIA?.nodeName === "VIDEO") return target.IMGS_MEDIA;
        if (target?.nodeName === "VIDEO") return target;
        return null;
    }

    function resumeTime(video) {
        return video && video.currentTime < video.duration * 0.9 ? video.currentTime : 0;
    }

    function pauseHoveredVideo(video) {
        if (video && !video.defaultMuted && !video.muted && video.volume !== 0) video.pause();
    }

    function createFramePlayer(frame) {
        const setting = (key, op = key, field = key) => value => {
            if (value === undefined) return frame[key];
            if (frame.send(op, { [field]: value })) frame[key] = value;
        };
        const player = {
            el: () => frame.element,
            src: () => frame.src,
            duration: () => frame.duration,
            videoWidth: () => frame.width,
            videoHeight: () => frame.height,
            paused: () => frame.paused,
            play: () => { if (frame.send("play")) frame.paused = false; },
            pause: () => { if (frame.send("pause")) frame.paused = true; },
            currentTime: setting("currentTime", "seek", "time"),
            volume: setting("volume"),
            muted: setting("muted", "volume"),
            playbackRate: setting("rate"),
            loop: setting("loop"),
            controls: setting("controls", "controls", "value"),
            userActive(active) {
                if (active && frame.controls) frame.send("controls", { value: true });
            },
            options({ inactivityTimeout }) {
                if (inactivityTimeout === 0) player.userActive(true);
            },
            dispose: () => closeFrame(frame),
        };
        return player;
    }

    function showFrameMetadata(request, frame) {
        runtime.lifecycle.cancelTimer(request.metadataTimer);
        request.loaded = true;
        frame.player._isAudio = frame.height === 0;
        if (frame.player._isAudio) frame.player.controls(true);
        const loop = shouldLoop(frame.duration);
        frame.player.loop(loop);
        syncToolbarButtonState("videoLoop", loop);
        syncToolbarButtonState("pip", frame.pip);
        PVI.DIV.classList.toggle("audio", frame.player._isAudio);
        PVI.content_onready();
        PVI.updateCaption({ type: "loadedmetadata" });
        runtime.toolbar?.syncPipButton?.();
    }

    function forwardFrameInput(frame, message) {
        if (!PVI.fullZm) return;
        const event = {
            ...message,
            fromFrame: true,
            target: frame.element,
            timeStamp: performance.now(),
            preventDefault() {},
            stopPropagation() {},
            stopImmediatePropagation() {},
        };
        if (message.ev === "wheel") {
            const rect = frame.element.getBoundingClientRect();
            event.clientX += rect.left;
            event.clientY += rect.top;
            PVI.onWheel(event, message.control ?? "");
        } else if (message.type === "keydown") PVI.key_action(event);
        else if (message.type === "keyup") {
            if (PVI.keyup_freeze_on) PVI.keyup_freeze(event);
            PVI.keyup_pause(event);
        }
    }

    function onFrameMessage(frame, message) {
        if (frame.closed) return;
        const active = stream?.frame === frame && isCurrentStream(stream);
        if (typeof message.pip === "boolean" && frame.pip !== message.pip) {
            frame.pip = message.pip;
            if (frame.pip) pipFrame = frame;
            else if (pipFrame === frame) pipFrame = null;
            if (active) {
                PVI.DIV.classList.toggle("pip-active", frame.pip);
                syncToolbarButtonState("pip", frame.pip);
            } else if (!frame.pip) {
                closeFrame(frame);
                return;
            }
        }
        if (!active) return;

        for (const key of ["currentTime", "duration", "paused", "rate", "volume", "muted", "width", "height"]) {
            if (Object.hasOwn(message, key)) frame[key] = message[key];
        }
        switch (message.ev) {
            case "ready":
                runtime.lifecycle.cancelTimer(frame.readyTimer);
                frame.player.controls(frame.controls);
                if (runtime.cfg.current.hz.autoplay) frame.player.play();
                break;
            case "loadedmetadata":
                pauseHoveredVideo(hoveredVideo());
                showFrameMetadata(stream, frame);
                break;
            case "timeupdate":
                PVI.updateCaption({ type: "timeupdate" });
                break;
            case "volumechange":
                rememberVolume(frame.player);
                break;
            case "error":
                if (message.op === "pip") PVI.showMsg(runtime.i18n._("VIDEO_PIP_FAILED"));
                else if (!message.op || ["init", "load", "play"].includes(message.op)) {
                    failStream(stream, `vhs_error:${message.code ?? "unknown"}`);
                }
                break;
            case "key":
            case "wheel":
                forwardFrameInput(frame, message);
                break;
        }
    }

    async function openPlayerFrame(request) {
        if (!isCurrentStream(request) || request.failed) return;
        if (pipFrame?.source === request.src && pipFrame.element.getRootNode() === request.root.shadowRoot) {
            request.frame = pipFrame;
            runtime.show.attachPlayerFrame(pipFrame);
            showFrameMetadata(request, pipFrame);
            return;
        }

        const src = request.src.split("#")[0];
        const volume = configuredVolume();
        const rate = configuredRate();
        const loop = shouldLoop(NaN);
        const startTime = resumeTime(hoveredVideo());
        const { token } = await runtime.messaging.send({
            cmd: BAIM.lib.msg.PLAYER_OPEN, src, type: request.type, volume, muted: false, rate, loop, startTime,
        });
        if (!isCurrentStream(request) || request.failed) return;
        if (!token) {
            failStream(request, "frame_timeout");
            return;
        }

        const element = doc.createElement("iframe");
        element.classList.add("content", "imagus-player-frame");
        element.title = browser.i18n.getMessage("APP_NAME");
        element.IMGS_ = element.IMGS_c = true;
        element.IMGS_src = request.src;
        element.setAttribute("allow", "autoplay; fullscreen; picture-in-picture");
        element.src = browser.runtime.getURL("player/player.html") + "#" + token;
        element.addEventListener("error", event => {
            if (event.isTrusted) failStream(request, "frame_timeout");
        }, { once: true });
        PVI.DIV.appendChild(element);
        let port;
        try {
            port = browser.runtime.connect({ name: "player-host:" + token });
        } catch {
            element.remove();
            failStream(request, "frame_timeout");
            return;
        }
        const frame = {
            source: request.src, src, element, port, volume, rate, loop, muted: false,
            currentTime: startTime, duration: 0, width: 0, height: 0, pip: false, paused: true,
            controls: runtime.cfg.current.hz.hideControlsDelay >= 0,
            send(op, values) {
                if (frame.closed) return false;
                try {
                    port.postMessage({ op, ...values });
                    return true;
                } catch {
                    if (stream?.frame === frame) failStream(stream, "frame_timeout");
                    return false;
                }
            },
        };
        frame.player = createFramePlayer(frame);
        request.frame = frame;
        recordVolumeBaseline(volume);
        runtime.show.attachPlayerFrame(frame);
        frame.readyTimer = runtime.lifecycle.timeout(() => failStream(request, "frame_timeout"), FRAME_READY_MS);
        port.onMessage.addListener(message => onFrameMessage(frame, message));
        port.onDisconnect.addListener(() => {
            if (frame.closed) return;
            if (stream?.frame === frame) failStream(stream, "frame_timeout");
            closeFrame(frame);
        });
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
        const root = PVI.ROOT;
        if (pipFrame && pipFrame.element.getRootNode() === root?.shadowRoot) {
            const inlinePlayer = PVI.PLAYER;
            pipFrame.onClose = () => {
                try {
                    inlinePlayer?.dispose();
                } catch (error) {
                    console.warn("[BAIM video] Deferred player disposal failed", error);
                } finally {
                    root.remove();
                }
            };
            return true;
        }
        if (!isPipActive()) return false;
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
        if (stream?.frame?.player === PVI.PLAYER) return stream.frame.send("pip");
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
        isExtensionSource,
        sourceType,
        configuredVolume,
        configuredRate,
        shouldLoop,
        isPipSupported,
        isPipActive,
        isInlinePipActive: isVideoInPip,
        deferDisposeIfPip,
        flushPendingVolumeSave,
        beginVideoHover,
        endStream,
        failedStreamSource,
    });

    Object.assign(PVI, {
        openVideojs: async function(src) {
            if (!PVI.VID) return;
            if (stream?.src === src && isCurrentStream(stream) && !stream.failed) {
                if (stream.loaded) PVI.content_onready();
                return;
            }
            const hoverStarted = hoverLoad && hoverLoad.target === PVI.TRG ? hoverLoad.started : performance.now();
            endStream();
            PVI.onVideojsReady = null;
            const type = sourceType(src);
            const streaming = type === "application/x-mpegURL" || type === "application/dash+xml";
            let request;
            if (streaming || isExtensionSource(src)) {
                request = beginStream(src, type, hoverStarted);
                if (!PVI.LDR.classList.contains("show")) PVI.show("load");
                const allowed = await workersAllowed();
                if (!isCurrentStream(request) || request.failed) return;
                if (!allowed) {
                    if (!VIDEO_FRAME_ENABLED) failStream(request, "csp_worker");
                    else if (PVI.videojsLoading) {
                        PVI.onVideojsReady = () => {
                            PVI.onVideojsReady = null;
                            openPlayerFrame(request);
                        };
                    } else await openPlayerFrame(request);
                    return;
                }
            }
            // if called multiple times while Videojs still loading then only the newest `src` will be opened
            PVI.onVideojsReady = () => {
                PVI.onVideojsReady = null;
                if (request && (!isCurrentStream(request) || request.failed)) return;
                PVI.CNT = PVI.VIDEOJS;
                if (isVideoInPip() && PVI.VIDEOJS.IMGS_src === src) {
                    runtime.lifecycle.cancelTimer(request?.metadataTimer);
                    PVI.show(true);
                    return;
                }
                PVI.VIDEOJS.IMGS_src = src;
                const cleanSrc = src.split("#")[0];
                if (request) request.inlinePlayer = PVI.PLAYER;
                inlineStreams.set(PVI.PLAYER, request);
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
                    if (stream && isCurrentStream(stream)) failStream(stream, "vhs_error:init");
                    else PVI.showMsg(runtime.i18n._("VIDEO_LOAD_ERROR"));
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
                    const request = inlineStreams.get(player);
                    if (request && (!isCurrentStream(request) || request.failed)) return;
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
                    if (!request) PVI.show(true);
                    player.muted(false);
                });

                player.on("loadedmetadata", e => {
                    const request = inlineStreams.get(player);
                    if (request) {
                        if (!isCurrentStream(request) || request.failed) return;
                        runtime.lifecycle.cancelTimer(request.metadataTimer);
                        request.loaded = true;
                    }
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

                    const vid = hoveredVideo();
                    if (vid) {
                        pauseHoveredVideo(vid);
                        player.currentTime(resumeTime(vid));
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

                player.on("volumechange", () => rememberVolume(player));

                player.on("error", e => {
                    const request = inlineStreams.get(player);
                    if (request) failStream(request, `vhs_error:${player.error()?.code ?? "unknown"}`);
                    else PVI.content_onerror.call(player, e);
                });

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
            if (src && !BAIM.lib.url.isVideoUrl(src)) src = src.split("#")[0] + "#video";
            const parsed = [src, m[2], item[2]];
            parsed.videojs = true;
            return parsed;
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
