"use strict";

(function (root) {
    const baim = root.BAIM && typeof root.BAIM === "object" ? root.BAIM : (root.BAIM = {});
    const lib = baim.lib && typeof baim.lib === "object" ? baim.lib : (baim.lib = {});

    const livePreferences = new Set([
        "ui.theme", "hz.lockedZoom", "hz.galleryGridSize", "hz.mediaVolume", "hz.videoLoop", "hz.videoRate",
        "hz.scrollDelay", "hz.zoomStep", "hz.zoomInHover", "hz.fzExitTo", "hz.albumStep", "hz.preloadAlbum",
        "hz.slideshowSec", "hz.wheelVolume", "hz.toastMs", "hz.reduceMotion", "hz.videoRememberVolume",
    ]);

    const REQUEST = Object.freeze(new Set([
        "hello",
        "rule_code",
        "resolve",
        "resolve_in_page",
        "transform_async",
        "inject_videojs",
        "player_open",
        "get_asset",
        "download",
        "history_add",
        "site_toggle",
        "ignore_url",
        "prefs_get",
        "prefs_patch",
        "sieve_check",
        "sieve_preview",
        "sieve_apply",
        "sieve_undo",
    ]));

    const NOTIFY = Object.freeze(new Set([
        "download_state",
        "open",
        "open_failed",
        "options",
        "prefs_changed",
        "reinit",
        "enable",
        "disable",
        "ignore_element",
        "from_frame",
        "to_frame",
    ]));

    const msg = Object.freeze({
        HELLO: "hello",
        RULE_CODE: "rule_code",
        RESOLVE: "resolve",
        RESOLVE_IN_PAGE: "resolve_in_page",
        TRANSFORM_ASYNC: "transform_async",
        INJECT_VIDEOJS: "inject_videojs",
        PLAYER_OPEN: "player_open",
        GET_ASSET: "get_asset",
        DOWNLOAD: "download",
        DOWNLOAD_STATE: "download_state",
        OPEN: "open",
        OPEN_FAILED: "open_failed",
        OPEN_OPTIONS: "options",
        HISTORY_ADD: "history_add",
        SITE_TOGGLE: "site_toggle",
        IGNORE_URL: "ignore_url",
        PREFS_GET: "prefs_get",
        PREFS_PATCH: "prefs_patch",
        PREFS_CHANGED: "prefs_changed",
        REINIT: "reinit",
        ENABLE: "enable",
        DISABLE: "disable",
        IGNORE_ELEMENT: "ignore_element",
        FROM_FRAME: "from_frame",
        TO_FRAME: "to_frame",
        SIEVE_CHECK: "sieve_check",
        SIEVE_PREVIEW: "sieve_preview",
        SIEVE_APPLY: "sieve_apply",
        SIEVE_UNDO: "sieve_undo",
        isLivePreference: key => livePreferences.has(key) || key.startsWith("md."),
        REQUEST,
        NOTIFY,
    });

    lib.msg = msg;
})(globalThis);
