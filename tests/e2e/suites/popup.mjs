import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { clearClipboard, hasChromeScope, readClipboard } from '../firefox.mjs';
import {
  checkGallerySelection, enterFullZoom, firstImage, getPageUrl, getPrefs, hoverToolbarExpanded,
  inspectPopup, largeImage, openFixture, openOptions, patchPrefs, saveOptionsFields, secondImage,
  showsImage, timeout, tryWaitForPopup, waitFor, waitForAnimationFrames, waitForClipboard,
  waitForCondition, waitForDownload, waitForImage, waitForPopup,
} from '../helpers.mjs';
import { registerZoomTests } from './zoom.mjs';

export async function registerPopupSuite(t, ctx) {
  const { browser, directory, explicitExt, fixtures, isM1fExit, page, featureOptions, baimFeatureOptions } = ctx;
  const optionsUrl = ctx.optionsUrl;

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

  await t.test('K1: hovering a CSS background-image element shows its full-size image', featureOptions, async () => {
    await openFixture(page, `${fixtures.origin}/w1-media.html`);
    await page.hover('#css-bg');
    const state = await waitForImage(page, fixtures.origin, largeImage,
      'K1: Hovering the CSS background element should display the 640×360 image');
    assert(state.image.renderedWidth > 96, 'K1: Popup should enlarge the CSS background image.');
    await page.hover('#outside');
    await waitForPopup(page, 'Popup should hide after CSS background hover', state => !state.visible);
  });

  await t.test('K4 & D26: full zoom rotates 4x counter-clockwise back to 0 and outside click closes without navigating', baimFeatureOptions, async () => {
    await openFixture(page, `${fixtures.origin}/w1-media.html`);
    await page.hover('#thumbnail');
    await waitForImage(page, fixtures.origin, largeImage, 'K4: Popup should open before entering Full Zoom');

    await enterFullZoom(page);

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

      await enterFullZoom(page);
      // Zoom above 100% (naturalWidth = 640).
      for (let i = 0; i < 4; i++) {
        const cur = await page.evaluate(inspectPopup);
        if (cur.image?.renderedWidth > cur.image?.width + 20) break;
        const prevW = cur.image?.renderedWidth ?? 0;
        await page.keyboard.press('+');
        await waitForPopup(page, 'P10: Pressing + should enlarge image',
          s => s.visible && s.image && s.image.renderedWidth > prevW + 1);
      }
      const zoomedIn = await waitForPopup(page, 'P10: Zoomed-in image (>100%) should have image-rendering: pixelated',
        s => s.visible && s.image?.visible && s.image.renderedWidth > s.image.width + 1 &&
          s.image.imageRendering === 'pixelated');
      assert.equal(zoomedIn.image.imageRendering, 'pixelated');

      // Zoom back down to <= 100% and verify pixelated is cleared.
      for (let i = 0; i < 8; i++) {
        const cur = await page.evaluate(inspectPopup);
        if (cur.image?.renderedWidth <= cur.image?.width) break;
        const prevW = cur.image?.renderedWidth ?? 0;
        await page.keyboard.press('-');
        await waitForPopup(page, 'P10: Pressing - should shrink image',
          s => s.visible && s.image && s.image.renderedWidth < prevW - 1);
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
    await enterFullZoom(page);

    const box = (await page.evaluate(inspectPopup)).popupRect;
    const cx = box.left + box.width / 2;
    const cy = box.top + box.height / 2;
    const dx = Math.min(120, box.width / 4);
    const dy = Math.min(80, box.height / 4);
    await page.mouse.move(cx - dx, cy - dy);
    await waitForAnimationFrames(page, 2);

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
      await waitForAnimationFrames(page, 2);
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
    fixtures.clearRequests();
    const response = await page.goto(`${fixtures.origin}/iframes.html`);
    assert.equal(response?.status(), 200, 'Firefox must load /iframes.html.');
    await waitForCondition(page, () => {
      const same = document.getElementById('same-frame');
      return document.readyState === 'complete' &&
        document.querySelectorAll('iframe').length === 2 &&
        same?.contentDocument?.readyState === 'complete' &&
        Boolean(same?.contentDocument?.querySelector('#frame-thumb'));
    });
    await waitFor(() =>
      fixtures.requests.filter(r => r.pathname === '/iframe-inner.html').length >= 2 &&
      page.frames().length >= 3,
    { description: 'K9 & D34: Both same-origin and cross-origin iframe documents should load', limitMs: timeout });
    await waitForAnimationFrames(page, 2);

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

  await t.test('P3: hz.zoomStep=25 scales FZ width by x1.25 on + and /1.25 on -', baimFeatureOptions, async () => {
    await openFixture(page, `${fixtures.origin}/w2-features.html`);
    await page.hover('#thumbnail');
    await waitForImage(page, fixtures.origin, largeImage, 'P3: Popup should open before entering FZ');
    await enterFullZoom(page);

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

  async function saveImage(selector, url) {
    await page.hover(selector);
    await waitForPopup(page, 'N21: enlarge ' + selector, s => showsImage(s, url, largeImage));
    await page.keyboard.down('Control');
    try {
      await page.keyboard.press('s');
    } finally {
      await page.keyboard.up('Control');
    }
  }

  for (const convert of ['off', 'png']) {
    const name = convert === 'off' ? 'original.webp' : 'converted.png';
    await t.test('N21: Ctrl+S saves the WebP fixture as ' + name, baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['hz']);
      await patchPrefs(browser, optionsUrl, { hz: {
        ...prev.hz, saveConvert: convert, saveFilename: name.split('.')[0] + '.{ext}',
      } });
      try {
        await openFixture(page, fixtures.origin + '/w2-features.html');
        const url = fixtures.origin + '/x.webp';
        await saveImage('#webp-link img', url);
        const saved = await waitForDownload(browser, optionsUrl, 'N21: download ' + name,
          d => d.state === 'complete' && d.filename.endsWith(name));
        const bytes = await readFile(saved.filename);
        if (convert === 'off') {
          assert.equal(saved.url, url);
          assert.deepEqual(bytes, await readFile(new URL('../fixtures/x.webp', import.meta.url)));
        } else {
          assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
          assert.equal(bytes.toString('ascii', 12, 16), 'IHDR');
          assert.equal(bytes.readUInt32BE(16), largeImage.width);
          assert.equal(bytes.readUInt32BE(20), largeImage.height);
        }
      } finally {
        await patchPrefs(browser, optionsUrl, { hz: prev.hz });
      }
    });
  }

  await t.test('N21: Ctrl+S saves a data PNG intact and leaves keyboard input responsive', baimFeatureOptions, async () => {
    const prev = await getPrefs(browser, optionsUrl, ['hz']);
    await patchPrefs(browser, optionsUrl, { hz: {
      ...prev.hz, saveConvert: 'off', saveFilename: 'data-image.{ext}',
    } });
    try {
      await openFixture(page, fixtures.origin + '/w2-features.html');
      const url = await page.$eval('#standalone-img', img => {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        canvas.getContext('2d').drawImage(img, 0, 0);
        img.src = canvas.toDataURL();
        return img.src;
      });
      await saveImage('#standalone-img', url);
      await waitForPopup(page, 'N21: the save shortcut should produce feedback', s => s.visible && s.toast);
      await page.keyboard.press('Escape');
      await waitForPopup(page, 'N21: Escape still closes the popup after saving', s => !s.visible);
      const saved = await waitForDownload(browser, optionsUrl, 'N21: download the data PNG',
        d => d.state === 'complete' && d.filename.endsWith('data-image.png'));
      assert.deepEqual(await readFile(saved.filename), Buffer.from(url.split(',')[1], 'base64'));
    } finally {
      await patchPrefs(browser, optionsUrl, { hz: prev.hz });
    }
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

  await t.test('N4: toolbar buttons have localized title/aria-label and info panel shows 640 x 360 and image/png', baimFeatureOptions, async () => {
    await openFixture(page, `${fixtures.origin}/w2-features.html`);
    await page.hover('#thumbnail');
    await waitForImage(page, fixtures.origin, largeImage, 'N4: Popup should open before FZ');
    await enterFullZoom(page);

    const fz = await page.evaluate(inspectPopup);
    assert(fz.toolbarButtons.length > 0, `N4: Expected visible toolbar buttons in FZ, got ${JSON.stringify(fz)}`);
    for (const btn of fz.toolbarButtons) {
      assert(btn.title.trim().length > 0 && btn.ariaLabel.trim().length > 0,
        `N4: Every toolbar button must have localized title and aria-label: ${JSON.stringify(btn)}`);
    }

    // Click the info toggle button and verify 640 x 360 and image/png appear.
    const infoBtn = fz.toolbarButtons.find(b => /info/i.test(`${b.action} ${b.id} ${b.title} ${b.ariaLabel}`));
    assert(infoBtn, `N4: Expected an info button in toolbar: ${JSON.stringify(fz.toolbarButtons)}`);
    await hoverToolbarExpanded(page);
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
      await enterFullZoom(page);
      await page.keyboard.press('Enter');
      const afterExitHover = await waitForPopup(page,
        'P5: With hz.fzExitTo="hover", leaving FZ must keep popup visible in hover mode',
        s => s.visible && !s.fz);
      assert.equal(afterExitHover.visible, true);
      // Must now be back in hover mode, so mouse-out hides it.
      await page.hover('#outside');
      await waitForPopup(page, 'P5: After exiting FZ to hover, mouse-out should hide popup', s => !s.visible);

      // Now verify fzExitTo="close" hides immediately on second Enter.
      await patchPrefs(browser, optionsUrl, { hz: { ...prev.hz, fzExitTo: 'close' } });
      await openFixture(page, `${fixtures.origin}/w2-features.html`);
      await page.hover('#thumbnail');
      await waitForImage(page, fixtures.origin, largeImage, 'P5: Hover popup should open for close mode');
      await enterFullZoom(page);
      await page.keyboard.press('Enter');
      await waitForPopup(page, 'P5: With fzExitTo="close", second Enter must hide popup', s => !s.visible);
    } finally {
      await patchPrefs(browser, optionsUrl, { hz: prev.hz });
    }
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

  await t.test('F36: untrusted page-script clicks, injected buttons, and tampered data-action in toolbar have no effect', baimFeatureOptions, async () => {
    const prev = await getPrefs(browser, optionsUrl, ['hz']);
    try {
      await openFixture(page, `${fixtures.origin}/w2-features.html`);
      await page.hover('#thumbnail');
      await waitForImage(page, fixtures.origin, largeImage, 'F36: Popup should open before FZ');
      await enterFullZoom(page);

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
      await hoverToolbarExpanded(page);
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
      await waitFor(
        () => fixtures.requests.some(r => r.url.includes('/album-two.png?n7=2')),
        { description: 'N7: Neighbour image must be preloaded before user navigates', limitMs: 1_500 },
      );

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
      const advanced = await tryWaitForPopup(page, s => s.albumCount !== '3 / 3', 1_500);
      assert.equal(advanced.matched, false,
        `N7: Pressing any key must stop the slideshow. Last popup state: ${JSON.stringify(advanced.state)}`);

      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after N7 check', s => !s.visible);
    } finally {
      await page.hover('#outside').catch(() => {});
      await waitForPopup(page, 'Popup should hide after N7 check', s => !s.visible).catch(() => {});
      await patchPrefs(browser, optionsUrl, { hz: prev.hz });
    }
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
      await waitForAnimationFrames(page, 2);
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
      await enterFullZoom(page);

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
        await enterFullZoom(page);
        await hoverToolbarExpanded(page);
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
      await waitForAnimationFrames(page, 3);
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

  await t.test('Q6: alterDownload retries HTML-returning download via content blob and enforces the 100 MiB fallback limit with DOWNLOAD_FAILED toast', baimFeatureOptions, async () => {
    const enMessages = JSON.parse(await readFile(join(directory, '_locales', 'en', 'messages.json'), 'utf8'));
    const dlFailText = enMessages.DOWNLOAD_FAILED?.message || '';
    assert(dlFailText.length > 0, 'Q6: en locale must define DOWNLOAD_FAILED.');
    const opt = await openOptions(browser, optionsUrl);
    fixtures.resetQ6Alter();
    try {
      await openFixture(page, `${fixtures.origin}/q6-alter.html`);

      // 1. HTML fallback (F121): GET #1 preview -> PNG; GET #2 background download -> 200 text/html; GET #3 content alterDownload -> PNG blob.
      await page.hover('#alter-html-thumb');
      await waitForImage(page, fixtures.origin, { ...largeImage, path: '/q6-alter-html.png' },
        'Q6: Hovering #alter-html-thumb should display /q6-alter-html.png preview');
      const beforeHtmlIds = new Set(await opt.evaluate(async () =>
        (await window.browser.downloads.search({})).map(d => d.id)));
      await page.bringToFront();
      await page.keyboard.down('Control');
      await page.keyboard.press('s');
      await page.keyboard.up('Control');

      const blobDl = await waitFor(async () => {
        const list = await opt.evaluate(async () =>
          (await window.browser.downloads.search({})).map(d => ({
            id: d.id, url: d.url, filename: d.filename, state: d.state,
          })));
        return list.find(d => !beforeHtmlIds.has(d.id) && d.url.startsWith('blob:') && d.state === 'complete') ?? null;
      }, {
        description: 'Q6: HTML-returning background download must retry via content alterDownload and complete as a blob download',
        limitMs: 10_000,
        intervalMs: 80,
      });
      assert(fixtures.getQ6AlterStats().htmlGets >= 3,
        `Q6: Expected >= 3 GETs to /q6-alter-html.png (preview + HTML reject + alterDownload retry), got ${JSON.stringify(fixtures.getQ6AlterStats())}`);
      assert(existsSync(blobDl.filename), `Q6: alterDownload blob file must exist at ${blobDl.filename}`);
      const savedBytes = await readFile(blobDl.filename);
      assert.deepEqual(
        [savedBytes[0], savedBytes[1], savedBytes[2], savedBytes[3]],
        [0x89, 0x50, 0x4e, 0x47],
        `Q6: alterDownload fallback must save real PNG bytes, not HTML (first 4 bytes: ${JSON.stringify([...savedBytes.subarray(0, 4)])})`,
      );
      const staleHtmlEntries = (await opt.evaluate(async () =>
        (await window.browser.downloads.search({})).map(d => ({ id: d.id, url: d.url, state: d.state }))))
        .filter(d => !beforeHtmlIds.has(d.id) && d.url === `${fixtures.origin}/q6-alter-html.png`);
      assert.equal(staleHtmlEntries.length, 0,
        `Q6/F121: Bogus HTML background download entry must be erased on retry, saw ${JSON.stringify(staleHtmlEntries)}`);

      await page.bringToFront();
      await page.hover('#outside');
      await waitForPopup(page, 'Q6: Popup should hide after HTML fallback check', s => !s.visible);

      // 2. Over-limit (Content-Length 100 MiB + 1): background 403 -> alterDownload retry -> aborts pre-body, shows DOWNLOAD_FAILED toast, 0 blob downloads.
      await page.hover('#alter-overcap-thumb');
      await waitForImage(page, fixtures.origin, { ...largeImage, path: '/q6-alter-overcap.png' },
        'Q6: Hovering #alter-overcap-thumb should display /q6-alter-overcap.png preview');
      const beforeCapIds = new Set(await opt.evaluate(async () =>
        (await window.browser.downloads.search({})).map(d => d.id)));
      await page.bringToFront();
      await page.keyboard.down('Control');
      await page.keyboard.press('s');
      await page.keyboard.up('Control');

      const toastState = await waitForPopup(page,
        `Q6: Over-limit (100 MiB + 1) alterDownload must show localized DOWNLOAD_FAILED toast (${dlFailText})`,
        s => Boolean(s.toast && s.toast.includes(dlFailText)),
        10_000);
      assert(toastState.toast.includes(dlFailText),
        `Q6: Expected toast containing ${JSON.stringify(dlFailText)}, got ${JSON.stringify(toastState.toast)}`);
      const capStats = fixtures.getQ6AlterStats();
      assert(capStats.overcapGets >= 3,
        `Q6: Expected >= 3 GETs to /q6-alter-overcap.png (preview + 403 + alterDownload probe), got ${JSON.stringify(capStats)}`);
      assert(capStats.overcapBytesSent < 4 * 1024 * 1024,
        `Q6: Over-cap alterDownload must abort without buffering 100 MiB + 1, sent ${capStats.overcapBytesSent} bytes`);
      const afterCapBlobs = (await opt.evaluate(async () =>
        (await window.browser.downloads.search({})).map(d => ({ id: d.id, url: d.url }))))
        .filter(d => !beforeCapIds.has(d.id) && d.url.startsWith('blob:'));
      assert.equal(afterCapBlobs.length, 0,
        `Q6: Over-cap alterDownload must create 0 blob downloads, saw ${JSON.stringify(afterCapBlobs)}`);
    } finally {
      await opt.close().catch(() => {});
      await page.bringToFront().catch(() => {});
      await page.hover('#outside').catch(() => {});
      await waitForPopup(page, 'Popup should hide after Q6 alterDownload check', s => !s.visible).catch(() => {});
    }
  });

  await t.test('Q11: 50 hover/hide cycles keep shadow-root node count flat with a single host', baimFeatureOptions, async () => {
    const prev = await getPrefs(browser, optionsUrl, ['hz']);
    await patchPrefs(browser, optionsUrl, { hz: { ...prev.hz, delay: 0, reduceMotion: 'on' } });
    try {
      await openFixture(page, fixtures.origin);
      const measureShadow = () => page.evaluate(() => {
        const hosts = document.querySelectorAll('div.imagus');
        const root = hosts[0]?.shadowRoot;
        return {
          hosts: hosts.length,
          nodes: root ? root.querySelectorAll('*').length : -1,
        };
      });

      // Warm up lazy popup/caption/style elements with 2 full hover/hide cycles.
      for (let w = 0; w < 2; w++) {
        await page.hover('#thumbnail');
        await waitForImage(page, fixtures.origin, largeImage, `Q11 warm-up ${w + 1}: thumbnail should open`);
        await page.hover('#outside');
        await waitForPopup(page, `Q11 warm-up ${w + 1}: popup should hide`, s => !s.visible);
      }

      const baseline = await measureShadow();
      assert.equal(baseline.hosts, 1, `Q11: Expected exactly 1 div.imagus host, got ${baseline.hosts}`);
      assert(baseline.nodes > 0, `Q11: Shadow root must contain popup nodes, got ${baseline.nodes}`);

      let maxNodes = baseline.nodes;
      for (let cycle = 1; cycle <= 50; cycle++) {
        await page.hover('#thumbnail');
        await waitForImage(page, fixtures.origin, largeImage, `Q11 cycle ${cycle}: thumbnail should open`);
        await page.hover('#outside');
        await waitForPopup(page, `Q11 cycle ${cycle}: popup should hide`, s => !s.visible);
        if (cycle % 10 === 0) {
          const sample = await measureShadow();
          assert.equal(sample.hosts, 1, `Q11 cycle ${cycle}: host count must stay 1, got ${sample.hosts}`);
          if (sample.nodes > maxNodes) maxNodes = sample.nodes;
        }
      }

      const after50 = await measureShadow();
      assert.equal(after50.hosts, 1, `Q11: Host count after 50 cycles must stay 1, got ${after50.hosts}`);
      assert.equal(after50.nodes, baseline.nodes,
        `Q11: Shadow-root node count leaked across 50 hover/hide cycles (${baseline.nodes} -> ${after50.nodes}, max=${maxNodes}).`);
      assert(maxNodes <= baseline.nodes + 2,
        `Q11: Shadow-root node count spiked during 50 cycles (baseline=${baseline.nodes}, max=${maxNodes}).`);
    } finally {
      await page.hover('#outside').catch(() => {});
      await waitForPopup(page, 'Popup should hide after Q11 DOM-leak check', s => !s.visible).catch(() => {});
      await patchPrefs(browser, optionsUrl, { hz: prev.hz });
    }
  });
}
