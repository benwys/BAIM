import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { SRC_DIR } from './helpers/load-shared.mjs';

const PLAYER_BG_PATH = join(SRC_DIR, 'background', 'player.mjs');
const EXT_ORIGIN = 'moz-extension://baim-s1-unit-test';

function makeMockPort(name, sender) {
  const msgListeners = new Set();
  const discListeners = new Set();
  const port = {
    name,
    sender,
    sent: [],
    disconnected: false,
    onMessage: {
      addListener: fn => msgListeners.add(fn),
      removeListener: fn => msgListeners.delete(fn),
    },
    onDisconnect: {
      addListener: fn => discListeners.add(fn),
      removeListener: fn => discListeners.delete(fn),
    },
    postMessage(msg) {
      if (this.disconnected) throw new Error('Port is disconnected');
      this.sent.push(structuredClone(msg));
    },
    disconnect() {
      if (this.disconnected) return;
      this.disconnected = true;
    },
    emitMessage(msg) {
      for (const fn of [...msgListeners]) fn(structuredClone(msg), this);
    },
    emitDisconnect() {
      this.disconnected = true;
      for (const fn of [...discListeners]) fn(this);
    },
  };
  return port;
}

async function loadPlayerModule(t) {
  assert.equal(existsSync(PLAYER_BG_PATH), true, 'src/background/player.mjs must exist.');
  const origBrowser = globalThis.browser;
  globalThis.browser = {
    runtime: {
      getURL: path => `${EXT_ORIGIN}/${String(path).replace(/^\/+/, '')}`,
    },
  };
  t.after(() => {
    if (origBrowser === undefined) delete globalThis.browser;
    else globalThis.browser = origBrowser;
  });

  const mod = await import(`${pathToFileURL(PLAYER_BG_PATH).href}?v=${Date.now()}-${Math.random()}`);
  assert.equal(typeof mod.openPlayer, 'function', 'player.mjs must export openPlayer.');
  assert.equal(typeof mod.onPlayerConnect, 'function', 'player.mjs must export onPlayerConnect.');
  return mod;
}

describe('S1 §4.4: background/player.mjs token pairing and port relay (W4-A)', () => {
  test('openPlayer issues 32-hex token; onPlayerConnect enforces tab/frame/URL/single-use and relays messages', async t => {
    const mod = await loadPlayerModule(t);

    const payload = {
      src: 'http://127.0.0.1:12345/hls/clip.m3u8',
      type: 'application/x-mpegURL',
      volume: 0.4,
      muted: false,
      rate: 1.25,
      loop: true,
      startTime: 1.5,
    };
    const hostSender = { tab: { id: 7 }, frameId: 0 };
    const opened = await mod.openPlayer(payload, hostSender);
    assert(opened?.token, `S1 §4.4: openPlayer must return { token }, got ${JSON.stringify(opened)}`);

    const { token } = opened;
    assert.match(token, /^[0-9a-f]{32}$/, `S1 §4.4: Token must be 32 lowercase hex chars, got ${JSON.stringify(token)}`);

    // Unknown token must disconnect immediately for both host and player ports.
    const unknownHost = makeMockPort(`player-host:${'0'.repeat(32)}`, hostSender);
    mod.onPlayerConnect(unknownHost);
    assert.equal(unknownHost.disconnected, true, 'Unknown host token must disconnect.');

    const unknownPlayer = makeMockPort(`player:${'0'.repeat(32)}`, {
      tab: { id: 7 },
      frameId: 5,
      url: `${EXT_ORIGIN}/player/player.html#${'0'.repeat(32)}`,
    });
    mod.onPlayerConnect(unknownPlayer);
    assert.equal(unknownPlayer.disconnected, true, 'Unknown player token must disconnect.');

    // Wrong host tab or wrong host frameId must be rejected without consuming the token.
    const wrongHostTab = makeMockPort(`player-host:${token}`, { tab: { id: 99 }, frameId: 0 });
    mod.onPlayerConnect(wrongHostTab);
    assert.equal(wrongHostTab.disconnected, true, 'Host port from wrong tab must disconnect.');

    const wrongHostFrame = makeMockPort(`player-host:${token}`, { tab: { id: 7 }, frameId: 3 });
    mod.onPlayerConnect(wrongHostFrame);
    assert.equal(wrongHostFrame.disconnected, true, 'Host port from wrong frameId must disconnect.');

    // Valid host port connects cleanly.
    const hostPort = makeMockPort(`player-host:${token}`, hostSender);
    mod.onPlayerConnect(hostPort);
    assert.equal(hostPort.disconnected, false, 'Valid host port must stay connected.');

    // Wrong player tab, top-frame player (frameId=0), and wrong player URL must all disconnect.
    const wrongPlayerTab = makeMockPort(`player:${token}`, {
      tab: { id: 99 },
      frameId: 5,
      url: `${EXT_ORIGIN}/player/player.html#${token}`,
    });
    mod.onPlayerConnect(wrongPlayerTab);
    assert.equal(wrongPlayerTab.disconnected, true, 'Player port from wrong tab must disconnect.');

    const topFramePlayer = makeMockPort(`player:${token}`, {
      tab: { id: 7 },
      frameId: 0,
      url: `${EXT_ORIGIN}/player/player.html#${token}`,
    });
    mod.onPlayerConnect(topFramePlayer);
    assert.equal(topFramePlayer.disconnected, true, 'Player port in top frame (frameId=0) must disconnect.');

    const wrongUrlPlayer = makeMockPort(`player:${token}`, {
      tab: { id: 7 },
      frameId: 5,
      url: `${EXT_ORIGIN}/options/options.html#${token}`,
    });
    mod.onPlayerConnect(wrongUrlPlayer);
    assert.equal(wrongUrlPlayer.disconnected, true, 'Player port from wrong extension URL must disconnect.');

    // Valid player port pairs and immediately receives { op: 'init', ... }.
    const playerPort = makeMockPort(`player:${token}`, {
      tab: { id: 7 },
      frameId: 5,
      url: `${EXT_ORIGIN}/player/player.html#${token}`,
    });
    mod.onPlayerConnect(playerPort);
    assert.equal(playerPort.disconnected, false, 'Valid player port must pair and stay connected.');
    assert.deepEqual(
      playerPort.sent[0],
      { op: 'init', ...payload },
      `Paired player must first receive init payload, got ${JSON.stringify(playerPort.sent)}`,
    );

    // Reused token must be rejected for both player and host ports.
    const reusedPlayer = makeMockPort(`player:${token}`, {
      tab: { id: 7 },
      frameId: 6,
      url: `${EXT_ORIGIN}/player/player.html#${token}`,
    });
    mod.onPlayerConnect(reusedPlayer);
    assert.equal(reusedPlayer.disconnected, true, 'Reused player token must disconnect.');

    const reusedHost = makeMockPort(`player-host:${token}`, hostSender);
    mod.onPlayerConnect(reusedHost);
    assert.equal(reusedHost.disconnected, true, 'Reused host token must disconnect.');

    // Bidirectional relay works in both directions.
    hostPort.emitMessage({ op: 'rate', value: 1.5 });
    assert.deepEqual(playerPort.sent.at(-1), { op: 'rate', value: 1.5 },
      'Host command must relay to player port.');

    playerPort.emitMessage({ ev: 'timeupdate', currentTime: 0.75 });
    assert.deepEqual(hostPort.sent.at(-1), { ev: 'timeupdate', currentTime: 0.75 },
      'Player event must relay to host port.');

    // Disconnect on one side disconnects the peer and cleans up the session.
    hostPort.emitDisconnect();
    assert.equal(playerPort.disconnected, true, 'Disconnecting host port must disconnect player port.');

    const afterCleanup = makeMockPort(`player:${token}`, {
      tab: { id: 7 },
      frameId: 5,
      url: `${EXT_ORIGIN}/player/player.html#${token}`,
    });
    mod.onPlayerConnect(afterCleanup);
    assert.equal(afterCleanup.disconnected, true, 'Token must remain invalid after cleanup.');
  });

  test('B10: player.mjs relays capture op and capture/error replies across paired ports', {
    todo: 'B10: awaiting sync onto V2-W1-P capture op (Q86)',
  }, async t => {
    const mod = await loadPlayerModule(t);
    const hostSender = { tab: { id: 12 }, frameId: 0 };
    const { token } = await mod.openPlayer({
      src: 'http://127.0.0.1:12345/hls/clip.m3u8',
      type: 'application/x-mpegURL',
    }, hostSender);

    const hostPort = makeMockPort(`player-host:${token}`, hostSender);
    const playerPort = makeMockPort(`player:${token}`, {
      tab: { id: 12 },
      frameId: 5,
      url: `${EXT_ORIGIN}/player/player.html#${token}`,
    });
    mod.onPlayerConnect(hostPort);
    mod.onPlayerConnect(playerPort);

    hostPort.emitMessage({ op: 'capture', reqId: 1 });
    assert.deepEqual(playerPort.sent.at(-1), { op: 'capture', reqId: 1 },
      'B10: Host capture op must relay to player port.');

    playerPort.emitMessage({ ev: 'capture', reqId: 1, width: 320, height: 180, blob: { size: 1234, type: 'image/png' } });
    assert.deepEqual(hostPort.sent.at(-1), { ev: 'capture', reqId: 1, width: 320, height: 180, blob: { size: 1234, type: 'image/png' } },
      'B10: Player capture reply must relay to host port.');

    playerPort.emitMessage({ ev: 'error', op: 'capture', reqId: 2, code: 'over_budget' });
    assert.deepEqual(hostPort.sent.at(-1), { ev: 'error', op: 'capture', reqId: 2, code: 'over_budget' },
      'B10: Player capture error must relay to host port.');

    hostPort.emitDisconnect();
  });
});
