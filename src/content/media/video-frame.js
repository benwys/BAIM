"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { doc } = runtime.state;
    const video = runtime.video;

    const FRAME_READY_MS = 3000;
    const CAPTURE_MS = 5000;
    let pipFrame;
    let captureId = 0;

    function pictureInPictureFrame(root) {
        return pipFrame && pipFrame.element.getRootNode() === root?.shadowRoot ? pipFrame : null;
    }

    function finishCapture(frame, pending, error, image) {
        if (frame.capture !== pending) return;
        frame.capture = null;
        clearTimeout(pending.timer);
        if (error) pending.reject(error);
        else pending.resolve(image);
    }

    function captureFrame(frame) {
        if (frame.capture) return frame.capture.promise;
        const pending = { ...Promise.withResolvers(), id: ++captureId };
        frame.capture = pending;
        // Picture-in-picture can keep the frame alive across a content reinit.
        pending.timer = setTimeout(() => {
            finishCapture(frame, pending, new Error("Video frame capture timed out"));
        }, CAPTURE_MS);
        if (!frame.send("capture", { id: pending.id })) {
            finishCapture(frame, pending, new Error("Video frame is disconnected"));
        }
        return pending.promise;
    }

    function receiveCapture(frame, message) {
        const pending = frame.capture;
        if (!pending || pending.id !== message.id) return;
        const { blob, width, height } = message;
        if (message.ev === "capture" && blob?.type === "image/png" && blob.size && width > 0 && height > 0) {
            finishCapture(frame, pending, null, { blob, width, height });
        } else {
            finishCapture(frame, pending, new Error(`Video frame capture failed: ${message.code ?? "invalid_result"}`));
        }
    }

    function closeFrame(frame) {
        if (frame.closed) return;
        frame.closed = true;
        if (frame.capture) finishCapture(frame, frame.capture, new Error("Video frame closed during capture"));
        runtime.lifecycle.cancelTimer(frame.readyTimer);
        frame.port.disconnect();
        runtime.show.detachPlayerFrame(frame);
        frame.element.remove();
        if (pipFrame === frame) pipFrame = null;
        frame.onClose?.();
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
            controls(value) {
                if (value === undefined) return frame.controls;
                if (frame.send("controls", { value, pinned: frame.pinned })) frame.controls = value;
            },
            userActive(active) {
                if (active && frame.controls) player.controls(true);
            },
            options({ inactivityTimeout }) {
                // Hold-to-speed pins the bar until keyup restores the configured delay.
                frame.pinned = inactivityTimeout === 0;
            },
            dispose: () => closeFrame(frame),
        };
        return player;
    }

    function showFrameMetadata(request, frame) {
        runtime.lifecycle.cancelTimer(request.metadataTimer);
        request.loaded = true;
        frame.player._isAudio = frame.height === 0;
        const loop = video.shouldLoop(frame.duration);
        frame.player.loop(loop);
        video.syncToolbarButtonState("videoLoop", loop);
        video.syncToolbarButtonState("pip", frame.pip);
        PVI.DIV.classList.toggle("audio", frame.player._isAudio);
        PVI.content_onready();
        PVI.updateCaption({ type: "loadedmetadata" });
        runtime.toolbar?.syncPipButton?.();
    }

    function forwardFrameInput(frame, message) {
        if (!PVI.fullZm) return;
        const event = {
            ...message,
            isTrusted: true,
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
        if (message.ev === "capture" || (message.ev === "error" && message.op === "capture")) {
            receiveCapture(frame, message);
            return;
        }
        const request = video.streamForFrame(frame);
        const active = request && video.isCurrentStream(request);
        if (typeof message.pip === "boolean" && frame.pip !== message.pip) {
            frame.pip = message.pip;
            if (frame.pip) pipFrame = frame;
            else if (pipFrame === frame) pipFrame = null;
            if (active) {
                PVI.DIV.classList.toggle("pip-active", frame.pip);
                video.syncToolbarButtonState("pip", frame.pip);
            } else if (!frame.pip) {
                closeFrame(frame);
                return;
            }
        }
        if (!active) return;

        for (const key of ["currentTime", "duration", "paused", "rate", "volume", "muted", "width", "height", "controls"]) {
            if (Object.hasOwn(message, key)) frame[key] = message[key];
        }
        switch (message.ev) {
            case "ready":
                runtime.lifecycle.cancelTimer(frame.readyTimer);
                if (runtime.cfg.current.hz.autoplay) frame.player.play();
                break;
            case "loadedmetadata":
                video.pauseHoveredVideo(video.hoveredVideo());
                showFrameMetadata(request, frame);
                break;
            case "timeupdate":
                PVI.updateCaption({ type: "timeupdate" });
                break;
            case "speedselected":
                video.speedSelected(frame.player, message.rate);
                break;
            case "volumechange":
                video.rememberVolume(frame.player);
                break;
            case "error":
                if (message.op === "pip") PVI.showMsg(runtime.i18n._("VIDEO_PIP_FAILED"));
                else if (!message.op || ["init", "load", "play"].includes(message.op)) {
                    video.failStream(request, `vhs_error:${message.code ?? "unknown"}`);
                }
                break;
            case "key":
            case "wheel":
                forwardFrameInput(frame, message);
                break;
        }
    }

    async function openPlayerFrame(request) {
        if (!video.isCurrentStream(request) || request.failed) return;
        if (pipFrame?.source === request.src && pipFrame.element.getRootNode() === request.root.shadowRoot) {
            request.frame = pipFrame;
            runtime.show.attachPlayerFrame(pipFrame);
            showFrameMetadata(request, pipFrame);
            return;
        }

        const src = request.src.split("#")[0];
        const volume = video.configuredVolume();
        const rate = video.configuredRate();
        const loop = video.shouldLoop(NaN);
        const startTime = video.resumeTime(video.hoveredVideo());
        const { token } = await runtime.messaging.send({
            cmd: BAIM.lib.msg.PLAYER_OPEN, src, type: request.type, volume, muted: false, rate, loop, startTime,
        });
        if (!video.isCurrentStream(request) || request.failed) return;
        if (!token) {
            video.failStream(request, "frame_timeout");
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
            if (event.isTrusted) video.failStream(request, "frame_timeout");
        }, { once: true });
        PVI.DIV.appendChild(element);
        let port;
        try {
            port = browser.runtime.connect({ name: "player-host:" + token });
        } catch {
            element.remove();
            video.failStream(request, "frame_timeout");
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
                    const activeRequest = video.streamForFrame(frame);
                    if (activeRequest) video.failStream(activeRequest, "frame_timeout");
                    return false;
                }
            },
        };
        frame.player = createFramePlayer(frame);
        request.frame = frame;
        video.recordVolumeBaseline(volume);
        runtime.show.attachPlayerFrame(frame);
        frame.readyTimer = runtime.lifecycle.timeout(() => video.failStream(request, "frame_timeout"), FRAME_READY_MS);
        port.onMessage.addListener(message => onFrameMessage(frame, message));
        port.onDisconnect.addListener(() => {
            if (frame.closed) return;
            const activeRequest = video.streamForFrame(frame);
            if (activeRequest) video.failStream(activeRequest, "frame_timeout");
            closeFrame(frame);
        });
    }

    runtime.video.frame = {
        open: openPlayerFrame,
        close: closeFrame,
        capture: captureFrame,
        pictureInPictureFrame,
    };
})();
