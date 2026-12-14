#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { inflateRawSync } from 'node:zlib';
import {
  getExtensionOrigin, getScriptErrors, hasChromeScope, launchFirefox, navigateOptions, readExtension,
} from '../tests/e2e/firefox.mjs';
import { serveFixtures } from '../tests/e2e/fixtures.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC_DIR = join(ROOT, 'src');
const EXPECTED_HOMEPAGE_URL = 'https://github.com/benwys/BAIM';
const EXPECTED_DEVELOPER = { name: 'BAIM contributors', url: EXPECTED_HOMEPAGE_URL };
const EXPECTED_REQUIRED_PERMS = ['<all_urls>', 'storage', 'downloads', 'menus', 'clipboardWrite', 'cookies'];
const EXPECTED_OPTIONAL_PERMS = ['history', 'webRequest', 'webRequestBlocking'];
const EXPECTED_ACTION_ICON = 'common/img/icon-18.svg';
const S1_MV2_CSP = "script-src 'self'; object-src 'self'; worker-src 'self' blob:";
const TIMEOUT = 6_000;

function mainCheckoutFromGitFile() {
  const dotGit = join(ROOT, '.git');
  try {
    if (!statSync(dotGit).isFile()) return null;
    const text = readFileSync(dotGit, 'utf8');
    const gitdir = /^gitdir:[ \t]+([^\r\n]+)\r?\n?$/.exec(text)?.[1];
    if (!gitdir) return null;
    const worktreesDir = dirname(resolve(ROOT, gitdir));
    const metadataDir = dirname(worktreesDir);
    if (basename(worktreesDir) === 'worktrees' && basename(metadataDir) === '.git') {
      return dirname(metadataDir);
    }
  } catch {
    return null;
  }
  return null;
}

function findWebExtBin() {
  if (process.env.BAIM_NODE_MODULES) {
    const envBin = resolve(process.env.BAIM_NODE_MODULES, '.bin', 'web-ext');
    if (existsSync(envBin)) return envBin;
  }
  const local = join(ROOT, 'node_modules', '.bin', 'web-ext');
  if (existsSync(local)) return local;
  const mainCheckout = mainCheckoutFromGitFile();
  if (mainCheckout) {
    const shared = join(mainCheckout, 'node_modules', '.bin', 'web-ext');
    if (existsSync(shared)) return shared;
  }
  return 'web-ext';
}

// Pure-Node ZIP central directory reader/extractor (supports Stored=0 and Deflate=8).
function readZipEntries(zipPath) {
  const buf = readFileSync(zipPath);
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65_557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert(eocdOffset >= 0, `Invalid XPI/ZIP archive (missing EOCD): ${zipPath}`);
  const entryCount = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  const entries = [];
  let cursor = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    assert.equal(buf.readUInt32LE(cursor), 0x02014b50, `Corrupt ZIP central directory header at ${cursor}`);
    const method = buf.readUInt16LE(cursor + 10);
    const compSize = buf.readUInt32LE(cursor + 20);
    const uncompSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localOffset = buf.readUInt32LE(cursor + 42);
    const name = buf.toString('utf8', cursor + 46, cursor + 46 + nameLen);
    entries.push({ name, method, compSize, uncompSize, localOffset });
    cursor += 46 + nameLen + extraLen + commentLen;
  }

  function readEntryData(entry) {
    assert.equal(buf.readUInt32LE(entry.localOffset), 0x04034b50,
      `Corrupt ZIP local header for ${entry.name}`);
    const localNameLen = buf.readUInt16LE(entry.localOffset + 26);
    const localExtraLen = buf.readUInt16LE(entry.localOffset + 28);
    const dataStart = entry.localOffset + 30 + localNameLen + localExtraLen;
    const raw = buf.subarray(dataStart, dataStart + entry.compSize);
    if (entry.method === 0) return Buffer.from(raw);
    if (entry.method === 8) return inflateRawSync(raw);
    throw new Error(`Unsupported ZIP compression method ${entry.method} for ${entry.name}`);
  }

  return { entries, readEntryData };
}

async function unpackZip(zipPath, destDir) {
  const { entries, readEntryData } = readZipEntries(zipPath);
  for (const entry of entries) {
    const normalized = entry.name.replaceAll('\\', '/');
    assert(!normalized.startsWith('/') && !normalized.split('/').includes('..'),
      `Unsafe ZIP path in XPI: ${entry.name}`);
    const outPath = join(destDir, normalized);
    if (normalized.endsWith('/')) {
      await mkdir(outPath, { recursive: true });
      continue;
    }
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, readEntryData(entry));
  }
  return entries;
}

function assertLintAllowList(report, manifest) {
  const errors = report.errors || [];
  assert.deepEqual(
    errors.map(e => `${e.code} ${e.file || ''}:${e.line || ''} ${e.message}`),
    [],
    'XPI web-ext lint must report 0 errors.',
  );

  const hasExactS1Csp = manifest.content_security_policy === S1_MV2_CSP;
  const disallowed = [];
  let dangerousEvalCount = 0;
  let androidMinVersionCount = 0;
  let manifestCspCount = 0;

  for (const w of report.warnings || []) {
    const file = (w.file || '').replaceAll('\\', '/');
    const desc = `${w.code} ${file}:${w.line || ''} ${w.message}`;
    if (w.code === 'UNSAFE_VAR_ASSIGNMENT' && file.startsWith('lib/')) continue;
    if (w.code === 'DANGEROUS_EVAL' && file === 'content/sieve/runtime.js') {
      dangerousEvalCount++;
      if (dangerousEvalCount > 2) disallowed.push(`${desc} (exceeds max 2)`);
      continue;
    }
    if (w.code === 'KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION') {
      androidMinVersionCount++;
      if (androidMinVersionCount > 1) disallowed.push(`${desc} (exceeds max 1)`);
      continue;
    }
    if (w.code === 'ANDROID_INCOMPATIBLE_API') continue;
    if (hasExactS1Csp && w.code === 'MANIFEST_CSP' && file === 'manifest.json') {
      manifestCspCount++;
      if (manifestCspCount > 1) disallowed.push(`${desc} (exceeds max 1)`);
      continue;
    }
    disallowed.push(desc);
  }

  assert.deepEqual(disallowed, [],
    `XPI web-ext lint reported disallowed warning(s):\n${disallowed.join('\n')}`);
}

async function waitForCondition(page, fn, limitMs = TIMEOUT, ...args) {
  const deadline = performance.now() + limitMs;
  let lastErr;
  while (performance.now() < deadline) {
    try {
      const val = await page.evaluate(fn, ...args);
      if (val) return val;
      lastErr = null;
    } catch (e) {
      lastErr = e;
    }
    await delay(50);
  }
  if (lastErr) throw lastErr;
  throw new Error(`Timed out after ${limitMs}ms waiting for page condition.`);
}

async function openOptions(browser, url) {
  const page = await browser.newPage();
  page.setDefaultTimeout(TIMEOUT);
  await navigateOptions(page, browser, url);
  await waitForCondition(page, () => {
    const save = document.querySelector('#save_button');
    return location.protocol === 'moz-extension:' && save?.getClientRects().length > 0 &&
      Boolean(document.querySelector('#hz_capWH'));
  });
  return page;
}

async function listPageUrls(browser) {
  const pages = await browser.pages();
  return Promise.all(pages.map(async page => {
    try {
      const u = await page.evaluate(() => location.href);
      return { page, url: u || page.url() };
    } catch {
      return { page, url: page.url() };
    }
  }));
}

async function waitForPageMatching(browser, predicate, desc, limitMs = TIMEOUT) {
  const deadline = performance.now() + limitMs;
  while (performance.now() < deadline) {
    const entries = await listPageUrls(browser);
    const hit = entries.find(e => predicate(e.url));
    if (hit) return hit.page;
    await delay(50);
  }
  const urls = (await listPageUrls(browser)).map(e => e.url);
  assert.fail(`${desc}. Open pages: ${JSON.stringify(urls)}`);
}

async function runUnpackedXpiSmoke(unpackedDir) {
  const profile = await mkdtemp(join(tmpdir(), 'baim-release-smoke-'));
  const fixtures = await serveFixtures();
  let browser;
  try {
    const ext = await readExtension(unpackedDir);
    ext.uuid = randomUUID();
    browser = await launchFirefox(profile, ext, fixtures, { seedStorage: false });
    const installed = await browser.installExtension(ext.directory);
    assert.equal(installed.id, ext.id);
    const origin = await getExtensionOrigin(browser, installed.id, ext.uuid);
    const optionsUrl = new URL(ext.options, origin).href;

    // 1. Fresh install opens onboarding once and hides remote consent controls.
    const onboarding = await waitForPageMatching(
      browser,
      url => url.startsWith(`${origin}/options/onboarding.html`),
      'Q3 smoke: Unpacked release XPI must open onboarding.html on fresh install',
    );
    await delay(300);
    const onbRemoteVisible = await onboarding.evaluate(() => {
      const el = document.querySelector('#tls_sieveConsent');
      if (!el) return false;
      const box = el.closest('section, .card, .row, label') || el;
      const s = getComputedStyle(box);
      return s.display !== 'none' && s.visibility !== 'hidden' && el.getClientRects().length > 0;
    });
    assert.equal(onbRemoteVisible, false,
      'Q3 smoke: Release XPI onboarding must hide remote sieve consent controls.');
    await onboarding.close();

    // 2. Hover enlarges fixture image immediately on fresh release install.
    const page = await browser.newPage();
    page.setDefaultTimeout(TIMEOUT);
    await page.goto(fixtures.origin);
    await page.mouse.move(8, 8);
    await page.hover('#outside');
    await waitForCondition(page, () => Boolean(document.querySelector('div.imagus')?.shadowRoot?.querySelector('#imagus-popup')));
    await page.hover('#thumbnail');
    await waitForCondition(page, expectedUrl => {
      const root = document.querySelector('div.imagus')?.shadowRoot;
      const img = root?.querySelector('#imagus-popup > img.content');
      return Boolean(img && img.currentSrc === expectedUrl && img.naturalWidth === 640 && img.naturalHeight === 360);
    }, TIMEOUT, `${fixtures.origin}/large.png`);
    await page.hover('#outside');
    await page.close();

    // 3. Options hides remote controls, sieve_check returns remote_disabled, and C2 file import + Undo work.
    const options = await openOptions(browser, optionsUrl);
    const checkRes = await options.evaluate(() => window.browser.runtime.sendMessage({ cmd: 'sieve_check' }));
    assert.deepEqual(checkRes, { error: 'remote_disabled' },
      `Q3 smoke: Release XPI sieve_check must return { error: "remote_disabled" }, got ${JSON.stringify(checkRes)}`);

    await options.click('nav#nav_menu a[href="#sieve"]');
    await delay(150);
    const optRemoteVisible = await options.evaluate(() => {
      const els = [
        document.querySelector('#sieve_check_btn'),
        document.querySelector('#tls_sieveConsent'),
        document.querySelector('#tls_autoUpdateSieve'),
        document.querySelector('#tls_sieveRepository'),
      ].filter(Boolean);
      return els.some(el => {
        const s = getComputedStyle(el);
        return s.display !== 'none' && s.visibility !== 'hidden' && el.getClientRects().length > 0;
      });
    });
    assert.equal(optRemoteVisible, false,
      'Q3 smoke: Release XPI Options must hide all remote sieve controls.');

    // C2 file preview -> apply -> undo round-trip on release XPI.
    const c2Text = JSON.stringify({
      '2099-01-01': { link: '^sieve_date$' },
      _Q3_RELEASE_IMPORT: { link: '^q3-import\\.invalid/(\\d+)$', to: 'https://q3-import.invalid/$1.png' },
    });
    const prevRes = await options.evaluate(text =>
      window.browser.runtime.sendMessage({ cmd: 'sieve_preview', source: 'file', text }), c2Text);
    assert(prevRes?.token, `Q3 smoke: C2 sieve_preview must succeed, got ${JSON.stringify(prevRes)}`);
    const applyRes = await options.evaluate(token =>
      window.browser.runtime.sendMessage({ cmd: 'sieve_apply', token, choices: {} }), prevRes.token);
    assert.equal(applyRes?.ok, true, `Q3 smoke: C2 sieve_apply must succeed, got ${JSON.stringify(applyRes)}`);
    const undoRes = await options.evaluate(() => window.browser.runtime.sendMessage({ cmd: 'sieve_undo' }));
    assert.equal(undoRes?.ok, true, `Q3 smoke: C2 sieve_undo must succeed, got ${JSON.stringify(undoRes)}`);
    await options.close();

    if (await hasChromeScope(browser)) {
      const errors = await getScriptErrors(browser, origin);
      assert.equal(errors.length, 0, `Q3 smoke: Uncaught add-on console errors:\n${errors.join('\n')}`);
    }
  } finally {
    await browser?.close();
    await fixtures.close();
    await rm(profile, { recursive: true, force: true });
  }
}

async function runC1UpgradeFrom010(unpackedDir) {
  const workDir = await mkdtemp(join(tmpdir(), 'baim-release-c1-'));
  const profile = join(workDir, 'profile');
  const v010Dir = join(workDir, 'ext-0.1.0');
  const vNextDir = join(workDir, 'ext-next');
  await mkdir(profile, { recursive: true });
  const fixtures = await serveFixtures();
  let browser;
  try {
    await cp(unpackedDir, v010Dir, { recursive: true });
    await cp(unpackedDir, vNextDir, { recursive: true });

    // Craft 0.1.0 baseline build (older bundled sieve snapshot, no update_url).
    const m010 = JSON.parse(await readFile(join(v010Dir, 'manifest.json'), 'utf8'));
    m010.version = '0.1.0';
    if (m010.browser_specific_settings?.gecko) {
      delete m010.browser_specific_settings.gecko.update_url;
    }
    await writeFile(join(v010Dir, 'manifest.json'), JSON.stringify(m010, null, 2));

    const bundledSieve = JSON.parse(await readFile(join(unpackedDir, 'data/sieve.json'), 'utf8'));
    const bundledMeta = JSON.parse(await readFile(join(unpackedDir, 'data/sieve-meta.json'), 'utf8'));

    const oldSieve = {
      '2026-11-01': { link: '^sieve_date$' },
      ...Object.fromEntries(Object.entries(bundledSieve).filter(([, r]) => r?.link !== '^sieve_date$')),
      C1_UPSTREAM_RULE: { link: '^c1-up\\.invalid/v1/(\\d+)$', to: 'https://c1-up.invalid/$1.png' },
      C1_CONFLICT_RULE: { link: '^c1-conf\\.invalid/v1/(\\d+)$', to: 'https://c1-conf.invalid/$1.png' },
    };
    await writeFile(join(v010Dir, 'data/sieve.json'), JSON.stringify(oldSieve));
    await writeFile(join(v010Dir, 'data/sieve-meta.json'), JSON.stringify({
      ...bundledMeta,
      date: '2026-11-01',
      sha256: '0'.repeat(64),
    }));

    // Craft upgraded release build (version > 0.1.0, newer bundled sieve date & sha256).
    const mNext = JSON.parse(await readFile(join(vNextDir, 'manifest.json'), 'utf8'));
    mNext.version = mNext.version === '0.1.0' ? '0.2.0' : mNext.version;
    await writeFile(join(vNextDir, 'manifest.json'), JSON.stringify(mNext, null, 2));

    const nextSieve = {
      '2099-02-01': { link: '^sieve_date$' },
      ...Object.fromEntries(Object.entries(bundledSieve).filter(([, r]) => r?.link !== '^sieve_date$')),
      C1_UPSTREAM_RULE: { link: '^c1-up\\.invalid/v2/(\\d+)$', to: 'https://c1-up.invalid/$1.png' },
      C1_CONFLICT_RULE: { link: '^c1-conf\\.invalid/remote-v2/(\\d+)$', to: 'https://c1-conf.invalid/$1.png' },
      C1_ADDED_RULE: { link: '^c1-added\\.invalid/(\\d+)$', to: 'https://c1-added.invalid/$1.png' },
    };
    await writeFile(join(vNextDir, 'data/sieve.json'), JSON.stringify(nextSieve));
    await writeFile(join(vNextDir, 'data/sieve-meta.json'), JSON.stringify({
      ...bundledMeta,
      date: '2099-02-01',
      sha256: 'f'.repeat(64),
    }));

    // 1. Fresh-install 0.1.0 in default IndexedDB profile.
    const ext010 = await readExtension(v010Dir);
    ext010.uuid = randomUUID();
    browser = await launchFirefox(profile, ext010, fixtures, { seedStorage: false });
    const installed010 = await browser.installExtension(v010Dir);
    assert.equal(installed010.id, ext010.id);
    const origin = await getExtensionOrigin(browser, installed010.id, ext010.uuid);
    const optionsUrl = new URL(ext010.options, origin).href;

    const onb = await waitForPageMatching(
      browser,
      url => url.startsWith(`${origin}/options/onboarding.html`),
      'Q3 C1: 0.1.0 install should open onboarding once',
    );
    await onb.close();

    // 2. Apply realistic 0.1.0 user customizations (hz, keys, custom _ rule, edited conflict rule).
    const opt010 = await openOptions(browser, optionsUrl);
    const patchOk = await opt010.evaluate(async () => {
      const cur = await window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['hz', 'keys', 'sieve'] });
      const nextSieveLocal = {
        ...cur.sieve,
        _C1_USER_CUSTOM: { link: '^c1-custom\\.invalid/(\\d+)$', to: 'https://c1-custom.invalid/$1.png' },
        C1_CONFLICT_RULE: { link: '^c1-conf\\.invalid/user-edit/(\\d+)$', to: 'https://c1-conf.invalid/$1.png' },
      };
      return window.browser.runtime.sendMessage({
        cmd: 'prefs_patch',
        patch: {
          hz: { ...cur.hz, maxW: 420 },
          keys: { ...cur.keys, flipH: 'Shift+H' },
          sieve: nextSieveLocal,
        },
      });
    });
    assert.equal(patchOk?.ok, true, `Q3 C1: Failed to customize 0.1.0 profile: ${JSON.stringify(patchOk)}`);
    await opt010.close();

    // 3. Upgrade 0.1.0 -> candidate release build over the same Gecko ID (triggers real onInstalled update).
    await browser.installExtension(vNextDir);
    await delay(1_000);

    // Onboarding must NOT reopen on update.
    const tabsAfterUpgrade = await listPageUrls(browser);
    assert.equal(
      tabsAfterUpgrade.filter(e => e.url.startsWith(`${origin}/options/onboarding.html`)).length,
      0,
      'Q3 C1: Upgrading from 0.1.0 must not reopen onboarding.html.',
    );

    const optNext = await openOptions(browser, optionsUrl);
    await waitForCondition(optNext, async () => {
      const s = await window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['sieveMeta'] });
      return s?.sieveMeta?.date === '2099-02-01';
    }, 8_000);

    const state = await optNext.evaluate(async () => {
      const manifest = window.browser.runtime.getManifest();
      const prefs = await window.browser.runtime.sendMessage({
        cmd: 'prefs_get',
        keys: ['hz', 'keys', 'sieve', 'sieveMeta', 'sieveUpdate', 'sieveBackup'],
      });
      return { version: manifest.version, prefs };
    });

    assert.equal(state.version, mNext.version, 'Q3 C1: Manifest version must upgrade from 0.1.0.');
    assert.equal(state.prefs.hz.maxW, 420, 'Q3 C1: User hz.maxW customization must survive upgrade.');
    assert.equal(state.prefs.keys.flipH, 'Shift+H', 'Q3 C1: User shortcut customization must survive upgrade.');
    assert(state.prefs.sieve._C1_USER_CUSTOM, 'Q3 C1: Custom _ rule must survive upgrade.');
    assert.equal(state.prefs.sieve.C1_UPSTREAM_RULE?.link, '^c1-up\\.invalid/v2/(\\d+)$',
      'Q3 C1: Unedited bundled rule must update to new bundled version.');
    assert(state.prefs.sieve.C1_ADDED_RULE, 'Q3 C1: Newly added bundled rule must be applied.');
    assert.equal(state.prefs.sieve.C1_CONFLICT_RULE?.link, '^c1-conf\\.invalid/user-edit/(\\d+)$',
      'Q3 C1: Conflicting rule must keep user local edit.');
    assert(state.prefs.sieveUpdate?.conflicts?.includes('C1_CONFLICT_RULE'),
      `Q3 C1: Conflict must be recorded in sieveUpdate.conflicts, got ${JSON.stringify(state.prefs.sieveUpdate)}`);
    assert(state.prefs.sieveBackup?.sieve, 'Q3 C1: Upgrade merge must record sieveBackup for Undo.');

    // Undo must restore pre-upgrade 0.1.0 sieve cleanly.
    const undoRes = await optNext.evaluate(() => window.browser.runtime.sendMessage({ cmd: 'sieve_undo' }));
    assert.equal(undoRes?.ok, true, `Q3 C1: sieve_undo after C1 upgrade failed: ${JSON.stringify(undoRes)}`);
    const afterUndo = await optNext.evaluate(() =>
      window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['sieve', 'sieveMeta'] }));
    assert.equal(afterUndo.sieve.C1_UPSTREAM_RULE?.link, '^c1-up\\.invalid/v1/(\\d+)$',
      'Q3 C1: Undo must restore 0.1.0 rule version.');
    assert.equal(afterUndo.sieve.C1_ADDED_RULE, undefined,
      'Q3 C1: Undo must remove newly added C1 rule.');
    await optNext.close();

    // Hover still works after upgrade.
    const page = await browser.newPage();
    page.setDefaultTimeout(TIMEOUT);
    await page.goto(fixtures.origin);
    await page.mouse.move(8, 8);
    await page.hover('#outside');
    await page.hover('#thumbnail');
    await waitForCondition(page, expectedUrl => {
      const root = document.querySelector('div.imagus')?.shadowRoot;
      const img = root?.querySelector('#imagus-popup > img.content');
      return Boolean(img && img.currentSrc === expectedUrl && img.naturalWidth === 640);
    }, TIMEOUT, `${fixtures.origin}/large.png`);
    await page.close();

    if (await hasChromeScope(browser)) {
      const errors = await getScriptErrors(browser, origin);
      assert.equal(errors.length, 0, `Q3 C1: Uncaught add-on console errors after upgrade:\n${errors.join('\n')}`);
    }
  } finally {
    await browser?.close();
    await fixtures.close();
    await rm(workDir, { recursive: true, force: true });
  }
}

async function main() {
  const { values } = parseArgs({ options: { xpi: { type: 'string' } } });
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'));
  const buildScript = pkg.scripts?.build || '';
  assert.match(buildScript, /\bweb-ext\s+build\b/, 'package.json scripts.build must invoke web-ext build.');
  assert.match(buildScript, /--ignore-files\s+[^\n]*background\/sieve-remote\.mjs/,
    'package.json scripts.build must exclude background/sieve-remote.mjs.');

  const gitignore = readFileSync(join(ROOT, '.gitignore'), 'utf8');
  assert(gitignore.split(/\r?\n/).some(line => line.trim() === 'src/.amo-upload-uuid'),
    'R1: .gitignore must ignore src/.amo-upload-uuid.');

  const webExtBin = findWebExtBin();
  const workDir = await mkdtemp(join(tmpdir(), 'baim-test-release-'));
  const distDir = join(workDir, 'dist');
  const unpackedDir = join(workDir, 'unpacked');
  const dotProbeSrc = join(workDir, 'dot-probe-src');
  const dotProbeDist = join(workDir, 'dot-probe-dist');

  try {
    // 1. Build release XPI from real src/ using exact scripts.build flags.
    const srcManifest = JSON.parse(readFileSync(join(SRC_DIR, 'manifest.json'), 'utf8'));
    assert.equal(pkg.version, srcManifest.version, 'package.json must match the release manifest');
    assert.equal(lock.version, pkg.version, 'package-lock.json must match package.json');
    assert.equal(lock.packages[''].version, pkg.version, 'Locked root package version must match package.json');
    const xpiName = `baim-${srcManifest.version}.xpi`;
    const rebuilt = join(distDir, xpiName);
    const xpiPath = values.xpi === undefined ? rebuilt : resolve(values.xpi);

    const buildRun = spawnSync(webExtBin, [
      'build',
      '--source-dir', SRC_DIR,
      '--artifacts-dir', distDir,
      '--overwrite-dest',
      '--ignore-files', 'background/sieve-remote.mjs',
      '--filename', 'baim-{version}.xpi',
    ], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert.equal(buildRun.status, 0,
      `web-ext build failed (status ${buildRun.status}):\n${buildRun.stderr || buildRun.stdout}`);
    assert.equal(existsSync(rebuilt), true, `Expected built XPI at ${rebuilt}`);

    // Also prove web-ext build excludes .amo-upload-uuid and dotfiles even when present in source-dir.
    await cp(SRC_DIR, dotProbeSrc, { recursive: true });
    await writeFile(join(dotProbeSrc, '.amo-upload-uuid'), '00000000-0000-4000-8000-000000000000\n');
    await writeFile(join(dotProbeSrc, '.test-dotfile'), 'hidden\n');
    const dotBuild = spawnSync(webExtBin, [
      'build',
      '--source-dir', dotProbeSrc,
      '--artifacts-dir', dotProbeDist,
      '--overwrite-dest',
      '--ignore-files', 'background/sieve-remote.mjs',
      '--filename', 'dot-probe.xpi',
    ], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert.equal(dotBuild.status, 0, `Dotfile-exclusion build probe failed: ${dotBuild.stderr}`);
    const dotZip = readZipEntries(join(dotProbeDist, 'dot-probe.xpi'));
    const leakedDots = dotZip.entries.map(e => e.name).filter(n => n.split('/').some(seg => seg.startsWith('.')));
    assert.deepEqual(leakedDots, [], `Q3: XPI must never pack .amo-upload-uuid or dotfiles, found: ${leakedDots.join(', ')}`);

    // 2. Inspect built XPI contents: 0 sieve-remote.mjs, 0 .amo-upload-uuid, 0 dotfiles, LICENSE parity, U11 listed channel.
    const { entries, readEntryData } = readZipEntries(xpiPath);
    if (values.xpi !== undefined) {
      // ZIP timestamps and compression can differ. Require identical unpacked files.
      const clean = readZipEntries(rebuilt);
      const files = new Map(clean.entries.map(entry => [entry.name, entry]));
      assert.deepEqual(entries.map(e => e.name).sort(), [...files.keys()].sort(), 'Release file list differs from rebuild');
      for (const entry of entries) {
        assert(readEntryData(entry).equals(clean.readEntryData(files.get(entry.name))),
          `Release file differs from rebuild: ${entry.name}`);
      }
      console.log(`test:release: ${xpiPath} matches clean rebuild`);
    }
    const names = entries.map(e => e.name.replaceAll('\\', '/'));
    assert(names.length > 50, `Expected >50 entries in release XPI, got ${names.length}`);
    assert.equal(names.some(n => n === 'background/sieve-remote.mjs' || n.endsWith('/sieve-remote.mjs')), false,
      'Q3: Release XPI must not contain background/sieve-remote.mjs.');
    assert.equal(names.some(n => n.includes('.amo-upload-uuid')), false,
      'Q3: Release XPI must not contain .amo-upload-uuid.');
    const xpiDotfiles = names.filter(n => n.split('/').some(seg => seg.startsWith('.')));
    assert.deepEqual(xpiDotfiles, [], `Q3: Release XPI must contain 0 dotfiles, found: ${xpiDotfiles.join(', ')}`);

    const manifestEntry = entries.find(e => e.name === 'manifest.json');
    assert(manifestEntry, 'Q3: Release XPI must contain manifest.json.');
    const xpiManifest = JSON.parse(readEntryData(manifestEntry).toString('utf8'));
    assert.equal(xpiManifest.manifest_version, 2);
    assert.equal(xpiManifest.browser_specific_settings?.gecko?.id, 'baim@born-again-imagus');
    assert.equal(xpiManifest.browser_specific_settings?.gecko?.strict_min_version, '140.0');

    // R3 (SPEC §1.5, §11.1, §12.6): release manifest permissions, metadata, and SVG toolbar icon.
    const xpiPerms = Array.isArray(xpiManifest.permissions) ? xpiManifest.permissions : [];
    const xpiOptPerms = Array.isArray(xpiManifest.optional_permissions) ? xpiManifest.optional_permissions : [];
    assert.equal(xpiPerms.length, EXPECTED_REQUIRED_PERMS.length,
      `R3: Release XPI permissions must have exactly ${EXPECTED_REQUIRED_PERMS.length} unique entries, got ${JSON.stringify(xpiPerms)}`);
    assert.deepEqual(new Set(xpiPerms), new Set(EXPECTED_REQUIRED_PERMS),
      `R3 (§11.1): Release XPI permissions mismatch: ${JSON.stringify(xpiPerms)}`);
    assert.equal(xpiPerms.includes('alarms'), false, 'R3 (§11.1): Release XPI must not declare alarms permission.');
    assert.deepEqual(xpiOptPerms, EXPECTED_OPTIONAL_PERMS,
      `R3 (§11.1): Release XPI optional_permissions must be ${JSON.stringify(EXPECTED_OPTIONAL_PERMS)}, got ${JSON.stringify(xpiOptPerms)}`);
    assert.equal(xpiManifest.homepage_url, EXPECTED_HOMEPAGE_URL,
      `R3: Release XPI homepage_url must be ${EXPECTED_HOMEPAGE_URL}, got ${JSON.stringify(xpiManifest.homepage_url)}`);
    assert.deepEqual(xpiManifest.developer, EXPECTED_DEVELOPER,
      `R3: Release XPI developer must match SPEC §1.5, got ${JSON.stringify(xpiManifest.developer)}`);
    assert.equal(xpiManifest.browser_action?.default_icon, EXPECTED_ACTION_ICON,
      `R3: Release XPI browser_action.default_icon must be ${EXPECTED_ACTION_ICON}, got ${JSON.stringify(xpiManifest.browser_action?.default_icon)}`);
    const xpiIconEntry = entries.find(e => e.name.replaceAll('\\', '/') === EXPECTED_ACTION_ICON);
    assert(xpiIconEntry, `R3: Release XPI must contain ${EXPECTED_ACTION_ICON}.`);
    const xpiIconSvg = readEntryData(xpiIconEntry).toString('utf8');
    assert.match(xpiIconSvg, /<svg\b/i, `R3: Release XPI ${EXPECTED_ACTION_ICON} must be a valid SVG.`);
    assert.equal(/<script\b/i.test(xpiIconSvg), false, `R3: Release XPI ${EXPECTED_ACTION_ICON} must not contain <script>.`);
    assert.equal(/(?:href|src)\s*=\s*["']\s*https?:|url\(\s*["']?\s*https?:/i.test(xpiIconSvg), false,
      `R3: Release XPI ${EXPECTED_ACTION_ICON} must not contain external HTTP(S) references.`);

    // U5: common/LICENSE.txt in XPI must equal repo LICENSE byte-for-byte.
    const repoLicensePath = join(ROOT, 'LICENSE');
    assert.equal(existsSync(repoLicensePath), true, 'U5: Repo root LICENSE must exist.');
    const xpiLicenseEntry = entries.find(e => e.name === 'common/LICENSE.txt');
    assert(xpiLicenseEntry, 'U5: Release XPI must contain common/LICENSE.txt.');
    const repoLicenseBytes = readFileSync(repoLicensePath);
    const xpiLicenseBytes = readEntryData(xpiLicenseEntry);
    assert.equal(Buffer.compare(xpiLicenseBytes, repoLicenseBytes), 0,
      'U5: Release XPI common/LICENSE.txt must be byte-identical to repo LICENSE.');

    assert.equal(xpiManifest.version, srcManifest.version, 'Release XPI version must match the source manifest.');
    assert.equal(Object.hasOwn(xpiManifest.browser_specific_settings.gecko, 'update_url'), false,
      'U11: Listed AMO releases must omit gecko.update_url.');
    console.log(`test:release: XPI archive OK (${names.length} entries, 0 remote/dotfiles, R3 manifest/icon OK, LICENSE parity OK)`);

    // 3. Unpack XPI and lint the exact unpacked XPI contents against SPEC §9 allow-list.
    await mkdir(unpackedDir, { recursive: true });
    await unpackZip(xpiPath, unpackedDir);
    const lintRun = spawnSync(webExtBin, [
      'lint',
      '--source-dir', unpackedDir,
      '--output', 'json',
    ], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    let lintReport;
    try {
      lintReport = JSON.parse(lintRun.stdout);
    } catch {
      throw new Error(`Could not parse web-ext lint output for XPI:\n${lintRun.stderr || lintRun.stdout}`);
    }
    assertLintAllowList(lintReport, xpiManifest);
    console.log(`test:release: XPI lint OK (0 errors, ${(lintReport.warnings || []).length} allow-listed warnings)`);

    // 4. Run E2E smoke on unpacked XPI (Firefox instance #1).
    await runUnpackedXpiSmoke(unpackedDir);
    console.log('test:release: unpacked XPI E2E smoke OK (remote_disabled, remote UI hidden, hover + C2 undo OK)');

    // 5. Run C1 upgrade test from a 0.1.0 profile (Firefox instance #2, sequential).
    await runC1UpgradeFrom010(unpackedDir);
    console.log('test:release: C1 upgrade from 0.1.0 profile OK (prefs/customs kept, upstream updated, conflict preserved, Undo OK)');
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
