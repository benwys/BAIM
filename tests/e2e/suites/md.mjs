import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { navigateOptions } from '../firefox.mjs';
import {
  firstImage, getPrefs, largeImage, openFixture, openOptions, patchPrefs, sendBg, timeout,
  tryWaitFor, waitForAnimationFrames, waitForCondition, waitForDownload, waitForDownloads,
  waitForImage, waitForMenuItem, waitForPopup, withOptions,
} from '../helpers.mjs';

const GALLERY_CHECKBOX = '#imagus-gallery input[type="checkbox"]';
const GALLERY_SAVE_SELECTED = '#imagus-gallery [data-md-action="save-selected"], #imagus-gallery button.md-save-selected';

// F130: on Firefox 140 ESR a trusted click sent right after scrollIntoView can
// be hit-tested before the scroll reaches the compositor, so it misses the
// control. Wait until the control's rect is stable, record where the trusted
// pointerdown lands, and click again only when it provably missed the control.
// A click that reaches the control but has no effect still fails the caller.
async function clickGalleryControl(page, selector, index, label) {
  for (let attempt = 1; ; attempt++) {
    const center = await page.evaluate(async (sel, i) => {
      const root = document.querySelector('div.imagus')?.shadowRoot;
      const el = root?.querySelectorAll(sel)[i];
      if (!el) return null;
      el.scrollIntoView({ block: 'nearest' });
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      let previous = '';
      for (let n = 0; n < 30; n++) {
        await frame();
        const r = el.getBoundingClientRect();
        const key = `${r.left},${r.top},${r.width},${r.height}`;
        if (key === previous) break;
        previous = key;
      }
      await frame();
      window.__baimMdHit = null;
      window.addEventListener('pointerdown', e => {
        const hit = e.composedPath()[0];
        const labels = Array.from(el.labels || []);
        window.__baimMdHit = {
          onControl: hit === el || el.contains(hit) || labels.some(l => l.contains(hit)),
          node: `${hit?.nodeName || '?'}${hit?.id ? `#${hit.id}` : ''}${typeof hit?.className === 'string' && hit.className ? `.${hit.className}` : ''}`,
          x: e.clientX,
          y: e.clientY,
        };
      }, { capture: true, once: true });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, selector, index);
    assert(center && center.x > 0 && center.y > 0,
      `${label} must have a clickable rect, got ${JSON.stringify(center)}`);
    await page.mouse.click(center.x, center.y);
    const hit = await page.evaluate(async () => {
      for (let n = 0; n < 60 && !window.__baimMdHit; n++) {
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      return window.__baimMdHit;
    });
    if (hit?.onControl) return attempt;
    assert(attempt < 3,
      `${label}: three trusted clicks at ${JSON.stringify(center)} missed the control; last pointerdown ${JSON.stringify(hit)}`);
    console.log(`[F130] ${label}: pointerdown at ${JSON.stringify(center)} landed on ${JSON.stringify(hit)}; clicking again`);
  }
}

export async function registerMdSuite(t, ctx) {
  const { browser, directory, fixtures, page, baimFeatureOptions } = ctx;
  const { extensionOrigin, optionsUrl } = ctx;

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
      await waitForDownloads(browser, optionsUrl,
        'MD3: Expected 3 completed downloads for visible mode',
        items => items.filter(d => !beforeIds.has(d.id) && d.state === 'complete').length >= 3,
        10_000);
      // Brief settle to ensure no fourth disallowed album/icon download arrives.
      await delay(300);
      const newlyDone = (await withOptions(browser, optionsUrl, opt =>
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

  await t.test('MD2, MD5, F43 & F44: gallery grid ignores untrusted clicks, updates native checkboxes on trusted clicks, and downloads in md.saveDir order', baimFeatureOptions, async () => {
    assert.equal(existsSync(join(directory, 'mass-download', 'content-gallery.js')), true,
      'MD2: src/mass-download/content-gallery.js must exist.');
    const prev = await getPrefs(browser, optionsUrl, ['md']);
    await patchPrefs(browser, optionsUrl, {
      md: { ...prev.md, enabled: true, saveDir: 'md-gal', filename: 'selected/{index:03}_{name}.{ext}', showProgressTab: false, delayMs: 0 },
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
      await waitForAnimationFrames(page, 2);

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
        await clickGalleryControl(page, GALLERY_CHECKBOX, idx, `MD2: Checkbox ${idx}`);
        await waitForCondition(page, i => {
          const root = document.querySelector('div.imagus')?.shadowRoot;
          return Boolean(root?.querySelectorAll('#imagus-gallery input[type="checkbox"]')[i]?.checked);
        }, { timeout }, idx);
      }

      const nativeChecked = await page.evaluate(() => {
        const root = document.querySelector('div.imagus')?.shadowRoot;
        return Array.from(root?.querySelectorAll('#imagus-gallery input[type="checkbox"]') || [], b => b.checked);
      });
      assert.deepEqual(nativeChecked, [true, false, true],
        `F44: Trusted clicks on checkboxes 1 & 3 must leave native .checked=[true,false,true], got ${JSON.stringify(nativeChecked)}`);

      await clickGalleryControl(page, GALLERY_SAVE_SELECTED, 0, 'MD2: Save selected button');

      const done = await waitForDownloads(browser, optionsUrl,
        'MD2: Selecting 2 of 3 items should create 2 completed downloads',
        items => {
          const filtered = items.filter(d => !beforeIds.has(d.id) && d.state === 'complete')
            .sort((a, b) => a.id - b.id);
          return filtered.length >= 2 ? filtered : null;
        },
        10_000);
      assert.equal(done.length, 2, `MD2: Selecting 2 of 3 items should create 2 downloads, got ${JSON.stringify(done)}`);
      assert(done.every(d => d.filename.replaceAll('\\', '/').includes('/md-gal/')),
        `MD2: Downloads should save into md.saveDir (md-gal/), got ${JSON.stringify(done)}`);
      assert.deepEqual(done.map(d => d.filename.replaceAll('\\', '/').split('/md-gal/').pop()),
        ['selected/001_album-one.png', 'selected/002_large.png']);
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
      await waitForAnimationFrames(page, 2);

      // Select item 2 (/album-two.png?n7=2) and force GET 404 so the save fails.
      await clickGalleryControl(page, GALLERY_CHECKBOX, 1, 'MD-16: Checkbox 1');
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
      await clickGalleryControl(page, GALLERY_SAVE_SELECTED, 0, 'MD-16: Save selected button');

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
        await clickGalleryControl(page, GALLERY_CHECKBOX, 1, 'MD-16: Checkbox 1 (reselect)');
        await waitForCondition(page, () => {
          const root = document.querySelector('div.imagus')?.shadowRoot;
          return Boolean(root?.querySelectorAll('#imagus-gallery input[type="checkbox"]')[1]?.checked);
        });
      }
      const retryEnabled = await page.evaluate(sel => {
        const btn = document.querySelector('div.imagus')?.shadowRoot?.querySelector(sel);
        return Boolean(btn && !btn.disabled);
      }, GALLERY_SAVE_SELECTED);
      assert(retryEnabled, 'MD-16: Save selected button must be enabled after failure.');
      await clickGalleryControl(page, GALLERY_SAVE_SELECTED, 0, 'MD-16: Save selected button (retry)');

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

  await t.test('Q6: MD3 albumMode current expands only same-gallery album while all expands every album', baimFeatureOptions, async () => {
    const opt = await openOptions(browser, optionsUrl);
    const prev = await opt.evaluate(() => window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['md'] }));
    const listDone = async beforeIds => (await opt.evaluate(async () =>
      (await window.browser.downloads.search({})).map(d => ({ id: d.id, url: d.url, state: d.state }))))
      .filter(d => !beforeIds.has(d.id) && d.state === 'complete');
    try {
      const pageUrl = `${fixtures.origin}/md-albums.html?gallery=1&page=1`;
      // 1. albumMode: "current" -> standalone image + 2 same-gallery album items (3 total), 0 foreign-gallery items.
      const patchCurrent = await opt.evaluate(patch =>
        window.browser.runtime.sendMessage({ cmd: 'prefs_patch', patch }), {
        md: {
          ...prev.md,
          enabled: true,
          albumMode: 'current',
          minImageSize: 500,
          excludedExtensions: ['ico'],
          excludedKeywords: ['icon'],
          showProgressTab: false,
          delayMs: 0,
        },
      });
      assert.equal(patchCurrent?.ok, true, `Q6: Failed to patch md.albumMode=current: ${JSON.stringify(patchCurrent)}`);
      await openFixture(page, pageUrl);
      const tabId = await opt.evaluate(async url => {
        const tabs = await window.browser.tabs.query({});
        return tabs.find(tb => tb.url === url)?.id ?? null;
      }, pageUrl);
      assert(tabId, 'Q6: Could not locate md-albums fixture tab ID.');

      const beforeCurrent = new Set((await opt.evaluate(async () =>
        (await window.browser.downloads.search({})).map(d => d.id))));
      const startCurrent = await opt.evaluate(id =>
        window.browser.runtime.sendMessage({ cmd: 'md:start', tabId: id }), tabId);
      assert(startCurrent && !startCurrent.error, `Q6: md:start (current) failed: ${JSON.stringify(startCurrent)}`);

      await waitForDownloads(browser, optionsUrl,
        'Q6: albumMode=current must complete 3 downloads (standalone + 2 same-gallery items)',
        items => items.filter(d => !beforeCurrent.has(d.id) && d.state === 'complete').length >= 3,
        10_000);
      const extraCurrent = await tryWaitFor(async () => {
        const items = await listDone(beforeCurrent);
        return items.length > 3 ? items : null;
      }, { limitMs: 400, intervalMs: 60 });
      assert.equal(extraCurrent.matched, false,
        `Q6: albumMode=current must not download foreign-gallery items, got ${JSON.stringify(extraCurrent.value)}`);

      const doneCurrent = await listDone(beforeCurrent);
      assert.equal(doneCurrent.length, 3, `Q6: Expected exactly 3 downloads in current mode, got ${JSON.stringify(doneCurrent)}`);
      for (const expectedPath of ['/large.png?mdq6=1', '/album-one.png?same=1', '/album-two.png?same=2']) {
        assert(doneCurrent.some(d => d.url === `${fixtures.origin}${expectedPath}`),
          `Q6: albumMode=current missing ${expectedPath} in ${JSON.stringify(doneCurrent)}`);
      }
      assert(!doneCurrent.some(d => d.url.includes('n7=')),
        `Q6: albumMode=current must exclude foreign album /album-n7.html items: ${JSON.stringify(doneCurrent)}`);

      // 2. albumMode: "all" -> standalone image + 2 same-gallery items + 3 foreign-gallery items (6 total).
      const patchAll = await opt.evaluate(patch =>
        window.browser.runtime.sendMessage({ cmd: 'prefs_patch', patch }), {
        md: {
          ...prev.md,
          enabled: true,
          albumMode: 'all',
          minImageSize: 500,
          excludedExtensions: ['ico'],
          excludedKeywords: ['icon'],
          showProgressTab: false,
          delayMs: 0,
        },
      });
      assert.equal(patchAll?.ok, true, `Q6: Failed to patch md.albumMode=all: ${JSON.stringify(patchAll)}`);
      await openFixture(page, pageUrl);
      const beforeAll = new Set((await opt.evaluate(async () =>
        (await window.browser.downloads.search({})).map(d => d.id))));
      const startAll = await opt.evaluate(id =>
        window.browser.runtime.sendMessage({ cmd: 'md:start', tabId: id }), tabId);
      assert(startAll && !startAll.error, `Q6: md:start (all) failed: ${JSON.stringify(startAll)}`);

      await waitForDownloads(browser, optionsUrl,
        'Q6: albumMode=all must complete 6 downloads (standalone + both albums)',
        items => items.filter(d => !beforeAll.has(d.id) && d.state === 'complete').length >= 6,
        12_000);
      const doneAll = await listDone(beforeAll);
      assert.equal(doneAll.length, 6, `Q6: Expected exactly 6 downloads in all mode, got ${JSON.stringify(doneAll)}`);
      for (const expectedPath of [
        '/large.png?mdq6=1',
        '/album-one.png?same=1',
        '/album-two.png?same=2',
        '/album-one.png?n7=1',
        '/album-two.png?n7=2',
        '/large.png?n7=3',
      ]) {
        assert(doneAll.some(d => d.url === `${fixtures.origin}${expectedPath}`),
          `Q6: albumMode=all missing ${expectedPath} in ${JSON.stringify(doneAll)}`);
      }
    } finally {
      await opt.evaluate(() => window.browser.runtime.sendMessage({ cmd: 'md:stop' })).catch(() => {});
      await opt.evaluate(patch =>
        window.browser.runtime.sendMessage({ cmd: 'prefs_patch', patch }), { md: prev.md }).catch(() => {});
      await opt.close().catch(() => {});
    }
  });

  await t.test('Q6: keys.downloadAll hotkey triggers Mass Download page scan when md.enabled is true and is inert when false', baimFeatureOptions, async () => {
    const opt = await openOptions(browser, optionsUrl);
    const prev = await opt.evaluate(() =>
      window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['md', 'keys'] }));
    try {
      // 1. Hotkey bound while md.enabled=false must remain completely inert (MD1 gate).
      await opt.evaluate(patch =>
        window.browser.runtime.sendMessage({ cmd: 'prefs_patch', patch }), {
        md: { ...prev.md, enabled: false, showProgressTab: false, delayMs: 0 },
        keys: { ...prev.keys, downloadAll: 'Alt+Shift+M' },
      });
      await openFixture(page, `${fixtures.origin}/mass-download.html`);
      const beforeDisabled = new Set(await opt.evaluate(async () =>
        (await window.browser.downloads.search({})).map(d => d.id)));
      await page.hover('#outside');
      await page.keyboard.down('Alt');
      await page.keyboard.down('Shift');
      await page.keyboard.press('M');
      await page.keyboard.up('Shift');
      await page.keyboard.up('Alt');

      const disabledHit = await tryWaitFor(async () => {
        const list = await opt.evaluate(async () =>
          (await window.browser.downloads.search({})).map(d => ({ id: d.id, url: d.url })));
        const added = list.filter(d => !beforeDisabled.has(d.id));
        return added.length > 0 ? added : null;
      }, { limitMs: 400, intervalMs: 60 });
      assert.equal(disabledHit.matched, false,
        `Q6: keys.downloadAll must trigger 0 downloads when md.enabled=false, saw ${JSON.stringify(disabledHit.value)}`);

      // 2. Enable md and press real trusted Alt+Shift+M -> downloads all 3 visible images.
      await opt.evaluate(patch =>
        window.browser.runtime.sendMessage({ cmd: 'prefs_patch', patch }), {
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
        keys: { ...prev.keys, downloadAll: 'Alt+Shift+M' },
      });
      await openFixture(page, `${fixtures.origin}/mass-download.html`);
      const beforeEnabled = new Set(await opt.evaluate(async () =>
        (await window.browser.downloads.search({})).map(d => d.id)));
      await page.bringToFront();
      await page.hover('#outside');
      await page.keyboard.down('Alt');
      await page.keyboard.down('Shift');
      await page.keyboard.press('M');
      await page.keyboard.up('Shift');
      await page.keyboard.up('Alt');

      const done = await waitForDownloads(browser, optionsUrl,
        'Q6: Trusted keys.downloadAll hotkey must complete 3 visible-mode downloads',
        items => {
          const added = items.filter(d => !beforeEnabled.has(d.id) && d.state === 'complete');
          return added.length >= 3 ? added : null;
        },
        10_000);
      assert.equal(done.length, 3, `Q6: Expected 3 hotkey downloads, got ${JSON.stringify(done)}`);
      for (const expectedPath of ['/large.png?md=1', '/album-one.png?md=2', '/album-two.png?md=3']) {
        assert(done.some(d => d.url === `${fixtures.origin}${expectedPath}`),
          `Q6: keys.downloadAll missing ${expectedPath} in ${JSON.stringify(done)}`);
      }
    } finally {
      await opt.evaluate(() => window.browser.runtime.sendMessage({ cmd: 'md:stop' })).catch(() => {});
      await opt.evaluate(patch =>
        window.browser.runtime.sendMessage({ cmd: 'prefs_patch', patch }), { md: prev.md, keys: prev.keys }).catch(() => {});
      await opt.close().catch(() => {});
    }
  });

  await t.test('MD6: pause retains the queue, resume finishes it, history skips repeats until forgotten',
    baimFeatureOptions, () => withScan(ctx, { concurrency: 1, delayMs: 1000, crossSessionDedup: true },
      async ({ progress, start, until, status }) => {
        await openFixture(page, `${fixtures.origin}/mass-download.html`);
        const added = await start();
        await until(s => s.stats.completed === 1 && s.stats.queued === 2);
        await progress.click('#md-pause-resume');
        await until(s => s.phase === 'paused');
        await delay(1200);
        assert.equal((await added()).length, 1);
        assert.equal((await status()).stats.queued, 2);
        await progress.click('#md-pause-resume');
        await until(s => s.stats.completed === 3);
        assert.equal((await added()).filter(d => d.state === 'complete').length, 3);
        const repeat = await start();
        const skipped = await until(s => s.stats.skipped === 3);
        assert(skipped.rows.every(row => row.reason === 'previous_download'));
        assert.deepEqual(await repeat(), []);
        await progress.click('#md-forget-history');
        const again = await start();
        await until(s => s.stats.completed === 3);
        assert.equal((await again()).filter(d => d.state === 'complete').length, 3);
      }));

  await t.test('MD7: visible skips foreign albums, all resolves 20 lazy slides with bounded concurrency and a CSS picker',
    baimFeatureOptions, () => withScan(ctx, {}, async ({ progress, start, until, configure }) => {
      await page.evaluate(() => {
        document.querySelector('main').innerHTML = `<a href="/md-lazy">Foreign album</a>
          <div style="width:600px;height:600px;background-image:url('/large.png?css=1')"></div>`;
      });
      const visible = await start();
      await until(s => s.stats.completed === 1 && !s.active);
      assert.deepEqual((await visible()).map(d => d.url), [`${fixtures.origin}/large.png?css=1`]);
      assert(!fixtures.requests.some(r => r.pathname.startsWith('/md-')));
      await configure({ albumMode: 'all' });
      const added = await start(true);
      const review = await until(s => s.stats.queued === 21);
      assert.deepEqual(review.rows.map(r => r.url).sort(), [
        ...Array.from({ length: 20 }, (_, i) => `${fixtures.origin}/large.png?slide=${i}`),
        `${fixtures.origin}/large.png?css=1`,
      ].sort());
      assert.equal(new Set(fixtures.requests.filter(r => r.pathname.startsWith('/md-hop/')).map(r => r.pathname)).size, 20);
      assert(fixtures.mdHops.peak > 0 && fixtures.mdHops.peak <= 4, `peak ${fixtures.mdHops.peak}`);
      assert.deepEqual(await added(), []);
      await progress.waitForSelector('tr[data-row-id] input.md-pick');
      const selected = await progress.evaluate(() => {
        const boxes = Array.from(document.querySelectorAll('tr[data-row-id] input.md-pick'));
        for (const box of boxes.slice(1)) box.click();
        return boxes[0].closest('tr').dataset.rowId;
      });
      await progress.click('#md-save-selected');
      await until(s => !s.active && s.stats.completed === 1);
      assert.deepEqual((await added()).map(d => d.url), [review.rows.find(r => r.id === selected).url]);
    }));

  await t.test('MD8: page fetch recovers blocked and HTML downloads and reports a localized 10 MiB limit',
    baimFeatureOptions, () => withScan(ctx, {}, async ({ progress, start, until }) => {
      await page.evaluate(() => {
        document.querySelector('main').innerHTML = ['blocked', 'html', 'limit'].map(id =>
          `<a href="/md8-${id}.png"><img src="/thumb.png" alt="${id}"></a>`).join('');
      });
      const added = await start();
      const result = await until(s => !s.active && s.stats.total === 3);
      assert.equal(result.stats.completed, 2, JSON.stringify([result, fixtures.requests]));
      assert.equal(result.rows.find(r => r.url.endsWith('/md8-limit.png')).error, 'md_blob_too_large');
      await progress.waitForSelector('tr[data-status="failed"]');
      const details = await progress.$eval('tr[data-status="failed"] .col-details', el => el.innerText);
      assert.match(details, /10 MiB/);
      assert.doesNotMatch(details, /md_blob_too_large/i);
      for (const row of result.rows) {
        const gets = fixtures.requests.filter(r => r.url === row.url && r.method === 'GET');
        assert.deepEqual(gets.map(r => r.mode), ['no-cors', 'cors']);
      }
      const files = (await added()).filter(d => d.state === 'complete');
      assert.deepEqual(files.map(d => d.filename.split('/').pop()).sort(), ['md8-blocked.png', 'md8-html.png']);
      assert(files.every(d => d.url.startsWith('blob:')));
    }));
}

async function withScan(ctx, prefs, run) {
  const { browser, optionsUrl, extensionOrigin, page, fixtures } = ctx;
  const previous = await getPrefs(browser, optionsUrl, ['md']);
  const progress = await browser.newPage();
  const configure = patch => patchPrefs(browser, optionsUrl, {
    md: { ...previous.md, enabled: true, albumMode: 'visible', showProgressTab: false,
      minImageSize: 500, delayMs: 0, ...prefs, ...patch },
  });
  const message = (cmd, extra) => progress.evaluate(payload =>
    window.browser.runtime.sendMessage(payload), { cmd, ...extra });
  const status = () => message('md:getStatus');
  const downloads = () => progress.evaluate(async () =>
    (await window.browser.downloads.search({})).map(({ id, url, filename, state }) => ({ id, url, filename, state })));
  const start = async (picker = false) => {
    const tabId = await progress.evaluate(async url =>
      (await window.browser.tabs.query({})).find(tab => tab.url === url)?.id, page.url());
    assert(tabId);
    const before = new Set((await downloads()).map(d => d.id));
    const result = await message('md:start', { tabId, picker });
    assert.equal(result.ok, true, JSON.stringify(result));
    await progress.evaluate(async () => window.browser.tabs.update((await window.browser.tabs.getCurrent()).id, { active: true }));
    return async () => (await downloads()).filter(d => !before.has(d.id));
  };
  const until = async predicate => {
    const result = await tryWaitFor(async () => {
      const current = await status();
      return predicate(current) ? current : null;
    }, { limitMs: 10000, intervalMs: 60 });
    if (!result.matched) assert.fail(JSON.stringify([await status(), fixtures.requests.slice(-6)]));
    return result.value;
  };
  try {
    await configure({});
    await navigateOptions(progress, browser, `${extensionOrigin}/options/mass-download-progress.html`);
    await progress.waitForSelector('#md-count-total');
    await openFixture(page, `${fixtures.origin}/md4-retry.html`);
    fixtures.clearRequests();
    await run({ progress, start, until, configure, status });
  } finally {
    await message('md:stop');
    await progress.close();
    await patchPrefs(browser, optionsUrl, { md: previous.md });
  }
}
