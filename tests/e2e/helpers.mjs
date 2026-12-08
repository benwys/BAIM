import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { navigateOptions, readClipboard } from './firefox.mjs';

export const timeout = 6_000;
export const largeImage = { path: '/large.png', width: 640, height: 360 };
export const firstImage = { path: '/album-one.png', width: 480, height: 320 };
export const secondImage = { path: '/album-two.png', width: 512, height: 288 };

// Single shared polling primitive used by all predicate waits across E2E suites.
export async function tryWaitFor(fn, { limitMs = timeout, intervalMs = 50, ignoreErrors = false } = {}) {
  const deadline = performance.now() + limitMs;
  let lastValue;
  let lastError = null;
  do {
    try {
      lastValue = await fn();
      lastError = null;
      if (lastValue) return { matched: true, value: lastValue, error: null };
    } catch (error) {
      if (!ignoreErrors) throw error;
      lastError = error;
    }
    await delay(intervalMs);
  } while (performance.now() < deadline);
  return { matched: false, value: lastValue, error: lastError };
}

export async function waitFor(fn, { description = 'Timed out waiting for condition', limitMs = timeout, intervalMs = 50, ignoreErrors = false, formatLast } = {}) {
  const res = await tryWaitFor(fn, { limitMs, intervalMs, ignoreErrors });
  if (res.matched) return res.value;
  if (res.error) throw res.error;
  const suffix = formatLast ? `. ${formatLast(res.value)}` : '';
  assert.fail(`${description}${suffix}`);
}

export async function waitForAnimationFrames(page, count = 2) {
  await page.evaluate(n => new Promise(resolve => {
    let remaining = Math.max(1, n);
    const step = () => {
      if (--remaining <= 0) resolve();
      else requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }), count);
}

export function inspectPopup() {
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
    fz: popup.classList.contains('fz'),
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

export async function waitForPopup(page, description, predicate, limitMs = timeout) {
  let lastState;
  return waitFor(async () => {
    lastState = await page.evaluate(inspectPopup);
    return predicate(lastState) ? lastState : null;
  }, {
    description,
    limitMs,
    intervalMs: 50,
    formatLast: () => `Last popup state: ${JSON.stringify(lastState)}`,
  });
}

export async function tryWaitForPopup(page, predicate, limitMs = 2_000) {
  let lastState;
  const res = await tryWaitFor(async () => {
    lastState = await page.evaluate(inspectPopup);
    return predicate(lastState) ? lastState : null;
  }, { limitMs, intervalMs: 50 });
  return { matched: res.matched, state: lastState };
}

export function showsImage(state, url, { width, height }) {
  return state.visible && state.image?.visible && state.image.url === url &&
    state.image.width === width && state.image.height === height;
}

export async function waitForImage(page, origin, image, description) {
  return waitForPopup(page, description, state => showsImage(state, origin + image.path, image));
}

export async function waitForFullZoom(page, limitMs = timeout) {
  await waitForCondition(page, async () => {
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const root = document.querySelector('div.imagus')?.shadowRoot;
    const popup = root?.querySelector('#imagus-popup');
    return Boolean(popup?.classList.contains('fz') && popup.getAnimations().length === 0);
  }, { timeout: limitMs });
}

export async function enterFullZoom(page, limitMs = timeout) {
  await page.keyboard.press('Enter');
  await waitForFullZoom(page, limitMs);
}

export async function hoverToolbarExpanded(page, limitMs = timeout) {
  await waitForCondition(page, () => {
    const tbar = document.querySelector('div.imagus')?.shadowRoot?.querySelector('#imagus-toolbar');
    return Boolean(tbar && tbar.getBoundingClientRect().width > 0);
  }, { timeout: limitMs });
  await page.hover('div.imagus >>> #imagus-toolbar');
  await waitForCondition(page, () => {
    const tbar = document.querySelector('div.imagus')?.shadowRoot?.querySelector('#imagus-toolbar');
    return Boolean(tbar && tbar.getBoundingClientRect().width > 100);
  }, { timeout: limitMs });
}

export async function getPageUrl(page) {
  const cached = page.url();
  if (cached && cached !== 'about:blank') return cached;
  try {
    return await page.evaluate(() => location.href);
  } catch {
    return cached;
  }
}

export async function listPageUrls(browser) {
  const pages = await browser.pages();
  return Promise.all(pages.map(async page => ({ page, url: await getPageUrl(page) })));
}

export async function waitForPageMatching(browser, predicate, description, limitMs = timeout) {
  let urls = [];
  return waitFor(async () => {
    const entries = await listPageUrls(browser);
    urls = entries.map(entry => entry.url);
    return entries.find(entry => predicate(entry.url))?.page ?? null;
  }, {
    description,
    limitMs,
    intervalMs: 50,
    formatLast: () => `Open pages: ${JSON.stringify(urls)}`,
  });
}

export async function checkGallerySelection(t, page, origin, releaseRefresh, allowLegacyTodo) {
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

export async function findPlayerFrameContext(browser) {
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

export async function inspectPlayerFrameVideo(browser) {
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

export async function readPlayerFrameTime(browser) {
  const info = await inspectPlayerFrameVideo(browser);
  return Number(info?.currentTime) || 0;
}

export async function waitForPlayerVideo(browser, description, predicate, limitMs = timeout) {
  let lastInfo = null;
  return waitFor(async () => {
    lastInfo = await inspectPlayerFrameVideo(browser);
    return lastInfo && predicate(lastInfo) ? lastInfo : null;
  }, {
    description,
    limitMs,
    intervalMs: 80,
    formatLast: () => `Last player video: ${JSON.stringify(lastInfo)}`,
  });
}

export async function browserSupportsH264Mse(targetPage) {
  return targetPage.evaluate(() =>
    Boolean(window.MediaSource?.isTypeSupported('video/mp4; codecs="avc1.42E01E"')));
}

export async function openFixture(page, url) {
  await page.bringToFront();
  const response = await page.goto(url);
  assert.equal(response?.status(), 200, `Firefox must load the local fixture page at ${url}.`);

  // Initialize the extension in each document on the first mouse movement.
  await page.mouse.move(8, 8);
  await page.hover('#outside');
  await waitForPopup(page, 'The content script should initialize its popup on the fixture page',
    state => state.initialized);
}

// Q11: Measure end-to-end navigation + first-hello content initialization latency.
export async function measureFirstHello(page, url) {
  await page.bringToFront();
  const t0 = performance.now();
  const response = await page.goto(url);
  assert.equal(response?.status(), 200, `Firefox must load the local fixture page at ${url}.`);
  const domReadyMs = performance.now() - t0;
  const tInit0 = performance.now();
  await page.mouse.move(8, 8);
  await page.hover('#outside');
  await waitForPopup(page, 'Q11: The content script should complete first hello and initialize on fixture page',
    state => state.initialized);
  const initAfterLoadMs = performance.now() - tInit0;
  const totalMs = performance.now() - t0;
  return {
    totalMs: Math.round(totalMs),
    domReadyMs: Math.round(domReadyMs),
    initAfterLoadMs: Math.round(initAfterLoadMs),
  };
}

// Poll via evaluate() instead of Puppeteer's waitForFunction() (which invokes new Function()
// inside the target page and is rejected by strict/extension CSP on Firefox 140 ESR).
export async function waitForCondition(targetPage, fn, options = {}, ...args) {
  const limit = options?.timeout ?? timeout;
  const interval = typeof options?.polling === 'number' ? options.polling : 50;
  const res = await tryWaitFor(() => targetPage.evaluate(fn, ...args), {
    limitMs: limit,
    intervalMs: interval,
    ignoreErrors: true,
  });
  if (res.matched) return res.value;
  if (res.error) throw res.error;
  throw new Error(`Timed out after ${limit}ms waiting for page condition.`);
}

export async function openOptions(browser, url) {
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

export async function setGrantsInOptions(browser, optionsUrl, text) {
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

export async function waitForClipboard(browser, description, predicate, limitMs = timeout, optionsUrl = undefined) {
  let clip;
  return waitFor(async () => {
    clip = await readClipboard(browser, optionsUrl);
    return predicate(clip) ? clip : null;
  }, {
    description,
    limitMs,
    intervalMs: 50,
    formatLast: () => `Last clipboard state: ${JSON.stringify(clip)}`,
  });
}

export async function saveOptionsFields(browser, optionsUrl, updates, section = '#settings') {
  const options = await openOptions(browser, optionsUrl);
  try {
    if (section) {
      await options.click(`nav#nav_menu a[href="${section}"]`);
      await waitForCondition(options, h => location.hash === h, { timeout }, section);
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

export async function withOptions(browser, optionsUrl, fn) {
  const options = await openOptions(browser, optionsUrl);
  try {
    return await fn(options);
  } finally {
    await options.close();
  }
}

export async function sendBg(browser, optionsUrl, message) {
  return withOptions(browser, optionsUrl, options =>
    options.evaluate(msg => window.browser.runtime.sendMessage(msg), message));
}

export async function getPrefs(browser, optionsUrl, keys) {
  return sendBg(browser, optionsUrl, { cmd: 'prefs_get', keys });
}

export async function waitForPrefs(browser, optionsUrl, keys, description, predicate, limitMs = timeout) {
  return withOptions(browser, optionsUrl, async options => {
    let last = null;
    return waitFor(async () => {
      last = await options.evaluate(k => window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: k }), keys);
      return predicate(last) ? last : null;
    }, {
      description,
      limitMs,
      intervalMs: 60,
      formatLast: () => `Last prefs: ${JSON.stringify(last)}`,
    });
  });
}

export async function tryWaitForPrefs(browser, optionsUrl, keys, predicate, limitMs = 250) {
  return withOptions(browser, optionsUrl, async options => {
    let last = null;
    const res = await tryWaitFor(async () => {
      last = await options.evaluate(k => window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: k }), keys);
      return predicate(last) ? last : null;
    }, { limitMs, intervalMs: 60 });
    return { matched: res.matched, value: res.matched ? res.value : last };
  });
}

export async function patchPrefs(browser, optionsUrl, patch, { replace = false } = {}) {
  const res = await sendBg(browser, optionsUrl, { cmd: 'prefs_patch', patch, replace });
  assert.equal(res?.ok, true, `prefs_patch failed: ${JSON.stringify(res)}`);
  return res;
}

export async function waitForMenuItem(browser, optionsUrl, id, expected, description, limitMs = timeout) {
  return withOptions(browser, optionsUrl, async options => {
    let present = false;
    return waitFor(async () => {
      present = await options.evaluate(async menuId => {
        try {
          await window.browser.menus.update(menuId, {});
          return true;
        } catch {
          return false;
        }
      }, id);
      return present === expected ? true : null;
    }, {
      description,
      limitMs,
      intervalMs: 50,
      formatLast: () => `Expected menu item "${id}" present=${expected}, got ${present}`,
    });
  });
}

export async function waitForDownload(browser, optionsUrl, description, predicate, limitMs = timeout) {
  return withOptions(browser, optionsUrl, async options => {
    let items = [];
    return waitFor(async () => {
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
      return items.find(predicate) ?? null;
    }, {
      description,
      limitMs,
      intervalMs: 80,
      formatLast: () => `Downloads seen: ${JSON.stringify(items)}`,
    });
  });
}

export async function waitForDownloads(browser, optionsUrl, description, predicate, limitMs = 10_000) {
  return withOptions(browser, optionsUrl, async opt => {
    let items = [];
    return waitFor(async () => {
      items = await opt.evaluate(async () => (await window.browser.downloads.search({}))
        .map(d => ({ id: d.id, url: d.url, state: d.state, filename: d.filename })));
      return predicate(items) || null;
    }, {
      description,
      limitMs,
      intervalMs: 120,
      formatLast: () => `Downloads seen: ${JSON.stringify(items)}`,
    });
  });
}

export async function closeOnboardingTabs(browser, extensionOrigin) {
  const entries = await listPageUrls(browser);
  for (const { page, url } of entries) {
    if (url.startsWith(`${extensionOrigin}/options/onboarding.html`)) {
      await page.close();
    }
  }
}
