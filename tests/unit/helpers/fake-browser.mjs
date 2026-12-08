import { readFileSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { SHARED_DIR, SRC_DIR } from './load-shared.mjs';

export const EXT_ORIGIN = 'moz-extension://baim-unit-test';
export const EXT_ID = 'baim@born-again-imagus';

// Propagate ?baim_inst=<id> across relative ES module imports so every test gets
// a completely fresh background module graph (store, sieve, tabs, downloads, etc.).
let loaderRegistered = false;
function ensureInstanceLoader() {
  if (loaderRegistered) return;
  loaderRegistered = true;
  if (typeof nodeModule.registerHooks === 'function') {
    nodeModule.registerHooks({
      resolve(specifier, context, nextResolve) {
        const result = nextResolve(specifier, context);
        if (context.parentURL && (specifier.startsWith('./') || specifier.startsWith('../'))) {
          try {
            const parentUrl = new URL(context.parentURL);
            const inst = parentUrl.searchParams.get('baim_inst');
            if (inst && result.url.startsWith('file:')) {
              const target = new URL(result.url);
              if (!target.searchParams.has('baim_inst')) {
                target.searchParams.set('baim_inst', inst);
                return { ...result, url: target.href };
              }
            }
          } catch {}
        }
        return result;
      },
    });
    return;
  }
  const hookSource = `
export async function resolve(specifier, context, nextResolve) {
  const result = await nextResolve(specifier, context);
  if (context.parentURL && (specifier.startsWith('./') || specifier.startsWith('../'))) {
    try {
      const parentUrl = new URL(context.parentURL);
      const inst = parentUrl.searchParams.get('baim_inst');
      if (inst && result.url.startsWith('file:')) {
        const target = new URL(result.url);
        if (!target.searchParams.has('baim_inst')) {
          target.searchParams.set('baim_inst', inst);
          return { ...result, url: target.href };
        }
      }
    } catch {}
  }
  return result;
}
`;
  nodeModule.register(`data:text/javascript,${encodeURIComponent(hookSource)}`);
}

function matchUrlPattern(pattern, urlStr) {
  if (pattern === '<all_urls>') return true;
  if (pattern === urlStr) return true;
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch {
    return false;
  }
  const m = /^(\*|https?|file|ftp|moz-extension):\/\/([^/]*)(\/.*)$/.exec(pattern);
  if (!m) return false;
  const [, scheme, hostPat, pathPat] = m;
  const urlScheme = parsed.protocol.slice(0, -1);
  if (scheme === '*') {
    if (urlScheme !== 'http' && urlScheme !== 'https') return false;
  } else if (scheme !== urlScheme) {
    return false;
  }
  if (hostPat !== '*') {
    if (hostPat.startsWith('*.')) {
      const base = hostPat.slice(2);
      if (parsed.hostname !== base && !parsed.hostname.endsWith(`.${base}`)) return false;
    } else if (parsed.hostname !== hostPat) {
      return false;
    }
  }
  const pathRe = new RegExp(`^${pathPat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')}$`);
  return pathRe.test(`${parsed.pathname}${parsed.search}`);
}

let nextInstId = 1;

function makeEvent({ returnFirst = false } = {}) {
  const listeners = new Set();
  return {
    listeners,
    addListener(fn) {
      listeners.add(fn);
    },
    removeListener(fn) {
      listeners.delete(fn);
    },
    hasListener(fn) {
      return listeners.has(fn);
    },
    emit(...args) {
      let firstResult;
      let hasResult = false;
      for (const fn of [...listeners]) {
        const res = fn(...args);
        if (returnFirst && !hasResult && res !== undefined) {
          firstResult = res;
          hasResult = true;
        }
      }
      return returnFirst ? firstResult : undefined;
    },
  };
}

let cachedEnMessages;
function getEnMessages() {
  if (!cachedEnMessages) {
    cachedEnMessages = JSON.parse(readFileSync(join(SRC_DIR, '_locales/en/messages.json'), 'utf8'));
  }
  return cachedEnMessages;
}

let cachedManifest;
function getManifestJson() {
  if (!cachedManifest) {
    cachedManifest = JSON.parse(readFileSync(join(SRC_DIR, 'manifest.json'), 'utf8'));
  }
  return cachedManifest;
}

export function installSharedGlobals() {
  // Load acorn and all SPEC §2.2 shared classic scripts into globalThis (matching background.html).
  const acornCode = readFileSync(join(SRC_DIR, 'lib/acorn.min.js'), 'utf8');
  if (!globalThis.acorn) {
    vm.runInThisContext(acornCode, { filename: join(SRC_DIR, 'lib/acorn.min.js') });
  }
  delete globalThis.BAIM;
  const sharedOrder = [
    'ns.js',
    'url.js',
    'grants.js',
    'shortcuts.js',
    'filename.js',
    'sieve-index.js',
    'sieve-merge.js',
    'sieve-validate.js',
    'sieve-test.js',
    'messages.js',
    'settings-schema.js',
  ];
  for (const file of sharedOrder) {
    const fullPath = join(SHARED_DIR, file);
    vm.runInThisContext(readFileSync(fullPath, 'utf8'), { filename: fullPath });
  }
  return globalThis.BAIM;
}

export function createFakeBrowser(options = {}) {
  const storageData = structuredClone(options.initialStorage || {});
  const manifest = { ...structuredClone(getManifestJson()), ...(options.manifestOverrides || {}) };
  const enMessages = getEnMessages();
  const grantedPermissions = new Set(options.grantedPermissions || []);

  const calls = {
    storageGet: [],
    storageSet: [],
    storageRemove: [],
    storageClear: 0,
    tabMessages: [],
    tabsCreate: [],
    tabsUpdate: [],
    tabsRemove: [],
    windowsCreate: [],
    windowsUpdate: [],
    executeScript: [],
    downloads: [],
    downloadsCancel: [],
    downloadsErase: [],
    menusCreate: [],
    menusRemove: [],
    menusRemoveAll: 0,
    alarmsCreate: [],
    alarmsClear: [],
    historyAdd: [],
    historyDelete: [],
    openOptionsPage: 0,
    runtimeSendMessage: [],
    fetches: [],
    consoleLogs: [],
  };

  let failNextStorageGet = null;
  let failNextStorageSet = null;
  let nextTabId = 10;
  let nextWinId = 10;
  let nextDownloadId = 1;

  const windows = new Map();
  const initialWindows = options.windows || [
    { id: 1, incognito: false, focused: true, type: 'normal', cookieStoreId: 'firefox-default' },
  ];
  for (const w of initialWindows) windows.set(w.id, { ...w });

  const tabs = new Map();
  const initialTabs = options.tabs || [
    {
      id: 1,
      windowId: 1,
      index: 0,
      active: true,
      url: 'https://example.test/page',
      title: 'Example',
      incognito: false,
      cookieStoreId: 'firefox-default',
    },
  ];
  for (const tb of initialTabs) tabs.set(tb.id, { ...tb });

  const downloadsMap = new Map();
  const menusMap = new Map();
  const alarmsMap = new Map();
  const badges = new Map();
  const badgeColors = new Map();
  const titles = new Map();

  let tabMessageResponder = options.tabMessageResponder || (async () => undefined);
  let tabsCreateHook = options.tabsCreateHook || null;
  let windowsCreateHook = options.windowsCreateHook || null;
  let downloadHook = options.downloadHook || null;

  const runtimeOnMessage = makeEvent({ returnFirst: true });
  const runtimeOnInstalled = makeEvent();
  const runtimeOnConnect = makeEvent();
  const menusOnClicked = makeEvent();
  const browserActionOnClicked = makeEvent();
  const tabsOnUpdated = makeEvent();
  const tabsOnRemoved = makeEvent();
  const tabsOnActivated = makeEvent();
  const downloadsOnChanged = makeEvent();
  const alarmsOnAlarm = makeEvent();
  const permissionsOnAdded = makeEvent();
  const permissionsOnRemoved = makeEvent();
  const storageOnChanged = makeEvent();

  const menusApi = {
    onClicked: menusOnClicked,
    create(props, cb) {
      const id = props.id ?? `menu-${menusMap.size + 1}`;
      const entry = { ...structuredClone(props), id };
      menusMap.set(id, entry);
      calls.menusCreate.push(entry);
      if (typeof cb === 'function') cb();
      return id;
    },
    async update(id, props) {
      const cur = menusMap.get(id);
      if (!cur) throw new Error(`Menu item ${id} not found`);
      menusMap.set(id, { ...cur, ...structuredClone(props) });
    },
    async remove(id) {
      calls.menusRemove.push(id);
      if (!menusMap.has(id)) throw new Error(`Cannot find menu item with id ${id}`);
      menusMap.delete(id);
    },
    async removeAll() {
      calls.menusRemoveAll++;
      menusMap.clear();
    },
  };

  const browser = {
    runtime: {
      id: EXT_ID,
      lastError: null,
      getManifest: () => structuredClone(manifest),
      getURL: path => `${EXT_ORIGIN}/${String(path).replace(/^\/+/, '')}`,
      onMessage: runtimeOnMessage,
      onInstalled: runtimeOnInstalled,
      onConnect: runtimeOnConnect,
      async sendMessage(msg) {
        calls.runtimeSendMessage.push(structuredClone(msg));
        return undefined;
      },
      async openOptionsPage() {
        calls.openOptionsPage++;
      },
    },
    storage: {
      onChanged: storageOnChanged,
      local: {
        async get(keys) {
          calls.storageGet.push(keys === undefined ? null : structuredClone(keys));
          if (failNextStorageGet) {
            const err = failNextStorageGet;
            failNextStorageGet = null;
            throw err;
          }
          if (keys === null || keys === undefined) {
            return structuredClone(storageData);
          }
          if (typeof keys === 'string') {
            return Object.hasOwn(storageData, keys) ? { [keys]: structuredClone(storageData[keys]) } : {};
          }
          if (Array.isArray(keys)) {
            const out = {};
            for (const k of keys) {
              if (Object.hasOwn(storageData, k)) out[k] = structuredClone(storageData[k]);
            }
            return out;
          }
          if (typeof keys === 'object') {
            const out = {};
            for (const [k, fallback] of Object.entries(keys)) {
              out[k] = Object.hasOwn(storageData, k) ? structuredClone(storageData[k]) : structuredClone(fallback);
            }
            return out;
          }
          return {};
        },
        async set(items) {
          const clone = structuredClone(items);
          calls.storageSet.push(clone);
          if (failNextStorageSet) {
            const err = failNextStorageSet;
            failNextStorageSet = null;
            throw err;
          }
          for (const [k, v] of Object.entries(clone)) {
            storageData[k] = v;
          }
        },
        async remove(keys) {
          const list = Array.isArray(keys) ? keys : [keys];
          calls.storageRemove.push(list);
          for (const k of list) delete storageData[k];
        },
        async clear() {
          calls.storageClear++;
          for (const k of Object.keys(storageData)) delete storageData[k];
        },
      },
    },
    tabs: {
      onUpdated: tabsOnUpdated,
      onRemoved: tabsOnRemoved,
      onActivated: tabsOnActivated,
      async query(filter = {}) {
        const out = [];
        for (const tab of tabs.values()) {
          if (filter.active !== undefined && tab.active !== filter.active) continue;
          if (filter.windowId !== undefined && tab.windowId !== filter.windowId) continue;
          if (filter.incognito !== undefined && tab.incognito !== filter.incognito) continue;
          if (filter.cookieStoreId !== undefined && tab.cookieStoreId !== filter.cookieStoreId) continue;
          if (filter.url !== undefined) {
            const patterns = Array.isArray(filter.url) ? filter.url : [filter.url];
            if (!patterns.some(pat => matchUrlPattern(pat, tab.url || ''))) continue;
          }
          out.push(structuredClone(tab));
        }
        return out;
      },
      async get(tabId) {
        const tab = tabs.get(tabId);
        if (!tab) throw new Error(`Invalid tab ID: ${tabId}`);
        return structuredClone(tab);
      },
      async create(props = {}) {
        const clone = structuredClone(props);
        calls.tabsCreate.push(clone);
        if (tabsCreateHook) {
          const hooked = await tabsCreateHook(clone, { tabs, windows });
          if (hooked !== undefined) return hooked;
        }
        const winId = clone.windowId ?? 1;
        const win = windows.get(winId) || { id: winId, incognito: false };
        const id = nextTabId++;
        const tab = {
          id,
          windowId: winId,
          index: clone.index ?? tabs.size,
          active: clone.active !== false,
          url: clone.url || 'about:blank',
          title: '',
          incognito: Boolean(win.incognito),
          cookieStoreId: clone.cookieStoreId || (win.incognito ? 'firefox-private' : 'firefox-default'),
        };
        tabs.set(id, tab);
        return structuredClone(tab);
      },
      async update(tabId, props = {}) {
        const clone = structuredClone(props);
        calls.tabsUpdate.push({ tabId, props: clone });
        const tab = tabs.get(tabId);
        if (!tab) throw new Error(`Invalid tab ID: ${tabId}`);
        Object.assign(tab, clone);
        return structuredClone(tab);
      },
      async remove(tabIds) {
        const list = Array.isArray(tabIds) ? tabIds : [tabIds];
        calls.tabsRemove.push(list);
        for (const id of list) {
          tabs.delete(id);
          tabsOnRemoved.emit(id, { isWindowClosing: false });
        }
      },
      async sendMessage(tabId, msg, opts = {}) {
        const entry = { tabId, msg: structuredClone(msg), opts: structuredClone(opts) };
        calls.tabMessages.push(entry);
        return tabMessageResponder(tabId, entry.msg, entry.opts);
      },
      async executeScript(tabId, details) {
        const entry = { tabId, details: structuredClone(details) };
        calls.executeScript.push(entry);
        return [undefined];
      },
    },
    windows: {
      async get(winId) {
        const win = windows.get(winId);
        if (!win) throw new Error(`Invalid window ID: ${winId}`);
        return structuredClone(win);
      },
      async getCurrent() {
        return structuredClone([...windows.values()][0]);
      },
      async getLastFocused() {
        return structuredClone([...windows.values()].find(w => w.focused) || [...windows.values()][0]);
      },
      async getAll() {
        return [...windows.values()].map(w => structuredClone(w));
      },
      async create(props = {}) {
        const clone = structuredClone(props);
        calls.windowsCreate.push(clone);
        if (windowsCreateHook) {
          const hooked = await windowsCreateHook(clone, { tabs, windows });
          if (hooked !== undefined) return hooked;
        }
        const id = nextWinId++;
        const incognito = Boolean(clone.incognito);
        const cookieStoreId = clone.cookieStoreId || (incognito ? 'firefox-private' : 'firefox-default');
        const urls = Array.isArray(clone.url) ? clone.url : [clone.url || 'about:blank'];
        const createdTabs = urls.map((u, idx) => {
          const tid = nextTabId++;
          const tb = {
            id: tid,
            windowId: id,
            index: idx,
            active: idx === 0,
            url: u,
            title: '',
            incognito,
            cookieStoreId,
          };
          tabs.set(tid, tb);
          return tb;
        });
        const win = {
          id,
          incognito,
          type: clone.type || 'normal',
          focused: clone.focused !== false,
          cookieStoreId,
          tabs: createdTabs,
        };
        windows.set(id, win);
        return structuredClone(win);
      },
      async update(winId, props = {}) {
        const clone = structuredClone(props);
        calls.windowsUpdate.push({ winId, props: clone });
        const win = windows.get(winId);
        if (!win) throw new Error(`Invalid window ID: ${winId}`);
        Object.assign(win, clone);
        return structuredClone(win);
      },
    },
    downloads: {
      onChanged: downloadsOnChanged,
      async download(opts = {}) {
        const clone = structuredClone(opts);
        calls.downloads.push(clone);
        if (downloadHook) {
          const hooked = await downloadHook(clone);
          if (hooked !== undefined) return hooked;
        }
        const id = nextDownloadId++;
        downloadsMap.set(id, {
          id,
          url: clone.url,
          filename: clone.filename || '',
          mime: '',
          state: 'in_progress',
          error: null,
          incognito: Boolean(clone.incognito),
          cookieStoreId: clone.cookieStoreId || 'firefox-default',
        });
        return id;
      },
      async search(query = {}) {
        const out = [];
        for (const d of downloadsMap.values()) {
          if (query.id !== undefined && d.id !== query.id) continue;
          if (query.state !== undefined && d.state !== query.state) continue;
          out.push(structuredClone(d));
        }
        return out;
      },
      async cancel(id) {
        calls.downloadsCancel.push(id);
        const d = downloadsMap.get(id);
        if (d) d.state = 'interrupted';
      },
      async erase(query = {}) {
        calls.downloadsErase.push(structuredClone(query));
        const removed = [];
        for (const [id, d] of [...downloadsMap.entries()]) {
          if (query.id !== undefined && d.id !== query.id) continue;
          downloadsMap.delete(id);
          removed.push(id);
        }
        return removed;
      },
    },
    menus: menusApi,
    contextMenus: menusApi,
    browserAction: {
      onClicked: browserActionOnClicked,
      async setBadgeText({ text = '', tabId = null } = {}) {
        badges.set(tabId ?? null, String(text));
      },
      async getBadgeText({ tabId = null } = {}) {
        return badges.get(tabId ?? null) ?? badges.get(null) ?? '';
      },
      async setBadgeBackgroundColor({ color = '', tabId = null } = {}) {
        badgeColors.set(tabId ?? null, color);
      },
      async setBadgeTextColor({ color = '', tabId = null } = {}) {
        badgeColors.set(`text:${tabId ?? ''}`, color);
      },
      async setTitle({ title = '', tabId = null } = {}) {
        titles.set(tabId ?? null, String(title));
      },
      async getTitle({ tabId = null } = {}) {
        return titles.get(tabId ?? null) ?? titles.get(null) ?? '';
      },
      async setIcon() {},
    },
    alarms: {
      onAlarm: alarmsOnAlarm,
      create(name, info = {}) {
        const entry = { name, ...structuredClone(info) };
        alarmsMap.set(name, entry);
        calls.alarmsCreate.push(entry);
      },
      async get(name) {
        return alarmsMap.has(name) ? structuredClone(alarmsMap.get(name)) : undefined;
      },
      async getAll() {
        return [...alarmsMap.values()].map(a => structuredClone(a));
      },
      async clear(name) {
        calls.alarmsClear.push(name);
        return alarmsMap.delete(name);
      },
      async clearAll() {
        alarmsMap.clear();
        return true;
      },
    },
    permissions: {
      onAdded: permissionsOnAdded,
      onRemoved: permissionsOnRemoved,
      async contains({ permissions = [] } = {}) {
        return permissions.every(p => grantedPermissions.has(p));
      },
      async request({ permissions = [] } = {}) {
        for (const p of permissions) grantedPermissions.add(p);
        permissionsOnAdded.emit({ permissions });
        return true;
      },
      async remove({ permissions = [] } = {}) {
        for (const p of permissions) grantedPermissions.delete(p);
        permissionsOnRemoved.emit({ permissions });
        return true;
      },
    },
    history: {
      async addUrl({ url }) {
        calls.historyAdd.push(url);
      },
      async deleteUrl({ url }) {
        calls.historyDelete.push(url);
      },
      async getVisits({ url }) {
        return calls.historyAdd.includes(url) ? [{ visitId: '1', visitTime: Date.now() }] : [];
      },
    },
    i18n: {
      getUILanguage: () => 'en-US',
      getMessage(key, subs) {
        let msg = enMessages[key]?.message || '';
        if (!msg) return '';
        const list = Array.isArray(subs) ? subs : (subs === undefined ? [] : [subs]);
        for (let i = 0; i < list.length; i++) {
          msg = msg.replaceAll(`$${i + 1}`, String(list[i]));
        }
        return msg;
      },
    },
    extension: {
      async isAllowedIncognitoAccess() {
        return true;
      },
    },
  };

  const control = {
    browser,
    calls,
    storageData,
    tabs,
    windows,
    downloadsMap,
    menusMap,
    alarmsMap,
    badges,
    titles,
    grantedPermissions,
    setTabMessageResponder(fn) {
      tabMessageResponder = fn;
    },
    setTabsCreateHook(fn) {
      tabsCreateHook = fn;
    },
    setWindowsCreateHook(fn) {
      windowsCreateHook = fn;
    },
    setDownloadHook(fn) {
      downloadHook = fn;
    },
    failNextStorageGet(err) {
      failNextStorageGet = err;
    },
    failNextStorageSet(err) {
      failNextStorageSet = err;
    },
    sendMessage(msg, sender = {}) {
      return runtimeOnMessage.emit(msg, sender);
    },
    emitDownloadChange(delta) {
      if (delta.id !== undefined && downloadsMap.has(delta.id)) {
        const cur = downloadsMap.get(delta.id);
        if (delta.state?.current !== undefined) cur.state = delta.state.current;
        if (delta.error?.current !== undefined) cur.error = delta.error.current;
        if (delta.mime?.current !== undefined) cur.mime = delta.mime.current;
        if (delta.filename?.current !== undefined) cur.filename = delta.filename.current;
      }
      downloadsOnChanged.emit(delta);
    },
  };

  return control;
}

export function createExtensionFetch(externalFetchHandler, callsLog, overrides = {}) {
  return async function fakeFetch(input, init) {
    const url = typeof input === 'string' ? input : (input instanceof URL ? input.href : input?.url || String(input));
    callsLog?.push({ url, init: init ? { method: init.method, headers: init.headers, credentials: init.credentials, hasSignal: Boolean(init.signal) } : {} });

    if (url.startsWith(`${EXT_ORIGIN}/`)) {
      const relPath = url.slice(EXT_ORIGIN.length + 1).split('?')[0];
      if (Object.hasOwn(overrides, relPath)) {
        const val = overrides[relPath];
        if (val instanceof Error) throw val;
        const body = typeof val === 'string' ? val : JSON.stringify(val);
        return new Response(body, {
          status: 200,
          headers: { 'content-type': relPath.endsWith('.json') ? 'application/json' : 'text/plain' },
        });
      }
      const diskPath = join(SRC_DIR, relPath);
      const buf = readFileSync(diskPath);
      const type = relPath.endsWith('.json')
        ? 'application/json; charset=utf-8'
        : relPath.endsWith('.css')
          ? 'text/css; charset=utf-8'
          : 'application/octet-stream';
      return new Response(buf, { status: 200, headers: { 'content-type': type } });
    }

    if (typeof externalFetchHandler === 'function') {
      return externalFetchHandler(url, init);
    }
    throw new Error(`Unexpected network fetch in unit test: ${url}`);
  };
}

const savedGlobalsByTest = new WeakMap();

export async function bootBackground(t, options = {}) {
  ensureInstanceLoader();
  const instId = `inst-${nextInstId++}`;

  // Capture the true process globals ONCE per test context so calling bootBackground(t)
  // multiple times in one test restores the real originals instead of an earlier mock (F75).
  if (!savedGlobalsByTest.has(t)) {
    const orig = {
      browser: globalThis.browser,
      fetch: globalThis.fetch,
      BAIM: globalThis.BAIM,
      warn: console.warn,
      error: console.error,
      info: console.info,
    };
    savedGlobalsByTest.set(t, orig);
    t.after(() => {
      if (orig.browser === undefined) delete globalThis.browser;
      else globalThis.browser = orig.browser;
      globalThis.fetch = orig.fetch;
      if (orig.BAIM === undefined) delete globalThis.BAIM;
      else globalThis.BAIM = orig.BAIM;
      console.warn = orig.warn;
      console.error = orig.error;
      console.info = orig.info;
      savedGlobalsByTest.delete(t);
    });
  }

  const fake = createFakeBrowser(options);
  let externalFetch = options.fetchHandler || null;
  const extOverrides = options.extensionFiles || {};

  globalThis.browser = fake.browser;
  globalThis.fetch = createExtensionFetch(
    (url, init) => {
      if (!externalFetch) throw new Error(`Unexpected network fetch in unit test: ${url}`);
      return externalFetch(url, init);
    },
    fake.calls.fetches,
    extOverrides,
  );

  const captureConsole = level => (...args) => {
    fake.calls.consoleLogs.push({ level, text: args.map(a => (a instanceof Error ? a.message : String(a))).join(' ') });
  };
  if (options.captureConsole !== false) {
    console.warn = captureConsole('warn');
    console.error = captureConsole('error');
    console.info = captureConsole('info');
  }

  const BAIM = installSharedGlobals();

  const mainUrl = `${pathToFileURL(join(SRC_DIR, 'background/main.mjs')).href}?baim_inst=${instId}`;
  const mainMod = await import(mainUrl);

  // Wait for background ready gate unless caller intentionally wants ready to fail or test immediate state.
  if (options.waitReady !== false) {
    const res = await fake.sendMessage(
      { cmd: 'prefs_get', keys: ['schemaVersion'] },
      { url: `${EXT_ORIGIN}/options/options.html` },
    );
    if (!options.allowNotReady && res?.error === 'not_ready') {
      throw new Error(`Background failed to become ready. Console logs: ${JSON.stringify(fake.calls.consoleLogs)}`);
    }
  }

  return {
    ...fake,
    BAIM,
    instId,
    mainMod,
    optionsSender: { url: `${EXT_ORIGIN}/options/options.html`, tab: { id: 900, url: `${EXT_ORIGIN}/options/options.html`, incognito: false, cookieStoreId: 'firefox-default' } },
    onboardingSender: { url: `${EXT_ORIGIN}/options/onboarding.html`, tab: { id: 901, url: `${EXT_ORIGIN}/options/onboarding.html`, incognito: false, cookieStoreId: 'firefox-default' } },
    contentSender: (tabId = 1, frameId = 0) => {
      const tab = fake.tabs.get(tabId) || { id: tabId, windowId: 1, url: 'https://example.test/page', incognito: false, cookieStoreId: 'firefox-default' };
      return { tab: structuredClone(tab), frameId, url: tab.url };
    },
    setFetchHandler(fn) {
      externalFetch = fn;
    },
    async importBg(relFile) {
      const url = `${pathToFileURL(join(SRC_DIR, 'background', relFile)).href}?baim_inst=${instId}`;
      return import(url);
    },
  };
}
