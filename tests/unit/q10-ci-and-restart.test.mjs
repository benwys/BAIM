import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { bootBackground } from './helpers/fake-browser.mjs';
import { REPO_ROOT, requireShared, SRC_DIR, toHost } from './helpers/load-shared.mjs';

describe('Q10: CI workflow contract and F17 cold browser-restart menus/onboarding (SPEC §12.4 Q10)', () => {
  test('F17: cold browser restart without onInstalled restores Options, Ignore, and md-download-all menus without reopening onboarding', async t => {
    const schema = requireShared(t, 'schema', 'Q10');
    if (!schema) return;

    const defaults = toHost(schema.defaults());
    const bundledSieve = JSON.parse(readFileSync(join(SRC_DIR, 'data', 'sieve.json'), 'utf8'));
    const bundledMeta = JSON.parse(readFileSync(join(SRC_DIR, 'data', 'sieve-meta.json'), 'utf8'));

    // Simulate a persisted profile after a full browser quit/relaunch (schemaVersion 1 already on disk,
    // onboarding already completed, md.enabled=true, NO runtime.onInstalled event fired).
    const persistedStorage = {
      ...defaults,
      schemaVersion: 1,
      hz: { ...defaults.hz, maxW: 333 },
      md: { ...defaults.md, enabled: true },
      onboarding: { completed: '0.2.0' },
      sieve: bundledSieve,
      sieveBase: { $bundledRef: bundledMeta.sha256 },
      sieveMeta: {
        source: 'bundled',
        date: bundledMeta.date,
        sha256: bundledMeta.sha256,
        appliedAt: '2026-12-08T00:00:00.000Z',
      },
    };

    const bg = await bootBackground(t, {
      initialStorage: persistedStorage,
      tabs: [
        { id: 1, windowId: 1, index: 0, active: true, url: 'https://example.test/', incognito: false, cookieStoreId: 'firefox-default' },
      ],
    });

    // Cold startup (zero onInstalled calls) must register standard menus AND conditional md-download-all.
    assert.equal(bg.menusMap.has('open-options'), true,
      `F17: Cold startup must register open-options menu without onInstalled, saw ${JSON.stringify([...bg.menusMap.keys()])}`);
    assert.equal(bg.menusMap.has('ignore-element'), true,
      `F17: Cold startup must register ignore-element menu without onInstalled, saw ${JSON.stringify([...bg.menusMap.keys()])}`);
    assert.equal(bg.menusMap.has('md-download-all'), true,
      `F17: Cold startup with persisted md.enabled=true must register md-download-all, saw ${JSON.stringify([...bg.menusMap.keys()])}`);

    // Onboarding must NOT open on restart.
    const openedOnboarding = bg.calls.tabsCreate.some(tab => String(tab.url || '').includes('onboarding.html'));
    assert.equal(openedOnboarding, false,
      `F17: Cold startup on existing profile must not open onboarding.html, saw ${JSON.stringify(bg.calls.tabsCreate)}`);

    // Clicking the restored Options menu item still opens Options.
    const openBefore = bg.calls.openOptionsPage;
    bg.browser.menus.onClicked.emit({ menuItemId: 'open-options' }, bg.tabs.get(1));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(bg.calls.openOptionsPage, openBefore + 1,
      'F17: Clicking restored open-options menu after restart must open Options.');

    // Persisted prefs survive cold boot untouched.
    const prefs = await bg.sendMessage({ cmd: 'prefs_get', keys: ['hz', 'md'] }, bg.optionsSender);
    assert.equal(prefs.hz.maxW, 333);
    assert.equal(prefs.md.enabled, true);
  });

  test('CI workflow (.github/workflows/ci.yml) covers check, lint, unit with coverage, Firefox stable & ESR E2E, and test:release', () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
    assert.match(pkg.scripts?.['test:unit:coverage'] || '', /--experimental-test-coverage/,
      'Q10: package.json must define test:unit:coverage with Node coverage enabled.');

    const ciPath = join(REPO_ROOT, '.github', 'workflows', 'ci.yml');
    assert.equal(existsSync(ciPath), true, 'Q10: .github/workflows/ci.yml must exist.');
    const yaml = readFileSync(ciPath, 'utf8');

    assert.match(yaml, /^permissions:\s*\n\s+contents:\s*read\b/m,
      'Q10: CI workflow must declare least-privilege permissions (contents: read).');
    assert.match(yaml, /\bpush:/, 'Q10: CI workflow must trigger on push.');
    assert.match(yaml, /\bpull_request:/, 'Q10: CI workflow must trigger on pull_request.');

    for (const cmd of [
      'npm run -s check',
      'npm run -s lint',
      'npm run -s test:unit:coverage',
      'npm run -s test:e2e',
      'npm run -s test:e2e:esr',
      'npm run -s test:release',
    ]) {
      assert(yaml.includes(cmd), `Q10: .github/workflows/ci.yml must run "${cmd}".`);
    }
    assert.match(yaml, /firefox-latest-ssl/, 'Q10: CI workflow must install official Firefox Stable.');
    assert.match(yaml, /firefox-esr140-latest-ssl/, 'Q10: CI workflow must install official Firefox 140 ESR.');
    assert.equal(/https?:\/\/(?:www\.)?(?:reddit|x\.com|twitter|pixiv|youtube|imgur)/i.test(yaml), false,
      'Q10: CI workflow must never hit live test websites.');
  });
});
