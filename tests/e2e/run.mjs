import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  getExtensionOrigin, getScriptErrors, hasChromeScope, launchFirefox, navigateOptions, readExtension,
} from './firefox.mjs';
import { serveFixtures } from './fixtures.mjs';
import {
  closeOnboardingTabs, measureFirstHello, openOptions, timeout, waitForAnimationFrames,
  waitForCondition,
} from './helpers.mjs';
import { registerCoreIsolatedTests, registerCoreSuite } from './suites/core.mjs';
import { registerFreshSuite } from './suites/fresh.mjs';
import { registerHeaderTests } from './suites/headers.mjs';
import { registerInteractionSuite } from './suites/interactions.mjs';
import { registerMdSuite } from './suites/md.mjs';
import { registerPopupSuite } from './suites/popup.mjs';
import { registerSieveSuite } from './suites/sieve.mjs';
import { registerVideoIsolatedTests, registerVideoSuite } from './suites/video.mjs';

const VALID_SUITES = ['core', 'popup', 'sieve', 'video', 'interactions', 'md', 'fresh'];
const MAIN_SUITE_REGISTRARS = {
  core: registerCoreSuite,
  popup: registerPopupSuite,
  sieve: registerSieveSuite,
  video: registerVideoSuite,
  interactions: registerInteractionSuite,
  md: registerMdSuite,
};

function parseSelectedSuites(suiteArgs, freshProfile) {
  const hasExplicitSuite = Array.isArray(suiteArgs) && suiteArgs.length > 0;
  if (freshProfile && !hasExplicitSuite) {
    return { selected: new Set(['fresh']), hasExplicitSuite: false };
  }
  if (!hasExplicitSuite) {
    return { selected: new Set(VALID_SUITES), hasExplicitSuite: false };
  }
  const selected = new Set();
  for (const raw of suiteArgs) {
    for (const part of String(raw).split(',')) {
      const name = part.trim().toLowerCase();
      if (!name) continue;
      if (name === 'all') {
        for (const s of VALID_SUITES) selected.add(s);
        continue;
      }
      if (!VALID_SUITES.includes(name)) {
        throw new Error(
          `Unknown E2E suite "${part.trim()}". Valid suites: ${VALID_SUITES.join(', ')}`,
        );
      }
      selected.add(name);
    }
  }
  if (freshProfile) selected.add('fresh');
  if (selected.size === 0) {
    throw new Error(`--suite requires at least one suite name (${VALID_SUITES.join(', ')}).`);
  }
  return { selected, hasExplicitSuite: true };
}

const { values } = parseArgs({
  options: {
    ext: { type: 'string' },
    'fresh-profile': { type: 'boolean' },
    suite: { type: 'string', multiple: true },
  },
});

const freshProfile = Boolean(values['fresh-profile']);
const { selected: selectedSuites, hasExplicitSuite } = parseSelectedSuites(values.suite, freshProfile);
const explicitExt = values.ext ?? process.env.BAIM_TEST_EXT;
const directory = resolve(explicitExt ?? fileURLToPath(
  new URL('../../src', import.meta.url),
));
const hasOnboardingPage = existsSync(join(directory, 'options/onboarding.html'));
const mainSuites = ['core', 'popup', 'sieve', 'video', 'interactions', 'md'].filter(s => selectedSuites.has(s));

if (mainSuites.length > 0) {
  // Six sequential suites can exceed five minutes on ESR before the final
  // console check. Keep all per-action and individual test deadlines intact.
  const groupTimeout = mainSuites.length === Object.keys(MAIN_SUITE_REGISTRARS).length ? 450_000 : 300_000;
  test(`Firefox add-on at ${directory}`, { timeout: groupTimeout }, async t => {
    const extension = await readExtension(directory);
    if (!explicitExt) {
      assert(extension.id, 'src/manifest.json must declare browser_specific_settings.gecko.id.');
      assert(extension.hasSeedData, 'src/ must contain data/defaults.json and data/sieve.json.');
    }
    if (extension.id) extension.uuid = randomUUID();
    let extensionOrigin = extension.uuid ? `moz-extension://${extension.uuid}` : undefined;
    let optionsUrl = extensionOrigin ? new URL(extension.options, extensionOrigin).href : undefined;
    let installedId = extension.id;
    const profile = await mkdtemp(join(tmpdir(), 'baim-e2e-'));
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
    browser = await launchFirefox(profile, extension, fixtures, { seedStorage: true });
    const isSeeded = Boolean(extension.id && extension.hasSeedData);
    t.diagnostic(`${await browser.version()} | manifest v${extension.manifestVersion} | id=${extension.id ?? '(temporary)'} | seedStorage=${isSeeded} | suites=${mainSuites.join(',')}`);

    const isM1fExit = extension.manifest.name === '__MSG_APP_NAME__';
    let initialized = false;
    await t.test('install the temporary add-on and open initialized options', async () => {
      const installed = await browser.installExtension(directory);
      if (extension.id) {
        assert.equal(installed.id, extension.id, 'Firefox must install the requested add-on.');
      } else {
        assert(installed.id, 'Firefox must assign an ID to the installed add-on.');
      }
      installedId = installed.id;
      const resolvedOrigin = await getExtensionOrigin(browser, installed.id, extension.uuid);
      if (extensionOrigin) {
        assert.equal(resolvedOrigin, extensionOrigin, 'Firefox should use the seeded extension UUID.');
      }
      extensionOrigin = resolvedOrigin;
      optionsUrl = new URL(extension.options, extensionOrigin).href;

      const options = await openOptions(browser, optionsUrl);
      if (extension.usesUserScripts) {
        const granted = await options.evaluate(() => window.browser.permissions.contains({
          permissions: ['userScripts'],
        }));
        assert(granted, 'Firefox did not grant userScripts in the temporary profile.');
        try {
          await waitForCondition(options, async () =>
            (await window.browser.userScripts.getScripts()).length > 0);
        } catch (error) {
          throw new Error('The add-on did not register its Firefox user scripts.', { cause: error });
        }
      }
      if (isM1fExit && isSeeded) {
        // SPEC §5 / M1 acceptance #5: version-0 storage seed migrates to structured schemaVersion 1.
        const migrated = await options.evaluate(() =>
          window.browser.storage.local.get(['schemaVersion', 'hz', 'sieve']));
        assert.equal(migrated.schemaVersion, 1, 'Seeded v0 storage must migrate to schemaVersion 1.');
        assert.equal(typeof migrated.hz, 'object', 'Migrated hz must be a structured object.');
        assert(migrated.hz !== null && typeof migrated.sieve === 'object' && Boolean(migrated.sieve?._BAIM_E2E),
          'Migrated sieve must be a structured object preserving _BAIM_E2E.');
      }
      await options.close();
      await closeOnboardingTabs(browser, extensionOrigin);
      initialized = true;
    });

    const featureOptions = {
      skip: !initialized ? 'add-on did not initialize' : false,
    };
    const baimFeatureOptions = {
      skip: !initialized ? 'add-on did not initialize' : !isSeeded ? 'requires BAIM seeded fixture rules' : false,
    };
    const page = featureOptions.skip ? undefined : await browser.newPage();
    page?.setDefaultTimeout(timeout);
    if (page) {
      const helloTiming = await measureFirstHello(page, fixtures.origin);
      assert(Number.isFinite(helloTiming.initAfterLoadMs) && helloTiming.totalMs < 5_000,
        `Q11: First-hello initialization exceeded sanity bound: ${JSON.stringify(helloTiming)}`);
      t.diagnostic(`Q11 first-hello latency: ${helloTiming.initAfterLoadMs}ms (nav->init=${helloTiming.totalMs}ms, dom=${helloTiming.domReadyMs}ms)`);
    }

    const ctx = {
      browser,
      directory,
      explicitExt,
      extensionOrigin,
      fixtures,
      installedId,
      isM1fExit,
      optionsUrl,
      page,
      featureOptions,
      baimFeatureOptions,
    };

    for (const suiteName of mainSuites) {
      await MAIN_SUITE_REGISTRARS[suiteName](t, ctx);
    }

    await t.test('no uncaught add-on script errors across options tabs, onboarding, and fixture pages', {
      skip: !extensionOrigin ? 'add-on did not install' : false,
    }, async st => {
      if (!(await hasChromeScope(browser))) {
        st.skip('Firefox BiDi lacks moz:scope: chrome required to inspect Services.console for add-on script errors');
        return;
      }
      // Visit every options section and onboarding page to exercise all extension pages.
      if (initialized && optionsUrl) {
        const options = await openOptions(browser, optionsUrl);
        for (const hash of ['#settings', '#tools', '#sieve', '#grants', '#info']) {
          await options.click(`nav#nav_menu a[href="${hash}"]`);
          await waitForCondition(options, h => location.hash === h, { timeout }, hash);
          await waitForAnimationFrames(options, 2);
        }
        await options.close();
        if (hasOnboardingPage) {
          const onboarding = await browser.newPage();
          onboarding.setDefaultTimeout(timeout);
          await navigateOptions(onboarding, browser, `${extensionOrigin}/options/onboarding.html`);
          await onboarding.waitForSelector('#tls_sieveConsent', { visible: true });
          await onboarding.close();
        }
      }
      const errors = await getScriptErrors(browser, extensionOrigin);
      assert.equal(errors.length, 0, `Firefox reported uncaught add-on errors:\n${errors.join('\n')}`);
    });
  });
}

if (selectedSuites.has('fresh') && (freshProfile || hasExplicitSuite || (!explicitExt && hasOnboardingPage))) {
  registerFreshSuite({ directory, hasOnboardingPage });
}

if (selectedSuites.has('video') && !explicitExt && existsSync(join(directory, 'player/player.html'))) {
  registerVideoIsolatedTests({ directory });
}

if (selectedSuites.has('core') && !explicitExt && existsSync(join(directory, 'player/player.html'))) {
  registerCoreIsolatedTests({ directory });
}

if (selectedSuites.has('sieve') && !explicitExt) registerHeaderTests(directory);
