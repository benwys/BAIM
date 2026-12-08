"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;
    const shortcuts = BAIM.lib.shortcuts;
    const { register, run, list } = BAIM.actions;

    function editableTarget(event) {
        const target = event.composedPath?.()[0] ?? event.target;
        return event.editable || target?.isContentEditable || ["input", "textarea", "select"].includes(target?.localName);
    }

    const whenPopup = action => context => (PVI.state > 2 || PVI.LDR_msg) ? action(context) : false;
    const whenReady = action => context => PVI.state === 4 ? action(context) : false;
    const whenVideo = action => whenReady(context => PVI.isVideo() ? action(context) : false);
    const whenAlbum = action => whenPopup(context => PVI.TRG?.IMGS_album ? action(context) : false);

    function toggleSite({ event }) {
        if (!PVI.iFrame && !event?.repeat) return runtime.messaging.send({ cmd: "site_toggle" });
        return false;
    }

    function quickGrant({ event }) {
        if (!event || event.fromFrame || editableTarget(event) ||
            !(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)) return false;
        return toggleSite({ event });
    }

    function startMassDownload({ event }) {
        const md = runtime.cfg.current?.md;
        if (!md?.enabled || PVI.iFrame || !event?.isTrusted || event.fromFrame || event.repeat ||
            editableTarget(event) || !(event.altKey || event.ctrlKey || event.metaKey || event.shiftKey)) {
            return false;
        }
        return runtime.messaging.send({ cmd: "md:start" }).then(result => {
            if (result?.error) PVI.showMsg(runtime.i18n._("DOWNLOAD_FAILED"));
        });
    }

    function zoomMode(mode, event) {
        const { hz } = runtime.cfg.current;
        PVI.resizeMode = hz.resizeMode = mode;
        if (hz.resizeModeType === "memory") {
            runtime.messaging.send({ cmd: "prefs_patch", patch: { hz: { resizeMode: mode } } });
        }
        if (PVI.fullZm) {
            runtime.show.transitionOnce();
            PVI.resize(mode);
        } else {
            PVI.fzEnable(event ?? {}, mode);
        }
    }

    const modes = runtime.state.RESIZE_MODE;
    const fitModes = [modes.ORIG, modes.FIT, modes.FITBOTH, modes.FITW, modes.FITH];
    const zoomModeBindings = {
        mOrig: modes.ORIG,
        mFit: modes.FIT,
        mFitBoth: modes.FITBOTH,
        mFitW: modes.FITW,
        mFitH: modes.FITH,
        mZoomLock: modes.ZOOMLOCK,
    };

    function closePopup() {
        if (PVI.state < 3 && PVI.fireHide) {
            PVI.m_over({ relatedTarget: PVI.TRG });
        } else if (PVI.state <= 2 && !PVI.LDR_msg) {
            return false;
        } else {
            if (PVI.isVideo() && (win.fullScreen || doc.fullscreenElement ||
                (runtime.state.topWinW === win.screen.width && runtime.state.topWinH === win.screen.height))) {
                return false;
            }
            PVI.reset(true);
        }
    }

    function alternateFullZoom({ event, alternate = false }) {
        if (event?.repeat) return;
        if (PVI.fullZm && !alternate) {
            if (runtime.cfg.current.hz.fzExitTo === "hover") PVI.exitFullZoom();
            else PVI.reset(true);
        } else {
            PVI.fzEnable({ shiftKey: alternate });
        }
    }

    function switchCaption({ event, alternate = false }) {
        if (event?.repeat) return;
        const { hz } = runtime.cfg.current;
        if (alternate) {
            PVI.createCAP();
            if (PVI.CAP.state === 0) PVI.CAP.state = hz.capWH || hz.capText ? 1 : 2;
            else if (PVI.CAP.state === 2) PVI.CAP.state = 0;
            else PVI.CAP.state = hz.capWH && hz.capText ? 0 : 2;
            PVI.CAP.style.display = "none";
            PVI.updateCaption();
            PVI.show();
        } else {
            if (PVI.CAP) {
                PVI.CAP.style.whiteSpace = PVI.CAP.style.whiteSpace === "nowrap" ? "normal" : "nowrap";
            }
            hz.capWrapByDef = !hz.capWrapByDef;
            return runtime.messaging.send({ cmd: "prefs_patch", patch: { hz: { capWrapByDef: hz.capWrapByDef } } });
        }
    }

    function albumGoto() {
        const album = PVI.stack[PVI.TRG.IMGS_album];
        if (!album) return false;
        const query = win.prompt("#", album.search || "");
        if (!query) return;
        try {
            PVI.album(query, true);
            album.search = query;
        } catch (error) {
            console.warn("[BAIM action] albumGoto", error);
        }
    }

    function seekVideo(delta, context) {
        if (context.keyboard && PVI.TRG?.IMGS_album && !context.force &&
            !runtime.cfg.current.hz.singleArrowTimeJumpInAlbum) return false;
        const step = context.fast ? delta * 3 : delta;
        const next = context.position === undefined ? PVI.PLAYER.currentTime() + step
            : PVI.PLAYER.duration() * context.position;
        if (Number.isFinite(next)) PVI.PLAYER.currentTime(Math.max(0, next));
        PVI.PLAYER.userActive(true);
    }

    function changeVolume(delta) {
        PVI.PLAYER.volume(Math.max(0, Math.min(1, PVI.PLAYER.volume() + delta)));
        PVI.PLAYER.userActive(true);
        if (delta > 0) PVI.PLAYER.muted(false);
    }

    function videoFrame(delta) {
        const step = PVI.isAudio ? 4 : runtime.cfg.current.hz.videoFrameStep;
        if (!PVI.isAudio) PVI.PLAYER.pause();
        PVI.PLAYER.currentTime(Math.max(0, PVI.PLAYER.currentTime() + delta * step));
    }

    let pauseTrigger;
    let framePauseTrigger;
    let pausedPlayer;
    const physicalKey = event => event.code || event.key || event.which;
    const comboFrom = (event, hz) => shortcuts.fromEvent(event, { numpadAsNav: hz.numpadAsNav });

    function isPauseShortcut(event, cfg) {
        const combo = comboFrom(event, cfg.hz);
        return shortcuts.matches(combo, cfg.keys.pause) ||
            (shortcuts.matches(cfg.keys.pause, "Space") && shortcuts.matches(combo, "Ctrl+Space"));
    }

    function videoPause({ event }) {
        const player = PVI.PLAYER;
        const trigger = event && physicalKey(event);
        if (!trigger || event.type !== "keydown") {
            if (player.paused()) return player.play();
            return player.pause();
        }
        if (event.repeat) {
            if (PVI.pauseIsDown === 1 && trigger === pauseTrigger && player === pausedPlayer) {
                PVI.pauseIsDown = 2;
                PVI.playerIsPaused = player.paused();
                player.play()?.catch(error => console.warn("[BAIM action] pause", error));
                player.playbackRate(2);
                player.options({ inactivityTimeout: 0 });
                player.controls(true);
                player.userActive(true);
            }
        } else {
            pauseTrigger = trigger;
            pausedPlayer = player;
            PVI.pauseIsDown = 1;
            runtime.lifecycle.listen(win, "keyup", PVI.keyup_pause, true);
        }
    }

    function sendImage({ event }) {
        if (PVI.CNT !== PVI.IMG) return false;
        return runtime.open.imageSendTo({ url: PVI.CNT.src, active: !event?.shiftKey });
    }

    const actions = {
        downloadAll: startMassDownload,
        hz_grants: quickGrant,
        hz_toggle: toggleSite,
        hz_preload: ({ event }) => event?.repeat ? false : PVI.preload(),
        hz_reset: closePopup,
        hz_fullZm: whenPopup(alternateFullZoom),
        hz_save: whenPopup(({ event }) => {
            if (!event?.repeat) return runtime.download.download(null, event);
        }),
        openTab: ({ event = {} }) => {
            if (runtime.show.openFailedVideo(event)) return true;
            return PVI.state === 4 ? runtime.open.openTab(event) : false;
        },
        hz_copy: whenReady(({ event = {} }) => runtime.clipboard.copyUrls(event)),
        copyCaption: whenReady(({ event = {} }) => runtime.clipboard.copyUrls(event, true)),
        copyImg: whenReady(() => runtime.clipboard.copyImg()),
        gallery: whenAlbum(({ event }) => {
            if (!event?.repeat) PVI.gallery();
        }),
        albumGoto: whenAlbum(albumGoto),
        albumStart: whenAlbum(() => PVI.album(true, true)),
        albumEnd: whenAlbum(() => PVI.album(false, true)),
        videoSeekBack: whenVideo(context => seekVideo(-5, context)),
        videoSeekForward: whenVideo(context => seekVideo(5, context)),
        albumPrev: whenAlbum(() => PVI.album(-1, true)),
        albumNext: whenAlbum(() => PVI.album(1, true)),
        albumStepPrev: whenAlbum(() => PVI.album(-runtime.cfg.current.hz.albumStep, true)),
        albumStepNext: whenAlbum(() => PVI.album(runtime.cfg.current.hz.albumStep, true)),
        videoVolumeUp: whenVideo(() => changeVolume(0.05)),
        videoVolumeDown: whenVideo(() => changeVolume(-0.05)),
        videoControls: whenVideo(() => PVI.PLAYER.controls(!PVI.PLAYER.controls())),
        videoMute: whenVideo(() => PVI.PLAYER.muted(!PVI.PLAYER.muted())),
        pause: whenVideo(videoPause),
        frameNext: whenVideo(() => videoFrame(1)),
        framePrev: whenVideo(() => videoFrame(-1)),
        zoomIn: whenReady(() => PVI.resize("+")),
        zoomOut: whenReady(() => PVI.resize("-")),
        fitCycle: whenReady(({ event }) => {
            if (PVI.cycleFit) return PVI.cycleFit(event);
            const index = fitModes.indexOf(PVI.resizeMode);
            return zoomMode(fitModes[(index + 1) % fitModes.length], event);
        }),
        infoToggle: whenReady(() => PVI.toggleInfo?.() ?? false),
        toggleScaleUp: whenReady(() => {
            if (PVI.fullZm) return false;
            const { hz } = runtime.cfg.current;
            hz.scaleUp = !hz.scaleUp;
            runtime.messaging.send({ cmd: "prefs_patch", patch: { hz: { scaleUp: hz.scaleUp } } });
            PVI.show();
        }),
        hz_fullSpace: whenReady(() => {
            const { hz } = runtime.cfg.current;
            hz.fullspace = !hz.fullspace;
            runtime.messaging.send({ cmd: "prefs_patch", patch: { hz: { fullspace: hz.fullspace } } });
            PVI.show();
        }),
        hiResToggle: whenReady(({ event }) => PVI.hiResToggle(event)),
        flipH: whenReady(() => runtime.zoom.flip(PVI.CNT, 1)),
        flipV: whenReady(() => runtime.zoom.flip(PVI.CNT, 0)),
        rotL: whenReady(() => runtime.zoom.rotate(false)),
        rotR: whenReady(() => runtime.zoom.rotate(true)),
        hz_caption: whenReady(switchCaption),
        hz_history: whenReady(({ event }) => PVI.history(event?.shiftKey)),
        send: whenReady(sendImage),
        prefs: whenReady(() => {
            runtime.messaging.send({ cmd: "options" });
            if (!PVI.fullZm) PVI.reset();
        }),
        toolbarHide: whenReady(() => {
            if (PVI.hideToolbar) return PVI.hideToolbar();
            if (!PVI.TBAR) return false;
            PVI.TBAR.style.display = "none";
        }),
    };
    const registered = new Set(list());
    for (const [name, handler] of Object.entries(actions)) {
        if (!registered.has(name)) register(name, handler);
    }
    for (const [name, mode] of Object.entries(zoomModeBindings)) {
        register(name, whenReady(({ event }) => {
            if (!PVI.fullZm && mode !== modes.ZOOMLOCK && runtime.cfg.current.hz.zoomInHover) {
                return runtime.zoom.resizeHoverFit(mode);
            }
            return zoomMode(mode, event);
        }));
    }

    // These shortcuts belong to the default bindings and move out of the way after a rebind.
    const defaultAliases = [
        ["hz_fullZm", "Z", "Enter"],
        ["hz_fullZm", "Z", "Shift+Z", { alternate: true }],
        ["hz_fullZm", "Z", "Shift+Enter", { alternate: true }],
        ["zoomIn", "+", "="],
        ["zoomIn", "+", "Shift++"],
        ["openTab", "O", "Shift+O"],
        ["openTab", "O", "Ctrl+O"],
        ["send", "S", "Shift+S"],
        ["hiResToggle", "Tab", "Shift+Tab"],
        ["hz_caption", "C", "Shift+C", { alternate: true }],
        ["hz_history", "H", "Shift+H"],
        ["pause", "Space", "Ctrl+Space"],
        ["videoSpeedUp", "]", "Shift+ArrowUp"],
        ["videoSpeedDown", "[", "Shift+ArrowDown"],
        ["videoSeekBack", "ArrowLeft", "Ctrl+ArrowLeft", { force: true }],
        ["videoSeekForward", "ArrowRight", "Ctrl+ArrowRight", { force: true }],
        ["videoSeekBack", "ArrowLeft", "Ctrl+Shift+ArrowLeft", { force: true, fast: true }],
        ["videoSeekForward", "ArrowRight", "Ctrl+Shift+ArrowRight", { force: true, fast: true }],
        ["videoSeekBack", "ArrowLeft", "Shift+ArrowLeft", { fast: true }],
        ["videoSeekForward", "ArrowRight", "Shift+ArrowRight", { fast: true }],
        ["videoVolumeUp", "ArrowUp", "Ctrl+ArrowUp"],
        ["videoVolumeDown", "ArrowDown", "Ctrl+ArrowDown"],
        ["albumNext", "ArrowRight", "Space"],
        ["albumPrev", "ArrowLeft", "Shift+Space"],
        ["albumNext", "ArrowRight", "PageDown"],
        ["albumPrev", "ArrowLeft", "PageUp"],
        ["albumStepNext", "Shift+ArrowRight", "Shift+PageDown"],
        ["albumStepPrev", "Shift+ArrowLeft", "Shift+PageUp"],
    ];

    function dispatch(combo, event, keys) {
        if (!combo || shortcuts.isReserved(combo)) return false;
        const bindingFor = name => keys[name];
        const context = { event, keyboard: true };
        for (const name of list()) {
            if (shortcuts.matches(combo, bindingFor(name))) {
                // Default video controls take precedence over album navigation only when applicable.
                if (name === "albumStepPrev" || name === "albumStepNext") {
                    const seek = name === "albumStepPrev" ? "videoSeekBack" : "videoSeekForward";
                    const binding = name === "albumStepPrev" ? "Shift+ArrowLeft" : "Shift+ArrowRight";
                    if (shortcuts.matches(combo, binding) && shortcuts.matches(bindingFor(seek), name === "albumStepPrev" ? "ArrowLeft" : "ArrowRight") &&
                        run(seek, { ...context, fast: true })) return true;
                }
                const albumBinding = name === "videoSeekBack" ? keys.albumPrev :
                    name === "videoSeekForward" ? keys.albumNext : undefined;
                const force = !shortcuts.matches(combo, albumBinding);
                if (run(name, { ...context, force })) return true;
            }
        }
        for (const [name, primary, alias, options] of defaultAliases) {
            if (shortcuts.matches(combo, alias) && shortcuts.matches(bindingFor(name), primary) &&
                run(name, { ...context, ...options })) return true;
        }
        if (event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey &&
            /^Digit[0-9]$/.test(event.code) && shortcuts.matches(bindingFor("videoSeekForward"), "ArrowRight")) {
            return run("videoSeekForward", { ...context, force: true, position: Number(event.code[5]) / 10 });
        }
        return false;
    }

    const freezeKeys = { Control: "ctrl", Shift: "shift", Alt: "alt" };
    const chordModifiers = { Control: "ctrlKey", Shift: "shiftKey", Alt: "altKey", Meta: "metaKey" };
    let stoppedByModifier;
    const oldFreezeKeys = { 17: "ctrl", 16: "shift", 18: "alt" };
    // Older toolbar builds dispatch a synthetic Shift+End for album go-to.
    const syntheticKeys = { 35: "End" };
    const modifier = event => freezeKeys[event.key] ?? oldFreezeKeys[event.which];

    Object.assign(PVI, {
        key_action(event) {
            const cfg = runtime.cfg.current;
            if (!cfg || event.isTrusted !== true || event.defaultPrevented || event.isComposing) return;
            if (PVI.iFrame) {
                const editable = editableTarget(event);
                if (PVI.state >= 0 && (!cfg.hz.scOffInInput || !editable)) {
                    if (isPauseShortcut(event, cfg)) framePauseTrigger = physicalKey(event);
                    runtime.messaging.send({
                        cmd: "from_frame",
                        action: "key_action",
                        event: { ...runtime.frames.serializeEvent(event), editable },
                    });
                }
                return;
            }

            const chordModifier = chordModifiers[event.key];
            const stoppedSlideshow = runtime.gallery.stopSlideshow();
            // A modifier can stop playback before the rest of the slideshow shortcut arrives.
            if (chordModifier && !event.repeat) {
                if (stoppedSlideshow) stoppedByModifier = chordModifier;
                else if (stoppedByModifier === chordModifier) stoppedByModifier = undefined;
            }
            const stoppingChord = !chordModifier && stoppedByModifier && event[stoppedByModifier];
            if (!chordModifier) stoppedByModifier = undefined;

            const freezeKey = modifier(event);
            if (freezeKey) {
                if (PVI.keyup_freeze_on || typeof PVI.freeze === "number") return;
                if (!event.repeat && PVI.fullZm) PVI.m_move(event);
                if (event.repeat || freezeKey !== cfg.hz.actTrigger) return;
                if (PVI.fireHide && PVI.state < 3) {
                    if (cfg.hz.deactivate) PVI.m_over({ relatedTarget: PVI.TRG });
                    else PVI.load(PVI.SRC === null ? PVI.TRG.IMGS_c_resolved : PVI.SRC);
                }
                PVI.freeze = !!cfg.hz.deactivate;
                PVI.keyup_freeze_on = true;
                runtime.lifecycle.listen(win, "keyup", PVI.keyup_freeze, true);
                return;
            }

            if (!event.repeat) {
                if (PVI.keyup_freeze_on) PVI.keyup_freeze();
            } else if (PVI.freeze === false && !PVI.fullZm && PVI.lastScrollTRG) {
                PVI.mover({ target: PVI.lastScrollTRG });
            }

            const popupKey = runtime.gallery?.handleKeydown?.(event);
            if (popupKey === "handled") {
                runtime.dom.pdsp(event);
                return;
            }
            if (popupKey === "allow") return;

            if (cfg.hz.scOffInInput && editableTarget(event)) return;
            const keyEvent = !event.key && !event.code && syntheticKeys[event.which]
                ? { ...event, key: syntheticKeys[event.which] }
                : event;
            const combo = comboFrom(keyEvent, cfg.hz);
            if ((combo === "Ctrl+C" || combo === "Meta+C") && runtime.mouse.hasCaptionSelection()) return;
            const stoppedWithShortcut = (stoppedSlideshow || stoppingChord) && shortcuts.matches(combo, cfg.keys.slideshow);
            if (stoppedWithShortcut || dispatch(combo, event, cfg.keys)) runtime.dom.pdsp(event);
        },

        keyup_freeze(event) {
            if (event && event.isTrusted !== true) return;
            if (!event || modifier(event) === runtime.cfg.current.hz.actTrigger) {
                PVI.freeze = !runtime.cfg.current.hz.deactivate;
                PVI.keyup_freeze_on = false;
                runtime.lifecycle.unlisten(win, "keyup", PVI.keyup_freeze, true);
            }
        },

        keyup_from_frame(event) {
            if (event.isTrusted !== true || !framePauseTrigger || physicalKey(event) !== framePauseTrigger) return;
            framePauseTrigger = null;
            runtime.messaging.send({
                cmd: "from_frame",
                action: "keyup_pause",
                event: runtime.frames.serializeEvent(event),
            });
        },

        keyup_pause(event) {
            if (event.isTrusted !== true || !PVI.pauseIsDown || physicalKey(event) !== pauseTrigger) return;
            const held = PVI.pauseIsDown === 2;
            PVI.pauseIsDown = 0;
            runtime.lifecycle.unlisten(win, "keyup", PVI.keyup_pause, true);
            const player = pausedPlayer;
            pausedPlayer = null;
            pauseTrigger = null;
            if (PVI.PLAYER !== player || !PVI.isVideo()) return;
            const { hideControlsDelay } = runtime.cfg.current.hz;
            player.options({ inactivityTimeout: player._isAudio ? 0 : hideControlsDelay });
            player.controls(hideControlsDelay >= 0 || player._isAudio);
            player.userActive(player._isAudio || hideControlsDelay === 0);
            if (held) player.playbackRate(1);
            if (held ? PVI.playerIsPaused : !player.paused()) {
                player.pause();
            } else {
                player.play()?.catch(error => console.warn("[BAIM action] pause", error));
            }
        },
    });
})();
