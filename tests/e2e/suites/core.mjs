import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  clearClipboard, clickBrowserAction, getBrowserActionBadge, getExtensionOrigin, getScriptErrors,
  hasChromeScope, launchFirefox, navigateOptions, readClipboard, readExtension,
} from '../firefox.mjs';
import { serveFixtures } from '../fixtures.mjs';
import {
  closeOnboardingTabs, enterFullZoom, firstImage, getPrefs, inspectPopup, largeImage, openFixture,
  openOptions, patchPrefs, saveOptionsFields, secondImage, setGrantsInOptions, showsImage, timeout,
  tryWaitFor, tryWaitForPopup, tryWaitForPrefs, waitFor, waitForAnimationFrames, waitForClipboard,
  waitForCondition, waitForImage, waitForPageMatching, waitForPopup, waitForPrefs, withOptions,
} from '../helpers.mjs';

export async function registerCoreSuite(t, ctx) {
  const { browser, directory, fixtures, page, featureOptions, baimFeatureOptions } = ctx;
  const { extensionOrigin, installedId, optionsUrl } = ctx;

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

    let changed = false;
    try {
      await options.click('label.checkbox[for="hz_capWH"]');
      const newValue = await options.$eval('#hz_capWH', input => input.checked);
      assert.notEqual(newValue, oldValue, 'Clicking the caption dimensions setting should change it.');
      await options.click('#save_button');
      await waitForCondition(options, value =>
        document.querySelector('#hz_capWH').defChecked === value &&
          !document.querySelector('#save_button').classList.contains('alert'),
      { polling: 100 }, newValue);
      changed = true;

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
      await page.hover('#outside');
      await waitForPopup(page, 'Popup should hide after K8 check', state => !state.visible);
    } finally {
      if (!options.isClosed()) await options.close().catch(() => {});
      if (changed) {
        await saveOptionsFields(browser, optionsUrl, { hz_capWH: oldValue }).catch(() => {});
      }
    }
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
      await waitFor(async () => (await getBrowserActionBadge(browser, installedId)) === 'X', {
        description: 'K7: Toolbar button should show the disabled "X" badge on x.test',
        limitMs: timeout,
      });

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
      await waitFor(async () => (await getBrowserActionBadge(browser, installedId)) === '', {
        description: 'K7: Re-enabling x.test should clear the toolbar badge',
        limitMs: timeout,
      });
      await page.mouse.move(8, 8);
      await page.hover('#outside');
      await page.hover('#thumbnail');
      await waitForImage(page, 'http://x.test', largeImage,
        'K7: Clicking toolbar toggle a second time should re-enable popup on x.test');
    } finally {
      await setGrantsInOptions(browser, optionsUrl, '');
    }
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
      const fetched = await tryWaitFor(
        () => fixtures.requests.some(r => r.pathname === '/sieve-feed.json'),
        { limitMs: 200 },
      );
      assert.equal(
        fetched.matched,
        false,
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
      await enterFullZoom(page);

      const isFlipped = s => {
        const t1 = s.popupTransform || '';
        const t2 = s.imageTransform || s.image?.transform || '';
        return /matrix\(-\d|scaleX\(-1\)/.test(t1) || /matrix\(-\d|scaleX\(-1\)/.test(t2);
      };

      // Press old binding Q -> must NOT flip.
      await page.keyboard.press('q');
      const flippedByOld = await tryWaitForPopup(page, s => isFlipped(s), 150);
      assert.equal(flippedByOld.matched, false,
        `N3: Old key Q must no longer trigger flipH after rebinding to Shift+H. State: ${JSON.stringify(flippedByOld.state)}`);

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
      const addedInInput = await tryWaitForPrefs(
        browser,
        optionsUrl,
        ['grants'],
        cur => (cur?.grants || []).length > 0,
        250,
      );
      assert.equal(addedInInput.matched, false,
        `P6: Pressing quick grant hotkey inside <input> must not add a rule, got ${JSON.stringify(addedInInput.value?.grants)}`);

      // Blur input, press Alt+Shift+G once -> adds a single host-anchored block rule for x.test.
      await page.bringToFront();
      await page.evaluate(() => document.activeElement?.blur());
      await page.hover('#outside');
      await page.keyboard.down('Alt');
      await page.keyboard.down('Shift');
      await page.keyboard.press('G');
      await page.keyboard.up('Shift');
      await page.keyboard.up('Alt');
      const afterGrant = await waitForPrefs(
        browser,
        optionsUrl,
        ['grants'],
        'P6: Quick grant hotkey should add a host-anchored block rule for x.test',
        cur => (cur?.grants || []).length > 0,
      );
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
      await waitForPrefs(
        browser,
        optionsUrl,
        ['grants'],
        'P6: Pressing quick grant hotkey again should remove the block rule',
        cur => (cur?.grants || []).length === 0,
      );
    } finally {
      await patchPrefs(browser, optionsUrl, { keys: prev.keys, grants: prev.grants ?? [] });
    }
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
        await waitForCondition(options, h => location.hash === h, { timeout }, hash);
        await waitForAnimationFrames(options, 2);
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
    await enterFullZoom(page);
    const fz = await page.evaluate(inspectPopup);
    assert(fz.toolbarButtons.length > 0, 'N11: Toolbar buttons must exist in FZ.');
    for (const btn of fz.toolbarButtons) {
      assert(btn.tag === 'button' || btn.tabIndex >= 0,
        `N11: FZ toolbar button must be focusable: ${JSON.stringify(btn)}`);
    }
    await page.keyboard.press('Escape');
    await waitForPopup(page, 'Popup should hide after N11 check', s => !s.visible);
  });

  await t.test('B12 (F70): Options Save sends prefs_patch with keys.hz_open === "" and persists it in storage', baimFeatureOptions, async () => {
    const prev = await getPrefs(browser, optionsUrl, ['hz', 'keys']);
    try {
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
    } finally {
      await patchPrefs(browser, optionsUrl, { hz: prev.hz, keys: prev.keys });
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
        const savedInvalid = await tryWaitFor(async () => {
          const s = await options.evaluate(async () => ({
            saveStillDirty: Boolean(document.getElementById('save_button')?.classList.contains('alert')),
            stored: await window.browser.storage.local.get('grants'),
          }));
          return (!s.saveStillDirty || JSON.stringify(s.stored.grants || []).includes('[unclosed')) ? s : null;
        }, { limitMs: 300, intervalMs: 60 });
        assert.equal(savedInvalid.matched, false,
          `B12: Clicking Save with an invalid grant must be blocked and not write storage, got ${JSON.stringify(savedInvalid.value)}`);
      });
    } finally {
      await patchPrefs(browser, optionsUrl, { hz: prev.hz, keys: prev.keys, grants: prev.grants ?? [] });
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
      await enterFullZoom(page);
      await page.evaluate(() => {
        const root = document.querySelector('div.imagus')?.shadowRoot;
        const popup = root?.querySelector('#imagus-popup');
        const img = popup?.querySelector(':scope > img.content');
        const tbarBtns = root?.querySelectorAll('#imagus-toolbar button, #imagus-toolbar [data-action]') || [];
        img?.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true, cancelable: true }));
        popup?.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true, cancelable: true }));
        for (const btn of tbarBtns) btn.click();
      });
      const synthFzActed = await tryWaitForPopup(page, s => !s.visible || s.infoVisible, 250);
      assert.equal(synthFzActed.matched, false,
        `B2: Synthetic FZ/toolbar clicks must not close popup or toggle info, state=${JSON.stringify(synthFzActed.state)}`);
      const prefsAfterSynthFz = await opt.evaluate(() =>
        window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['hz'] }));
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
      const synthGalleryActed = await tryWaitForPopup(
        page,
        s => !s.galleryVisible || s.albumCount !== '1 / 2',
        250,
      );
      assert.equal(synthGalleryActed.matched, false,
        `B2: Synthetic gallery thumbnail click must not select/close gallery, state=${JSON.stringify(synthGalleryActed.state)}`);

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
        await waitForAnimationFrames(optPage, 2);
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
        await waitForAnimationFrames(optPage, 2);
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
}

export function registerCoreIsolatedTests({ directory }) {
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
      let tabs = [];
      return waitFor(async () => {
        tabs = await queryTabs();
        return tabs.find(tb => !beforeIds.has(tb.id) && urlMatch(tb.url)) ?? null;
      }, {
        description,
        limitMs: 6_000,
        intervalMs: 80,
        formatLast: () => `Tabs: ${JSON.stringify(tabs)}`,
      });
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

    async function checkMimeProbe(target, jar) {
      await target.hover('#outside');
      await waitForPopup(target, 'N21: hide the preceding download popup', s => !s.visible);
      await target.hover('#noext-img');
      const url = fixtures.origin + '/noext-image';
      await waitForPopup(target, 'N21: open the extensionless PNG', s => showsImage(s, url, largeImage));
      const prior = new Set((await getDownloadList()).map(d => d.id));
      fixtures.clearRequests();
      await target.keyboard.down('Control');
      try {
        await target.keyboard.press('s');
      } finally {
        await target.keyboard.up('Control');
      }
      const saved = await waitFor(async () => (await getDownloadList()).find(d =>
        !prior.has(d.id) && d.url === url && d.state === 'complete'),
      { description: 'N21: save the extensionless PNG in ' + jar });
      assert.match(saved.filename, /\.png$/i);
      const requests = fixtures.requests.filter(r => r.url === url);
      assert(requests.some(r => r.method === 'HEAD'), 'N21: missing MIME probe in ' + jar);
      assert(requests.every(r => r.cookie === (jar === 'container' ? 'baim_jar=container' : '')),
        'N21: wrong cookie jar for ' + jar + ': ' + JSON.stringify(requests));
      await target.hover('#outside');
      await waitForPopup(target, 'N21: hide the extensionless PNG', s => !s.visible);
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
    await waitFor(async () => {
      const list = await getDownloadList();
      return list.find(d => !beforeContainerDls.has(d.id) && d.url.includes('/cookie-download.png') && d.state === 'complete') ?? null;
    }, {
      description: 'Q4 container: Ctrl+S download of /cookie-download.png must complete',
      limitMs: 8_000,
      intervalMs: 100,
    });
    const cDlReqs = fixtures.requests.filter(r => r.pathname === '/cookie-download.png');
    assert(cDlReqs.length >= 1 && cDlReqs.every(r => !r.cookie.includes('baim_jar=default')),
      `Q4 container: download must NEVER send default-store cookie, saw ${JSON.stringify(cDlReqs)}`);
    assert(cDlReqs.some(r => r.cookie.includes('baim_jar=container')),
      `Q4 container: download should carry container cookie, saw ${JSON.stringify(cDlReqs)}`);

    await checkMimeProbe(containerPage, 'container');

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
    await waitFor(async () => {
      const list = await getDownloadList();
      return list.find(d => !beforePrivDls.has(d.id) && d.url.includes('/cookie-download.png') && d.state === 'complete') ?? null;
    }, {
      description: 'Q4 private: Ctrl+S download of /cookie-download.png must complete',
      limitMs: 8_000,
      intervalMs: 100,
    });
    const pDlReqs = fixtures.requests.filter(r => r.pathname === '/cookie-download.png');
    assert(pDlReqs.length >= 1 && pDlReqs.every(r => !r.cookie.includes('baim_jar=default') && !r.cookie.includes('baim_jar=container')),
      `Q4 private: download must NEVER send default or container cookies, saw ${JSON.stringify(pDlReqs)}`);
    await privPage.hover('#outside');
    await waitForPopup(privPage, 'Q4 private: popup should hide after download', s => !s.visible);

    await checkMimeProbe(privPage, 'private');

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
    const histWritten = await tryWaitFor(async () => {
      const visits = await opt.evaluate(async urls => {
        const out = [];
        for (const u of urls) {
          const list = await window.browser.history.getVisits({ url: u });
          out.push({ url: u, count: list.length });
        }
        return out;
      }, [histProbeUrl, largeUrl]);
      return visits.some(v => v.count > 0) ? visits : null;
    }, { limitMs: 250, intervalMs: 60 });
    assert.equal(histWritten.matched, false,
      `Q4 private: history_add from private tab must write 0 history entries, got ${JSON.stringify(histWritten.value)}`);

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
