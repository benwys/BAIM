const pending = new Map();
const operations = new Set(["play", "pause", "seek", "volume", "rate", "loop", "controls", "pip", "capture", "dispose"]);
const events = new Set([
    "ready", "loadedmetadata", "playing", "timeupdate", "volumechange", "speedselected", "ended", "error", "key", "wheel", "capture",
]);

export function openPlayer(message, sender, hz) {
    const tabId = sender?.tab?.id;
    const frameId = sender?.frameId ?? 0;
    if (!Number.isInteger(tabId)) return { error: "no_tab" };

    const src = typeof message.src === "string" && URL.parse(message.src);
    if (!src || (src.protocol !== "http:" && src.protocol !== "https:")) return { error: "invalid_url" };
    const { type, volume, muted, rate, loop, startTime } = message;
    const token = Array.from(crypto.getRandomValues(new Uint8Array(16)),
        byte => byte.toString(16).padStart(2, "0")).join("");
    const session = {
        tabId, frameId,
        settings: {
            src: src.href,
            type: typeof type === "string" ? type : undefined,
            volume: Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 1,
            muted: muted === true,
            rate: Number.isFinite(rate) ? Math.max(0.05, Math.min(16, rate)) : 1,
            loop: loop === true,
            startTime: Number.isFinite(startTime) ? Math.max(0, startTime) : 0,
        },
        timer: setTimeout(() => dispose(token, session), 3000),
    };
    // Only the background supplies display preferences. Never forward a caller's options.
    if (hz) {
        session.settings.hideControlsDelay = hz.hideControlsDelay;
        session.settings.mediaVolOrient = hz.mediaVolOrient;
    }
    pending.set(token, session);
    return { token };
}

function dispose(token, session, disconnected) {
    if (session.closed) return;
    session.closed = true;
    pending.delete(token);
    clearTimeout(session.timer);
    for (const port of [session.host, session.player]) {
        if (port && port !== disconnected) port.disconnect();
    }
}

function relay(token, session, port, message) {
    if (!port || session.closed) return;
    try {
        port.postMessage(message);
    } catch {
        // The frame can navigate before Firefox delivers its disconnect event.
        dispose(token, session);
    }
}

export function onPlayerConnect(port) {
    const prefix = /^(player-host|player):/.exec(port.name);
    if (!prefix) return;
    const token = port.name.slice(prefix[0].length);
    const session = pending.get(token);
    const sender = port.sender;
    if (!session || sender?.tab?.id !== session.tabId) {
        port.disconnect();
        return;
    }
    const host = prefix[1] === "player-host";
    const side = host ? "host" : "player";
    const validSender = host ? (sender.frameId ?? 0) === session.frameId
        : sender.frameId > 0 && sender.url === browser.runtime.getURL("player/player.html") + "#" + token;
    if (!validSender || session[side]) {
        port.disconnect();
        return;
    }

    session[side] = port;
    port.onDisconnect.addListener(() => dispose(token, session, port));
    port.onMessage.addListener(message => {
        if (host && operations.has(message?.op)) {
            if (message.op === "dispose" && !session.player) dispose(token, session);
            else relay(token, session, session.player, message);
        } else if (!host && events.has(message?.ev)) {
            relay(token, session, session.host, message);
        }
    });
    if (session.host && session.player) {
        // The paired ports retain the session. Removing it consumes the token.
        pending.delete(token);
        clearTimeout(session.timer);
        relay(token, session, session.player, { op: "init", ...session.settings });
    }
}
