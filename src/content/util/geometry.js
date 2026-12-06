"use strict";
(() => {
    const runtime = BAIM.content;
    const { doc } = runtime.state;

    var viewportDimensions = function (targetDoc) {
        var d = targetDoc || doc;
        d = (d.compatMode === "BackCompat" && d.body) || d.documentElement;
        var w = d.clientWidth;
        var h = d.clientHeight;
        if (targetDoc) return { width: w, height: h };
        if (w === runtime.state.winW && h === runtime.state.winH) return;
        runtime.state.winW = w;
        runtime.state.winH = h;
        runtime.state.topWinW = w;
        runtime.state.topWinH = h;
    };

    Object.assign(runtime.geometry, { viewportDimensions });
})();
