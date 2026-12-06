import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  getExtensionOrigin, getScriptErrors, launchFirefox, navigateOptions, readExtension,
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

async function waitForPopup(page, description, predicate) {
  const deadline = performance.now() + timeout;
  let state;
  do {
    state = await page.evaluate(inspectPopup);
    if (predicate(state)) return state;
    await delay(50);
  } while (performance.now() < deadline);

  assert.fail(`${description}. Last popup state: ${JSON.stringify(state)}`);
}

function showsImage(state, url, { width, height }) {
  return state.visible && state.image?.visible && state.image.url === url &&
    state.image.width === width && state.image.height === height;
}

async function waitForImage(page, origin, image, description) {
  return waitForPopup(page, description, state => showsImage(state, origin + image.path, image));
}

async function checkGallerySelection(t, page, origin, releaseRefresh) {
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
  if (firstChange !== -1 && changes.counts.slice(firstChange).every(count => count === '1 / 2') &&
      sources.every(source => source === firstUrl || source === secondUrl) &&
      state.albumCount === '1 / 2' && !state.galleryVisible && showsImage(state, firstUrl, firstImage)) {
    t.todo('late-album-response revert: baseline Reborn applies a late resolver response and returns to the first gallery image');
  }
  assert(firstChange === -1 && sources.every(source => source === secondUrl) &&
      state.albumCount === '2 / 2' && !state.galleryVisible &&
      showsImage(state, secondUrl, secondImage),
    `The second gallery image should stay selected. ${observed}`);
}

async function openFixture(page, origin) {
  await page.bringToFront();
  const response = await page.goto(origin);
  assert.equal(response?.status(), 200, 'Firefox must load the local fixture page.');

  // Reborn initializes the extension in each document on the first mouse movement.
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

const { values } = parseArgs({
  options: { ext: { type: 'string' }, 'fresh-profile': { type: 'boolean' } },
});
const freshProfile = Boolean(values['fresh-profile']);
const explicitExt = values.ext ?? process.env.BAIM_TEST_EXT;
const directory = resolve(explicitExt ?? fileURLToPath(
  new URL('../../src', import.meta.url),
));

test(`Firefox add-on at ${directory}`, { timeout: 90_000 }, async t => {
  const extension = await readExtension(directory);
  if (!explicitExt && !freshProfile) {
    assert(extension.id, 'src/manifest.json must declare browser_specific_settings.gecko.id.');
    assert(extension.hasSeedData, 'src/ must contain data/defaults.json and data/sieve.json.');
  }
  if (extension.id) extension.uuid = randomUUID();
  let extensionOrigin = extension.uuid ? `moz-extension://${extension.uuid}` : undefined;
  let optionsUrl = extensionOrigin ? new URL(extension.options, extensionOrigin).href : undefined;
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
  const seedStorage = !freshProfile;
  browser = await launchFirefox(profile, extension, fixtures, { seedStorage });
  t.diagnostic(`${await browser.version()} | manifest v${extension.manifestVersion} | id=${extension.id ?? '(temporary)'} | seedStorage=${Boolean(seedStorage && extension.id && extension.hasSeedData)}`);

  let initialized = false;
  await t.test('install the temporary add-on and open initialized options', async () => {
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
    await options.close();
    initialized = true;
  });

  const featureOptions = {
    skip: !initialized ? 'add-on did not initialize' : freshProfile ? 'first-install smoke only' : false,
  };
  const page = featureOptions.skip ? undefined : await browser.newPage();
  page?.setDefaultTimeout(timeout);

  await t.test('hover a thumbnail to show its full-size linked image', featureOptions, async () => {
    await openFixture(page, fixtures.origin);
    await page.hover('#thumbnail');
    const state = await waitForImage(page, fixtures.origin, largeImage,
      'Hovering the thumbnail should display the 640×360 linked image');
    const thumbWidth = await page.$eval('#thumbnail', image => image.getBoundingClientRect().width);
    assert(state.image.renderedWidth > thumbWidth, 'The popup should enlarge the thumbnail.');
  });

  await t.test('mouse-out and Escape both hide the popup', featureOptions, async () => {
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

  await t.test('navigate to the next and previous image, then open the gallery', featureOptions, async t => {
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
        checkGallerySelection(t, page, fixtures.origin, releaseRefresh));
    } finally {
      releaseRefresh();
    }
  });

  await t.test('hover a WebM link to show and play video in the popup', featureOptions, async () => {
    await openFixture(page, fixtures.origin);
    await page.hover('#video');
    await waitForPopup(page, 'The popup should play the linked 320×180 WebM clip',
      state => state.visible && state.video?.visible &&
        state.video.url === `${fixtures.origin}/clip.webm` &&
        state.video.width === 320 && state.video.height === 180 &&
        state.video.readyState >= 2 && state.video.time > 0);
  });

  await t.test('saving the caption dimensions option persists and applies to media', featureOptions, async () => {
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

    await openFixture(page, fixtures.origin);
    await page.hover('#thumbnail');
    const after = await waitForImage(page, fixtures.origin, largeImage,
      'The image should still appear after changing caption options');
    assert.equal(after.dimensions.includes(dimensions), newValue,
      'The popup should reflect the saved caption dimensions setting.');
  });

  await t.test('no uncaught add-on script errors', {
    skip: !extensionOrigin ? 'add-on did not install' : false,
  }, async () => {
    const errors = await getScriptErrors(browser, extensionOrigin);
    assert.equal(errors.length, 0, `Firefox reported uncaught add-on errors:\n${errors.join('\n')}`);
  });
});
