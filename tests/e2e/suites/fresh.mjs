import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import {
  getExtensionOrigin, getScriptErrors, hasChromeScope, launchFirefox, navigateOptions, readExtension,
} from '../firefox.mjs';
import { serveFixtures } from '../fixtures.mjs';
import {
  largeImage, listPageUrls, measureFirstHello, openFixture, openOptions, timeout, tryWaitFor,
  waitFor, waitForCondition, waitForImage, waitForMenuItem, waitForPageMatching, waitForPopup,
} from '../helpers.mjs';

export function registerFreshSuite({ directory, hasOnboardingPage }) {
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
    }, async st => {
      const page = await browser.newPage();
      page.setDefaultTimeout(timeout);
      const helloTiming = await measureFirstHello(page, fixtures.origin);
      assert(Number.isFinite(helloTiming.initAfterLoadMs) && helloTiming.totalMs < 5_000,
        `Q11: Fresh-profile first-hello initialization exceeded bound: ${JSON.stringify(helloTiming)}`);
      st.diagnostic(`Q11 first-hello latency (fresh): ${helloTiming.initAfterLoadMs}ms (nav->init=${helloTiming.totalMs}ms, dom=${helloTiming.domReadyMs}ms)`);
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

  if (!hasOnboardingPage) return;

  test(`Q10 (F17): browser quit and relaunch on same IndexedDB profile preserves settings, skips onboarding, restores context menus, and hovers cleanly at ${directory}`, {
    timeout: 90_000,
  }, async t => {
    const extension = await readExtension(directory);
    if (extension.manifestVersion !== 2 || !extension.id) {
      t.skip('F17 restart scenario requires MV2 BAIM add-on with Gecko ID');
      return;
    }
    extension.uuid = randomUUID();
    const expectedOrigin = `moz-extension://${extension.uuid}`;
    const profile = await mkdtemp(join(tmpdir(), 'baim-e2e-restart-'));
    const fixtures = await serveFixtures();
    let browser;
    t.after(async () => {
      try {
        await browser?.close();
      } finally {
        await Promise.all([fixtures.close(), rm(profile, { force: true, recursive: true })]);
      }
    });

    // Session 1: fresh install -> onboarding opens once -> verify menus -> persist custom prefs -> quit Firefox completely.
    browser = await launchFirefox(profile, extension, fixtures, { seedStorage: false });
    const installed1 = await browser.installExtension(directory);
    assert.equal(installed1.id, extension.id);
    const origin1 = await getExtensionOrigin(browser, installed1.id, extension.uuid);
    assert.equal(origin1, expectedOrigin);
    const optionsUrl = new URL(extension.options, origin1).href;

    const onb1 = await waitForPageMatching(
      browser,
      url => url.startsWith(`${origin1}/options/onboarding.html`),
      'Q10/F17 session 1: fresh install should open onboarding.html once',
    );
    await onb1.waitForSelector('#open_options', { visible: true });
    await onb1.click('#open_options');
    await waitForCondition(onb1, () =>
      location.pathname.endsWith('/options/options.html') && Boolean(document.querySelector('#save_button')),
    { timeout });
    await onb1.close();

    await waitForMenuItem(browser, optionsUrl, 'open-options', true,
      'Q10/F17 session 1: toolbar Options context menu item must exist on fresh install');
    await waitForMenuItem(browser, optionsUrl, 'ignore-element', true,
      'Q10/F17 session 1: ignore-element context menu item must exist on fresh install');

    const opt1 = await openOptions(browser, optionsUrl);
    const patchRes = await opt1.evaluate(async () => {
      const cur = await window.browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['hz', 'md'] });
      return window.browser.runtime.sendMessage({
        cmd: 'prefs_patch',
        patch: {
          hz: { ...cur.hz, maxW: 333 },
          md: { ...cur.md, enabled: true },
          grants: [{ op: '!', url: 'restart-check.invalid/' }],
        },
      });
    });
    assert.equal(patchRes?.ok, true, `Q10/F17 session 1: prefs_patch failed: ${JSON.stringify(patchRes)}`);
    await opt1.close();

    await waitForMenuItem(browser, optionsUrl, 'md-download-all', true,
      'Q10/F17 session 1: md-download-all context menu item must exist when md.enabled is true');

    // Full browser quit (Session 1 terminates; profile stays on disk).
    await browser.close();
    browser = undefined;

    // Session 2: cold relaunch of a fresh Firefox process against the exact same profile directory.
    browser = await launchFirefox(profile, extension, fixtures, { seedStorage: false });
    const installed2 = await browser.installExtension(directory);
    assert.equal(installed2.id, extension.id);
    const origin2 = await getExtensionOrigin(browser, installed2.id, extension.uuid);
    assert.equal(origin2, expectedOrigin);
    const optionsUrl2 = new URL(extension.options, origin2).href;

    // Temporary BiDi installExtension fires onInstalled(reason="install") on Session 2; close any
    // temporary-install onboarding tab, then trigger a non-onInstalled cold restart via runtime.reload()
    // so menus and startup state are verified on a genuine cold boot without onInstalled (F17).
    await tryWaitFor(async () => {
      const entries = await listPageUrls(browser);
      const onbs = entries.filter(e => e.url.startsWith(`${origin2}/options/onboarding.html`));
      for (const e of onbs) await e.page.close().catch(() => {});
      return onbs.length > 0;
    }, { limitMs: 1_000, intervalMs: 60 });

    const preReloadOpt = await openOptions(browser, optionsUrl2);
    await preReloadOpt.evaluate(() => {
      setTimeout(() => window.browser.runtime.reload(), 50);
    });
    await waitForCondition(preReloadOpt, () => false, { timeout: 2_000 }).catch(() => {});

    // Wait for the reloaded extension background to become responsive again.
    const opt2 = await waitFor(async () => {
      try {
        return await openOptions(browser, optionsUrl2);
      } catch {
        return null;
      }
    }, {
      description: 'Q10/F17 session 2: Options page should reopen cleanly after cold restart reload',
      limitMs: 8_000,
      intervalMs: 150,
    });

    // Onboarding must NOT reopen on the non-onInstalled cold restart.
    const reopenedOnb = await tryWaitFor(async () => {
      const entries = await listPageUrls(browser);
      const tabs = entries.filter(e => e.url.startsWith(`${origin2}/options/onboarding.html`));
      return tabs.length > 0 ? tabs : null;
    }, { limitMs: 600, intervalMs: 60 });
    assert.equal(reopenedOnb.matched, false,
      'Q10/F17 session 2: Cold restart on existing profile must not reopen onboarding.html.');

    // Persisted IndexedDB settings must survive full browser quit + relaunch + cold reload intact.
    const persisted = await opt2.evaluate(async () => {
      const storage = await window.browser.storage.local.get(['schemaVersion', 'onboarding']);
      const prefs = await window.browser.runtime.sendMessage({
        cmd: 'prefs_get',
        keys: ['hz', 'md', 'grants'],
      });
      return { storage, prefs };
    });
    await opt2.close();

    // F17: Context menus (Options, Ignore element, and md-download-all from persisted md.enabled=true)
    // must be registered on cold startup without onInstalled.
    await waitForMenuItem(browser, optionsUrl2, 'open-options', true,
      'Q10/F17 session 2: toolbar Options context menu item must survive browser restart without onInstalled');
    await waitForMenuItem(browser, optionsUrl2, 'ignore-element', true,
      'Q10/F17 session 2: ignore-element context menu item must survive browser restart without onInstalled');
    await waitForMenuItem(browser, optionsUrl2, 'md-download-all', true,
      'Q10/F17 session 2: md-download-all context menu item must survive browser restart when md.enabled=true');

    assert.equal(persisted.storage.schemaVersion, 1, 'Q10/F17: schemaVersion 1 must persist across browser restart.');
    assert(persisted.storage.onboarding?.completed,
      `Q10/F17: onboarding.completed must persist across browser restart, got ${JSON.stringify(persisted.storage.onboarding)}`);
    assert.equal(persisted.prefs.hz?.maxW, 333, 'Q10/F17: hz.maxW=333 must persist across browser restart.');
    assert.equal(persisted.prefs.md?.enabled, true, 'Q10/F17: md.enabled=true must persist across browser restart.');
    assert(
      (persisted.prefs.grants || []).some(g => g.op === '!' && g.url === 'restart-check.invalid/'),
      `Q10/F17: Custom grant must persist across browser restart, got ${JSON.stringify(persisted.prefs.grants)}`,
    );

    // Hover works immediately after browser restart.
    const page2 = await browser.newPage();
    page2.setDefaultTimeout(timeout);
    await openFixture(page2, fixtures.origin);
    await page2.hover('#thumbnail');
    await waitForImage(page2, fixtures.origin, largeImage,
      'Q10/F17 session 2: Hovering thumbnail after browser restart must enlarge image immediately');
    await page2.hover('#outside');
    await waitForPopup(page2, 'Q10/F17 session 2: Popup should hide on mouse-out', s => !s.visible);
    await page2.close();

    if (await hasChromeScope(browser)) {
      const errors = await getScriptErrors(browser, origin2);
      assert.equal(errors.length, 0, `Q10/F17: Uncaught add-on errors after browser restart:\n${errors.join('\n')}`);
    }
  });
}
