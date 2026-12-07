export function openPlayer() {
    return { error: "player_unavailable" };
}

export function onPlayerConnect(port) {
    if (/^player(?:-host)?:/.test(port.name)) port.disconnect();
}
