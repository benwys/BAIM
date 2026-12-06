"use strict";
(() => {
    const BAIM = globalThis.BAIM ||= {};
    BAIM.content = {
        cfg: {},
        i18n: {},
        messaging: {},
        dom: {},
        geometry: {},
        clipboard: {},
        runtime: {},
        find: {},
        resolve: {},
        create: {},
        show: {},
        zoom: {},
        video: {},
        download: {},
        open: {},
        mouse: {},
        wheel: {},
        frames: {},
        keyboard: {},
        state: { win: window, doc: document },
    };
    const runtime = BAIM.content;
    const { win, doc } = runtime.state;

    Object.assign(runtime.state, {
        wheelRAF: null,
        wheelDeltaAccum: 0,
        albumDeltaAccum: 0,
        wheelLastXY: undefined,
        albumDeltaTimer: undefined,
        lastZoomScrollTime: 0,
        mdownstart: undefined,
        winW: undefined,
        winH: undefined,
        topWinW: undefined,
        topWinH: undefined,
        rgxHash: /#(?![?!].).*/,
        rgxIsSVG: /\.svgz?$/i,
        frameToken: crypto.getRandomValues(new Uint32Array(2)).join("."),
        settingsRequest: undefined,
        RESIZE_MODE: {
            FIT:      "fit",
            ORIG:     "orig",
            FITW:     "fitw",
            FITH:     "fith",
            FITBOTH:  "fitboth",
            ZOOMLOCK: "zoomlock",
        },
    });

    const PVI = BAIM.pvi = {
        TRG: null,
        DIV: null,
        IMG: null,
        CAP: null,
        HLP: doc.createElement("a"),
        anim: {},
        stack: {},
        timers: {},
        resolving: [],
        lastTRGStyle: { cursor: null, outline: null },
        iFrame: undefined,
        state: null,
        galleryState: 0,
        rgxHTTPs: /^https?:\/\/(?:www\.)?/,
        pageProtocol: win.location.protocol.replace(/^(?!https?:).+/, "http:"),
        palette: {
            load: "rgb(255, 255, 255)",
            R_load: "rgb(255, 204, 204)",
            res: "rgb(222, 255, 205)",
            R_res: "rgb(255, 234, 128)",
            R_js: "rgb(200, 200, 200)",
            pile_fg: "#000",
            pile_bg: "rgb(255, 255, 0)",
        },
        capturedMoveEvent: null,
    };

    Object.assign(PVI, {
        setState: function (state, force) {
            if (PVI.state !== -1 || force) {
                PVI.state = state;
                if (PVI.frameId !== undefined) {
                    runtime.messaging.send({ cmd: "to_frame", frameId: PVI.frameId, state: PVI.state });
                }
            }
        },
    });
})();
