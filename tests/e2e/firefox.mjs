import assert from 'node:assert/strict';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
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

export async function hasChromeScope(browser) {
  if (chromeScopeCache.has(browser)) return chromeScopeCache.get(browser);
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

export async function launchFirefox(profile, extension, fixtures, {
  seedStorage = true,
  allowPrivateBrowsing = false,
  extraPermissions = [],
} = {}) {
  const { seededStorage } = await seedProfile(profile, extension, fixtures, seedStorage, {
    allowPrivateBrowsing,
    extraPermissions,
  });
  const downloadsDir = join(profile, 'downloads');
  await mkdir(downloadsDir, { recursive: true });
  const executablePath = process.env.BAIM_FIREFOX || '/usr/bin/firefox';
  const puppeteer = await loadPuppeteer();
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
    extraPrefsFirefox: {
      'intl.locale.requested': 'en-US',
      ...(extension.id && extension.uuid && {
        'extensions.webextensions.uuids': JSON.stringify({ [extension.id]: extension.uuid }),
      }),
      ...(seededStorage && { 'extensions.webextensions.ExtensionStorageIDB.enabled': false }),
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
    },
  });

  return browser;
}

export async function getExtensionOrigin(browser, addonId, fallbackUuid) {
  if (!(await hasChromeScope(browser))) {
    assert(fallbackUuid,
      `Firefox BiDi lacks chrome scope and no seeded UUID was provided for add-on ${addonId}.`);
    return `moz-extension://${fallbackUuid}`;
  }
  const { result: { contexts } } = await browser.connection.send(
    'browsingContext.getTree', { 'moz:scope': 'chrome', maxDepth: 0 },
  );
  const { result } = await browser.connection.send('script.callFunction', {
    target: { context: contexts[0].context },
    functionDeclaration: (id => {
      const policy = globalThis.WebExtensionPolicy?.getByID(id);
      if (policy?.mozExtensionHostname) return `moz-extension://${policy.mozExtensionHostname}`;
      const uuids = JSON.parse(Services.prefs.getStringPref('extensions.webextensions.uuids', '{}'));
      return uuids[id] ? `moz-extension://${uuids[id]}` : '';
    }).toString(),
    arguments: [{ type: 'string', value: addonId }],
    awaitPromise: false,
  });
  assert.equal(result.type, 'success', 'Firefox could not resolve the installed add-on origin.');
  const origin = result.result.value;
  assert(origin.startsWith('moz-extension://'),
    `Firefox did not assign a moz-extension origin for add-on ${addonId}.`);
  return origin;
}

export async function clickBrowserAction(browser, addonId) {
  const { result: { contexts } } = await browser.connection.send(
    'browsingContext.getTree', { 'moz:scope': 'chrome', maxDepth: 0 },
  );
  const { result } = await browser.connection.send('script.callFunction', {
    target: { context: contexts[0].context },
    functionDeclaration: (id => {
      const widgetId = `${id.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}-browser-action`;
      const cui = globalThis.CustomizableUI;
      if (!cui) return JSON.stringify({ ok: false, reason: 'CustomizableUI unavailable' });
      const placement = cui.getPlacementOfWidget(widgetId);
      if (placement?.area !== cui.AREA_NAVBAR) {
        cui.addWidgetToArea(widgetId, cui.AREA_NAVBAR);
      }
      const node = cui.getWidget(widgetId)?.forWindow(window)?.node;
      const btn = node?.querySelector('toolbarbutton') ?? node;
      if (!btn || typeof btn.doCommand !== 'function') {
        return JSON.stringify({ ok: false, reason: `toolbarbutton for ${widgetId} not found` });
      }
      btn.doCommand();
      return JSON.stringify({ ok: true, widgetId });
    }).toString(),
    arguments: [{ type: 'string', value: addonId }],
    awaitPromise: false,
  });
  assert.equal(result.type, 'success', 'Firefox could not invoke the toolbar action button.');
  const outcome = JSON.parse(result.result.value);
  assert(outcome.ok, `Could not trigger toolbar button: ${outcome.reason}`);
  return outcome;
}

export async function getBrowserActionBadge(browser, addonId) {
  const { result: { contexts } } = await browser.connection.send(
    'browsingContext.getTree', { 'moz:scope': 'chrome', maxDepth: 0 },
  );
  const { result } = await browser.connection.send('script.callFunction', {
    target: { context: contexts[0].context },
    functionDeclaration: (id => {
      const widgetId = `${id.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}-browser-action`;
      const node = globalThis.CustomizableUI?.getWidget(widgetId)?.forWindow(window)?.node;
      const btn = node?.querySelector('toolbarbutton') ?? node;
      return btn?.getAttribute('badge') || '';
    }).toString(),
    arguments: [{ type: 'string', value: addonId }],
    awaitPromise: false,
  });
  assert.equal(result.type, 'success', 'Firefox could not read the toolbar badge.');
  return result.result.value;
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
  const { result: { contexts } } = await browser.connection.send(
    'browsingContext.getTree', { 'moz:scope': 'chrome', maxDepth: 0 },
  );
  const { result } = await browser.connection.send('script.callFunction', {
    target: { context: contexts[0].context },
    functionDeclaration: (() => {
      Services.clipboard.emptyClipboard(Services.clipboard.kGlobalClipboard);
      return true;
    }).toString(),
    arguments: [],
    awaitPromise: false,
  });
  assert.equal(result.type, 'success', 'Firefox could not clear the clipboard.');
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
  const { result: { contexts } } = await browser.connection.send(
    'browsingContext.getTree', { 'moz:scope': 'chrome', maxDepth: 0 },
  );
  const { result } = await browser.connection.send('script.callFunction', {
    target: { context: contexts[0].context },
    functionDeclaration: (() => {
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
      try {
        if (cb.hasDataMatchingFlavors(['image/png'], cb.kGlobalClipboard)) {
          const trans = Cc['@mozilla.org/widget/transferable;1'].createInstance(Ci.nsITransferable);
          trans.init(null);
          trans.addDataFlavor('image/png');
          cb.getData(trans, cb.kGlobalClipboard);
          const data = {};
          trans.getTransferData('image/png', data);
          if (data.value instanceof Ci.nsIInputStream) {
            const bin = Cc['@mozilla.org/binaryinputstream;1'].createInstance(Ci.nsIBinaryInputStream);
            bin.setInputStream(data.value);
            const bytes = bin.readByteArray(bin.available());
            pngBytes = bytes.length;
            pngMagic = bytes.length >= 8 &&
              bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
          }
        }
      } catch {}

      return JSON.stringify({ text, pngBytes, pngMagic });
    }).toString(),
    arguments: [],
    awaitPromise: false,
  });
  assert.equal(result.type, 'success', 'Firefox could not read the clipboard.');
  return JSON.parse(result.result.value);
}

export async function getScriptErrors(browser, origin) {
  assert(await hasChromeScope(browser),
    'getScriptErrors requires Firefox BiDi moz:scope: chrome to inspect Services.console.');
  // The browser console includes the extension's hidden background page, content
  // scripts, and MV3 USER_SCRIPT world, outside Puppeteer's pageerror coverage.
  const { result: { contexts } } = await browser.connection.send(
    'browsingContext.getTree', { 'moz:scope': 'chrome', maxDepth: 0 },
  );
  const { result } = await browser.connection.send('script.callFunction', {
    target: { context: contexts[0].context },
    functionDeclaration: (extensionOrigin => JSON.stringify(Services.console.getMessageArray()
      .filter(message => message instanceof Ci.nsIScriptError &&
        ['content javascript', 'chrome javascript'].includes(message.category) &&
        !(message.flags & Ci.nsIScriptError.warningFlag) &&
        (message.sourceName?.startsWith(`${extensionOrigin}/`) ||
         String(message.stack).includes(`${extensionOrigin}/`)))
      .map(message => `${message.errorMessage} (${message.sourceName}:${message.lineNumber})`))).toString(),
    arguments: [{ type: 'string', value: origin }],
    awaitPromise: false,
  });
  assert.equal(result.type, 'success', 'Firefox could not read the browser console for smoke checks.');
  return JSON.parse(result.result.value);
}
