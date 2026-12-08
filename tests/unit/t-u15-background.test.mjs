import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { bootBackground, EXT_ORIGIN } from './helpers/fake-browser.mjs';
import { SRC_DIR } from './helpers/load-shared.mjs';

function makeStreamResponse(chunks, { status = 200, headers = {}, url = '' } = {}) {
  let cancelled = false;
  let idx = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (idx >= chunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(chunks[idx++]);
    },
    cancel() {
      cancelled = true;
    },
  });
  const resp = new Response(body, { status, headers });
  if (url) {
    Object.defineProperty(resp, 'url', { value: url, configurable: true });
  }
  return { resp, wasCancelled: () => cancelled };
}

function defaultSeedStorage() {
  const sieve = {
    '2026-12-06': { link: '^sieve_date$' },
    TEST_RES: {
      link: '^example\\.test/post/(\\d+)$',
      res: ':\nreturn "https://cdn.example.test/" + $[1] + ".png";',
    },
    TEST_IMG: {
      link: '^example\\.test/img/(\\d+)$',
      to: 'https://cdn.example.test/$1.jpg',
    },
  };
  return {
    schemaVersion: 1,
    sieve,
    sieveBase: structuredClone(sieve),
    sieveMeta: {
      source: 'bundled',
      date: '2026-12-06',
      sha256: 'a'.repeat(64),
      appliedAt: 1700000000000,
    },
    tls: {
      autoUpdateSieve: false,
      sieveConsent: false,
      sieveRepository: 'https://raw.githubusercontent.com/kuzn123/Imagus-Sieve-RuBoard/master/update.txt',
    },
  };
}

function installTimeoutSpy(t) {
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  const origAbortTimeout = AbortSignal.timeout;
  const recorded = [];
  const pendingHandles = new Set();

  globalThis.setTimeout = function spiedSetTimeout(fn, ms = 0, ...args) {
    const handle = origSetTimeout(() => {
      pendingHandles.delete(handle);
      fn(...args);
    }, ms);
    if (Number(ms) >= 5_000) {
      handle.unref?.();
      pendingHandles.add(handle);
      recorded.push({
        source: 'setTimeout',
        ms: Number(ms),
        fire() {
          pendingHandles.delete(handle);
          origClearTimeout(handle);
          fn(...args);
        },
      });
    }
    return handle;
  };
  globalThis.clearTimeout = function spiedClearTimeout(handle) {
    pendingHandles.delete(handle);
    return origClearTimeout(handle);
  };
  AbortSignal.timeout = function spiedAbortTimeout(ms) {
    const ctrl = new AbortController();
    const handle = origSetTimeout(() => {
      pendingHandles.delete(handle);
      ctrl.abort(new DOMException('The operation timed out.', 'TimeoutError'));
    }, ms);
    handle.unref?.();
    pendingHandles.add(handle);
    recorded.push({
      source: 'AbortSignal.timeout',
      ms: Number(ms),
      fire() {
        pendingHandles.delete(handle);
        origClearTimeout(handle);
        ctrl.abort(new DOMException('The operation timed out.', 'TimeoutError'));
      },
    });
    return ctrl.signal;
  };

  t.after(() => {
    for (const h of pendingHandles) origClearTimeout(h);
    pendingHandles.clear();
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
    AbortSignal.timeout = origAbortTimeout;
  });

  return recorded;
}

describe('T-U15: fake-browser harness isolation (F75)', () => {
  test('F75: calling bootBackground twice on one test context restores true process globals on teardown', async t => {
    const preBrowser = globalThis.browser;
    const preFetch = globalThis.fetch;
    const preBaim = globalThis.BAIM;
    const preWarn = console.warn;
    const preError = console.error;
    const preInfo = console.info;

    await t.test('inner double boot', async st => {
      await bootBackground(st, { initialStorage: defaultSeedStorage() });
      await bootBackground(st, { initialStorage: defaultSeedStorage() });
      assert.notEqual(globalThis.fetch, preFetch);
    });

    assert.equal(globalThis.browser, preBrowser, 'F75: globalThis.browser must be restored.');
    assert.equal(globalThis.fetch, preFetch, 'F75: globalThis.fetch must be restored.');
    assert.equal(globalThis.BAIM, preBaim, 'F75: globalThis.BAIM must be restored.');
    assert.equal(console.warn, preWarn, 'F75: console.warn must be restored.');
    assert.equal(console.error, preError, 'F75: console.error must be restored.');
    assert.equal(console.info, preInfo, 'F75: console.info must be restored.');
  });
});

describe('T-U15: background/main.mjs lifecycle, ready gate, routing, history, open (SPEC §2.4, §4, Q2)', () => {
  test('registers all SPEC §2.4 top-level listeners synchronously and gates requests on ready', async t => {
    const bg = await bootBackground(t, { waitReady: false, initialStorage: defaultSeedStorage() });

    // Every SPEC §2.4 listener must already be attached synchronously at module load.
    assert(bg.browser.runtime.onMessage.listeners.size >= 1, 'runtime.onMessage must register synchronously.');
    assert(bg.browser.runtime.onInstalled.listeners.size >= 1, 'runtime.onInstalled must register synchronously.');
    assert(bg.browser.runtime.onConnect.listeners.size >= 1, 'runtime.onConnect must register synchronously.');
    assert(bg.browser.menus.onClicked.listeners.size >= 1, 'menus.onClicked must register synchronously.');
    assert(bg.browser.browserAction.onClicked.listeners.size >= 1, 'browserAction.onClicked must register synchronously.');
    assert(bg.browser.tabs.onUpdated.listeners.size >= 1, 'tabs.onUpdated must register synchronously.');
    assert(bg.browser.tabs.onRemoved.listeners.size >= 1, 'tabs.onRemoved must register synchronously.');
    assert(bg.browser.downloads.onChanged.listeners.size >= 1, 'downloads.onChanged must register synchronously.');
    assert(bg.browser.alarms.onAlarm.listeners.size >= 1, 'alarms.onAlarm must register synchronously.');
    assert(bg.browser.permissions.onAdded.listeners.size >= 1, 'permissions.onAdded must register synchronously.');
    assert(bg.browser.permissions.onRemoved.listeners.size >= 1, 'permissions.onRemoved must register synchronously.');

    // REQUEST returns Promise; NOTIFY returns undefined (D18).
    const reqRet = bg.sendMessage({ cmd: 'hello' }, bg.contentSender(1, 0));
    assert.equal(typeof reqRet?.then, 'function', 'REQUEST command must return a Promise.');
    const hello = await reqRet;
    assert.equal(hello.enabled, true);
    assert.equal(hello.isTop, true);
    assert.equal(hello.frameId, 0);
    assert.equal(hello.incognito, false);
    assert.equal(typeof hello.app?.version, 'string');
    assert(Array.isArray(hello.prefs?.sieve), 'hello must deliver compiled sieve array.');
    // hello must strip `res` code from rules (SPEC §4).
    for (const rule of hello.prefs.sieve) {
      assert.equal(typeof rule.res === 'string' && rule.res.startsWith(':'), false,
        'hello must omit JS res code from compiled rules.');
    }

    const notifyRet = bg.sendMessage({ cmd: 'options' }, bg.contentSender(1, 0));
    assert.equal(notifyRet, undefined, 'NOTIFY command must return undefined (D18).');
    await new Promise(r => setTimeout(r, 20));
    assert(bg.calls.openOptionsPage >= 1, 'options NOTIFY must call runtime.openOptionsPage().');
  });

  test('ready failure sets ! badge, logs error, and replies { error: "not_ready" } to requests', async t => {
    const bg = await bootBackground(t, {
      waitReady: false,
      allowNotReady: true,
      extensionFiles: { 'data/sieve.json': new Error('simulated corrupt bundle') },
    });
    // Force initial storage read failure too so startup cannot recover.
    bg.failNextStorageGet(new Error('storage unavailable'));

    const res = await bg.sendMessage({ cmd: 'prefs_get', keys: ['hz'] }, bg.optionsSender);
    assert.equal(res?.error, 'not_ready', `Expected not_ready on startup failure, got ${JSON.stringify(res)}`);
    const badge = await bg.browser.browserAction.getBadgeText({});
    assert.equal(badge, '!', 'Ready failure must set browserAction badge to "!".');
    assert(bg.calls.consoleLogs.length > 0, 'Ready failure must log an error.');
  });

  test('get_asset enforces allow-list; inject_videojs injects once per (frameId, frameToken); frame relay works', async t => {
    const bg = await bootBackground(t, { initialStorage: defaultSeedStorage() });

    const styles = await bg.sendMessage({ cmd: 'get_asset', name: 'styles.css' }, bg.contentSender(1, 0));
    assert(typeof styles?.text === 'string' && styles.text.length > 0, 'get_asset(styles.css) must return text.');

    const vjsCss = await bg.sendMessage({ cmd: 'get_asset', name: 'videojs.css' }, bg.contentSender(1, 0));
    assert(typeof vjsCss?.text === 'string' && vjsCss.text.length > 0, 'get_asset(videojs.css) must return text.');

    const forbidden = await bg.sendMessage({ cmd: 'get_asset', name: '../manifest.json' }, bg.contentSender(1, 0));
    assert(forbidden?.error, `get_asset must reject non-allowlisted asset, got ${JSON.stringify(forbidden)}`);

    // inject_videojs deduplicates per (frameId, frameToken) and re-injects on new frameToken.
    const inj1 = await bg.sendMessage({ cmd: 'inject_videojs', frameToken: 'tok-A' }, bg.contentSender(1, 2));
    assert.equal(inj1?.ok, true);
    const countAfter1 = bg.calls.executeScript.length;
    assert(countAfter1 >= 1, 'First inject_videojs must call tabs.executeScript.');

    const inj2 = await bg.sendMessage({ cmd: 'inject_videojs', frameToken: 'tok-A' }, bg.contentSender(1, 2));
    assert.equal(inj2?.ok, true);
    assert.equal(bg.calls.executeScript.length, countAfter1,
      'Duplicate inject_videojs with same (frameId, frameToken) must not re-inject.');

    const inj3 = await bg.sendMessage({ cmd: 'inject_videojs', frameToken: 'tok-B' }, bg.contentSender(1, 2));
    assert.equal(inj3?.ok, true);
    assert(bg.calls.executeScript.length > countAfter1,
      'inject_videojs with a new frameToken (navigated frame) must inject again.');

    // from_frame / to_frame relay returns undefined and forwards to tab.
    bg.calls.tabMessages.length = 0;
    const relayRet = bg.sendMessage({ cmd: 'from_frame', data: { ping: 1 } }, bg.contentSender(1, 2));
    assert.equal(relayRet, undefined);
    await new Promise(r => setTimeout(r, 20));
    assert(bg.calls.tabMessages.some(m => m.tabId === 1), 'from_frame must relay message to tab.');
  });

  test('history_add enforces incognito guard (D38) and optional history permission (P7)', async t => {
    const bg = await bootBackground(t, {
      initialStorage: defaultSeedStorage(),
      tabs: [
        { id: 1, windowId: 1, index: 0, active: true, url: 'https://example.test/', incognito: false, cookieStoreId: 'firefox-default' },
        { id: 2, windowId: 2, index: 0, active: true, url: 'https://example.test/', incognito: true, cookieStoreId: 'firefox-private' },
      ],
      windows: [
        { id: 1, incognito: false, focused: true, type: 'normal' },
        { id: 2, incognito: true, focused: false, type: 'normal' },
      ],
    });

    // Without history permission on normal tab -> no_permission.
    const noPerm = await bg.sendMessage(
      { cmd: 'history_add', url: 'https://cdn.example.test/1.png' },
      bg.contentSender(1, 0),
    );
    assert.equal(noPerm?.error, 'no_permission');
    assert.equal(bg.calls.historyAdd.length, 0);

    // Grant history permission via permissions.request so permissions.onAdded fires.
    await bg.browser.permissions.request({ permissions: ['history'] });

    // Private tab must NEVER write history (D38).
    const priv = await bg.sendMessage(
      { cmd: 'history_add', url: 'https://cdn.example.test/secret.png' },
      bg.contentSender(2, 0),
    );
    assert(priv?.error, `Expected error on history_add in private tab, got ${JSON.stringify(priv)}`);
    assert.equal(bg.calls.historyAdd.length, 0, 'Private tab must never call history.addUrl.');

    // Normal tab with permission succeeds.
    const ok = await bg.sendMessage(
      { cmd: 'history_add', url: 'https://cdn.example.test/1.png' },
      bg.contentSender(1, 0),
    );
    assert.equal(ok?.ok, true);
    assert.deepEqual(bg.calls.historyAdd, ['https://cdn.example.test/1.png']);
  });

  test('Q4 (post-M1 #10): history_add in a private tab replies { error: "incognito" } rather than "no_permission"', async t => {
    const bg = await bootBackground(t, {
      initialStorage: defaultSeedStorage(),
      tabs: [
        { id: 2, windowId: 2, index: 0, active: true, url: 'https://example.test/', incognito: true, cookieStoreId: 'firefox-private' },
      ],
      windows: [
        { id: 2, incognito: true, focused: true, type: 'normal' },
      ],
    });
    await bg.browser.permissions.request({ permissions: ['history'] });
    const priv = await bg.sendMessage(
      { cmd: 'history_add', url: 'https://cdn.example.test/secret.png' },
      bg.contentSender(2, 0),
    );
    assert.equal(priv?.error, 'incognito', `Q4: Expected { error: "incognito" }, got ${JSON.stringify(priv)}`);
    assert.equal(bg.calls.historyAdd.length, 0, 'Private tab must never call history.addUrl.');
  });

  test('B1: open preserves container cookieStoreId and private state across normal, background, popup, retry fallbacks, and final failure (F72)', async t => {
    const bg = await bootBackground(t, {
      initialStorage: defaultSeedStorage(),
      windows: [
        { id: 1, incognito: false, focused: true, type: 'normal' },
        { id: 2, incognito: true, focused: false, type: 'normal' },
      ],
      tabs: [
        { id: 10, windowId: 1, index: 0, active: true, url: 'https://example.test/', incognito: false, cookieStoreId: 'firefox-container-3' },
        { id: 20, windowId: 2, index: 0, active: true, url: 'https://example.test/', incognito: true, cookieStoreId: 'firefox-private' },
      ],
    });

    const isPrivateTabCall = c => c.windowId === 2 || c.cookieStoreId === 'firefox-private';
    const isPrivateWinCall = c => c.incognito === true || c.cookieStoreId === 'firefox-private';

    // 1. Container tab: active tab, background tab, and popup window all preserve cookieStoreId.
    bg.sendMessage({ cmd: 'open', url: 'https://cdn.example.test/c-active.png', active: true }, bg.contentSender(10, 0));
    bg.sendMessage({ cmd: 'open', url: 'https://cdn.example.test/c-bg.png', active: false }, bg.contentSender(10, 0));
    bg.sendMessage({ cmd: 'open', url: 'https://cdn.example.test/c-popup.png', inWindow: true }, bg.contentSender(10, 0));
    await new Promise(r => setTimeout(r, 30));

    assert.equal(bg.calls.tabsCreate.length, 2, 'Container active & background open should call tabs.create twice.');
    assert.equal(bg.calls.tabsCreate[0].cookieStoreId, 'firefox-container-3');
    assert.equal(bg.calls.tabsCreate[0].active, true);
    assert.equal(bg.calls.tabsCreate[1].cookieStoreId, 'firefox-container-3');
    assert.equal(bg.calls.tabsCreate[1].active, false);
    assert.equal(bg.calls.windowsCreate.length, 1, 'Container popup open should call windows.create.');
    assert.equal(bg.calls.windowsCreate[0].cookieStoreId, 'firefox-container-3');

    // 2. Private tab: active tab, background tab, and popup window stay private (F72).
    bg.calls.tabsCreate.length = 0;
    bg.calls.windowsCreate.length = 0;
    bg.sendMessage({ cmd: 'open', url: 'https://cdn.example.test/p-active.png', active: true }, bg.contentSender(20, 0));
    bg.sendMessage({ cmd: 'open', url: 'https://cdn.example.test/p-bg.png', active: false }, bg.contentSender(20, 0));
    bg.sendMessage({ cmd: 'open', url: 'https://cdn.example.test/p-popup.png', inWindow: true }, bg.contentSender(20, 0));
    await new Promise(r => setTimeout(r, 30));

    assert.equal(bg.calls.tabsCreate.length, 2, 'Private active & background open should call tabs.create twice.');
    for (const c of bg.calls.tabsCreate) {
      assert(isPrivateTabCall(c), `B1/F72: Private tabs.create lost private context: ${JSON.stringify(c)}`);
    }
    assert.equal(bg.calls.tabsCreate[0].active, true);
    assert.equal(bg.calls.tabsCreate[1].active, false);
    assert.equal(bg.calls.windowsCreate.length, 1);
    assert.equal(bg.calls.windowsCreate[0].incognito, true,
      `B1/F72: Private windows.create lost incognito: ${JSON.stringify(bg.calls.windowsCreate[0])}`);

    // 3. Container tab fallback retry: 1st tabs.create fails, 2nd succeeds — BOTH attempts must carry cookieStoreId (F72).
    bg.calls.tabsCreate.length = 0;
    bg.calls.windowsCreate.length = 0;
    let cTabAttempts = 0;
    bg.setTabsCreateHook(() => {
      cTabAttempts++;
      if (cTabAttempts === 1) throw new Error('simulated first tab create failure');
      return undefined; // fall through to default success
    });
    bg.sendMessage({ cmd: 'open', url: 'https://cdn.example.test/c-tab-retry.png', active: true }, bg.contentSender(10, 0));
    await new Promise(r => setTimeout(r, 30));
    assert(bg.calls.tabsCreate.length >= 2, `B1/F72: Expected retry on container tab create, saw ${bg.calls.tabsCreate.length}`);
    for (const c of bg.calls.tabsCreate) {
      assert.equal(c.cookieStoreId, 'firefox-container-3',
        `B1/F72: Container tab attempt/retry lost cookieStoreId: ${JSON.stringify(c)}`);
    }
    bg.setTabsCreateHook(null);

    // 4. Container popup fallback retry: 1st windows.create fails, retry (window or tab) MUST carry cookieStoreId (F72).
    bg.calls.tabsCreate.length = 0;
    bg.calls.windowsCreate.length = 0;
    let cWinAttempts = 0;
    bg.setWindowsCreateHook(() => {
      cWinAttempts++;
      if (cWinAttempts === 1) throw new Error('simulated first popup create failure');
      return undefined;
    });
    bg.sendMessage({ cmd: 'open', url: 'https://cdn.example.test/c-win-retry.png', inWindow: true }, bg.contentSender(10, 0));
    await new Promise(r => setTimeout(r, 30));
    const cPopupCalls = [...bg.calls.windowsCreate, ...bg.calls.tabsCreate];
    assert(cPopupCalls.length >= 2, `B1/F72: Expected retry on container popup create, saw ${JSON.stringify(cPopupCalls)}`);
    for (const c of cPopupCalls) {
      assert.equal(c.cookieStoreId, 'firefox-container-3',
        `B1/F72: Container popup attempt/retry lost cookieStoreId: ${JSON.stringify(c)}`);
    }
    bg.setWindowsCreateHook(null);

    // 5. Private tab & popup fallback retries preserve private context on EVERY attempt (F72).
    bg.calls.tabsCreate.length = 0;
    bg.calls.windowsCreate.length = 0;
    let pTabAttempts = 0;
    bg.setTabsCreateHook(() => {
      pTabAttempts++;
      if (pTabAttempts === 1) throw new Error('simulated private tab first failure');
      return undefined;
    });
    bg.sendMessage({ cmd: 'open', url: 'https://cdn.example.test/p-tab-retry.png', active: false }, bg.contentSender(20, 0));
    await new Promise(r => setTimeout(r, 30));
    assert(bg.calls.tabsCreate.length >= 2, 'B1/F72: Expected retry on private tab create.');
    for (const c of bg.calls.tabsCreate) {
      assert(isPrivateTabCall(c), `B1/F72: Private tab attempt/retry lost private context: ${JSON.stringify(c)}`);
    }
    bg.setTabsCreateHook(null);

    bg.calls.tabsCreate.length = 0;
    bg.calls.windowsCreate.length = 0;
    let pWinAttempts = 0;
    bg.setWindowsCreateHook(() => {
      pWinAttempts++;
      if (pWinAttempts === 1) throw new Error('simulated private popup first failure');
      return undefined;
    });
    bg.sendMessage({ cmd: 'open', url: 'https://cdn.example.test/p-win-retry.png', inWindow: true }, bg.contentSender(20, 0));
    await new Promise(r => setTimeout(r, 30));
    assert(bg.calls.windowsCreate.length + bg.calls.tabsCreate.length >= 2,
      'B1/F72: Expected retry on private popup create.');
    for (const c of bg.calls.windowsCreate) {
      assert(isPrivateWinCall(c), `B1/F72: Private popup windows.create lost incognito: ${JSON.stringify(c)}`);
    }
    for (const c of bg.calls.tabsCreate) {
      assert(isPrivateTabCall(c), `B1/F72: Private popup fallback tabs.create lost private window/store: ${JSON.stringify(c)}`);
    }
    bg.setWindowsCreateHook(null);

    // 6. Double failure in container & private must keep context on ALL attempts and send open_failed to originating frame.
    bg.calls.tabsCreate.length = 0;
    bg.calls.windowsCreate.length = 0;
    bg.calls.tabMessages.length = 0;
    bg.setTabsCreateHook(() => { throw new Error('simulated persistent tabs.create failure'); });
    bg.setWindowsCreateHook(() => { throw new Error('simulated persistent windows.create failure'); });

    bg.sendMessage({ cmd: 'open', url: 'https://cdn.example.test/fail-c.png', active: true }, bg.contentSender(10, 4));
    bg.sendMessage({ cmd: 'open', url: 'https://cdn.example.test/fail-p.png', inWindow: true }, bg.contentSender(20, 5));
    await new Promise(r => setTimeout(r, 40));

    assert(bg.calls.tabsCreate.length >= 2, 'B1/F72: Container double failure must attempt retry before failing.');
    for (const c of bg.calls.tabsCreate.filter(x => x.url?.includes('fail-c.png'))) {
      assert.equal(c.cookieStoreId, 'firefox-container-3',
        `B1/F72: Container double-failure call lost cookieStoreId: ${JSON.stringify(c)}`);
    }
    for (const c of bg.calls.windowsCreate.filter(x => x.url?.includes('fail-p.png'))) {
      assert(isPrivateWinCall(c), `B1/F72: Private double-failure call lost incognito: ${JSON.stringify(c)}`);
    }
    assert(
      bg.calls.tabMessages.some(m => m.tabId === 10 && m.opts?.frameId === 4 && m.msg?.cmd === 'open_failed'),
      `B1: Container final open failure must send open_failed to originating frame, saw ${JSON.stringify(bg.calls.tabMessages)}`,
    );
    assert(
      bg.calls.tabMessages.some(m => m.tabId === 20 && m.opts?.frameId === 5 && m.msg?.cmd === 'open_failed'),
      `B1: Private final open failure must send open_failed to originating frame, saw ${JSON.stringify(bg.calls.tabMessages)}`,
    );
  });

  test('B2: prefs_patch scopes content senders to allow-listed hz keys without replace; options/onboarding retain full access', async t => {
    const bg = await bootBackground(t, { initialStorage: defaultSeedStorage() });
    const allowListedHz = {
      lockedZoom: 2,
      galleryGridSize: 180,
      resizeMode: 'orig',
      scaleUp: true,
      fullspace: true,
      capWrapByDef: true,
      mediaVolume: 40,
      videoLoop: false,
      videoRate: 1.5,
    };

    // Each allow-listed hz key is permitted from a content tab sender.
    for (const [key, val] of Object.entries(allowListedHz)) {
      const ok = await bg.sendMessage(
        { cmd: 'prefs_patch', patch: { hz: { [key]: val } } },
        bg.contentSender(1, 0),
      );
      assert.equal(ok?.ok, true, `B2: Content sender must be allowed to patch hz.${key}, got ${JSON.stringify(ok)}`);
    }

    // Disallowed hz key, non-hz top-level key, and replace:true must all return { error: "forbidden" } and log [BAIM prefs].
    const forbiddenPayloads = [
      { cmd: 'prefs_patch', patch: { hz: { delay: 5000 } } },
      { cmd: 'prefs_patch', patch: { grants: [{ op: '!', url: 'evil.test/' }] } },
      { cmd: 'prefs_patch', patch: { tls: { sieveConsent: true } } },
      { cmd: 'prefs_patch', patch: { sieve: {} } },
      { cmd: 'prefs_patch', patch: { hz: { lockedZoom: 1 } }, replace: true },
    ];
    for (const payload of forbiddenPayloads) {
      bg.calls.consoleLogs.length = 0;
      const setsBefore = bg.calls.storageSet.length;
      const res = await bg.sendMessage(payload, bg.contentSender(1, 0));
      assert.equal(res?.error, 'forbidden',
        `B2: Content sender ${JSON.stringify(payload)} must return forbidden, got ${JSON.stringify(res)}`);
      assert.equal(bg.calls.storageSet.length, setsBefore,
        `B2: Forbidden prefs_patch must not write storage.`);
      assert(bg.calls.consoleLogs.some(l => l.text.includes('[BAIM prefs]')),
        `B2: Forbidden prefs_patch must log [BAIM prefs], saw ${JSON.stringify(bg.calls.consoleLogs)}`);
    }

    // BAIM-origin pages (options, onboarding, standalone Mass Download) retain full write access (SPEC §2.4).
    const optOk = await bg.sendMessage(
      { cmd: 'prefs_patch', patch: { grants: [{ op: '!', url: 'blocked.test/' }] } },
      bg.optionsSender,
    );
    assert.equal(optOk?.ok, true, 'B2: Options sender must retain full prefs_patch access.');
    const onbOk = await bg.sendMessage(
      { cmd: 'prefs_patch', patch: { tls: { sieveConsent: true } } },
      bg.onboardingSender,
    );
    assert.equal(onbOk?.ok, true, 'B2: Onboarding sender must retain full prefs_patch access.');
    const mdSender = {
      url: `${EXT_ORIGIN}/options/mass-download.html`,
      tab: { id: 902, url: `${EXT_ORIGIN}/options/mass-download.html`, incognito: false, cookieStoreId: 'firefox-default' },
    };
    const mdOk = await bg.sendMessage(
      { cmd: 'prefs_patch', patch: { md: { enabled: true } } },
      mdSender,
    );
    assert.equal(mdOk?.ok, true, 'B2: Standalone Mass Download page on BAIM origin must retain full prefs_patch access.');
  });
});

describe('T-U15: background/store.mjs mutex, atomic validation, fan-out, and B4 snapshot (SPEC §2.4, §5, Q2)', () => {
  test('serializes concurrent patches without loss, rejects invalid sieve atomically (D02), and tags runtimeOnly/replaced (D23)', async t => {
    const bg = await bootBackground(t, { initialStorage: defaultSeedStorage() });

    // Concurrent patches to different hz keys must serialize via the mutex without clobbering.
    const [r1, r2] = await Promise.all([
      bg.sendMessage({ cmd: 'prefs_patch', patch: { hz: { maxW: 320 } } }, bg.optionsSender),
      bg.sendMessage({ cmd: 'prefs_patch', patch: { hz: { maxH: 240 } } }, bg.optionsSender),
    ]);
    assert.equal(r1?.ok, true);
    assert.equal(r2?.ok, true);
    const got = await bg.sendMessage({ cmd: 'prefs_get', keys: ['hz'] }, bg.optionsSender);
    assert.equal(got.hz.maxW, 320);
    assert.equal(got.hz.maxH, 240);

    // D02: invalid sieve rejected atomically with no write.
    const setsBefore = bg.calls.storageSet.length;
    const bad = await bg.sendMessage({ cmd: 'prefs_patch', patch: { sieve: null } }, bg.optionsSender);
    assert(bad?.error, `D02: null sieve must be rejected, got ${JSON.stringify(bad)}`);
    assert.equal(bg.calls.storageSet.length, setsBefore, 'D02: Rejected sieve must not write storage.');

    // Runtime-only hz key fans out prefs_changed with runtimeOnly: true.
    bg.calls.tabMessages.length = 0;
    const rt = await bg.sendMessage({ cmd: 'prefs_patch', patch: { hz: { lockedZoom: 2 } } }, bg.optionsSender);
    assert.equal(rt?.ok, true, `hz.lockedZoom patch failed: ${JSON.stringify(rt)}`);
    const rtMsg = bg.calls.tabMessages.find(m => m.msg?.cmd === 'prefs_changed');
    assert(rtMsg, 'Patch must fan out prefs_changed to tabs.');
    assert.equal(rtMsg.msg.runtimeOnly, true, `Expected runtimeOnly=true for hz.lockedZoom, got ${JSON.stringify(rtMsg.msg)}`);

    // Non-runtime key fans out runtimeOnly: false.
    bg.calls.tabMessages.length = 0;
    const nonRt = await bg.sendMessage({ cmd: 'prefs_patch', patch: { hz: { delay: 450 } } }, bg.optionsSender);
    assert.equal(nonRt?.ok, true);
    const nonRtMsg = bg.calls.tabMessages.find(m => m.msg?.cmd === 'prefs_changed');
    assert.equal(nonRtMsg?.msg?.runtimeOnly, false);

    // replace: true fans out replaced: true.
    bg.calls.tabMessages.length = 0;
    const defaults = bg.BAIM.lib.schema.defaults();
    const rep = await bg.sendMessage(
      { cmd: 'prefs_patch', patch: { ...defaults, sieve: defaultSeedStorage().sieve }, replace: true },
      bg.optionsSender,
    );
    assert.equal(rep?.ok, true);
    const repMsg = bg.calls.tabMessages.find(m => m.msg?.cmd === 'prefs_changed');
    assert.equal(repMsg?.msg?.replaced, true, `Expected replaced=true on replace patch, got ${JSON.stringify(repMsg?.msg)}`);
  });

  test('B4: store snapshot makes 0 storage.get calls on patch({hz:{lockedZoom}}), writes only hz, and preserves snapshot on rejected write', async t => {
    const bg = await bootBackground(t, { initialStorage: defaultSeedStorage() });
    const store = await bg.importBg('store.mjs');
    assert.equal(typeof store.get, 'function');
    assert.equal(typeof store.patch, 'function');
    assert.equal(typeof store.onChange, 'function');

    // Clear startup calls and patch a single runtime key.
    bg.calls.storageGet.length = 0;
    bg.calls.storageSet.length = 0;
    const res = await bg.sendMessage({ cmd: 'prefs_patch', patch: { hz: { lockedZoom: 2 } } }, bg.optionsSender);
    assert.equal(res?.ok, true, `B4: hz.lockedZoom patch failed: ${JSON.stringify(res)}`);
    assert.equal(bg.calls.storageGet.length, 0,
      `B4: patch({hz:{lockedZoom}}) must make 0 storage.get calls, saw ${bg.calls.storageGet.length}`);
    assert.equal(bg.calls.storageSet.length, 1,
      `B4: patch({hz:{lockedZoom}}) must make 1 storage.set call, saw ${bg.calls.storageSet.length}`);
    assert.deepEqual(Object.keys(bg.calls.storageSet[0]), ['hz'],
      `B4: storage.set must contain only ["hz"], saw ${JSON.stringify(Object.keys(bg.calls.storageSet[0]))}`);

    // Rejected storage.set must leave in-memory snapshot unchanged and reject caller.
    const before = await store.get(['hz']);
    const prevDelay = before.hz.delay;
    bg.failNextStorageSet(new Error('quota exceeded'));
    await assert.rejects(
      () => store.patch({ hz: { delay: prevDelay + 777 } }),
      /quota exceeded/,
      'B4: Rejected storage.set must reject store.patch caller.',
    );
    const after = await store.get(['hz']);
    assert.equal(after.hz.delay, prevDelay,
      `B4: Rejected write must leave in-memory snapshot unchanged (expected ${prevDelay}, got ${after.hz.delay}).`);
  });
});

describe('T-U15: background/sieve.mjs preview, apply, undo, C1 update, B3, B11 (SPEC §4, §6.7-6.9, Q2)', () => {
  test('sieve_preview never writes; sieve_apply writes backup only on change; sieve_undo restores full envelope and rejects corrupt/missing backup', async t => {
    const bg = await bootBackground(t, { initialStorage: defaultSeedStorage() });

    const incomingText = JSON.stringify({
      '2026-12-07': { link: '^sieve_date$' },
      TEST_RES: {
        link: '^example\\.test/post/(\\d+)$',
        res: ':\nreturn "https://cdn.example.test/v2/" + $[1] + ".png";',
      },
      TEST_IMG: {
        link: '^example\\.test/img/(\\d+)$',
        to: 'https://cdn.example.test/$1.jpg',
      },
      ADDED_RULE: {
        link: '^added\\.test/(\\d+)$',
        to: 'https://added.test/$1.png',
      },
    });

    const setsBeforePreview = bg.calls.storageSet.length;
    const preview = await bg.sendMessage(
      { cmd: 'sieve_preview', source: 'file', text: incomingText },
      bg.optionsSender,
    );
    assert(preview?.token, `sieve_preview must return a token, got ${JSON.stringify(preview)}`);
    assert.equal(bg.calls.storageSet.length, setsBeforePreview, 'sieve_preview must never write storage.');
    assert(preview.changes.some(c => c.name === 'ADDED_RULE' && c.kind === 'added'));
    assert(preview.changes.some(c => c.name === 'TEST_RES' && c.kind === 'updated'));

    // Apply writes sieve, sieveBase, sieveMeta, sieveUpdate, sieveBackup.
    const applied = await bg.sendMessage(
      { cmd: 'sieve_apply', token: preview.token, choices: {} },
      bg.optionsSender,
    );
    assert.equal(applied?.ok, true, `sieve_apply failed: ${JSON.stringify(applied)}`);
    const afterApply = await bg.sendMessage(
      { cmd: 'prefs_get', keys: ['sieve', 'sieveBase', 'sieveMeta', 'sieveBackup'] },
      bg.optionsSender,
    );
    assert(afterApply.sieve.ADDED_RULE, 'sieve_apply must add ADDED_RULE.');
    assert(afterApply.sieveBackup?.sieve, 'sieve_apply must write sieveBackup envelope on change.');
    assert.equal(afterApply.sieveBackup.sieve.ADDED_RULE, undefined, 'sieveBackup must preserve pre-apply sieve.');
    const savedBackup = structuredClone(afterApply.sieveBackup);

    // No-op re-apply of identical sieve must NOT overwrite sieveBackup (SPEC §4 sieve_apply).
    const noopPreview = await bg.sendMessage(
      { cmd: 'sieve_preview', source: 'file', text: incomingText },
      bg.optionsSender,
    );
    const noopApply = await bg.sendMessage(
      { cmd: 'sieve_apply', token: noopPreview.token, choices: {} },
      bg.optionsSender,
    );
    assert.equal(noopApply?.ok, true);
    const afterNoop = await bg.sendMessage({ cmd: 'prefs_get', keys: ['sieveBackup'] }, bg.optionsSender);
    assert.deepEqual(afterNoop.sieveBackup, savedBackup,
      'No-op sieve_apply must keep previous sieveBackup intact.');

    // Undo restores pre-apply sieve + sieveMeta and clears sieveBackup to null.
    const undone = await bg.sendMessage({ cmd: 'sieve_undo' }, bg.optionsSender);
    assert.equal(undone?.ok, true, `sieve_undo failed: ${JSON.stringify(undone)}`);
    const afterUndo = await bg.sendMessage(
      { cmd: 'prefs_get', keys: ['sieve', 'sieveMeta', 'sieveBackup'] },
      bg.optionsSender,
    );
    assert.equal(afterUndo.sieve.ADDED_RULE, undefined, 'sieve_undo must restore pre-apply sieve.');
    assert.equal(afterUndo.sieveMeta.date, '2026-12-06', 'sieve_undo must restore pre-apply sieveMeta.');
    assert.equal(afterUndo.sieveBackup, null, 'sieve_undo must clear sieveBackup to null (one level).');

    // Second undo returns no_backup.
    const secondUndo = await bg.sendMessage({ cmd: 'sieve_undo' }, bg.optionsSender);
    assert.equal(secondUndo?.error, 'no_backup');

    // Invalid backup returns invalid_backup and does not corrupt sieve.
    bg.storageData.sieveBackup = { sieve: { BAD: { link: '[unclosed' } } };
    const bgCorrupt = await bootBackground(t, {
      initialStorage: { ...defaultSeedStorage(), sieveBackup: { sieve: { BAD: { link: '[unclosed' } } } },
    });
    const invalidUndo = await bgCorrupt.sendMessage({ cmd: 'sieve_undo' }, bgCorrupt.optionsSender);
    assert.equal(invalidUndo?.error, 'invalid_backup',
      `Corrupt sieveBackup must return invalid_backup, got ${JSON.stringify(invalidUndo)}`);
  });

  test('C1 onInstalled(update) merges newer bundled sieve, keeps local edits, and records conflicts', async t => {
    const oldBundled = {
      '2026-12-01': { link: '^sieve_date$' },
      KEEP_UNTOUCHED: { link: '^old\\.test/(\\d+)$', to: 'https://old.test/$1.png' },
      CONFLICT_RULE: { link: '^c\\.test/v1/(\\d+)$', to: 'https://c.test/$1.png' },
    };
    const localSieve = {
      '2026-12-01': { link: '^sieve_date$' },
      _USER_CUSTOM: { link: '^custom\\.test/(\\d+)$', to: 'https://custom.test/$1.png' },
      KEEP_UNTOUCHED: { link: '^old\\.test/(\\d+)$', to: 'https://old.test/$1.png' },
      CONFLICT_RULE: { link: '^c\\.test/local-edit/(\\d+)$', to: 'https://c.test/$1.png' },
    };
    const newBundled = {
      '2026-12-09': { link: '^sieve_date$' },
      KEEP_UNTOUCHED: { link: '^new\\.test/(\\d+)$', to: 'https://new.test/$1.png' },
      CONFLICT_RULE: { link: '^c\\.test/remote-v2/(\\d+)$', to: 'https://c.test/$1.png' },
      BRAND_NEW: { link: '^brand\\.test/(\\d+)$', to: 'https://brand.test/$1.png' },
    };

    const bg = await bootBackground(t, {
      initialStorage: {
        schemaVersion: 1,
        sieve: localSieve,
        sieveBase: oldBundled,
        sieveMeta: { source: 'bundled', date: '2026-12-01', sha256: '1'.repeat(64), appliedAt: 1700000000000 },
      },
      extensionFiles: {
        'data/sieve.json': newBundled,
        'data/sieve-meta.json': {
          date: '2026-12-09',
          sha256: '2'.repeat(64),
          ruleCount: 3,
          patchesApplied: [],
          renames: {},
        },
      },
    });

    bg.browser.runtime.onInstalled.emit({ reason: 'update', previousVersion: '0.1.0' });
    await new Promise(r => setTimeout(r, 80));

    const got = await bg.sendMessage(
      { cmd: 'prefs_get', keys: ['sieve', 'sieveMeta', 'sieveUpdate', 'sieveBackup'] },
      bg.optionsSender,
    );
    assert.equal(got.sieve.KEEP_UNTOUCHED.link, '^new\\.test/(\\d+)$', 'C1 must update unmodified bundled rule.');
    assert(got.sieve.BRAND_NEW, 'C1 must add new bundled rule.');
    assert(got.sieve._USER_CUSTOM, 'C1 must keep custom _ rule.');
    assert.equal(got.sieve.CONFLICT_RULE.link, '^c\\.test/local-edit/(\\d+)$',
      'C1 conflict must default to keeping local rule.');
    assert(got.sieveUpdate?.conflicts?.includes('CONFLICT_RULE'),
      `C1 must record conflict name, got ${JSON.stringify(got.sieveUpdate)}`);
    assert(got.sieveBackup?.sieve, 'C1 merge that changes sieve must write sieveBackup.');
  });

  test('B3: hello returns incrementing sieveRev; rule_code/resolve reject stale_sieve; prefs_changed carries sieveRev; compiled rules carry name', async t => {
    const bg = await bootBackground(t, { initialStorage: defaultSeedStorage() });
    const h1 = await bg.sendMessage({ cmd: 'hello' }, bg.contentSender(1, 0));
    assert.equal(Number.isInteger(h1.sieveRev), true, `B3: hello must return integer sieveRev, got ${h1.sieveRev}`);
    const resIdx = h1.prefs.sieve.findIndex(r => r.name === 'TEST_RES');
    assert(resIdx >= 0, `B3: Compiled rules must carry rule.name ("TEST_RES"), got ${JSON.stringify(h1.prefs.sieve)}`);

    // Current sieveRev succeeds.
    const codeOk = await bg.sendMessage(
      { cmd: 'rule_code', ruleId: resIdx, field: 'res', sieveRev: h1.sieveRev },
      bg.contentSender(1, 0),
    );
    assert(typeof codeOk?.code === 'string' && codeOk.code.includes('cdn.example.test'));

    // Recompile sieve -> sieveRev changes -> prefs_changed carries new sieveRev -> old sieveRev gets { error: 'stale_sieve' }.
    bg.calls.tabMessages.length = 0;
    const updatedSieve = { ...defaultSeedStorage().sieve, EXTRA: { link: '^extra\\.test/', to: 'https://extra.test/a.png' } };
    await bg.sendMessage({ cmd: 'prefs_patch', patch: { sieve: updatedSieve } }, bg.optionsSender);
    const h2 = await bg.sendMessage({ cmd: 'hello' }, bg.contentSender(1, 0));
    assert.notEqual(h2.sieveRev, h1.sieveRev, 'B3: sieveRev must change after sieve recompile.');
    const changedMsg = bg.calls.tabMessages.find(m => m.msg?.cmd === 'prefs_changed');
    assert.equal(changedMsg?.msg?.sieveRev, h2.sieveRev,
      `B3: prefs_changed broadcast must carry updated sieveRev (${h2.sieveRev}), got ${JSON.stringify(changedMsg?.msg)}`);

    const staleCode = await bg.sendMessage(
      { cmd: 'rule_code', ruleId: resIdx, field: 'res', sieveRev: h1.sieveRev },
      bg.contentSender(1, 0),
    );
    assert.equal(staleCode?.error, 'stale_sieve', `B3: Stale rule_code must return stale_sieve, got ${JSON.stringify(staleCode)}`);

    const staleResolve = await bg.sendMessage(
      { cmd: 'resolve', url: 'https://example.test/post/1', ruleId: resIdx, params: { rule: { id: resIdx } }, sieveRev: h1.sieveRev },
      bg.contentSender(1, 0),
    );
    assert.equal(staleResolve?.error, 'stale_sieve', `B3: Stale resolve must return stale_sieve, got ${JSON.stringify(staleResolve)}`);
  });

  test('B11: bundled hygiene patches apply on C1 update even after a newer C2 file import unless user edited the rule', async t => {
    const bundledSieve = JSON.parse(readFileSync(join(SRC_DIR, 'data/sieve.json'), 'utf8'));
    const bundledMeta = JSON.parse(readFileSync(join(SRC_DIR, 'data/sieve-meta.json'), 'utf8'));
    assert(bundledSieve.VK, 'Bundled sieve must contain VK rule for B11 test.');
    const vkPatches = (bundledMeta.patches || []).filter(p => p.rule === 'VK');
    assert(vkPatches.length > 0, 'B11: sieve-meta.json must include VK hygiene patch descriptors.');

    // Reconstruct the real upstream unpatched VK rule by reversing the VK hygiene patches.
    const unpatchedVk = structuredClone(bundledSieve.VK);
    for (const p of [...vkPatches].reverse()) {
      if (p.kind === 'replaceAll') {
        unpatchedVk[p.field] = unpatchedVk[p.field].replaceAll(p.replace, p.find);
      } else if (p.kind === 'replace') {
        unpatchedVk[p.field] = unpatchedVk[p.field].replace(p.replace, p.find);
      }
    }
    assert.notDeepEqual(unpatchedVk, bundledSieve.VK, 'Unpatched VK fixture must differ from patched bundled VK.');

    // Simulate a newer C2 file import that has unpatched VK plus an extra newer rule.
    const importedSieve = {
      '2099-01-15': { link: '^sieve_date$' },
      VK: unpatchedVk,
      NEWER_FILE_RULE: { link: '^newer-import\\.test/(\\d+)$', to: 'https://newer-import.test/$1.png' },
    };

    const bg = await bootBackground(t, {
      initialStorage: {
        schemaVersion: 1,
        sieve: structuredClone(importedSieve),
        sieveBase: structuredClone(importedSieve),
        sieveMeta: {
          source: 'file',
          date: '2099-01-15',
          sha256: '9'.repeat(64),
          appliedAt: 1700000000000,
        },
      },
      extensionFiles: {
        'data/sieve.json': bundledSieve,
        'data/sieve-meta.json': bundledMeta,
      },
    });

    bg.browser.runtime.onInstalled.emit({ reason: 'update', previousVersion: '0.1.0' });
    await new Promise(r => setTimeout(r, 80));

    const got = await bg.sendMessage({ cmd: 'prefs_get', keys: ['sieve', 'sieveBase', 'sieveMeta', 'sieveBackup'] }, bg.optionsSender);
    assert.deepEqual(got.sieve.VK, bundledSieve.VK,
      'B11: C1 update must apply bundled hygiene patch to unpatched VK even when local sieveMeta.date is newer.');
    assert.deepEqual(got.sieveBase.VK, bundledSieve.VK,
      'B11/F66: C1 hygiene update must also update sieveBase.VK baseline.');
    assert.deepEqual(got.sieve.NEWER_FILE_RULE, importedSieve.NEWER_FILE_RULE,
      'B11: C1 update must not downgrade or remove other rules from the newer file import.');
    assert.equal(got.sieveMeta.date, '2099-01-15',
      'B11: Hygiene-only C1 update must preserve newer imported sieveMeta.date.');
    assert(got.sieveBackup?.sieve, 'B11: Hygiene-only C1 update must write sieveBackup for Undo.');

    // Repeat C1 update must be a no-op (0 storage writes).
    const setsBeforeRepeat = bg.calls.storageSet.length;
    bg.browser.runtime.onInstalled.emit({ reason: 'update', previousVersion: '0.1.0' });
    await new Promise(r => setTimeout(r, 60));
    assert.equal(bg.calls.storageSet.length, setsBeforeRepeat,
      'B11/F66: Second C1 update after hygiene patch must be idempotent (0 writes).');

    // When the user explicitly edited VK locally, C1 must preserve the user edit.
    const userEditedVk = { ...unpatchedVk, note: 'user custom VK edit' };
    const bgUserEdit = await bootBackground(t, {
      initialStorage: {
        schemaVersion: 1,
        sieve: { ...structuredClone(importedSieve), VK: userEditedVk },
        sieveBase: structuredClone(importedSieve),
        sieveMeta: {
          source: 'file',
          date: '2099-01-15',
          sha256: '9'.repeat(64),
          appliedAt: 1700000000000,
        },
      },
      extensionFiles: {
        'data/sieve.json': bundledSieve,
        'data/sieve-meta.json': bundledMeta,
      },
    });
    bgUserEdit.browser.runtime.onInstalled.emit({ reason: 'update', previousVersion: '0.1.0' });
    await new Promise(r => setTimeout(r, 80));

    const gotUser = await bgUserEdit.sendMessage({ cmd: 'prefs_get', keys: ['sieve'] }, bgUserEdit.optionsSender);
    assert.deepEqual(gotUser.sieve.VK, userEditedVk,
      'B11: User-edited VK must be preserved on C1 hygiene-patch update.');
  });
});

describe('T-U15: background/sieve-remote.mjs consent, HTTPS-only, 304, 8 MiB cap, timeout (SPEC §6.7, Q2)', () => {
  test('refuses network fetch when sieveConsent is false and rejects non-HTTPS or HTTP-redirect URLs', async t => {
    const bg = await bootBackground(t, { initialStorage: defaultSeedStorage() });
    bg.calls.fetches.length = 0;

    // Consent false -> { error: 'no_consent' } and 0 network fetches.
    const noConsent = await bg.sendMessage({ cmd: 'sieve_check' }, bg.optionsSender);
    assert.equal(noConsent?.error, 'no_consent');
    const netFetches = bg.calls.fetches.filter(f => !f.url.startsWith(EXT_ORIGIN));
    assert.equal(netFetches.length, 0, 'sieve_check without consent must make 0 network fetches.');

    // Enable consent with insecure http:// URL -> rejected with 0 network fetches.
    await bg.sendMessage({
      cmd: 'prefs_patch',
      patch: { tls: { sieveConsent: true, sieveRepository: 'http://insecure.test/update.txt' } },
    }, bg.optionsSender);
    bg.calls.fetches.length = 0;
    const httpErr = await bg.sendMessage({ cmd: 'sieve_check' }, bg.optionsSender);
    assert(httpErr?.error, `Non-HTTPS sieveRepository must fail, got ${JSON.stringify(httpErr)}`);
    assert.equal(bg.calls.fetches.filter(f => !f.url.startsWith(EXT_ORIGIN)).length, 0,
      'Non-HTTPS URL must be rejected before calling fetch.');

    // HTTPS URL that redirects to http:// final URL must be rejected.
    await bg.sendMessage({
      cmd: 'prefs_patch',
      patch: { tls: { sieveConsent: true, sieveRepository: 'https://trusted.test/update.txt' } },
    }, bg.optionsSender);
    bg.setFetchHandler(async () => {
      const resp = new Response('{"2026-12-09":{"link":"^sieve_date$"}}', { status: 200 });
      Object.defineProperty(resp, 'url', { value: 'http://downgraded.test/update.txt' });
      return resp;
    });
    const redirErr = await bg.sendMessage({ cmd: 'sieve_check' }, bg.optionsSender);
    assert(redirErr?.error, `HTTPS->HTTP redirect must be rejected, got ${JSON.stringify(redirErr)}`);
  });

  test('handles conditional 304 Not Modified and enforces 8 MiB cap (Content-Length + streaming body.cancel)', async t => {
    const seed = defaultSeedStorage();
    seed.tls.sieveConsent = true;
    seed.tls.sieveRepository = 'https://trusted.test/update.txt';
    seed.sieveUpdate = {
      lastCheck: 0,
      lastApplied: 0,
      etag: '"v1-etag"',
      lastModified: 'Mon, 01 Dec 2026 00:00:00 GMT',
      available: false,
      conflicts: [],
    };
    const bg = await bootBackground(t, { initialStorage: seed });

    // 1. 304 Not Modified sends ETag/If-Modified-Since + AbortSignal and reports available: false.
    let seenHeaders = null;
    let seenSignal = false;
    bg.setFetchHandler(async (url, init) => {
      seenHeaders = new Headers(init?.headers || {});
      seenSignal = Boolean(init?.signal);
      const resp = new Response(null, { status: 304 });
      Object.defineProperty(resp, 'url', { value: url });
      return resp;
    });
    const notMod = await bg.sendMessage({ cmd: 'sieve_check' }, bg.optionsSender);
    assert.equal(notMod?.available, false, `HTTP 304 must return available:false, got ${JSON.stringify(notMod)}`);
    assert.equal(notMod?.error, undefined);
    assert.equal(seenSignal, true, 'Remote fetch must pass AbortSignal for 10s timeout.');
    assert(
      seenHeaders.get('if-none-match') === '"v1-etag"' || seenHeaders.get('if-modified-since'),
      'Conditional GET must send If-None-Match or If-Modified-Since.',
    );

    // 2. Content-Length > 8 MiB rejected immediately.
    bg.setFetchHandler(async url => {
      const resp = new Response('{}', {
        status: 200,
        headers: { 'content-length': String(9 * 1024 * 1024) },
      });
      Object.defineProperty(resp, 'url', { value: url });
      return resp;
    });
    const clOver = await bg.sendMessage({ cmd: 'sieve_preview', source: 'remote' }, bg.optionsSender);
    assert(clOver?.error, `Content-Length > 8 MiB must fail, got ${JSON.stringify(clOver)}`);

    // 3. Streamed body > 8 MiB without Content-Length cancels reader and rejects.
    const chunk = new Uint8Array(1024 * 1024);
    const { resp: streamResp, wasCancelled } = makeStreamResponse(
      Array.from({ length: 10 }, () => chunk),
      { status: 200, url: 'https://trusted.test/update.txt' },
    );
    bg.setFetchHandler(async () => streamResp);
    const streamOver = await bg.sendMessage({ cmd: 'sieve_preview', source: 'remote' }, bg.optionsSender);
    assert(streamOver?.error, `Stream > 8 MiB must fail, got ${JSON.stringify(streamOver)}`);
    assert.equal(wasCancelled(), true, 'Overflowing remote stream must cancel body.');
  });
});

describe('T-U15: background/downloads.mjs Referer, cookieStoreId, USER_CANCELED, alterDownload & 512 MiB cap (SPEC §4, Q2)', () => {
  test('passes Referer/cookieStoreId/incognito, emits download_state, skips retry on USER_CANCELED, retries on error/HTML, enforces 512 MiB blob cap', async t => {
    const bg = await bootBackground(t, {
      initialStorage: defaultSeedStorage(),
      tabs: [
        { id: 1, windowId: 1, index: 0, active: true, url: 'https://site.test/p', incognito: false, cookieStoreId: 'firefox-container-2' },
      ],
    });

    // 1. Download carries Referer header and tab cookieStoreId.
    const dl1 = await bg.sendMessage({
      cmd: 'download',
      url: 'https://cdn.site.test/photo.png',
      referer: 'https://site.test/p',
      filenameCtx: { name: 'photo', ext: 'png', page_host: 'site.test' },
    }, bg.contentSender(1, 3));
    assert.equal(dl1?.ok, true, `download failed: ${JSON.stringify(dl1)}`);
    assert.equal(bg.calls.downloads.length, 1);
    assert.equal(bg.calls.downloads[0].cookieStoreId, 'firefox-container-2');
    assert.equal(bg.calls.downloads[0].incognito, false);
    assert(
      bg.calls.downloads[0].headers?.some(h => h.name.toLowerCase() === 'referer' && h.value === 'https://site.test/p'),
      `Expected Referer header on downloads.download, got ${JSON.stringify(bg.calls.downloads[0].headers)}`,
    );

    // 2. USER_CANCELED sends download_state without triggering alterDownload retry.
    bg.calls.tabMessages.length = 0;
    bg.emitDownloadChange({
      id: dl1.id,
      state: { current: 'interrupted' },
      error: { current: 'USER_CANCELED' },
    });
    await new Promise(r => setTimeout(r, 30));
    assert(
      bg.calls.tabMessages.some(m => m.tabId === 1 && m.msg?.cmd === 'download_state' && m.msg?.error === 'USER_CANCELED'),
      `USER_CANCELED must emit download_state, saw ${JSON.stringify(bg.calls.tabMessages)}`,
    );
    assert.equal(
      bg.calls.tabMessages.some(m => m.msg?.cmd === 'download' && m.msg?.alterDownload),
      false,
      'USER_CANCELED must NOT trigger alterDownload retry.',
    );

    // 3. Non-USER_* failure triggers B->C alterDownload: true retry.
    const dl2 = await bg.sendMessage({
      cmd: 'download',
      url: 'https://cdn.site.test/protected.png',
      referer: 'https://site.test/p',
      filenameCtx: { name: 'protected', ext: 'png' },
    }, bg.contentSender(1, 3));
    bg.calls.tabMessages.length = 0;
    bg.emitDownloadChange({
      id: dl2.id,
      state: { current: 'interrupted' },
      error: { current: 'SERVER_FORBIDDEN' },
    });
    await new Promise(r => setTimeout(r, 30));
    assert(
      bg.calls.tabMessages.some(m => m.tabId === 1 && m.msg?.cmd === 'download' && m.msg?.alterDownload === true),
      `Non-USER error must send B->C alterDownload:true, saw ${JSON.stringify(bg.calls.tabMessages)}`,
    );

    // 4. Oversized blob (> 512 MiB) in alterDownload fallback is rejected without calling downloads.download.
    const dlCountBefore = bg.calls.downloads.length;
    const oversizedBlob = { size: 513 * 1024 * 1024, type: 'image/png' };
    const overRes = await bg.sendMessage({
      cmd: 'download',
      url: 'https://cdn.site.test/huge.bin',
      blob: oversizedBlob,
      alterDownload: true,
    }, bg.contentSender(1, 3));
    assert(overRes?.error, `Blob > 512 MiB must be rejected, got ${JSON.stringify(overRes)}`);
    assert.equal(bg.calls.downloads.length, dlCountBefore, 'Oversized blob must not start a download.');
  });
});

describe('T-U15: background/resolve.mjs normal fetch caps (8 MiB, 20s) and private/container in-page delegation (SPEC §6.4, Q2)', () => {
  test('delegates private and container tabs to resolve_in_page and enforces 8 MiB cap + AbortSignal on normal tabs', async t => {
    const bg = await bootBackground(t, {
      initialStorage: defaultSeedStorage(),
      tabs: [
        { id: 1, windowId: 1, index: 0, active: true, url: 'https://example.test/', incognito: false, cookieStoreId: 'firefox-default' },
        { id: 2, windowId: 2, index: 0, active: true, url: 'https://example.test/', incognito: true, cookieStoreId: 'firefox-private' },
        { id: 3, windowId: 1, index: 1, active: false, url: 'https://example.test/', incognito: false, cookieStoreId: 'firefox-container-4' },
      ],
      windows: [
        { id: 1, incognito: false, focused: true, type: 'normal' },
        { id: 2, incognito: true, focused: false, type: 'normal' },
      ],
    });

    const hello = await bg.sendMessage({ cmd: 'hello' }, bg.contentSender(1, 0));
    const ruleId = 0;

    // 1. Private tab delegates to resolve_in_page (no background fetch with default cookies).
    bg.setTabMessageResponder(async (tabId, msg) => {
      if (msg.cmd === 'resolve_in_page') {
        return { status: 200, body: '<html>private-body</html>', finalUrl: msg.url, type: 'text/html' };
      }
      return undefined;
    });
    bg.calls.fetches.length = 0;
    bg.calls.tabMessages.length = 0;
    await bg.sendMessage({
      cmd: 'resolve',
      url: 'https://example.test/post/1',
      ruleId,
      params: { rule: { id: ruleId } },
      sieveRev: hello.sieveRev,
    }, bg.contentSender(2, 0));
    assert(bg.calls.tabMessages.some(m => m.tabId === 2 && m.msg?.cmd === 'resolve_in_page'),
      'Private tab resolve must delegate to resolve_in_page (§6.4).');
    assert.equal(bg.calls.fetches.filter(f => !f.url.startsWith(EXT_ORIGIN)).length, 0,
      'Private tab resolve must not fetch directly in background when in-page succeeds.');

    // 2. Container tab delegates to resolve_in_page (§6.4).
    bg.calls.fetches.length = 0;
    bg.calls.tabMessages.length = 0;
    await bg.sendMessage({
      cmd: 'resolve',
      url: 'https://example.test/post/2',
      ruleId,
      params: { rule: { id: ruleId } },
      sieveRev: hello.sieveRev,
    }, bg.contentSender(3, 0));
    assert(bg.calls.tabMessages.some(m => m.tabId === 3 && m.msg?.cmd === 'resolve_in_page'),
      'Container tab resolve must delegate to resolve_in_page (§6.4).');
    assert.equal(bg.calls.fetches.filter(f => !f.url.startsWith(EXT_ORIGIN)).length, 0,
      'Container tab resolve must not fetch directly in background when in-page succeeds.');

    // 3. Normal tab fetches in background with exact 20,000 ms timeout and aborts an abort-aware fetch (F68).
    const timers = installTimeoutSpy(t);
    let signalAborted = false;
    bg.setFetchHandler((url, init) => new Promise((_resolve, reject) => {
      assert(init?.signal instanceof AbortSignal, 'Background resolve fetch must attach an AbortSignal.');
      init.signal.addEventListener('abort', () => {
        signalAborted = true;
        reject(init.signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
      }, { once: true });
      const entry = timers.find(tm => tm.ms === 20_000);
      assert(entry, `F68: Resolve must schedule an exact 20,000 ms timeout, recorded timers: ${JSON.stringify(timers.map(x => ({ source: x.source, ms: x.ms })))}`);
      queueMicrotask(() => entry.fire());
    }));
    const aborted = await bg.sendMessage({
      cmd: 'resolve',
      url: 'https://example.test/post/timeout',
      ruleId,
      params: { rule: { id: ruleId } },
      sieveRev: hello.sieveRev,
    }, bg.contentSender(1, 0));
    assert.equal(signalAborted, true, 'F68: 20,000 ms timer must actually abort the fetch AbortSignal.');
    assert(aborted?.error, `Timed-out resolve must return an error, got ${JSON.stringify(aborted)}`);

    // 4. Streaming resolve body > 8 MiB cancels body and errors.
    const chunk = new Uint8Array(1024 * 1024).fill(65);
    const { resp: hugeStream, wasCancelled } = makeStreamResponse(
      Array.from({ length: 10 }, () => chunk),
      { status: 200, headers: { 'content-type': 'text/html' } },
    );
    bg.setFetchHandler(async () => hugeStream);
    const overStream = await bg.sendMessage({
      cmd: 'resolve',
      url: 'https://example.test/post/stream-huge',
      ruleId,
      params: { rule: { id: ruleId } },
      sieveRev: hello.sieveRev,
    }, bg.contentSender(1, 0));
    assert(overStream?.error, `Streaming resolve > 8 MiB must error, got ${JSON.stringify(overStream)}`);
    assert.equal(wasCancelled(), true, 'Overflowing resolve stream must cancel response body.');
  });
});

describe('T-U15: background/menus.mjs and background/tabs.mjs (SPEC §2.4, §7.1 K7, §7.3 MD3, Q2)', () => {
  test('menus creates standard items, toggles md-download-all with md.enabled, and routes menu clicks', async t => {
    const bg = await bootBackground(t, { initialStorage: defaultSeedStorage() });

    const menuIds = () => [...bg.menusMap.keys()];
    assert(menuIds().length >= 2, `Expected startup context menus, got ${JSON.stringify(menuIds())}`);
    assert.equal(bg.menusMap.has('md-download-all'), false, 'md-download-all must not exist when md.enabled is false.');

    // Enabling md adds md-download-all; disabling removes it.
    await bg.sendMessage({ cmd: 'prefs_patch', patch: { md: { enabled: true } } }, bg.optionsSender);
    await new Promise(r => setTimeout(r, 20));
    assert.equal(bg.menusMap.has('md-download-all'), true, 'md-download-all must be created when md.enabled is true.');

    await bg.sendMessage({ cmd: 'prefs_patch', patch: { md: { enabled: false } } }, bg.optionsSender);
    await new Promise(r => setTimeout(r, 20));
    assert.equal(bg.menusMap.has('md-download-all'), false, 'md-download-all must be removed when md.enabled is false.');

    // Clicking ignore menu item sends ignore_element to that exact frameId.
    const ignoreId = menuIds().find(id => /ignore/i.test(id));
    assert(ignoreId, `Expected an ignore context menu item, got ${JSON.stringify(menuIds())}`);
    bg.calls.tabMessages.length = 0;
    bg.browser.menus.onClicked.emit(
      { menuItemId: ignoreId, frameId: 7 },
      bg.tabs.get(1),
    );
    await new Promise(r => setTimeout(r, 20));
    assert(
      bg.calls.tabMessages.some(m => m.tabId === 1 && m.opts?.frameId === 7 && m.msg?.cmd === 'ignore_element'),
      `Clicking ${ignoreId} must send ignore_element to frameId 7, saw ${JSON.stringify(bg.calls.tabMessages)}`,
    );

    // Clicking options menu item opens options page.
    const optId = menuIds().find(id => /options/i.test(id));
    assert(optId, `Expected an options context menu item, got ${JSON.stringify(menuIds())}`);
    const openBefore = bg.calls.openOptionsPage;
    bg.browser.menus.onClicked.emit({ menuItemId: optId }, bg.tabs.get(1));
    await new Promise(r => setTimeout(r, 20));
    assert(bg.calls.openOptionsPage > openBefore, `Clicking ${optId} must call runtime.openOptionsPage().`);
  });

  test('tabs toggles per-site enable state and badge via site_toggle and browserAction.onClicked, and cleans up on tab close', async t => {
    const bg = await bootBackground(t, { initialStorage: defaultSeedStorage() });

    // site_toggle disables example.test and sets disabled "X" badge (K7).
    const t1 = await bg.sendMessage({ cmd: 'site_toggle' }, bg.contentSender(1, 0));
    assert.equal(t1?.enabled, false, `First site_toggle must disable site, got ${JSON.stringify(t1)}`);
    await new Promise(r => setTimeout(r, 30));
    const badgeOff = await bg.browser.browserAction.getBadgeText({ tabId: 1 });
    assert.equal(badgeOff, 'X', `Disabled tab badge must be "X" (K7), got ${JSON.stringify(badgeOff)}`);

    // browserAction.onClicked re-enables example.test and clears badge.
    bg.browser.browserAction.onClicked.emit(bg.tabs.get(1));
    await new Promise(r => setTimeout(r, 40));
    const badgeOn = await bg.browser.browserAction.getBadgeText({ tabId: 1 });
    assert.equal(badgeOn, '', `Re-enabled tab badge must be empty, got ${JSON.stringify(badgeOn)}`);

    // tabs.onUpdated and tabs.onRemoved handle SPA URL change and cleanup cleanly.
    bg.browser.tabs.onUpdated.emit(1, { url: 'https://example.test/next-spa-route' }, {
      ...bg.tabs.get(1),
      url: 'https://example.test/next-spa-route',
    });
    bg.browser.tabs.onRemoved.emit(1, { isWindowClosing: false });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(
      bg.calls.consoleLogs.filter(l => l.level === 'error').length,
      0,
      `tabs.onUpdated/onRemoved must not log errors: ${JSON.stringify(bg.calls.consoleLogs)}`,
    );
  });
});
