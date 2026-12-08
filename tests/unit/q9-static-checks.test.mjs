import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import {
  checkAllLocales, checkHardcodedEnglish, checkHardcodedEnglishText, findEslintBin, runEslintCheck,
} from '../../scripts/check.mjs';
import { REPO_ROOT, SRC_DIR } from './helpers/load-shared.mjs';

describe('Q9: static checks (all 14 locales, ESLint no-undef/no-unused-vars, N13 English grep)', () => {
  test('all 14 locales in src/_locales/ pass JSON, non-empty, U+200B, and placeholder parity checks', () => {
    const res = checkAllLocales(SRC_DIR);
    assert.equal(res.localeCount, 14, `Q9: Expected 14 locales in src/_locales/, found ${res.localeCount}`);
    assert.deepEqual(res.errors, [], `Q9: 14-locale check reported findings:\n${res.errors.join('\n')}`);
  });

  test('checkAllLocales rejects U+200B, placeholder mismatches, empty messages, and unknown keys', async t => {
    const fakeSrc = await mkdtemp(join(tmpdir(), 'baim-q9-locales-'));
    t.after(() => rm(fakeSrc, { recursive: true, force: true }));
    await mkdir(join(fakeSrc, '_locales', 'en'), { recursive: true });
    await mkdir(join(fakeSrc, '_locales', 'fr'), { recursive: true });
    await writeFile(join(fakeSrc, '_locales', 'en', 'messages.json'), JSON.stringify({
      GREET: { message: 'Hello $NAME$', placeholders: { name: { content: '$1' } } },
      PLAIN: { message: 'Plain text' },
    }));
    await writeFile(join(fakeSrc, '_locales', 'fr', 'messages.json'), JSON.stringify({
      GREET: { message: 'Bonjour $OTHER$' },
      PLAIN: { message: 'Texte\u200b' },
      ORPHAN: { message: 'Unused' },
    }));

    const res = checkAllLocales(fakeSrc);
    assert.equal(res.localeCount, 2);
    assert(res.errors.some(e => e.includes('placeholder mismatch')), `Expected placeholder mismatch error: ${res.errors}`);
    assert(res.errors.some(e => e.includes('U+200B')), `Expected U+200B error: ${res.errors}`);
    assert(res.errors.some(e => e.includes('ORPHAN') && e.includes('does not exist in en')),
      `Expected unknown key error: ${res.errors}`);
  });

  test('ESLint (no-undef, no-unused-vars) checks all src/** files outside src/lib/** with 0 findings', () => {
    const res = runEslintCheck(REPO_ROOT);
    assert(res.checkedFiles >= 60, `Q9: Expected >= 60 ESLint-checked files under src/, got ${res.checkedFiles}`);
    assert.deepEqual(res.errors, [], `Q9: ESLint reported findings:\n${res.errors.join('\n')}`);
  });

  test('ESLint config flags real no-undef and no-unused-vars violations on synthetic source', () => {
    const bin = findEslintBin(REPO_ROOT);
    const probe = spawnSync(bin, [
      '--no-config-lookup',
      '--config', join(REPO_ROOT, 'eslint.config.mjs'),
      '--stdin',
      '--stdin-filename', join(REPO_ROOT, 'src/shared/q9-probe.js'),
      '--format', 'json',
    ], {
      input: 'const unusedLocal = 1;\nconsole.log(undeclaredSymbol);\n',
      encoding: 'utf8',
    });
    const report = JSON.parse(probe.stdout || '[]');
    const rules = (report[0]?.messages || []).map(m => m.ruleId);
    assert(rules.includes('no-unused-vars'), `Expected no-unused-vars finding, got ${JSON.stringify(rules)}`);
    assert(rules.includes('no-undef'), `Expected no-undef finding, got ${JSON.stringify(rules)}`);
  });

  test('N13 hard-coded English check reports 0 findings in src/** and catches synthetic violations', () => {
    const prodErrors = checkHardcodedEnglish(SRC_DIR);
    assert.deepEqual(prodErrors, [], `Q9/N13: Unexpected hard-coded English findings:\n${prodErrors.join('\n')}`);

    const htmlHits = checkHardcodedEnglishText(
      'options/sample.html',
      '<button aria-label="Close dialog">Click here</button><button data-lng="CLOSE" data-lngattr="aria-label" aria-label="Close">x</button>',
    );
    assert(htmlHits.some(h => h.includes('aria-label="Close dialog"')), `Expected unlocalized aria-label hit: ${htmlHits}`);
    assert(htmlHits.some(h => h.includes('Click here')), `Expected unlocalized text hit: ${htmlHits}`);
    assert.equal(htmlHits.some(h => h.includes('aria-label="Close"')), false,
      'Localized data-lngattr element must not trigger false positive.');

    const jsHits = checkHardcodedEnglishText(
      'content/popup/sample.js',
      'PVI.showMsg("Hard-coded toast"); el.title = "Save file"; el.textContent = "Loading items"; // showMsg("Ignored comment")',
    );
    assert(jsHits.some(h => h.includes('Hard-coded toast')), `Expected showMsg hit: ${jsHits}`);
    assert(jsHits.some(h => h.includes('Save file')), `Expected title assignment hit: ${jsHits}`);
    assert(jsHits.some(h => h.includes('Loading items')), `Expected multi-word textContent hit: ${jsHits}`);
    assert.equal(jsHits.some(h => h.includes('Ignored comment')), false, 'Comments must be stripped before N13 checks.');
  });
});
