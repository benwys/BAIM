"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;

    Object.assign(PVI, {
        tbarClick: function (e) {
            const action = e.target.closest("[data-action]")?.dataset?.action;
            if (e.type === "mousedown") {
                if (e.button === 1 && action === "open") {
                    runtime.open.openTab(e);
                }
                return runtime.dom.pdsp(e);
            }

            switch (action) {
                case "hide":
                    PVI.TBAR.style.display = "none";
                    break;
                case "gallery":
                    PVI.gallery();
                    break;
                case "download":
                    runtime.download.download();
                    break;
                case "goto":
                    PVI.key_action({ which: 35, shiftKey: true });
                    break;
                case "preferences":
                    runtime.messaging.send({ cmd: "options" });
                    break;
                case "rotate":
                    runtime.zoom.rotate(true);
                    break;
                case "open":
                    runtime.open.openTab(e);
                    break;
                case "copy":
                    runtime.clipboard.copyUrls(e);
                    break;
                case "copy_caption":
                    runtime.clipboard.copyUrls(e, true);
                    break;
                case "copy_image":
                    runtime.clipboard.copyImg();
                    break;
                default:
                    break;
            }
            runtime.dom.pdsp(e);
        },
    });
})();
