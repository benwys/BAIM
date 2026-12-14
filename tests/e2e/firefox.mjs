import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createConnection, createServer as createNetServer } from 'node:net';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url);

async function mainCheckoutFromGitFile() {
  let gitFile;
  try {
    gitFile = await readFile(join(root, '.git'), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'EISDIR') return;
    throw error;
  }

  const gitdir = /^gitdir:[ \t]+([^\r\n]+)\r?\n?$/.exec(gitFile)?.[1];
  if (!gitdir) return;
  const worktreesDir = dirname(resolve(root, gitdir));
  const metadataDir = dirname(worktreesDir);
  if (basename(worktreesDir) === 'worktrees' && basename(metadataDir) === '.git') {
    return dirname(metadataDir);
  }
}

function resolvePackage(path) {
  try {
    return require.resolve(path);
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
  }
}

async function loadPuppeteer() {
  const override = process.env.BAIM_NODE_MODULES;
  if (override) {
    const entry = resolvePackage(resolve(override, 'puppeteer-core'));
    if (!entry) throw new Error(`Cannot find puppeteer-core in BAIM_NODE_MODULES=${override}`);
    return require(entry).default;
  }

  let entry = resolvePackage('puppeteer-core');
  if (!entry) {
    const checkout = await mainCheckoutFromGitFile();
    if (checkout) entry = resolvePackage(join(checkout, 'node_modules', 'puppeteer-core'));
  }
  if (!entry) {
    throw new Error('Install the project dependencies with npm ci or set BAIM_NODE_MODULES to an existing node_modules directory.');
  }
  return require(entry).default;
}

async function filesExist(paths) {
  try {
    await Promise.all(paths.map(path => access(path)));
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

export async function readExtension(directory) {
  const manifestPath = join(directory, 'manifest.json');
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read the add-on manifest at ${manifestPath}: ${error.message}`, {
      cause: error,
    });
  }

  const manifestVersion = Number(manifest.manifest_version);
  assert(manifestVersion === 2 || manifestVersion === 3,
    `The add-on manifest at ${manifestPath} must declare manifest_version 2 or 3.`);

  const id = manifest.browser_specific_settings?.gecko?.id ?? manifest.applications?.gecko?.id;
  if (id !== undefined) {
    assert(typeof id === 'string' && id.length > 0 && basename(id) === id && !['.', '..'].includes(id),
      `The add-on manifest at ${manifestPath} declares an invalid Gecko ID.`);
  }

  const options = manifest.options_ui?.page ?? manifest.options_page;
  assert(options, `The add-on manifest at ${manifestPath} needs an options page.`);

  const usesUserScripts = manifestVersion >= 3 &&
    Boolean(manifest.optional_permissions?.includes('userScripts'));
  if (usesUserScripts) {
    assert(id, `The add-on manifest at ${manifestPath} needs a Gecko ID to pre-grant userScripts.`);
  }

  const hasSeedData = await filesExist([
    join(directory, 'data/defaults.json'),
    join(directory, 'data/sieve.json'),
  ]);

  return { directory, id, manifest, manifestVersion, options, usesUserScripts, hasSeedData };
}

function buildFixtureSieve(port) {
  const host = `127\\.0\\.0\\.1:${port}`;
  const origin = `http://127.0.0.1:${port}`;
  return {
    _BAIM_E2E: {
      link: `^${host}/album\\.html$`,
      res: `:
const album = new DOMParser().parseFromString($._, 'text/html');
return Array.from(album.querySelectorAll('li a'), link =>
    [new URL(link.getAttribute('href'), $[0]).href, link.textContent]);`,
    },
    _BAIM_E2E_D04_REGEX: {
      link: `^${host}/d04-regex\\?n=(\\d+)$`,
      to: `${origin}/large.png`,
    },
    _BAIM_E2E_D04_SYNC: {
      link: `^${host}/d04-sync\\?n=(\\d+)$`,
      to: `:
return $[1] === '2' ? '${origin}/album-one.png' : '${origin}/large.png';`,
    },
    _BAIM_E2E_D04_SKIP: {
      link: `^${host}/d04-skip\\?target=(.+)$`,
      url: ":''",
      res: `:
return new URL($[1], $[0]).href;`,
    },
    _BAIM_E2E_COMPAT_CFG: {
      link: `^${host}/compat-cfg$`,
      to: `:
return typeof cfg?.hz?.capWH === 'boolean' ? '${origin}/large.png' : '';`,
    },
    _BAIM_E2E_COMPAT_PLATFORM: {
      link: `^${host}/compat-platform$`,
      to: `:
return platform === 'firefox' ? '${origin}/large.png' : '';`,
    },
    _BAIM_E2E_COMPAT_APP: {
      link: `^${host}/compat-app$`,
      to: `:
return app && typeof app.name === 'string' && app.name.length > 0 && app.name !== 'Imagus mod'
  ? '${origin}/large.png' : '';`,
    },
    _BAIM_E2E_COMPAT_PORT: {
      link: `^${host}/compat-port$`,
      to: `:
if (typeof catchEvent !== 'object' || typeof loadVideoJS !== 'undefined') return '';
Port.send({ cmd: 'open', url: '${origin}/album-two.png', active: false });
return '${origin}/large.png';`,
    },
    _BAIM_E2E_CSP_JS: {
      link: `^${host}/csp-js$`,
      to: `:
return '${origin}/large.png';`,
    },
    _BAIM_E2E_ALBUM3: {
      link: `^${host}/album3\\.html$`,
      res: `:
const album = new DOMParser().parseFromString($._, 'text/html');
return Array.from(album.querySelectorAll('li a'), link =>
    [new URL(link.getAttribute('href'), $[0]).href, link.textContent]);`,
    },
    _BAIM_E2E_ALBUM_N7: {
      link: `^${host}/album-n7\\.html$`,
      res: `:
const album = new DOMParser().parseFromString($._, 'text/html');
return Array.from(album.querySelectorAll('li a'), link =>
    [new URL(link.getAttribute('href'), $[0]).href, link.textContent]);`,
    },
    _BAIM_E2E_MD_ALBUM_SAME: {
      link: `^${host}/md-albums\\.html\\?gallery=1&page=2$`,
      res: `:
return [
  ['${origin}/album-one.png?same=1', 'Same gallery item 1'],
  ['${origin}/album-two.png?same=2', 'Same gallery item 2'],
];`,
    },
    _BAIM_E2E_MD_LAZY: {
      link: `^${host}/md-lazy$`,
      res: `:
return Array.from({ length: 20 }, (_, i) => ['${origin}/md-hop/' + i, 'Slide ' + i]);`,
    },
    _BAIM_E2E_MD_HOP: {
      link: `^${host}/md-hop/([0-9]+)$`,
      res: `:
return '${origin}/large.png?slide=' + $._.trim();`,
    },
    _BAIM_E2E_MD1_PROBE: {
      link: `^${host}/md1-probe$`,
      to: `:
const b = typeof BAIM === 'object' ? BAIM.bridge : null;
const fns = ['probeElement', 'resolveElement', 'onGalleryState', 'getOpenGallery',
  'setHoverSuppressed', 'getOverlayRoot', 'getPrefs', 'onPrefsChanged'];
const hasBridge = Boolean(b && Object.isFrozen(b) && fns.every(k => typeof b[k] === 'function'));
const hasMdGlobals = Boolean(
  (typeof BAIM === 'object' && BAIM.md) ||
  typeof globalThis.__baimMd !== 'undefined' ||
  typeof globalThis.mdScan !== 'undefined',
);
return hasBridge && !hasMdGlobals ? '${origin}/large.png' : '';`,
    },
    _BAIM_E2E_D31_XHR: {
      link: `^${host}/d31-xhr$`,
      url: ':""',
      res: `:
const isShim = !/\\[native code\\]/.test(String(XMLHttpRequest));
const x = new XMLHttpRequest();
x.open('GET', '${origin}/album.html' + (true ? '' : ''), false);
x.send();
const ct = typeof x.getResponseHeader === 'function' ? (x.getResponseHeader('content-type') || '') : '';
return isShim && x.status === 200 && ct.includes('text/html') ? '${origin}/large.png' : '';`,
    },
    _BAIM_E2E_S1_EXT_VJS: {
      link: `^${host}/s1-ext-vjs$`,
      url: 'data:,$&',
      res: `:
this.TRG.IMGS_ext_data = [
  '//' + 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"></svg>',
  '<imagus-extension type="videojs" url="${origin}/hls/clip.m3u8"></imagus-extension>S1 EXT Video',
];
return 'imagus://extension';`,
      loop: 1,
    },
    _BAIM_E2E_S1_EXT_VJS_WEBM: {
      link: `^${host}/s1-ext-vjs-webm$`,
      url: 'data:,$&',
      res: `:
this.TRG.IMGS_ext_data = [
  '//' + 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"></svg>',
  '<imagus-extension type="videojs" url="${origin}/clip.webm"></imagus-extension>S1 EXT WebM Video',
];
return 'imagus://extension';`,
      loop: 1,
    },
    _BAIM_E2E_COOKIE_ECHO: {
      link: `^${host}/cookie-resolve\\?id=(\\w+)$`,
      res: `:
return '${origin}/large.png?echo=' + encodeURIComponent($._.trim());`,
    },
    _BAIM_E2E_B3_A: {
      link: `^${host}/b3-slow$`,
      res: `:
return '${origin}/album-one.png?rule=A';`,
    },
    _BAIM_E2E_B3_B: {
      link: `^${host}/b3-other$`,
      res: `:
return '${origin}/album-two.png?rule=B';`,
    },
    _BAIM_E2E_B6_PROBE: {
      link: `^${host}/b6-probe$`,
      to: `:
const q = this.preloading;
if (q && q.visible instanceof Set && q.deferred instanceof Set) {
  document.documentElement.dataset.baimB6Queue = JSON.stringify({
    visible: q.visible.size,
    deferred: q.deferred.size,
    total: q.visible.size + q.deferred.size,
    visibleConnected: [...q.visible].every(el => el.isConnected),
    deferredConnected: [...q.deferred].every(el => el.isConnected),
  });
} else {
  document.documentElement.dataset.baimB6Queue = JSON.stringify({
    legacyLength: Array.isArray(q) ? q.length : -1,
  });
}
return '${origin}/large.png';`,
    },
    _BAIM_E2E_COMPAT_WRAP: {
      link: `^${host}/compat-wrap$`,
      to: `:
if (!this._baimShowWrapped) {
  const origShow = this.show;
  this._baimShowWrapped = true;
  this.show = function(...args) {
    document.documentElement.dataset.baimShowWrapped = '1';
    return origShow.apply(this, args);
  };
}
return '${origin}/large.png';`,
    },
  };
}

export async function seedProfile(profile, extension, fixtures, seedStorage, {
  allowPrivateBrowsing = false,
  extraPermissions = [],
} = {}) {
  const { directory, id, usesUserScripts, hasSeedData } = extension;
  const preGrants = [...extraPermissions];
  if (usesUserScripts) preGrants.push('userScripts');
  if (allowPrivateBrowsing) preGrants.push('internal:privateBrowsingAllowed');
  if (preGrants.length > 0 && id) {
    // Firefox imports pre-granted optional/internal permissions from extension-preferences.json.
    await writeFile(join(profile, 'extension-preferences.json'), JSON.stringify({
      [id]: { permissions: [...new Set(preGrants)], origins: [], data_collection: [] },
    }));
  }

  if (!seedStorage || !id || !hasSeedData) return { seededStorage: false };

  const defaults = JSON.parse(await readFile(join(directory, 'data/defaults.json'), 'utf8'));
  const bundledSieve = JSON.parse(await readFile(join(directory, 'data/sieve.json'), 'utf8'));
  const preferences = {
    ...defaults,
    tls: { ...defaults.tls, autoUpdateSieve: false },
    sieve: {
      ...buildFixtureSieve(fixtures.port),
      ...bundledSieve,
    },
  };

  // Seed Firefox's file-backed storage.local in version-0 format before install
  // so options can open during startup and MV2 migration 1 is exercised.
  const storageDir = join(profile, 'browser-extension-data', id);
  await mkdir(storageDir, { recursive: true });
  await writeFile(join(storageDir, 'storage.js'), JSON.stringify(
    Object.fromEntries(Object.entries(preferences).map(([key, value]) => [
      key, JSON.stringify(value),
    ])),
  ));
  return { seededStorage: true };
}

const chromeScopeCache = new WeakMap();
const marionetteClients = new WeakMap();
const firefoxMajorCache = new Map();

function detectFirefoxMajorVersion(executablePath) {
  if (firefoxMajorCache.has(executablePath)) return firefoxMajorCache.get(executablePath);
  let major = null;
  try {
    const out = execFileSync(executablePath, ['--version'], {
      encoding: 'utf8',
      timeout: 5_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const match = /\b(\d+)\.\d+/.exec(out);
    if (match) major = Number(match[1]);
  } catch {
    major = null;
  }
  firefoxMajorCache.set(executablePath, major);
  return major;
}

async function allocateFreePort() {
  const server = createNetServer();
  await new Promise((resolvePort, rejectPort) => {
    server.once('error', rejectPort);
    server.listen(0, '127.0.0.1', resolvePort);
  });
  const { port } = server.address();
  await new Promise(resolveClose => server.close(resolveClose));
  return port;
}

// Minimal Marionette TCP client used on Firefox 140 ESR where BiDi lacks moz:scope: chrome.
class MarionetteClient {
  constructor(port) {
    this.port = port;
    this.nextId = 1;
    this.buf = Buffer.alloc(0);
    this.pending = new Map();
    this.sock = null;
    this._chromeQueue = Promise.resolve();
    this.greetingResolve = null;
    this.greetingPromise = new Promise(resolveGreeting => {
      this.greetingResolve = resolveGreeting;
    });
  }

  async connect(timeoutMs = 15_000) {
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      try {
        await new Promise((resolveSock, rejectSock) => {
          const sock = createConnection({ host: '127.0.0.1', port: this.port }, () => {
            this.sock = sock;
            resolveSock();
          });
          sock.once('error', rejectSock);
        });
        break;
      } catch {
        await delay(100);
      }
    }
    if (!this.sock) {
      throw new Error(`Could not connect to Marionette on 127.0.0.1:${this.port} within ${timeoutMs}ms.`);
    }
    this.sock.on('data', chunk => {
      this.buf = Buffer.concat([this.buf, chunk]);
      this._drain();
    });
    this.sock.on('error', error => this._rejectPending(error));
    this.sock.on('close', () => this._rejectPending(new Error('Marionette connection closed.')));
    await this.greetingPromise;
    return this.send('WebDriver:NewSession', { webSocketUrl: true });
  }

  _rejectPending(error) {
    for (const entry of this.pending.values()) entry.reject(error);
    this.pending.clear();
  }

  _drain() {
    while (true) {
      const colon = this.buf.indexOf(0x3a);
      if (colon === -1) return;
      const len = Number(this.buf.subarray(0, colon).toString('ascii'));
      if (!Number.isFinite(len) || this.buf.length < colon + 1 + len) return;
      const body = this.buf.subarray(colon + 1, colon + 1 + len).toString('utf8');
      this.buf = this.buf.subarray(colon + 1 + len);
      const msg = JSON.parse(body);
      if (!Array.isArray(msg)) {
        this.greetingResolve?.(msg);
        this.greetingResolve = null;
      } else {
        const [, id, err, res] = msg;
        const pending = this.pending.get(id);
        if (pending) {
          this.pending.delete(id);
          if (err) pending.reject(new Error(`Marionette error: ${JSON.stringify(err)}`));
          else pending.resolve(res);
        }
      }
    }
  }

  send(cmd, params = {}) {
    if (!this.sock || this.sock.destroyed) {
      return Promise.reject(new Error(`Cannot send ${cmd}: Marionette socket is closed.`));
    }
    const id = this.nextId++;
    const payload = JSON.stringify([0, id, cmd, params]);
    const frame = `${Buffer.byteLength(payload, 'utf8')}:${payload}`;
    return new Promise((resolveCmd, rejectCmd) => {
      this.pending.set(id, { resolve: resolveCmd, reject: rejectCmd });
      this.sock.write(frame);
    });
  }

  evalChrome(fn, args = []) {
    const run = async () => {
      await this.send('Marionette:SetContext', { value: 'chrome' });
      try {
        const res = await this.send('WebDriver:ExecuteScript', {
          script: `return (${fn.toString()})(...arguments);`,
          args,
        });
        return res?.value;
      } finally {
        await this.send('Marionette:SetContext', { value: 'content' }).catch(() => {});
      }
    };
    const next = this._chromeQueue.then(run, run);
    this._chromeQueue = next.catch(() => {});
    return next;
  }

  async close() {
    if (!this.sock || this.sock.destroyed) return;
    try {
      await Promise.race([
        this.send('WebDriver:DeleteSession', {}),
        delay(2_000),
      ]);
    } catch {}
    this.sock.destroy();
  }
}

// F125: Firefox 140 can throw in Remote Agent's preload .apply() when a
// cross-origin child is torn down. Puppeteer installs these two helpers even
// for CSS-only suites. Keep live realm calls and sandbox bindings intact.
export function isEsrAriaPreload(version, { method, params }) {
  if (!/^140(?:\.|$)/.test(version) || method !== 'script.addPreloadScript' || params?.sandbox) return false;
  const [arg] = params?.arguments ?? [];
  return arg?.type === 'channel' &&
    /^__puppeteer__.+_page_exposeFunction___ariaQuerySelector(?:All)?$/.test(arg.value?.channel);
}

async function createAttachedBiDiTransport(wsUrl, session) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolveOpen, rejectOpen) => {
    ws.addEventListener('open', resolveOpen, { once: true });
    ws.addEventListener('error', rejectOpen, { once: true });
  });
  const transport = {
    onmessage: undefined,
    onclose: undefined,
    send(raw) {
      const msg = JSON.parse(raw);
      if (isEsrAriaPreload(session.capabilities.browserVersion, msg)) {
        // Puppeteer handles unsupported exposed-function preloads. No script
        // ID is issued, so no synthetic removal or console filtering is needed.
        queueMicrotask(() => transport.onmessage?.(JSON.stringify({
          id: msg.id, type: 'error', error: 'unsupported operation',
          message: 'BAIM Firefox 140 harness disables main-realm Puppeteer ARIA preloads (F125)',
        })));
        return;
      }
      if (msg.method === 'session.new') {
        queueMicrotask(() => {
          transport.onmessage?.(JSON.stringify({
            id: msg.id,
            type: 'success',
            result: {
              sessionId: session.sessionId,
              capabilities: session.capabilities,
            },
          }));
        });
        return;
      }
      if (msg.method === 'session.end') {
        queueMicrotask(() => {
          transport.onmessage?.(JSON.stringify({ id: msg.id, type: 'success', result: {} }));
        });
        return;
      }
      if (ws.readyState === WebSocket.OPEN) ws.send(raw);
    },
    close() {
      try { ws.close(); } catch {}
    },
  };
  ws.addEventListener('message', ev => transport.onmessage?.(String(ev.data)));
  ws.addEventListener('close', () => transport.onclose?.());
  return transport;
}

function toBiDiArg(value) {
  if (value === null) return { type: 'null' };
  if (value === undefined) return { type: 'undefined' };
  if (typeof value === 'string') return { type: 'string', value };
  if (typeof value === 'number') return { type: 'number', value };
  if (typeof value === 'boolean') return { type: 'boolean', value };
  throw new TypeError(`Unsupported chrome evaluation argument type: ${typeof value}`);
}

async function evalChrome(browser, fn, args = [], errorMessage = 'Firefox chrome evaluation failed.') {
  const marionette = marionetteClients.get(browser);
  if (marionette) {
    return marionette.evalChrome(fn, args);
  }
  const { result: { contexts } } = await browser.connection.send(
    'browsingContext.getTree', { 'moz:scope': 'chrome', maxDepth: 0 },
  );
  const { result } = await browser.connection.send('script.callFunction', {
    target: { context: contexts[0].context },
    functionDeclaration: fn.toString(),
    arguments: args.map(toBiDiArg),
    awaitPromise: false,
  });
  assert.equal(result.type, 'success', errorMessage);
  return result.result?.value;
}

export async function hasChromeScope(browser) {
  if (chromeScopeCache.has(browser)) return chromeScopeCache.get(browser);
  if (marionetteClients.has(browser)) {
    chromeScopeCache.set(browser, true);
    return true;
  }
  let supported = false;
  try {
    const { result: { contexts } } = await browser.connection.send(
      'browsingContext.getTree', { 'moz:scope': 'chrome', maxDepth: 0 },
    );
    if (contexts?.length) {
      const { result } = await browser.connection.send('script.callFunction', {
        target: { context: contexts[0].context },
        functionDeclaration: (() => typeof globalThis.WebExtensionPolicy !== 'undefined').toString(),
        arguments: [],
        awaitPromise: false,
      });
      supported = result.type === 'success' && result.result?.value === true;
    }
  } catch {
    supported = false;
  }
  chromeScopeCache.set(browser, supported);
  return supported;
}

function buildFirefoxPrefs(extension, fixtures, downloadsDir, seededStorage) {
  return {
    'intl.locale.requested': 'en-US',
    ...(extension.id && extension.uuid && {
      'extensions.webextensions.uuids': JSON.stringify({ [extension.id]: extension.uuid }),
    }),
    ...(seededStorage && { 'extensions.webextensions.ExtensionStorageIDB.enabled': false }),
    'privacy.userContext.enabled': true,
    // Keep image/png transferables cached in nsBaseClipboard under headless mode (needed on Firefox 140 ESR).
    'widget.clipboard.use-cached-data.enabled': true,
    'network.proxy.type': 1,
    'network.proxy.http': '127.0.0.1',
    'network.proxy.http_port': fixtures.port,
    'network.proxy.ssl': '127.0.0.1',
    'network.proxy.ssl_port': fixtures.port,
    'network.proxy.no_proxies_on': '',
    'network.proxy.allow_hijacking_localhost': true,
    'network.proxy.failover_direct': false,
    'network.dns.disablePrefetch': true,
    'network.prefetch-next': false,
    'network.http.http3.enabled': false,
    'network.trr.mode': 5,
    'media.peerconnection.enabled': false,
    'browser.download.folderList': 2,
    'browser.download.dir': downloadsDir,
    'browser.download.useDownloadDir': true,
    'browser.download.manager.showWhenStarting': false,
  };
}

async function waitForTcpPort(port, timeoutMs = 15_000, proc = null) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (proc && proc.exitCode !== null) return false;
    try {
      await new Promise((resolveConn, rejectConn) => {
        const sock = createConnection({ host: '127.0.0.1', port }, () => {
          sock.destroy();
          resolveConn();
        });
        sock.once('error', rejectConn);
      });
      return true;
    } catch {
      await delay(50);
    }
  }
  return false;
}

async function launchFirefoxWithMarionette(puppeteer, executablePath, profile, prefs) {
  const marionettePort = await allocateFreePort();
  const bidiPort = await allocateFreePort();
  const userPrefs = {
    'app.normandy.api_url': '',
    'app.update.disabledForTesting': true,
    'browser.contentblocking.features.standard': '-tp,tpPrivate,cookieBehavior0,-cryptoTP,-fp',
    'browser.newtabpage.enabled': false,
    'browser.safebrowsing.blockedURIs.enabled': false,
    'browser.safebrowsing.downloads.enabled': false,
    'browser.safebrowsing.malware.enabled': false,
    'browser.safebrowsing.phishing.enabled': false,
    'browser.shell.checkDefaultBrowser': false,
    'browser.startup.page': 0,
    'browser.startup.homepage': 'about:blank',
    'browser.startup.homepage_override.mstone': 'ignore',
    'browser.tabs.warnOnClose': false,
    'browser.tabs.warnOnCloseOtherTabs': false,
    'browser.tabs.warnOnOpen': false,
    'browser.warnOnQuit': false,
    'datareporting.policy.dataSubmissionEnabled': false,
    'dom.disable_open_during_load': false,
    'extensions.update.enabled': false,
    'fission.webContentIsolationStrategy': 0,
    'focusmanager.testmode': true,
    'javascript.options.showInConsole': true,
    'network.cookie.sameSite.laxByDefault': false,
    'services.settings.server': 'data:,#remote-settings-dummy/v1',
    'toolkit.cosmeticAnimations.enabled': false,
    'toolkit.startup.max_resumed_crashes': -1,
    'toolkit.telemetry.reportingpolicy.firstRun': false,
    ...prefs,
    'marionette.port': marionettePort,
    'remote.active-protocols': 3,
  };
  await writeFile(
    join(profile, 'user.js'),
    Object.entries(userPrefs).map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join('\n') + '\n',
  );

  const proc = spawn(executablePath, [
    '--headless',
    '--no-remote',
    '--profile', profile,
    '--marionette',
    '--remote-allow-system-access',
    `--remote-debugging-port=${bidiPort}`,
  ], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...process.env,
      MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1',
      MOZ_REMOTE_SETTINGS_DISABLED: '1',
    },
  });
  let stderrTail = '';
  proc.stderr.on('data', chunk => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
  });
  const exited = new Promise(resolveExit => proc.once('exit', resolveExit));

  const marionette = new MarionetteClient(marionettePort);
  let browser;
  try {
    const ready = await waitForTcpPort(bidiPort, 15_000, proc);
    if (!ready) {
      throw new Error(`Firefox BiDi port ${bidiPort} did not open (exitCode=${proc.exitCode}). ${stderrTail}`.trim());
    }
    const session = await marionette.connect(15_000);
    const rawWsUrl = session?.capabilities?.webSocketUrl;
    const wsUrl = (typeof rawWsUrl === 'string' && rawWsUrl.startsWith('ws://'))
      ? rawWsUrl
      : `ws://127.0.0.1:${bidiPort}/session`;
    const transport = await createAttachedBiDiTransport(wsUrl, session);
    browser = await puppeteer.connect({
      transport,
      protocol: 'webDriverBiDi',
      defaultViewport: { width: 1120, height: 800 },
      protocolTimeout: 10_000,
    });
  } catch (error) {
    await marionette.close().catch(() => {});
    proc.kill('SIGTERM');
    await Promise.race([exited, delay(2_000)]);
    if (proc.exitCode === null) proc.kill('SIGKILL');
    if (stderrTail && !String(error?.message || '').includes(stderrTail)) {
      error.message = `${error.message}\nFirefox stderr:\n${stderrTail}`;
    }
    throw error;
  }

  marionetteClients.set(browser, marionette);
  chromeScopeCache.set(browser, true);

  let closed = false;
  browser.close = async () => {
    if (closed) return;
    closed = true;
    await browser.disconnect().catch(() => {});
    await marionette.close().catch(() => {});
    if (proc.exitCode === null) {
      proc.kill('SIGTERM');
      await Promise.race([exited, delay(3_000)]);
      if (proc.exitCode === null) {
        proc.kill('SIGKILL');
        await Promise.race([exited, delay(1_000)]);
      }
    }
  };
  return browser;
}

export async function launchFirefox(profile, extension, fixtures, {
  seedStorage = true,
  allowPrivateBrowsing = false,
  extraPermissions = [],
  autoGrantOptional = false,
} = {}) {
  const { seededStorage } = await seedProfile(profile, extension, fixtures, seedStorage, {
    allowPrivateBrowsing,
    extraPermissions,
  });
  const downloadsDir = join(profile, 'downloads');
  await mkdir(downloadsDir, { recursive: true });
  const executablePath = process.env.BAIM_FIREFOX || '/usr/bin/firefox';
  const puppeteer = await loadPuppeteer();
  const prefs = buildFirefoxPrefs(extension, fixtures, downloadsDir, seededStorage);

  if (autoGrantOptional) prefs['extensions.webextOptionalPermissionPrompts'] = false;
  const major = detectFirefoxMajorVersion(executablePath);
  if ((major !== null && major < 145) || process.env.BAIM_MARIONETTE === '1') {
    return launchFirefoxWithMarionette(puppeteer, executablePath, profile, prefs);
  }

  const browser = await puppeteer.launch({
    browser: 'firefox',
    executablePath,
    protocol: 'webDriverBiDi',
    headless: true,
    userDataDir: profile,
    defaultViewport: { width: 1120, height: 800 },
    timeout: 15_000,
    protocolTimeout: 10_000,
    env: {
      ...process.env,
      MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1',
      MOZ_REMOTE_SETTINGS_DISABLED: '1',
    },
    extraPrefsFirefox: prefs,
  });

  return browser;
}

export async function getExtensionOrigin(browser, addonId, fallbackUuid) {
  if (!(await hasChromeScope(browser))) {
    assert(fallbackUuid,
      `Firefox BiDi lacks chrome scope and no seeded UUID was provided for add-on ${addonId}.`);
    return `moz-extension://${fallbackUuid}`;
  }
  const origin = await evalChrome(browser, id => {
    const win = Services.wm.getMostRecentWindow('navigator:browser');
    const policy = (globalThis.WebExtensionPolicy ?? win?.WebExtensionPolicy)?.getByID(id);
    if (policy?.mozExtensionHostname) return `moz-extension://${policy.mozExtensionHostname}`;
    const uuids = JSON.parse(Services.prefs.getStringPref('extensions.webextensions.uuids', '{}'));
    return uuids[id] ? `moz-extension://${uuids[id]}` : '';
  }, [addonId], 'Firefox could not resolve the installed add-on origin.');
  assert(typeof origin === 'string' && origin.startsWith('moz-extension://'),
    `Firefox did not assign a moz-extension origin for add-on ${addonId}.`);
  return origin;
}

export async function clickBrowserAction(browser, addonId) {
  const raw = await evalChrome(browser, id => {
    const widgetId = `${id.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}-browser-action`;
    const win = (typeof window !== 'undefined' &&
      window?.document?.documentElement?.getAttribute('windowtype') === 'navigator:browser')
      ? window
      : Services.wm.getMostRecentWindow('navigator:browser');
    const cui = globalThis.CustomizableUI ?? win?.CustomizableUI;
    if (!cui || !win) return JSON.stringify({ ok: false, reason: 'CustomizableUI unavailable' });
    const placement = cui.getPlacementOfWidget(widgetId);
    if (placement?.area !== cui.AREA_NAVBAR) {
      cui.addWidgetToArea(widgetId, cui.AREA_NAVBAR);
    }
    const node = cui.getWidget(widgetId)?.forWindow(win)?.node;
    const btn = node?.querySelector('toolbarbutton') ?? node;
    if (!btn || typeof btn.doCommand !== 'function') {
      return JSON.stringify({ ok: false, reason: `toolbarbutton for ${widgetId} not found` });
    }
    btn.doCommand();
    return JSON.stringify({ ok: true, widgetId });
  }, [addonId], 'Firefox could not invoke the toolbar action button.');
  const outcome = JSON.parse(raw);
  assert(outcome.ok, `Could not trigger toolbar button: ${outcome.reason}`);
  return outcome;
}

export async function getBrowserActionBadge(browser, addonId) {
  return await evalChrome(browser, id => {
    const widgetId = `${id.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}-browser-action`;
    const win = (typeof window !== 'undefined' &&
      window?.document?.documentElement?.getAttribute('windowtype') === 'navigator:browser')
      ? window
      : Services.wm.getMostRecentWindow('navigator:browser');
    const cui = globalThis.CustomizableUI ?? win?.CustomizableUI;
    const node = cui?.getWidget(widgetId)?.forWindow(win)?.node;
    const btn = node?.querySelector('toolbarbutton') ?? node;
    return btn?.getAttribute('badge') || '';
  }, [addonId], 'Firefox could not read the toolbar badge.');
}

export async function navigateOptions(page, browser, url) {
  // The options page changes its hash during startup. A nonblocking BiDi navigation
  // lets the caller wait for the initialized controls in the new document.
  await browser.connection.send('browsingContext.navigate', {
    context: page.mainFrame()._id,
    url,
    wait: 'none',
  });
}

export async function clearClipboard(browser, optionsUrl) {
  if (!(await hasChromeScope(browser))) {
    if (!optionsUrl) return;
    const p = await browser.newPage();
    try {
      await navigateOptions(p, browser, optionsUrl);
      await p.waitForSelector('#save_button', { timeout: 6_000 });
      await p.evaluate(() => navigator.clipboard.writeText('').catch(() => {}));
    } finally {
      await p.close();
    }
    return;
  }
  await evalChrome(browser, () => {
    Services.clipboard.emptyClipboard(Services.clipboard.kGlobalClipboard);
    return true;
  }, [], 'Firefox could not clear the clipboard.');
}

export async function readClipboard(browser, optionsUrl) {
  if (!(await hasChromeScope(browser))) {
    assert(optionsUrl, 'optionsUrl is required to read clipboard when BiDi chrome scope is unavailable.');
    const p = await browser.newPage();
    try {
      await navigateOptions(p, browser, optionsUrl);
      await p.waitForSelector('#save_button', { timeout: 6_000 });
      return await p.evaluate(async () => {
        let text = '';
        let pngBytes = 0;
        let pngMagic = false;
        try {
          text = await navigator.clipboard.readText();
        } catch {}
        try {
          const items = await navigator.clipboard.read();
          const pngItem = items.find(it => it.types.includes('image/png'));
          if (pngItem) {
            const blob = await pngItem.getType('image/png');
            const buf = new Uint8Array(await blob.arrayBuffer());
            pngBytes = buf.length;
            pngMagic = buf.length >= 8 &&
              buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
          }
        } catch {}
        return { text, pngBytes, pngMagic };
      });
    } finally {
      await p.close();
    }
  }
  const raw = await evalChrome(browser, () => {
    const cb = Services.clipboard;
    let text = '';
    try {
      if (cb.hasDataMatchingFlavors(['text/plain'], cb.kGlobalClipboard)) {
        const trans = Cc['@mozilla.org/widget/transferable;1'].createInstance(Ci.nsITransferable);
        trans.init(null);
        trans.addDataFlavor('text/plain');
        cb.getData(trans, cb.kGlobalClipboard);
        const data = {};
        trans.getTransferData('text/plain', data);
        text = data.value?.QueryInterface(Ci.nsISupportsString)?.data ?? '';
      }
    } catch {}

    let pngBytes = 0;
    let pngMagic = false;
    function readPngStream(stream) {
      if (!stream) return false;
      const bin = Cc['@mozilla.org/binaryinputstream;1'].createInstance(Ci.nsIBinaryInputStream);
      bin.setInputStream(stream);
      const bytes = bin.readByteArray(bin.available());
      pngBytes = bytes.length;
      pngMagic = bytes.length >= 8 &&
        bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
      return pngMagic && pngBytes > 0;
    }

    try {
      if (cb.hasDataMatchingFlavors(['image/png'], cb.kGlobalClipboard)) {
        const trans = Cc['@mozilla.org/widget/transferable;1'].createInstance(Ci.nsITransferable);
        trans.init(null);
        trans.addDataFlavor('image/png');
        cb.getData(trans, cb.kGlobalClipboard);
        const data = {};
        trans.getTransferData('image/png', data);
        let stream = null;
        try {
          stream = data.value?.QueryInterface?.(Ci.nsIInputStream) ?? null;
        } catch {
          if (data.value instanceof Ci.nsIInputStream) stream = data.value;
        }
        readPngStream(stream);
      }
    } catch {}

    // Firefox 140 ESR headless stores AsyncClipboard PNG writes as application/x-moz-nativeimage (imgIContainer).
    if (!pngMagic) {
      try {
        if (cb.hasDataMatchingFlavors(['application/x-moz-nativeimage'], cb.kGlobalClipboard)) {
          const trans = Cc['@mozilla.org/widget/transferable;1'].createInstance(Ci.nsITransferable);
          trans.init(null);
          trans.addDataFlavor('application/x-moz-nativeimage');
          cb.getData(trans, cb.kGlobalClipboard);
          const data = {};
          trans.getTransferData('application/x-moz-nativeimage', data);
          let img = null;
          try {
            img = data.value?.QueryInterface?.(Ci.imgIContainer) ?? null;
          } catch {
            if (data.value instanceof Ci.imgIContainer) img = data.value;
          }
          if (img && img.width > 0 && img.height > 0) {
            const tools = Cc['@mozilla.org/image/tools;1'].getService(Ci.imgITools);
            const encoded = tools.encodeImage(img, 'image/png');
            readPngStream(encoded);
          }
        }
      } catch {}
    }

    return JSON.stringify({ text, pngBytes, pngMagic });
  }, [], 'Firefox could not read the clipboard.');
  return JSON.parse(raw);
}

export async function getScriptErrors(browser, origin) {
  assert(await hasChromeScope(browser),
    'getScriptErrors requires Firefox BiDi moz:scope: chrome or Marionette chrome fallback to inspect Services.console.');
  // The browser console includes the extension's hidden background page, content
  // scripts, and MV3 USER_SCRIPT world, outside Puppeteer's pageerror coverage.
  const raw = await evalChrome(browser, extensionOrigin => JSON.stringify(Services.console.getMessageArray()
    .filter(message => message instanceof Ci.nsIScriptError &&
      ['content javascript', 'chrome javascript'].includes(message.category) &&
      !(message.flags & Ci.nsIScriptError.warningFlag) &&
      (message.sourceName?.startsWith(`${extensionOrigin}/`) ||
       String(message.stack).includes(`${extensionOrigin}/`)))
    .map(message => {
      // Serialize SavedFrame in Firefox before crossing BiDi or Marionette.
      const stack = message.stack ? String(message.stack) : '<unavailable>';
      return [
        `${message.errorMessage} (${message.sourceName}:${message.lineNumber}:${message.columnNumber})`,
        `  ${message.category} innerWindowID=${message.innerWindowID} outerWindowID=${message.outerWindowID}`,
        `  isFromPrivateWindow=${message.isFromPrivateWindow} timeStamp=${message.timeStamp}`,
        `  stack: ${stack}`,
      ].join('\n');
    })),
  [origin], 'Firefox could not read the browser console for smoke checks.');
  return JSON.parse(raw);
}

// Firefox BiDi lacks Puppeteer's CDP media emulation. Restore the exact previous user pref.
export async function setContentColorScheme(browser, value) {
  return evalChrome(browser, override => {
    const key = 'layout.css.prefers-color-scheme.content-override';
    const old = Services.prefs.prefHasUserValue(key) ? Services.prefs.getIntPref(key) : null;
    if (override === null) Services.prefs.clearUserPref(key);
    else Services.prefs.setIntPref(key, override);
    return old;
  }, [value]);
}
