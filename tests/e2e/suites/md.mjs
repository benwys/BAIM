import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { navigateOptions } from '../firefox.mjs';
import {
  firstImage, getPrefs, largeImage, openFixture, patchPrefs, sendBg, timeout,
  waitForAnimationFrames, waitForCondition, waitForDownload, waitForDownloads, waitForImage,
  waitForMenuItem, waitForPopup, withOptions,
} from '../helpers.mjs';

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
}
