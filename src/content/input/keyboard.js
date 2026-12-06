"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;

    const shortcut = {
        keys1: {
            8: "BS",
            9: "Tab",
            27: "Esc",
            32: "Space",
            45: "Ins",
            46: "Del",
            96: "0",
            97: "1",
            98: "2",
            99: "3",
            100: "4",
            101: "5",
            102: "6",
            103: "7",
            104: "8",
            105: "9",
            106: "*",
            107: "+",
            109: "-",
            110: ".",
            111: "/",
            173: "-",
            186: ";",
            187: "=",
            188: ",",
            189: "-",
            190: ".",
            191: "/",
            192: "`",
            219: "[",
            220: "\\",
            221: "]",
            222: "'",
            112: "F1",
            113: "F2",
            114: "F3",
            115: "F4",
            116: "F5",
            117: "F6",
            118: "F7",
            119: "F8",
            120: "F9",
            121: "F10",
            122: "F11",
            123: "F12",
        },
        keys2: {
            13: "Enter",
            16: "shift",
            17: "ctrl",
            18: "alt",
            33: "PgUp",
            34: "PgDn",
            35: "End",
            36: "Home",
            37: "Left",
            38: "Up",
            39: "Right",
            40: "Down",
        },
        isModifier: function (e) {
            return e.which > 15 && e.which < 19;
        },
        key: function (e, simple) {
            const mod =
                (e.ctrlKey && e.keyCode !== 17 ? "ctrl+" : "") +
                (e.shiftKey && e.keyCode !== 16 ? "shift+" : "") +
                (e.altKey && e.keyCode !== 18 ? "alt+" : "");
    
            if (e.button !== undefined && [1, 3, 4].includes(e.button)) {
                const b = "M" + e.button;
                return [b, mod + b];
            }
    
            if (simple && e.which < 47 && !this.keys1[e.which]) {
                return [];
            }
    
            const k = this.keys1[e.which] || (!simple && this.keys2[e.which]) || String.fromCharCode(e.which).toUpperCase();
            return [k, mod + k];
        },
    };
    runtime.keyboard.shortcut = shortcut;

    Object.assign(PVI, {
        key_action: function (e) {
            var pv;
            if (!runtime.cfg.current) return;

            if (PVI.iFrame) {
                if (PVI.state >= 0 && !e.defaultPrevented) {
                    runtime.messaging.send({
                        cmd: "from_frame",
                        action: "key_action",
                        event: runtime.frames.serializeEvent(e),
                    });
                }
                return;
            }

            if (runtime.keyboard.shortcut.isModifier(e)) {
                if (PVI.keyup_freeze_on || typeof PVI.freeze === "number") return;
                if (!e.repeat && PVI.fullZm && (e.shiftKey || e.altKey || e.ctrlKey)) PVI.m_move(e);
                if (e.repeat || runtime.keyboard.shortcut.key(e)[0] !== runtime.cfg.current.hz.actTrigger) return;
                if (PVI.fireHide && PVI.state < 3)
                    if (runtime.cfg.current.hz.deactivate) PVI.m_over({ relatedTarget: PVI.TRG });
                    else PVI.load(PVI.SRC === null ? PVI.TRG.IMGS_c_resolved : PVI.SRC);
                PVI.freeze = !!runtime.cfg.current.hz.deactivate;
                PVI.keyup_freeze_on = true;
                runtime.lifecycle.listen(win, "keyup", PVI.keyup_freeze, true);
                return;
            }

            if (!e.repeat) {
                if (PVI.keyup_freeze_on) PVI.keyup_freeze();
            } else if (PVI.freeze === false && !PVI.fullZm && PVI.lastScrollTRG) {
                PVI.mover({ target: PVI.lastScrollTRG });
            }

            let [key, sc] = runtime.keyboard.shortcut.key(e);
            const { hz, keys } = runtime.cfg.current;
            const shortcuts = BAIM.lib.shortcuts;
            const combo = shortcuts.fromEvent(e, { numpadAsNav: hz.numpadAsNav }) || sc;
            const matches = binding => shortcuts.matches(combo, binding);
            const matchesSiteShortcut = binding => matches(binding) || (
                e.altKey && e.shiftKey && shortcuts.matches(combo, `Alt+Shift+${binding}`)
            );
            if (PVI.state < 3 && PVI.fireHide && key === "Esc") {
                PVI.m_over({ relatedTarget: PVI.TRG });
            }
            pv = e.target;

            if (runtime.cfg.current.hz.scOffInInput && pv && (pv.isContentEditable || ((pv = pv.nodeName.toUpperCase()) && (pv[2] === "X" || pv === "INPUT")))) {
                return;
            }

            if (PVI.state === 4 && PVI.isVideo() && !e.shiftKey &&
                (key === runtime.cfg.current.keys.pause && !e.ctrlKey || key === "Space" && e.ctrlKey)
            ) {
                if (e.repeat) {
                    if (PVI.pauseIsDown === 1) {
                        PVI.pauseIsDown = 2;
                        PVI.playerIsPaused = PVI.PLAYER.paused();
                        PVI.PLAYER.play();
                        PVI.PLAYER.playbackRate(2);
                        PVI.PLAYER.options({ inactivityTimeout: 0 });
                        PVI.PLAYER.controls(true);
                        PVI.PLAYER.userActive(true);
                    }
                } else {
                    PVI.pauseIsDown = 1;
                    runtime.lifecycle.listen(win, "keyup", PVI.keyup_pause, true);
                }

            } else if (matchesSiteShortcut(keys.hz_preload)) {
                PVI.preload();
                pv = true;
            } else if (matchesSiteShortcut(keys.hz_toggle)) {
                runtime.messaging.send({ cmd: "site_toggle" });
                pv = true;

            } else if (!(e.altKey || e.metaKey) && (PVI.state > 2 || PVI.LDR_msg)) {
                pv = !e.ctrlKey;
                if (matches("Ctrl+S") || matches(keys.hz_save)) {
                    if (!e.repeat) {
                        runtime.download.download(null, e);
                    }
                    pv = true;

                } else if (PVI.state === 4 && matches(keys.copyImg)) {
                    pv = true;
                    runtime.clipboard.copyImg();
                } else if (PVI.state === 4 && (matches("Ctrl+C") || matches(keys.hz_copy))
                ) {
                    pv = true;
                    runtime.clipboard.copyUrls(e);
                } else if (e.ctrlKey) {
                    if (PVI.state === 4) {
                        if (key === runtime.cfg.current.keys.openTab) {
                            runtime.open.openTab(e);
                            pv = true;
                        } else if (PVI.isVideo()) {
                            if (key === "Left" || key === "Right") {
                                let delta = (key === "Left" ? -5 : 5) * (e.shiftKey ? 3 : 1);
                                let time = PVI.PLAYER.currentTime() + delta;
                                PVI.PLAYER.currentTime(Math.max(0, time));
                                PVI.PLAYER.userActive(true);
                                e.preventDefault?.();
                            } else if (key === "Up" || key === "Down") {
                                const delta = key === "Down" ? -0.05 : 0.05;
                                PVI.PLAYER.volume(Math.max(0, Math.min(1, PVI.PLAYER.volume() + delta)));
                                PVI.PLAYER.userActive(true);
                                if (delta > 0) {
                                    PVI.PLAYER.muted(false);
                                }
                            }
                        }
                    }

                } else if (key === "-" || key === "+" || key === "=") {
                    PVI.resize(key === "-" ? "-" : "+");

                } else if (key === runtime.cfg.current.keys.gallery) {
                    PVI.gallery();

                } else if (key === runtime.cfg.current.keys.hiResToggle) {
                    PVI.hiResToggle(e);

                } else if (key === "Esc" || matches(keys.hz_reset)) {
                    if (PVI.isVideo() && (win.fullScreen || doc.fullscreenElement || (runtime.state.topWinW === win.screen.width && runtime.state.topWinH === win.screen.height))) {
                        pv = false;
                    } else {
                        PVI.reset(true);
                    }

                } else if (key === runtime.cfg.current.keys.hz_fullZm || key === "Enter") {
                    if (PVI.fullZm && !e.shiftKey)
                        PVI.reset(true);
                    else {
                        PVI.fzEnable(e);
                    }
                } else if (e.which > 31 && e.which < 41) {
                    pv = null;
                    if (PVI.isVideo()) {
                        pv = true;
                        if (key === "Space" && e.shiftKey) {
                            PVI.PLAYER.controls(!PVI.PLAYER.controls());
                        } else if (key === "Space" && e.ctrlKey) {
                            PVI.PLAYER.controls(!PVI.PLAYER.controls());
                        } else if (
                            (key === "Right" || key === "Left") &&
                            (!PVI.TRG.IMGS_album || PVI.TRG.IMGS_album && (e.ctrlKey || runtime.cfg.current.hz.singleArrowTimeJumpInAlbum))
                        ) {
                            let delta = (key === "Left" ? -5 : 5) * (e.shiftKey ? 3 : 1);
                            let time = PVI.PLAYER.currentTime() + delta;
                            PVI.PLAYER.currentTime(Math.max(0, time));
                            PVI.PLAYER.userActive(true);
                            e.preventDefault?.();

                        } else if (key === "Up" || key === "Down") {
                            if (e.shiftKey) {
                                let rate = PVI.PLAYER.playbackRate() + (key === "Up" ? 0.05 : -0.05);
                                rate = Math.round(rate * 100) / 100;
                                PVI.PLAYER.playbackRate(rate);
                            } else {
                                const delta = key === "Down" ? -0.05 : 0.05;
                                PVI.PLAYER.volume(Math.max(0, Math.min(1, PVI.PLAYER.volume() + delta)));
                                PVI.PLAYER.userActive(true);
                                if (delta > 0) {
                                    PVI.PLAYER.muted(false);
                                }
                            }

                        } else pv = null;
                    }
                    if (!pv && PVI.TRG.IMGS_album) {
                        switch (key) {
                            case "End":
                                if (e.shiftKey && (pv = prompt("#", PVI.stack[PVI.TRG.IMGS_album].search || "") || null))
                                    PVI.stack[PVI.TRG.IMGS_album].search = pv;
                                else pv = false;
                                break;
                            case "Home":
                                pv = true;
                                break;
                            case "Up":
                            case "Down":
                                pv = null;
                                break;
                            default:
                                pv = ((key === "Space" && !e.shiftKey) || key === "Right" || key === "PgDn" ? 1 : -1) * (e.shiftKey && key !== "Space" ? 5 : 1);
                        }
                        if (pv !== null) {
                            PVI.album(pv, true);
                            pv = true;
                        }
                    }

                } else if (key === runtime.cfg.current.keys.frameNext || key === runtime.cfg.current.keys.framePrev) {
                    if (PVI.isVideo()) {
                        if (PVI.isAudio) {
                            PVI.PLAYER.currentTime(PVI.PLAYER.currentTime() + (key === runtime.cfg.current.keys.frameNext ? 4 : -4));
                        } else {
                            PVI.PLAYER.pause();
                            PVI.PLAYER.currentTime(PVI.PLAYER.currentTime() + (key === runtime.cfg.current.keys.frameNext ? 1 : -1) / 30);
                        }
                        pv = true;
                    }

                // Shift + 0-9
                } else if (e.shiftKey && e.keyCode >= 48 && e.keyCode <= 57 && PVI.isVideo()) {
                    PVI.PLAYER.currentTime(PVI.PLAYER.duration() * ((e.keyCode - 48) / 10));
                    PVI.PLAYER.userActive(true);

                } else if (runtime.zoom.keyToResizeMode(key)) {
                    PVI.resizeMode = runtime.cfg.current.hz.resizeMode = runtime.zoom.keyToResizeMode(key);
                    if (runtime.cfg.current.hz.resizeModeType === "memory") {
                        runtime.messaging.send({ cmd: "prefs_patch", patch: { hz: { resizeMode: PVI.resizeMode } } });
                    }

                    if (PVI.fullZm) {
                        runtime.show.transitionOnce();
                        PVI.resize(PVI.resizeMode);
                    } else {
                        PVI.fzEnable(e, PVI.resizeMode);
                    }
                } else if (key === runtime.cfg.current.keys.toggleScaleUp) {
                    if (!PVI.fullZm && PVI.state > 2) {
                        runtime.cfg.current.hz.scaleUp = !runtime.cfg.current.hz.scaleUp;
                        runtime.messaging.send({ cmd: "prefs_patch", patch: { hz: { scaleUp: runtime.cfg.current.hz.scaleUp } } });
                        PVI.show();
                    }
                } else if (key === runtime.cfg.current.keys.hz_fullSpace) {
                    runtime.cfg.current.hz.fullspace = !runtime.cfg.current.hz.fullspace;
                    runtime.messaging.send({ cmd: "prefs_patch", patch: { hz: { fullspace: runtime.cfg.current.hz.fullspace } } });
                    PVI.show();
                } else if (key === runtime.cfg.current.keys.flipH) runtime.zoom.flip(PVI.CNT, 0);
                else if (key === runtime.cfg.current.keys.flipV) runtime.zoom.flip(PVI.CNT, 1);
                else if (key === runtime.cfg.current.keys.rotL || key === runtime.cfg.current.keys.rotR) {
                    runtime.zoom.rotate(key === runtime.cfg.current.keys.rotR);
                } else if (key === runtime.cfg.current.keys.hz_caption)
                    if (e.shiftKey) {
                        PVI.createCAP();
                        switch (PVI.CAP.state) {
                            case 0:
                                key = runtime.cfg.current.hz.capWH || runtime.cfg.current.hz.capText ? 1 : 2;
                                break;
                            case 2:
                                key = 0;
                                break;
                            default:
                                key = runtime.cfg.current.hz.capWH && runtime.cfg.current.hz.capText ? 0 : 2;
                        }
                        PVI.CAP.state = key;
                        PVI.CAP.style.display = "none";
                        PVI.updateCaption();
                        PVI.show();
                    } else {
                        if (PVI.CAP) PVI.CAP.style.whiteSpace = PVI.CAP.style.whiteSpace === "nowrap" ? "normal" : "nowrap";
                        runtime.cfg.current.hz.capWrapByDef = !runtime.cfg.current.hz.capWrapByDef;
                        runtime.messaging.send({ cmd: "prefs_patch", patch: { hz: { capWrapByDef: runtime.cfg.current.hz.capWrapByDef } } });
                    }
                else if (key === runtime.cfg.current.keys.hz_history) PVI.history(e.shiftKey);
                else if (key === runtime.cfg.current.keys.send) {
                    if (PVI.CNT === PVI.IMG) runtime.open.imageSendTo({ url: PVI.CNT.src, active: !e.shiftKey });
                } else if (key === runtime.cfg.current.keys.openTab) {
                    runtime.open.openTab(e);
                } else if (key === runtime.cfg.current.keys.prefs) {
                    runtime.messaging.send({ cmd: "options" });
                    if (!PVI.fullZm) PVI.reset();

                } else if (key === "M" && PVI.CNT === PVI.VIDEOJS) {
                    PVI.PLAYER.muted(!PVI.PLAYER.muted());

                } else pv = false;
            } else pv = false;
            if (pv) runtime.dom.pdsp(e);
        },

        keyup_freeze: function (e) {
            if (!e || runtime.keyboard.shortcut.key(e)[0] === runtime.cfg.current.hz.actTrigger) {
                PVI.freeze = !runtime.cfg.current.hz.deactivate;
                PVI.keyup_freeze_on = false;
                runtime.lifecycle.unlisten(win, "keyup", PVI.keyup_freeze, true);
            }
        },

        keyup_pause: function (e) {
            if (!PVI.pauseIsDown) return;
            const k = runtime.keyboard.shortcut.key(e)[0];
            if (k !== runtime.cfg.current.keys.pause && !(k === "Space" && e.ctrlKey)) return;

            PVI.PLAYER.options({ inactivityTimeout: PVI.PLAYER._isAudio ? 0 : runtime.cfg.current.hz.hideControlsDelay });
            PVI.PLAYER.controls(runtime.cfg.current.hz.hideControlsDelay >= 0 || PVI.PLAYER._isAudio);
            PVI.PLAYER.userActive(PVI.PLAYER._isAudio || runtime.cfg.current.hz.hideControlsDelay === 0);
            if (PVI.pauseIsDown === 1) {
                PVI.playerIsPaused = !PVI.PLAYER.paused();
            } else if (PVI.pauseIsDown === 2) {
                PVI.PLAYER.playbackRate(1);
            }
            if (PVI.playerIsPaused) {
                PVI.PLAYER.pause();
            } else {
                PVI.PLAYER.play();
            }
            PVI.pauseIsDown = 0;
            runtime.lifecycle.unlisten(win, "keyup", PVI.keyup_pause, true);
        },
    });
})();
