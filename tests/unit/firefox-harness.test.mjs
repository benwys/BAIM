import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { getScriptErrors, isEsrAriaPreload, readExtension, seedProfile } from '../e2e/firefox.mjs';

test('F125: exclude only Puppeteer main-realm ARIA preloads on Firefox 140', () => {
  const version = '140.17.0';
  const preload = name => ({
    method: 'script.addPreloadScript',
    params: {
      arguments: [{ type: 'channel', value: { channel: '__puppeteer__abc_page_exposeFunction_' + name } }],
    },
  });
  for (const name of ['__ariaQuerySelector', '__ariaQuerySelectorAll']) {
    const msg = preload(name);
    assert.equal(isEsrAriaPreload(version, msg), true);
    assert.equal(isEsrAriaPreload('162.0', msg), false);
    assert.equal(isEsrAriaPreload(version, { ...msg, method: 'script.callFunction' }), false);
    msg.params.sandbox = 'puppeteer';
    assert.equal(isEsrAriaPreload(version, msg), false);
  }
  assert.equal(isEsrAriaPreload(version, preload('__ariaQuerySelectorOther')), false);
  assert.equal(isEsrAriaPreload(version, { method: 'script.addPreloadScript', params: {} }), false);
});

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function createFakeAddon(t, manifest, { seedData = true } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'baim-addon-test-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));
  if (seedData) {
    await mkdir(join(dir, 'data'), { recursive: true });
    await writeFile(join(dir, 'data/defaults.json'), JSON.stringify({
      hz: { capWH: true },
      tls: { autoUpdateSieve: true },
      grants: [],
    }));
    await writeFile(join(dir, 'data/sieve.json'), JSON.stringify({
      SAMPLE_RULE: { link: '^https://example\\.invalid/' },
    }));
  }
  return dir;
}

test('MV2 add-on uses gecko id, skips userScripts, and supports optional v0 storage seeding', async t => {
  const dir = await createFakeAddon(t, {
    manifest_version: 2,
    browser_specific_settings: { gecko: { id: 'baim@born-again-imagus' } },
    optional_permissions: ['history', 'userScripts'],
    options_ui: { page: 'options/options.html' },
  });

  const ext = await readExtension(dir);
  assert.equal(ext.manifestVersion, 2);
  assert.equal(ext.id, 'baim@born-again-imagus');
  assert.equal(ext.options, 'options/options.html');
  assert.equal(ext.usesUserScripts, false);
  assert.equal(ext.hasSeedData, true);

  const seededProfile = await mkdtemp(join(tmpdir(), 'baim-profile-mv2-seeded-'));
  t.after(() => rm(seededProfile, { force: true, recursive: true }));
  const seeded = await seedProfile(seededProfile, ext, { port: 43210 }, true);
  assert.deepEqual(seeded, { seededStorage: true });
  assert.equal(await exists(join(seededProfile, 'extension-preferences.json')), false);

  const storagePath = join(seededProfile, 'browser-extension-data', ext.id, 'storage.js');
  const rawStore = JSON.parse(await readFile(storagePath, 'utf8'));
  assert.equal(Object.hasOwn(rawStore, 'schemaVersion'), false);
  assert.equal(typeof rawStore.tls, 'string');
  assert.equal(JSON.parse(rawStore.tls).autoUpdateSieve, false);
  const sieve = JSON.parse(rawStore.sieve);
  assert.equal(sieve._BAIM_E2E.link, '^127\\.0\\.0\\.1:43210/album\\.html$');
  assert.equal(sieve._BAIM_E2E_S1_EXT_VJS_WEBM.link, '^127\\.0\\.0\\.1:43210/s1-ext-vjs-webm$');
  assert.match(sieve._BAIM_E2E_S1_EXT_VJS_WEBM.res, /type="videojs" url="http:\/\/127\.0\.0\.1:43210\/clip\.webm"/);
  assert.deepEqual(sieve.SAMPLE_RULE, { link: '^https://example\\.invalid/' });

  const unseededProfile = await mkdtemp(join(tmpdir(), 'baim-profile-mv2-fresh-'));
  t.after(() => rm(unseededProfile, { force: true, recursive: true }));
  const unseeded = await seedProfile(unseededProfile, ext, { port: 43210 }, false);
  assert.deepEqual(unseeded, { seededStorage: false });
  assert.equal(await exists(join(unseededProfile, 'extension-preferences.json')), false);
  assert.equal(await exists(join(unseededProfile, 'browser-extension-data')), false);
});

test('MV2 add-on without gecko id or data/*.json loads without storage seeding', async t => {
  const dir = await createFakeAddon(t, {
    manifest_version: 2,
    options_ui: { page: 'options.html' },
  }, { seedData: false });

  const ext = await readExtension(dir);
  assert.equal(ext.manifestVersion, 2);
  assert.equal(ext.id, undefined);
  assert.equal(ext.usesUserScripts, false);
  assert.equal(ext.hasSeedData, false);

  const profile = await mkdtemp(join(tmpdir(), 'baim-profile-mv2-noid-'));
  t.after(() => rm(profile, { force: true, recursive: true }));
  const result = await seedProfile(profile, ext, { port: 43210 }, true);
  assert.deepEqual(result, { seededStorage: false });
  assert.equal(await exists(join(profile, 'extension-preferences.json')), false);
  assert.equal(await exists(join(profile, 'browser-extension-data')), false);
});

test('MV3 add-on with optional userScripts seeds extension-preferences.json even when storage is unseeded', async t => {
  const dir = await createFakeAddon(t, {
    manifest_version: 3,
    browser_specific_settings: { gecko: { id: '{11111111-2222-3333-4444-555555555555}' } },
    optional_permissions: ['userScripts'],
    options_ui: { page: 'options/options.html' },
  });

  const ext = await readExtension(dir);
  assert.equal(ext.manifestVersion, 3);
  assert.equal(ext.usesUserScripts, true);

  const profile = await mkdtemp(join(tmpdir(), 'baim-profile-mv3-'));
  t.after(() => rm(profile, { force: true, recursive: true }));
  const result = await seedProfile(profile, ext, { port: 43210 }, false);
  assert.deepEqual(result, { seededStorage: false });
  const prefs = JSON.parse(await readFile(join(profile, 'extension-preferences.json'), 'utf8'));
  assert.deepEqual(prefs[ext.id].permissions, ['userScripts']);
  assert.equal(await exists(join(profile, 'browser-extension-data')), false);
});

test('readExtension rejects invalid manifest_version, path-traversal gecko id, and MV3 userScripts without id', async t => {
  const badMv = await createFakeAddon(t, {
    manifest_version: 1,
    options_ui: { page: 'options.html' },
  }, { seedData: false });
  await assert.rejects(() => readExtension(badMv), /manifest_version 2 or 3/);

  const badId = await createFakeAddon(t, {
    manifest_version: 2,
    browser_specific_settings: { gecko: { id: '../escape' } },
    options_ui: { page: 'options.html' },
  }, { seedData: false });
  await assert.rejects(() => readExtension(badId), /invalid Gecko ID/);

  const mv3NoId = await createFakeAddon(t, {
    manifest_version: 3,
    optional_permissions: ['userScripts'],
    options_ui: { page: 'options.html' },
  }, { seedData: false });
  await assert.rejects(() => readExtension(mv3NoId), /needs a Gecko ID to pre-grant userScripts/);
});

test('T47: console failures retain stackless frame errors and stacks pointing into the add-on', async () => {
  const origin = 'moz-extension://fixture';
  class ScriptError {
    static warningFlag = 1;
    constructor(fields) {
      Object.assign(this, {
        category: 'content javascript', flags: 0, errorMessage: 'Permission denied',
        sourceName: origin + '/player/player.html#frame', lineNumber: 9, columnNumber: 15,
        innerWindowID: 31, outerWindowID: 29, isFromPrivateWindow: true, timeStamp: 12345,
        stack: null,
      }, fields);
    }
  }
  const stack = 'widget@resource://widget.js:1:2\nopen@' + origin + '/popup.js:42:7';
  const messages = [
    new ScriptError(),
    new ScriptError({ category: 'chrome javascript', sourceName: 'resource://widget.js',
      errorMessage: 'Widget error', stack: { toString: () => stack } }),
    new ScriptError({ flags: ScriptError.warningFlag }),
    new ScriptError({ sourceName: 'https://page.test/script.js' }),
  ];
  // Run the same serialized function that Firefox receives via BiDi.
  const browser = { connection: {
    async send(method, params) {
      if (method === 'browsingContext.getTree') return { result: { contexts: [{ context: 'chrome' }] } };
      assert.equal(method, 'script.callFunction');
      const fn = runInNewContext('(' + params.functionDeclaration + ')', {
        WebExtensionPolicy: {}, Ci: { nsIScriptError: ScriptError },
        Services: { console: { getMessageArray: () => messages } },
      });
      const value = fn(...params.arguments.map(arg => arg.value));
      return { result: { type: 'success', result: { value } } };
    },
  } };
  const errors = await getScriptErrors(browser, origin);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /Permission denied .*player\.html#frame:9:15/);
  assert.match(errors[0], /innerWindowID=31 outerWindowID=29/);
  assert.match(errors[0], /isFromPrivateWindow=true timeStamp=12345/);
  assert.match(errors[0], /stack: <unavailable>/);
  assert.match(errors[1], /Widget error .*widget\.js:9:15/);
  assert.ok(errors[1].includes(stack));
});
