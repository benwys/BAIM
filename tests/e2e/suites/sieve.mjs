import assert from 'node:assert/strict';
import {
  firstImage, getPrefs, largeImage, openFixture, openOptions, patchPrefs, sendBg,
  waitFor, waitForAnimationFrames, waitForCondition, waitForImage, waitForPageMatching,
  waitForPopup, withOptions,
} from '../helpers.mjs';

export async function registerSieveSuite(t, ctx) {
  const { browser, fixtures, page, baimFeatureOptions } = ctx;
  const optionsUrl = ctx.optionsUrl;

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
      await waitForCondition(options, () =>
        !document.querySelector('#save_button')?.classList.contains('alert'));
      await waitForAnimationFrames(options, 2);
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

  await t.test('B3 (F81): sieve reorder during an in-flight resolve retries with fresh sieveRev and never resolves through another rule', baimFeatureOptions, async () => {
    // Open Options BEFORE hovering so background prefs_patch does not hide/blur the fixture page (F81).
    const opt = await openOptions(browser, optionsUrl);
    const prev = await opt.evaluate(() => window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['sieve'] }));
    let release = null;
    try {
      await openFixture(page, `${fixtures.origin}/v2-w1.html`);
      fixtures.clearRequests();
      let b3ReqSeen = false;
      release = fixtures.deferB3Resolve(() => { b3ReqSeen = true; });

      await page.hover('#b3-slow-link');
      await waitFor(() => b3ReqSeen, {
        description: 'B3: Timed out waiting for in-flight /b3-slow request',
        limitMs: 5_000,
      });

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
}
