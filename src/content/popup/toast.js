"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { doc } = runtime.state;

    const DEFAULT_TOAST_MS = 2500;

    function toastDurationMs() {
        const raw = runtime.cfg.current?.hz?.toastMs;
        if (raw === undefined || raw === null) return DEFAULT_TOAST_MS;
        const duration = Number(raw);
        return Number.isFinite(duration) ? Math.max(0, Math.round(duration)) : DEFAULT_TOAST_MS;
    }

    Object.assign(PVI, {
        showMsg: function(text) {
            const duration = toastDurationMs();
            if (duration === 0) return;
            if (PVI.iFrame) {
                runtime.messaging.send({ cmd: "from_frame", message: text });
                return;
            }
            if (!PVI.MSG) return;
            const msg = doc.createElement("p");
            msg.classList.add("imagus-message");
            msg.setAttribute("role", "status");
            msg.style.setProperty("--baim-toast-ms", `${duration}ms`);
            msg.textContent = text;
            PVI.MSG.appendChild(msg);
            runtime.lifecycle.timeout(() => msg.remove(), duration);
        },
    });
})();
