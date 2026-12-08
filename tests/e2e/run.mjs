import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  clearClipboard, clickBrowserAction, getBrowserActionBadge, getExtensionOrigin, getScriptErrors,
  hasChromeScope, launchFirefox, navigateOptions, readClipboard, readExtension,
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

  const host = document.querySelector('div.imagus');
  const root = host?.shadowRoot ?? document;
  const popup = root.querySelector('#imagus-popup');
  if (!popup) return { initialized: false, visible: false };
  const image = popup.querySelector(':scope > img.content');
  const video = popup.querySelector('video');
  const caption = popup.querySelector('#imagus-caption');
  const dimensions = caption?.children[1];
  const gallery = popup.querySelector('#imagus-gallery');
  const loader = root.querySelector('#imagus-loader');
  const backdrop = root.querySelector('#imagus-backdrop');
  const messageArea = root.querySelector('#imagus-message-area');
  const toolbar = root.querySelector('#imagus-toolbar');
  const popupStyle = getComputedStyle(popup);
  const popupBox = popup.getBoundingClientRect();
  const backdropStyle = backdrop ? getComputedStyle(backdrop) : null;
  const backdropBox = backdrop ? backdrop.getBoundingClientRect() : null;
  const toastNodes = messageArea
    ? Array.from(messageArea.children).filter(el => visible(el) && el.textContent.trim())
    : [];
  const toolbarButtons = toolbar
    ? Array.from(toolbar.querySelectorAll('button, [data-action], a, [role="button"]'))
      .filter(el => visible(el))
      .map(el => ({
        tag: el.tagName.toLowerCase(),
        id: el.id || '',
        action: el.dataset.action || el.dataset.cmd || el.className || '',
        title: el.getAttribute('title') || '',
        ariaLabel: el.getAttribute('aria-label') || '',
        tabIndex: el.tabIndex,
      }))
    : [];
  const infoEl = root.querySelector('#imagus-info, .imagus-info, [data-role="info"]');
  return {
    initialized: true,
    visible: visible(popup),
    hostTheme: host?.dataset?.theme ?? '',
    popupRect: {
      left: popupBox.left,
      top: popupBox.top,
      right: popupBox.right,
      bottom: popupBox.bottom,
      width: popupBox.width,
      height: popupBox.height,
    },
    popupRotate: popup.dataset.rotate ?? '',
    popupTransform: popupStyle.transform,
    popupTransitionDuration: popupStyle.transitionDuration,
    popupBoxShadow: popupStyle.boxShadow,
    popupZIndex: Number(popupStyle.zIndex) || 0,
    image: image && {
      url: image.currentSrc,
      width: image.naturalWidth,
      height: image.naturalHeight,
      renderedWidth: image.getBoundingClientRect().width,
      renderedHeight: image.getBoundingClientRect().height,
      imageRendering: getComputedStyle(image).imageRendering,
      transform: getComputedStyle(image).transform,
      visible: visible(image),
    },
    toolbarVisible: visible(toolbar),
    toolbarButtons,
    infoVisible: visible(infoEl),
    infoText: infoEl ? infoEl.textContent.trim() : '',
    playerFrame: (() => {
      const frame = popup.querySelector('iframe[src*="player/player.html"]');
      if (!frame) return null;
      const r = frame.getBoundingClientRect();
      return {
        src: frame.getAttribute('src') || '',
        visible: visible(frame),
        rect: { left: r.left, top: r.top, width: r.width, height: r.height },
      };
    })(),
    video: video && {
      url: video.currentSrc,
      width: video.videoWidth,
      height: video.videoHeight,
      readyState: video.readyState,
      time: video.currentTime,
      volume: video.volume,
      playbackRate: video.playbackRate,
      loop: video.loop,
      paused: video.paused,
      muted: video.muted,
      inPip: Boolean(
        document.pictureInPictureElement === host ||
        (root && root.pictureInPictureElement === video),
      ),
      vjsCount: root.querySelectorAll('.video-js').length,
      visible: visible(video),
      error: video.error?.message,
    },
    backdrop: backdrop && {
      visible: visible(backdrop),
      opacity: Number(backdropStyle.opacity),
      zIndex: Number(backdropStyle.zIndex) || 0,
      width: backdropBox.width,
      height: backdropBox.height,
      left: backdropBox.left,
      top: backdropBox.top,
    },
    toast: toastNodes.map(n => n.textContent.trim()).join(' | ') ||
      (visible(messageArea) ? messageArea.textContent.trim() : ''),
    dimensions: visible(caption) && visible(dimensions) ? dimensions.textContent : '',
    hoverMark: root.querySelector('#imagus-hover')?.style.opacity,
    albumCount: caption?.children[0]?.textContent,
    galleryVisible: visible(gallery),
    gallerySize: gallery?.querySelectorAll('[data-idx]').length,
    loaderVisible: visible(loader),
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

async function findPlayerFrameContext(browser) {
  // Firefox 161 can leave Puppeteer's page.frames() URL at about:blank for extension iframes (#362).
  const { result: { contexts } } = await browser.connection.send('browsingContext.getTree', {});
  const stack = [...(contexts || [])];
  while (stack.length > 0) {
    const ctx = stack.pop();
    if (typeof ctx.url === 'string' && ctx.url.includes('/player/player.html')) {
      return ctx.context;
    }
    if (Array.isArray(ctx.children)) stack.push(...ctx.children);
  }
  return null;
}

async function inspectPlayerFrameVideo(browser) {
  const playerCtx = await findPlayerFrameContext(browser);
  if (!playerCtx) return null;
  try {
    const { result } = await browser.connection.send('script.callFunction', {
      target: { context: playerCtx },
      functionDeclaration: (() => {
        const v = document.querySelector('video');
        if (!v) return '';
        return JSON.stringify({
          currentTime: v.currentTime,
          playbackRate: v.playbackRate,
          loop: Boolean(v.loop),
          volume: v.volume,
          muted: Boolean(v.muted),
          paused: Boolean(v.paused),
          readyState: v.readyState,
          width: v.videoWidth,
          height: v.videoHeight,
        });
      }).toString(),
      arguments: [],
      awaitPromise: false,
    });
    if (result?.type !== 'success' || !result.result?.value) return null;
    return JSON.parse(result.result.value);
  } catch {
    return null;
  }
}

async function readPlayerFrameTime(browser) {
  const info = await inspectPlayerFrameVideo(browser);
  return Number(info?.currentTime) || 0;
}

async function browserSupportsH264Mse(targetPage) {
  return targetPage.evaluate(() =>
    Boolean(window.MediaSource?.isTypeSupported('video/mp4; codecs="avc1.42E01E"')));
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

// Poll via evaluate() instead of Puppeteer's waitForFunction() (which invokes new Function()
// inside the target page and is rejected by strict/extension CSP on Firefox 140 ESR).
async function waitForCondition(targetPage, fn, options = {}, ...args) {
  const limit = options?.timeout ?? timeout;
  const interval = typeof options?.polling === 'number' ? options.polling : 50;
  const deadline = performance.now() + limit;
  let lastError;
  while (performance.now() < deadline) {
    try {
      const value = await targetPage.evaluate(fn, ...args);
      if (value) return value;
      lastError = null;
    } catch (error) {
      lastError = error;
    }
    await delay(interval);
  }
  if (lastError) throw lastError;
  throw new Error(`Timed out after ${limit}ms waiting for page condition.`);
}

async function openOptions(browser, url) {
  const page = await browser.newPage();
  page.setDefaultTimeout(timeout);
  await navigateOptions(page, browser, url);
  try {
    await waitForCondition(page, () => {
      const save = document.querySelector('#save_button');
      return location.protocol === 'moz-extension:' && save?.getClientRects().length > 0 &&
        !!document.querySelector('#hz_capWH');
    });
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
      await waitForCondition(options, () =>
        document.querySelector('#save_button')?.classList.contains('alert'));
      await options.click('#save_button');
      await waitForCondition(options, () =>
        !document.querySelector('#save_button')?.classList.contains('alert'), { polling: 100 });
    }
  } finally {
    await options.close();
  }
}

async function waitForClipboard(browser, description, predicate, limitMs = timeout, optionsUrl = undefined) {
  const deadline = performance.now() + limitMs;
  let clip;
  do {
    clip = await readClipboard(browser, optionsUrl);
    if (predicate(clip)) return clip;
    await delay(50);
  } while (performance.now() < deadline);
  assert.fail(`${description}. Last clipboard state: ${JSON.stringify(clip)}`);
}

async function saveOptionsFields(browser, optionsUrl, updates, section = '#settings') {
  const options = await openOptions(browser, optionsUrl);
  try {
    if (section) {
      await options.click(`nav#nav_menu a[href="${section}"]`);
      await delay(50);
    }
    const { previous, changed } = await options.evaluate(entries => {
      const prev = {};
      let didChange = false;
      for (const [id, nextVal] of entries) {
        const el = document.getElementById(id);
        if (!el) throw new Error(`Missing options control #${id}`);
        if (el.type === 'checkbox') {
          prev[id] = el.checked;
          if (el.checked !== Boolean(nextVal)) {
            el.click();
            didChange = true;
          }
        } else {
          prev[id] = el.value;
          const str = String(nextVal);
          if (el.value !== str) {
            el.value = str;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            didChange = true;
          }
        }
      }
      return { previous: prev, changed: didChange };
    }, Object.entries(updates));
    if (changed) {
      await waitForCondition(options, () =>
        document.querySelector('#save_button')?.classList.contains('alert'));
      await options.click('#save_button');
      await waitForCondition(options, () =>
        !document.querySelector('#save_button')?.classList.contains('alert'), { polling: 100 });
    }
    return previous;
  } finally {
    await options.close();
  }
}

async function withOptions(browser, optionsUrl, fn) {
  const options = await openOptions(browser, optionsUrl);
  try {
    return await fn(options);
  } finally {
    await options.close();
  }
}

async function sendBg(browser, optionsUrl, message) {
  return withOptions(browser, optionsUrl, options =>
    options.evaluate(msg => window.browser.runtime.sendMessage(msg), message));
}

async function getPrefs(browser, optionsUrl, keys) {
  return sendBg(browser, optionsUrl, { cmd: 'prefs_get', keys });
}

async function patchPrefs(browser, optionsUrl, patch, { replace = false } = {}) {
  const res = await sendBg(browser, optionsUrl, { cmd: 'prefs_patch', patch, replace });
  assert.equal(res?.ok, true, `prefs_patch failed: ${JSON.stringify(res)}`);
  return res;
}

async function waitForMenuItem(browser, optionsUrl, id, expected, description, limitMs = timeout) {
  return withOptions(browser, optionsUrl, async options => {
    const deadline = performance.now() + limitMs;
    let present = false;
    do {
      present = await options.evaluate(async menuId => {
        try {
          await window.browser.menus.update(menuId, {});
          return true;
        } catch {
          return false;
        }
      }, id);
      if (present === expected) return present;
      await delay(50);
    } while (performance.now() < deadline);
    assert.fail(`${description}. Expected menu item "${id}" present=${expected}, got ${present}`);
  });
}

async function waitForDownload(browser, optionsUrl, description, predicate, limitMs = timeout) {
  return withOptions(browser, optionsUrl, async options => {
    const deadline = performance.now() + limitMs;
    let items = [];
    do {
      items = await options.evaluate(async () => {
        const list = await window.browser.downloads.search({});
        return list.map(d => ({
          id: d.id,
          url: d.url,
          filename: d.filename,
          state: d.state,
          error: d.error || '',
        }));
      });
      const match = items.find(predicate);
      if (match) return match;
      await delay(80);
    } while (performance.now() < deadline);
    assert.fail(`${description}. Downloads seen: ${JSON.stringify(items)}`);
  });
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
  test(`Firefox add-on at ${directory}`, { timeout: 300_000 }, async t => {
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
      const resolvedOrigin = await getExtensionOrigin(browser, installed.id, extension.uuid);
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
          await waitForCondition(options, async () =>
            (await window.browser.userScripts.getScripts()).length > 0);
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
          checkGallerySelection(t, page, fixtures.origin, releaseRefresh, Boolean(explicitExt) && !isM1fExit));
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
      await waitForCondition(options, value =>
        document.querySelector('#hz_capWH').defChecked === value &&
          !document.querySelector('#save_button').classList.contains('alert'),
      { polling: 100 }, newValue);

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

    await t.test('D02 & F20: invalid/nameless-with-content sieve aborts save, blank row skips cleanly', baimFeatureOptions, async () => {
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

        // F20 (SPEC §7.4.1): an untouched completely blank new row is dropped on Save without error.
        await options.click('#sieve_sec [data-action="new-rule"]');
        await options.click('#save_button');
        await delay(250);
        const blankRowErr = await options.evaluate(() => {
          const err = document.querySelector('#options_error[role="alert"]');
          return Boolean(err && getComputedStyle(err).display !== 'none' && err.textContent.trim().length > 0);
        });
        assert.equal(blankRowErr, false,
          'F20: Saving an untouched completely blank new sieve row must not show an error.');
        const afterBlankSieve = await options.evaluate(async () => {
          const { sieve } = await window.browser.storage.local.get('sieve');
          const parsed = typeof sieve === 'string' ? JSON.parse(sieve) : sieve;
          return { count: Object.keys(parsed || {}).length, hasE2e: Boolean(parsed?._BAIM_E2E) };
        });
        assert.equal(afterBlankSieve.count, beforeSieve.count,
          'F20: Untouched blank row must be dropped without changing rule count.');

        // D02 + F20: a nameless row with non-empty content must block Save with alert.
        await options.click('#sieve_sec [data-action="new-rule"]');
        await options.evaluate(() => {
          const row = document.querySelector('#sieve_container > div');
          const editBtn = row?.querySelector('[data-action="edit"]') || row?.querySelector('span');
          editBtn?.click();
          const noteOrInput = row?.querySelector('textarea, input[type="text"]');
          if (noteOrInput) {
            noteOrInput.value = 'nameless content';
            noteOrInput.dispatchEvent(new Event('input', { bubbles: true }));
            noteOrInput.dispatchEvent(new Event('change', { bubbles: true }));
          }
        });
        await options.click('#save_button');
        await waitForCondition(options, () => {
          const err = document.querySelector('#options_error[role="alert"]');
          return Boolean(err && getComputedStyle(err).display !== 'none' && err.textContent.trim().length > 0);
        });
        const afterNamelessSieve = await options.evaluate(async () => {
          const { sieve } = await window.browser.storage.local.get('sieve');
          const parsed = typeof sieve === 'string' ? JSON.parse(sieve) : sieve;
          return { isNull: parsed === null, count: Object.keys(parsed || {}).length, hasE2e: Boolean(parsed?._BAIM_E2E) };
        });
        assert.equal(afterNamelessSieve.isNull, false, 'D02/F20: Nameless row with content must not overwrite sieve with null.');
        assert.equal(afterNamelessSieve.count, beforeSieve.count, 'D02/F20: Stored sieve rule count must stay unchanged.');

        // D02: duplicate rule name (_BAIM_E2E) must block Save with alert and preserve stored sieve.
        await options.evaluate(() => {
          const nameEl = document.querySelector("#sieve_container > div > [data-action='rule']");
          if (nameEl) {
            nameEl.textContent = '_BAIM_E2E';
            nameEl.dispatchEvent(new Event('input', { bubbles: true }));
          }
        });
        await waitForCondition(options, () =>
          document.querySelector('#save_button')?.classList.contains('alert'));
        await options.click('#save_button');

        await waitForCondition(options, () => {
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

    await t.test('D04: second hover works for regex, sync JS, and skip_resolve async res rules', baimFeatureOptions, async () => {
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
      await waitForImage(page, fixtures.origin, firstImage,
        `D04: Second hover on skip_resolve rule should show ${firstImage.path}`);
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

    await t.test('D11: grant !:x.test/ blocks x.test without blocking yx.test', baimFeatureOptions, async () => {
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
        await waitForImage(page, 'http://yx.test', largeImage,
          'D11: Grant !:x.test/ must NOT block http://yx.test/');
      } finally {
        await setGrantsInOptions(browser, optionsUrl, '');
      }
    });

    await t.test('K7: per-site toolbar toggle disables x.test persistently without affecting yx.test', baimFeatureOptions, async st => {
      if (!(await hasChromeScope(browser))) {
        st.skip('Firefox BiDi lacks moz:scope: chrome required to click browser toolbar UI');
        return;
      }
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

    await t.test('K1: hovering a CSS background-image element shows its full-size image', featureOptions, async () => {
      await openFixture(page, `${fixtures.origin}/w1-media.html`);
      await page.hover('#css-bg');
      const state = await waitForImage(page, fixtures.origin, largeImage,
        'K1: Hovering the CSS background element should display the 640×360 image');
      assert(state.image.renderedWidth > 96, 'K1: Popup should enlarge the CSS background image.');
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after CSS background hover', state => !state.visible);
    });

    await t.test('Strict CSP: direct image and JS sieve rule work under default-src none', baimFeatureOptions, async () => {
      await openFixture(page, `${fixtures.origin}/strict-csp.html`);
      await page.hover('#thumbnail');
      await waitForImage(page, fixtures.origin, largeImage,
        'Strict CSP: Hovering a direct image link should show the popup');
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after direct strict-CSP hover', state => !state.visible);

      await page.hover('#csp-sieve');
      await waitForImage(page, fixtures.origin, largeImage,
        'Strict CSP: JS sieve rule should execute cleanly under script-src/connect-src/worker-src none');
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after JS sieve strict-CSP hover', state => !state.visible);
    });

    await t.test('K4 & D26: full zoom rotates 4x counter-clockwise back to 0 and outside click closes without navigating', baimFeatureOptions, async () => {
      await openFixture(page, `${fixtures.origin}/w1-media.html`);
      await page.hover('#thumbnail');
      await waitForImage(page, fixtures.origin, largeImage, 'K4: Popup should open before entering Full Zoom');

      await page.keyboard.press('Enter');
      await delay(150);

      for (const expected of ['270', '180', '90', '0']) {
        await page.keyboard.press('e');
        await waitForPopup(page, `D26: Pressing E should normalize data-rotate to "${expected}"`,
          state => state.visible && state.popupRotate === expected);
      }

      const clickTarget = await page.evaluate(() => {
        const link = document.querySelector('#under-link').getBoundingClientRect();
        return { x: link.left + link.width / 2, y: link.top + link.height / 2 };
      });
      const beforeClick = await page.evaluate(inspectPopup);
      const insidePopup = clickTarget.x >= beforeClick.popupRect.left &&
        clickTarget.x <= beforeClick.popupRect.right &&
        clickTarget.y >= beforeClick.popupRect.top &&
        clickTarget.y <= beforeClick.popupRect.bottom;
      assert.equal(insidePopup, false,
        `K4: #under-link click target ${JSON.stringify(clickTarget)} must lie outside FZ popup ${JSON.stringify(beforeClick.popupRect)}.`);

      await page.mouse.click(clickTarget.x, clickTarget.y);
      await waitForPopup(page, 'K4: Clicking outside FZ should close the popup', state => !state.visible);
      await delay(300);
      assert((await getPageUrl(page)).endsWith('/w1-media.html'),
        `K4: Clicking outside FZ must not follow the link under the cursor (now at ${await getPageUrl(page)}).`);
    });

    await t.test('P1: hz.maxW clamps hover popup width while Full Zoom ignores the clamp', baimFeatureOptions, async () => {
      const prev = await saveOptionsFields(browser, optionsUrl, { hz_maxW: 200 });
      try {
        await openFixture(page, `${fixtures.origin}/w1-media.html`);
        await page.hover('#thumbnail');
        const hoverState = await waitForImage(page, fixtures.origin, largeImage,
          'P1: Hovering thumbnail with hz.maxW=200 should show image');
        assert(hoverState.image.renderedWidth <= 200.5,
          `P1: Hover popup width should be clamped to <= 200 px, got ${hoverState.image.renderedWidth}`);

        await page.keyboard.press('Enter');
        const fzState = await waitForPopup(page, 'P1: Full Zoom should ignore hz.maxW and render wider than 200 px',
          state => state.visible && state.image?.visible && state.image.renderedWidth > 220);
        assert(fzState.image.renderedWidth > 220,
          `P1: FZ popup width should exceed 200 px clamp, got ${fzState.image.renderedWidth}`);

        await page.keyboard.press('Escape');
        await waitForPopup(page, 'Popup should hide after P1 check', state => !state.visible);
      } finally {
        await saveOptionsFields(browser, optionsUrl, prev);
      }
    });

    await t.test('P2: hz.backdrop dims behind popup at 0.5 opacity without mutating custom box-shadow', baimFeatureOptions, async () => {
      const prev = await saveOptionsFields(browser, optionsUrl, {
        hz_backdrop: 50,
        hz_customCss: '#imagus-popup { box-shadow: 0 0 12px rgb(255, 0, 0); }',
      });
      try {
        await openFixture(page, `${fixtures.origin}/w1-media.html`);
        await page.hover('#thumbnail');
        await waitForImage(page, fixtures.origin, largeImage, 'P2: Hovering thumbnail should display image with backdrop');
        const state = await waitForPopup(page, 'P2: Backdrop element should appear at opacity 0.5',
          s => s.visible && s.backdrop?.visible && Math.abs(s.backdrop.opacity - 0.5) < 0.02);
        const viewport = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
        assert(state.backdrop.width >= viewport.w - 1 && state.backdrop.height >= viewport.h - 1,
          `P2: Backdrop should cover viewport ${JSON.stringify(viewport)}, got ${JSON.stringify(state.backdrop)}`);
        assert(state.backdrop.zIndex < state.popupZIndex,
          `P2: Backdrop z-index (${state.backdrop.zIndex}) must sit behind popup (${state.popupZIndex}).`);
        assert(state.popupBoxShadow.includes('rgb(255, 0, 0)'),
          `P2: Custom hz.customCss box-shadow must stay unchanged, got ${JSON.stringify(state.popupBoxShadow)}`);

        await page.hover('#outside');
        await waitForPopup(page, 'P2: Popup and backdrop should hide on mouse-out',
          s => !s.visible && !s.backdrop?.visible);
      } finally {
        await saveOptionsFields(browser, optionsUrl, prev);
      }
    });

    await t.test('P10: hz.pixelated applies image-rendering pixelated only above 100% zoom', baimFeatureOptions, async () => {
      const prev = await saveOptionsFields(browser, optionsUrl, { hz_pixelated: true });
      try {
        await openFixture(page, `${fixtures.origin}/w1-media.html`);
        await page.hover('#thumbnail');
        const hoverState = await waitForImage(page, fixtures.origin, largeImage,
          'P10: Hovering thumbnail should show image at <= 100%');
        assert(hoverState.image.renderedWidth <= hoverState.image.width + 1,
          `P10: Hover image should start at <= 100% width, got ${hoverState.image.renderedWidth} vs ${hoverState.image.width}`);
        assert.notEqual(hoverState.image.imageRendering, 'pixelated',
          'P10: image-rendering must NOT be pixelated at <= 100% scale.');

        await page.keyboard.press('Enter');
        await delay(150);
        // Zoom above 100% (naturalWidth = 640).
        for (let i = 0; i < 4; i++) {
          const cur = await page.evaluate(inspectPopup);
          if (cur.image?.renderedWidth > cur.image?.width + 20) break;
          await page.keyboard.press('+');
          await delay(100);
        }
        const zoomedIn = await waitForPopup(page, 'P10: Zoomed-in image (>100%) should have image-rendering: pixelated',
          s => s.visible && s.image?.visible && s.image.renderedWidth > s.image.width + 1 &&
            s.image.imageRendering === 'pixelated');
        assert.equal(zoomedIn.image.imageRendering, 'pixelated');

        // Zoom back down to <= 100% and verify pixelated is cleared.
        for (let i = 0; i < 8; i++) {
          const cur = await page.evaluate(inspectPopup);
          if (cur.image?.renderedWidth <= cur.image?.width) break;
          await page.keyboard.press('-');
          await delay(100);
        }
        await waitForPopup(page, 'P10: Zooming back to <= 100% should clear image-rendering: pixelated',
          s => s.visible && s.image?.visible && s.image.renderedWidth <= s.image.width + 1 &&
            s.image.imageRendering !== 'pixelated');

        await page.keyboard.press('Escape');
        await waitForPopup(page, 'Popup should hide after P10 check', state => !state.visible);
      } finally {
        await saveOptionsFields(browser, optionsUrl, prev);
      }
    });

    await t.test('K5, D29 & D30: copy URL and cross-origin no-CORS copy image write clipboard and show toast', baimFeatureOptions, async () => {
      await openFixture(page, `${fixtures.origin}/w1-media.html`);

      // Copy URL (K5 & D29) on non-secure HTTP page.
      await clearClipboard(browser, optionsUrl);
      await page.bringToFront();
      await page.hover('#thumbnail');
      await waitForImage(page, fixtures.origin, largeImage, 'K5: Popup should open before copying URL');
      await page.keyboard.down('Control');
      await page.keyboard.press('c');
      await page.keyboard.up('Control');
      await waitForPopup(page, 'K5: Successful URL copy should display a toast',
        s => Boolean(s.toast && s.toast.length > 0));
      const urlClip = await waitForClipboard(browser, 'K5 & D29: Clipboard should hold the exact image URL',
        c => c.text === `${fixtures.origin}/large.png`, timeout, optionsUrl);
      assert.equal(urlClip.text, `${fixtures.origin}/large.png`);

      await page.bringToFront();
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide before cross-origin copy image', s => !s.visible);

      // Copy Image of a cross-origin fixture without CORS headers (K5 & D30).
      await clearClipboard(browser, optionsUrl);
      await page.bringToFront();
      await page.hover('#nocors-thumb');
      await waitForImage(page, 'http://nocors.test', largeImage,
        'D30: Hovering cross-origin no-CORS thumbnail should display image');
      await page.keyboard.press('i');
      await waitForPopup(page, 'K5 & D30: Successful cross-origin image copy should display a toast',
        s => Boolean(s.toast && s.toast.length > 0));
      if (await hasChromeScope(browser)) {
        const imgClip = await waitForClipboard(browser,
          'D30: Clipboard should receive PNG bytes for a cross-origin image without CORS headers',
          c => c.pngMagic && c.pngBytes > 100, timeout, optionsUrl);
        assert(imgClip.pngMagic && imgClip.pngBytes > 100);
      }

      await page.bringToFront();
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after K5/D30 check', s => !s.visible);
    });

    await t.test('N12 & D24: 200 mousemove events over FZ image cause <= 10 documentElement.style writes and preserve cursor', baimFeatureOptions, async () => {
      await openFixture(page, `${fixtures.origin}/w1-media.html`);
      await page.evaluate(() => { document.documentElement.style.cursor = 'crosshair'; });
      await page.hover('#thumbnail');
      await waitForImage(page, fixtures.origin, largeImage, 'N12: Popup should open before entering Full Zoom');
      await page.keyboard.press('Enter');
      await delay(150);

      const box = (await page.evaluate(inspectPopup)).popupRect;
      const cx = box.left + box.width / 2;
      const cy = box.top + box.height / 2;
      const dx = Math.min(120, box.width / 4);
      const dy = Math.min(80, box.height / 4);
      await page.mouse.move(cx - dx, cy - dy);
      await delay(100);

      const handle = await page.evaluateHandle(() => {
        let writes = 0;
        const observer = new MutationObserver(records => { writes += records.length; });
        observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
        return { observer, getWrites: () => writes };
      });
      let writes;
      try {
        await page.mouse.move(cx + dx, cy - dy, { steps: 50 });
        await page.mouse.move(cx + dx, cy + dy, { steps: 50 });
        await page.mouse.move(cx - dx, cy + dy, { steps: 50 });
        await page.mouse.move(cx - dx, cy - dy, { steps: 50 });
        await delay(100);
        writes = await handle.evaluate(h => h.getWrites());
      } finally {
        await handle.evaluate(h => h.observer.disconnect());
        await handle.dispose();
      }
      assert(writes <= 10,
        `N12 & D24: 200 mousemove events over FZ image caused ${writes} documentElement.style writes (expected <= 10).`);

      await page.keyboard.press('Escape');
      await waitForPopup(page, 'Popup should hide after N12 check', s => !s.visible);
      const restoredCursor = await page.evaluate(() => document.documentElement.style.cursor);
      assert.equal(restoredCursor, 'crosshair',
        'N12 & D24: Exiting Full Zoom must restore the page inline cursor instead of clearing it.');
    });

    await t.test('K9 & D34: same-origin and cross-origin iframes position popup in top frame within +-2 px', baimFeatureOptions, async () => {
      await page.bringToFront();
      const response = await page.goto(`${fixtures.origin}/iframes.html`);
      assert.equal(response?.status(), 200, 'Firefox must load /iframes.html.');
      await waitForCondition(page, () => document.querySelectorAll('iframe').length === 2);
      await delay(300);

      // Hover directly inside #same-frame WITHOUT prior top-frame mousemove (D34, default minPopupDistance).
      // #same-frame is at (40,40), #frame-thumb is at (20,20,64,48) -> top-frame center (92,84).
      await page.mouse.move(92, 84);
      const sameRect = (await waitForImage(page, fixtures.origin, largeImage,
        'K9 & D34: Direct hover inside same-origin iframe must show popup in top frame')).popupRect;

      // Switch directly across the open popup to overlapping cross-origin #cross-frame (F29/F33).
      // #cross-frame is at (320,120), #frame-thumb is at (20,20,64,48) -> top-frame center (372,164).
      await page.mouse.move(372, 164);
      const crossRect = (await waitForImage(page, 'http://frame.test', largeImage,
        'K9 & D34: Switching directly to overlapping cross-origin iframe must show popup in top frame')).popupRect;

      // Switch back cross-origin -> same-origin directly.
      await page.mouse.move(92, 84);
      await waitForImage(page, fixtures.origin, largeImage,
        'K9 & D34: Switching back from cross-origin to same-origin iframe must show popup in top frame');

      // F34: moving off the thumbnail onto blank same-frame background (50,170) or blank top-page
      // background (20,300) must hide the iframe-sourced popup, and re-hovering must reopen it.
      await page.mouse.move(50, 170, { steps: 5 });
      await waitForPopup(page, 'F34: Moving onto blank same-frame background must hide iframe popup', s => !s.visible);
      await page.mouse.move(92, 84);
      await waitForImage(page, fixtures.origin, largeImage,
        'F34: Hovering iframe thumbnail again after same-frame hide must reopen popup');
      await page.mouse.move(20, 300, { steps: 5 });
      await waitForPopup(page, 'F34: Moving onto blank top-page background must hide iframe popup', s => !s.visible);
      await page.mouse.move(92, 84);
      await waitForImage(page, fixtures.origin, largeImage,
        'F34: Hovering iframe thumbnail again after top-page hide must reopen popup');

      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after iframe hovers', s => !s.visible);

      // Replace iframes with top-frame reference thumbnails at the exact same viewport rects (default prefs).
      await page.evaluate(() => {
        for (const frame of document.querySelectorAll('iframe')) frame.remove();
        for (const [id, left, top] of [['ref-same', 60, 60], ['ref-cross', 340, 140]]) {
          const a = document.createElement('a');
          a.href = '/large.png';
          a.style.cssText = `position:fixed;left:${left}px;top:${top}px;display:block;`;
          const img = document.createElement('img');
          img.id = id;
          img.src = '/thumb.png';
          img.width = 64;
          img.height = 48;
          img.style.display = 'block';
          a.append(img);
          document.body.append(a);
        }
      });

      await page.mouse.move(92, 84);
      const refSameRect = (await waitForImage(page, fixtures.origin, largeImage,
        'K9 reference top-frame hover at (92,84) should show image')).popupRect;
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide between K9 reference checks', s => !s.visible);

      await page.mouse.move(372, 164);
      const refCrossRect = (await waitForImage(page, fixtures.origin, largeImage,
        'K9 reference top-frame hover at (372,164) should show image')).popupRect;
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after K9 reference checks', s => !s.visible);

      const deltas = {
        same: {
          dx: Math.abs(sameRect.left - refSameRect.left),
          dy: Math.abs(sameRect.top - refSameRect.top),
          dw: Math.abs(sameRect.width - refSameRect.width),
          dh: Math.abs(sameRect.height - refSameRect.height),
        },
        cross: {
          dx: Math.abs(crossRect.left - refCrossRect.left),
          dy: Math.abs(crossRect.top - refCrossRect.top),
          dw: Math.abs(crossRect.width - refCrossRect.width),
          dh: Math.abs(crossRect.height - refCrossRect.height),
        },
      };
      const maxDelta = Math.max(
        deltas.same.dx, deltas.same.dy, deltas.same.dw, deltas.same.dh,
        deltas.cross.dx, deltas.cross.dy, deltas.cross.dw, deltas.cross.dh,
      );
      assert(maxDelta <= 2,
        `K9 & D34: Iframe popup boxes must match top-frame reference within +-2 px under default prefs. Deltas: ${JSON.stringify(deltas)}, same=${JSON.stringify(sameRect)}, refSame=${JSON.stringify(refSameRect)}, cross=${JSON.stringify(crossRect)}, refCross=${JSON.stringify(refCrossRect)}`);
    });

    await t.test('N10: ui.theme switches options body color-scheme and popup chrome theme', baimFeatureOptions, async () => {
      const prev = await saveOptionsFields(browser, optionsUrl, { ui_theme: 'dark' });
      try {
        // Dark theme in options and popup chrome.
        const darkOptions = await openOptions(browser, optionsUrl);
        try {
          const darkScheme = await darkOptions.evaluate(() => getComputedStyle(document.body).colorScheme);
          assert(darkScheme.includes('dark'),
            `N10: Options body should have color-scheme: dark, got ${JSON.stringify(darkScheme)}`);
        } finally {
          await darkOptions.close();
        }
        await openFixture(page, `${fixtures.origin}/w1-media.html`);
        const darkPopup = await page.evaluate(inspectPopup);
        assert.equal(darkPopup.hostTheme, 'dark', 'N10: Popup shadow host should reflect data-theme="dark".');

        // Light theme in options and popup chrome.
        await saveOptionsFields(browser, optionsUrl, { ui_theme: 'light' });
        const lightOptions = await openOptions(browser, optionsUrl);
        try {
          const lightScheme = await lightOptions.evaluate(() => getComputedStyle(document.body).colorScheme);
          assert(lightScheme.includes('light'),
            `N10: Options body should have color-scheme: light, got ${JSON.stringify(lightScheme)}`);
        } finally {
          await lightOptions.close();
        }
        await waitForPopup(page, 'N10: Live prefs_changed should update popup data-theme to light',
          s => s.hostTheme === 'light');

        // System theme follows prefers-color-scheme.
        await saveOptionsFields(browser, optionsUrl, { ui_theme: 'system' });
        const sysOptions = await openOptions(browser, optionsUrl);
        try {
          const sysInfo = await sysOptions.evaluate(() => ({
            prefersDark: window.matchMedia('(prefers-color-scheme: dark)').matches,
            colorScheme: getComputedStyle(document.body).colorScheme,
          }));
          const expected = sysInfo.prefersDark ? 'dark' : 'light';
          assert(sysInfo.colorScheme.includes(expected),
            `N10: System theme should follow prefers-color-scheme (${expected}), got ${JSON.stringify(sysInfo)}`);
        } finally {
          await sysOptions.close();
        }
        await waitForPopup(page, 'N10: Live prefs_changed should update popup data-theme to system',
          s => s.hostTheme === 'system');
      } finally {
        await saveOptionsFields(browser, optionsUrl, prev);
      }
    });

    await t.test('N2 & D32: export (with/without sieve), factory reset, import BAIM v1 and Reborn migration notes', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['hz', 'keys', 'tls', 'grants', 'sieve', 'sieveBase', 'sieveBackup', 'sieveMeta', 'saveRules']);
      await saveOptionsFields(browser, optionsUrl, { hz_maxW: 333 });
      await setGrantsInOptions(browser, optionsUrl, '!:n2-export.invalid/');

      let exportedNoSieve;
      let exportedWithSieve;
      const options = await openOptions(browser, optionsUrl);
      // Firefox BiDi rejects browsingContext.handleUserPrompt in privileged moz-extension:// tabs,
      // so confirm() is stubbed locally for the factory-reset prompt and restored in finally.
      await options.evaluate(() => {
        window.__baimOrigConfirm = window.confirm;
        window.confirm = () => true;
      });
      try {
        // Export without sieve (default) and with sieve (full seeded backup).
        await options.click('#menu_button');
        await options.click('[data-action="prefs-export"]');
        await options.waitForSelector('#exporter #exprt_text', { visible: true });

        const includeSieveDefault = await options.$eval('#export_include_sieve', el => el.checked);
        assert.equal(includeSieveDefault, false, 'N2: Export must exclude sieve by default.');
        exportedNoSieve = await options.$eval('#exprt_text', el => el.value);
        const parsedNoSieve = JSON.parse(exportedNoSieve);
        assert.equal(parsedNoSieve.hz?.maxW, 333, 'N2: Exported JSON should include modified hz.maxW.');
        assert.equal(parsedNoSieve.sieve, undefined, 'N2: Export without sieve checkbox must omit sieve.');
        assert(JSON.stringify(parsedNoSieve.grants).includes('n2-export.invalid/'),
          'N2: Exported JSON should include modified grants.');

        await options.evaluate(() => document.querySelector('#export_include_sieve').click());
        await waitForCondition(options, () =>
          document.querySelector('#exprt_text')?.value.includes('_BAIM_E2E'));
        exportedWithSieve = await options.$eval('#exprt_text', el => el.value);
        assert(JSON.parse(exportedWithSieve).sieve?._BAIM_E2E,
          'N2: Export with sieve ticked must include _BAIM_E2E.');
        await options.click('#exprt_close');

        // Factory reset (D32: awaited before UI refresh).
        await options.click('#menu_button');
        await options.click('[data-action="prefs-reset"]');
        await waitForCondition(options, () =>
          document.querySelector('#hz_maxW')?.value === '0' &&
          !document.querySelector('textarea[name="grants_"]')?.value.includes('n2-export.invalid/'));

        // Import BAIM v1 JSON without sieve -> restores hz & grants.
        await options.click('#menu_button');
        await options.click('[data-action="prefs-import"]');
        await options.waitForSelector('#importer textarea', { visible: true });
        await options.evaluate(json => {
          const area = document.querySelector('#importer textarea');
          area.value = json;
          area.dispatchEvent(new Event('input', { bubbles: true }));
        }, exportedNoSieve);
        await options.click('#imprt_text');
        await waitForCondition(options, () =>
          document.querySelector('#hz_maxW')?.value === '333' &&
          document.querySelector('textarea[name="grants_"]')?.value.includes('n2-export.invalid/'));

        // Import Reborn export JSON -> migrates and shows notes in #options_notice.
        const rebornPayload = JSON.stringify({
          hz: { capWH: false, toolbarButtons: 'XSOCGIRP' },
          tls: { autoUpdateSieve: false },
          sieveRepository: 'https://example.invalid/reborn-sieve.txt',
          grants: [{ op: '!', url: 'reborn-import.invalid/' }],
        });
        await options.click('#menu_button');
        await options.click('[data-action="prefs-import"]');
        await options.waitForSelector('#importer textarea', { visible: true });
        await options.evaluate(json => {
          const area = document.querySelector('#importer textarea');
          area.value = json;
          area.dispatchEvent(new Event('input', { bubbles: true }));
        }, rebornPayload);
        await options.click('#imprt_text');
        await waitForCondition(options, () => {
          const notice = document.querySelector('#options_notice');
          return Boolean(notice && getComputedStyle(notice).display !== 'none' && notice.textContent.trim().length > 0);
        });
        const afterReborn = await options.evaluate(() => ({
          capWH: document.querySelector('#hz_capWH')?.checked,
          toolbarButtons: document.querySelector('#hz_toolbarButtons')?.value,
          expectedToolbar: window.BAIM?.lib?.schema?.defaults?.().hz?.toolbarButtons ?? '',
          grants: document.querySelector('textarea[name="grants_"]')?.value,
          notice: document.querySelector('#options_notice')?.textContent.trim(),
        }));
        assert.equal(afterReborn.capWH, false, 'N2: Reborn import should migrate hz.capWH.');
        assert.equal(
          afterReborn.toolbarButtons,
          'X+-FHVLR?UKSOCTIG#BPZ',
          `N2/B8/F67: Reborn import toolbarButtons must normalize to canonical X+-FHVLR?UKSOCTIG#BPZ, got ${JSON.stringify(afterReborn.toolbarButtons)}`,
        );
        assert.equal(afterReborn.toolbarButtons, afterReborn.expectedToolbar, 'N2: Reborn import should normalize toolbarButtons.');
        assert(afterReborn.grants.includes('reborn-import.invalid/'), 'N2: Reborn import should restore grants.');
        assert(afterReborn.notice.length > 0, 'N2: Reborn import must display migration notes.');

        // F32: import textarea must reject http(s) URLs with an error and make zero network requests.
        fixtures.clearRequests();
        await options.click('#menu_button');
        await options.click('[data-action="prefs-import"]');
        await options.waitForSelector('#importer textarea', { visible: true });
        await options.evaluate(url => {
          const area = document.querySelector('#importer textarea');
          area.value = url;
          area.dispatchEvent(new Event('input', { bubbles: true }));
        }, `${fixtures.origin}/sieve-feed.json`);
        await options.click('#imprt_text');
        await waitForCondition(options, () => {
          const err = document.querySelector('#options_error[role="alert"]');
          return Boolean(err && getComputedStyle(err).display !== 'none' && err.textContent.trim().length > 0);
        });
        await delay(200);
        assert.equal(
          fixtures.requests.filter(r => r.pathname === '/sieve-feed.json').length,
          0,
          'F32: Pasting an http(s) URL into the options importer must never fetch it.',
        );
      } finally {
        await options.evaluate(() => {
          if (window.__baimOrigConfirm) {
            window.confirm = window.__baimOrigConfirm;
            delete window.__baimOrigConfirm;
          }
        }).catch(() => {});
        await options.close();
        // Restore clean pre-test prefs and all _BAIM_E2E* fixture sieve rules unconditionally.
        await patchPrefs(browser, optionsUrl, {
          hz: prev.hz,
          keys: prev.keys,
          tls: prev.tls,
          grants: prev.grants ?? [],
          sieve: prev.sieve,
          sieveBase: prev.sieveBase,
          sieveBackup: prev.sieveBackup ?? null,
          sieveMeta: prev.sieveMeta,
          saveRules: prev.saveRules ?? [],
        });
      }
    });

    await t.test('P3: hz.zoomStep=25 scales FZ width by x1.25 on + and /1.25 on -', baimFeatureOptions, async () => {
      await openFixture(page, `${fixtures.origin}/w2-features.html`);
      await page.hover('#thumbnail');
      await waitForImage(page, fixtures.origin, largeImage, 'P3: Popup should open before entering FZ');
      await page.keyboard.press('Enter');
      await delay(150);

      const w0 = (await page.evaluate(inspectPopup)).image.renderedWidth;
      await page.keyboard.press('+');
      const zoomedIn = await waitForPopup(page,
        `P3: Pressing + should settle FZ width from ${w0} to ~${(w0 * 1.25).toFixed(1)}`,
        s => s.visible && s.image && Math.abs(s.image.renderedWidth - w0 * 1.25) <= 3);
      const w1 = zoomedIn.image.renderedWidth;

      await page.keyboard.press('-');
      const zoomedOut = await waitForPopup(page,
        `P3: Pressing - should settle FZ width from ${w1} to ~${(w1 / 1.25).toFixed(1)}`,
        s => s.visible && s.image && Math.abs(s.image.renderedWidth - w1 / 1.25) <= 3);
      assert(Math.abs(zoomedOut.image.renderedWidth - w1 / 1.25) <= 3);

      await page.keyboard.press('Escape');
      await waitForPopup(page, 'Popup should hide after P3 check', s => !s.visible);
    });

    await t.test('K6, D12, N5 & P8: Ctrl+S downloads with saveRules folder, Referer, MIME ext, and standalone image', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['hz', 'saveRules']);
      await patchPrefs(browser, optionsUrl, {
        saveRules: [{ host: '127.0.0.1', dir: 'baim/{page_host}' }],
        hz: { ...prev.hz, saveFilename: '{name}.{ext}' },
      });
      try {
        await openFixture(page, `${fixtures.origin}/w2-features.html`);

        // N5 + K6 + Referer: save linked /large.png into baim/127.0.0.1/large.png.
        fixtures.clearRequests();
        await page.hover('#thumbnail');
        await waitForImage(page, fixtures.origin, largeImage, 'N5: Popup should open before Ctrl+S');
        await page.keyboard.down('Control');
        await page.keyboard.press('s');
        await page.keyboard.up('Control');
        const dlMain = await waitForDownload(browser, optionsUrl,
          'N5 & K6: Ctrl+S should save /large.png into baim/127.0.0.1/',
          d => d.state === 'complete' && d.url === `${fixtures.origin}/large.png` &&
            d.filename.replaceAll('\\', '/').includes('/baim/127.0.0.1/'));
        assert(existsSync(dlMain.filename), `N5: Downloaded file should exist at ${dlMain.filename}`);
        assert(
          fixtures.requests.some(r => r.pathname === '/large.png' && r.referer === `${fixtures.origin}/w2-features.html`),
          `N5: Download request for /large.png should include Referer header. Requests: ${JSON.stringify(fixtures.requests)}`,
        );
        await page.bringToFront();
        await page.hover('#outside');
        await waitForPopup(page, 'Popup should hide after N5 main download', s => !s.visible);

        // P8 + N5: URL without extension served as image/png gets .png appended.
        await page.hover('#noext-img');
        await waitForPopup(page, 'P8: Hovering /noext-image should display 640x360 PNG',
          s => showsImage(s, `${fixtures.origin}/noext-image`, largeImage));
        await page.keyboard.down('Control');
        await page.keyboard.press('s');
        await page.keyboard.up('Control');
        const dlNoExt = await waitForDownload(browser, optionsUrl,
          'P8: Ctrl+S on extensionless image/png should save with .png extension in baim/127.0.0.1/',
          d => d.state === 'complete' && d.url === `${fixtures.origin}/noext-image` &&
            d.filename.replaceAll('\\', '/').endsWith('.png') &&
            d.filename.replaceAll('\\', '/').includes('/baim/127.0.0.1/'));
        assert(existsSync(dlNoExt.filename), `P8: Downloaded file should exist at ${dlNoExt.filename}`);
        await page.bringToFront();
        await page.hover('#outside');
        await waitForPopup(page, 'Popup should hide after P8 download', s => !s.visible);

        // D12: bare <img> with no parent <a> downloads without throwing.
        await page.hover('#standalone-img');
        await waitForImage(page, fixtures.origin, largeImage, 'D12: Standalone <img> should enlarge');
        await page.keyboard.down('Control');
        await page.keyboard.press('s');
        await page.keyboard.up('Control');
        const dlStandalone = await waitForDownload(browser, optionsUrl,
          'D12: Ctrl+S on standalone image without parent link should complete cleanly',
          d => d.state === 'complete' && d.id !== dlMain.id && d.url === `${fixtures.origin}/large.png`);
        assert(existsSync(dlStandalone.filename), `D12: Downloaded file should exist at ${dlStandalone.filename}`);
        await page.bringToFront();
        await page.hover('#outside');
        await waitForPopup(page, 'Popup should hide after D12 download', s => !s.visible);
      } finally {
        await patchPrefs(browser, optionsUrl, {
          saveRules: prev.saveRules ?? [],
          hz: { ...prev.hz },
        });
      }
    });

    await t.test('P7 & F18: hz_history key without optional history permission shows localized toast without throwing', baimFeatureOptions, async () => {
      await openFixture(page, `${fixtures.origin}/w2-features.html`);
      await page.hover('#thumbnail');
      await waitForImage(page, fixtures.origin, largeImage, 'P7/F18: Popup should open before pressing H');
      await page.keyboard.press('h');
      const toasted = await waitForPopup(page,
        'P7 & F18: Pressing H without history permission should display a localized toast',
        s => Boolean(s.toast && s.toast.length > 0));
      assert(toasted.toast.length > 0);
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after P7/F18 check', s => !s.visible);
    });

    await t.test('N3: rebinding flipH to Shift+H flips on Shift+H and old key Q no longer acts', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['keys']);
      await patchPrefs(browser, optionsUrl, { keys: { ...prev.keys, flipH: 'Shift+H' } });
      try {
        await openFixture(page, `${fixtures.origin}/w2-features.html`);
        await page.hover('#thumbnail');
        await waitForImage(page, fixtures.origin, largeImage, 'N3: Popup should open before FZ');
        await page.keyboard.press('Enter');
        await delay(150);

        const isFlipped = s => {
          const t1 = s.popupTransform || '';
          const t2 = s.imageTransform || s.image?.transform || '';
          return /matrix\(-\d|scaleX\(-1\)/.test(t1) || /matrix\(-\d|scaleX\(-1\)/.test(t2);
        };

        // Press old binding Q -> must NOT flip.
        await page.keyboard.press('q');
        await delay(150);
        const afterOld = await page.evaluate(inspectPopup);
        assert.equal(isFlipped(afterOld), false,
          `N3: Old key Q must no longer trigger flipH after rebinding to Shift+H. State: ${JSON.stringify(afterOld)}`);

        // Press new binding Shift+H -> MUST flip.
        await page.keyboard.down('Shift');
        await page.keyboard.press('H');
        await page.keyboard.up('Shift');
        await waitForPopup(page, 'N3: Pressing Shift+H should trigger flipH',
          s => s.visible && isFlipped(s));

        await page.keyboard.press('Escape');
        await waitForPopup(page, 'Popup should hide after N3 check', s => !s.visible);
      } finally {
        await patchPrefs(browser, optionsUrl, { keys: prev.keys });
      }
    });

    await t.test('N4: toolbar buttons have localized title/aria-label and info panel shows 640 x 360 and image/png', baimFeatureOptions, async () => {
      await openFixture(page, `${fixtures.origin}/w2-features.html`);
      await page.hover('#thumbnail');
      await waitForImage(page, fixtures.origin, largeImage, 'N4: Popup should open before FZ');
      await page.keyboard.press('Enter');
      await delay(200);

      const fz = await page.evaluate(inspectPopup);
      assert(fz.toolbarButtons.length > 0, `N4: Expected visible toolbar buttons in FZ, got ${JSON.stringify(fz)}`);
      for (const btn of fz.toolbarButtons) {
        assert(btn.title.trim().length > 0 && btn.ariaLabel.trim().length > 0,
          `N4: Every toolbar button must have localized title and aria-label: ${JSON.stringify(btn)}`);
      }

      // Click the info toggle button and verify 640 x 360 and image/png appear.
      const infoBtn = fz.toolbarButtons.find(b => /info/i.test(`${b.action} ${b.id} ${b.title} ${b.ariaLabel}`));
      assert(infoBtn, `N4: Expected an info button in toolbar: ${JSON.stringify(fz.toolbarButtons)}`);
      // Hover the collapsed toolbar to expand it, then send a real trusted click to the info button.
      const tbarCenter = await page.evaluate(() => {
        const tbar = document.querySelector('div.imagus')?.shadowRoot?.querySelector('#imagus-toolbar');
        if (!tbar) return null;
        const r = tbar.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      assert(tbarCenter && tbarCenter.x > 0 && tbarCenter.y > 0,
        `N4: Expected visible #imagus-toolbar in FZ, got ${JSON.stringify(tbarCenter)}`);
      await page.mouse.move(tbarCenter.x, tbarCenter.y);
      await waitForCondition(page, () => {
        const root = document.querySelector('div.imagus')?.shadowRoot;
        const tbar = root?.querySelector('#imagus-toolbar');
        return Boolean(tbar && tbar.getBoundingClientRect().width > 100);
      });
      const infoBox = await page.evaluate(() => {
        const root = document.querySelector('div.imagus')?.shadowRoot;
        const buttons = Array.from(root?.querySelectorAll('#imagus-toolbar button, #imagus-toolbar [data-action], #imagus-toolbar [role="button"]') || []);
        const target = buttons.find(el => /info/i.test(`${el.dataset.action || ''} ${el.id || ''} ${el.title || ''} ${el.getAttribute('aria-label') || ''}`));
        if (!target) return null;
        const rect = target.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      });
      assert(infoBox && infoBox.x > 0 && infoBox.y > 0, `N4: Info button must have a clickable bounding box, got ${JSON.stringify(infoBox)}`);
      await page.mouse.click(infoBox.x, infoBox.y);
      const withInfo = await waitForPopup(page, 'N4: Info panel should display dimensions and image/png',
        s => s.infoVisible && /640\s*[×x]\s*360/.test(s.infoText) && /image\/png/i.test(s.infoText));
      assert(/640\s*[×x]\s*360/.test(withInfo.infoText));
      assert(/image\/png/i.test(withInfo.infoText));

      await page.keyboard.press('Escape');
      await waitForPopup(page, 'Popup should hide after N4 check', s => !s.visible);
    });

    await t.test('P4: hz.zoomInHover lets + enlarge popup in hover mode without entering Full Zoom', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['hz']);
      await patchPrefs(browser, optionsUrl, { hz: { ...prev.hz, zoomInHover: true } });
      try {
        await openFixture(page, `${fixtures.origin}/w2-features.html`);
        await page.hover('#thumbnail');
        const before = await waitForImage(page, fixtures.origin, largeImage, 'P4: Hover popup should open');
        const w0 = before.image.renderedWidth;

        await page.keyboard.press('+');
        await waitForPopup(page, 'P4: Pressing + in hover mode should enlarge the popup',
          s => s.visible && s.image?.renderedWidth > w0 + 10);
        // Moving pointer away must still hide the popup (state remained hover, not FZ).
        await page.hover('#outside');
        await waitForPopup(page, 'P4: Popup must still hide on mouse-out (hover mode, not FZ)', s => !s.visible);
      } finally {
        await patchPrefs(browser, optionsUrl, { hz: prev.hz });
      }
    });

    const { registerZoomTests } = await import('./suites/zoom.mjs');
    await registerZoomTests(t, {
      page, browser, optionsUrl, origin: fixtures.origin, testOptions: baimFeatureOptions,
      getPrefs, patchPrefs, openFixture, waitForImage, largeImage, waitForCondition, clearClipboard, waitForClipboard,
    });

    await t.test('P5: hz.fzExitTo switches between hover and close when leaving Full Zoom', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['hz']);
      try {
        await patchPrefs(browser, optionsUrl, { hz: { ...prev.hz, fzExitTo: 'hover' } });
        await openFixture(page, `${fixtures.origin}/w2-features.html`);
        await page.hover('#thumbnail');
        await waitForImage(page, fixtures.origin, largeImage, 'P5: Hover popup should open before FZ');
        await page.keyboard.press('Enter');
        await delay(150);
        await page.keyboard.press('Enter');
        await delay(200);
        const afterExitHover = await page.evaluate(inspectPopup);
        assert.equal(afterExitHover.visible, true,
          `P5: With hz.fzExitTo="hover", leaving FZ must keep popup visible. State: ${JSON.stringify(afterExitHover)}`);
        // Must now be back in hover mode, so mouse-out hides it.
        await page.hover('#outside');
        await waitForPopup(page, 'P5: After exiting FZ to hover, mouse-out should hide popup', s => !s.visible);

        // Now verify fzExitTo="close" hides immediately on second Enter.
        await patchPrefs(browser, optionsUrl, { hz: { ...prev.hz, fzExitTo: 'close' } });
        await openFixture(page, `${fixtures.origin}/w2-features.html`);
        await page.hover('#thumbnail');
        await waitForImage(page, fixtures.origin, largeImage, 'P5: Hover popup should open for close mode');
        await page.keyboard.press('Enter');
        await delay(150);
        await page.keyboard.press('Enter');
        await waitForPopup(page, 'P5: With fzExitTo="close", second Enter must hide popup', s => !s.visible);
      } finally {
        await patchPrefs(browser, optionsUrl, { hz: prev.hz });
      }
    });

    await t.test('P6: quick grant hotkey Alt+Shift+G adds host-anchored block rule once and is ignored in input', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['keys', 'grants']);
      await patchPrefs(browser, optionsUrl, {
        keys: { ...prev.keys, hz_grants: 'Alt+Shift+G' },
        grants: [],
      });
      try {
        await openFixture(page, 'http://x.test/w2-features.html');

        // Pressing inside <input> must do nothing.
        await page.click('#text-input');
        await page.keyboard.down('Alt');
        await page.keyboard.down('Shift');
        await page.keyboard.press('G');
        await page.keyboard.up('Shift');
        await page.keyboard.up('Alt');
        await delay(250);
        const afterInput = await getPrefs(browser, optionsUrl, ['grants']);
        assert.equal((afterInput.grants || []).length, 0,
          `P6: Pressing quick grant hotkey inside <input> must not add a rule, got ${JSON.stringify(afterInput.grants)}`);

        // Blur input, press Alt+Shift+G once -> adds a single host-anchored block rule for x.test.
        await page.bringToFront();
        await page.evaluate(() => document.activeElement?.blur());
        await page.hover('#outside');
        await page.keyboard.down('Alt');
        await page.keyboard.down('Shift');
        await page.keyboard.press('G');
        await page.keyboard.up('Shift');
        await page.keyboard.up('Alt');
        await delay(300);
        const afterGrant = await getPrefs(browser, optionsUrl, ['grants']);
        const xRules = (afterGrant.grants || []).filter(g => g.op === '!' && String(g.url).includes('x.test'));
        assert.equal(xRules.length, 1,
          `P6: Quick grant hotkey should add a single host-anchored block rule for x.test, got ${JSON.stringify(afterGrant.grants)}`);
        assert.equal((afterGrant.grants || []).length, 1,
          `P6: Quick grant hotkey should add only the top-frame host rule, got ${JSON.stringify(afterGrant.grants)}`);

        // Pressing Alt+Shift+G a second time toggles the block rule back off cleanly.
        await page.bringToFront();
        await page.keyboard.down('Alt');
        await page.keyboard.down('Shift');
        await page.keyboard.press('G');
        await page.keyboard.up('Shift');
        await page.keyboard.up('Alt');
        await delay(300);
        const afterToggleOff = await getPrefs(browser, optionsUrl, ['grants']);
        assert.equal((afterToggleOff.grants || []).length, 0,
          `P6: Pressing quick grant hotkey again should remove the block rule, got ${JSON.stringify(afterToggleOff.grants)}`);
      } finally {
        await patchPrefs(browser, optionsUrl, { keys: prev.keys, grants: prev.grants ?? [] });
      }
    });

    await t.test('P9: sieve date displays next to rule count and export filename matches BAIM_sieve_YYYY-MM-DD.json', baimFeatureOptions, async () => {
      await withOptions(browser, optionsUrl, async options => {
        await options.click('nav#nav_menu a[href="#sieve"]');
        await options.waitForSelector('#sieve_container > div', { visible: true });
        const dateInfo = await options.evaluate(() => {
          const el = document.querySelector('#sieve_date');
          return el ? { text: el.textContent.trim(), visible: el.getClientRects().length > 0 } : null;
        });
        assert(dateInfo && dateInfo.visible && /\d{4}-\d{2}-\d{2}/.test(dateInfo.text),
          `P9: Expected visible YYYY-MM-DD sieve date next to rule count, got ${JSON.stringify(dateInfo)}`);

        // Trigger Sieve export and verify the generated download filename matches BAIM_sieve_YYYY-MM-DD.json.
        const exportName = await options.evaluate(() => {
          let captured = '';
          const origClick = HTMLAnchorElement.prototype.click;
          HTMLAnchorElement.prototype.click = function captureClick() {
            if (this.download) captured = this.download;
          };
          try {
            const btn = document.querySelector('#sieve_sec [data-action="export"], #sieve_sec .siv_export');
            btn?.click();
          } finally {
            HTMLAnchorElement.prototype.click = origClick;
          }
          return captured;
        });
        if (exportName) {
          assert.match(exportName, /^BAIM_sieve_\d{4}-\d{2}-\d{2}\.json$/,
            `P9: Sieve export filename must match BAIM_sieve_YYYY-MM-DD.json, got ${JSON.stringify(exportName)}`);
        }
      });
    });

    await t.test('P11: hz.albumStep=2 jumps from item 1 to item 3 on 4-item album', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['hz']);
      await patchPrefs(browser, optionsUrl, { hz: { ...prev.hz, albumStep: 2 } });
      try {
        await openFixture(page, `${fixtures.origin}/w2-features.html`);
        await page.hover('#album3');
        const first = await waitForImage(page, fixtures.origin, firstImage,
          'P11: Hovering 4-item album should show first image');
        assert.equal(first.albumCount, '1 / 4');

        await page.keyboard.down('Shift');
        await page.keyboard.press('ArrowRight');
        await page.keyboard.up('Shift');
        const jumped = await waitForPopup(page,
          'P11: Pressing Shift+ArrowRight with hz.albumStep=2 should jump from 1 / 4 to 3 / 4',
          s => s.albumCount === '3 / 4' && showsImage(s, `${fixtures.origin}/large.png`, largeImage));
        assert.equal(jumped.albumCount, '3 / 4');
        await page.hover('#outside');
        await waitForPopup(page, 'Popup should hide after P11 check', s => !s.visible);
      } finally {
        await patchPrefs(browser, optionsUrl, { hz: prev.hz });
      }
    });

    await t.test('N8, D14, D21 & F31: sieveConsent=false makes zero requests; file preview, Apply, Undo, and re-preview work', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['tls', 'sieve', 'sieveBase', 'sieveBackup', 'sieveMeta']);
      try {
        // 1. With sieveConsent=false, sieve_check must make zero requests to the fixture server.
        await patchPrefs(browser, optionsUrl, {
          tls: { ...prev.tls, sieveConsent: false, sieveRepository: `${fixtures.origin}/sieve-feed.json` },
        });
        fixtures.clearRequests();
        const checkRes = await sendBg(browser, optionsUrl, { cmd: 'sieve_check' });
        assert(checkRes && (checkRes.error === 'no_consent' || checkRes.error === 'remote_disabled'),
          `N8: Expected no_consent or remote_disabled when sieveConsent=false, got ${JSON.stringify(checkRes)}`);
        assert.equal(
          fixtures.requests.filter(r => r.pathname === '/sieve-feed.json').length,
          0,
          'N8: sieve_check with sieveConsent=false must make zero requests to the fixture feed.',
        );

        // 2. Seed base/local with an updatable rule, a conflicting rule, and a non-_ custom rule (D14).
        const testBase = {
          '2026-11-01': { link: '^sieve_date$' },
          N8_UPDATED: { link: '^n8-updated\\.invalid/v1/(\\d+)$', to: 'https://n8-updated.invalid/$1.png' },
          N8_CONFLICT: { link: '^n8-conflict\\.invalid/base/(\\d+)$', to: 'https://n8-conflict.invalid/$1.png' },
        };
        const testLocal = {
          ...prev.sieve,
          N8_UPDATED: { link: '^n8-updated\\.invalid/v1/(\\d+)$', to: 'https://n8-updated.invalid/$1.png' },
          N8_CONFLICT: { link: '^n8-conflict\\.invalid/local/(\\d+)$', to: 'https://n8-conflict.invalid/$1.png' },
          N8_CUSTOM_RULE: { link: '^n8-custom\\.invalid/(\\d+)$', to: 'https://n8-custom.invalid/$1.png' },
        };
        await patchPrefs(browser, optionsUrl, { sieveBase: testBase, sieve: testLocal });

        const feedText = await (await fetch(`${fixtures.origin}/sieve-feed.json`)).text();
        const preview = await sendBg(browser, optionsUrl, { cmd: 'sieve_preview', source: 'file', text: feedText });
        assert(preview?.token, `N8: sieve_preview should return a token, got ${JSON.stringify(preview)}`);
        assert(preview.meta?.sha256?.length === 64, `N8: preview must include 64-char sha256: ${JSON.stringify(preview.meta)}`);
        const byName = new Map((preview.changes || []).map(c => [c.name, c.kind]));
        assert.equal(byName.get('N8_ADDED_PUBLIC'), 'added');
        assert.equal(byName.get('N8_UPDATED'), 'updated');
        assert.equal(byName.get('N8_CONFLICT'), 'conflict');

        // Preview must never write to storage.
        const beforeApply = await getPrefs(browser, optionsUrl, ['sieve']);
        assert.equal(beforeApply.sieve.N8_ADDED_PUBLIC, undefined, 'N8: sieve_preview must never write storage.');

        // Apply with conflict choice keeping local; custom non-_ rule (D14) must survive.
        const applied = await sendBg(browser, optionsUrl, {
          cmd: 'sieve_apply',
          token: preview.token,
          choices: { N8_CONFLICT: 'local' },
        });
        assert.equal(applied?.ok, true, `N8: sieve_apply failed: ${JSON.stringify(applied)}`);
        const afterApply = await getPrefs(browser, optionsUrl, ['sieve', 'sieveBackup']);
        assert(afterApply.sieve.N8_ADDED_PUBLIC, 'N8: Apply must add N8_ADDED_PUBLIC.');
        assert.match(afterApply.sieve.N8_UPDATED.link, /v2/, 'N8: Apply must update N8_UPDATED.');
        assert.match(afterApply.sieve.N8_CONFLICT.link, /local/, 'N8: Apply must honor local conflict choice.');
        assert(afterApply.sieve.N8_CUSTOM_RULE, 'D14: Non-_ custom user rule must survive sieve apply.');
        assert(afterApply.sieveBackup, 'N8: Apply must record sieveBackup for undo.');

        // Undo restores the exact pre-apply sieve AND sieveBase/sieveMeta (F31).
        const undone = await sendBg(browser, optionsUrl, { cmd: 'sieve_undo' });
        assert.equal(undone?.ok, true, `N8: sieve_undo failed: ${JSON.stringify(undone)}`);
        const afterUndo = await getPrefs(browser, optionsUrl, ['sieve']);
        assert.equal(afterUndo.sieve.N8_ADDED_PUBLIC, undefined, 'N8: Undo must remove newly added rule.');
        assert.match(afterUndo.sieve.N8_UPDATED.link, /v1/, 'N8: Undo must restore previous N8_UPDATED.');

        // F31: re-previewing the same feed after Undo must still classify N8_UPDATED as 'updated', not 'kept-local'.
        const rePreview = await sendBg(browser, optionsUrl, { cmd: 'sieve_preview', source: 'file', text: feedText });
        const reByName = new Map((rePreview.changes || []).map(c => [c.name, c.kind]));
        assert.equal(reByName.get('N8_UPDATED'), 'updated',
          `F31: After sieve_undo, re-previewing must still classify N8_UPDATED as updated, got ${JSON.stringify(rePreview.changes)}`);
      } finally {
        await patchPrefs(browser, optionsUrl, {
          tls: prev.tls,
          sieve: prev.sieve,
          sieveBase: prev.sieveBase,
          sieveBackup: prev.sieveBackup ?? null,
          sieveMeta: prev.sieveMeta,
        });
      }
    });

    await t.test('D31: sync XHR in sieve res with parenthesized open() URL and getResponseHeader resolves in Firefox', baimFeatureOptions, async () => {
      await openFixture(page, `${fixtures.origin}/w2-features.html`);
      await page.hover('#d31-xhr');
      await waitForImage(page, fixtures.origin, largeImage,
        'D31: Sync XHR sieve rule with parenthesized .open() URL must transform and resolve /large.png');
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after D31 check', s => !s.visible);
    });

    await t.test('F36: untrusted page-script clicks, injected buttons, and tampered data-action in toolbar have no effect', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['hz']);
      try {
        await openFixture(page, `${fixtures.origin}/w2-features.html`);
        await page.hover('#thumbnail');
        await waitForImage(page, fixtures.origin, largeImage, 'F36: Popup should open before FZ');
        await page.keyboard.press('Enter');
        await delay(200);

        // Page-world script attempts synthetic .click() on real button plus injected <span>/<button> [data-action].
        await page.evaluate(() => {
          const root = document.querySelector('div.imagus')?.shadowRoot;
          const tbar = root?.querySelector('#imagus-toolbar');
          const buttons = Array.from(tbar?.querySelectorAll('button, [data-action], [role="button"]') || []);
          const infoTarget = buttons.find(el => /info/i.test(`${el.dataset.action || ''} ${el.id || ''} ${el.title || ''} ${el.getAttribute('aria-label') || ''}`));
          infoTarget?.click();

          if (tbar) {
            for (const [tag, action] of [['span', 'toggleScaleUp'], ['button', 'hz_fullSpace']]) {
              const spoof = document.createElement(tag);
              spoof.dataset.action = action;
              tbar.appendChild(spoof);
              spoof.click();
              spoof.remove();
            }
            // Tamper with the real info button's dataset.action to verify WeakMap snapshotting.
            if (infoTarget) infoTarget.dataset.action = 'toggleScaleUp';
          }
        });
        await delay(250);

        const state = await page.evaluate(inspectPopup);
        const afterSynthetic = await getPrefs(browser, optionsUrl, ['hz']);
        assert.equal(Boolean(state.infoVisible), false, 'F36: Synthetic untrusted .click() on info button must be ignored.');
        assert.equal(afterSynthetic.hz.scaleUp, prev.hz.scaleUp, 'F36: Injected [data-action="toggleScaleUp"] must not mutate hz.scaleUp.');
        assert.equal(afterSynthetic.hz.fullSpace, prev.hz.fullSpace, 'F36: Injected [data-action="hz_fullSpace"] must not mutate hz.fullSpace.');

        // A real trusted click on the tampered info button must still run infoToggle without mutating hz.scaleUp.
        await page.bringToFront();
        const tbarCenter = await page.evaluate(() => {
          const tbar = document.querySelector('div.imagus')?.shadowRoot?.querySelector('#imagus-toolbar');
          const r = tbar?.getBoundingClientRect();
          return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null;
        });
        await page.mouse.move(tbarCenter.x, tbarCenter.y);
        await waitForCondition(page, () => {
          const tbar = document.querySelector('div.imagus')?.shadowRoot?.querySelector('#imagus-toolbar');
          return Boolean(tbar && tbar.getBoundingClientRect().width > 100);
        });
        const infoBox = await page.evaluate(() => {
          const root = document.querySelector('div.imagus')?.shadowRoot;
          const buttons = Array.from(root?.querySelectorAll('#imagus-toolbar button, #imagus-toolbar [data-action], #imagus-toolbar [role="button"]') || []);
          const target = buttons.find(el => /info/i.test(`${el.id || ''} ${el.title || ''} ${el.getAttribute('aria-label') || ''}`));
          if (!target) return null;
          const r = target.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        assert(infoBox && infoBox.x > 0, 'F36: Real info button should still be located after dataset tamper.');
        await page.mouse.click(infoBox.x, infoBox.y);
        await waitForPopup(page, 'F36: Trusted click on tampered info button must still run its original infoToggle action',
          s => s.infoVisible);
        const afterTampered = await getPrefs(browser, optionsUrl, ['hz']);
        assert.equal(afterTampered.hz.scaleUp, prev.hz.scaleUp,
          'F36: Trusted click on tampered dataset.action must never execute the tampered action.');
      } finally {
        await page.bringToFront();
        await page.keyboard.press('Escape');
        await waitForPopup(page, 'Popup should hide after F36 check', s => !s.visible);
        await patchPrefs(browser, optionsUrl, { hz: prev.hz });
      }
    });

    await t.test('K2 & S1 §4.3: local Video.js fixture (VP8/VP9 WebM and HLS when H.264 MSE is present) plays in-page on no-CSP page without player frame and replays after reinit', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['hz']);
      try {
        await openFixture(page, `${fixtures.origin}/w3-features.html`);
        const hasH264 = await browserSupportsH264Mse(page);
        const cases = [
          {
            selector: '#ext-vjs-webm-link',
            label: 'VP8/VP9 WebM Video.js',
            expectedPaths: ['/clip.webm'],
          },
          ...(hasH264 ? [{
            selector: '#hls-link',
            label: 'HLS .m3u8 Video.js',
            expectedPaths: ['/hls/clip.m3u8', '/hls/clip0.ts'],
          }] : []),
        ];

        for (const item of cases) {
          fixtures.clearRequests();
          await page.hover(item.selector);
          const playing = await waitForPopup(
            page,
            `K2: Hovering ${item.label} should load and play via Video.js`,
            s => s.visible && s.video?.visible && s.video.readyState >= 2 &&
              s.video.width > 0 && s.video.time > 0.05 && !s.video.error,
            10_000,
          );
          assert.equal(playing.video.width, 320);
          assert.equal(playing.video.height, 180);
          assert.equal(playing.playerFrame, null, `S1 §4.3: No-CSP page must play ${item.label} in-page without creating player/player.html iframe.`);
          for (const path of item.expectedPaths) {
            assert(fixtures.requests.some(r => r.pathname === path),
              `K2: Expected ${path} request in fixture log for ${item.label}.`);
          }

          await page.hover('#outside');
          await waitForPopup(page, `K2: Popup should hide after initial ${item.label} playback`, s => !s.visible);
        }

        // Trigger a non-runtime pref change that invokes reinit, then verify Video.js still plays with a single player.
        await patchPrefs(browser, optionsUrl, { hz: { ...prev.hz, maxW: 640 } });
        await patchPrefs(browser, optionsUrl, { hz: { ...prev.hz, maxW: prev.hz.maxW } });
        await page.bringToFront();
        await page.hover('#outside');
        await delay(200);
        const replaySelector = hasH264 ? '#hls-link' : '#ext-vjs-webm-link';
        await page.hover(replaySelector);
        const replayed = await waitForPopup(
          page,
          `K2: ${replaySelector} should play cleanly after reinit without duplicate videojs injection`,
          s => s.visible && s.video?.visible && s.video.readyState >= 2 &&
            s.video.width > 0 && s.video.time > 0.05 && !s.video.error,
          10_000,
        );
        assert(replayed.video.vjsCount <= 1, `K2: Expected at most 1 Video.js container after reinit, got ${replayed.video.vjsCount}`);
        assert.equal(replayed.playerFrame, null, 'S1 §4.3: No-CSP replay after reinit must stay in-page.');
        await page.hover('#outside');
        await waitForPopup(page, 'K2: Popup should hide after post-reinit Video.js check', s => !s.visible);
      } finally {
        await patchPrefs(browser, optionsUrl, { hz: prev.hz });
      }
    });

    await t.test('N6: video remembered volume, speed keys (1.25x), loop, wheel volume, and Picture-in-Picture', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['hz', 'keys']);
      await patchPrefs(browser, optionsUrl, {
        hz: { ...prev.hz, videoRememberVolume: true, wheelVolume: true, mediaVolume: 80 },
        keys: { ...prev.keys, pip: 'Alt+Shift+P', videoLoop: 'Alt+Shift+V' },
      });
      try {
        await openFixture(page, `${fixtures.origin}/w3-features.html`);
        await page.hover('#video-link-1');
        await waitForPopup(page, 'N6: First WebM video should open and play',
          s => s.visible && s.video?.visible && s.video.readyState >= 2 && !s.video.error);

        // Speed key ] -> playbackRate 1.25, \ -> reset to 1.0.
        await page.keyboard.press(']');
        await delay(150);
        const afterSpeedUp = await page.evaluate(inspectPopup);
        assert(Math.abs((afterSpeedUp.video?.playbackRate ?? 1) - 1.25) <= 0.02,
          `N6: Speed key ] should set playbackRate=1.25, got ${afterSpeedUp.video?.playbackRate}`);
        await page.keyboard.press('\\');
        await delay(150);
        const afterSpeedReset = await page.evaluate(inspectPopup);
        assert(Math.abs(afterSpeedReset.video.playbackRate - 1) <= 0.02,
          `N6: Speed reset \\ should restore playbackRate 1, got ${afterSpeedReset.video?.playbackRate}`);

        // Remembered volume: set volume to 0.3, close, open second video -> 0.3.
        await page.evaluate(() => {
          const video = document.querySelector('div.imagus')?.shadowRoot?.querySelector('#imagus-popup video');
          if (video) {
            video.volume = 0.3;
            video.dispatchEvent(new Event('volumechange'));
          }
        });
        await delay(300);
        await page.hover('#outside');
        await waitForPopup(page, 'N6: First video popup should hide', s => !s.visible);

        await page.hover('#video-link-2');
        const secondVideo = await waitForPopup(page, 'N6: Second WebM video should open',
          s => s.visible && s.video?.visible && s.video.readyState >= 2 && !s.video.error);
        assert(Math.abs(secondVideo.video.volume - 0.3) <= 0.05,
          `N6: Second video should inherit remembered volume 0.3, got ${secondVideo.video.volume}`);

        // Loop toggle via keys.videoLoop.
        const loopBefore = secondVideo.video.loop;
        await page.keyboard.down('Alt');
        await page.keyboard.down('Shift');
        await page.keyboard.press('V');
        await page.keyboard.up('Shift');
        await page.keyboard.up('Alt');
        await delay(150);
        const afterLoop = await page.evaluate(inspectPopup);
        assert.equal(afterLoop.video.loop, !loopBefore, 'N6: videoLoop hotkey must toggle video.loop.');

        // Wheel-to-volume while video popup is active (hz.wheelVolume=true); keep pointer on trigger so hover stays open.
        const volBeforeWheel = afterLoop.video.volume;
        await page.mouse.wheel({ deltaY: -120 });
        await delay(150);
        const afterWheel = await page.evaluate(inspectPopup);
        assert(afterWheel.visible && afterWheel.video.volume > volBeforeWheel,
          `N6: Wheel-up with hz.wheelVolume=true should raise volume while popup stays open (${volBeforeWheel} -> ${afterWheel.video?.volume}, visible=${afterWheel.visible})`);

        // Picture-in-Picture via keys.pip: either enters PiP and keeps playing on mouse-out, or shows localized toast.
        await page.evaluate(() => {
          window.__baimPipEntered = false;
          const video = document.querySelector('div.imagus')?.shadowRoot?.querySelector('#imagus-popup video');
          video?.addEventListener('enterpictureinpicture', () => { window.__baimPipEntered = true; }, { once: true });
        });
        await page.keyboard.down('Alt');
        await page.keyboard.down('Shift');
        await page.keyboard.press('P');
        await page.keyboard.up('Shift');
        await page.keyboard.up('Alt');
        await delay(400);

        const pipCheck = await page.evaluate(() => {
          const host = document.querySelector('div.imagus');
          const root = host?.shadowRoot;
          const video = root?.querySelector('#imagus-popup video');
          const msgArea = root?.querySelector('#imagus-message-area');
          return {
            entered: Boolean(window.__baimPipEntered || document.pictureInPictureElement === host || root?.pictureInPictureElement === video),
            toast: msgArea?.textContent?.trim() || '',
          };
        });
        assert(pipCheck.entered || pipCheck.toast.length > 0,
          `N6: PiP action must either enter Picture-in-Picture or show a localized error toast, got ${JSON.stringify(pipCheck)}`);
        if (pipCheck.entered) {
          await page.hover('#outside');
          await waitForPopup(page, 'N6: Popup chrome should hide on mouse-out while PiP stays active', s => !s.visible);
          await delay(300);
          const pipAlive = await page.evaluate(() => {
            const root = document.querySelector('div.imagus')?.shadowRoot;
            const video = root?.querySelector('#imagus-popup video');
            return { paused: video?.paused, inPip: Boolean(document.pictureInPictureElement) };
          });
          assert.equal(pipAlive.inPip, true, 'N6: PiP must stay active after popup hides.');
          assert.equal(pipAlive.paused, false, 'N6: Video must keep playing while in PiP after mouse-out.');
          await page.evaluate(() => document.exitPictureInPicture?.().catch(() => {}));
          await delay(200);
        }
      } finally {
        await page.evaluate(() => document.exitPictureInPicture?.().catch(() => {})).catch(() => {});
        await page.hover('#outside').catch(() => {});
        await waitForPopup(page, 'Popup should hide after N6 check', s => !s.visible).catch(() => {});
        await patchPrefs(browser, optionsUrl, { hz: prev.hz, keys: prev.keys });
      }
    });

    await t.test('N7: album neighbour preload and 1s slideshow advancing 3 items in <= 3.5s', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['hz']);
      await patchPrefs(browser, optionsUrl, {
        hz: { ...prev.hz, slideshowSec: 1, preloadAlbum: 1, pileCycle: true },
      });
      try {
        await openFixture(page, `${fixtures.origin}/w3-features.html`);
        fixtures.clearRequests();
        await page.hover('#album-n7');
        const first = await waitForImage(page, fixtures.origin, { ...firstImage, path: '/album-one.png?n7=1' },
          'N7: Hovering 3-item album should show slide 1');
        assert.equal(first.albumCount, '1 / 3');

        // Preload: neighbour /album-two.png?n7=2 must be requested BEFORE navigation.
        const preloadDeadline = performance.now() + 1_500;
        let preloaded = false;
        while (performance.now() < preloadDeadline) {
          if (fixtures.requests.some(r => r.url.includes('/album-two.png?n7=2'))) {
            preloaded = true;
            break;
          }
          await delay(50);
        }
        assert.equal(preloaded, true, 'N7: Neighbour image must be preloaded before user navigates.');

        // Slideshow: Shift+S moves through items 1 -> 2 -> 3 within <= 3.5s.
        const startedAt = performance.now();
        await page.keyboard.down('Shift');
        await page.keyboard.press('S');
        await page.keyboard.up('Shift');
        await waitForPopup(
          page,
          'N7: Slideshow at 1s must reach item 3 / 3 within 3.5s',
          s => s.visible && s.albumCount === '3 / 3',
          3_500,
        );
        const elapsed = performance.now() - startedAt;
        assert(elapsed <= 3_500, `N7: Slideshow at 1s should traverse 3 items in <= 3.5s, took ${elapsed.toFixed(0)}ms`);

        // Any key stops the actively cycling slideshow (counter stays on 3 / 3 for 1.5s).
        await page.keyboard.press('b');
        await delay(1_500);
        const afterStop = await page.evaluate(inspectPopup);
        assert.equal(afterStop.albumCount, '3 / 3', 'N7: Pressing any key must stop the slideshow.');

        await page.hover('#outside');
        await waitForPopup(page, 'Popup should hide after N7 check', s => !s.visible);
      } finally {
        await page.hover('#outside').catch(() => {});
        await waitForPopup(page, 'Popup should hide after N7 check', s => !s.visible).catch(() => {});
        await patchPrefs(browser, optionsUrl, { hz: prev.hz });
      }
    });

    await t.test('N9: options sieve tester matches _BAIM_E2E and regex rules without dirtying Save', baimFeatureOptions, async () => {
      await withOptions(browser, optionsUrl, async options => {
        await options.click('nav#nav_menu a[href="#sieve"]');
        await options.waitForSelector('#sieve_container > div', { visible: true });

        const hasTester = await options.evaluate(() => Boolean(
          document.querySelector('#sieve_test_url, #sieve_tester input, [data-role="sieve-tester"] input'),
        ));
        assert.equal(hasTester, true, 'N9: Options #sieve tab must render the sieve tester URL input.');

        // Test JS album rule -> matches _BAIM_E2E and indicates page context is needed.
        const albumUrl = `${fixtures.origin}/album.html`;
        await options.evaluate(url => {
          const input = document.querySelector('#sieve_test_url, #sieve_tester input, [data-role="sieve-tester"] input');
          input.value = url;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          const btn = document.querySelector('#sieve_test_run, #sieve_tester button, [data-role="sieve-tester"] button');
          btn?.click();
        }, albumUrl);
        await waitForCondition(options, () => {
          const out = document.querySelector('#sieve_test_output, #sieve_test_results, #sieve_tester .results, [data-role="sieve-tester-output"]');
          return Boolean(out && out.textContent.includes('_BAIM_E2E'));
        });

        // Test pure regex rule -> matches _BAIM_E2E_D04_REGEX and displays resolved /large.png URL.
        const regexUrl = `${fixtures.origin}/d04-regex?n=1`;
        await options.evaluate(url => {
          const input = document.querySelector('#sieve_test_url, #sieve_tester input, [data-role="sieve-tester"] input');
          input.value = url;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          const btn = document.querySelector('#sieve_test_run, #sieve_tester button, [data-role="sieve-tester"] button');
          btn?.click();
        }, regexUrl);
        await waitForCondition(options, () => {
          const out = document.querySelector('#sieve_test_output, #sieve_test_results, #sieve_tester .results, [data-role="sieve-tester-output"]');
          return Boolean(out && out.textContent.includes('_BAIM_E2E_D04_REGEX') && out.textContent.includes('/large.png'));
        });

        const saveDirty = await options.$eval('#save_button', el => el.classList.contains('alert'));
        assert.equal(saveDirty, false, 'N9: Using the sieve tester must not mark Options dirty.');
      });
    });

    await t.test('N11 & F39: options controls are labelled, Tab reaches Save with visible focus, and FZ toolbar buttons are focusable', baimFeatureOptions, async () => {
      await withOptions(browser, optionsUrl, async options => {
        const tabs = await options.evaluate(() =>
          Array.from(document.querySelectorAll('nav#nav_menu a[href^="#"]'), a => a.getAttribute('href')));
        assert(tabs.includes('#settings') && tabs.includes('#sieve') && tabs.includes('#mass-download'),
          `N11: Expected options tabs including #mass-download, got ${JSON.stringify(tabs)}`);

        const unlabeled = [];
        for (const hash of tabs) {
          await options.click(`nav#nav_menu a[href="${hash}"]`);
          await delay(80);
          const missing = await options.evaluate(sec => {
            const out = [];
            const controls = document.querySelectorAll('input:not([type="hidden"]), select, textarea, button');
            for (const el of controls) {
              const style = getComputedStyle(el);
              if (style.display === 'none' || style.visibility === 'hidden' || el.getClientRects().length === 0) continue;
              if (el.closest('.ace_editor')) continue;
              const hasAria = Boolean(el.getAttribute('aria-label')?.trim() || el.getAttribute('aria-labelledby')?.trim());
              const hasTitle = Boolean(el.getAttribute('title')?.trim());
              // F39: options checkboxes place an empty decorative aria-hidden label before the localized text label.
              const hasLabelFor = Boolean(
                el.id && Array.from(document.querySelectorAll(`label[for="${CSS.escape(el.id)}"]`))
                  .some(lbl => lbl.getAttribute('aria-hidden') !== 'true' && lbl.textContent?.trim()),
              );
              const hasWrapLabel = Boolean(el.closest('label:not([aria-hidden="true"])')?.textContent?.trim());
              const hasBtnText = el.tagName === 'BUTTON' && Boolean(el.textContent?.trim());
              if (!hasAria && !hasTitle && !hasLabelFor && !hasWrapLabel && !hasBtnText) {
                out.push(`${sec}:${el.tagName.toLowerCase()}#${el.id || el.name || el.className}`);
              }
            }
            return out;
          }, hash);
          unlabeled.push(...missing);
        }

        // Verify Tab reaches #save_button with visible focus styling.
        await options.click('nav#nav_menu a[href="#settings"]');
        await options.evaluate(() => document.body.focus());
        let reachedSave = false;
        let saveFocusVisible = false;
        for (let i = 0; i < 120; i++) {
          await options.keyboard.press('Tab');
          const active = await options.evaluate(() => {
            const el = document.activeElement;
            if (!el) return { id: '', focusVisible: false };
            const s = getComputedStyle(el);
            return {
              id: el.id || '',
              focusVisible: (s.outlineStyle !== 'none' && s.outlineWidth !== '0px') || s.boxShadow !== 'none',
            };
          });
          if (active.id === 'save_button') {
            reachedSave = true;
            saveFocusVisible = active.focusVisible;
            break;
          }
        }

        assert.deepEqual(unlabeled, [], `N11: Unlabeled controls in options: ${unlabeled.join(', ')}`);
        assert.equal(reachedSave, true, 'N11: Keyboard Tab navigation must reach #save_button.');
        assert.equal(saveFocusVisible, true, 'N11: #save_button must show a visible focus indicator.');
      });

      // Verify FZ popup toolbar buttons are keyboard-focusable.
      await openFixture(page, `${fixtures.origin}/w2-features.html`);
      await page.hover('#thumbnail');
      await waitForImage(page, fixtures.origin, largeImage, 'N11: Popup should open before FZ');
      await page.keyboard.press('Enter');
      await delay(200);
      const fz = await page.evaluate(inspectPopup);
      assert(fz.toolbarButtons.length > 0, 'N11: Toolbar buttons must exist in FZ.');
      for (const btn of fz.toolbarButtons) {
        assert(btn.tag === 'button' || btn.tabIndex >= 0,
          `N11: FZ toolbar button must be focusable: ${JSON.stringify(btn)}`);
      }
      await page.keyboard.press('Escape');
      await waitForPopup(page, 'Popup should hide after N11 check', s => !s.visible);
    });

    await t.test('N14: hz.reduceMotion=on removes popup transitions and hz.toastMs=0 suppresses toasts', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['hz']);
      await patchPrefs(browser, optionsUrl, {
        hz: { ...prev.hz, reduceMotion: 'on', toastMs: 0 },
      });
      try {
        await openFixture(page, `${fixtures.origin}/w3-features.html`);
        await clearClipboard(browser, optionsUrl);
        await page.bringToFront();
        await page.hover('#thumbnail');
        const shown = await waitForImage(page, fixtures.origin, largeImage, 'N14: Popup should open');

        const durations = String(shown.popupTransitionDuration || '0s')
          .split(',')
          .map(d => parseFloat(d.trim()) || 0);
        const noTransition = durations.every(d => d === 0);
        assert.equal(noTransition, true, `N14: Expected 0s transition with reduceMotion=on, got ${shown.popupTransitionDuration}`);

        // Copy URL: clipboard should update, but toastMs=0 must suppress the toast.
        await page.keyboard.down('Control');
        await page.keyboard.press('c');
        await page.keyboard.up('Control');
        await waitForClipboard(browser, 'N14: Ctrl+C should still copy image URL when toastMs=0',
          clip => clip.text === `${fixtures.origin}/large.png`, timeout, optionsUrl);
        await page.bringToFront();
        await delay(200);
        const afterCopy = await page.evaluate(inspectPopup);
        assert.equal(afterCopy.toast, '', `N14: Expected empty toast with toastMs=0, got ${JSON.stringify(afterCopy.toast)}`);

        await page.hover('#outside');
        await waitForPopup(page, 'Popup should hide after N14 check', s => !s.visible);
      } finally {
        await page.hover('#outside').catch(() => {});
        await waitForPopup(page, 'Popup should hide after N14 check', s => !s.visible).catch(() => {});
        await patchPrefs(browser, optionsUrl, { hz: prev.hz });
      }
    });

    await t.test('MD1: with md.enabled=false, BAIM.bridge exists, no md content globals exist, and md:start returns md_disabled', baimFeatureOptions, async () => {
      const prefs = await getPrefs(browser, optionsUrl, ['md']);
      assert.equal(prefs.md?.enabled, false, 'MD1: md.enabled must be false by default.');

      const startRes = await sendBg(browser, optionsUrl, { cmd: 'md:start' });
      assert.deepEqual(startRes, { error: 'md_disabled' },
        `MD1: md:start must return { error: "md_disabled" } when md.enabled=false, got ${JSON.stringify(startRes)}`);

      await openFixture(page, `${fixtures.origin}/w3-features.html`);
      await page.hover('#md1-probe');
      await waitForImage(page, fixtures.origin, largeImage,
        'MD1: BAIM.bridge must exist (frozen, 8 methods) with zero md content globals');
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after MD1 probe', s => !s.visible);
    });

    await t.test('S1 §4.1 (D15): strict-CSP pages play VP8/VP9 and HLS [EXT] videojs in extension player frame', baimFeatureOptions, async () => {
      const videoPath = join(directory, 'content', 'media', 'video.js');
      assert.equal(existsSync(join(directory, 'player', 'player.html')), true,
        'S1 §4.1: src/player/player.html must exist.');
      assert(existsSync(videoPath) && readFileSync(videoPath, 'utf8').includes('VIDEO_FRAME_ENABLED'),
        'S1 §4.1: content/media/video.js must expose VIDEO_FRAME_ENABLED.');

      for (const cspPath of ['/s1-worker-none.html', '/s1-default-none.html']) {
        await openFixture(page, `${fixtures.origin}${cspPath}`);
        const hasH264 = await browserSupportsH264Mse(page);
        const selectors = hasH264
          ? ['#ext-vjs-webm-link', '#hls-link', '#ext-vjs-link']
          : ['#ext-vjs-webm-link'];
        for (const selector of selectors) {
          // Single 5s deadline starting before hover per S1 §4.1 and #362.
          const deadline = performance.now() + 5_000;
          await page.hover(selector);
          await waitForPopup(
            page,
            `S1 §4.1: ${cspPath} ${selector} should open extension player frame`,
            s => s.visible && Boolean(s.playerFrame?.visible),
            Math.max(500, deadline - performance.now()),
          );
          let currentTime = 0;
          while (performance.now() < deadline) {
            currentTime = await readPlayerFrameTime(browser);
            if (currentTime > 0.5) break;
            await delay(100);
          }
          assert(currentTime > 0.5,
            `S1 §4.1: Expected currentTime > 0.5 within 5s from hover for ${cspPath} ${selector}, got ${currentTime}`);
          await page.hover('#outside');
          await waitForPopup(page, `S1 §4.1: Popup should hide after ${cspPath} ${selector}`, s => !s.visible);
        }
      }
    });

    await t.test('MD3: download all media on page filters out icon, HTML, and album links in visible mode and downloads 3 images', baimFeatureOptions, async () => {
      assert.equal(existsSync(join(directory, 'mass-download', 'content-scan.js')), true,
        'MD3: src/mass-download/content-scan.js must exist.');
      const prev = await getPrefs(browser, optionsUrl, ['md', 'keys']);
      assert.equal(prev.keys?.downloadAll ?? '', '', 'MD3: keys.downloadAll must be unbound by default.');
      await patchPrefs(browser, optionsUrl, {
        md: {
          ...prev.md,
          enabled: true,
          albumMode: 'visible',
          minImageSize: 500,
          excludedExtensions: ['ico'],
          excludedKeywords: ['icon'],
          showProgressTab: false,
          delayMs: 0,
        },
      });
      try {
        await openFixture(page, `${fixtures.origin}/mass-download.html`);
        const beforeIds = new Set(await withOptions(browser, optionsUrl, opt =>
          opt.evaluate(async () => (await window.browser.downloads.search({})).map(d => d.id))));
        await page.bringToFront();
        const activeTabId = await withOptions(browser, optionsUrl, opt =>
          opt.evaluate(async url => {
            const tabs = await window.browser.tabs.query({});
            return tabs.find(tb => tb.url === url)?.id ?? null;
          }, `${fixtures.origin}/mass-download.html`));
        assert(activeTabId, 'MD3: Could not locate active fixture tab ID.');

        const res = await sendBg(browser, optionsUrl, { cmd: 'md:start', tabId: activeTabId });
        assert(res && !res.error, `MD3: md:start failed: ${JSON.stringify(res)}`);
        const expected = [
          `${fixtures.origin}/large.png?md=1`,
          `${fixtures.origin}/album-one.png?md=2`,
          `${fixtures.origin}/album-two.png?md=3`,
        ];
        const deadline = performance.now() + 10_000;
        let newlyDone = [];
        while (performance.now() < deadline) {
          newlyDone = await withOptions(browser, optionsUrl, opt =>
            opt.evaluate(async () => (await window.browser.downloads.search({}))
              .map(d => ({ id: d.id, url: d.url, state: d.state, filename: d.filename }))));
          newlyDone = newlyDone.filter(d => !beforeIds.has(d.id) && d.state === 'complete');
          if (newlyDone.length >= 3) break;
          await delay(150);
        }
        // Brief settle to ensure no fourth disallowed album/icon download arrives.
        await delay(300);
        newlyDone = (await withOptions(browser, optionsUrl, opt =>
          opt.evaluate(async () => (await window.browser.downloads.search({}))
            .map(d => ({ id: d.id, url: d.url, state: d.state, filename: d.filename })))))
          .filter(d => !beforeIds.has(d.id) && d.state === 'complete');
        assert.equal(newlyDone.length, 3,
          `MD3: Expected exactly 3 downloaded images, got ${JSON.stringify(newlyDone)}`);
        for (const u of expected) {
          assert(newlyDone.some(d => d.url === u), `MD3: Missing expected download ${u}`);
        }
        assert(!newlyDone.some(d => d.url.includes('favicon.ico') || d.url.includes('index.html') || d.url.includes('n7=')),
          `MD3: Icon, HTML, and disallowed album links must not be downloaded: ${JSON.stringify(newlyDone)}`);
      } finally {
        await patchPrefs(browser, optionsUrl, { md: prev.md });
      }
    });

    await t.test('MD4 & F42: progress page tracks live downloads, preserves row DOM identity on retry/cancel, and stays idle', baimFeatureOptions, async () => {
      assert.equal(existsSync(join(directory, 'options', 'mass-download-progress.html')), true,
        'MD4: src/options/mass-download-progress.html must exist.');
      const prev = await getPrefs(browser, optionsUrl, ['md']);
      const prog = await browser.newPage();
      prog.setDefaultTimeout(timeout);
      try {
        await navigateOptions(prog, browser, `${extensionOrigin}/options/mass-download-progress.html`);
        await prog.waitForSelector('#md-count-total', { visible: true });
        const controls = await prog.evaluate(() => ({
          counters: ['total', 'completed', 'in-progress', 'queued', 'failed', 'skipped', 'canceled']
            .every(k => Boolean(document.getElementById(`md-count-${k}`))),
          buttons: ['md-cancel-all', 'md-retry-failed', 'md-clear-completed', 'md-clear-all']
            .every(id => Boolean(document.getElementById(id))),
        }));
        assert.equal(controls.counters, true, 'MD4: Progress page must render all 7 status counters.');
        assert.equal(controls.buttons, true, 'MD4: Progress page must render all 4 control buttons.');

        const activateProgTab = () => prog.evaluate(async () => {
          const tab = await window.browser.tabs.getCurrent();
          if (tab) await window.browser.tabs.update(tab.id, { active: true });
        });

        // 1. Live download counts match actual MD3 downloads (3 completed).
        await patchPrefs(browser, optionsUrl, {
          md: {
            ...prev.md,
            enabled: true,
            albumMode: 'visible',
            minImageSize: 500,
            excludedExtensions: ['ico'],
            excludedKeywords: ['icon'],
            showProgressTab: false,
            concurrency: 2,
            delayMs: 0,
          },
        });
        const md4BeforeIds = new Set(await prog.evaluate(async () =>
          (await window.browser.downloads.search({})).map(d => d.id)));
        await openFixture(page, `${fixtures.origin}/mass-download.html`);
        const md3TabId = await prog.evaluate(async url => {
          const tabs = await window.browser.tabs.query({});
          return tabs.find(tb => tb.url === url)?.id ?? null;
        }, `${fixtures.origin}/mass-download.html`);
        assert(md3TabId, 'MD4: Could not find fixture tab ID.');
        await prog.evaluate(tabId => window.browser.runtime.sendMessage({ cmd: 'md:start', tabId }), md3TabId);
        await waitForCondition(prog, () =>
          document.getElementById('md-count-total')?.textContent.trim() === '3' &&
          document.getElementById('md-count-completed')?.textContent.trim() === '3' &&
          document.querySelectorAll('tr[data-row-id][data-status="completed"]').length === 3,
        { timeout: 10_000 });
        const md4ActualDone = (await prog.evaluate(async () =>
          (await window.browser.downloads.search({})).map(d => ({ id: d.id, state: d.state }))))
          .filter(d => !md4BeforeIds.has(d.id) && d.state === 'complete');
        assert.equal(md4ActualDone.length, 3,
          `MD4 & F42: Progress page completed counter (3) must match actual completed downloads, saw ${md4ActualDone.length}`);

        // 2. Retry + incremental DOM <tr> node identity preservation (failed -> completed).
        fixtures.setMdFail(true);
        await openFixture(page, `${fixtures.origin}/md4-retry.html`);
        const retryTabId = await prog.evaluate(async url => {
          const tabs = await window.browser.tabs.query({});
          return tabs.find(tb => tb.url === url)?.id ?? null;
        }, `${fixtures.origin}/md4-retry.html`);
        assert(retryTabId, 'MD4: Could not find md4-retry tab ID.');
        await prog.evaluate(tabId => window.browser.runtime.sendMessage({ cmd: 'md:start', tabId }), retryTabId);
        await waitForCondition(prog, () =>
          document.getElementById('md-count-failed')?.textContent.trim() === '1' &&
          Boolean(document.querySelector('tr[data-row-id][data-status="failed"] button[data-action="retry"]')),
        { timeout: 10_000 });

        const failedRowId = await prog.evaluate(() => {
          const row = document.querySelector('tr[data-row-id][data-status="failed"]');
          if (!row) return '';
          row.__baimRetryNode = row.dataset.rowId;
          return row.dataset.rowId;
        });
        assert(failedRowId.length > 0, 'MD4: Failed row must expose data-row-id.');
        const retryBeforeIds = new Set(await prog.evaluate(async () =>
          (await window.browser.downloads.search({})).map(d => d.id)));
        fixtures.setMdFail(false);
        await activateProgTab();
        await prog.click('tr[data-row-id][data-status="failed"] button[data-action="retry"]');
        await waitForCondition(prog, rowId => {
          const row = document.querySelector(`tr[data-row-id="${CSS.escape(rowId)}"]`);
          return Boolean(
            row && row.dataset.status === 'completed' &&
            document.getElementById('md-count-completed')?.textContent.trim() === '1' &&
            document.getElementById('md-count-failed')?.textContent.trim() === '0',
          );
        }, { timeout: 10_000 }, failedRowId);
        const retryPreservedDom = await prog.evaluate(rowId => {
          const row = document.querySelector(`tr[data-row-id="${CSS.escape(rowId)}"]`);
          return Boolean(row && row.__baimRetryNode === rowId);
        }, failedRowId);
        assert.equal(retryPreservedDom, true,
          'MD4 & F42: Retry must update the existing <tr> node in place rather than rebuilding the table.');
        const retryActualDone = (await prog.evaluate(async () =>
          (await window.browser.downloads.search({})).map(d => ({ id: d.id, url: d.url, state: d.state }))))
          .filter(d => !retryBeforeIds.has(d.id) && d.state === 'complete');
        assert(retryActualDone.some(d => d.url.includes('/md-fail-once.png')),
          `MD4 & F42: Retry must complete /md-fail-once.png download, saw ${JSON.stringify(retryActualDone)}`);

        // 3. Cancel + incremental DOM <tr> node identity preservation (queued/in-progress -> canceled).
        await patchPrefs(browser, optionsUrl, {
          md: {
            ...prev.md,
            enabled: true,
            albumMode: 'visible',
            minImageSize: 500,
            excludedExtensions: ['ico'],
            excludedKeywords: ['icon'],
            showProgressTab: false,
            concurrency: 1,
            delayMs: 2_500,
          },
        });
        await openFixture(page, `${fixtures.origin}/mass-download.html`);
        const cancelTabId = await prog.evaluate(async url => {
          const tabs = await window.browser.tabs.query({});
          return tabs.find(tb => tb.url === url)?.id ?? null;
        }, `${fixtures.origin}/mass-download.html`);
        await prog.evaluate(tabId => window.browser.runtime.sendMessage({ cmd: 'md:start', tabId }), cancelTabId);
        await waitForCondition(prog, () =>
          document.querySelectorAll('tr[data-row-id][data-status="queued"], tr[data-row-id][data-status="in-progress"]').length >= 1,
        { timeout: 10_000 });
        await prog.evaluate(() => {
          for (const row of document.querySelectorAll('tr[data-row-id]')) {
            row.__baimCancelNode = row.dataset.rowId;
          }
        });
        await activateProgTab();
        await prog.click('#md-cancel-all');
        await waitForCondition(prog, () =>
          Number(document.getElementById('md-count-canceled')?.textContent.trim() || 0) >= 1 &&
          document.querySelectorAll('tr[data-row-id][data-status="canceled"]').length >= 1,
        { timeout: 10_000 });
        const cancelPreservedDom = await prog.evaluate(() => {
          const rows = Array.from(document.querySelectorAll('tr[data-row-id][data-status="canceled"]'));
          return rows.length > 0 && rows.every(r => r.__baimCancelNode === r.dataset.rowId);
        });
        assert.equal(cancelPreservedDom, true,
          'MD4 & F42: Canceling active/queued rows must preserve existing <tr> DOM nodes.');

        // 4. Clear all and verify zero media network requests while idle.
        await prog.click('#md-clear-all');
        await waitForCondition(prog, () =>
          document.getElementById('md-count-total')?.textContent.trim() === '0' &&
          document.querySelectorAll('tr[data-row-id]').length === 0,
        { timeout: 5_000 });

        fixtures.clearRequests();
        await delay(1_500);
        const idleMedia = fixtures.requests.filter(r => /\.(png|jpg|webp|webm|mp4|m3u8|ts)$/i.test(r.pathname));
        assert.equal(idleMedia.length, 0,
          `MD4: Progress page must make zero media requests while idle, saw ${JSON.stringify(idleMedia)}`);
      } finally {
        fixtures.setMdFail(false);
        await prog.evaluate(() => window.browser.runtime.sendMessage({ cmd: 'md:stop' })).catch(() => {});
        await prog.close();
        await patchPrefs(browser, optionsUrl, { md: prev.md });
      }
    });

    await t.test('MD2, F43 & F44: gallery grid ignores untrusted clicks, updates native checkboxes on trusted clicks, and downloads in md.saveDir order', baimFeatureOptions, async () => {
      assert.equal(existsSync(join(directory, 'mass-download', 'content-gallery.js')), true,
        'MD2: src/mass-download/content-gallery.js must exist.');
      const prev = await getPrefs(browser, optionsUrl, ['md']);
      await patchPrefs(browser, optionsUrl, {
        md: { ...prev.md, enabled: true, saveDir: 'md-gal', showProgressTab: false, delayMs: 0 },
      });
      try {
        await openFixture(page, `${fixtures.origin}/mass-download.html`);
        const beforeIds = new Set(await withOptions(browser, optionsUrl, opt =>
          opt.evaluate(async () => (await window.browser.downloads.search({})).map(d => d.id))));
        await page.bringToFront();
        await page.hover('#md-album');
        await waitForImage(page, fixtures.origin, { ...firstImage, path: '/album-one.png?n7=1' },
          'MD2: Hovering album should show slide 1');
        await page.keyboard.press('a');
        await waitForPopup(page, 'MD2: Gallery grid should open', s => s.galleryVisible && s.gallerySize === 3);

        // Wait for async first-use content-gallery.js injection to mount 3 checkboxes and the Save selected button (#401).
        await waitForCondition(page, () => {
          const root = document.querySelector('div.imagus')?.shadowRoot;
          const boxes = root?.querySelectorAll('#imagus-gallery input[type="checkbox"]');
          const saveSel = root?.querySelector('#imagus-gallery [data-md-action="save-selected"], #imagus-gallery button.md-save-selected');
          return Boolean(boxes && boxes.length === 3 && saveSel);
        });
        await delay(150);

        // F43: untrusted synthetic clicks on checkbox and Save selected must be ignored.
        const afterUntrusted = await page.evaluate(() => {
          const root = document.querySelector('div.imagus')?.shadowRoot;
          const boxes = Array.from(root?.querySelectorAll('#imagus-gallery input[type="checkbox"]') || []);
          const saveSel = root?.querySelector('#imagus-gallery [data-md-action="save-selected"], #imagus-gallery button.md-save-selected');
          boxes[0]?.click();
          saveSel?.click();
          return {
            checked: boxes.map(b => b.checked),
            saveText: saveSel?.textContent?.trim() || '',
          };
        });
        assert.deepEqual(afterUntrusted.checked, [false, false, false],
          `F43: Untrusted checkbox click must leave native checked states false, got ${JSON.stringify(afterUntrusted)}`);
        assert(!/\(1\)/.test(afterUntrusted.saveText),
          `F43: Untrusted checkbox click must not increment selected count, got ${JSON.stringify(afterUntrusted.saveText)}`);

        // Dispatch real trusted pointer clicks on checkboxes 1 & 3 and verify native .checked (F44) before Save selected (#414).
        for (const idx of [0, 2]) {
          const boxCenter = await page.evaluate(i => {
            const root = document.querySelector('div.imagus')?.shadowRoot;
            const el = root?.querySelectorAll('#imagus-gallery input[type="checkbox"]')[i];
            if (!el) return null;
            el.scrollIntoView({ block: 'nearest' });
            const r = el.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          }, idx);
          assert(boxCenter && boxCenter.x > 0 && boxCenter.y > 0,
            `MD2: Checkbox ${idx} must have a clickable rect, got ${JSON.stringify(boxCenter)}`);
          await page.mouse.click(boxCenter.x, boxCenter.y);
          await delay(80);
        }

        const nativeChecked = await page.evaluate(() => {
          const root = document.querySelector('div.imagus')?.shadowRoot;
          return Array.from(root?.querySelectorAll('#imagus-gallery input[type="checkbox"]') || [], b => b.checked);
        });
        assert.deepEqual(nativeChecked, [true, false, true],
          `F44: Trusted clicks on checkboxes 1 & 3 must leave native .checked=[true,false,true], got ${JSON.stringify(nativeChecked)}`);

        const saveCenter = await page.evaluate(() => {
          const root = document.querySelector('div.imagus')?.shadowRoot;
          const btn = root?.querySelector('#imagus-gallery [data-md-action="save-selected"], #imagus-gallery button.md-save-selected');
          if (!btn) return null;
          btn.scrollIntoView({ block: 'nearest' });
          const r = btn.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        assert(saveCenter && saveCenter.x > 0 && saveCenter.y > 0,
          `MD2: Save selected button must have a clickable rect, got ${JSON.stringify(saveCenter)}`);
        await page.mouse.click(saveCenter.x, saveCenter.y);

        const deadline = performance.now() + 10_000;
        let done = [];
        while (performance.now() < deadline) {
          done = await withOptions(browser, optionsUrl, opt =>
            opt.evaluate(async () => (await window.browser.downloads.search({}))
              .map(d => ({ id: d.id, url: d.url, state: d.state, filename: d.filename }))));
          done = done.filter(d => !beforeIds.has(d.id) && d.state === 'complete').sort((a, b) => a.id - b.id);
          if (done.length >= 2) break;
          await delay(150);
        }
        assert.equal(done.length, 2, `MD2: Selecting 2 of 3 items should create 2 downloads, got ${JSON.stringify(done)}`);
        assert(done.every(d => d.filename.replaceAll('\\', '/').includes('/md-gal/')),
          `MD2: Downloads should save into md.saveDir (md-gal/), got ${JSON.stringify(done)}`);
        assert.deepEqual(
          done.map(d => d.url),
          [`${fixtures.origin}/album-one.png?n7=1`, `${fixtures.origin}/large.png?n7=3`],
          `MD2: Selected items must download in ascending album order, got ${JSON.stringify(done.map(d => d.url))}`,
        );
      } finally {
        await page.bringToFront().catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});
        await waitForPopup(page, 'Popup should hide after MD2 check', s => !s.visible).catch(() => {});
        await patchPrefs(browser, optionsUrl, { md: prev.md });
      }
    });

    await t.test('MD3: md-download-all context-menu item exists only while md.enabled is true', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['md']);
      assert.equal(prev.md?.enabled, false, 'MD3: md.enabled should start false before context-menu check.');
      try {
        await waitForMenuItem(browser, optionsUrl, 'md-download-all', false,
          'MD3: md-download-all context-menu item must not exist while md.enabled is false');

        await patchPrefs(browser, optionsUrl, { md: { ...prev.md, enabled: true } });
        await waitForMenuItem(browser, optionsUrl, 'md-download-all', true,
          'MD3: md-download-all context-menu item must exist while md.enabled is true');

        await patchPrefs(browser, optionsUrl, { md: { ...prev.md, enabled: false } });
        await waitForMenuItem(browser, optionsUrl, 'md-download-all', false,
          'MD3: md-download-all context-menu item must be removed when md.enabled is turned off');
      } finally {
        await patchPrefs(browser, optionsUrl, { md: prev.md });
      }
    });

    await t.test('MD2 (MD-16): gallery save buttons re-enable after a failed save and remain usable', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['md']);
      await patchPrefs(browser, optionsUrl, {
        md: { ...prev.md, enabled: true, saveDir: 'md-gal-fail', showProgressTab: false, delayMs: 0 },
      });
      try {
        await openFixture(page, `${fixtures.origin}/mass-download.html`);
        await page.bringToFront();
        await page.hover('#md-album');
        await waitForImage(page, fixtures.origin, { ...firstImage, path: '/album-one.png?n7=1' },
          'MD-16: Hovering album should show slide 1');
        await page.keyboard.press('a');
        await waitForPopup(page, 'MD-16: Gallery grid should open', s => s.galleryVisible && s.gallerySize === 3);

        await waitForCondition(page, () => {
          const root = document.querySelector('div.imagus')?.shadowRoot;
          const boxes = root?.querySelectorAll('#imagus-gallery input[type="checkbox"]');
          const saveSel = root?.querySelector('#imagus-gallery [data-md-action="save-selected"], #imagus-gallery button.md-save-selected');
          return Boolean(boxes && boxes.length === 3 && saveSel);
        });
        await delay(150);

        // Select item 2 (/album-two.png?n7=2) and force GET 404 so the save fails.
        const boxCenter = await page.evaluate(() => {
          const root = document.querySelector('div.imagus')?.shadowRoot;
          const el = root?.querySelectorAll('#imagus-gallery input[type="checkbox"]')[1];
          if (!el) return null;
          el.scrollIntoView({ block: 'nearest' });
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        assert(boxCenter && boxCenter.x > 0 && boxCenter.y > 0, 'MD-16: Checkbox 1 must have a clickable rect.');
        await page.mouse.click(boxCenter.x, boxCenter.y);
        await waitForCondition(page, () => {
          const root = document.querySelector('div.imagus')?.shadowRoot;
          const boxes = Array.from(root?.querySelectorAll('#imagus-gallery input[type="checkbox"]') || []);
          return boxes.length === 3 && !boxes[0].checked && boxes[1].checked && !boxes[2].checked;
        });

        const beforeIds = new Set(await withOptions(browser, optionsUrl, opt =>
          opt.evaluate(async () => (await window.browser.downloads.search({})).map(d => d.id))));
        fixtures.clearRequests();
        fixtures.setMdFailUrl('/album-two.png?n7=2');

        await page.bringToFront();
        const saveCenter = await page.evaluate(() => {
          const root = document.querySelector('div.imagus')?.shadowRoot;
          const btn = root?.querySelector('#imagus-gallery [data-md-action="save-selected"], #imagus-gallery button.md-save-selected');
          if (!btn) return null;
          btn.scrollIntoView({ block: 'nearest' });
          const r = btn.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        assert(saveCenter && saveCenter.x > 0 && saveCenter.y > 0, 'MD-16: Save selected button must be clickable.');
        await page.mouse.click(saveCenter.x, saveCenter.y);

        // Wait for the failed download attempt to finish as interrupted.
        const failedDl = await waitForDownload(browser, optionsUrl,
          'MD-16: Forced 404 gallery save should fail/interrupt /album-two.png?n7=2',
          d => !beforeIds.has(d.id) && d.url === `${fixtures.origin}/album-two.png?n7=2` && d.state === 'interrupted',
          10_000);
        assert.equal(failedDl.state, 'interrupted');

        // All MD gallery buttons must re-enable after the failure (no wedged saving lock).
        await page.bringToFront();
        await waitForCondition(page, () => {
          const root = document.querySelector('div.imagus')?.shadowRoot;
          const btns = Array.from(root?.querySelectorAll('#imagus-gallery [data-md-action], #imagus-gallery button') || []);
          return btns.length >= 3 && btns.every(b => !b.disabled);
        }, { timeout: 6_000 });

        // Clear the simulated failure and verify Save selected works immediately without reopening the gallery.
        fixtures.setMdFailUrl('');
        const stillChecked = await page.evaluate(() => {
          const root = document.querySelector('div.imagus')?.shadowRoot;
          return Boolean(root?.querySelectorAll('#imagus-gallery input[type="checkbox"]')[1]?.checked);
        });
        if (!stillChecked) {
          await page.mouse.click(boxCenter.x, boxCenter.y);
          await waitForCondition(page, () => {
            const root = document.querySelector('div.imagus')?.shadowRoot;
            return Boolean(root?.querySelectorAll('#imagus-gallery input[type="checkbox"]')[1]?.checked);
          });
        }
        const retryCenter = await page.evaluate(() => {
          const root = document.querySelector('div.imagus')?.shadowRoot;
          const btn = root?.querySelector('#imagus-gallery [data-md-action="save-selected"], #imagus-gallery button.md-save-selected');
          if (!btn || btn.disabled) return null;
          btn.scrollIntoView({ block: 'nearest' });
          const r = btn.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        assert(retryCenter && retryCenter.x > 0, 'MD-16: Save selected button must be enabled and clickable after failure.');
        await page.mouse.click(retryCenter.x, retryCenter.y);

        const recovered = await waitForDownload(browser, optionsUrl,
          'MD-16: Second Save selected click after failure should complete /album-two.png?n7=2 in md-gal-fail/',
          d => !beforeIds.has(d.id) && d.id !== failedDl.id &&
            d.url === `${fixtures.origin}/album-two.png?n7=2` &&
            d.state === 'complete' &&
            d.filename.replaceAll('\\', '/').includes('/md-gal-fail/'),
          10_000);
        assert.equal(recovered.state, 'complete');
      } finally {
        fixtures.setMdFailUrl('');
        await page.bringToFront().catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});
        await waitForPopup(page, 'Popup should hide after MD-16 check', s => !s.visible).catch(() => {});
        await patchPrefs(browser, optionsUrl, { md: prev.md });
      }
    });

    await t.test('B12 (F70): Options Save sends prefs_patch with keys.hz_open === "" and persists it in storage', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['hz', 'keys']);
      await withOptions(browser, optionsUrl, async options => {
        await options.evaluate(() => {
          window.__baimCapturedPatches = [];
          const origSend = window.browser.runtime.sendMessage.bind(window.browser.runtime);
          window.__baimOrigSend = origSend;
          window.browser.runtime.sendMessage = (msg, ...rest) => {
            if (msg?.cmd === 'prefs_patch') {
              window.__baimCapturedPatches.push(structuredClone(msg));
            }
            return origSend(msg, ...rest);
          };
        });
        try {
          await options.click('nav#nav_menu a[href="#settings"]');
          await options.waitForSelector('label.checkbox[for="hz_capWH"]', { visible: true });
          await options.click('label.checkbox[for="hz_capWH"]');
          await options.click('nav#nav_menu a[href="#tools"]');
          await options.waitForSelector('button[data-shortcut-action="clear"][data-shortcut-target="keys_flipH"]', { visible: true });
          await options.click('button[data-shortcut-action="clear"][data-shortcut-target="keys_flipH"]');
          await waitForCondition(options, () =>
            document.querySelector('#save_button')?.classList.contains('alert'));
          await options.click('#save_button');
          await waitForCondition(options, () =>
            !document.querySelector('#save_button')?.classList.contains('alert'));

          const captured = await options.evaluate(() => window.__baimCapturedPatches || []);
          const patchWithKeys = captured.find(p => p.patch && Object.hasOwn(p.patch, 'keys'));
          assert(patchWithKeys, `B12/F70: Options Save must send prefs_patch containing keys, saw ${JSON.stringify(captured)}`);
          assert.equal(patchWithKeys.patch.keys.hz_open, '',
            `B12/F70: Options Save prefs_patch must explicitly send keys.hz_open === "", got ${JSON.stringify(patchWithKeys.patch.keys.hz_open)}`);

          const stored = await options.evaluate(() => window.browser.storage.local.get('keys'));
          assert.equal(stored.keys?.hz_open, '',
            `B12/F70: Storage after Options Save must have keys.hz_open === "", got ${JSON.stringify(stored.keys?.hz_open)}`);
        } finally {
          await options.evaluate(() => {
            if (window.__baimOrigSend) {
              window.browser.runtime.sendMessage = window.__baimOrigSend;
              delete window.__baimOrigSend;
              delete window.__baimCapturedPatches;
            }
          }).catch(() => {});
        }
      });
      await patchPrefs(browser, optionsUrl, { hz: prev.hz, keys: prev.keys });
    });

    await t.test('B7: copy image enforces 50 MiB chunked cap, 100 MP pixel cap, and 3 s stalled video seek deadline with localized COPY_IMG_FAIL toast', baimFeatureOptions, async () => {
      const enMessages = JSON.parse(await readFile(join(directory, '_locales', 'en', 'messages.json'), 'utf8'));
      const copyFailText = enMessages.COPY_IMG_FAIL?.message || '';
      assert(copyFailText.length > 0, 'B7: en locale must define COPY_IMG_FAIL.');

      try {
        await openFixture(page, `${fixtures.origin}/v2-w1.html`);

        // 1. >50 MiB chunked stream with no Content-Length (70000x1 SVG falls through canvas.toBlob to fetchImageBlob).
        fixtures.resetB7();
        await clearClipboard(browser, optionsUrl);
        await page.bringToFront();
        await page.hover('#b7-chunked-link');
        await waitForPopup(page, 'B7: 70000x1 SVG fixture should open before copy attempt',
          s => s.visible && s.image?.visible && s.image.url.includes('/b7-oversized-chunked.svg'));
        await page.keyboard.press('i');
        const chunkedToast = await waitForPopup(page,
          `B7: >50 MiB chunked copy must show localized COPY_IMG_FAIL (${copyFailText})`,
          s => Boolean(s.toast && s.toast.includes(copyFailText)),
          8_000);
        assert(chunkedToast.toast.includes(copyFailText),
          `B7: Expected COPY_IMG_FAIL toast, got ${JSON.stringify(chunkedToast.toast)}`);
        const b7Stats = fixtures.getB7Stats();
        assert(b7Stats.gets >= 2, `B7: Expected fallback fetch GET #2 for chunked fixture, got ${JSON.stringify(b7Stats)}`);
        assert(b7Stats.bytesSent >= 50 * 1024 * 1024,
          `B7: Expected server to stream at least 50 MiB before abort, got ${JSON.stringify(b7Stats)}`);
        assert.equal(b7Stats.aborted, true,
          `B7: Client must abort oversized chunked stream before 60 MiB completion, got ${JSON.stringify(b7Stats)}`);
        const clipAfterChunked = await readClipboard(browser, optionsUrl);
        assert.equal(clipAfterChunked.pngMagic, false, 'B7: Over-50 MiB copy must not place a PNG on the clipboard.');
        await page.bringToFront();
        await page.hover('#outside');
        await waitForPopup(page, 'B7: Popup and toast should clear after chunked check',
          s => !s.visible && s.toast === '', 8_000);

        // 2. 120 MP PNG (12000x10000 1-bit PNG, ~14.6 KB) fails fast with COPY_IMG_FAIL and no hang.
        await clearClipboard(browser, optionsUrl);
        await page.bringToFront();
        await page.hover('#b7-100mp-link');
        await waitForPopup(page, 'B7: 120 MP PNG fixture should load metadata/popup before copy attempt',
          s => s.visible && s.image?.visible && s.image.url.includes('/b7-oversized-100mp.png'),
          8_000);
        const mpStart = performance.now();
        await page.keyboard.press('i');
        await waitForPopup(page,
          `B7: 120 MP PNG copy must show localized COPY_IMG_FAIL (${copyFailText}) quickly`,
          s => Boolean(s.toast && s.toast.includes(copyFailText)),
          5_000);
        const mpElapsed = performance.now() - mpStart;
        assert(mpElapsed < 4_500, `B7: 120 MP PNG copy should fail promptly without hanging, took ${mpElapsed.toFixed(0)}ms`);
        const clipAfter100Mp = await readClipboard(browser, optionsUrl);
        assert.equal(clipAfter100Mp.pngMagic, false, 'B7: Over-100 MP copy must not place a PNG on the clipboard.');
        await page.bringToFront();
        await page.hover('#outside');
        await waitForPopup(page, 'B7: Popup and toast should clear after 100 MP check',
          s => !s.visible && s.toast === '', 8_000);

        // 3. Stalled WebM video (readyState === 1 < 2) hits 3 s offscreen seek deadline and shows COPY_IMG_FAIL.
        await clearClipboard(browser, optionsUrl);
        await page.bringToFront();
        await page.hover('#b7-stalled-vid');
        await waitForPopup(page, 'B7: Stalled WebM fixture should open video popup with metadata only (readyState < 2)',
          s => s.visible && s.video?.visible && s.video.readyState < 2,
          8_000);
        const seekStart = performance.now();
        await page.keyboard.press('i');
        await waitForPopup(page,
          `B7: Stalled video seek must fail after 3 s deadline with localized COPY_IMG_FAIL (${copyFailText})`,
          s => Boolean(s.toast && s.toast.includes(copyFailText)),
          7_000);
        const seekElapsed = performance.now() - seekStart;
        assert(seekElapsed >= 2_500 && seekElapsed <= 6_500,
          `B7: Stalled video seek should hit ~3 s deadline (2.5-6.5 s), took ${seekElapsed.toFixed(0)}ms`);
        const clipAfterSeek = await readClipboard(browser, optionsUrl);
        assert.equal(clipAfterSeek.pngMagic, false, 'B7: Stalled video seek failure must not place a PNG on the clipboard.');
      } finally {
        await page.bringToFront().catch(() => {});
        await page.hover('#outside').catch(() => {});
        await waitForPopup(page, 'Popup should hide after B7 check', s => !s.visible).catch(() => {});
      }
    });

    await t.test('B8: custom hz.toolbarButtons containing K and U renders those buttons in custom order', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['hz']);
      await patchPrefs(browser, optionsUrl, {
        hz: { ...prev.hz, toolbarButtons: 'XUKSOZ' },
      });
      try {
        await openFixture(page, `${fixtures.origin}/w3-features.html`);
        await page.hover('#video-link-1');
        await waitForPopup(page, 'B8: Video popup should open before FZ',
          s => s.visible && s.video?.visible && s.video.readyState >= 2 && !s.video.error);
        await page.keyboard.press('Enter');
        await delay(200);

        const barInfo = await page.evaluate(() => {
          const root = document.querySelector('div.imagus')?.shadowRoot;
          const tbar = root?.querySelector('#imagus-toolbar');
          const buttons = Array.from(tbar?.querySelectorAll('button, [data-action], [role="button"]') || [])
            .map(el => ({
              action: el.dataset.action || '',
              title: el.getAttribute('title') || '',
              ariaLabel: el.getAttribute('aria-label') || '',
              hidden: getComputedStyle(el).display === 'none',
            }))
            .filter(b => !b.hidden);
          return {
            pipSupported: Boolean(document.pictureInPictureEnabled && HTMLVideoElement.prototype?.requestPictureInPicture),
            buttons,
          };
        });
        const actions = barInfo.buttons.map(b => b.action);
        const loopIdx = actions.findIndex(a => /loop/i.test(a));
        const pipIdx = actions.findIndex(a => /pip/i.test(a));
        const saveIdx = actions.findIndex(a => /save/i.test(a));
        const openIdx = actions.findIndex(a => /open/i.test(a));
        assert(loopIdx > 0, `B8: Custom layout XUKSOZ must render U (videoLoop) button, got ${JSON.stringify(barInfo.buttons)}`);
        assert(saveIdx > loopIdx && openIdx > saveIdx,
          `B8: Custom layout XUKSOZ must preserve button order (U before S before O), got ${JSON.stringify(actions)}`);
        if (barInfo.pipSupported) {
          assert(pipIdx > loopIdx && pipIdx < saveIdx,
            `B8: Where PiP is supported, custom layout XUKSOZ must render K (pip) between U and S, got ${JSON.stringify(actions)}`);
        }
        // Unrequested letters from the full 21-letter bar (e.g. rotL/rotR/flipH/flipV/gallery) must not appear.
        assert(!actions.some(a => /rot|flip|gallery|info/i.test(a)),
          `B8: Custom layout XUKSOZ must not render unrequested buttons, got ${JSON.stringify(actions)}`);
      } finally {
        await page.bringToFront().catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});
        await waitForPopup(page, 'Popup should hide after B8 check', s => !s.visible).catch(() => {});
        await patchPrefs(browser, optionsUrl, { hz: prev.hz });
      }
    });

    await t.test('B10: pressing I on video in strict-CSP S1 player frame copies a non-zero PNG to clipboard', baimFeatureOptions, async () => {
      await clearClipboard(browser, optionsUrl);
      try {
        await openFixture(page, `${fixtures.origin}/s1-default-none.html`);
        const s1Selector = (await browserSupportsH264Mse(page)) ? '#hls-link' : '#ext-vjs-webm-link';
        const deadline = performance.now() + 6_000;
        await page.hover(s1Selector);
        await waitForPopup(page, 'B10: Strict-CSP HLS link should open S1 player frame',
          s => s.visible && Boolean(s.playerFrame?.visible), 5_000);
        let currentTime = 0;
        while (performance.now() < deadline) {
          currentTime = await readPlayerFrameTime(browser);
          if (currentTime > 0.5) break;
          await delay(100);
        }
        assert(currentTime > 0.5, `B10: Expected S1 player video currentTime > 0.5 before capture, got ${currentTime}`);

        await page.bringToFront();
        await page.keyboard.press('i');
        const clip = await waitForClipboard(
          browser,
          'B10: Pressing I on S1 player frame video must put a non-zero PNG on the clipboard',
          c => c.pngMagic === true && c.pngBytes > 0,
          8_000,
          optionsUrl,
        );
        assert.equal(clip.pngMagic, true, 'B10: Clipboard must contain a valid PNG signature.');
        assert(clip.pngBytes > 0, `B10: Clipboard PNG must be non-zero size, got ${clip.pngBytes}`);
      } finally {
        await page.bringToFront().catch(() => {});
        await page.hover('#outside').catch(() => {});
        await waitForPopup(page, 'Popup should hide after B10 check', s => !s.visible).catch(() => {});
      }
    });

    await t.test('B12: Options Clear/Escape rebind, Reset shortcuts (keys-only), unblurred beforeunload guard, advanced search + empty state, and invalid grant save block', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['hz', 'keys', 'grants']);
      try {
        await withOptions(browser, optionsUrl, async options => {
          // 1. Clear hz_reset with the Clear button, then bind it to Escape again.
          await options.click('nav#nav_menu a[href="#tools"]');
          const clearResetSel = 'button[data-shortcut-action="clear"][data-shortcut-target="keys_hz-reset"]';
          await options.waitForSelector(clearResetSel, { visible: true });
          await options.click(clearResetSel);
          await waitForCondition(options, () => document.getElementById('keys_hz-reset')?.value === '');

          await options.click('#keys_hz-reset');
          await options.keyboard.press('Escape');
          await waitForCondition(options, () => document.getElementById('keys_hz-reset')?.value === 'Escape');

          // Also clear another shortcut so Reset shortcuts has a visible key delta to restore.
          const clearFlipSel = 'button[data-shortcut-action="clear"][data-shortcut-target="keys_flipH"]';
          await options.click(clearFlipSel);
          await waitForCondition(options, () => document.getElementById('keys_flipH')?.value === '');

          // 2. Unblurred edit on #hz_delay triggers #save_button.alert and cancelable beforeunload (F62).
          await options.click('nav#nav_menu a[href="#settings"]');
          await options.waitForSelector('#hz_delay', { visible: true });
          await options.click('#hz_delay');
          await options.keyboard.down('Control');
          await options.keyboard.press('a');
          await options.keyboard.up('Control');
          await options.keyboard.type('750');
          await waitForCondition(options, () =>
            document.getElementById('hz_delay')?.value === '750' &&
            document.getElementById('save_button')?.classList.contains('alert'));
          const beforeUnloadDirty = await options.evaluate(() => {
            const ev = new Event('beforeunload', { cancelable: true });
            window.dispatchEvent(ev);
            return ev.defaultPrevented;
          });
          assert.equal(beforeUnloadDirty, true,
            'B12/F62: Unblurred edit to #hz_delay must trigger beforeunload unsaved-changes guard.');

          // 3. "Reset shortcuts" restores only keys while keeping #hz_delay and dirty state (F63).
          await options.click('nav#nav_menu a[href="#tools"]');
          await options.waitForSelector('#shortcuts_reset_all', { visible: true });
          await options.click('#shortcuts_reset_all');
          await waitForCondition(options, () => Boolean(document.getElementById('keys_flipH')?.value));
          const afterResetState = await options.evaluate(() => {
            const ev = new Event('beforeunload', { cancelable: true });
            window.dispatchEvent(ev);
            return {
              flipH: document.getElementById('keys_flipH')?.value || '',
              hzReset: document.getElementById('keys_hz-reset')?.value || '',
              hzDelay: document.getElementById('hz_delay')?.value || '',
              saveDirty: Boolean(document.getElementById('save_button')?.classList.contains('alert')),
              beforeUnloadPrevented: ev.defaultPrevented,
            };
          });
          assert.equal(afterResetState.hzReset, 'Escape', 'B12: Reset shortcuts must keep hz_reset at Escape.');
          assert(afterResetState.flipH.length > 0, `B12: Reset shortcuts must restore cleared flipH, got ${JSON.stringify(afterResetState)}`);
          assert.equal(afterResetState.hzDelay, '750', 'B12/F63: Reset shortcuts must not alter non-key setting #hz_delay.');
          assert.equal(afterResetState.saveDirty, true, 'B12/F63: Reset shortcuts must preserve Save dirty indicator for #hz_delay.');
          assert.equal(afterResetState.beforeUnloadPrevented, true, 'B12/F63: Reset shortcuts must preserve beforeunload dirty guard.');

          // 4. Search finds an advanced row (#hz_scrollDelay) and shows localized empty state on no match.
          await options.click('nav#nav_menu a[href="#settings"]');
          const scrollLabel = await options.evaluate(() =>
            document.querySelector('label[for="hz_scrollDelay"]')?.textContent?.trim() || 'scroll');
          const searchWord = scrollLabel.split(/\s+/).find(w => w.length >= 4) || 'scroll';
          await options.click('#options_search');
          await options.keyboard.down('Control');
          await options.keyboard.press('a');
          await options.keyboard.up('Control');
          await options.keyboard.type(searchWord);
          await waitForCondition(options, () => {
            const input = document.getElementById('hz_scrollDelay');
            return Boolean(input && input.getClientRects().length > 0);
          });
          const emptyHiddenOnMatch = await options.evaluate(() => {
            const empty = document.getElementById('options_search_empty');
            return !empty || getComputedStyle(empty).display === 'none';
          });
          assert.equal(emptyHiddenOnMatch, true, 'B12: Empty search banner must stay hidden when advanced row matches.');

          await options.click('#options_search');
          await options.keyboard.down('Control');
          await options.keyboard.press('a');
          await options.keyboard.up('Control');
          await options.keyboard.type('zzz-baim-no-such-option-999');
          await waitForCondition(options, () => {
            const empty = document.getElementById('options_search_empty');
            return Boolean(empty && getComputedStyle(empty).display !== 'none' && empty.textContent.trim().length > 0);
          });
          await options.click('#clear_options_search');
          await waitForCondition(options, () => (document.getElementById('options_search')?.value || '') === '');

          // 5. Invalid ~~: regex grant highlights textarea with localized error and blocks Save (D16/F64).
          await options.click('nav#nav_menu a[href="#grants"]');
          await options.waitForSelector('#grants_rules', { visible: true });
          await options.evaluate(() => {
            const area = document.getElementById('grants_rules');
            area.value = '~~:[unclosed';
            area.dispatchEvent(new Event('input', { bubbles: true }));
            area.dispatchEvent(new Event('change', { bubbles: true }));
          });
          await waitForCondition(options, () => {
            const err = document.getElementById('grants_rules_error');
            return Boolean(err && getComputedStyle(err).display !== 'none' && err.textContent.trim().length > 0);
          });
          const grantUi = await options.evaluate(() => {
            const area = document.getElementById('grants_rules');
            const err = document.getElementById('grants_rules_error');
            return {
              invalidAttr: area?.getAttribute('aria-invalid') === 'true',
              invalidClass: area?.classList.contains('grant-invalid') || area?.classList.contains('invalid') || area?.classList.contains('error'),
              errText: err?.textContent?.trim() || '',
            };
          });
          assert(grantUi.invalidAttr || grantUi.invalidClass,
            `B12: Invalid grant textarea must be highlighted (aria-invalid or invalid class), got ${JSON.stringify(grantUi)}`);
          assert(!/SyntaxError|Unterminated character class/i.test(grantUi.errText),
            `B12/F64: Grant validation error must be localized without raw JS SyntaxError text, got ${JSON.stringify(grantUi.errText)}`);

          await options.click('#save_button');
          await delay(300);
          const blockedSave = await options.evaluate(async () => ({
            saveStillDirty: Boolean(document.getElementById('save_button')?.classList.contains('alert')),
            stored: await window.browser.storage.local.get('grants'),
          }));
          assert.equal(blockedSave.saveStillDirty, true, 'B12: Clicking Save with an invalid grant must be blocked.');
          assert(!JSON.stringify(blockedSave.stored.grants || []).includes('[unclosed'),
            `B12: Invalid grant must not be written to storage, got ${JSON.stringify(blockedSave.stored.grants)}`);
        });
      } finally {
        await patchPrefs(browser, optionsUrl, { hz: prev.hz, keys: prev.keys, grants: prev.grants ?? [] });
      }
    });

    await t.test('Q5: S1 player frame full-zoom key and wheel relay (speed, loop, volume)', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['hz', 'keys']);
      await patchPrefs(browser, optionsUrl, {
        hz: { ...prev.hz, wheelVolume: true, mediaVolume: 40 },
        keys: { ...prev.keys, videoLoop: 'Alt+Shift+V' },
      });
      try {
        await openFixture(page, `${fixtures.origin}/s1-default-none.html`);
        const s1Selector = (await browserSupportsH264Mse(page)) ? '#hls-link' : '#ext-vjs-webm-link';
        const deadline = performance.now() + 6_000;
        await page.hover(s1Selector);
        await waitForPopup(page, 'Q5: Strict-CSP HLS should open S1 player frame',
          s => s.visible && Boolean(s.playerFrame?.visible), 5_000);
        let ready = null;
        while (performance.now() < deadline) {
          ready = await inspectPlayerFrameVideo(browser);
          if (ready && ready.currentTime > 0.3) break;
          await delay(100);
        }
        assert(ready && ready.currentTime > 0.3, `Q5: S1 player video should advance before FZ, got ${JSON.stringify(ready)}`);

        // Enter Full Zoom and focus inside the extension player iframe so input originates in-frame.
        await page.keyboard.press('Enter');
        await delay(250);
        const fzState = await page.evaluate(inspectPopup);
        const rect = fzState.playerFrame?.rect;
        assert(rect && rect.width > 50 && rect.height > 50,
          `Q5: Expected visible player frame rect in FZ, got ${JSON.stringify(fzState.playerFrame)}`);
        const clickX = rect.left + rect.width * 0.5;
        const clickY = rect.top + rect.height * 0.3;
        await page.mouse.click(clickX, clickY);
        await delay(150);

        const before = await inspectPlayerFrameVideo(browser);
        assert(before, 'Q5: Could not inspect video inside S1 player frame.');

        // Speed up (]) -> 1.25x, reset (\) -> 1.0x.
        await page.keyboard.press(']');
        let afterUp = null;
        const speedUpDeadline = performance.now() + 3_000;
        while (performance.now() < speedUpDeadline) {
          afterUp = await inspectPlayerFrameVideo(browser);
          if (afterUp && Math.abs(afterUp.playbackRate - 1.25) <= 0.02) break;
          await delay(80);
        }
        assert(afterUp && Math.abs(afterUp.playbackRate - 1.25) <= 0.02,
          `Q5: Speed key ] inside S1 FZ frame must set playbackRate=1.25, got ${JSON.stringify(afterUp)}`);

        await page.keyboard.press('\\');
        let afterReset = null;
        const speedResetDeadline = performance.now() + 3_000;
        while (performance.now() < speedResetDeadline) {
          afterReset = await inspectPlayerFrameVideo(browser);
          if (afterReset && Math.abs(afterReset.playbackRate - 1) <= 0.02) break;
          await delay(80);
        }
        assert(afterReset && Math.abs(afterReset.playbackRate - 1) <= 0.02,
          `Q5: Speed reset \\ inside S1 FZ frame must restore playbackRate=1, got ${JSON.stringify(afterReset)}`);

        // Volume up key (ArrowUp) inside focused S1 FZ frame raises volume.
        const volBeforeKey = afterReset.volume;
        await page.keyboard.press('ArrowUp');
        let afterVolKey = null;
        const volKeyDeadline = performance.now() + 3_000;
        while (performance.now() < volKeyDeadline) {
          afterVolKey = await inspectPlayerFrameVideo(browser);
          if (afterVolKey && afterVolKey.volume > volBeforeKey) break;
          await delay(80);
        }
        assert(afterVolKey && afterVolKey.volume > volBeforeKey,
          `Q5: Volume key ArrowUp inside S1 FZ frame must raise volume (${volBeforeKey} -> ${afterVolKey?.volume})`);

        // Loop toggle (Alt+Shift+V).
        await page.keyboard.down('Alt');
        await page.keyboard.down('Shift');
        await page.keyboard.press('V');
        await page.keyboard.up('Shift');
        await page.keyboard.up('Alt');
        let afterLoop = null;
        const loopDeadline = performance.now() + 3_000;
        while (performance.now() < loopDeadline) {
          afterLoop = await inspectPlayerFrameVideo(browser);
          if (afterLoop && afterLoop.loop === !before.loop) break;
          await delay(80);
        }
        assert.equal(afterLoop?.loop, !before.loop,
          `Q5: Loop shortcut inside S1 FZ frame must toggle video.loop (${before.loop} -> ${!before.loop}), got ${JSON.stringify(afterLoop)}`);

        // Wheel relay in FZ over S1 player frame: Ctrl+wheel raises volume, plain wheel zooms popup.
        const volBefore = afterLoop.volume;
        await page.mouse.move(clickX, clickY);
        await page.keyboard.down('Control');
        await page.mouse.wheel({ deltaY: -120 });
        await page.keyboard.up('Control');
        let afterWheel = null;
        const wheelDeadline = performance.now() + 3_000;
        while (performance.now() < wheelDeadline) {
          afterWheel = await inspectPlayerFrameVideo(browser);
          if (afterWheel && afterWheel.volume > volBefore) break;
          await delay(80);
        }
        assert(afterWheel && afterWheel.volume > volBefore,
          `Q5: Ctrl+wheel-up over S1 FZ frame must relay and raise volume (${volBefore} -> ${afterWheel?.volume})`);

        const popupWBefore = (await page.evaluate(inspectPopup)).popupRect.width;
        await page.mouse.move(clickX, clickY);
        await page.mouse.wheel({ deltaY: -120 });
        await waitForPopup(page,
          'Q5: Plain wheel-up over S1 FZ frame must relay and zoom the popup',
          s => s.visible && s.popupRect.width > popupWBefore,
          3_000);
      } finally {
        await page.bringToFront().catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});
        await waitForPopup(page, 'Popup should hide after Q5 FZ relay check', s => !s.visible).catch(() => {});
        await patchPrefs(browser, optionsUrl, { hz: prev.hz, keys: prev.keys });
      }
    });

    await t.test('Q5 (F50): hz.delay=1500 delays video hover cleanly and plays native WebM and S1 HLS without error', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['hz']);
      await patchPrefs(browser, optionsUrl, { hz: { ...prev.hz, delay: 1500 } });
      try {
        // 1. Native WebM video hover with 1500 ms delay.
        await openFixture(page, `${fixtures.origin}/w3-features.html`);
        const t0 = performance.now();
        await page.hover('#video-link-1');
        await delay(700);
        const midNative = await page.evaluate(inspectPopup);
        assert.equal(midNative.visible, false, 'Q5/F50: Video popup must stay hidden during hz.delay=1500.');
        const nativePlaying = await waitForPopup(page,
          'Q5/F50: Native WebM video should open and play cleanly after hz.delay=1500',
          s => s.visible && s.video?.visible && s.video.readyState >= 2 && !s.video.error,
          6_000);
        const nativeElapsed = performance.now() - t0;
        assert(nativeElapsed >= 1_100, `Q5/F50: Native video opened too early for hz.delay=1500 (${nativeElapsed.toFixed(0)}ms)`);
        assert.equal(nativePlaying.toast, '', `Q5/F50: Native video with hz.delay=1500 must show no error toast, got ${JSON.stringify(nativePlaying.toast)}`);
        await page.hover('#outside');
        await waitForPopup(page, 'Popup should hide after Q5/F50 native video check', s => !s.visible);

        // 2. Strict-CSP S1 video hover with 1500 ms delay.
        await openFixture(page, `${fixtures.origin}/s1-default-none.html`);
        const s1Selector = (await browserSupportsH264Mse(page)) ? '#hls-link' : '#ext-vjs-webm-link';
        const t1 = performance.now();
        await page.hover(s1Selector);
        await delay(700);
        const midS1 = await page.evaluate(inspectPopup);
        assert.equal(midS1.visible, false, 'Q5/F50: S1 HLS popup must stay hidden during hz.delay=1500.');
        await waitForPopup(page,
          'Q5/F50: S1 HLS player frame should open after hz.delay=1500',
          s => s.visible && Boolean(s.playerFrame?.visible),
          6_000);
        const s1OpenElapsed = performance.now() - t1;
        assert(s1OpenElapsed >= 1_100, `Q5/F50: S1 HLS frame opened too early for hz.delay=1500 (${s1OpenElapsed.toFixed(0)}ms)`);
        const s1PlayDeadline = performance.now() + 5_000;
        let s1Time = 0;
        while (performance.now() < s1PlayDeadline) {
          s1Time = await readPlayerFrameTime(browser);
          if (s1Time > 0.2) break;
          await delay(100);
        }
        assert(s1Time > 0.2, `Q5/F50: S1 HLS video must play after hz.delay=1500, got currentTime=${s1Time}`);
        const s1State = await page.evaluate(inspectPopup);
        assert.equal(s1State.toast, '', `Q5/F50: S1 HLS with hz.delay=1500 must show no error toast, got ${JSON.stringify(s1State.toast)}`);
        await page.hover('#outside');
        await waitForPopup(page, 'Popup should hide after Q5/F50 S1 check', s => !s.visible);
      } finally {
        await page.hover('#outside').catch(() => {});
        await waitForPopup(page, 'Popup should hide after Q5/F50 check', s => !s.visible).catch(() => {});
        await patchPrefs(browser, optionsUrl, { hz: prev.hz });
      }
    });

    await t.test('B2 (F80/F81): synthetic (isTrusted=false) keys and clicks trigger no side effects while trusted keys and clicks still work', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['hz', 'keys', 'grants']);
      await patchPrefs(browser, optionsUrl, {
        keys: { ...prev.keys, hz_grants: 'Alt+Shift+G' },
        grants: [],
      });
      const opt = await openOptions(browser, optionsUrl);
      try {
        await clearClipboard(browser, optionsUrl);
        await openFixture(page, `${fixtures.origin}/v2-w1.html`);
        const beforeDownloads = new Set(await opt.evaluate(async () =>
          (await window.browser.downloads.search({})).map(d => d.id)));
        const beforeTabIds = new Set(await opt.evaluate(async () =>
          (await window.browser.tabs.query({})).map(tb => tb.id)));

        await page.bringToFront();
        await page.hover('#thumbnail');
        await waitForImage(page, fixtures.origin, largeImage, 'B2: Popup should open before synthetic input');

        // Dispatch synthetic (isTrusted=false) keys for save, open, copy, copyImg, history, quick-grant, and pref writes.
        await page.evaluate(() => {
          const dispatches = [
            new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }),
            new KeyboardEvent('keydown', { key: 'o', bubbles: true, cancelable: true }),
            new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true, cancelable: true }),
            new KeyboardEvent('keydown', { key: 'i', bubbles: true, cancelable: true }),
            new KeyboardEvent('keydown', { key: 'h', bubbles: true, cancelable: true }),
            new KeyboardEvent('keydown', { key: 'G', altKey: true, shiftKey: true, bubbles: true, cancelable: true }),
            new KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true }),
            new KeyboardEvent('keydown', { key: '`', bubbles: true, cancelable: true }),
            new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
          ];
          for (const ev of dispatches) window.dispatchEvent(ev);
        });
        await delay(350);

        const afterKeyDownloads = (await opt.evaluate(async () =>
          (await window.browser.downloads.search({})).map(d => d.id)))
          .filter(id => !beforeDownloads.has(id));
        const afterKeyTabs = (await opt.evaluate(async () =>
          (await window.browser.tabs.query({})).map(tb => ({ id: tb.id, url: tb.url || tb.pendingUrl || '' }))))
          .filter(tb => !beforeTabIds.has(tb.id));
        const afterKeyPrefs = await opt.evaluate(() =>
          window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['hz', 'grants'] }));
        const popupAfterSynthKeys = await page.evaluate(inspectPopup);

        assert.equal(afterKeyDownloads.length, 0, 'B2: Synthetic Ctrl+S must trigger 0 downloads.');
        assert.equal(afterKeyTabs.length, 0, `B2: Synthetic O must open 0 new tabs, saw ${JSON.stringify(afterKeyTabs)}`);
        assert.deepEqual(afterKeyPrefs.grants || [], [], 'B2: Synthetic Alt+Shift+G must not mutate grants.');
        assert.equal(afterKeyPrefs.hz.fullspace, prev.hz.fullspace, 'B2: Synthetic F must not write hz.fullspace.');
        assert.equal(afterKeyPrefs.hz.scaleUp, prev.hz.scaleUp, 'B2: Synthetic ` must not write hz.scaleUp.');
        assert.equal(popupAfterSynthKeys.visible, true, 'B2: Synthetic Escape must not dismiss the popup.');
        assert.equal(popupAfterSynthKeys.toast, '', `B2: Synthetic H/I/Ctrl+C must not show action toasts, got ${JSON.stringify(popupAfterSynthKeys.toast)}`);

        const clipAfterSynth = await readClipboard(browser, optionsUrl);
        assert.equal(clipAfterSynth.text, '', 'B2: Synthetic Ctrl+C must not write URL to clipboard.');
        assert.equal(clipAfterSynth.pngMagic, false, 'B2: Synthetic I must not write PNG to clipboard.');

        // Enter FZ via trusted Enter, then verify synthetic clicks on popup (fzClickAct) and toolbar are ignored.
        await page.bringToFront();
        await page.keyboard.press('Enter');
        await delay(200);
        await page.evaluate(() => {
          const root = document.querySelector('div.imagus')?.shadowRoot;
          const popup = root?.querySelector('#imagus-popup');
          const img = popup?.querySelector(':scope > img.content');
          const tbarBtns = root?.querySelectorAll('#imagus-toolbar button, #imagus-toolbar [data-action]') || [];
          img?.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true, cancelable: true }));
          popup?.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true, cancelable: true }));
          for (const btn of tbarBtns) btn.click();
        });
        await delay(250);
        const afterSynthFz = await page.evaluate(inspectPopup);
        const prefsAfterSynthFz = await opt.evaluate(() =>
          window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['hz'] }));
        assert.equal(afterSynthFz.visible, true, 'B2: Synthetic click on FZ popup/image must not close Full Zoom.');
        assert.equal(afterSynthFz.infoVisible, false, 'B2: Synthetic toolbar clicks must not toggle info panel.');
        assert.equal(prefsAfterSynthFz.hz.scaleUp, prev.hz.scaleUp, 'B2: Synthetic toolbar clicks must not mutate hz.scaleUp.');

        // Trusted Ctrl+C still copies URL.
        await page.bringToFront();
        await page.keyboard.down('Control');
        await page.keyboard.press('c');
        await page.keyboard.up('Control');
        await waitForClipboard(browser, 'B2: Trusted Ctrl+C must still copy image URL',
          c => c.text === `${fixtures.origin}/large.png`, timeout, optionsUrl);

        await page.bringToFront();
        await page.keyboard.press('Escape');
        await waitForPopup(page, 'B2: Trusted Escape must close FZ popup', s => !s.visible);

        // Synthetic galleryClick on album thumbnail must be ignored; real trusted click selects image 2.
        await openFixture(page, fixtures.origin);
        await page.hover('#album');
        await waitForImage(page, fixtures.origin, firstImage, 'B2: Hovering album should open slide 1');
        await page.keyboard.press('a');
        await waitForPopup(page, 'B2: Gallery grid should open for click-guard check',
          s => s.galleryVisible && s.gallerySize === 2);
        await page.evaluate(() => {
          const thumb2 = document.querySelector('div.imagus')?.shadowRoot?.querySelector('#imagus-gallery img[data-idx="2"]');
          thumb2?.click();
        });
        await delay(250);
        const afterSynthGallery = await page.evaluate(inspectPopup);
        assert.equal(afterSynthGallery.galleryVisible, true, 'B2: Synthetic gallery thumbnail click must not select/close gallery.');
        assert.equal(afterSynthGallery.albumCount, '1 / 2', 'B2: Synthetic gallery click must not change active album index.');

        const thumb2Loc = 'div.imagus >>> #imagus-gallery img[data-idx="2"]';
        await page.hover(thumb2Loc);
        await page.locator(thumb2Loc).click();
        const afterTrustedGallery = await waitForImage(page, fixtures.origin, secondImage,
          'B2: Trusted gallery thumbnail click must still select image 2');
        assert.equal(afterTrustedGallery.galleryVisible, false);
        assert.equal(afterTrustedGallery.albumCount, '2 / 2');
      } finally {
        await opt.close().catch(() => {});
        await page.bringToFront().catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});
        await page.hover('#outside').catch(() => {});
        await waitForPopup(page, 'Popup should hide after B2 check', s => !s.visible).catch(() => {});
        await patchPrefs(browser, optionsUrl, { hz: prev.hz, keys: prev.keys, grants: prev.grants ?? [] });
      }
    });

    await t.test('B3 (F81): sieve reorder during an in-flight resolve retries with fresh sieveRev and never resolves through another rule', baimFeatureOptions, async () => {
      // Open Options BEFORE hovering so background prefs_patch does not hide/blur the fixture page (F81).
      const opt = await openOptions(browser, optionsUrl);
      const prev = await opt.evaluate(() => window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['sieve'] }));
      let release = null;
      try {
        await openFixture(page, `${fixtures.origin}/v2-w1.html`);
        fixtures.clearRequests();
        let reqSeenResolve;
        const reqSeen = new Promise(r => { reqSeenResolve = r; });
        release = fixtures.deferB3Resolve(() => reqSeenResolve());

        await page.hover('#b3-slow-link');
        await Promise.race([
          reqSeen,
          delay(5_000).then(() => assert.fail('B3: Timed out waiting for in-flight /b3-slow request')),
        ]);

        // Swap order of _BAIM_E2E_B3_A and _BAIM_E2E_B3_B via background Options tab while resolve is in flight.
        const entries = Object.entries(prev.sieve);
        const idxA = entries.findIndex(([k]) => k === '_BAIM_E2E_B3_A');
        const idxB = entries.findIndex(([k]) => k === '_BAIM_E2E_B3_B');
        assert(idxA >= 0 && idxB >= 0, 'B3: Fixture sieve rules _BAIM_E2E_B3_A/B must exist.');
        [entries[idxA], entries[idxB]] = [entries[idxB], entries[idxA]];
        const patchRes = await opt.evaluate(
          sieve => window.browser.runtime.sendMessage({ cmd: 'prefs_patch', patch: { sieve } }),
          Object.fromEntries(entries),
        );
        assert.equal(patchRes?.ok, true, `B3: Background sieve reorder failed: ${JSON.stringify(patchRes)}`);
        await delay(100);

        release();
        release = null;
        const shown = await waitForPopup(page,
          'B3: Reordering sieve during in-flight resolve must retry and resolve through _BAIM_E2E_B3_A (never B)',
          s => s.visible && s.image?.visible && s.image.url.includes('/album-one.png?rule=A'),
          8_000);
        assert(!shown.image.url.includes('rule=B'),
          `B3: Stale rule index must never execute _BAIM_E2E_B3_B, got ${shown.image.url}`);
        const b3Requests = fixtures.requests.filter(r => r.pathname === '/b3-slow');
        assert(b3Requests.length >= 2,
          `B3: Stale in-flight resolve must trigger a fresh retry request without a second mouse move, saw ${b3Requests.length} /b3-slow request(s)`);
      } finally {
        release?.();
        await opt.evaluate(
          sieve => window.browser.runtime.sendMessage({ cmd: 'prefs_patch', patch: { sieve } }),
          prev.sieve,
        ).catch(() => {});
        await opt.close().catch(() => {});
        await page.bringToFront().catch(() => {});
        await page.hover('#outside').catch(() => {});
        await waitForPopup(page, 'Popup should hide after B3 check', s => !s.visible).catch(() => {});
      }
    });

    await t.test('B6: preload-all queue stays <= 500 unique nodes with visible first and detached nodes dropped under 3x2000 DOM churn', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['hz']);
      await patchPrefs(browser, optionsUrl, { hz: { ...prev.hz, preload: 3 } });
      try {
        await openFixture(page, `${fixtures.origin}/v2-w1.html`);
        await page.evaluate(() => {
          const box = document.getElementById('b6-container');
          for (let round = 0; round < 3; round++) {
            box.textContent = '';
            const frag = document.createDocumentFragment();
            for (let i = 0; i < 2000; i++) {
              const a = document.createElement('a');
              a.href = `/b6-img/${round}-${i}.png`;
              a.textContent = `img-${i}`;
              if (i >= 10) a.style.cssText = 'position:absolute;top:5000px;left:0';
              frag.appendChild(a);
            }
            box.appendChild(frag);
          }
        });
        await delay(250);
        await page.hover('#b6-probe-link');
        await waitForImage(page, fixtures.origin, largeImage, 'B6: Probe rule should resolve /large.png');
        const probeRaw = await page.evaluate(() => document.documentElement.dataset.baimB6Queue || '');
        assert(probeRaw.length > 0, 'B6: Probe rule did not record dataset.baimB6Queue.');
        const probe = JSON.parse(probeRaw);
        assert.equal(typeof probe.total, 'number',
          `B6: Expected structured { visible, deferred, total } preload queue, got ${probeRaw}`);
        assert(probe.total <= 500, `B6: Preload queue must be bounded to <= 500 nodes, got ${probeRaw}`);
        assert(probe.visible > 0, `B6: Visible candidates must be prioritized first, got ${probeRaw}`);
        assert.equal(probe.visibleConnected, true, `B6: Detached nodes must not remain in visible preload queue, got ${probeRaw}`);
        assert.equal(probe.deferredConnected, true, `B6: Detached nodes must not remain in deferred preload queue, got ${probeRaw}`);
      } finally {
        await page.hover('#outside').catch(() => {});
        await waitForPopup(page, 'Popup should hide after B6 check', s => !s.visible).catch(() => {});
        await patchPrefs(browser, optionsUrl, { hz: prev.hz });
      }
    });

    await t.test('N24 popup (F83): toast status live region, WCAG AA contrast, keyboard gallery pick, and Escape focus return', baimFeatureOptions, async () => {
      const enMessages = JSON.parse(await readFile(join(directory, '_locales', 'en', 'messages.json'), 'utf8'));
      const galleryLabel = enMessages.GALLERY?.message || 'Gallery';
      const prev = await getPrefs(browser, optionsUrl, ['ui']);

      // In-page WCAG 2.1 contrast helper supporting shadow roots, linear-gradient backgrounds, and alpha compositing.
      const measurePopupContrast = () => {
        function parseRgba(str) {
          const m = /rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i.exec(str || '');
          if (!m) return null;
          let a = 1;
          if (m[4] !== undefined) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
          return [Number(m[1]), Number(m[2]), Number(m[3]), Number.isFinite(a) ? a : 1];
        }
        function parseGradientStops(bgImage) {
          if (!bgImage || bgImage === 'none' || !bgImage.includes('gradient')) return [];
          const out = [];
          for (const m of bgImage.matchAll(/rgba?\(\s*[\d.]+\s*[,\s]\s*[\d.]+\s*[,\s]\s*[\d.]+(?:\s*[,/]\s*[\d.]+%?)?\s*\)/gi)) {
            const c = parseRgba(m[0]);
            if (c && c[3] > 0) out.push(c);
          }
          return out;
        }
        function composite(fg, bg) {
          const a = fg[3];
          return [
            fg[0] * a + bg[0] * (1 - a),
            fg[1] * a + bg[1] * (1 - a),
            fg[2] * a + bg[2] * (1 - a),
            1,
          ];
        }
        function luminance([r, g, b]) {
          const lin = c => {
            const s = c / 255;
            return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
          };
          return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
        }
        function effectiveBgs(el, fallback) {
          const layerSets = [];
          let cur = el;
          while (cur) {
            if (cur.nodeType === 1) {
              const cs = getComputedStyle(cur);
              const bg = parseRgba(cs.backgroundColor);
              const stops = parseGradientStops(cs.backgroundImage);
              if (stops.length > 0) {
                layerSets.push(stops);
                if (stops.every(c => c[3] >= 0.999)) break;
              } else if (bg && bg[3] > 0) {
                layerSets.push([bg]);
                if (bg[3] >= 0.999) break;
              }
              cur = cur.parentElement || cur.getRootNode()?.host || null;
            } else {
              cur = null;
            }
          }
          let acc = [fallback];
          for (let i = layerSets.length - 1; i >= 0; i--) {
            const next = [];
            for (const base of acc) {
              for (const top of layerSets[i]) next.push(composite(top, base));
            }
            acc = next.slice(0, 8);
          }
          return acc;
        }
        function contrastOf(el, fallbackBg) {
          if (!el) return null;
          const fgRaw = parseRgba(getComputedStyle(el).color);
          if (!fgRaw) return null;
          const bgs = effectiveBgs(el, fallbackBg);
          let minRatio = Infinity;
          for (const bg of bgs) {
            const fg = composite(fgRaw, bg);
            const l1 = luminance(fg);
            const l2 = luminance(bg);
            const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
            if (ratio < minRatio) minRatio = ratio;
          }
          return Number.isFinite(minRatio) ? minRatio : null;
        }

        const host = document.querySelector('div.imagus');
        const root = host?.shadowRoot;
        const isDark = host?.dataset?.theme === 'dark';
        const fallbackBg = isDark ? [24, 24, 24, 1] : [255, 255, 255, 1];
        const msgArea = root?.querySelector('#imagus-message-area');
        const msgItem = msgArea?.querySelector('.imagus-message');
        const caption = root?.querySelector('#imagus-caption');
        const toolbarBtn = root?.querySelector('#imagus-toolbar button, #imagus-toolbar [data-action]');
        const infoEl = root?.querySelector('#imagus-info, .imagus-info');
        return {
          theme: host?.dataset?.theme || '',
          msgAreaAttrs: msgArea ? {
            role: msgArea.getAttribute('role'),
            ariaLive: msgArea.getAttribute('aria-live'),
            ariaAtomic: msgArea.getAttribute('aria-atomic'),
          } : null,
          msgItemRole: msgItem?.getAttribute('role') ?? null,
          toastContrast: contrastOf(msgItem, fallbackBg),
          captionContrast: contrastOf(caption, fallbackBg),
          toolbarContrast: contrastOf(toolbarBtn, fallbackBg),
          infoContrast: contrastOf(infoEl, fallbackBg),
        };
      };

      try {
        for (const theme of ['light', 'dark']) {
          await patchPrefs(browser, optionsUrl, { ui: { ...prev.ui, theme } });
          await openFixture(page, `${fixtures.origin}/index.html`);
          await page.hover('#album');
          await waitForImage(page, fixtures.origin, firstImage, `N24 popup (${theme}): #album should open`);
          await page.keyboard.press('Enter');
          await waitForCondition(page, async () => {
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
            const root = document.querySelector('div.imagus')?.shadowRoot;
            const popup = root?.querySelector('#imagus-popup');
            const tbar = root?.querySelector('#imagus-toolbar');
            return Boolean(
              popup?.classList.contains('fz') &&
              popup.getAnimations().length === 0 &&
              tbar && tbar.getBoundingClientRect().width > 0,
            );
          });
          // Expand collapsed toolbar by hovering it once its FZ transition has settled.
          await page.hover('div.imagus >>> #imagus-toolbar');
          await waitForCondition(page, () => {
            const tbar = document.querySelector('div.imagus')?.shadowRoot?.querySelector('#imagus-toolbar');
            return Boolean(tbar && tbar.getBoundingClientRect().width > 100);
          });
          const infoCenter = await page.evaluate(() => {
            const root = document.querySelector('div.imagus')?.shadowRoot;
            const btn = root?.querySelector('#imagus-toolbar [data-action="infoToggle"], #imagus-toolbar [data-action*="info"]');
            if (!btn) return null;
            const r = btn.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          });
          assert(infoCenter && infoCenter.x > 0, `N24 popup (${theme}): expected infoToggle button in FZ toolbar.`);
          await page.mouse.click(infoCenter.x, infoCenter.y);
          await waitForPopup(page, `N24 popup (${theme}): info panel should become visible`, s => s.infoVisible);

          await page.keyboard.down('Control');
          await page.keyboard.press('c');
          await page.keyboard.up('Control');
          await waitForPopup(page, `N24 popup (${theme}): Ctrl+C toast should appear`, s => Boolean(s.toast));

          const a11y = await page.evaluate(measurePopupContrast);
          assert.deepEqual(a11y.msgAreaAttrs, { role: 'status', ariaLive: 'polite', ariaAtomic: 'false' },
            `N24 popup (${theme}): #imagus-message-area must be a polite status live region, got ${JSON.stringify(a11y.msgAreaAttrs)}`);
          assert.equal(a11y.msgItemRole, null,
            `N24 popup/F84 (${theme}): individual .imagus-message <p> must not carry nested role="status", got ${JSON.stringify(a11y.msgItemRole)}`);
          for (const [label, ratio] of [
            ['toast', a11y.toastContrast],
            ['caption', a11y.captionContrast],
            ['toolbar', a11y.toolbarContrast],
            ['info', a11y.infoContrast],
          ]) {
            assert(typeof ratio === 'number' && ratio >= 4.5,
              `N24 popup (${theme}): ${label} WCAG AA contrast must be >= 4.5:1, got ${ratio?.toFixed?.(2)}`);
          }

          await page.keyboard.press('Escape');
          await waitForPopup(page, `N24 popup (${theme}): Escape should close popup`, s => !s.visible);
        }

        // Keyboard gallery navigation, picking, untrusted guard, and focus return (F83 / #696).
        await patchPrefs(browser, optionsUrl, { ui: prev.ui });
        await openFixture(page, `${fixtures.origin}/index.html`);
        await page.evaluate(() => document.getElementById('outside')?.focus());
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'outside',
          'N24 popup: #outside must hold focus before opening gallery.');

        await page.hover('#album');
        await waitForImage(page, fixtures.origin, firstImage, 'N24 popup: hovering #album should show image 1');
        await page.keyboard.press('a');
        await waitForPopup(page, 'N24 popup: pressing a should open gallery', s => s.galleryVisible && s.gallerySize === 2);

        const getGalleryState = () => page.evaluate(() => {
          const root = document.querySelector('div.imagus')?.shadowRoot;
          const gallery = root?.querySelector('#imagus-gallery');
          const active = root?.activeElement;
          const tiles = Array.from(gallery?.querySelectorAll('[data-idx]') || []).map(el => ({
            idx: el.dataset.idx,
            role: el.getAttribute('role'),
            tabIndex: el.getAttribute('tabindex'),
            ariaLabel: el.getAttribute('aria-label') || '',
          }));
          return {
            galleryRole: gallery?.getAttribute('role') || '',
            galleryAriaLabel: gallery?.getAttribute('aria-label') || '',
            focusedIdx: active?.dataset?.idx || '',
            tiles,
          };
        });

        const initial = await getGalleryState();
        assert.equal(initial.galleryRole, 'region', 'N24 popup: #imagus-gallery must expose role="region".');
        assert.equal(initial.galleryAriaLabel, galleryLabel,
          `N24 popup: #imagus-gallery aria-label must match localized GALLERY (${galleryLabel}), got ${JSON.stringify(initial.galleryAriaLabel)}`);
        assert.equal(initial.focusedIdx, '1',
          `N24 popup: Opening gallery must focus active tile data-idx="1", got ${JSON.stringify(initial)}`);
        assert.deepEqual(initial.tiles, [
          { idx: '1', role: 'button', tabIndex: '0', ariaLabel: `${galleryLabel} 1 / 2: Orange` },
          { idx: '2', role: 'button', tabIndex: '0', ariaLabel: `${galleryLabel} 2 / 2: Green` },
        ], `N24 popup: Gallery tiles must expose button role, tabindex=0, and localized aria-labels, got ${JSON.stringify(initial.tiles)}`);

        // ArrowRight -> 2, Home -> 1, End -> 2, ArrowLeft -> 1, Tab -> 2.
        await page.keyboard.press('ArrowRight');
        await waitForCondition(page, () => document.querySelector('div.imagus')?.shadowRoot?.activeElement?.dataset?.idx === '2');
        await page.keyboard.press('Home');
        await waitForCondition(page, () => document.querySelector('div.imagus')?.shadowRoot?.activeElement?.dataset?.idx === '1');
        await page.keyboard.press('End');
        await waitForCondition(page, () => document.querySelector('div.imagus')?.shadowRoot?.activeElement?.dataset?.idx === '2');
        await page.keyboard.press('ArrowLeft');
        await waitForCondition(page, () => document.querySelector('div.imagus')?.shadowRoot?.activeElement?.dataset?.idx === '1');
        await page.keyboard.press('Tab');
        await waitForCondition(page, () => document.querySelector('div.imagus')?.shadowRoot?.activeElement?.dataset?.idx === '2');

        // Untrusted synthetic Enter on focused tile must be ignored.
        await page.evaluate(() => {
          const active = document.querySelector('div.imagus')?.shadowRoot?.activeElement;
          active?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
        });
        await delay(150);
        const afterSynthetic = await page.evaluate(inspectPopup);
        assert.equal(afterSynthetic.galleryVisible, true, 'N24 popup: Untrusted Enter must not pick gallery tile.');

        // Trusted Enter picks tile 2 ("2 / 2", album-two.png).
        await page.keyboard.press('Enter');
        const pickedEnter = await waitForImage(page, fixtures.origin, secondImage,
          'N24 popup: Trusted Enter on tile 2 should display album-two.png');
        assert.equal(pickedEnter.galleryVisible, false, 'N24 popup: Picking with Enter should close gallery.');
        assert.equal(pickedEnter.albumCount, '2 / 2', 'N24 popup: Picking tile 2 should update counter to 2 / 2.');

        // Reopen gallery (focuses active tile 2), Home -> tile 1, Space picks tile 1 ("1 / 2").
        await page.keyboard.press('a');
        await waitForPopup(page, 'N24 popup: Reopening gallery with a', s => s.galleryVisible);
        await waitForCondition(page, () => document.querySelector('div.imagus')?.shadowRoot?.activeElement?.dataset?.idx === '2');
        await page.keyboard.press('Home');
        await waitForCondition(page, () => document.querySelector('div.imagus')?.shadowRoot?.activeElement?.dataset?.idx === '1');
        await page.keyboard.press('Space');
        const pickedSpace = await waitForImage(page, fixtures.origin, firstImage,
          'N24 popup: Trusted Space on tile 1 should display album-one.png');
        assert.equal(pickedSpace.galleryVisible, false, 'N24 popup: Picking with Space should close gallery.');
        assert.equal(pickedSpace.albumCount, '1 / 2', 'N24 popup: Picking tile 1 should update counter to 1 / 2.');

        // Reopen gallery, then Escape closes popup and restores focus to #outside.
        await page.keyboard.press('a');
        await waitForPopup(page, 'N24 popup: Reopening gallery before Escape check', s => s.galleryVisible);
        await page.keyboard.press('Escape');
        await waitForPopup(page, 'N24 popup: Escape should close gallery and popup', s => !s.visible);
        await waitForCondition(page, () => document.activeElement?.id === 'outside');
      } finally {
        await page.bringToFront().catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});
        await page.hover('#outside').catch(() => {});
        await waitForPopup(page, 'Popup should hide after N24 popup check', s => !s.visible).catch(() => {});
        await patchPrefs(browser, optionsUrl, { ui: prev.ui });
      }
    });

    await t.test('N24 options (F91): headings, tablist keyboard nav, modal Tab focus traps & return, sieve aria-expanded, and WCAG AA contrast', baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['ui']);

      async function assertModalFocusTrap(options, modalId, openModal, verifyReturn, label) {
        await openModal();
        await waitForCondition(options, id => {
          const el = document.getElementById(id);
          if (!el) return false;
          const s = getComputedStyle(el);
          return s.display !== 'none' && s.visibility !== 'hidden' && el.getClientRects().length > 0;
        }, { timeout }, modalId);

        const meta = await options.evaluate(id => {
          const modal = document.getElementById(id);
          const isVisible = el => {
            if (!el || el.disabled || el.getAttribute('aria-hidden') === 'true') return false;
            const s = getComputedStyle(el);
            return s.display !== 'none' && s.visibility !== 'hidden' && el.getClientRects().length > 0;
          };
          const focusables = Array.from(modal.querySelectorAll(
            'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex]:not([tabindex="-1"])',
          )).filter(isVisible);
          return {
            role: modal.getAttribute('role'),
            ariaModal: modal.getAttribute('aria-modal'),
            activeInside: modal.contains(document.activeElement),
            count: focusables.length,
          };
        }, modalId);
        assert.equal(meta.role, 'dialog', `N24 (${label}): #${modalId} must have role="dialog".`);
        assert.equal(meta.ariaModal, 'true', `N24 (${label}): #${modalId} must have aria-modal="true".`);
        assert.equal(meta.activeInside, true, `N24 (${label}): opening #${modalId} must move focus inside the modal.`);
        assert(meta.count >= 2, `N24 (${label}): expected at least 2 focusable controls inside #${modalId}, got ${meta.count}`);

        // Cycle forward with Tab across every control + 1 extra press to prove wrap-around inside modal.
        const visited = [];
        let wrapped = false;
        for (let i = 0; i <= meta.count + 1; i++) {
          await options.keyboard.press('Tab');
          const step = await options.evaluate(id => {
            const modal = document.getElementById(id);
            const active = document.activeElement;
            return {
              inside: Boolean(modal && modal.contains(active)),
              sig: active ? `${active.tagName}#${active.id || ''}.${active.className || ''}[${active.dataset?.action || active.name || ''}]` : 'null',
            };
          }, modalId);
          assert.equal(step.inside, true,
            `N24 (${label}): Tab #${i + 1} escaped #${modalId} to ${step.sig}`);
          if (visited.includes(step.sig)) wrapped = true;
          visited.push(step.sig);
        }
        assert(new Set(visited).size >= 2, `N24 (${label}): Tab cycle inside #${modalId} must visit multiple controls, saw ${JSON.stringify(visited)}`);
        assert.equal(wrapped, true, `N24 (${label}): Tab cycle inside #${modalId} must wrap within modal, saw ${JSON.stringify(visited)}`);

        // Verify Shift+Tab also stays trapped inside the modal.
        for (let i = 0; i < 2; i++) {
          await options.keyboard.down('Shift');
          await options.keyboard.press('Tab');
          await options.keyboard.up('Shift');
          const inside = await options.evaluate(id => Boolean(document.getElementById(id)?.contains(document.activeElement)), modalId);
          assert.equal(inside, true, `N24 (${label}): Shift+Tab #${i + 1} escaped #${modalId}.`);
        }

        // Escape closes modal and restores focus to opener.
        await options.keyboard.press('Escape');
        await waitForCondition(options, id => {
          const el = document.getElementById(id);
          return !el || getComputedStyle(el).display === 'none';
        }, { timeout }, modalId);
        const returned = await options.evaluate(verifyReturn);
        assert.equal(returned.ok, true, `N24 (${label}): Escape from #${modalId} must restore focus to opener, active=${JSON.stringify(returned.active)}`);
      }

      try {
        await withOptions(browser, optionsUrl, async options => {
          // 1. Headings, skip link, and tablist ARIA structure.
          const struct = await options.evaluate(() => {
            const h1s = document.querySelectorAll('h1');
            const skip = document.querySelector('a.skip_link');
            const skipTarget = skip ? document.querySelector(skip.getAttribute('href') || '') : null;
            const tablist = document.querySelector('nav#nav_menu [role="tablist"]');
            const tabs = Array.from(tablist?.querySelectorAll('[role="tab"]') || []).map(tab => ({
              id: tab.id,
              controls: tab.getAttribute('aria-controls') || '',
              panelExists: Boolean(document.getElementById(tab.getAttribute('aria-controls') || '')?.getAttribute('role') === 'tabpanel'),
            }));
            return { h1Count: h1s.length, hasSkipTarget: Boolean(skipTarget), hasTablist: Boolean(tablist), tabs };
          });
          assert.equal(struct.h1Count, 1, `N24 options: expected exactly 1 <h1>, got ${struct.h1Count}`);
          assert.equal(struct.hasSkipTarget, true, 'N24 options: skip link must target an existing main landmark.');
          assert.equal(struct.hasTablist, true, 'N24 options: nav#nav_menu must expose role="tablist".');
          assert.equal(struct.tabs.length, 6, `N24 options: expected 6 tabs in tablist, got ${struct.tabs.length}`);
          assert(struct.tabs.every(tb => tb.panelExists),
            `N24 options: every role="tab" must reference a role="tabpanel", got ${JSON.stringify(struct.tabs)}`);

          // 2. Tablist keyboard navigation (ArrowRight, End, Home, ArrowLeft) + roving tabindex.
          await options.evaluate(() => document.getElementById('tab_settings')?.focus());
          await options.keyboard.press('ArrowRight');
          await waitForCondition(options, () =>
            document.activeElement?.id === 'tab_tools' &&
            document.getElementById('tab_tools')?.getAttribute('aria-selected') === 'true' &&
            document.getElementById('tab_tools')?.tabIndex === 0 &&
            document.getElementById('tab_settings')?.tabIndex === -1);
          await options.keyboard.press('End');
          await waitForCondition(options, () =>
            document.activeElement?.id === 'tab_info' &&
            document.getElementById('tab_info')?.getAttribute('aria-selected') === 'true');
          await options.keyboard.press('Home');
          await waitForCondition(options, () =>
            document.activeElement?.id === 'tab_settings' &&
            document.getElementById('tab_settings')?.getAttribute('aria-selected') === 'true');
          await options.keyboard.press('ArrowLeft');
          await waitForCondition(options, () =>
            document.activeElement?.id === 'tab_info' &&
            document.getElementById('tab_info')?.getAttribute('aria-selected') === 'true');
          await options.keyboard.press('Home');
          await waitForCondition(options, () => document.activeElement?.id === 'tab_settings');

          // 3. Modal focus traps + Escape focus return across Export, Import, and Sieve Preview modals.
          await assertModalFocusTrap(
            options,
            'exporter',
            async () => {
              await options.click('#menu_button');
              await options.click('[data-action="prefs-export"]');
            },
            () => {
              const a = document.activeElement;
              return { ok: Boolean(a && (a.id === 'menu_button' || document.getElementById('menu_wrap')?.contains(a))), active: a?.id || a?.tagName };
            },
            'Export modal',
          );

          await assertModalFocusTrap(
            options,
            'importer',
            async () => {
              await options.click('#menu_button');
              await options.click('[data-action="prefs-import"]');
            },
            () => {
              const a = document.activeElement;
              return { ok: Boolean(a && (a.id === 'menu_button' || document.getElementById('menu_wrap')?.contains(a))), active: a?.id || a?.tagName };
            },
            'Import modal',
          );

          await options.click('nav#nav_menu a[href="#sieve"]');
          await waitForCondition(options, () => document.querySelectorAll('#sieve_container [data-action="rule"]').length > 0);
          const tipsOpen = await options.evaluate(() => getComputedStyle(document.getElementById('sieve_tips')).display !== 'none');
          if (!tipsOpen) {
            await options.click('#sieve_sec [data-action="show-details"]');
            await waitForCondition(options, () => getComputedStyle(document.getElementById('sieve_tips')).display !== 'none');
          }
          await assertModalFocusTrap(
            options,
            'sieve_update_modal',
            async () => {
              await options.click('#sieve_preview_bundled_btn');
            },
            () => {
              const a = document.activeElement;
              return { ok: a?.id === 'sieve_preview_bundled_btn', active: a?.id || a?.tagName };
            },
            'Sieve preview modal',
          );

          // 4. Expandable Sieve editor rows expose aria-expanded and toggle on Enter (F85) and Space.
          const initialRule = await options.evaluate(() => {
            const header = document.querySelector('#sieve_container [data-action="rule"]');
            if (!header) return null;
            header.scrollIntoView({ block: 'center' });
            header.focus();
            return {
              role: header.getAttribute('role'),
              tabIndex: header.tabIndex,
              expanded: header.getAttribute('aria-expanded'),
              focused: document.activeElement === header,
            };
          });
          assert.deepEqual(initialRule, { role: 'button', tabIndex: 0, expanded: 'false', focused: true },
            `N24 options: Sieve rule header must be a focusable collapsed button, got ${JSON.stringify(initialRule)}`);

          await options.keyboard.press('Enter');
          await waitForCondition(options, () =>
            document.querySelector('#sieve_container [data-action="rule"]')?.getAttribute('aria-expanded') === 'true');
          await options.keyboard.press('Enter');
          await waitForCondition(options, () =>
            document.querySelector('#sieve_container [data-action="rule"]')?.getAttribute('aria-expanded') === 'false');
          await options.keyboard.press('Space');
          await waitForCondition(options, () =>
            document.querySelector('#sieve_container [data-action="rule"]')?.getAttribute('aria-expanded') === 'true');
          await options.keyboard.press('Space');
          await waitForCondition(options, () =>
            document.querySelector('#sieve_container [data-action="rule"]')?.getAttribute('aria-expanded') === 'false');

          // 5. Automated WCAG AA contrast (>= 4.5:1) in Options under both light and dark themes.
          await options.click('nav#nav_menu a[href="#settings"]');
          await options.waitForSelector('#hz_capWH', { visible: true });
          // Dirty #save_button transiently without saving so its .alert contrast is also checked.
          await options.evaluate(() => document.getElementById('save_button')?.classList.add('alert'));
          for (const theme of ['light', 'dark']) {
            await options.evaluate(nextUi =>
              window.browser.runtime.sendMessage({ cmd: 'prefs_patch', patch: { ui: nextUi } }),
            { ...prev.ui, theme });
            await waitForCondition(options, expected => {
              if (document.documentElement.dataset.theme !== expected &&
                  getComputedStyle(document.body).colorScheme !== expected) return false;
              const saveBtn = document.getElementById('save_button');
              return !saveBtn?.getAnimations || saveBtn.getAnimations().length === 0;
            }, { timeout }, theme);

            const ratios = await options.evaluate(() => {
              function parseRgba(str) {
                const m = /rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/i.exec(str || '');
                if (!m) return null;
                let a = 1;
                if (m[4] !== undefined) a = m[4].endsWith('%') ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
                return [Number(m[1]), Number(m[2]), Number(m[3]), Number.isFinite(a) ? a : 1];
              }
              function parseGradientStops(bgImage) {
                if (!bgImage || bgImage === 'none' || !bgImage.includes('gradient')) return [];
                const out = [];
                for (const m of bgImage.matchAll(/rgba?\(\s*[\d.]+\s*[,\s]\s*[\d.]+\s*[,\s]\s*[\d.]+(?:\s*[,/]\s*[\d.]+%?)?\s*\)/gi)) {
                  const c = parseRgba(m[0]);
                  if (c && c[3] > 0) out.push(c);
                }
                return out;
              }
              function composite(fg, bg) {
                const a = fg[3];
                return [fg[0] * a + bg[0] * (1 - a), fg[1] * a + bg[1] * (1 - a), fg[2] * a + bg[2] * (1 - a), 1];
              }
              function lum([r, g, b]) {
                const lin = c => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
                return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
              }
              function contrast(sel) {
                const el = document.querySelector(sel);
                if (!el) return null;
                const fgRaw = parseRgba(getComputedStyle(el).color);
                if (!fgRaw) return null;
                const layerSets = [];
                let cur = el;
                while (cur) {
                  const cs = getComputedStyle(cur);
                  const bg = parseRgba(cs.backgroundColor);
                  const stops = parseGradientStops(cs.backgroundImage);
                  if (stops.length > 0) {
                    layerSets.push(stops);
                    if (stops.every(c => c[3] >= 0.999)) break;
                  } else if (bg && bg[3] > 0) {
                    layerSets.push([bg]);
                    if (bg[3] >= 0.999) break;
                  }
                  cur = cur.parentElement;
                }
                const isDark = document.documentElement.dataset.theme === 'dark';
                let acc = [isDark ? [17, 22, 38, 1] : [255, 255, 255, 1]];
                for (let i = layerSets.length - 1; i >= 0; i--) {
                  const next = [];
                  for (const base of acc) {
                    for (const top of layerSets[i]) next.push(composite(top, base));
                  }
                  acc = next.slice(0, 8);
                }
                let minRatio = Infinity;
                for (const bg of acc) {
                  const fg = composite(fgRaw, bg);
                  const l1 = lum(fg);
                  const l2 = lum(bg);
                  const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
                  if (ratio < minRatio) minRatio = ratio;
                }
                return Number.isFinite(minRatio) ? minRatio : null;
              }
              return {
                settingLabel: contrast('label[for="hz_delay"]'),
                activeTab: contrast('#tab_settings'),
                inactiveTab: contrast('#tab_tools'),
                saveDirty: contrast('#save_button.alert'),
                appVersion: contrast('#app_version'),
              };
            });
            for (const [name, ratio] of Object.entries(ratios)) {
              assert(typeof ratio === 'number' && ratio >= 4.5,
                `N24 options (${theme}): ${name} WCAG AA contrast must be >= 4.5:1, got ${ratio?.toFixed?.(2)}`);
            }
          }
          await options.evaluate(() => document.getElementById('save_button')?.classList.remove('alert'));
        });
      } finally {
        await patchPrefs(browser, optionsUrl, { ui: prev.ui });
      }
    });

    await t.test('N25 & N28 (F91): zero horizontal overflow at 640px across Options/Onboarding/MD pages and runtime lang/dir', baimFeatureOptions, async () => {
      // Open a dedicated 640px Firefox window (BiDi setViewport rejects privileged moz-extension:// contexts).
      const helper = await openOptions(browser, optionsUrl);
      let narrowWinId = null;
      try {
        const win = await helper.evaluate(url =>
          window.browser.windows.create({ url, width: 640, height: 800 }), `${optionsUrl}?n25=1#settings`);
        narrowWinId = win.id;
        const narrowTabId = win.tabs?.[0]?.id;
        assert(narrowTabId, 'N25: Failed to open 640px window for Options.');

        const optPage = await waitForPageMatching(
          browser,
          url => url.includes('?n25=1'),
          'N25: Puppeteer must attach to 640px Options window',
        );
        optPage.setDefaultTimeout(timeout);
        await waitForCondition(optPage, () =>
          Boolean(document.getElementById('save_button')?.getClientRects().length > 0 && document.getElementById('hz_capWH')));
        await waitForCondition(optPage, () => window.innerWidth > 0 && window.innerWidth <= 640);

        const optLangDir = await optPage.evaluate(() => ({
          lang: document.documentElement.lang,
          dir: document.documentElement.dir,
          innerWidth: window.innerWidth,
        }));
        assert.match(optLangDir.lang, /^en\b/i, `N28: Options html[lang] must reflect UI locale, got ${JSON.stringify(optLangDir)}`);
        assert.equal(optLangDir.dir, 'ltr', `N28: Options html[dir] must be ltr for en, got ${JSON.stringify(optLangDir)}`);

        for (const hash of ['#settings', '#tools', '#sieve', '#grants', '#mass-download', '#info']) {
          await optPage.click(`nav#nav_menu a[href="${hash}"]`);
          await waitForCondition(optPage, h => location.hash === h, { timeout }, hash);
          await delay(50);
          const layout = await optPage.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            hasCapWh: Boolean(document.getElementById('hz_capWH')),
            hasSave: Boolean(document.getElementById('save_button')),
            hasNav: Boolean(document.getElementById('nav_menu')),
          }));
          assert(layout.innerWidth <= 640, `N25: Expected narrow viewport <= 640px, got ${layout.innerWidth}`);
          assert(layout.scrollWidth <= layout.innerWidth,
            `N25: Options ${hash} must have no horizontal overflow at 640px, got ${JSON.stringify(layout)}`);
          assert.equal(layout.hasCapWh && layout.hasSave && layout.hasNav, true,
            `N25: SPEC §8 Options contracts must remain intact at 640px on ${hash}.`);
        }

        for (const [label, path, readySel] of [
          ['onboarding.html', '/options/onboarding.html', '#onboard_deactivate'],
          ['mass-download.html', '/options/mass-download.html', '#md-page-root, main, body'],
          ['mass-download-progress.html', '/options/mass-download-progress.html', '#md-count-total'],
        ]) {
          const targetUrl = `${extensionOrigin}${path}`;
          await helper.evaluate((tabId, url) => window.browser.tabs.update(tabId, { url }), narrowTabId, targetUrl);
          await waitForCondition(optPage, (expectedPath, sel) =>
            location.pathname === expectedPath && Boolean(document.querySelector(sel)),
          { timeout }, path, readySel);
          await delay(50);
          const info = await optPage.evaluate(() => ({
            lang: document.documentElement.lang,
            dir: document.documentElement.dir,
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
          }));
          assert.match(info.lang, /^en\b/i, `N28: ${label} html[lang] must reflect UI locale, got ${JSON.stringify(info)}`);
          assert.equal(info.dir, 'ltr', `N28: ${label} html[dir] must be ltr for en, got ${JSON.stringify(info)}`);
          assert(info.innerWidth <= 640, `N25: ${label} expected viewport <= 640px, got ${info.innerWidth}`);
          assert(info.scrollWidth <= info.innerWidth,
            `N25: ${label} must have no horizontal overflow at 640px, got ${JSON.stringify(info)}`);
        }
      } finally {
        if (narrowWinId !== null) {
          await helper.evaluate(id => window.browser.windows.remove(id).catch(() => {}), narrowWinId).catch(() => {});
        }
        await helper.close();
      }
    });

    await t.test('N26 (F91/F92): Options Info reopen link, onboarding hz.deactivate & trigger guard, and Imagus/Reborn/mod import', baimFeatureOptions, async () => {
      const enMessages = JSON.parse(await readFile(join(directory, '_locales', 'en', 'messages.json'), 'utf8'));
      const prev = await getPrefs(browser, optionsUrl, ['hz', 'keys', 'ui', 'grants']);
      try {
        // 1. Options -> Info exposes visible localized #reopen_onboarding link pointing to onboarding.html.
        await withOptions(browser, optionsUrl, async options => {
          await options.click('nav#nav_menu a[href="#info"]');
          await options.waitForSelector('#reopen_onboarding', { visible: true });
          const linkInfo = await options.evaluate(() => {
            const a = document.getElementById('reopen_onboarding');
            return {
              href: a?.href || '',
              text: a?.textContent?.trim() || '',
            };
          });
          assert(linkInfo.href.endsWith('/options/onboarding.html'),
            `N26: #reopen_onboarding must link to onboarding.html, got ${JSON.stringify(linkInfo)}`);
          assert.equal(linkInfo.text, enMessages.INFO_REOPEN_ONBOARDING?.message,
            `N26: #reopen_onboarding must use localized INFO_REOPEN_ONBOARDING label, got ${JSON.stringify(linkInfo)}`);
        });

        // 2. Onboarding page: hz.deactivate choice, F92 label & hold+none guard, and Imagus/Reborn/mod import.
        const onb = await browser.newPage();
        onb.setDefaultTimeout(timeout);
        try {
          await navigateOptions(onb, browser, `${extensionOrigin}/options/onboarding.html`);
          await waitForCondition(onb, () =>
            document.getElementById('onboard_deactivate')?.value === '1' &&
            Boolean(document.getElementById('onboard_actTrigger_label')?.textContent?.trim()));

          const initialLabel = await onb.$eval('#onboard_actTrigger_label', el => el.textContent.trim());
          assert.equal(initialLabel, enMessages.ONBOARD_PAUSE_KEY?.message,
            `N26/F92: Default pause mode must label trigger with ONBOARD_PAUSE_KEY, got ${JSON.stringify(initialLabel)}`);

          // Switch to hold-to-activate (hz.deactivate = 0): persists, swaps label, disables "nothing" option.
          await onb.select('#onboard_deactivate', '0');
          await waitForCondition(onb, async () => {
            const r = await window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['hz'] });
            return r?.hz?.deactivate === 0;
          });
          const holdState = await onb.evaluate(() => ({
            label: document.getElementById('onboard_actTrigger_label')?.textContent?.trim() || '',
            noneDisabled: Boolean(document.querySelector('#onboard_actTrigger option[value="0"]')?.disabled),
            warnHidden: Boolean(document.getElementById('activation-warning')?.hidden),
          }));
          assert.equal(holdState.label, enMessages.ONBOARD_HOLD_KEY?.message,
            `N26/F92: Hold-to-activate mode must switch label to ONBOARD_HOLD_KEY, got ${JSON.stringify(holdState)}`);
          assert.equal(holdState.noneDisabled, true,
            'N26/F92: Hold-to-activate mode must disable option[value="0"] ("nothing").');
          assert.equal(holdState.warnHidden, true, 'N26/F92: Warning must stay hidden when a trigger key is selected.');

          // F92: pause + "nothing" -> hold-to-activate atomically switches actTrigger to "ctrl".
          await onb.select('#onboard_deactivate', '1');
          await waitForCondition(onb, () => !document.querySelector('#onboard_actTrigger option[value="0"]')?.disabled);
          await onb.select('#onboard_actTrigger', '0');
          await waitForCondition(onb, async () => {
            const r = await window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['hz'] });
            return r?.hz?.deactivate === 1 && r?.hz?.actTrigger === '0';
          });
          await onb.select('#onboard_deactivate', '0');
          await waitForCondition(onb, async () => {
            const r = await window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['hz'] });
            return r?.hz?.deactivate === 0 && r?.hz?.actTrigger === 'ctrl';
          });

          // F92: external invalid combination (deactivate=0, actTrigger="0") shows role="alert" warning until fixed.
          await onb.evaluate(async () => {
            const r = await window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['hz'] });
            await window.browser.runtime.sendMessage({
              cmd: 'prefs_patch',
              patch: { hz: { ...r.hz, deactivate: 0, actTrigger: '0' } },
            });
          });
          await waitForCondition(onb, () => {
            const w = document.getElementById('activation-warning');
            return Boolean(w && !w.hidden && w.getAttribute('role') === 'alert' && w.textContent.trim().length > 0);
          });
          await onb.select('#onboard_actTrigger', 'alt');
          await waitForCondition(onb, () => Boolean(document.getElementById('activation-warning')?.hidden));

          // 3. Onboarding "Import settings from Imagus / Reborn / mod" (file button + paste migration + invalid JSON).
          const hasFileControls = await onb.evaluate(() =>
            Boolean(document.getElementById('onboard_import_file') && document.getElementById('onboard_import_btn')));
          assert.equal(hasFileControls, true, 'N26: Onboarding must provide file import button and file input.');

          await onb.click('#onboard_import_paste_details summary');
          await onb.waitForSelector('#onboard_import_text', { visible: true });
          const modExport = JSON.stringify({
            hz: { maxw: 555, maxh: 444, cssdim: 0.4, zoomin: 1.35 },
            grants: [{ op: '!', url: 'onboard-import.invalid/' }],
          });
          await onb.evaluate(text => {
            const ta = document.getElementById('onboard_import_text');
            ta.value = text;
            ta.dispatchEvent(new Event('input', { bubbles: true }));
          }, modExport);
          await onb.click('#onboard_import_apply');
          await waitForCondition(onb, async () => {
            const r = await window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['hz', 'grants'] });
            return r?.hz?.maxW === 555 && r?.hz?.maxH === 444 && r?.hz?.backdrop === 40 && r?.hz?.zoomStep === 35;
          });
          const importOutcome = await onb.evaluate(() => ({
            status: document.getElementById('import-status')?.textContent?.trim() || '',
            state: document.getElementById('import-status')?.dataset?.state || '',
            notesVisible: !document.getElementById('import-notes-wrap')?.hidden,
            noteCount: document.querySelectorAll('#import-notes li').length,
          }));
          assert(importOutcome.status.length > 0 && importOutcome.state === 'saved',
            `N26: Onboarding import must show saved status message, got ${JSON.stringify(importOutcome)}`);
          assert(importOutcome.notesVisible && importOutcome.noteCount > 0,
            `N26: Importing Imagus mod JSON on onboarding must show migration notes, got ${JSON.stringify(importOutcome)}`);
          const afterImport = await onb.evaluate(() =>
            window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['hz', 'grants'] }));
          assert.equal(afterImport.hz?.maxW, 555);
          assert.equal(afterImport.hz?.maxH, 444);
          assert.equal(afterImport.hz?.backdrop, 40);
          assert.equal(afterImport.hz?.zoomStep, 35);
          assert(JSON.stringify(afterImport.grants || []).includes('onboard-import.invalid/'),
            `N26: Imported grants must persist, got ${JSON.stringify(afterImport.grants)}`);

          // Invalid JSON shows localized error and does not clobber stored prefs.
          await onb.evaluate(() => {
            const ta = document.getElementById('onboard_import_text');
            ta.value = '{not-valid-json';
            ta.dispatchEvent(new Event('input', { bubbles: true }));
          });
          await onb.click('#onboard_import_apply');
          await waitForCondition(onb, () => {
            const el = document.getElementById('import-status');
            return Boolean(el && el.dataset?.state === 'error' && el.textContent.trim().length > 0);
          });
          const afterBad = await onb.evaluate(() =>
            window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['hz'] }));
          assert.equal(afterBad.hz?.maxW, 555, 'N26: Failed onboarding import must leave stored settings unchanged.');
        } finally {
          await onb.close();
        }
      } finally {
        await patchPrefs(browser, optionsUrl, {
          hz: prev.hz,
          keys: prev.keys,
          ui: prev.ui,
          grants: prev.grants ?? [],
        });
      }
    });

    await t.test('no uncaught add-on script errors across options tabs, onboarding, and fixture pages', {
      skip: !extensionOrigin ? 'add-on did not install' : false,
    }, async st => {
      if (!(await hasChromeScope(browser))) {
        st.skip('Firefox BiDi lacks moz:scope: chrome required to inspect Services.console for add-on script errors');
        return;
      }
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
      const resolvedOrigin = await getExtensionOrigin(browser, installed.id, extension.uuid);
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
      await waitForCondition(onboardingPage, async () => {
        const stored = await window.browser.storage.local.get('tls');
        const tls = typeof stored.tls === 'string' ? JSON.parse(stored.tls) : stored.tls;
        return tls?.sieveConsent === true;
      });

      await navigateOptions(onboardingPage, browser, `${extensionOrigin}/options/onboarding.html`);
      await onboardingPage.waitForSelector('#tls_sieveConsent', { visible: true });
      await waitForCondition(onboardingPage, () => document.querySelector('#tls_sieveConsent')?.checked === true);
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
        await waitForCondition(options, async () =>
          (await window.browser.userScripts.getScripts()).length > 0);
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
    }, async st => {
      if (!(await hasChromeScope(browser))) {
        st.skip('Firefox BiDi lacks moz:scope: chrome required to inspect Services.console for add-on script errors');
        return;
      }
      const errors = await getScriptErrors(browser, extensionOrigin);
      assert.equal(errors.length, 0, `Firefox reported uncaught add-on errors in fresh profile:\n${errors.join('\n')}`);
    });
  });
}

if (!freshProfile && !explicitExt) {
  test(`S1 §4.2 (D15): VIDEO_FRAME_ENABLED=false shows localized error within 5s with no stuck spinner at ${directory}`, {
    timeout: 60_000,
  }, async () => {
    const videoFile = join(directory, 'content', 'media', 'video.js');
    assert(existsSync(videoFile) && readFileSync(videoFile, 'utf8').includes('const VIDEO_FRAME_ENABLED = true;'),
      'S1 §4.2: content/media/video.js must declare const VIDEO_FRAME_ENABLED = true;');

    const tempExt = await mkdtemp(join(tmpdir(), 'baim-s1-disabled-ext-'));
    const profile = await mkdtemp(join(tmpdir(), 'baim-s1-disabled-profile-'));
    const fixtures = await serveFixtures();
    let browser;
    try {
      await cp(directory, tempExt, { recursive: true });
      const copyVideo = join(tempExt, 'content', 'media', 'video.js');
      const patched = (await readFile(copyVideo, 'utf8'))
        .replace('const VIDEO_FRAME_ENABLED = true;', 'const VIDEO_FRAME_ENABLED = false;');
      await writeFile(copyVideo, patched);

      const ext = await readExtension(tempExt);
      if (ext.id) ext.uuid = randomUUID();
      browser = await launchFirefox(profile, ext, fixtures);
      const { id: installedId } = await browser.installExtension(ext.directory);
      const extOrigin = await getExtensionOrigin(browser, installedId, ext.uuid);
      await closeOnboardingTabs(browser, extOrigin);

      const enMessages = JSON.parse(await readFile(join(directory, '_locales', 'en', 'messages.json'), 'utf8'));
      const blockedText = enMessages.VIDEO_BLOCKED_BY_SITE?.message || '';
      assert(blockedText.length > 0, 'S1 §4.2: en locale must define VIDEO_BLOCKED_BY_SITE.');

      const page = (await browser.pages())[0] ?? await browser.newPage();
      page.setDefaultTimeout(timeout);

      // Open options helper BEFORE hovering so observing tabs.onCreated never steals focus from page.
      const opt = await openOptions(browser, new URL(ext.options, extOrigin).href);
      await opt.evaluate(() => {
        window.__baimCreatedTabs = [];
        window.__baimOnCreated = tab => {
          window.__baimCreatedTabs.push({ id: tab.id, url: tab.url || tab.pendingUrl || '' });
        };
        window.browser.tabs.onCreated.addListener(window.__baimOnCreated);
      });

      await openFixture(page, `${fixtures.origin}/s1-worker-none.html`);
      const deadline = performance.now() + 5_000;
      await page.hover('#hls-link');
      const failed = await waitForPopup(
        page,
        `S1 §4.2: Disabled player frame must show VIDEO_BLOCKED_BY_SITE (${blockedText}) and stop spinner within 5s`,
        s => Boolean(s.toast && s.toast.includes(blockedText) && !s.loaderVisible),
        Math.max(500, deadline - performance.now()),
      );
      assert(failed.toast.includes(blockedText),
        `S1 §4.2: Toast must contain VIDEO_BLOCKED_BY_SITE (${JSON.stringify(blockedText)}), got ${JSON.stringify(failed.toast)}`);
      assert.equal(failed.loaderVisible, false, 'S1 §4.2: Spinner must not remain visible after fallback error.');

      // Q5: Pressing O after the 5 s S1 error still opens the stream URL (tab creation + /hls/clip.m3u8 request).
      fixtures.clearRequests();
      await opt.evaluate(() => { window.__baimCreatedTabs.length = 0; });
      await page.bringToFront();
      await page.keyboard.press('o');
      const openDeadline = performance.now() + 5_000;
      let openedMatch = false;
      while (performance.now() < openDeadline) {
        const created = await opt.evaluate(() => window.__baimCreatedTabs.slice());
        const requested = fixtures.requests.some(r => r.pathname === '/hls/clip.m3u8');
        if (created.length > 0 && (requested || created.some(tb => tb.url.includes('/hls/clip.m3u8')))) {
          openedMatch = true;
          for (const tb of created) {
            await opt.evaluate(id => window.browser.tabs.remove(id).catch(() => {}), tb.id);
          }
          break;
        }
        await delay(100);
      }
      assert.equal(openedMatch, true,
        `Q5: Pressing O after S1 5 s fallback error must open ${fixtures.origin}/hls/clip.m3u8.`);
      await opt.evaluate(() => {
        if (window.__baimOnCreated) window.browser.tabs.onCreated.removeListener(window.__baimOnCreated);
      });
      await opt.close();

      if (await hasChromeScope(browser)) {
        const errors = await getScriptErrors(browser, extOrigin);
        assert.equal(errors.length, 0, `S1 §4.2: Uncaught errors with frame disabled:\n${errors.join('\n')}`);
      }
    } finally {
      await browser?.close();
      await fixtures.close();
      await rm(tempExt, { recursive: true, force: true });
      await rm(profile, { recursive: true, force: true });
    }
  });

  test(`Q4 & B1: private-window and container isolation for resolve, downloads, history_add, and open modes at ${directory}`, {
    timeout: 120_000,
  }, async t => {
    const ext = await readExtension(directory);
    if (ext.id) ext.uuid = randomUUID();
    const profile = await mkdtemp(join(tmpdir(), 'baim-q4-profile-'));
    const fixtures = await serveFixtures();
    let browser;
    t.after(async () => {
      try {
        await browser?.close();
      } finally {
        await Promise.all([fixtures.close(), rm(profile, { force: true, recursive: true })]);
      }
    });

    browser = await launchFirefox(profile, ext, fixtures, {
      seedStorage: true,
      allowPrivateBrowsing: true,
      extraPermissions: ['history'],
    });
    const { id: installedId } = await browser.installExtension(ext.directory);
    const extOrigin = await getExtensionOrigin(browser, installedId, ext.uuid);
    const optionsUrl = new URL(ext.options, extOrigin).href;
    await closeOnboardingTabs(browser, extOrigin);

    const opt = await openOptions(browser, optionsUrl);
    const queryTabs = () => opt.evaluate(async () =>
      (await window.browser.tabs.query({})).map(tb => ({
        id: tb.id,
        windowId: tb.windowId,
        url: tb.url || tb.pendingUrl || '',
        cookieStoreId: tb.cookieStoreId || '',
        incognito: Boolean(tb.incognito),
        active: Boolean(tb.active),
      })));
    const getWindowType = winId => opt.evaluate(async id => {
      const w = await window.browser.windows.get(id);
      return { id: w.id, type: w.type, incognito: Boolean(w.incognito) };
    }, winId);
    const getDownloadList = () => opt.evaluate(async () =>
      (await window.browser.downloads.search({})).map(d => ({
        id: d.id, url: d.url, state: d.state, filename: d.filename,
      })));

    async function waitForNewTab(beforeIds, urlMatch, description) {
      const deadline = performance.now() + 6_000;
      let tabs = [];
      while (performance.now() < deadline) {
        tabs = await queryTabs();
        const found = tabs.find(tb => !beforeIds.has(tb.id) && urlMatch(tb.url));
        if (found) return found;
        await delay(80);
      }
      assert.fail(`${description}. Tabs: ${JSON.stringify(tabs)}`);
    }

    async function assertB1OpenModes(targetPage, expectedStoreId, expectedIncognito, label) {
      const modes = [
        ['O (active tab)', async () => { await targetPage.keyboard.press('o'); }],
        ['Shift+O (background tab)', async () => {
          await targetPage.keyboard.down('Shift');
          await targetPage.keyboard.press('O');
          await targetPage.keyboard.up('Shift');
        }],
        ['Ctrl+O (popup window)', async () => {
          await targetPage.keyboard.down('Control');
          await targetPage.keyboard.press('o');
          await targetPage.keyboard.up('Control');
        }],
      ];
      for (const [modeLabel, trigger] of modes) {
        await targetPage.bringToFront();
        await targetPage.hover('#outside');
        await waitForPopup(targetPage, `${label} ${modeLabel}: popup should reset before hover`, s => !s.visible);
        await targetPage.hover('#thumbnail');
        await waitForImage(targetPage, fixtures.origin, largeImage,
          `${label} ${modeLabel}: hovering thumbnail should display /large.png`);
        const beforeIds = new Set((await queryTabs()).map(tb => tb.id));
        await trigger();
        const created = await waitForNewTab(beforeIds, u => u === `${fixtures.origin}/large.png`,
          `B1 (${label} ${modeLabel}): expected new tab/window for /large.png`);
        assert.equal(created.cookieStoreId, expectedStoreId,
          `B1 (${label} ${modeLabel}): expected cookieStoreId=${expectedStoreId}, got ${JSON.stringify(created)}`);
        assert.equal(created.incognito, expectedIncognito,
          `B1 (${label} ${modeLabel}): expected incognito=${expectedIncognito}, got ${JSON.stringify(created)}`);
        if (modeLabel.startsWith('Ctrl+O')) {
          const win = await getWindowType(created.windowId);
          assert.equal(win.incognito, expectedIncognito,
            `B1 (${label} ${modeLabel}): created window must preserve incognito=${expectedIncognito}, got ${JSON.stringify(win)}`);
        }
        await opt.evaluate(id => window.browser.tabs.remove(id).catch(() => {}), created.id);
      }
      await targetPage.bringToFront();
      await targetPage.hover('#outside');
      await waitForPopup(targetPage, `${label}: popup should hide after B1 modes`, s => !s.visible);
    }

    // 1. Seed a distinct cookie in the default container.
    const defaultPage = (await browser.pages()).find(p => p !== opt) ?? await browser.newPage();
    defaultPage.setDefaultTimeout(timeout);
    await defaultPage.goto(`${fixtures.origin}/set-cookie?val=default`);
    await defaultPage.waitForSelector('#cookie-val');

    // 2. Real Container Tab (created via BiDi BrowserContext BEFORE opening any Private Window).
    const containerBrowserCtx = await browser.createBrowserContext();
    const containerPage = await containerBrowserCtx.newPage();
    containerPage.setDefaultTimeout(timeout);
    await containerPage.goto(`${fixtures.origin}/set-cookie?val=container`);
    await containerPage.waitForSelector('#cookie-val');

    const containerTabs = (await queryTabs()).filter(tb => tb.url === `${fixtures.origin}/set-cookie?val=container`);
    assert.equal(containerTabs.length, 1, `Q4: Expected 1 container tab, found ${JSON.stringify(containerTabs)}`);
    const containerTab = containerTabs[0];
    assert(containerTab.cookieStoreId.startsWith('firefox-container-'),
      `Q4: BiDi userContext tab must have firefox-container-* cookieStoreId, got ${JSON.stringify(containerTab)}`);
    assert.equal(containerTab.incognito, false, 'Q4: Container tab must not be incognito.');

    await openFixture(containerPage, `${fixtures.origin}/q4-isolation.html`);

    // Q4 container resolve: sends baim_jar=container and NEVER baim_jar=default.
    fixtures.clearRequests();
    await containerPage.hover('#cookie-resolve');
    const cResolved = await waitForPopup(containerPage,
      'Q4 container: resolving #cookie-resolve should show echoed container cookie image',
      s => s.visible && s.image?.visible && s.image.url.includes('/large.png?echo='));
    const cResolveReqs = fixtures.requests.filter(r => r.pathname === '/cookie-resolve');
    assert(cResolveReqs.length >= 1, 'Q4 container: Expected at least one /cookie-resolve request.');
    assert(cResolveReqs.every(r => !r.cookie.includes('baim_jar=default')),
      `Q4 container: /cookie-resolve must NEVER send default-store cookie, saw ${JSON.stringify(cResolveReqs)}`);
    assert(cResolveReqs.some(r => r.cookie.includes('baim_jar=container')),
      `Q4 container: /cookie-resolve should use container cookie jar, saw ${JSON.stringify(cResolveReqs)}`);
    assert(!decodeURIComponent(cResolved.image.url).includes('baim_jar=default'),
      `Q4 container: Resolved echo URL leaked default cookie: ${cResolved.image.url}`);
    await containerPage.hover('#outside');
    await waitForPopup(containerPage, 'Q4 container: popup should hide after resolve', s => !s.visible);

    // Q4 container download: sends baim_jar=container and NEVER baim_jar=default.
    fixtures.clearRequests();
    const beforeContainerDls = new Set((await getDownloadList()).map(d => d.id));
    await containerPage.hover('#cookie-dl-link');
    await waitForPopup(containerPage, 'Q4 container: hover #cookie-dl-link should show image',
      s => s.visible && s.image?.visible && s.image.url.includes('/cookie-download.png'));
    await containerPage.keyboard.down('Control');
    await containerPage.keyboard.press('s');
    await containerPage.keyboard.up('Control');
    const dlDeadlineC = performance.now() + 8_000;
    let cDl = null;
    while (performance.now() < dlDeadlineC) {
      const list = await getDownloadList();
      cDl = list.find(d => !beforeContainerDls.has(d.id) && d.url.includes('/cookie-download.png') && d.state === 'complete');
      if (cDl) break;
      await delay(100);
    }
    assert(cDl, 'Q4 container: Ctrl+S download of /cookie-download.png must complete.');
    const cDlReqs = fixtures.requests.filter(r => r.pathname === '/cookie-download.png');
    assert(cDlReqs.length >= 1 && cDlReqs.every(r => !r.cookie.includes('baim_jar=default')),
      `Q4 container: download must NEVER send default-store cookie, saw ${JSON.stringify(cDlReqs)}`);
    assert(cDlReqs.some(r => r.cookie.includes('baim_jar=container')),
      `Q4 container: download should carry container cookie, saw ${JSON.stringify(cDlReqs)}`);

    // B1 open modes from container tab.
    await assertB1OpenModes(containerPage, containerTab.cookieStoreId, false, 'container');
    await containerPage.close();
    await containerBrowserCtx.close();

    // 3. Real Private Window (incognito: true, cookieStoreId: firefox-private).
    const privWin = await opt.evaluate(url =>
      window.browser.windows.create({ url, incognito: true }), `${fixtures.origin}/q4-isolation.html`);
    const privTab = privWin.tabs[0];
    assert.equal(privTab.incognito, true, `Q4: Private window tab must be incognito, got ${JSON.stringify(privTab)}`);
    assert.equal(privTab.cookieStoreId, 'firefox-private',
      `Q4: Private window tab must have cookieStoreId=firefox-private, got ${JSON.stringify(privTab)}`);

    const privPage = await waitForPageMatching(
      browser,
      url => url === `${fixtures.origin}/q4-isolation.html`,
      'Q4: Puppeteer must attach to the private window page',
    );
    privPage.setDefaultTimeout(timeout);
    await privPage.bringToFront();
    await privPage.mouse.move(8, 8);
    await privPage.hover('#outside');
    await waitForPopup(privPage, 'Q4 private: content script must initialize in private window', s => s.initialized);

    // Q4 private resolve: NEVER sends default or container cookies.
    fixtures.clearRequests();
    await privPage.hover('#cookie-resolve');
    const pResolved = await waitForPopup(privPage,
      'Q4 private: resolving #cookie-resolve should succeed without leaking cookies',
      s => s.visible && s.image?.visible && s.image.url.includes('/large.png?echo='));
    const pResolveReqs = fixtures.requests.filter(r => r.pathname === '/cookie-resolve');
    assert(pResolveReqs.length >= 1, 'Q4 private: Expected at least one /cookie-resolve request.');
    assert(pResolveReqs.every(r => !r.cookie.includes('baim_jar=default') && !r.cookie.includes('baim_jar=container')),
      `Q4 private: /cookie-resolve must NEVER send default or container cookies, saw ${JSON.stringify(pResolveReqs)}`);
    assert(!decodeURIComponent(pResolved.image.url).includes('baim_jar='),
      `Q4 private: Echoed resolve URL leaked cookie: ${pResolved.image.url}`);
    await privPage.hover('#outside');
    await waitForPopup(privPage, 'Q4 private: popup should hide after resolve', s => !s.visible);

    // Q4 private download: NEVER sends default or container cookies.
    fixtures.clearRequests();
    const beforePrivDls = new Set((await getDownloadList()).map(d => d.id));
    await privPage.hover('#cookie-dl-link');
    await waitForPopup(privPage, 'Q4 private: hover #cookie-dl-link should show image',
      s => s.visible && s.image?.visible && s.image.url.includes('/cookie-download.png'));
    await privPage.keyboard.down('Control');
    await privPage.keyboard.press('s');
    await privPage.keyboard.up('Control');
    const dlDeadlineP = performance.now() + 8_000;
    let pDl = null;
    while (performance.now() < dlDeadlineP) {
      const list = await getDownloadList();
      pDl = list.find(d => !beforePrivDls.has(d.id) && d.url.includes('/cookie-download.png') && d.state === 'complete');
      if (pDl) break;
      await delay(100);
    }
    assert(pDl, 'Q4 private: Ctrl+S download of /cookie-download.png must complete.');
    const pDlReqs = fixtures.requests.filter(r => r.pathname === '/cookie-download.png');
    assert(pDlReqs.length >= 1 && pDlReqs.every(r => !r.cookie.includes('baim_jar=default') && !r.cookie.includes('baim_jar=container')),
      `Q4 private: download must NEVER send default or container cookies, saw ${JSON.stringify(pDlReqs)}`);
    await privPage.hover('#outside');
    await waitForPopup(privPage, 'Q4 private: popup should hide after download', s => !s.visible);

    // Q4 private history_add: returns { error: 'incognito' } and writes 0 history entries even with history permission granted.
    const histProbeUrl = `${fixtures.origin}/large.png?q4-private-history=1`;
    const largeUrl = `${fixtures.origin}/large.png`;
    // Clear any visits recorded by the earlier non-private container B1 tab-open checks.
    await opt.evaluate(async urls => {
      for (const u of urls) await window.browser.history.deleteUrl({ url: u });
    }, [histProbeUrl, largeUrl]);
    const prevHz = (await opt.evaluate(() => window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['hz'] }))).hz;
    await opt.evaluate(hz => window.browser.runtime.sendMessage({ cmd: 'prefs_patch', patch: { hz: { ...hz, history: true } } }), prevHz);
    const histReply = await opt.evaluate(async (tabId, url) => {
      const [res] = await window.browser.tabs.executeScript(tabId, {
        code: `browser.runtime.sendMessage({ cmd: 'history_add', url: ${JSON.stringify(url)} });`,
      });
      return res;
    }, privTab.id, histProbeUrl);
    assert.deepEqual(histReply, { error: 'incognito' },
      `Q4 private: history_add from private tab must return { error: "incognito" }, got ${JSON.stringify(histReply)}`);

    // Also press H while hovering #thumbnail in private window and verify 0 visits written.
    await privPage.bringToFront();
    await privPage.hover('#thumbnail');
    await waitForImage(privPage, fixtures.origin, largeImage, 'Q4 private: hover thumbnail before H');
    await privPage.keyboard.press('h');
    await delay(250);
    const visits = await opt.evaluate(async urls => {
      const out = [];
      for (const u of urls) {
        const list = await window.browser.history.getVisits({ url: u });
        out.push({ url: u, count: list.length });
      }
      return out;
    }, [histProbeUrl, largeUrl]);
    assert(visits.every(v => v.count === 0),
      `Q4 private: history_add from private tab must write 0 history entries, got ${JSON.stringify(visits)}`);

    // B1 open modes from private window.
    await assertB1OpenModes(privPage, 'firefox-private', true, 'private');

    await opt.evaluate(id => window.browser.windows.remove(id).catch(() => {}), privWin.id);
    await opt.close();

    if (await hasChromeScope(browser)) {
      const errors = await getScriptErrors(browser, extOrigin);
      assert.equal(errors.length, 0, `Q4 & B1: Uncaught add-on script errors:\n${errors.join('\n')}`);
    }
  });
}
