"use strict";

(function (root) {
    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    if (!baim.lib || typeof baim.lib !== "object") {
        baim.lib = {};
    }
    if (!baim.content || typeof baim.content !== "object") {
        baim.content = {};
    }
    if (!baim.debug || typeof baim.debug !== "object") {
        baim.debug = {};
    }
})(globalThis);
