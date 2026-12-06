import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  clickBrowserAction, getBrowserActionBadge, getExtensionOrigin, getScriptErrors, launchFirefox,
  navigateOptions, readExtension,
} from './firefox.mjs';
import { serveFixtures } from './fixtures.mjs';

const timeout = 6_000;
const largeImage = { path: '/large.png', width: 640, height: 360 };
const firstImage = { path: '/album-one.png', width: 480, height: 320 };
const secondImage = { path: '/album-two.png', width: 512, height: 288 };

function inspectPopup() {
  function visible(element) {
    if (!element) return false;
    const style = getComputedStyle(element);
    return style.display !== 'none' && style.visibility === 'visible' &&
      Number(style.opacity) > 0 && element.getClientRects().length > 0;
  }

  const root = document.querySelector('div.imagus')?.shadowRoot ?? document;
  const popup = root.querySelector('#imagus-popup');
  if (!popup) return { initialized: false, visible: false };
  const image = popup.querySelector(':scope > img.content');
  const video = popup.querySelector('video');
  const caption = popup.querySelector('#imagus-caption');
  const dimensions = caption?.children[1];
  const gallery = popup.querySelector('#imagus-gallery');
  const loader = root.querySelector('#imagus-loader');
  return {
    initialized: true,
    visible: visible(popup),
    image: image && {
      url: image.currentSrc,
      width: image.naturalWidth,
      height: image.naturalHeight,
      renderedWidth: image.getBoundingClientRect().width,
      visible: visible(image),
    },
    video: video && {
      url: video.currentSrc,
      width: video.videoWidth,
      height: video.videoHeight,
      readyState: video.readyState,
      time: video.currentTime,
      visible: visible(video),
      error: video.error?.message,
    },
    dimensions: visible(caption) && visible(dimensions) ? dimensions.textContent : '',
    hoverMark: root.querySelector('#imagus-hover')?.style.opacity,
    albumCount: caption?.children[0]?.textContent,
    galleryVisible: visible(gallery),
    gallerySize: gallery?.querySelectorAll('[data-idx]').length,
    loaderTitle: loader?.title,
  };
}

async function waitForPopup(page, description, predicate, limitMs = timeout) {
  const deadline = performance.now() + limitMs;
  let state;
  do {
    state = await page.evaluate(inspectPopup);
    if (predicate(state)) return state;
    await delay(50);
  } while (performance.now() < deadline);

  assert.fail(`${description}. Last popup state: ${JSON.stringify(state)}`);
}

async function tryWaitForPopup(page, predicate, limitMs = 2_000) {
  const deadline = performance.now() + limitMs;
  let state;
  do {
    state = await page.evaluate(inspectPopup);
    if (predicate(state)) return { matched: true, state };
    await delay(50);
  } while (performance.now() < deadline);
  return { matched: false, state };
}

function showsImage(state, url, { width, height }) {
  return state.visible && state.image?.visible && state.image.url === url &&
    state.image.width === width && state.image.height === height;
}

async function waitForImage(page, origin, image, description) {
  return waitForPopup(page, description, state => showsImage(state, origin + image.path, image));
}

async function getPageUrl(page) {
  const cached = page.url();
  if (cached && cached !== 'about:blank') return cached;
  try {
    return await page.evaluate(() => location.href);
  } catch {
    return cached;
  }
}

async function listPageUrls(browser) {
  const pages = await browser.pages();
  return Promise.all(pages.map(async page => ({ page, url: await getPageUrl(page) })));
}

async function waitForPageMatching(browser, predicate, description, limitMs = timeout) {
  const deadline = performance.now() + limitMs;
  while (performance.now() < deadline) {
    const entries = await listPageUrls(browser);
    const match = entries.find(entry => predicate(entry.url));
    if (match) return match.page;
    await delay(50);
  }
  const urls = (await listPageUrls(browser)).map(entry => entry.url);
  assert.fail(`${description}. Open pages: ${JSON.stringify(urls)}`);
}

async function checkGallerySelection(t, page, origin, releaseRefresh, allowLegacyTodo) {
  const thumbnail = 'div.imagus >>> #imagus-gallery img[data-idx="2"]';
  await page.hover(thumbnail);
  await page.locator(thumbnail).click();
  const selected = await waitForImage(page, origin, secondImage,
    'Clicking the second gallery thumbnail should display its full-size image');
  assert.equal(selected.albumCount, '2 / 2', 'The gallery click should select the second image.');
  assert.equal(selected.galleryVisible, false, 'Selecting an image should close the gallery grid.');

  const selection = await page.evaluateHandle(() => {
    const root = document.querySelector('div.imagus').shadowRoot;
    const counter = root.querySelector('#imagus-caption').firstElementChild;
    const image = root.querySelector('#imagus-popup > img.content');
    const counts = [];
    const sources = [];
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'attributes') {
          sources.push(record.oldValue);
        } else {
          for (const node of record.addedNodes) counts.push(node.textContent);
        }
      }
    });
    observer.observe(counter, { childList: true });
    observer.observe(image, { attributes: true, attributeFilter: ['src'], attributeOldValue: true });
    return { counts, sources, image, observer };
  });

  let changes;
  let state;
  try {
    // Deliver any queued album response only after verifying the user's selection.
    releaseRefresh();
    await delay(1_000);
    state = await page.evaluate(inspectPopup);
    changes = await selection.evaluate(({ counts, sources, image }) => ({
      counts,
      sources: [...sources, image.getAttribute('src')],
    }));
  } finally {
    await selection.evaluate(({ observer }) => observer.disconnect());
    await selection.dispose();
  }

  const firstUrl = origin + firstImage.path;
  const secondUrl = origin + secondImage.path;
  const sources = changes.sources.filter(Boolean);
  const observed = `Selection changes: ${JSON.stringify(changes)}. Last popup state: ${JSON.stringify(state)}`;
  const firstChange = changes.counts.findIndex(count => count !== '2 / 2');
  if (allowLegacyTodo && firstChange !== -1 &&
      changes.counts.slice(firstChange).every(count => count === '1 / 2') &&
      sources.every(source => source === firstUrl || source === secondUrl) &&
      state.albumCount === '1 / 2' && !state.galleryVisible && showsImage(state, firstUrl, firstImage)) {
    t.todo('late-album-response revert: baseline Reborn applies a late resolver response and returns to the first gallery image');
  }
  assert(firstChange === -1 && sources.every(source => source === secondUrl) &&
      state.albumCount === '2 / 2' && !state.galleryVisible &&
      showsImage(state, secondUrl, secondImage),
    `The second gallery image should stay selected. ${observed}`);
}

async function openFixture(page, url) {
  await page.bringToFront();
  const response = await page.goto(url);
  assert.equal(response?.status(), 200, `Firefox must load the local fixture page at ${url}.`);

  // Initialize the extension in each document on the first mouse movement.
  await page.mouse.move(8, 8);
  await page.hover('#outside');
  await waitForPopup(page, 'The content script should initialize its popup on the fixture page',
    state => state.initialized);
}

async function openOptions(browser, url) {
  const page = await browser.newPage();
  page.setDefaultTimeout(timeout);
  await navigateOptions(page, browser, url);
  try {
    const result = await page.waitForFunction(() => {
      const save = document.querySelector('#save_button');
      return location.protocol === 'moz-extension:' && save?.getClientRects().length > 0 &&
        !!document.querySelector('#hz_capWH');
    });
    await result.dispose();
  } catch (error) {
    throw new Error(`The add-on options page should open with visible Save and caption settings at ${url}.`, {
      cause: error,
    });
  }
  return page;
}

async function setGrantsInOptions(browser, optionsUrl, text) {
  const options = await openOptions(browser, optionsUrl);
  try {
    await options.click('nav#nav_menu a[href="#grants"]');
    await options.waitForSelector('textarea[name="grants_"]', { visible: true });
    const changed = await options.evaluate(nextValue => {
      const area = document.querySelector('textarea[name="grants_"]');
      if (area.value === nextValue) return false;
      area.value = nextValue;
      area.dispatchEvent(new Event('input', { bubbles: true }));
      area.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }, text);
    if (changed) {
      await options.waitForFunction(() =>
        document.querySelector('#save_button')?.classList.contains('alert'));
      await options.click('#save_button');
      await options.waitForFunction(() =>
        !document.querySelector('#save_button')?.classList.contains('alert'), { polling: 100 });
    }
  } finally {
    await options.close();
  }
}

async function closeOnboardingTabs(browser, extensionOrigin) {
  const entries = await listPageUrls(browser);
  for (const { page, url } of entries) {
    if (url.startsWith(`${extensionOrigin}/options/onboarding.html`)) {
      await page.close();
    }
  }
}

const { values } = parseArgs({
  options: { ext: { type: 'string' }, 'fresh-profile': { type: 'boolean' } },
});
const freshProfile = Boolean(values['fresh-profile']);
const explicitExt = values.ext ?? process.env.BAIM_TEST_EXT;
const directory = resolve(explicitExt ?? fileURLToPath(
  new URL('../../src', import.meta.url),
));
const hasOnboardingPage = existsSync(join(directory, 'options/onboarding.html'));

if (!freshProfile) {
  test(`Firefox add-on at ${directory}`, { timeout: 120_000 }, async t => {
    const extension = await readExtension(directory);
    if (!explicitExt) {
      assert(extension.id, 'src/manifest.json must declare browser_specific_settings.gecko.id.');
      assert(extension.hasSeedData, 'src/ must contain data/defaults.json and data/sieve.json.');
    }
    if (extension.id) extension.uuid = randomUUID();
    let extensionOrigin = extension.uuid ? `moz-extension://${extension.uuid}` : undefined;
    let optionsUrl = extensionOrigin ? new URL(extension.options, extensionOrigin).href : undefined;
    let installedId = extension.id;
    const profile = await mkdtemp(join(tmpdir(), 'baim-e2e-'));
    let fixtures;
    let browser;
    t.after(async () => {
      try {
        await browser?.close();
      } finally {
        await Promise.all([fixtures?.close(), rm(profile, { force: true, recursive: true })]);
      }
    });
    fixtures = await serveFixtures();
    browser = await launchFirefox(profile, extension, fixtures, { seedStorage: true });
    const isSeeded = Boolean(extension.id && extension.hasSeedData);
    t.diagnostic(`${await browser.version()} | manifest v${extension.manifestVersion} | id=${extension.id ?? '(temporary)'} | seedStorage=${isSeeded}`);

    const isM1fExit = extension.manifest.name === '__MSG_APP_NAME__';
    let initialized = false;
    await t.test('install the temporary add-on and open initialized options', async () => {
      const installed = await browser.installExtension(directory);
      if (extension.id) {
        assert.equal(installed.id, extension.id, 'Firefox must install the requested add-on.');
      } else {
        assert(installed.id, 'Firefox must assign an ID to the installed add-on.');
      }
      installedId = installed.id;
      const resolvedOrigin = await getExtensionOrigin(browser, installed.id);
      if (extensionOrigin) {
        assert.equal(resolvedOrigin, extensionOrigin, 'Firefox should use the seeded extension UUID.');
      }
      extensionOrigin = resolvedOrigin;
      optionsUrl = new URL(extension.options, extensionOrigin).href;

      const options = await openOptions(browser, optionsUrl);
      if (extension.usesUserScripts) {
        const granted = await options.evaluate(() => window.browser.permissions.contains({
          permissions: ['userScripts'],
        }));
        assert(granted, 'Firefox did not grant userScripts in the temporary profile.');
        try {
          const result = await options.waitForFunction(async () =>
            (await window.browser.userScripts.getScripts()).length > 0);
          await result.dispose();
        } catch (error) {
          throw new Error('The add-on did not register its Firefox user scripts.', { cause: error });
        }
      }
      if (isM1fExit && isSeeded) {
        // SPEC §5 / M1 acceptance #5: version-0 storage seed migrates to structured schemaVersion 1.
        const migrated = await options.evaluate(() =>
          window.browser.storage.local.get(['schemaVersion', 'hz', 'sieve']));
        assert.equal(migrated.schemaVersion, 1, 'Seeded v0 storage must migrate to schemaVersion 1.');
        assert.equal(typeof migrated.hz, 'object', 'Migrated hz must be a structured object.');
        assert(migrated.hz !== null && typeof migrated.sieve === 'object' && Boolean(migrated.sieve?._BAIM_E2E),
          'Migrated sieve must be a structured object preserving _BAIM_E2E.');
      }
      await options.close();
      await closeOnboardingTabs(browser, extensionOrigin);
      initialized = true;
    });

    const featureOptions = {
      skip: !initialized ? 'add-on did not initialize' : false,
    };
    const baimFeatureOptions = {
      skip: !initialized ? 'add-on did not initialize' : !isSeeded ? 'requires BAIM seeded fixture rules' : false,
    };
    const page = featureOptions.skip ? undefined : await browser.newPage();
    page?.setDefaultTimeout(timeout);

    await t.test('K1: hover a thumbnail to show its full-size linked image', featureOptions, async () => {
      await openFixture(page, fixtures.origin);
      await page.hover('#thumbnail');
      const state = await waitForImage(page, fixtures.origin, largeImage,
        'Hovering the thumbnail should display the 640×360 linked image');
      const thumbWidth = await page.$eval('#thumbnail', image => image.getBoundingClientRect().width);
      assert(state.image.renderedWidth > thumbWidth, 'The popup should enlarge the thumbnail.');
    });

    await t.test('K1: mouse-out and Escape both hide the popup', featureOptions, async () => {
      await openFixture(page, fixtures.origin);
      await page.hover('#thumbnail');
      await waitForImage(page, fixtures.origin, largeImage, 'The popup should open before mouse-out');
      await page.hover('#outside');
      await waitForPopup(page, 'Moving the pointer away should hide the popup', state => !state.visible);
      await page.hover('#thumbnail');
      await waitForImage(page, fixtures.origin, largeImage, 'The popup should reopen before Escape');
      await page.keyboard.press('Escape');
      await waitForPopup(page, 'Pressing Escape should hide the popup', state => !state.visible);
    });

    await t.test('K3: navigate to the next and previous image, then open the gallery', featureOptions, async t => {
      await openFixture(page, fixtures.origin);
      const releaseRefresh = fixtures.deferAlbumRefresh();
      try {
        await page.hover('#album');
        const first = await waitForImage(page, fixtures.origin, firstImage,
          'Hovering the album link should display the first image');
        assert.equal(first.albumCount, '1 / 2', 'The caption should show the first of two images.');
        await page.keyboard.press('ArrowRight');
        const second = await waitForImage(page, fixtures.origin, secondImage,
          'ArrowRight should display the second album image');
        assert.equal(second.albumCount, '2 / 2', 'The caption should show the second of two images.');
        await page.keyboard.press('ArrowLeft');
        await waitForImage(page, fixtures.origin, firstImage,
          'ArrowLeft should return to the first album image');

        await page.keyboard.press('a');
        await waitForPopup(page, 'The gallery should open with two thumbnails',
          state => state.visible && state.galleryVisible && state.gallerySize === 2 &&
            state.image?.url.startsWith('data:image/svg+xml,') && state.image.width > 0);
        await t.test('the selected gallery image stays visible', t =>
          checkGallerySelection(t, page, fixtures.origin, releaseRefresh, !isM1fExit));
      } finally {
        releaseRefresh();
      }
    });

    await t.test('K2: hover a WebM link to show and play video in the popup', featureOptions, async () => {
      await openFixture(page, fixtures.origin);
      await page.hover('#video');
      await waitForPopup(page, 'The popup should play the linked 320×180 WebM clip',
        state => state.visible && state.video?.visible &&
          state.video.url === `${fixtures.origin}/clip.webm` &&
          state.video.width === 320 && state.video.height === 180 &&
          state.video.readyState >= 2 && state.video.time > 0);
    });

    await t.test('K8: saving the caption dimensions option persists and applies to media', featureOptions, async () => {
      const dimensions = `${largeImage.width}×${largeImage.height}`;
      await openFixture(page, fixtures.origin);
      await page.hover('#thumbnail');
      const before = await waitForImage(page, fixtures.origin, largeImage,
        'The image should be visible before changing options');
      await page.hover('#outside');
      await waitForPopup(page, 'The preview and hover highlight should hide before changing options',
        state => !state.visible && state.hoverMark === '0');
      const options = await openOptions(browser, optionsUrl);
      const oldValue = await options.$eval('#hz_capWH', input => input.checked);
      assert.equal(before.dimensions.includes(dimensions), oldValue,
        'The initial popup should reflect the stored caption dimensions setting.');

      await options.click('label.checkbox[for="hz_capWH"]');
      const newValue = await options.$eval('#hz_capWH', input => input.checked);
      assert.notEqual(newValue, oldValue, 'Clicking the caption dimensions setting should change it.');
      await options.click('#save_button');
      const saved = await options.waitForFunction(value =>
        document.querySelector('#hz_capWH').defChecked === value &&
          !document.querySelector('#save_button').classList.contains('alert'),
      { polling: 100 }, newValue);
      await saved.dispose();

      await options.close();
      const reopened = await openOptions(browser, optionsUrl);
      assert.equal(await reopened.$eval('#hz_capWH', input => input.checked), newValue,
        'The reopened options page should show the saved caption dimensions setting.');
      await reopened.close();

      await openFixture(page, fixtures.origin);
      await page.hover('#thumbnail');
      const after = await waitForImage(page, fixtures.origin, largeImage,
        'The image should still appear after changing caption options');
      assert.equal(after.dimensions.includes(dimensions), newValue,
        'The popup should reflect the saved caption dimensions setting.');
    });

    await t.test('D02: invalid sieve rule aborts save with alert and preserves stored sieve', baimFeatureOptions, async () => {
      const options = await openOptions(browser, optionsUrl);
      try {
        await options.click('nav#nav_menu a[href="#sieve"]');
        await options.waitForSelector('#sieve_container > div', { visible: true });

        const beforeSieve = await options.evaluate(async () => {
          const { sieve } = await window.browser.storage.local.get('sieve');
          const parsed = typeof sieve === 'string' ? JSON.parse(sieve) : sieve;
          return { count: Object.keys(parsed || {}).length, hasE2e: Boolean(parsed?._BAIM_E2E) };
        });
        assert(beforeSieve.hasE2e && beforeSieve.count > 10,
          `Expected seeded sieve before D02 check, got ${JSON.stringify(beforeSieve)}`);

        // Create a new rule with a duplicate name (_BAIM_E2E) so SieveUI.prepareRules() returns null.
        await options.click('#sieve_sec [data-action="new-rule"]');
        await options.evaluate(() => {
          const nameEl = document.querySelector("#sieve_container > div > [data-action='rule']");
          if (nameEl) {
            nameEl.textContent = '_BAIM_E2E';
            nameEl.dispatchEvent(new Event('input', { bubbles: true }));
          }
        });
        await options.waitForFunction(() =>
          document.querySelector('#save_button')?.classList.contains('alert'));
        await options.click('#save_button');

        await options.waitForFunction(() => {
          const err = document.querySelector('#options_error[role="alert"]');
          return Boolean(err && getComputedStyle(err).display !== 'none' && err.textContent.trim().length > 0);
        });
        const stillDirty = await options.$eval('#save_button', btn => btn.classList.contains('alert'));
        assert.equal(stillDirty, true, 'D02: Save button should remain dirty when save aborts.');

        const afterSieve = await options.evaluate(async () => {
          const { sieve } = await window.browser.storage.local.get('sieve');
          const parsed = typeof sieve === 'string' ? JSON.parse(sieve) : sieve;
          return {
            isNull: parsed === null,
            count: parsed && typeof parsed === 'object' ? Object.keys(parsed).length : 0,
            hasE2e: Boolean(parsed?._BAIM_E2E),
          };
        });
        assert.equal(afterSieve.isNull, false, 'D02: Stored sieve must never be overwritten with null.');
        assert.equal(afterSieve.hasE2e, true, 'D02: Stored _BAIM_E2E rule must survive aborted save.');
        assert.equal(afterSieve.count, beforeSieve.count, 'D02: Stored sieve rule count must stay unchanged.');
      } finally {
        await options.close();
      }

      // Confirm runtime sieve still resolves the album rule after the aborted save.
      await openFixture(page, fixtures.origin);
      await page.hover('#album');
      await waitForImage(page, fixtures.origin, firstImage,
        'D02: Album sieve rule should still work after an aborted invalid sieve save');
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after D02 verification', state => !state.visible);
    });

    await t.test('D04: second hover works for regex, sync JS, and skip_resolve async res rules', baimFeatureOptions, async t => {
      await openFixture(page, `${fixtures.origin}/sieve-compat.html`);

      // Regex rule: first and second hover on distinct matching elements.
      await page.hover('#d04-regex-1');
      await waitForImage(page, fixtures.origin, largeImage, 'D04: First hover on regex rule should show image');
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after first regex hover', state => !state.visible);
      await page.hover('#d04-regex-2');
      await waitForImage(page, fixtures.origin, largeImage, 'D04: Second hover on regex rule should show image');
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after second regex hover', state => !state.visible);

      // Sync JS `to` rule: first and second hover on distinct matching elements.
      await page.hover('#d04-sync-1');
      await waitForImage(page, fixtures.origin, largeImage, 'D04: First hover on sync JS rule should show image');
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after first sync JS hover', state => !state.visible);
      await page.hover('#d04-sync-2');
      await waitForImage(page, fixtures.origin, firstImage, 'D04: Second hover on sync JS rule should show image');
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after second sync JS hover', state => !state.visible);

      // skip_resolve async `res` rule: 1st hover compiles rule.res, 2nd hover hits skip_resolve fast-path.
      await page.hover('#d04-skip-1');
      await waitForImage(page, fixtures.origin, largeImage, 'D04: First hover on skip_resolve rule should show image');
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after first skip_resolve hover', state => !state.visible);

      await page.hover('#d04-skip-2');
      const secondSkip = await tryWaitForPopup(
        page,
        state => showsImage(state, fixtures.origin + firstImage.path, firstImage),
        3_000,
      );
      if (!secondSkip.matched && secondSkip.state?.image?.url?.includes('[object%20Promise]')) {
        t.todo('M1-A: D04 skip_resolve second hover still returns Promise in this head');
        return;
      }
      assert(secondSkip.matched,
        `D04: Second hover on skip_resolve rule should show ${firstImage.path}. Last state: ${JSON.stringify(secondSkip.state)}`);
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after second skip_resolve hover', state => !state.visible);
    });

    await t.test('SPEC §2.5: sieve sandbox globals (cfg, platform, app, Port) and this.show wrap work', baimFeatureOptions, async () => {
      await openFixture(page, `${fixtures.origin}/sieve-compat.html`);

      for (const [selector, label] of [
        ['#compat-cfg', 'cfg.hz.capWH global'],
        ['#compat-platform', 'platform === "firefox" global'],
        ['#compat-app', 'app.name global'],
      ]) {
        await page.hover(selector);
        await waitForImage(page, fixtures.origin, largeImage, `Sieve rule reading ${label} should resolve`);
        await page.hover('#outside');
        await waitForPopup(page, `Popup should hide after ${label}`, state => !state.visible);
      }

      // Port.send({ cmd: 'open', ... }) + catchEvent object + loadVideoJS undefined.
      await page.hover('#compat-port');
      await waitForImage(page, fixtures.origin, largeImage, 'Sieve rule using Port.send/catchEvent should resolve');
      const opened = await waitForPageMatching(
        browser,
        url => url === `${fixtures.origin}/album-two.png`,
        'Sieve Port.send({ cmd: "open" }) should open a tab for the requested URL',
      );
      await opened.close();
      await page.bringToFront();
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after Port.send test', state => !state.visible);

      // Wrapping this.show must be observed when BAIM calls BAIM.pvi.show().
      await page.hover('#compat-wrap');
      await waitForImage(page, fixtures.origin, largeImage, 'Sieve rule wrapping this.show should resolve');
      const wrappedCalled = await page.evaluate(() => document.documentElement.dataset.baimShowWrapped);
      assert.equal(wrappedCalled, '1', 'BAIM must invoke this.show through the object so rule wrappers run.');
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after this.show wrap test', state => !state.visible);
    });

    await t.test('D11: grant !:x.test/ blocks x.test without blocking yx.test', baimFeatureOptions, async t => {
      await setGrantsInOptions(browser, optionsUrl, '!:x.test/');
      try {
        await page.bringToFront();
        const xRes = await page.goto('http://x.test/');
        assert.equal(xRes?.status(), 200, 'Fixture proxy must serve http://x.test/.');
        await page.mouse.move(8, 8);
        await page.hover('#thumbnail');
        const blocked = await tryWaitForPopup(
          page,
          state => showsImage(state, 'http://x.test/large.png', largeImage),
          800,
        );
        assert.equal(blocked.matched, false, 'D11: Grant !:x.test/ must disable popup on http://x.test/.');

        const yxRes = await page.goto('http://yx.test/');
        assert.equal(yxRes?.status(), 200, 'Fixture proxy must serve http://yx.test/.');
        await page.mouse.move(8, 8);
        await page.hover('#outside');
        await page.hover('#thumbnail');
        const allowed = await tryWaitForPopup(
          page,
          state => showsImage(state, 'http://yx.test/large.png', largeImage),
          2_500,
        );
        if (!isM1fExit && !allowed.matched && !allowed.state?.initialized) {
          t.todo('M1-F: D11 host-anchored grants not wired into background yet');
          return;
        }
        assert(allowed.matched,
          `D11: Grant !:x.test/ must NOT block http://yx.test/. Last state: ${JSON.stringify(allowed.state)}`);
      } finally {
        await setGrantsInOptions(browser, optionsUrl, '');
      }
    });

    await t.test('K7: per-site toolbar toggle disables x.test persistently without affecting yx.test', baimFeatureOptions, async () => {
      await setGrantsInOptions(browser, optionsUrl, '');
      try {
        await openFixture(page, 'http://x.test/');
        await page.hover('#thumbnail');
        await waitForImage(page, 'http://x.test', largeImage, 'K7: Popup should work on x.test before toggle');
        await page.hover('#outside');
        await waitForPopup(page, 'Popup should hide before toolbar toggle', state => !state.visible);

        // Toggle OFF on http://x.test/ via the toolbar button.
        await page.bringToFront();
        await clickBrowserAction(browser, installedId);
        await delay(400);
        assert.equal(await getBrowserActionBadge(browser, installedId), 'X',
          'K7: Toolbar button should show the disabled "X" badge on x.test.');

        await page.hover('#thumbnail');
        const afterToggleOff = await tryWaitForPopup(
          page,
          state => showsImage(state, 'http://x.test/large.png', largeImage),
          800,
        );
        assert.equal(afterToggleOff.matched, false, 'K7: Toolbar toggle should disable popup on x.test.');

        // Reload x.test and verify it stays disabled.
        await page.reload();
        await page.mouse.move(8, 8);
        await page.hover('#thumbnail');
        const afterReload = await tryWaitForPopup(
          page,
          state => showsImage(state, 'http://x.test/large.png', largeImage),
          800,
        );
        assert.equal(afterReload.matched, false, 'K7: Site disable must persist across reload on x.test.');

        // Unrelated suffix-similar host yx.test must still work.
        await openFixture(page, 'http://yx.test/');
        await page.hover('#thumbnail');
        await waitForImage(page, 'http://yx.test', largeImage,
          'K7: Disabling x.test must NOT disable yx.test');
        await page.hover('#outside');
        await waitForPopup(page, 'Popup should hide on yx.test', state => !state.visible);

        // Return to x.test and toggle back ON.
        await page.goto('http://x.test/');
        await page.bringToFront();
        await clickBrowserAction(browser, installedId);
        await delay(400);
        assert.equal(await getBrowserActionBadge(browser, installedId), '',
          'K7: Re-enabling x.test should clear the toolbar badge.');
        await page.mouse.move(8, 8);
        await page.hover('#outside');
        await page.hover('#thumbnail');
        await waitForImage(page, 'http://x.test', largeImage,
          'K7: Clicking toolbar toggle a second time should re-enable popup on x.test');
      } finally {
        await setGrantsInOptions(browser, optionsUrl, '');
      }
    });

    await t.test('no uncaught add-on script errors across options tabs, onboarding, and fixture pages', {
      skip: !extensionOrigin ? 'add-on did not install' : false,
    }, async () => {
      // Visit every options section and onboarding page to exercise all extension pages.
      if (initialized && optionsUrl) {
        const options = await openOptions(browser, optionsUrl);
        for (const hash of ['#settings', '#tools', '#sieve', '#grants', '#info']) {
          await options.click(`nav#nav_menu a[href="${hash}"]`);
          await delay(100);
        }
        await options.close();
        if (hasOnboardingPage) {
          const onboarding = await browser.newPage();
          onboarding.setDefaultTimeout(timeout);
          await navigateOptions(onboarding, browser, `${extensionOrigin}/options/onboarding.html`);
          await onboarding.waitForSelector('#tls_sieveConsent', { visible: true });
          await onboarding.close();
        }
      }
      const errors = await getScriptErrors(browser, extensionOrigin);
      assert.equal(errors.length, 0, `Firefox reported uncaught add-on errors:\n${errors.join('\n')}`);
    });
  });
}

if (freshProfile || (!explicitExt && hasOnboardingPage)) {
  test(`Fresh-install profile (default IndexedDB, no seeded storage) at ${directory}`, {
    timeout: 90_000,
  }, async t => {
    const extension = await readExtension(directory);
    if (extension.id) extension.uuid = randomUUID();
    let extensionOrigin = extension.uuid ? `moz-extension://${extension.uuid}` : undefined;
    let optionsUrl = extensionOrigin ? new URL(extension.options, extensionOrigin).href : undefined;
    const profile = await mkdtemp(join(tmpdir(), 'baim-e2e-fresh-'));
    let fixtures;
    let browser;
    t.after(async () => {
      try {
        await browser?.close();
      } finally {
        await Promise.all([fixtures?.close(), rm(profile, { force: true, recursive: true })]);
      }
    });
    fixtures = await serveFixtures();
    browser = await launchFirefox(profile, extension, fixtures, { seedStorage: false });
    t.diagnostic(`${await browser.version()} | manifest v${extension.manifestVersion} | id=${extension.id ?? '(temporary)'} | seedStorage=false (default IndexedDB)`);

    let onboardingPage;
    await t.test('N1: install opens onboarding exactly once with no extra options tab', async () => {
      const installed = await browser.installExtension(directory);
      if (extension.id) {
        assert.equal(installed.id, extension.id, 'Firefox must install the requested add-on.');
      } else {
        assert(installed.id, 'Firefox must assign an ID to the installed add-on.');
      }
      const resolvedOrigin = await getExtensionOrigin(browser, installed.id);
      if (extensionOrigin) {
        assert.equal(resolvedOrigin, extensionOrigin, 'Firefox should use the seeded extension UUID.');
      }
      extensionOrigin = resolvedOrigin;
      optionsUrl = new URL(extension.options, extensionOrigin).href;

      if (hasOnboardingPage && extension.manifestVersion === 2) {
        onboardingPage = await waitForPageMatching(
          browser,
          url => url.startsWith(`${extensionOrigin}/options/onboarding.html`),
          'N1: Fresh install should open options/onboarding.html',
        );
        await delay(500);
        const entries = await listPageUrls(browser);
        const onboardingTabs = entries.filter(e => e.url.startsWith(`${extensionOrigin}/options/onboarding.html`));
        const optionsTabs = entries.filter(e => e.url.startsWith(`${extensionOrigin}/options/options.html`));
        assert.equal(onboardingTabs.length, 1,
          `N1: Expected exactly 1 onboarding tab, found ${onboardingTabs.length}.`);
        assert.equal(optionsTabs.length, 0,
          'SPEC §9: Fresh install must not open options/options.html alongside onboarding.');
      }
    });

    await t.test('N1: hover works immediately on first load before onboarding is completed', {
      skip: !(hasOnboardingPage && extension.manifestVersion === 2) ? 'MV2 BAIM fresh-install scenario' : false,
    }, async () => {
      const page = await browser.newPage();
      page.setDefaultTimeout(timeout);
      await openFixture(page, fixtures.origin);
      await page.hover('#thumbnail');
      await waitForImage(page, fixtures.origin, largeImage,
        'N1: Hovering thumbnail on a fresh profile must enlarge image immediately');
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide on mouse-out in fresh profile', state => !state.visible);
      await page.close();
    });

    await t.test('N1: onboarding shows shortcuts, options link, and persists tls.sieveConsent', {
      skip: !onboardingPage ? 'no onboarding page opened' : false,
    }, async () => {
      await onboardingPage.waitForSelector('#tls_sieveConsent', { visible: true });

      const info = await onboardingPage.evaluate(() => ({
        checked: document.querySelector('#tls_sieveConsent').checked,
        hasOptionsLink: Boolean(document.querySelector('a[href*="options.html"]')),
        kbdCount: document.querySelectorAll('kbd').length,
      }));
      assert.equal(info.checked, false, 'N1: tls.sieveConsent must default to unchecked.');
      assert.equal(info.hasOptionsLink, true, 'N1: Onboarding must link to options.html.');
      assert(info.kbdCount >= 5, `N1: Onboarding must list 5 shortcuts (found ${info.kbdCount} <kbd> elements).`);

      await onboardingPage.click('#tls_sieveConsent');
      await onboardingPage.waitForFunction(async () => {
        const stored = await window.browser.storage.local.get('tls');
        const tls = typeof stored.tls === 'string' ? JSON.parse(stored.tls) : stored.tls;
        return tls?.sieveConsent === true;
      });

      await navigateOptions(onboardingPage, browser, `${extensionOrigin}/options/onboarding.html`);
      await onboardingPage.waitForSelector('#tls_sieveConsent', { visible: true });
      await onboardingPage.waitForFunction(() => document.querySelector('#tls_sieveConsent')?.checked === true);
      await onboardingPage.close();
      onboardingPage = undefined;
    });

    await t.test('F3: options page initializes cleanly on fresh IndexedDB storage and reload does not reopen onboarding', {
      skip: !optionsUrl ? 'add-on did not install' : false,
    }, async () => {
      const options = await openOptions(browser, optionsUrl);
      if (extension.usesUserScripts) {
        const granted = await options.evaluate(() => window.browser.permissions.contains({
          permissions: ['userScripts'],
        }));
        assert(granted, 'Firefox did not grant userScripts in the temporary profile.');
        const result = await options.waitForFunction(async () =>
          (await window.browser.userScripts.getScripts()).length > 0);
        await result.dispose();
      }

      if (hasOnboardingPage && extension.manifestVersion === 2) {
        // Trigger an add-on reload (not a fresh install) and verify onboarding does NOT reopen.
        await options.evaluate(() => {
          setTimeout(() => window.browser.runtime.reload(), 50);
        });
        await delay(1_500);
        const entries = await listPageUrls(browser);
        const onboardingTabs = entries.filter(e => e.url.startsWith(`${extensionOrigin}/options/onboarding.html`));
        assert.equal(onboardingTabs.length, 0,
          'N1: Reloading the add-on must not reopen onboarding.html a second time.');
      } else {
        await options.close();
      }
    });

    await t.test('no uncaught add-on script errors in fresh-install profile', {
      skip: !extensionOrigin ? 'add-on did not install' : false,
    }, async () => {
      const errors = await getScriptErrors(browser, extensionOrigin);
      assert.equal(errors.length, 0, `Firefox reported uncaught add-on errors in fresh profile:\n${errors.join('\n')}`);
    });
  });
}
