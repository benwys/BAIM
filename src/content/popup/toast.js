"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { doc } = runtime.state;

    Object.assign(PVI, {
        showMsg: function(text) {
            if (PVI.iFrame) {
                runtime.messaging.send({ cmd: "from_frame", message: text });
                return;
            }
            if (!PVI.MSG) return;
            const msg = doc.createElement("p");
            msg.classList.add("imagus-message");
            msg.textContent = text;
            PVI.MSG.appendChild(msg);
            runtime.lifecycle.timeout(() => msg.remove(), 10_000);
        },
    });
})();
