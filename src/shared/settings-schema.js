"use strict";

(function (root) {
    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const lib = baim.lib && typeof baim.lib === "object" ? baim.lib : (baim.lib = {});

    const LATEST_VERSION = 1;
    const DEFAULT_SIEVE_REPO = "https://raw.githubusercontent.com/kuzn123/Imagus-Sieve-RuBoard/master/update.txt";
    const DEFAULT_TOOLBAR_BUTTONS = "X+-FHVLR?UKSOCTIG#BPZ";
    const BUNDLED_SHA256 = /^[0-9a-f]{64}$/;
    const BACKUP_FIELDS = new Set(["sieve", "sieveBase", "sieveMeta", "sieveUpdate"]);

    const BAIM_V1_TOOLBAR_DEFAULTS = new Set([
        "XSOCTIG#RP",
        "X+-FHVLR?SOCTIG#PZ",
    ]);

    const OLD_TOOLBAR_DEFAULTS = new Set([
        ...BAIM_V1_TOOLBAR_DEFAULTS,
        "XSOCGIRP",
        "XSOGIRP",
        "XSOIGRP",
        "XSOG#RP",
        "XSOCG#RP",
        "XSOCTIGRP",
    ]);

    const VALID_GRANT_OPS = new Set(["!", "!!", "~", "~~", ";"]);
    const VALID_FZ_EXIT = new Set(["close", "hover"]);
    const VALID_FZ_PLACEMENT = new Set(["center", "cursor"]);
    const VALID_FZ_ON_PRESS = new Set([0, 1, 2]);
    const VALID_SAVE_CONVERT = new Set(["off", "png", "jpeg"]);
    const VALID_REDUCE_MOTION = new Set(["system", "on", "off"]);
    const VALID_THEME = new Set(["system", "light", "dark"]);
    const VALID_RESIZE_MODE = new Set(["orig", "fit", "fitw", "fith", "fitboth", "zoomlock"]);
    const VALID_RESIZE_MODE_TYPE = new Set(["orig", "fit", "fitw", "fith", "fitboth", "zoomlock", "memory"]);
    const VALID_MEDIA_LOOP = new Set(["default", "always", "never"]);
    const VALID_VOL_ORIENT = new Set(["horizontal", "vertical"]);
    const VALID_ACT_TRIGGER = new Set(["0", "m2", "shift", "ctrl", "alt"]);
    const VALID_MD_ALBUM_MODE = new Set(["visible", "current", "all"]);
    const VALID_MD_CONFLICT_ACTION = new Set(["uniquify", "overwrite", "prompt"]);
    const VALID_SIEVE_SOURCE = new Set(["bundled", "remote", "file"]);

    const MIN_VIDEO_FRAME_STEP = 0.001;
    const MAX_VIDEO_FRAME_STEP = 10;

    const LEGACY_KEY_MAP = Object.freeze({
        Esc: "Escape",
        PgUp: "PageUp",
        PgDn: "PageDown",
        Del: "Delete",
        Ins: "Insert",
        BS: "Backspace",
        Left: "ArrowLeft",
        Right: "ArrowRight",
        Up: "ArrowUp",
        Down: "ArrowDown",
        "Equal(Add)": "+",
        Minus: "-",
    });

    const RECOGNIZED_IMPORT_KEYS = [
        "schemaVersion", "hz", "tls", "keys", "grants", "grantUrls",
        "sieve", "saveRules", "ui", "md", "sieveRepository", "modlist",
    ];

    const MOD_HZ_KEYS = [
        "maxw", "maxh", "cssdim", "zoomin", "zoomout",
        "hz_ext", "hz_ext2", "hz_ext3", "ext", "ext2", "ext3",
        "settingsCSS", "save", "sievekeepadv", "numpad",
    ];

    const MOD_KEY_NAMES = [
        "hz_grants", "hz_switchres", "hz_zoomin", "hz_zoomout",
        "del", "pl", "hz_fullZm2", "fw1", "fw2", "fw3",
        "back1", "back2", "back3", "start", "end", "jump",
        "controls", "vb", "vfw", "up", "down", "stepup", "stepdown",
    ];

    function hasOwn(obj, key) {
        return obj !== null && obj !== undefined && Object.prototype.hasOwnProperty.call(obj, key);
    }

    function isRegExp(val) {
        return Object.prototype.toString.call(val) === "[object RegExp]";
    }

    function isDate(val) {
        return Object.prototype.toString.call(val) === "[object Date]";
    }

    function isPlainObject(val) {
        if (val === null || typeof val !== "object") return false;
        if (Object.prototype.toString.call(val) !== "[object Object]") return false;
        const proto = Object.getPrototypeOf(val);
        return proto === null || Object.getPrototypeOf(proto) === null;
    }

    function deepClone(val) {
        if (val === null || typeof val !== "object") return val;
        if (Array.isArray(val)) return val.map(deepClone);
        if (isDate(val)) return new Date(val.getTime());
        if (isRegExp(val)) return new RegExp(val.source, val.flags);
        const out = {};
        const keys = Object.keys(val);
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            out[k] = deepClone(val[k]);
        }
        return out;
    }

    function defaults() {
        return {
            schemaVersion: LATEST_VERSION,
            hz: {
                // 57 Reborn keys (D19 toolbarButtons updated, P7 history off by default)
                deactivate: 1,
                debugRules: false,
                asyncRules: true,
                grantUrlsEnabled: true,
                actTrigger: "ctrl",
                delay: 300,
                delayOnIdle: true,
                zoomresized: 25,
                markOnHovered: "styled",
                preload: 0,
                placement: 0,
                scaleUp: false,
                fullspace: true,
                hiRes: true,
                hiResOnFZ: 3,
                thumbAsBG: false,
                thumbAsBGColor: "#c3c3c3",
                thumbAsBGOpacity: 0.3,
                hideIdleCursor: 500,
                history: false,
                mediaVolume: 40,
                mediaVolOrient: "horizontal",
                autoplay: true,
                hideControlsDelay: 2000,
                mediaLoop: "default",
                invertWheel: false,
                smoothScroll: false,
                saveDir: "",
                galleryGridSize: 150,
                scrollDelay: 0,
                pileWheel: 1,
                pileCycle: false,
                capStyle: 0,
                capPos: 0,
                capOver: true,
                capWrapByDef: true,
                capWH: true,
                capText: true,
                capLinkText: true,
                capFlashCount: 1,
                fzDefault: false,
                fzMode: 1,
                fzOnPress: 1,
                lockedZoom: 1,
                toolbar: 1,
                toolbarButtons: DEFAULT_TOOLBAR_BUTTONS,
                resizeModeType: "orig",
                follow: true,
                move: true,
                waitHide: false,
                minPopupDistance: 20,
                customCss: "#imagus-popup { }\n#imagus-hover { }\n#imagus-loader { }\n#imagus-caption { }\n#imagus-gallery { }\n#imagus-toolbar { }\n#imagus-popup.fz { }\n#imagus-popup.dragging { }\n#imagus-popup.video1 { }\n#imagus-popup.video2 { }\n#imagus-preview { }",
                customCssOptions: "body { }",
                hoverCss: "",
                scOffInInput: true,
                scrollVideoWithCtrl: false,
                singleArrowTimeJumpInAlbum: false,

                // BAIM §5 additions
                maxW: 0,
                maxH: 0,
                backdrop: 0,
                zoomStep: 25,
                zoomInHover: false,
                fzExitTo: "close",
                fzPlacement: "center",
                pixelated: false,
                albumStep: 5,
                toastMs: 2500,
                reduceMotion: "system",
                videoRememberVolume: true,
                videoRememberRate: false,
                videoRate: 1,
                videoLoop: true,
                videoFrameStep: 1 / 30,
                slideshowSec: 4,
                preloadAlbum: 1,
                albumFilmstrip: false,
                capMediaBadge: false,
                saveFilename: "{name}.{ext}",
                saveConvert: "off",
                dragToSave: false,
                resizeMode: "orig",
                numpadAsNav: false,
                wheelVolume: false,
            },
            tls: {
                advanced: false,
                autoUpdateSieve: true,
                opzoom: true,
                sendToHosts: [
                    ["+Google Lens", "https://lens.google.com/uploadbyurl?url=%url"],
                    ["TinEye", "https://www.tineye.com/search?sort=size&order=desc&url=%url"],
                    ["Bing", "https://www.bing.com/images/searchbyimage?cbir=sbi&imgurl=%url"],
                    ["Yandex", "https://yandex.com/images/search?rpt=imageview&url=%url"],
                    ["ZXing QRCode", "https://zxing.org/w/decode?full=true&u=%url"],
                    ["ImgOps", "https://imgops.com/%raw_url"],
                ],
                sieveRepository: DEFAULT_SIEVE_REPO,
                sieveConsent: false,
            },
            keys: {
                mOrig: "1",
                mFit: "2",
                mFitBoth: "3",
                mFitW: "4",
                mFitH: "5",
                mZoomLock: "0",
                toggleScaleUp: "`",
                rotL: "E",
                rotR: "R",
                flipH: "Q",
                flipV: "W",
                prefs: "P",
                send: "S",
                hiResToggle: "Tab",
                gallery: "A",
                copyImg: "I",
                copyCaption: "",
                hz_toggle: "Alt+Shift+D",
                hz_preload: "Alt+Shift+L",
                hz_fullZm: "Z",
                hz_fullSpace: "F",
                hz_caption: "C",
                openTab: "O",
                framePrev: ",",
                frameNext: ".",
                pause: "Space",
                hz_history: "H",
                hz_save: "Ctrl+S",
                hz_reset: "Escape",
                hz_copy: "Ctrl+C",
                hz_open: "",
                hz_grants: "",
                pip: "",
                slideshow: "Shift+S",
                zoomIn: "+",
                zoomOut: "-",
                albumPrev: "ArrowLeft",
                albumNext: "ArrowRight",
                albumStepPrev: "Shift+ArrowLeft",
                albumStepNext: "Shift+ArrowRight",
                albumStart: "Home",
                albumEnd: "End",
                albumGoto: "Shift+End",
                fitCycle: "",
                infoToggle: "",
                toolbarHide: "",
                videoSeekBack: "ArrowLeft",
                videoSeekForward: "ArrowRight",
                videoVolumeUp: "ArrowUp",
                videoVolumeDown: "ArrowDown",
                videoControls: "Shift+Space",
                videoSpeedDown: "[",
                videoSpeedUp: "]",
                videoSpeedReset: "\\",
                videoMute: "M",
                videoLoop: "",
                downloadAll: "",
            },
            grants: [],
            grantUrls: [],
            sieve: {},
            sieveBase: {},
            sieveBackup: null,
            sieveMeta: {
                source: "bundled",
                date: "",
                sha256: "",
                appliedAt: 0,
            },
            sieveUpdate: {
                lastCheck: 0,
                lastApplied: 0,
                etag: "",
                lastModified: "",
                available: false,
                conflicts: [],
            },
            saveRules: [],
            ui: {
                theme: "system",
                optionsSection: "settings",
            },
            onboarding: {
                completed: null,
            },
            md: {
                enabled: false,
                saveDir: "",
                filename: "{name}.{ext}",
                conflictAction: "uniquify",
                crossSessionDedup: false,
                albumMode: "visible",
                minImageSize: 0,
                minVideoSize: 0,
                excludedExtensions: [],
                excludedKeywords: [],
                downloadOnUnknown: true,
                concurrency: 3,
                delayMs: 0,
                showProgressTab: true,
                maxProgressRecords: 500,
            },
        };
    }

    function maybeParseJson(val) {
        if (typeof val !== "string") return val;
        const trimmed = val.trim();
        if (!trimmed) return val;
        const first = trimmed[0];
        if (
            first === "{" || first === "[" || first === '"' ||
            trimmed === "true" || trimmed === "false" || trimmed === "null" ||
            /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(trimmed)
        ) {
            try {
                return JSON.parse(trimmed);
            } catch {
                return val;
            }
        }
        return val;
    }

    function clampNumber(val, min, max, fallback) {
        const n = typeof val === "number" ? val : Number(val);
        if (!Number.isFinite(n)) return fallback;
        if (min !== undefined && n < min) return min;
        if (max !== undefined && n > max) return max;
        return n;
    }

    function mergeTypedObject(defObj, srcObj) {
        const out = deepClone(defObj);
        if (!isPlainObject(srcObj)) return out;
        const keys = Object.keys(defObj);
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            if (!hasOwn(srcObj, k)) continue;
            const v = srcObj[k];
            const defVal = defObj[k];
            if (defVal === null) {
                if (v === null || typeof v === "string") {
                    out[k] = v;
                }
            } else if (Array.isArray(defVal)) {
                if (Array.isArray(v)) {
                    out[k] = deepClone(v);
                }
            } else if (typeof defVal === "number") {
                if (typeof v === "number" && Number.isFinite(v)) {
                    out[k] = v;
                }
            } else if (typeof v === typeof defVal) {
                out[k] = v;
            }
        }
        return out;
    }

    function sanitizeGrantsList(rawList, fieldName, notes) {
        if (!Array.isArray(rawList)) {
            if (rawList !== undefined) {
                notes.push(`Reset non-array ${fieldName} to empty list`);
            }
            return [];
        }
        const out = [];
        let dropped = 0;
        let recoveredRegex = 0;
        let disabledInvalidRegex = 0;

        for (let i = 0; i < rawList.length; i++) {
            const entry = rawList[i];
            if (!entry || typeof entry !== "object") {
                dropped++;
                continue;
            }
            const op = entry.op;
            if (typeof op !== "string" || !VALID_GRANT_OPS.has(op)) {
                dropped++;
                continue;
            }
            if (op === ";") {
                const txt = typeof entry.txt === "string"
                    ? entry.txt
                    : (typeof entry.url === "string" ? entry.url : "");
                out.push({ op: ";", txt });
                continue;
            }

            let url = entry.url;
            if (isRegExp(url)) {
                url = url.source;
                recoveredRegex++;
            }
            if (typeof url !== "string" || !url.trim() || url === "[object Object]") {
                dropped++;
                continue;
            }

            if (op.length === 2) {
                try {
                    new RegExp(url, "i");
                } catch {
                    disabledInvalidRegex++;
                    out.push({ op: ";", txt: `invalid regex: ${op}:${url}` });
                    continue;
                }
            }

            out.push({ op, url });
        }

        if (recoveredRegex > 0) {
            notes.push(`Converted ${recoveredRegex} RegExp ${fieldName} rule(s) to plain strings`);
        }
        if (disabledInvalidRegex > 0) {
            notes.push(`Commented out ${disabledInvalidRegex} invalid regex rule(s) in ${fieldName}`);
        }
        if (dropped > 0) {
            notes.push(`Dropped ${dropped} invalid or corrupted entry(ies) from ${fieldName}`);
        }
        return out;
    }

    function sanitizeSieveObject(rawSieve, notes) {
        if (rawSieve === undefined) return {};
        if (!isPlainObject(rawSieve)) {
            notes.push("Replaced invalid sieve value with empty rule set");
            return {};
        }
        const out = {};
        const names = Object.keys(rawSieve);
        for (let i = 0; i < names.length; i++) {
            const name = names[i];
            const rule = rawSieve[name];
            if (name === "date" && typeof rule === "string") {
                notes.push(`Stripped legacy sieve date metadata ("${rule}")`);
                continue;
            }
            if (!isPlainObject(rule)) {
                notes.push(`Dropped malformed sieve rule "${name}"`);
                continue;
            }
            out[name] = deepClone(rule);
        }
        return out;
    }

    function isBundledSieveRef(value) {
        return isPlainObject(value) && Object.keys(value).length === 1 && hasOwn(value, "$bundledRef") &&
            typeof value.$bundledRef === "string" && BUNDLED_SHA256.test(value.$bundledRef);
    }

    function sanitizeSieveBase(rawBase, rawSieve, notes, opts) {
        if (isBundledSieveRef(rawBase)) return deepClone(rawBase);
        const base = sanitizeSieveObject(rawBase, notes);
        const bundled = opts?.bundledSieve;
        if (!isPlainObject(bundled)) return base;
        const missing = Object.keys(base).length === 0;
        const hash = opts.bundledMeta?.sha256;
        const sha256 = typeof hash === "string" ? hash.trim().toLowerCase() : "";
        // A bundled reference needs a full companion for upgrades to a different bundle.
        if (BUNDLED_SHA256.test(sha256)) {
            const snapshot = JSON.stringify(bundled);
            if ((missing || JSON.stringify(base) === snapshot) &&
                (!isPlainObject(rawSieve) || JSON.stringify(rawSieve) === snapshot)) {
                return { $bundledRef: sha256 };
            }
        }
        return missing ? deepClone(bundled) : base;
    }

    function sanitizeSendToHosts(rawHosts, fallback) {
        if (!Array.isArray(rawHosts)) return deepClone(fallback);
        const out = [];
        for (let i = 0; i < rawHosts.length; i++) {
            const item = rawHosts[i];
            if (Array.isArray(item) && item.length >= 2 && typeof item[0] === "string" && typeof item[1] === "string") {
                out.push([item[0], item[1]]);
            }
        }
        return out;
    }

    function sanitizeSaveRules(rawRules, notes) {
        if (!Array.isArray(rawRules)) return [];
        const out = [];
        let dropped = 0;
        for (let i = 0; i < rawRules.length; i++) {
            const r = rawRules[i];
            if (isPlainObject(r) && typeof r.host === "string" && typeof r.dir === "string") {
                out.push({ host: r.host, dir: r.dir });
            } else {
                dropped++;
            }
        }
        if (dropped > 0) {
            notes.push(`Dropped ${dropped} invalid saveRules entry(ies)`);
        }
        return out;
    }

    function sanitizeSieveBackup(rawBackup, notes) {
        if (rawBackup === undefined || rawBackup === null) return null;
        if (!isPlainObject(rawBackup)) {
            notes.push("Reset invalid sieveBackup value to null");
            return null;
        }
        return isBundledSieveRef(rawBackup) ? deepClone(rawBackup) : sanitizeSieveObject(rawBackup, notes);
    }

    function sanitizeSieveMeta(rawMeta, defMeta) {
        const out = mergeTypedObject(defMeta, rawMeta);
        if (!VALID_SIEVE_SOURCE.has(out.source)) out.source = defMeta.source;
        if (typeof out.appliedAt !== "number" || !Number.isFinite(out.appliedAt) || out.appliedAt < 0) {
            out.appliedAt = defMeta.appliedAt;
        }
        if (isPlainObject(rawMeta) && hasOwn(rawMeta, "upstreamCommit") && typeof rawMeta.upstreamCommit === "string") {
            out.upstreamCommit = rawMeta.upstreamCommit;
        }
        return out;
    }

    function sanitizeConflictsList(rawConflicts) {
        if (!Array.isArray(rawConflicts)) return [];
        const out = [];
        for (let i = 0; i < rawConflicts.length; i++) {
            if (typeof rawConflicts[i] === "string") {
                out.push(rawConflicts[i]);
            }
        }
        return out;
    }

    function normalizeKeyString(val) {
        if (typeof val !== "string") return "";
        const trimmed = val.trim();
        if (!trimmed) return "";
        if (hasOwn(LEGACY_KEY_MAP, trimmed)) {
            return LEGACY_KEY_MAP[trimmed];
        }
        return trimmed;
    }

    function clearReservedBindings(keys, notes) {
        for (const [key, binding] of Object.entries(keys)) {
            if (!lib.shortcuts.isReserved(binding)) continue;
            notes.push(`Cleared reserved shortcut "${binding}" for ${key}`);
            keys[key] = "";
        }
    }

    function migrateToolbarDefault(hz, oldDefaults, notes) {
        const previous = hz.toolbarButtons;
        if (!oldDefaults.has(previous)) return;
        notes.push(`Updated hz.toolbarButtons from "${previous}" to "${DEFAULT_TOOLBAR_BUTTONS}"`);
        hz.toolbarButtons = DEFAULT_TOOLBAR_BUTTONS;
    }

    function normalizeMediaOptions(hz, def) {
        if (!VALID_FZ_PLACEMENT.has(hz.fzPlacement)) hz.fzPlacement = def.fzPlacement;
        if (!VALID_FZ_ON_PRESS.has(hz.fzOnPress)) hz.fzOnPress = def.fzOnPress;
        if (!VALID_SAVE_CONVERT.has(hz.saveConvert)) hz.saveConvert = def.saveConvert;
        hz.videoFrameStep = clampNumber(hz.videoFrameStep, MIN_VIDEO_FRAME_STEP, MAX_VIDEO_FRAME_STEP, def.videoFrameStep);
    }

    function normalizeMassDownloadOptions(raw, def) {
        const md = mergeTypedObject(def, raw);
        if (!VALID_MD_ALBUM_MODE.has(md.albumMode)) md.albumMode = def.albumMode;
        if (!VALID_MD_CONFLICT_ACTION.has(md.conflictAction)) md.conflictAction = def.conflictAction;
        return md;
    }

    function runMigration1(input, notes, opts) {
        const def = defaults();
        const raw = {};

        if (isPlainObject(input)) {
            const topKeys = Object.keys(input);
            for (let i = 0; i < topKeys.length; i++) {
                const k = topKeys[i];
                raw[k] = maybeParseJson(input[k]);
            }
        }

        // 1. Prepare hz with mod key mappings before typed merge
        const rawHz = isPlainObject(raw.hz) ? deepClone(raw.hz) : {};

        if (hasOwn(rawHz, "maxw")) {
            if (!hasOwn(rawHz, "maxW")) {
                const n = Number(rawHz.maxw);
                rawHz.maxW = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
                notes.push(`Mapped hz.maxw to hz.maxW (${rawHz.maxW})`);
            }
            delete rawHz.maxw;
        }
        if (hasOwn(rawHz, "maxh")) {
            if (!hasOwn(rawHz, "maxH")) {
                const n = Number(rawHz.maxh);
                rawHz.maxH = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
                notes.push(`Mapped hz.maxh to hz.maxH (${rawHz.maxH})`);
            }
            delete rawHz.maxh;
        }
        if (hasOwn(rawHz, "cssdim")) {
            if (!hasOwn(rawHz, "backdrop")) {
                const n = Number(rawHz.cssdim);
                if (Number.isFinite(n) && n > 0) {
                    const pct = n <= 1 ? Math.round(n * 100) : Math.round(n);
                    rawHz.backdrop = clampNumber(pct, 0, 90, 0);
                } else {
                    rawHz.backdrop = 0;
                }
                notes.push(`Mapped hz.cssdim to hz.backdrop (${rawHz.backdrop}%)`);
            }
            delete rawHz.cssdim;
        }
        if (hasOwn(rawHz, "zoomin")) {
            if (!hasOwn(rawHz, "zoomStep")) {
                const n = Number(rawHz.zoomin);
                if (Number.isFinite(n) && n > 1) {
                    rawHz.zoomStep = clampNumber(Math.round((n - 1) * 100), 1, 500, def.hz.zoomStep);
                } else {
                    rawHz.zoomStep = def.hz.zoomStep;
                }
                notes.push(`Mapped hz.zoomin to hz.zoomStep (${rawHz.zoomStep}%)`);
            }
            delete rawHz.zoomin;
        }
        if (hasOwn(rawHz, "zoomout")) {
            delete rawHz.zoomout;
        }

        const droppedExtKeys = [];
        for (const extKey of ["hz_ext", "hz_ext2", "hz_ext3", "ext", "ext2", "ext3"]) {
            if (hasOwn(rawHz, extKey)) {
                delete rawHz[extKey];
                droppedExtKeys.push(extKey);
            }
        }
        if (droppedExtKeys.length) {
            notes.push(`Dropped obsolete mod extension keys: ${droppedExtKeys.join(", ")}`);
        }

        let themeFromModCss = null;
        if (hasOwn(rawHz, "settingsCSS")) {
            if (typeof rawHz.settingsCSS === "string" && rawHz.settingsCSS) {
                themeFromModCss = /dark/i.test(rawHz.settingsCSS) ? "dark" : "light";
                notes.push(`Mapped hz.settingsCSS ("${rawHz.settingsCSS}") to ui.theme="${themeFromModCss}"`);
            }
            delete rawHz.settingsCSS;
        }

        if (hasOwn(rawHz, "save")) {
            if (typeof rawHz.save === "string" && !hasOwn(rawHz, "saveDir")) {
                rawHz.saveDir = rawHz.save;
                notes.push("Mapped hz.save to hz.saveDir");
            }
            delete rawHz.save;
        }
        if (hasOwn(rawHz, "numpad")) {
            if (typeof rawHz.numpad === "boolean" && !hasOwn(rawHz, "numpadAsNav")) {
                rawHz.numpadAsNav = rawHz.numpad;
                notes.push("Mapped hz.numpad to hz.numpadAsNav");
            }
            delete rawHz.numpad;
        }
        if (hasOwn(rawHz, "css")) {
            if (typeof rawHz.css === "string" && !hasOwn(rawHz, "customCss")) {
                rawHz.customCss = rawHz.css;
            }
            delete rawHz.css;
        }
        if (hasOwn(rawHz, "sievekeepadv")) {
            delete rawHz.sievekeepadv;
            notes.push("Dropped hz.sievekeepadv (superseded by sieve diff preview)");
        }
        if (typeof rawHz.actTrigger === "string") {
            const lower = rawHz.actTrigger.toLowerCase();
            if (lower === "control") rawHz.actTrigger = "ctrl";
            else if (lower === "shift" || lower === "alt" || lower === "ctrl" || lower === "m2" || lower === "0") {
                rawHz.actTrigger = lower;
            }
        }

        const hz = mergeTypedObject(def.hz, rawHz);
        migrateToolbarDefault(hz, OLD_TOOLBAR_DEFAULTS, notes);
        normalizeMediaOptions(hz, def.hz);
        hz.maxW = clampNumber(hz.maxW, 0, undefined, 0);
        hz.maxH = clampNumber(hz.maxH, 0, undefined, 0);
        hz.backdrop = clampNumber(hz.backdrop, 0, 90, 0);
        hz.zoomStep = clampNumber(hz.zoomStep, 1, 500, def.hz.zoomStep);
        hz.albumStep = clampNumber(hz.albumStep, 1, undefined, def.hz.albumStep);
        hz.toastMs = clampNumber(hz.toastMs, 0, undefined, def.hz.toastMs);
        hz.videoRate = clampNumber(hz.videoRate, 0.1, 16, def.hz.videoRate);
        hz.slideshowSec = clampNumber(hz.slideshowSec, 0.5, undefined, def.hz.slideshowSec);
        hz.preloadAlbum = clampNumber(hz.preloadAlbum, 0, undefined, def.hz.preloadAlbum);
        hz.mediaVolume = clampNumber(hz.mediaVolume, 0, 100, def.hz.mediaVolume);
        hz.delay = clampNumber(hz.delay, 0, undefined, def.hz.delay);
        hz.scrollDelay = clampNumber(hz.scrollDelay, 0, undefined, def.hz.scrollDelay);
        if (!VALID_FZ_EXIT.has(hz.fzExitTo)) hz.fzExitTo = def.hz.fzExitTo;
        if (!VALID_REDUCE_MOTION.has(hz.reduceMotion)) hz.reduceMotion = def.hz.reduceMotion;
        if (!VALID_RESIZE_MODE.has(hz.resizeMode)) hz.resizeMode = def.hz.resizeMode;
        if (!VALID_RESIZE_MODE_TYPE.has(hz.resizeModeType)) hz.resizeModeType = def.hz.resizeModeType;
        if (!VALID_MEDIA_LOOP.has(hz.mediaLoop)) hz.mediaLoop = def.hz.mediaLoop;
        if (!VALID_VOL_ORIENT.has(hz.mediaVolOrient)) hz.mediaVolOrient = def.hz.mediaVolOrient;
        if (!VALID_ACT_TRIGGER.has(hz.actTrigger)) hz.actTrigger = def.hz.actTrigger;

        // 2. Prepare tls + move top-level sieveRepository into tls
        const rawTls = isPlainObject(raw.tls) ? deepClone(raw.tls) : {};
        if (hasOwn(rawTls, "sieveAutoUpdate")) {
            if (!hasOwn(rawTls, "autoUpdateSieve") && typeof rawTls.sieveAutoUpdate === "boolean") {
                rawTls.autoUpdateSieve = rawTls.sieveAutoUpdate;
                notes.push("Mapped tls.sieveAutoUpdate to tls.autoUpdateSieve");
            }
            delete rawTls.sieveAutoUpdate;
        }
        if (hasOwn(raw, "sieveRepository")) {
            if (typeof raw.sieveRepository === "string" && !hasOwn(rawTls, "sieveRepository")) {
                rawTls.sieveRepository = raw.sieveRepository;
                notes.push("Moved sieveRepository into tls.sieveRepository");
            }
        }
        const tls = mergeTypedObject(def.tls, rawTls);
        if (hasOwn(rawTls, "sendToHosts")) {
            tls.sendToHosts = sanitizeSendToHosts(rawTls.sendToHosts, def.tls.sendToHosts);
        }

        // 3. Prepare keys + normalize Reborn & mod shortcuts
        const rawKeys = isPlainObject(raw.keys) ? deepClone(raw.keys) : {};
        if (hasOwn(rawKeys, "hz_switchres")) {
            if (!hasOwn(rawKeys, "hiResToggle") && typeof rawKeys.hz_switchres === "string") {
                rawKeys.hiResToggle = rawKeys.hz_switchres;
            }
            delete rawKeys.hz_switchres;
        }
        if (hasOwn(rawKeys, "hz_zoomin")) {
            if (!hasOwn(rawKeys, "zoomIn") && typeof rawKeys.hz_zoomin === "string") {
                rawKeys.zoomIn = normalizeKeyString(rawKeys.hz_zoomin);
            }
            delete rawKeys.hz_zoomin;
        }
        if (hasOwn(rawKeys, "hz_zoomout")) {
            if (!hasOwn(rawKeys, "zoomOut") && typeof rawKeys.hz_zoomout === "string") {
                rawKeys.zoomOut = normalizeKeyString(rawKeys.hz_zoomout);
            }
            delete rawKeys.hz_zoomout;
        }
        if (hasOwn(rawKeys, "pl") && !hasOwn(rawKeys, "pause") && typeof rawKeys.pl === "string") {
            rawKeys.pause = rawKeys.pl;
        }
        if (hasOwn(rawKeys, "start") && !hasOwn(rawKeys, "albumStart") && typeof rawKeys.start === "string") {
            rawKeys.albumStart = rawKeys.start;
        }
        if (hasOwn(rawKeys, "end") && !hasOwn(rawKeys, "albumEnd") && typeof rawKeys.end === "string") {
            rawKeys.albumEnd = rawKeys.end;
        }
        if (hasOwn(rawKeys, "fw2") && !hasOwn(rawKeys, "albumNext") && typeof rawKeys.fw2 === "string") {
            rawKeys.albumNext = rawKeys.fw2;
        }
        if (hasOwn(rawKeys, "back2") && !hasOwn(rawKeys, "albumPrev") && typeof rawKeys.back2 === "string") {
            rawKeys.albumPrev = rawKeys.back2;
        }

        // Reborn v0 stored hz_toggle / hz_preload without the hardcoded Alt+Shift+ prefix
        if (typeof rawKeys.hz_toggle === "string" && rawKeys.hz_toggle && !rawKeys.hz_toggle.includes("+")) {
            rawKeys.hz_toggle = "Alt+Shift+" + normalizeKeyString(rawKeys.hz_toggle);
        }
        if (typeof rawKeys.hz_preload === "string" && rawKeys.hz_preload && !rawKeys.hz_preload.includes("+")) {
            rawKeys.hz_preload = "Alt+Shift+" + normalizeKeyString(rawKeys.hz_preload);
        }

        // Guard mod's accidental unmodified quick-grant key (e.g. "G")
        if (typeof rawKeys.hz_grants === "string" && rawKeys.hz_grants && !rawKeys.hz_grants.includes("+")) {
            notes.push(`Cleared unmodified quick-grant shortcut "${rawKeys.hz_grants}" for safety`);
            rawKeys.hz_grants = "";
        }

        const keys = mergeTypedObject(def.keys, rawKeys);
        const keyNames = Object.keys(keys);
        for (let i = 0; i < keyNames.length; i++) {
            const k = keyNames[i];
            keys[k] = normalizeKeyString(keys[k]);
        }
        clearReservedBindings(keys, notes);

        // 4. Grants & grantUrls
        const grants = sanitizeGrantsList(raw.grants, "grants", notes);
        const grantUrls = sanitizeGrantsList(raw.grantUrls, "grantUrls", notes);

        // 5. Sieve, sieveBase, sieveBackup, sieveMeta, sieveUpdate
        const sieve = sanitizeSieveObject(raw.sieve, notes);
        const sieveBase = sanitizeSieveBase(raw.sieveBase, raw.sieve, notes, opts);
        const sieveBackup = sanitizeSieveBackup(raw.sieveBackup, notes);
        const sieveMeta = sanitizeSieveMeta(raw.sieveMeta, def.sieveMeta);

        const rawSieveUpdate = isPlainObject(raw.sieveUpdate) ? deepClone(raw.sieveUpdate) : {};
        if (
            typeof raw.sieveUpdateLast === "number" &&
            Number.isFinite(raw.sieveUpdateLast) &&
            raw.sieveUpdateLast > 0 &&
            !hasOwn(rawSieveUpdate, "lastApplied")
        ) {
            rawSieveUpdate.lastApplied = raw.sieveUpdateLast;
        }
        const sieveUpdate = mergeTypedObject(def.sieveUpdate, rawSieveUpdate);
        sieveUpdate.conflicts = sanitizeConflictsList(sieveUpdate.conflicts);

        // 6. Drop obsolete top-level keys (noted if present)
        const droppedTop = [];
        for (const oldKey of ["open_settings", "sieveUpdateLast", "sieveUpdateNext", "modlist"]) {
            if (hasOwn(raw, oldKey)) {
                droppedTop.push(oldKey);
            }
        }
        if (droppedTop.length) {
            notes.push(`Dropped obsolete top-level key(s): ${droppedTop.join(", ")}`);
        }

        // 7. UI (translate active_options_page)
        const rawUi = isPlainObject(raw.ui) ? deepClone(raw.ui) : {};
        if (hasOwn(raw, "active_options_page")) {
            if (typeof raw.active_options_page === "string" && raw.active_options_page && !hasOwn(rawUi, "optionsSection")) {
                const section = raw.active_options_page.replace(/^#/, "");
                rawUi.optionsSection = section || def.ui.optionsSection;
                notes.push(`Translated active_options_page ("${raw.active_options_page}") to ui.optionsSection`);
            }
        }
        if (themeFromModCss && !hasOwn(rawUi, "theme")) {
            rawUi.theme = themeFromModCss;
        }
        const ui = mergeTypedObject(def.ui, rawUi);
        if (!VALID_THEME.has(ui.theme)) ui.theme = def.ui.theme;

        // 8. saveRules, onboarding, md
        const saveRules = sanitizeSaveRules(raw.saveRules, notes);
        const onboarding = mergeTypedObject(def.onboarding, raw.onboarding);
        const md = normalizeMassDownloadOptions(raw.md, def.md);

        return {
            schemaVersion: LATEST_VERSION,
            hz,
            tls,
            keys,
            grants,
            grantUrls,
            sieve,
            sieveBase,
            sieveBackup,
            sieveMeta,
            sieveUpdate,
            saveRules,
            ui,
            onboarding,
            md,
        };
    }

    function normalizeCurrentVersion(input, notes, opts) {
        const def = defaults();
        const hz = mergeTypedObject(def.hz, input.hz);
        migrateToolbarDefault(hz, BAIM_V1_TOOLBAR_DEFAULTS, notes);
        normalizeMediaOptions(hz, def.hz);
        hz.maxW = clampNumber(hz.maxW, 0, undefined, 0);
        hz.maxH = clampNumber(hz.maxH, 0, undefined, 0);
        hz.backdrop = clampNumber(hz.backdrop, 0, 90, 0);
        hz.zoomStep = clampNumber(hz.zoomStep, 1, 500, def.hz.zoomStep);
        hz.albumStep = clampNumber(hz.albumStep, 1, undefined, def.hz.albumStep);
        hz.toastMs = clampNumber(hz.toastMs, 0, undefined, def.hz.toastMs);
        hz.videoRate = clampNumber(hz.videoRate, 0.1, 16, def.hz.videoRate);
        hz.slideshowSec = clampNumber(hz.slideshowSec, 0.5, undefined, def.hz.slideshowSec);
        hz.preloadAlbum = clampNumber(hz.preloadAlbum, 0, undefined, def.hz.preloadAlbum);
        hz.mediaVolume = clampNumber(hz.mediaVolume, 0, 100, def.hz.mediaVolume);
        hz.delay = clampNumber(hz.delay, 0, undefined, def.hz.delay);
        hz.scrollDelay = clampNumber(hz.scrollDelay, 0, undefined, def.hz.scrollDelay);
        if (!VALID_FZ_EXIT.has(hz.fzExitTo)) hz.fzExitTo = def.hz.fzExitTo;
        if (!VALID_REDUCE_MOTION.has(hz.reduceMotion)) hz.reduceMotion = def.hz.reduceMotion;
        if (!VALID_RESIZE_MODE.has(hz.resizeMode)) hz.resizeMode = def.hz.resizeMode;
        if (!VALID_RESIZE_MODE_TYPE.has(hz.resizeModeType)) hz.resizeModeType = def.hz.resizeModeType;
        if (!VALID_MEDIA_LOOP.has(hz.mediaLoop)) hz.mediaLoop = def.hz.mediaLoop;
        if (!VALID_VOL_ORIENT.has(hz.mediaVolOrient)) hz.mediaVolOrient = def.hz.mediaVolOrient;
        if (!VALID_ACT_TRIGGER.has(hz.actTrigger)) hz.actTrigger = def.hz.actTrigger;

        const tls = mergeTypedObject(def.tls, input.tls);
        if (isPlainObject(input.tls) && hasOwn(input.tls, "sendToHosts")) {
            tls.sendToHosts = sanitizeSendToHosts(input.tls.sendToHosts, def.tls.sendToHosts);
        }
        const keys = mergeTypedObject(def.keys, input.keys);
        clearReservedBindings(keys, notes);
        const grants = sanitizeGrantsList(input.grants, "grants", notes);
        const grantUrls = sanitizeGrantsList(input.grantUrls, "grantUrls", notes);
        const sieve = sanitizeSieveObject(input.sieve, notes);
        const sieveBase = sanitizeSieveBase(input.sieveBase, input.sieve, notes, opts);
        const sieveBackup = sanitizeSieveBackup(input.sieveBackup, notes);
        const sieveMeta = sanitizeSieveMeta(input.sieveMeta, def.sieveMeta);
        const sieveUpdate = mergeTypedObject(def.sieveUpdate, input.sieveUpdate);
        sieveUpdate.conflicts = sanitizeConflictsList(sieveUpdate.conflicts);
        const saveRules = sanitizeSaveRules(input.saveRules, notes);
        const ui = mergeTypedObject(def.ui, input.ui);
        if (!VALID_THEME.has(ui.theme)) ui.theme = def.ui.theme;
        const onboarding = mergeTypedObject(def.onboarding, input.onboarding);
        const md = normalizeMassDownloadOptions(input.md, def.md);

        return {
            schemaVersion: LATEST_VERSION,
            hz,
            tls,
            keys,
            grants,
            grantUrls,
            sieve,
            sieveBase,
            sieveBackup,
            sieveMeta,
            sieveUpdate,
            saveRules,
            ui,
            onboarding,
            md,
        };
    }

    const MIGRATIONS = [
        {
            to: 1,
            run: runMigration1,
        },
    ];

    function migrate(data, opts) {
        const notes = [];
        const src = isPlainObject(data) ? data : {};
        let from = 0;

        if (typeof src.schemaVersion === "number" && Number.isInteger(src.schemaVersion) && src.schemaVersion >= 0) {
            from = src.schemaVersion;
        }

        let current = src;
        let version = from;

        if (version >= LATEST_VERSION) {
            current = normalizeCurrentVersion(current, notes, opts);
            return { data: current, from, to: LATEST_VERSION, notes };
        }

        for (let i = 0; i < MIGRATIONS.length; i++) {
            const step = MIGRATIONS[i];
            if (version < step.to) {
                current = step.run(current, notes, opts);
                version = step.to;
            }
        }

        return { data: current, from, to: version, notes };
    }

    function validateGrantsArray(arr, name, errors) {
        if (!Array.isArray(arr)) {
            errors.push(`${name} must be an array`);
            return;
        }
        for (let i = 0; i < arr.length; i++) {
            const item = arr[i];
            if (!isPlainObject(item)) {
                errors.push(`${name}[${i}] must be a plain object`);
                continue;
            }
            if (typeof item.op !== "string" || !VALID_GRANT_OPS.has(item.op)) {
                errors.push(`${name}[${i}].op is invalid`);
                continue;
            }
            if (item.op === ";") {
                if (item.txt !== undefined && typeof item.txt !== "string") {
                    errors.push(`${name}[${i}].txt must be a string`);
                }
                continue;
            }
            if (typeof item.url !== "string" || !item.url.trim()) {
                errors.push(`${name}[${i}].url must be a non-empty plain string`);
                continue;
            }
            if (item.op.length === 2) {
                try {
                    new RegExp(item.url, "i");
                } catch (err) {
                    errors.push(`${name}[${i}].url is not a valid RegExp: ${err && err.message ? err.message : String(err)}`);
                }
            }
        }
    }

    function validateSieveMap(val, name, errors) {
        if (!isPlainObject(val)) {
            errors.push(`${name} must be a non-null plain object`);
            return;
        }
        const names = Object.keys(val);
        for (let i = 0; i < names.length; i++) {
            const ruleName = names[i];
            if (!isPlainObject(val[ruleName])) {
                errors.push(`${name}["${ruleName}"] must be a plain object`);
            }
        }
    }

    function validateSieveRefOrMap(value, name, errors) {
        if (!isBundledSieveRef(value)) validateSieveMap(value, name, errors);
    }

    function validateSieveBackup(backup, errors) {
        const meta = backup?.sieveMeta;
        if (isPlainObject(backup) && hasOwn(backup, "sieve") && hasOwn(backup, "sieveBase") &&
            isPlainObject(meta) && typeof meta.source === "string" && typeof meta.sha256 === "string" &&
            typeof meta.appliedAt === "number" && Object.keys(backup).every(key => BACKUP_FIELDS.has(key))) {
            validateSieveRefOrMap(backup.sieve, "sieveBackup.sieve", errors);
            validateSieveRefOrMap(backup.sieveBase, "sieveBackup.sieveBase", errors);
            if (hasOwn(backup, "sieveUpdate") && !isPlainObject(backup.sieveUpdate)) {
                errors.push("sieveBackup.sieveUpdate must be a plain object");
            }
        } else {
            validateSieveRefOrMap(backup, "sieveBackup", errors);
        }
    }

    function validate(data, opts) {
        const errors = [];
        const partial = Boolean(opts && opts.partial);

        if (!isPlainObject(data)) {
            return { ok: false, errors: ["Settings data must be a plain object"] };
        }

        const def = defaults();

        if (!partial) {
            if (data.schemaVersion !== LATEST_VERSION) {
                errors.push(`schemaVersion must be ${LATEST_VERSION}`);
            }
            if (!hasOwn(data, "hz")) errors.push("hz is required");
            if (!hasOwn(data, "tls")) errors.push("tls is required");
            if (!hasOwn(data, "keys")) errors.push("keys is required");
            if (!hasOwn(data, "grants")) errors.push("grants is required");
            if (!hasOwn(data, "grantUrls")) errors.push("grantUrls is required");
        } else if (hasOwn(data, "schemaVersion") && data.schemaVersion !== LATEST_VERSION) {
            errors.push(`schemaVersion must be ${LATEST_VERSION}`);
        }

        if (hasOwn(data, "hz")) {
            if (!isPlainObject(data.hz)) {
                errors.push("hz must be a plain object");
            } else {
                const hz = data.hz;
                const hzKeys = Object.keys(hz);
                for (let i = 0; i < hzKeys.length; i++) {
                    const k = hzKeys[i];
                    if (!hasOwn(def.hz, k)) continue;
                    const expectedType = typeof def.hz[k];
                    const v = hz[k];
                    if (expectedType === "number") {
                        if (typeof v !== "number" || !Number.isFinite(v)) {
                            errors.push(`hz.${k} must be a finite number`);
                        }
                    } else if (typeof v !== expectedType) {
                        errors.push(`hz.${k} must be of type ${expectedType}`);
                    }
                }
                if (hasOwn(hz, "maxW") && typeof hz.maxW === "number" && hz.maxW < 0) {
                    errors.push("hz.maxW must be >= 0");
                }
                if (hasOwn(hz, "maxH") && typeof hz.maxH === "number" && hz.maxH < 0) {
                    errors.push("hz.maxH must be >= 0");
                }
                if (hasOwn(hz, "backdrop") && typeof hz.backdrop === "number" && (hz.backdrop < 0 || hz.backdrop > 90)) {
                    errors.push("hz.backdrop must be between 0 and 90");
                }
                if (hasOwn(hz, "zoomStep") && typeof hz.zoomStep === "number" && (hz.zoomStep < 1 || hz.zoomStep > 500)) {
                    errors.push("hz.zoomStep must be between 1 and 500");
                }
                if (hasOwn(hz, "fzExitTo") && !VALID_FZ_EXIT.has(hz.fzExitTo)) {
                    errors.push('hz.fzExitTo must be "close" or "hover"');
                }
                if (hasOwn(hz, "fzPlacement") && !VALID_FZ_PLACEMENT.has(hz.fzPlacement)) {
                    errors.push('hz.fzPlacement must be "center" or "cursor"');
                }
                if (hasOwn(hz, "fzOnPress") && !VALID_FZ_ON_PRESS.has(hz.fzOnPress)) {
                    errors.push("hz.fzOnPress must be 0, 1, or 2");
                }
                if (hasOwn(hz, "saveConvert") && !VALID_SAVE_CONVERT.has(hz.saveConvert)) {
                    errors.push('hz.saveConvert must be "off", "png", or "jpeg"');
                }
                if (hasOwn(hz, "albumStep") && typeof hz.albumStep === "number" && hz.albumStep < 1) {
                    errors.push("hz.albumStep must be >= 1");
                }
                if (hasOwn(hz, "toastMs") && typeof hz.toastMs === "number" && hz.toastMs < 0) {
                    errors.push("hz.toastMs must be >= 0");
                }
                if (hasOwn(hz, "reduceMotion") && !VALID_REDUCE_MOTION.has(hz.reduceMotion)) {
                    errors.push('hz.reduceMotion must be "system", "on", or "off"');
                }
                if (hasOwn(hz, "videoRate") && typeof hz.videoRate === "number" && (hz.videoRate <= 0 || hz.videoRate > 16)) {
                    errors.push("hz.videoRate must be > 0 and <= 16");
                }
                if (hasOwn(hz, "videoFrameStep") && typeof hz.videoFrameStep === "number" &&
                    (hz.videoFrameStep < MIN_VIDEO_FRAME_STEP || hz.videoFrameStep > MAX_VIDEO_FRAME_STEP)) {
                    errors.push(`hz.videoFrameStep must be between ${MIN_VIDEO_FRAME_STEP} and ${MAX_VIDEO_FRAME_STEP} seconds`);
                }
                if (hasOwn(hz, "slideshowSec") && typeof hz.slideshowSec === "number" && hz.slideshowSec <= 0) {
                    errors.push("hz.slideshowSec must be > 0");
                }
                if (hasOwn(hz, "preloadAlbum") && typeof hz.preloadAlbum === "number" && hz.preloadAlbum < 0) {
                    errors.push("hz.preloadAlbum must be >= 0");
                }
                if (hasOwn(hz, "mediaVolume") && typeof hz.mediaVolume === "number" && (hz.mediaVolume < 0 || hz.mediaVolume > 100)) {
                    errors.push("hz.mediaVolume must be between 0 and 100");
                }
                if (hasOwn(hz, "delay") && typeof hz.delay === "number" && hz.delay < 0) {
                    errors.push("hz.delay must be >= 0");
                }
                if (hasOwn(hz, "scrollDelay") && typeof hz.scrollDelay === "number" && hz.scrollDelay < 0) {
                    errors.push("hz.scrollDelay must be >= 0");
                }
                if (hasOwn(hz, "resizeMode") && !VALID_RESIZE_MODE.has(hz.resizeMode)) {
                    errors.push("hz.resizeMode is invalid");
                }
                if (hasOwn(hz, "resizeModeType") && !VALID_RESIZE_MODE_TYPE.has(hz.resizeModeType)) {
                    errors.push("hz.resizeModeType is invalid");
                }
                if (hasOwn(hz, "mediaLoop") && !VALID_MEDIA_LOOP.has(hz.mediaLoop)) {
                    errors.push("hz.mediaLoop is invalid");
                }
                if (hasOwn(hz, "mediaVolOrient") && !VALID_VOL_ORIENT.has(hz.mediaVolOrient)) {
                    errors.push("hz.mediaVolOrient is invalid");
                }
                if (hasOwn(hz, "actTrigger") && !VALID_ACT_TRIGGER.has(hz.actTrigger)) {
                    errors.push("hz.actTrigger is invalid");
                }
            }
        }

        if (hasOwn(data, "tls")) {
            if (!isPlainObject(data.tls)) {
                errors.push("tls must be a plain object");
            } else {
                const tls = data.tls;
                for (const boolKey of ["advanced", "autoUpdateSieve", "opzoom", "sieveConsent"]) {
                    if (hasOwn(tls, boolKey) && typeof tls[boolKey] !== "boolean") {
                        errors.push(`tls.${boolKey} must be a boolean`);
                    }
                }
                if (hasOwn(tls, "sieveRepository") && typeof tls.sieveRepository !== "string") {
                    errors.push("tls.sieveRepository must be a string");
                }
                if (hasOwn(tls, "sendToHosts")) {
                    if (!Array.isArray(tls.sendToHosts)) {
                        errors.push("tls.sendToHosts must be an array");
                    } else {
                        for (let i = 0; i < tls.sendToHosts.length; i++) {
                            const entry = tls.sendToHosts[i];
                            if (
                                !Array.isArray(entry) ||
                                entry.length !== 2 ||
                                typeof entry[0] !== "string" ||
                                typeof entry[1] !== "string"
                            ) {
                                errors.push(`tls.sendToHosts[${i}] must be a [string, string] pair`);
                            }
                        }
                    }
                }
            }
        }

        if (hasOwn(data, "keys")) {
            if (!isPlainObject(data.keys)) {
                errors.push("keys must be a plain object");
            } else {
                const keyNames = Object.keys(data.keys);
                for (let i = 0; i < keyNames.length; i++) {
                    const k = keyNames[i];
                    const binding = data.keys[k];
                    if (typeof binding !== "string") {
                        errors.push(`keys.${k} must be a string`);
                    } else if (lib.shortcuts.isReserved(binding)) {
                        errors.push(`keys.${k} uses reserved shortcut "${binding}"`);
                    }
                }
            }
        }

        if (hasOwn(data, "grants")) {
            validateGrantsArray(data.grants, "grants", errors);
        }
        if (hasOwn(data, "grantUrls")) {
            validateGrantsArray(data.grantUrls, "grantUrls", errors);
        }

        if (hasOwn(data, "sieve")) {
            validateSieveMap(data.sieve, "sieve", errors);
        }
        if (hasOwn(data, "sieveBase")) {
            validateSieveRefOrMap(data.sieveBase, "sieveBase", errors);
        }
        if (hasOwn(data, "sieveBackup") && data.sieveBackup !== null) {
            validateSieveBackup(data.sieveBackup, errors);
        }
        if (hasOwn(data, "sieveMeta")) {
            if (!isPlainObject(data.sieveMeta)) {
                errors.push("sieveMeta must be a plain object");
            } else {
                const sm = data.sieveMeta;
                if (hasOwn(sm, "source") && !VALID_SIEVE_SOURCE.has(sm.source)) {
                    errors.push('sieveMeta.source must be "bundled", "remote", or "file"');
                }
                for (const strKey of ["date", "sha256", "upstreamCommit"]) {
                    if (hasOwn(sm, strKey) && sm[strKey] !== null && sm[strKey] !== undefined && typeof sm[strKey] !== "string") {
                        errors.push(`sieveMeta.${strKey} must be a string or null`);
                    }
                }
                if (hasOwn(sm, "appliedAt") && sm.appliedAt !== null && (typeof sm.appliedAt !== "number" || !Number.isFinite(sm.appliedAt) || sm.appliedAt < 0)) {
                    errors.push("sieveMeta.appliedAt must be a non-negative number or null");
                }
            }
        }

        if (hasOwn(data, "sieveUpdate")) {
            if (!isPlainObject(data.sieveUpdate)) {
                errors.push("sieveUpdate must be a plain object");
            } else {
                const su = data.sieveUpdate;
                for (const numKey of ["lastCheck", "lastApplied"]) {
                    if (hasOwn(su, numKey) && su[numKey] !== null && (typeof su[numKey] !== "number" || !Number.isFinite(su[numKey]) || su[numKey] < 0)) {
                        errors.push(`sieveUpdate.${numKey} must be a non-negative number or null`);
                    }
                }
                for (const strKey of ["etag", "lastModified"]) {
                    if (hasOwn(su, strKey) && su[strKey] !== null && typeof su[strKey] !== "string") {
                        errors.push(`sieveUpdate.${strKey} must be a string or null`);
                    }
                }
                if (hasOwn(su, "available") && typeof su.available !== "boolean") {
                    errors.push("sieveUpdate.available must be a boolean");
                }
                if (hasOwn(su, "conflicts")) {
                    if (!Array.isArray(su.conflicts)) {
                        errors.push("sieveUpdate.conflicts must be an array");
                    } else {
                        for (let i = 0; i < su.conflicts.length; i++) {
                            if (typeof su.conflicts[i] !== "string") {
                                errors.push(`sieveUpdate.conflicts[${i}] must be a string`);
                            }
                        }
                    }
                }
            }
        }

        if (hasOwn(data, "saveRules")) {
            if (!Array.isArray(data.saveRules)) {
                errors.push("saveRules must be an array");
            } else {
                for (let i = 0; i < data.saveRules.length; i++) {
                    const r = data.saveRules[i];
                    if (!isPlainObject(r) || typeof r.host !== "string" || typeof r.dir !== "string") {
                        errors.push(`saveRules[${i}] must be { host: string, dir: string }`);
                    }
                }
            }
        }

        if (hasOwn(data, "ui")) {
            if (!isPlainObject(data.ui)) {
                errors.push("ui must be a plain object");
            } else {
                if (hasOwn(data.ui, "theme") && !VALID_THEME.has(data.ui.theme)) {
                    errors.push('ui.theme must be "system", "light", or "dark"');
                }
                if (hasOwn(data.ui, "optionsSection") && typeof data.ui.optionsSection !== "string") {
                    errors.push("ui.optionsSection must be a string");
                }
            }
        }

        if (hasOwn(data, "onboarding")) {
            if (!isPlainObject(data.onboarding)) {
                errors.push("onboarding must be a plain object");
            } else if (
                hasOwn(data.onboarding, "completed") &&
                data.onboarding.completed !== null &&
                typeof data.onboarding.completed !== "string"
            ) {
                errors.push("onboarding.completed must be a version string or null");
            }
        }

        if (hasOwn(data, "md")) {
            if (!isPlainObject(data.md)) {
                errors.push("md must be a plain object");
            } else {
                if (hasOwn(data.md, "enabled") && typeof data.md.enabled !== "boolean") {
                    errors.push("md.enabled must be a boolean");
                }
                if (hasOwn(data.md, "albumMode") && !VALID_MD_ALBUM_MODE.has(data.md.albumMode)) {
                    errors.push('md.albumMode must be "visible", "current", or "all"');
                }
                if (hasOwn(data.md, "filename") && typeof data.md.filename !== "string") {
                    errors.push("md.filename must be a string");
                }
                if (hasOwn(data.md, "conflictAction") && !VALID_MD_CONFLICT_ACTION.has(data.md.conflictAction)) {
                    errors.push('md.conflictAction must be "uniquify", "overwrite", or "prompt"');
                }
                if (hasOwn(data.md, "crossSessionDedup") && typeof data.md.crossSessionDedup !== "boolean") {
                    errors.push("md.crossSessionDedup must be a boolean");
                }
            }
        }

        return { ok: errors.length === 0, errors };
    }

    function exportFile(data, opts) {
        const includeSieve = Boolean(opts && opts.includeSieve);
        const migrated = migrate(data).data;
        const exported = {
            schemaVersion: LATEST_VERSION,
            hz: deepClone(migrated.hz),
            tls: deepClone(migrated.tls),
            keys: deepClone(migrated.keys),
            grants: deepClone(migrated.grants),
            grantUrls: deepClone(migrated.grantUrls),
            saveRules: deepClone(migrated.saveRules),
            ui: deepClone(migrated.ui),
            md: deepClone(migrated.md),
        };
        if (includeSieve) {
            exported.sieve = deepClone(migrated.sieve);
        }
        return exported;
    }

    function isModExport(obj) {
        if (hasOwn(obj, "modlist")) return true;
        const hz = maybeParseJson(obj.hz);
        if (isPlainObject(hz)) {
            for (let i = 0; i < MOD_HZ_KEYS.length; i++) {
                if (hasOwn(hz, MOD_HZ_KEYS[i])) return true;
            }
            if (hz.actTrigger === "Control") return true;
        }
        const tls = maybeParseJson(obj.tls);
        if (isPlainObject(tls) && hasOwn(tls, "sieveAutoUpdate")) return true;
        const keys = maybeParseJson(obj.keys);
        if (isPlainObject(keys)) {
            for (let i = 0; i < MOD_KEY_NAMES.length; i++) {
                if (hasOwn(keys, MOD_KEY_NAMES[i])) return true;
            }
        }
        return false;
    }

    function importFile(obj) {
        let parsed = obj;
        if (typeof parsed === "string") {
            try {
                parsed = JSON.parse(parsed);
            } catch (err) {
                throw new Error(`Invalid JSON in settings import: ${err && err.message ? err.message : String(err)}`);
            }
        }
        if (!isPlainObject(parsed)) {
            throw new Error("Settings import must be a JSON object");
        }

        let hasAnyRecognized = false;
        for (let i = 0; i < RECOGNIZED_IMPORT_KEYS.length; i++) {
            if (hasOwn(parsed, RECOGNIZED_IMPORT_KEYS[i])) {
                hasAnyRecognized = true;
                break;
            }
        }
        if (!hasAnyRecognized) {
            throw new Error("Unrecognized settings export format");
        }

        const hasSieve = hasOwn(parsed, "sieve");
        const notes = [];

        if (parsed.schemaVersion !== LATEST_VERSION) {
            if (isModExport(parsed)) {
                notes.push("Detected Imagus mod export; migrated to BAIM schema v1");
            } else {
                notes.push("Detected Imagus Reborn export; migrated to BAIM schema v1");
            }
        }

        const migrated = migrate(parsed);
        for (let i = 0; i < migrated.notes.length; i++) {
            notes.push(migrated.notes[i]);
        }

        const out = migrated.data;
        if (!hasSieve) {
            delete out.sieve;
        }
        if (!hasOwn(parsed, "sieveBase")) {
            delete out.sieveBase;
        }
        if (!hasOwn(parsed, "sieveBackup")) {
            delete out.sieveBackup;
        }
        if (!hasOwn(parsed, "sieveMeta")) {
            delete out.sieveMeta;
        }
        if (!hasOwn(parsed, "sieveUpdate")) {
            delete out.sieveUpdate;
        }
        if (!hasOwn(parsed, "onboarding")) {
            delete out.onboarding;
        }

        return { data: out, notes };
    }

    lib.schema = Object.freeze({
        LATEST_VERSION,
        defaults,
        migrate,
        validate,
        exportFile,
        importFile,
    });
})(globalThis);
