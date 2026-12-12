"use strict";

(() => {
    const lang = browser.i18n?.getUILanguage?.();
    if (lang) document.documentElement.lang = lang;
    const dir = browser.i18n?.getMessage?.("@@bidi_dir");
    document.documentElement.dir = dir === "rtl" ? "rtl" : "ltr";

    const token = location.hash.slice(1);
    if (!/^[a-f0-9]{32}$/.test(token)) return;

    const MAX_CAPTURE_PIXELS = 100_000_000;
    const MAX_CAPTURE_BYTES = 50 * 1024 * 1024;

    const port = browser.runtime.connect({ name: "player:" + token });
    const listeners = new AbortController();
    const { signal } = listeners;
    let player;
    let closed = false;
    let lastTimeUpdate = -Infinity;
    let updateTimer;
    let startTime;
    let playAttempt = 0;
    let hideControlsDelay;
    let audio = false;
    let pinned = false;

    function dispose() {
        if (closed) return;
        closed = true;
        listeners.abort();
        clearTimeout(updateTimer);
        port.disconnect();
        player?.dispose();
    }

    function send(ev, fields = {}) {
        if (closed) return;
        try {
            port.postMessage({ ev, ...fields });
        } catch {
            dispose();
        }
    }

    function playbackState() {
        return {
            currentTime: player.currentTime(),
            duration: player.duration(),
            paused: player.paused(),
            controls: player.controls(),
            rate: player.playbackRate(),
            pip: player.isInPictureInPicture(),
        };
    }

    function reportTime() {
        if (closed) return;
        const now = performance.now();
        const wait = 250 - (now - lastTimeUpdate);
        if (wait > 0) {
            updateTimer ??= setTimeout(() => {
                updateTimer = undefined;
                reportTime();
            }, Math.ceil(wait));
            return;
        }

        clearTimeout(updateTimer);
        updateTimer = undefined;
        lastTimeUpdate = now;
        send("timeupdate", playbackState());
    }

    function setControls(value) {
        const timeout = audio || pinned ? 0 : hideControlsDelay;
        player.controls(value);
        // Video.js restores this cached timeout on mouseleave from the control bar.
        player.cache_.inactivityTimeout = timeout;
        player.options({ inactivityTimeout: player.controlBar.el().matches(":hover") ? 0 : timeout });
        if (value) {
            player.userActive(true);
            player.reportUserActivity();
        }
    }

    function initialize(settings) {
        startTime = settings.startTime;
        hideControlsDelay = Number.isFinite(settings.hideControlsDelay) ? settings.hideControlsDelay : 2000;
        videojs.log.history.disable();
        player = videojs(document.getElementById("video"), {
            controls: hideControlsDelay >= 0,
            inactivityTimeout: hideControlsDelay,
            controlBar: {
                volumePanel: { inline: settings.mediaVolOrient !== "vertical" },
            },
            experimentalSvgIcons: true,
            liveui: true,
            playbackRates: [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2],
            preload: "auto",
            html5: {
                vhs: {
                    bandwidth: 100 * 1024 * 1024,
                    useDevicePixelRatio: true,
                    limitRenditionByPlayerDimensions: false,
                    overrideNative: true,
                    enableLowInitialPlaylist: false,
                    useNetworkInformationApi: false,
                },
                nativeAudioTracks: false,
                nativeVideoTracks: false,
            },
        });

        player.baimMediaControls(rate => send("speedselected", { rate }));
        player.one("loadedmetadata", () => {
            audio = player.videoHeight() === 0;
            if (audio) setControls(true);
            if (startTime > 0) player.currentTime(startTime);
            send("loadedmetadata", {
                ...playbackState(),
                width: player.videoWidth(),
                height: player.videoHeight(),
            });
        });
        player.on("playing", () => {
            setControls(audio || pinned || hideControlsDelay >= 0);
            send("playing", playbackState());
        });
        player.on("pause", () => setControls(true));
        player.on("ended", () => send("ended", playbackState()));
        player.on("volumechange", () => send("volumechange", { volume: player.volume(), muted: player.muted() }));
        player.on(["timeupdate", "pause", "ratechange", "durationchange",
            "enterpictureinpicture", "leavepictureinpicture"], reportTime);
        player.on("error", () => send("error", { op: "load", code: player.error()?.code }));

        player.ready(() => {
            if (closed) return;
            try {
                player.volume(settings.volume);
                player.muted(settings.muted);
                player.defaultPlaybackRate(settings.rate);
                player.playbackRate(settings.rate);
                player.loop(settings.loop);
                player.src({ src: settings.src, type: settings.type });
                send("ready");
            } catch (error) {
                operationFailed("init", error);
            }
        });
    }

    async function play() {
        const attempt = ++playAttempt;
        try {
            await player.play();
        } catch (error) {
            if (closed || attempt !== playAttempt) return;
            if (error.name !== "NotAllowedError" || player.muted()) throw error;
            player.muted(true);
            try {
                await player.play();
            } catch (error) {
                if (!closed && attempt === playAttempt) throw error;
            }
        }
    }

    function captureBudgetError(message) {
        return Object.assign(new RangeError(message), { code: "over_budget" });
    }

    async function capture({ id }) {
        const video = player.el().querySelector("video");
        const width = video?.videoWidth ?? 0;
        const height = video?.videoHeight ?? 0;
        if (!width || !height || video.readyState < video.HAVE_CURRENT_DATA) {
            throw new DOMException("No video frame is ready", "InvalidStateError");
        }
        if (width * height > MAX_CAPTURE_PIXELS) throw captureBudgetError("Video capture exceeds the pixel budget");

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Video capture could not allocate a canvas");
        context.drawImage(video, 0, 0, width, height);
        const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
        if (!blob?.size) throw new Error("Video capture did not produce a PNG");
        if (blob.size > MAX_CAPTURE_BYTES) throw captureBudgetError("Video capture exceeds the byte budget");

        const image = { blob, width, height };
        if (id !== undefined) image.id = id;
        send("capture", image);
    }

    function operationFailed(op, error, id) {
        if (closed || error?.name === "AbortError") return;
        console.warn("[BAIM video] Player frame operation failed", op, error);
        const code = op === "capture" && typeof error?.code === "string" ? error.code : error?.name ?? op;
        const response = { op, code };
        if (op === "capture" && id !== undefined) response.id = id;
        send("error", response);
    }

    const operations = {
        play,
        capture,
        pause: () => {
            playAttempt++;
            player.pause();
        },
        seek: ({ time }) => {
            if (!Number.isFinite(time)) return;
            if (player.readyState() === 0) startTime = Math.max(0, time);
            else player.currentTime(Math.max(0, time));
        },
        volume: ({ volume, muted }) => {
            if (Number.isFinite(volume)) player.volume(Math.max(0, Math.min(1, volume)));
            if (typeof muted === "boolean") player.muted(muted);
        },
        rate: ({ rate }) => {
            if (Number.isFinite(rate)) player.playbackRate(Math.max(0.05, Math.min(16, rate)));
        },
        loop: ({ loop }) => {
            if (typeof loop === "boolean") player.loop(loop);
        },
        controls: ({ value, pinned: keepVisible }) => {
            if (typeof value !== "boolean") return;
            pinned = keepVisible === true;
            setControls(value);
        },
        pip: () => player.isInPictureInPicture() ? player.exitPictureInPicture() : player.requestPictureInPicture(),
    };

    async function receive(message) {
        if (closed) return;
        if (message.op === "dispose") {
            dispose();
            return;
        }
        try {
            if (message.op === "init" && !player) initialize(message);
            else if (player && Object.hasOwn(operations, message.op)) await operations[message.op](message);
        } catch (error) {
            operationFailed(message.op, error, message.id);
        }
    }

    function modifiers(event) {
        const { altKey, ctrlKey, metaKey, shiftKey } = event;
        return { altKey, ctrlKey, metaKey, shiftKey };
    }

    function forwardKey(event) {
        if (!player || !event.isTrusted || event.defaultPrevented || event.isComposing) return;
        const { type, key, code, location, repeat } = event;
        send("key", { type, key, code, location, repeat, ...playbackState(), ...modifiers(event) });
    }

    function forwardWheel(event) {
        if (!event.isTrusted || event.defaultPrevented) return;
        event.preventDefault();
        const { clientX, clientY, deltaMode, deltaX, deltaY } = event;
        const control = event.target.closest(".vjs-progress-control, .vjs-volume-panel, .vjs-control-bar");
        send("wheel", { clientX, clientY, deltaMode, deltaX, deltaY, control: control?.className, ...modifiers(event) });
    }

    port.onMessage.addListener(receive);
    port.onDisconnect.addListener(dispose);
    window.addEventListener("pagehide", dispose, { signal });
    window.addEventListener("keydown", forwardKey, { signal });
    window.addEventListener("keyup", forwardKey, { signal });
    window.addEventListener("wheel", forwardWheel, { passive: false, signal });
})();
