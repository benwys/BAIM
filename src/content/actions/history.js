"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;

    Object.assign(PVI, {
        history: function (manual) {
            var url, i, n;
            if (!PVI.CNT || !PVI.TRG || chrome?.extension?.inIncognitoContext) return;
            if (manual) {
                runtime.cfg.current.hz.history = !runtime.cfg.current.hz.history;
                return;
            }
            manual = manual !== undefined;
            if (!manual && PVI.TRG.IMGS_nohistory) return;
            if (PVI.TRG.IMGS_album) {
                url = PVI.stack[PVI.TRG.IMGS_album] || '';
                if (!manual && (url.in_history || (url.length > 4 && url[0] === 1))) return;
                url.in_history = !url.in_history;
            }
            n = PVI.TRG;
            i = 0;
            do {
                if (n.localName !== "a") continue;
                url = n.href;
                if (url && url.baseVal) url = url.baseVal;
                break;
            } while (++i < 5 && (n = n.parentNode) && n.nodeType === 1);
            if (url) runtime.messaging.send({ cmd: "history_add", url, toggle: manual });
        },
    });
})();
