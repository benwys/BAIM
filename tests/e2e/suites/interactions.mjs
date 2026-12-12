import assert from 'node:assert/strict';
import { setContentColorScheme } from '../firefox.mjs';
import {
  browserSupportsH264Mse, enterFullZoom, findPlayerFrameContext, getPrefs, largeImage,
  openFixture, openOptions, patchPrefs, waitFor, waitForCondition, waitForImage, waitForPlayerVideo,
  waitForPopup, waitForAnimationFrames, tryWaitForPopup, tryWaitFor,
} from '../helpers.mjs';

export async function registerInteractionSuite(t, { browser, page, fixtures: { origin }, optionsUrl, baimFeatureOptions }) {
  async function row(name, hz, run) {
    await t.test(name, baimFeatureOptions, async () => {
      const prev = await getPrefs(browser, optionsUrl, ['hz']);
      await patchPrefs(browser, optionsUrl, { hz: { ...prev.hz, reduceMotion: 'on', ...hz } });
      try {
        await run();
      } finally {
        await patchPrefs(browser, optionsUrl, { hz: prev.hz });
      }
    });
  }

  async function image(title) {
    await openFixture(page, origin);
    if (title) await page.$eval('#thumbnail', (img, text) => { img.title = img.parentElement.title = text; }, title);
    await page.hover('#thumbnail');
    await waitForImage(page, origin, largeImage, 'Expected 640×360 popup');
  }

  await row('N15: speed toast and remembered rate on the next video', {
    videoRememberRate: true, videoRate: 1,
  }, async () => {
    await openFixture(page, origin + '/w3-features.html');
    await page.hover('#video-link-1');
    await waitForPopup(page, 'First video', s => s.visible && s.video?.readyState >= 2 && s.video.playbackRate === 1);
    await page.keyboard.press(']');
    await waitForPopup(page, 'Speed HUD', s => s.toast?.includes('1.25×') && s.video?.playbackRate === 1.25);
    await page.hover('#outside');
    await waitForPopup(page, 'First video closed', s => !s.visible);
    await page.hover('#video-link-2');
    await waitForPopup(page, 'Second video inherits speed', s => s.visible && s.video?.url.endsWith('?v=2') &&
      s.video.readyState >= 2 && s.video.playbackRate === 1.25);
    assert.equal((await getPrefs(browser, optionsUrl, ['hz'])).hz.videoRate, 1.25);
  });

  await row('N15: dark audio poster', {}, async () => {
    const previous = await setContentColorScheme(browser, 0);
    try {
      await openFixture(page, origin + '/w3-features.html');
      await waitForCondition(page, () => matchMedia('(prefers-color-scheme: dark)').matches);
      await page.$eval('#video-link-1', a => { a.href = '/silent.mp3'; });
      await page.hover('#video-link-1');
      await waitForPopup(page, 'Audio poster', s => s.visible);
      await waitForCondition(page, () => document.querySelector('div.imagus').shadowRoot.querySelector('video')?.poster?.startsWith('data:image/'));
      const pixel = await page.evaluate(async () => {
        const video = document.querySelector('div.imagus').shadowRoot.querySelector('video');
        const img = new Image(100, 75);
        // Give the viewBox-only SVG intrinsic dimensions for canvas rasterization.
        const svg = decodeURIComponent(video.poster.slice(video.poster.indexOf(',') + 1));
        img.src = 'data:image/svg+xml,' + encodeURIComponent(svg.replace('<svg ', '<svg width="100" height="75" '));
        await img.decode();
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, 100, 75);
        return [...ctx.getImageData(5, 5, 1, 1).data];
      });
      assert.ok(pixel[3] === 255 && pixel.slice(0, 3).every(c => c < 100), JSON.stringify(pixel));
    } finally {
      await setContentColorScheme(browser, previous);
    }
  });

  await row('N16: strict CSP frame hides controls and offers two video qualities', {
    hideControlsDelay: 350,
  }, async () => {
    await openFixture(page, origin + '/s1-worker-none.html');
    const hls = await browserSupportsH264Mse(page);
    if (hls) await page.$eval('#hls-link', a => { a.href = '/hls/master.m3u8'; });
    await page.hover(hls ? '#hls-link' : '#ext-vjs-webm-link');
    await waitForPopup(page, 'Strict CSP player', s => s.playerFrame?.visible);
    await waitForPlayerVideo(browser, 'Strict CSP playback', v => v.currentTime > 0);
    const context = await findPlayerFrameContext(browser);
    async function frame(fn) {
      const { result } = await browser.connection.send('script.callFunction', {
        target: { context }, functionDeclaration: fn.toString(), arguments: [], awaitPromise: false,
      });
      assert.equal(result.type, 'success', result.exceptionDetails?.text);
      return result.result.value;
    }
    // ESR builds without AVC MSE exercise the same selector with two WebM test levels (#1003).
    if (!hls) await frame(() => {
      const levels = videojs.getPlayers()[document.querySelector('.video-js').id].qualityLevels();
      for (const height of [180, 360]) {
        levels.addQualityLevel({ id: String(height), height, bandwidth: height * 1000, enabled: () => true });
      }
      levels.trigger('change');
      return true;
    });
    await waitFor(() => frame(() => {
      const menu = document.querySelector('.vjs-max-quality-selector-button');
      return Boolean(menu?.getBoundingClientRect().width && menu.textContent.includes('360p') &&
        menu.textContent.includes('180p'));
    }), { description: 'Both quality choices must be available' });
    await waitFor(() => frame(() => document.querySelector('.video-js').classList.contains('vjs-user-inactive')),
      { description: 'Player goes idle after 350 ms', limitMs: 1200 });
    await waitFor(() => frame(() => Number(getComputedStyle(document.querySelector('.vjs-control-bar')).opacity) === 0),
      { description: 'Control bar fades after idle delay', limitMs: 1500 });
  });

  await row('N17: toolbar configurator moves the bar and removes rotate right', { toolbarButtons: 'XLRZ' }, async () => {
    const opt = await openOptions(browser, optionsUrl);
    try {
      await opt.click('nav#nav_menu a[href="#settings"]');
      await opt.waitForSelector('[data-corner-opt=bl]', { visible: true });
      await opt.click('[data-corner-opt=bl]');
      await opt.click('[data-tb-item=R] .tb_btn_label');
      await opt.click('#save_button');
      await waitForCondition(opt, () => !document.querySelector('#save_button').classList.contains('alert'));
    } finally { await opt.close(); }
    assert.equal((await getPrefs(browser, optionsUrl, ['hz'])).hz.toolbarButtons, '@bl:XLZ');
    await image();
    await enterFullZoom(page);
    const toolbar = await page.evaluate(() => {
      const el = document.querySelector('div.imagus').shadowRoot.querySelector('#imagus-toolbar');
      const bar = el.getBoundingClientRect();
      const box = document.querySelector('div.imagus').shadowRoot.querySelector('#imagus-popup').getBoundingClientRect();
      return { nearCorner: bar.width > 0 && Math.abs(bar.left - box.left) < 24 && Math.abs(bar.bottom - box.bottom) < 24,
        corner: el.dataset.corner, buttons: [...el.querySelectorAll('button')].map(b => b.dataset.action) };
    });
    assert.equal(toolbar.corner, 'bottom-left');
    assert.ok(toolbar.nearCorner, 'Toolbar must sit at the bottom left of the popup');
    assert.ok(toolbar.buttons.includes('rotL') && !toolbar.buttons.includes('rotR'));
  });

  await row('N18: centered full zoom ignores a thumbnail near the top left', {
    fzPlacement: 'center', capText: false, capOver: true,
  }, async () => {
    await image();
    await enterFullZoom(page);
    const delta = await page.evaluate(() => {
      const box = document.querySelector('div.imagus').shadowRoot.querySelector('#imagus-popup').getBoundingClientRect();
      return [box.left + box.right - innerWidth, box.top + box.bottom - innerHeight];
    });
    assert.ok(delta.every(d => Math.abs(d) <= 2), JSON.stringify(delta));
  });

  await row('N19: Shift+Tab temporarily toggles Hi-Res and reload restores the preference', { hiRes: true }, async () => {
    async function toggle(value) {
      await page.keyboard.down('Shift');
      try { await page.keyboard.press('Tab'); } finally { await page.keyboard.up('Shift'); }
      await waitForPopup(page, 'Hi-Res ' + value, s => s.toast?.includes('High resolution: ' + value));
    }
    await image();
    await toggle('off');
    assert.equal((await getPrefs(browser, optionsUrl, ['hz'])).hz.hiRes, true);
    await image();
    await toggle('off');
    await toggle('on');
  });

  await row('N20: media badge and scrollable 2000-character caption stay clear of image', {
    capText: true, capMediaBadge: true, capOver: true, capPos: 0,
  }, async () => {
    await image('long '.repeat(400));
    await waitForAnimationFrames(page);
    for (const zoom of [false, true]) {
      if (zoom) await enterFullZoom(page);
      const info = await page.evaluate(() => {
        const root = document.querySelector('div.imagus').shadowRoot;
        const caption = root.querySelector('#imagus-caption');
        const rect = caption.getBoundingClientRect();
        const img = root.querySelector('img.content').getBoundingClientRect();
        return { height: rect.height, limit: innerHeight * 0.3, scroll: caption.scrollHeight > caption.clientHeight,
          clear: rect.bottom <= img.top, badge: root.querySelector('.badge')?.textContent,
          overflow: getComputedStyle(caption).overflowY };
      });
      assert.match(info.overflow, /^(auto|scroll)$/);
      if (!zoom) assert.equal(info.badge, '640 × 360 · PNG');
      assert.ok(info.height > 0 && info.height <= info.limit + 1 && info.scroll && info.clear, JSON.stringify(info));
    }
  });

  await row('N22: filmstrip selects the third album image and stays open', { albumFilmstrip: true }, async () => {
    await openFixture(page, origin + '/w2-features.html');
    await page.hover('#album3');
    await waitForPopup(page, 'Four-item album', s => s.visible && s.albumCount === '1 / 4');
    await enterFullZoom(page);
    await page.click('div.imagus >>> #imagus-filmstrip [data-idx="3"]');
    await waitForPopup(page, 'Third item', s => s.fz && s.albumCount === '3 / 4' && s.image?.url === origin + '/large.png');
    assert.ok(await page.evaluate(() => document.querySelector('div.imagus').shadowRoot
      .querySelector('#imagus-filmstrip [data-idx="3"][aria-current=true]')?.getBoundingClientRect().width > 0));
  });

  await row('N23: configured frame step moves a paused video by 100 ms', { videoFrameStep: 0.1 }, async () => {
    await openFixture(page, origin + '/w3-features.html');
    await page.hover('#video-link-1');
    await waitForPopup(page, 'Playing video', s => s.visible && s.video?.time > 0);
    await page.evaluate(() => {
      const video = document.querySelector('div.imagus').shadowRoot.querySelector('video');
      video.pause();
      video.currentTime = 0.5;
    });
    await waitForPopup(page, 'Paused at 500 ms', s => s.video?.paused && Math.abs(s.video.time - 0.5) < 0.01);
    await page.keyboard.press('.');
    await waitForPopup(page, 'Next frame', s => s.video?.paused && Math.abs(s.video.time - 0.6) < 0.01);
    await page.keyboard.press(',');
    await waitForPopup(page, 'Previous frame', s => s.video?.paused && Math.abs(s.video.time - 0.5) < 0.01);
  });

  for (const enabled of [true, false]) {
    // Linux fires contextmenu on mousedown. Use the default click as a positive control,
    // then verify disabled mode suppresses zoom throughout a long hold and release.
    const action = enabled ? 'default right click enters full zoom' : 'disabled right long-press stays in hover';
    await row('N23: ' + action, { fzOnPress: enabled ? 1 : 0 }, async () => {
      await image();
      await page.mouse.down({ button: 'right' });
      try {
        const during = await tryWaitForPopup(page, s => s.fz && s.visible, 850);
        assert.equal(during.matched, enabled);
      } finally {
        await page.mouse.up({ button: 'right' });
      }
      await waitForAnimationFrames(page);
      await waitForPopup(page, action, s => s.visible && s.fz === enabled);
    });

    await row('N23: drag-to-save enabled=' + enabled, {
      dragToSave: enabled, fzMode: 1, saveFilename: 'drag-' + enabled + '.{ext}',
    }, async () => {
      await image();
      await enterFullZoom(page);
      const { x, y } = await page.evaluate(() => ({ x: innerWidth / 2, y: innerHeight / 2 }));
      await page.mouse.move(x, y);
      await page.mouse.down();
      try {
        await page.mouse.move(x + 250, y, { steps: 10 });
      } finally { await page.mouse.up(); }
      if (enabled) await waitForPopup(page, 'Drag keeps zoom open', s => s.visible && s.fz);
      const opt = await openOptions(browser, optionsUrl);
      try {
        const files = () => opt.evaluate(async flag => (await browser.downloads.search({}))
          .filter(d => d.filename.endsWith('drag-' + flag + '.png')).map(d => d.state), enabled);
        if (enabled) await waitFor(async () => (await files()).includes('complete'), { description: 'Drag save' });
        else assert.equal((await tryWaitFor(async () => (await files()).length, { limitMs: 500 })).matched, false);
        assert.deepEqual(await files(), enabled ? ['complete'] : []);
      } finally { await opt.close(); }
    });
  }

  await t.test('N27: sieve chips, keyboard reorder and live regex validation', baimFeatureOptions, async () => {
    const previous = await getPrefs(browser, optionsUrl, ['sieve', 'sieveBase']);
    const rule = name => ({ link: '^' + name + '$', to: origin + '/large.png' });
    const base = {
      First: rule('one'), Second: rule('two'), Disabled: { ...rule('three'), off: 1 },
      Script: { ...rule('four'), to: ":\nreturn 'ok';" }, _Custom: rule('five'),
    };
    await patchPrefs(browser, optionsUrl, { sieveBase: base, sieve: { ...base, First: rule('edited') } });
    try {
      const opt = await openOptions(browser, optionsUrl);
      try {
        await opt.click('nav#nav_menu a[href="#sieve"]');
        const selector = '#sieve_container > div > [data-action=rule]';
        await opt.waitForSelector(selector);
        const names = () => opt.$$eval(selector, els => els.filter(el => el.getClientRects().length).map(el => el.textContent));
        for (const [chip, name] of Object.entries({ disabled: 'Disabled', custom: '_Custom', modified: 'First', js: 'Script' })) {
          await opt.click('[data-filter=' + chip + ']');
          await waitFor(async () => (await names()).join() === name, { description: 'Filter ' + chip });
          await opt.click('#sieve_filter_clear');
          assert.deepEqual(await names(), Object.keys(base));
        }
        await opt.evaluate(sel => document.querySelectorAll(sel)[1].focus(), selector);
        await opt.keyboard.down('Alt');
        try { await opt.keyboard.press('ArrowUp'); } finally { await opt.keyboard.up('Alt'); }
        const order = ['Second', 'First', 'Disabled', 'Script', '_Custom'];
        assert.deepEqual(await names(), order);
        await opt.click('#save_button');
        await waitForCondition(opt, () => !document.querySelector('#save_button').classList.contains('alert'));
        const stored = await opt.evaluate(async () => Object.keys((await browser.storage.local.get('sieve')).sieve));
        assert.deepEqual(stored, order);
        await opt.focus(selector);
        await opt.keyboard.press('Enter');
        await opt.click('#sieve_container pre[data-name=link]');
        // Ace pairs brackets while typing. Paste one unmatched opening bracket as a single edit.
        await opt.evaluate(() => {
          window.ace.edit(document.querySelector('#sieve_container pre[data-name=link]')).setValue('[', -1);
        });
        await waitForCondition(opt, () => [...document.querySelectorAll('.sieve_inline_validation')]
          .some(el => el.getClientRects().length && el.textContent.trim()));
      } finally { await opt.close(); }
    } finally { await patchPrefs(browser, optionsUrl, previous); }
  });
}
