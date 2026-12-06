import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url);

function loadPuppeteer() {
  try {
    return require('puppeteer-core').default;
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
  }

  try {
    const gitDir = execFileSync('git', ['-C', root, 'rev-parse', '--git-common-dir'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const checkout = dirname(resolve(root, gitDir));
    return createRequire(join(checkout, 'package.json'))('puppeteer-core').default;
  } catch (error) {
    throw new Error('Install the project dependencies with npm ci to run the Firefox tests.', {
      cause: error,
    });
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

  const id = manifest.browser_specific_settings?.gecko?.id ?? manifest.applications?.gecko?.id;
  assert(id && basename(id) === id && !['.', '..'].includes(id),
    `The add-on manifest at ${manifestPath} needs a Gecko ID to seed the test profile.`);
  const options = manifest.options_ui?.page ?? manifest.options_page;
  assert(options, `The add-on manifest at ${manifestPath} needs an options page.`);
  return { directory, id, manifest, options };
}

async function seedProfile(profile, extension, fixtures) {
  const { directory, id, manifest } = extension;
  if (manifest.optional_permissions?.includes('userScripts')) {
    // Firefox 161 imports optional permissions from this file in a fresh profile.
    await writeFile(join(profile, 'extension-preferences.json'), JSON.stringify({
      [id]: { permissions: ['userScripts'], origins: [], data_collection: [] },
    }));
  }

  const defaults = JSON.parse(await readFile(join(directory, 'data/defaults.json'), 'utf8'));
  const bundledSieve = JSON.parse(await readFile(join(directory, 'data/sieve.json'), 'utf8'));
  const preferences = {
    ...defaults,
    tls: { ...defaults.tls, autoUpdateSieve: false },
    sieve: {
      _BAIM_E2E: {
        link: `^127\\.0\\.0\\.1:${fixtures.port}/album\\.html$`,
        res: `:
const album = new DOMParser().parseFromString($._, 'text/html');
return Array.from(album.querySelectorAll('li a'), link =>
    [new URL(link.getAttribute('href'), $[0]).href, link.textContent]);`,
      },
      ...bundledSieve,
    },
  };

  // Seed the Firefox storage.local file before first install so the options tab
  // can open during background startup. Use the file backend for this test profile.
  const storageDir = join(profile, 'browser-extension-data', id);
  await mkdir(storageDir, { recursive: true });
  await writeFile(join(storageDir, 'storage.js'), JSON.stringify(
    Object.fromEntries(Object.entries(preferences).map(([key, value]) => [
      key, JSON.stringify(value),
    ])),
  ));
}

export async function launchFirefox(profile, extension, fixtures) {
  await seedProfile(profile, extension, fixtures);
  const executablePath = process.env.BAIM_FIREFOX || '/usr/bin/firefox';
  const puppeteer = loadPuppeteer();
  return puppeteer.launch({
    browser: 'firefox',
    executablePath,
    protocol: 'webDriverBiDi',
    headless: true,
    userDataDir: profile,
    defaultViewport: { width: 1120, height: 800 },
    timeout: 15_000,
    protocolTimeout: 10_000,
    env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1' },
    extraPrefsFirefox: {
      'intl.locale.requested': 'en-US',
      'extensions.webextensions.uuids': JSON.stringify({ [extension.id]: extension.uuid }),
      'extensions.webextensions.ExtensionStorageIDB.enabled': false,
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
    },
  });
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

export async function getScriptErrors(browser, origin) {
  // The browser console includes the extension's hidden background page and USER_SCRIPT
  // world, which are outside Puppeteer's normal pageerror coverage.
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
