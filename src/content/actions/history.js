"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    let loggedMissingPermission = false;

    Object.assign(PVI, {
        history: function (manual) {
            if (!PVI.CNT || !PVI.TRG) return;
            if (runtime.cfg.current?.incognito || browser?.extension?.inIncognitoContext) return;
            if (manual) {
                runtime.cfg.current.hz.history = !runtime.cfg.current.hz.history;
                return;
            }
            const isManual = manual !== undefined;
            if (!isManual && PVI.TRG.IMGS_nohistory) return;

            let album;
            if (PVI.TRG.IMGS_album) {
                album = PVI.stack[PVI.TRG.IMGS_album];
                if (album && !isManual && (album.in_history || (album.length > 4 && album[0] === 1))) return;
            }

            let url = "";
            let n = PVI.TRG;
            let i = 0;
            do {
                if (n.localName !== "a") continue;
                url = n.href;
                if (url && url.baseVal) url = url.baseVal;
                break;
            } while (++i < 5 && (n = n.parentNode) && n.nodeType === 1);

            if (!url) return;
            runtime.messaging.send({ cmd: "history_add", url, toggle: isManual }).then(result => {
                if (result?.ok) {
                    if (album) album.in_history = !album.in_history;
                    return;
                }
                if (result?.error === "no_permission") {
                    if (isManual) {
                        PVI.showMsg(runtime.i18n._("HISTORY_NO_PERMISSION"));
                    } else if (!loggedMissingPermission) {
                        loggedMissingPermission = true;
                        console.warn("[BAIM history] permission missing");
                    }
                    return;
                }
                if (result?.error) {
                    console.warn("[BAIM history] Failed to update history", result.message || result.error);
                }
            });
        },
    });
})();
