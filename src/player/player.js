"use strict";

(() => {
    const token = location.hash.slice(1);
    if (!/^[a-f0-9]{32}$/.test(token)) return;

    // The vendored VHS calls cloneInto for a typed array it creates after a worker
    // message. In this extension page the array is already in the player's realm.
    globalThis.cloneInto ??= value => value;

    const port = browser.runtime.connect({ name: "player:" + token });
    const listeners = new AbortController();
    const { signal } = listeners;
    let player;
    let closed = false;
    let lastTimeUpdate = -Infinity;
    let updateTimer;
    let startTime;
    let playAttempt = 0;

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

    function initialize(settings) {
        startTime = settings.startTime;
        videojs.log.history.disable();
        player = videojs(document.getElementById("video"), {
            controls: true,
            experimentalSvgIcons: true,
            liveui: true,
            playbackRates: [0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2],
            preload: "auto",
            html5: {
                vhs: {
                    bandwidth: 100 * 1024 * 1024,
                    useDevicePixelRatio: true,
                    overrideNative: true,
                    enableLowInitialPlaylist: false,
                    useNetworkInformationApi: false,
                },
                nativeAudioTracks: false,
                nativeVideoTracks: false,
            },
        });

        player.one("loadedmetadata", () => {
            if (startTime > 0) player.currentTime(startTime);
            send("loadedmetadata", {
                ...playbackState(),
                width: player.videoWidth(),
                height: player.videoHeight(),
            });
        });
        player.on("playing", () => send("playing", playbackState()));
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

    function operationFailed(op, error) {
        if (closed || error?.name === "AbortError") return;
        console.warn("[BAIM video] Player frame operation failed", op, error);
        send("error", { op, code: error?.name ?? op });
    }

    const operations = {
        play,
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
        controls: ({ value }) => {
            if (typeof value !== "boolean") return;
            player.controls(value);
            if (value) player.userActive(true);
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
            operationFailed(message.op, error);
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
