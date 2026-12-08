import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  clearClipboard, getExtensionOrigin, getScriptErrors, hasChromeScope, launchFirefox, readExtension,
} from '../firefox.mjs';
import { serveFixtures } from '../fixtures.mjs';
import {
  browserSupportsH264Mse, closeOnboardingTabs, enterFullZoom, getPrefs, inspectPlayerFrameVideo,
  inspectPopup, openFixture, openOptions, patchPrefs, timeout, tryWaitForPopup, waitFor,
  waitForAnimationFrames, waitForClipboard, waitForCondition, waitForPlayerVideo, waitForPopup,
} from '../helpers.mjs';

export async function registerVideoSuite(t, ctx) {
  const { browser, directory, fixtures, page, featureOptions, baimFeatureOptions } = ctx;
  const optionsUrl = ctx.optionsUrl;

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
      await waitForPopup(page, 'K2: Content script should stay initialized and hidden before replay',
        s => s.initialized && !s.visible);
      await waitForAnimationFrames(page, 2);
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
      await page.hover('#outside').catch(() => {});
      await waitForPopup(page, 'K2: Popup should hide after Video.js check', s => !s.visible).catch(() => {});
      await patchPrefs(browser, optionsUrl, { hz: prev.hz });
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
    await page.hover('#outside');
    await waitForPopup(page, 'K2: Popup should hide after WebM clip', state => !state.visible);
  });

  await t.test('N6: video remembered volume, speed keys (1.25x), loop, wheel volume, and Picture-in-Picture', baimFeatureOptions, async () => {
    const opt = await openOptions(browser, optionsUrl);
    const prev = await opt.evaluate(() =>
      window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['hz', 'keys'] }));
    const initPatch = await opt.evaluate(patch =>
      window.browser.runtime.sendMessage({ cmd: 'prefs_patch', patch }), {
      hz: { ...prev.hz, videoRememberVolume: true, wheelVolume: true, mediaVolume: 80 },
      keys: { ...prev.keys, pip: 'Alt+Shift+P', videoLoop: 'Alt+Shift+V' },
    });
    assert.equal(initPatch?.ok, true, `N6: prefs_patch failed: ${JSON.stringify(initPatch)}`);
    try {
      await openFixture(page, `${fixtures.origin}/w3-features.html`);
      await page.hover('#video-link-1');
      await waitForPopup(page, 'N6: First WebM video should open and play',
        s => s.visible && s.video?.visible && s.video.readyState >= 2 && !s.video.error);

      // Speed key ] -> playbackRate 1.25, \ -> reset to 1.0.
      await page.keyboard.press(']');
      const afterSpeedUp = await waitForPopup(page, 'N6: Speed key ] should set playbackRate=1.25',
        s => s.visible && Math.abs((s.video?.playbackRate ?? 1) - 1.25) <= 0.02);
      assert(Math.abs((afterSpeedUp.video?.playbackRate ?? 1) - 1.25) <= 0.02);
      await page.keyboard.press('\\');
      const afterSpeedReset = await waitForPopup(page, 'N6: Speed reset \\ should restore playbackRate 1',
        s => s.visible && Math.abs((s.video?.playbackRate ?? 0) - 1) <= 0.02);
      assert(Math.abs(afterSpeedReset.video.playbackRate - 1) <= 0.02);

      // Remembered volume: set volume to 0.3, wait for prefs persistence, close, open second video -> 0.3.
      await page.evaluate(() => {
        const video = document.querySelector('div.imagus')?.shadowRoot?.querySelector('#imagus-popup video');
        if (video) {
          video.volume = 0.3;
          video.dispatchEvent(new Event('volumechange'));
        }
      });
      await waitFor(async () => {
        const cur = await opt.evaluate(() =>
          window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['hz'] }));
        return cur?.hz?.mediaVolume === 30;
      }, { description: 'N6: Remembered volume 30% should persist in hz.mediaVolume', limitMs: timeout, intervalMs: 60 });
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
      const afterLoop = await waitForPopup(page, 'N6: videoLoop hotkey must toggle video.loop',
        s => s.visible && s.video?.loop === !loopBefore);
      assert.equal(afterLoop.video.loop, !loopBefore, 'N6: videoLoop hotkey must toggle video.loop.');

      // Wheel-to-volume while video popup is active (hz.wheelVolume=true); keep pointer on trigger so hover stays open.
      const volBeforeWheel = afterLoop.video.volume;
      await page.mouse.wheel({ deltaY: -120 });
      const afterWheel = await waitForPopup(page,
        `N6: Wheel-up with hz.wheelVolume=true should raise volume above ${volBeforeWheel}`,
        s => s.visible && s.video && s.video.volume > volBeforeWheel);
      assert(afterWheel.visible && afterWheel.video.volume > volBeforeWheel);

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

      const pipCheck = await waitForCondition(page, () => {
        const host = document.querySelector('div.imagus');
        const root = host?.shadowRoot;
        const video = root?.querySelector('#imagus-popup video');
        const msgArea = root?.querySelector('#imagus-message-area');
        const entered = Boolean(window.__baimPipEntered || document.pictureInPictureElement === host || root?.pictureInPictureElement === video);
        const toast = msgArea?.textContent?.trim() || '';
        return (entered || toast.length > 0) ? { entered, toast } : null;
      }, { timeout });
      assert(pipCheck.entered || pipCheck.toast.length > 0,
        `N6: PiP action must either enter Picture-in-Picture or show a localized error toast, got ${JSON.stringify(pipCheck)}`);
      if (pipCheck.entered) {
        await page.hover('#outside');
        await waitForPopup(page, 'N6: Popup chrome should hide on mouse-out while PiP stays active', s => !s.visible);
        await waitForAnimationFrames(page, 3);
        const pipAlive = await page.evaluate(() => {
          const root = document.querySelector('div.imagus')?.shadowRoot;
          const video = root?.querySelector('#imagus-popup video');
          return { paused: video?.paused, inPip: Boolean(document.pictureInPictureElement) };
        });
        assert.equal(pipAlive.inPip, true, 'N6: PiP must stay active after popup hides.');
        assert.equal(pipAlive.paused, false, 'N6: Video must keep playing while in PiP after mouse-out.');
        await page.evaluate(() => document.exitPictureInPicture?.().catch(() => {}));
        await waitForCondition(page, () => !document.pictureInPictureElement, { timeout });
      }
    } finally {
      await page.evaluate(() => document.exitPictureInPicture?.().catch(() => {})).catch(() => {});
      await page.hover('#outside').catch(() => {});
      await waitForPopup(page, 'Popup should hide after N6 check', s => !s.visible).catch(() => {});
      await opt.evaluate(patch =>
        window.browser.runtime.sendMessage({ cmd: 'prefs_patch', patch }), { hz: prev.hz, keys: prev.keys }).catch(() => {});
      await opt.close().catch(() => {});
    }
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
        const video = await waitForPlayerVideo(
          browser,
          `S1 §4.1: Expected currentTime > 0.5 within 5s from hover for ${cspPath} ${selector}`,
          v => v.currentTime > 0.5,
          Math.max(500, deadline - performance.now()),
        );
        assert(video.currentTime > 0.5);
        await page.hover('#outside');
        await waitForPopup(page, `S1 §4.1: Popup should hide after ${cspPath} ${selector}`, s => !s.visible);
      }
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
      await waitForPlayerVideo(
        browser,
        'B10: Expected S1 player video currentTime > 0.5 before capture',
        v => v.currentTime > 0.5,
        Math.max(500, deadline - performance.now()),
      );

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
      await waitForPlayerVideo(
        browser,
        'Q5: S1 player video should advance before FZ',
        v => v.currentTime > 0.3,
        Math.max(500, deadline - performance.now()),
      );

      // Enter Full Zoom and focus inside the extension player iframe so input originates in-frame.
      await enterFullZoom(page);
      const fzState = await page.evaluate(inspectPopup);
      const rect = fzState.playerFrame?.rect;
      assert(rect && rect.width > 50 && rect.height > 50,
        `Q5: Expected visible player frame rect in FZ, got ${JSON.stringify(fzState.playerFrame)}`);
      const clickX = rect.left + rect.width * 0.5;
      const clickY = rect.top + rect.height * 0.3;
      await page.mouse.click(clickX, clickY);
      await waitForAnimationFrames(page, 2);

      const before = await inspectPlayerFrameVideo(browser);
      assert(before, 'Q5: Could not inspect video inside S1 player frame.');

      // Speed up (]) -> 1.25x, reset (\) -> 1.0x.
      await page.keyboard.press(']');
      await waitForPlayerVideo(browser,
        'Q5: Speed key ] inside S1 FZ frame must set playbackRate=1.25',
        v => Math.abs(v.playbackRate - 1.25) <= 0.02, 3_000);

      await page.keyboard.press('\\');
      const afterReset = await waitForPlayerVideo(browser,
        'Q5: Speed reset \\ inside S1 FZ frame must restore playbackRate=1',
        v => Math.abs(v.playbackRate - 1) <= 0.02, 3_000);

      // Volume up key (ArrowUp) inside focused S1 FZ frame raises volume.
      const volBeforeKey = afterReset.volume;
      await page.keyboard.press('ArrowUp');
      await waitForPlayerVideo(browser,
        `Q5: Volume key ArrowUp inside S1 FZ frame must raise volume above ${volBeforeKey}`,
        v => v.volume > volBeforeKey, 3_000);

      // Loop toggle (Alt+Shift+V).
      await page.keyboard.down('Alt');
      await page.keyboard.down('Shift');
      await page.keyboard.press('V');
      await page.keyboard.up('Shift');
      await page.keyboard.up('Alt');
      const afterLoop = await waitForPlayerVideo(browser,
        `Q5: Loop shortcut inside S1 FZ frame must toggle video.loop (${before.loop} -> ${!before.loop})`,
        v => v.loop === !before.loop, 3_000);

      // Wheel relay in FZ over S1 player frame: Ctrl+wheel raises volume, plain wheel zooms popup.
      const volBefore = afterLoop.volume;
      await page.mouse.move(clickX, clickY);
      await page.keyboard.down('Control');
      await page.mouse.wheel({ deltaY: -120 });
      await page.keyboard.up('Control');
      await waitForPlayerVideo(browser,
        `Q5: Ctrl+wheel-up over S1 FZ frame must relay and raise volume above ${volBefore}`,
        v => v.volume > volBefore, 3_000);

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
      const earlyNative = await tryWaitForPopup(page, s => s.visible, 700);
      assert.equal(earlyNative.matched, false, 'Q5/F50: Video popup must stay hidden during hz.delay=1500.');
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
      const earlyS1 = await tryWaitForPopup(page, s => s.visible, 700);
      assert.equal(earlyS1.matched, false, 'Q5/F50: S1 HLS popup must stay hidden during hz.delay=1500.');
      await waitForPopup(page,
        'Q5/F50: S1 HLS player frame should open after hz.delay=1500',
        s => s.visible && Boolean(s.playerFrame?.visible),
        6_000);
      const s1OpenElapsed = performance.now() - t1;
      assert(s1OpenElapsed >= 1_100, `Q5/F50: S1 HLS frame opened too early for hz.delay=1500 (${s1OpenElapsed.toFixed(0)}ms)`);
      await waitForPlayerVideo(browser,
        'Q5/F50: S1 HLS video must play after hz.delay=1500',
        v => v.currentTime > 0.2, 5_000);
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
}

export function registerVideoIsolatedTests({ directory }) {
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
      const created = await waitFor(async () => {
        const tabs = await opt.evaluate(() => window.__baimCreatedTabs.slice());
        const requested = fixtures.requests.some(r => r.pathname === '/hls/clip.m3u8');
        if (tabs.length > 0 && (requested || tabs.some(tb => tb.url.includes('/hls/clip.m3u8')))) {
          return tabs;
        }
        return null;
      }, {
        description: `Q5: Pressing O after S1 5 s fallback error must open ${fixtures.origin}/hls/clip.m3u8`,
        limitMs: 5_000,
        intervalMs: 100,
      });
      for (const tb of created) {
        await opt.evaluate(id => window.browser.tabs.remove(id).catch(() => {}), tb.id);
      }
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
}
