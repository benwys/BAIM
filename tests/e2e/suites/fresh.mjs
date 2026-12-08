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
  largeImage, listPageUrls, openFixture, openOptions, timeout, waitForCondition, waitForImage,
  waitForPageMatching, waitForPopup,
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
