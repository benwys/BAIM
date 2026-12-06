"use strict";
(() => {
    const runtime = BAIM.content;

    const _ = function (msg) {
        return runtime.cfg.current?.messages?.[msg] || msg;
    };

    Object.assign(runtime.i18n, { _ });
})();
