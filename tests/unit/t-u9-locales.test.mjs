import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { SRC_DIR } from './helpers/load-shared.mjs';

// Baseline v1 non-en translator lists (SPEC §12.5 N28: non-en translator lists remain unchanged).
const EXPECTED_NON_EN_TRANSLATORS = {
  cs: [{ email: 'jaramat@email.cz', fullname: 'Jaroslav Matura', name: 'jaramat' }],
  de: [{ name: 'deus-ex' }],
  el: [{ email: 'farow.the.time.traveler@gmail.com', name: 'Farow' }],
  es: [{ email: 'nightroad@mail.com', fullname: 'Javier Vera', name: 'DurianZheitk' }],
  fr: [{ email: 'tmnath2@gmail.com', name: 'Tmnath' }],
  hu: [{ email: 'deathamns@gmail.com', name: 'Deathamns' }],
  nl: [{ email: 'kackar@outlook.com', name: 'Kaçkar' }],
  pl: [{ fullname: 'Paweł Pawlak', name: 'pafflick', web: 'http://www.pafflick.com/' }],
  pt_BR: [{ email: 'romulo@brazilmail.com', fullname: 'Rômulo Godoi' }],
  ru: [{ email: 'rodny0@gmail.com', name: 'Rodny' }],
  tr: [{ name: 'tyyaman55', web: 'https://github.com/tyyaman55' }],
  uk: [{ email: 'simofon@yandex.ru', name: 'Simofon' }],
  zh_CN: [{ email: 'wlq105556@gmail.com', name: 'fang5566' }],
};

function readLocale(code) {
  return JSON.parse(readFileSync(join(SRC_DIR, '_locales', code, 'messages.json'), 'utf8'));
}

function listLocaleDirs() {
  const localesDir = join(SRC_DIR, '_locales');
  return readdirSync(localesDir)
    .filter(name => statSync(join(localesDir, name)).isDirectory())
    .sort();
}

function extractPlaceholders(entry) {
  const names = new Set();
  for (const match of (entry?.message || '').matchAll(/\$([A-Za-z0-9_]+)\$/g)) {
    names.add(match[1].toLowerCase());
  }
  for (const key of Object.keys(entry?.placeholders || {})) {
    names.add(key.toLowerCase());
  }
  return [...names].sort();
}

describe('T-U9: locale parity between en and pl & N28 maintenance (SPEC §7.5 N13, §9, D37, §12.5 N28)', () => {
  test('en and pl have identical key sets, non-empty messages, and matching placeholders', () => {
    const en = readLocale('en');
    const pl = readLocale('pl');

    const enKeys = Object.keys(en).sort();
    const plKeys = Object.keys(pl).sort();
    const missingInPl = enKeys.filter(k => !Object.hasOwn(pl, k));
    const extraInPl = plKeys.filter(k => !Object.hasOwn(en, k));

    assert.deepEqual(missingInPl, [], `Keys missing in pl: ${missingInPl.join(', ')}`);
    assert.deepEqual(extraInPl, [], `Extra keys in pl not in en: ${extraInPl.join(', ')}`);

    const bad = [];
    for (const key of enKeys) {
      if (typeof en[key]?.message !== 'string' || en[key].message.length === 0) {
        bad.push(`en.${key}: empty message`);
      }
      if (typeof pl[key]?.message !== 'string' || pl[key].message.length === 0) {
        bad.push(`pl.${key}: empty message`);
      }
      const enPh = extractPlaceholders(en[key]);
      const plPh = extractPlaceholders(pl[key]);
      if (JSON.stringify(enPh) !== JSON.stringify(plPh)) {
        bad.push(`${key}: placeholder mismatch en=${JSON.stringify(enPh)} pl=${JSON.stringify(plPh)}`);
      }
    }
    assert.deepEqual(bad, [], `Locale message issues:\n${bad.join('\n')}`);
  });

  test('D37: en and pl contain no U+200B zero-width space characters', () => {
    const hits = [];
    for (const code of ['en', 'pl']) {
      const catalog = readLocale(code);
      for (const [key, entry] of Object.entries(catalog)) {
        if (typeof entry?.message === 'string' && entry.message.includes('\u200b')) {
          hits.push(`${code}.${key}`);
        }
      }
    }
    assert.deepEqual(hits, [], `Found U+200B zero-width space in: ${hits.join(', ')}`);
  });

  test('N28 (F91): locales.json matches _locales directory names and real completion percentages', () => {
    const localesMeta = JSON.parse(readFileSync(join(SRC_DIR, 'data/locales.json'), 'utf8'));
    assert.equal(localesMeta._, 'en', 'N28: locales.json default locale "_" must be "en".');

    const metaCodes = Object.keys(localesMeta).filter(k => k !== '_').sort();
    const dirCodes = listLocaleDirs();
    assert.deepEqual(metaCodes, dirCodes,
      `N28: locales.json locale keys must match src/_locales/ directory names.\nlocales.json: ${metaCodes.join(', ')}\n_locales/: ${dirCodes.join(', ')}`);

    const en = readLocale('en');
    const enKeys = Object.keys(en);
    assert(enKeys.length > 0, 'en locale must not be empty.');

    for (const code of dirCodes) {
      const entry = localesMeta[code];
      assert(typeof entry?.name === 'string' && entry.name.trim().length > 0,
        `N28: locales.json entry "${code}" must declare a non-empty name.`);
      const catalog = readLocale(code);
      const translatedCount = enKeys.filter(k => typeof catalog[k]?.message === 'string' && catalog[k].message.length > 0).length;
      const expectedPct = Math.round((translatedCount / enKeys.length) * 100);
      assert.equal(entry['%'], expectedPct,
        `N28: locales.json "${code}" completeness "%" must be ${expectedPct} (${translatedCount}/${enKeys.length}), got ${JSON.stringify(entry['%'])}`);
    }
  });

  test('N28 (F91): en translators credit names BAIM without deathamns and all non-en translator lists are unchanged', () => {
    const localesMeta = JSON.parse(readFileSync(join(SRC_DIR, 'data/locales.json'), 'utf8'));
    const enTranslators = localesMeta.en?.translators;
    assert(Array.isArray(enTranslators) && enTranslators.length > 0,
      'N28: locales.json en.translators must be a non-empty array.');
    const serializedEn = JSON.stringify(enTranslators).toLowerCase();
    assert.equal(serializedEn.includes('deathamns'), false,
      `N28: locales.json en.translators must not contain deathamns: ${JSON.stringify(enTranslators)}`);
    assert(serializedEn.includes('baim'),
      `N28: locales.json en.translators must credit BAIM: ${JSON.stringify(enTranslators)}`);

    const nonEnCodes = Object.keys(localesMeta).filter(k => k !== '_' && k !== 'en').sort();
    assert.deepEqual(nonEnCodes, Object.keys(EXPECTED_NON_EN_TRANSLATORS).sort(),
      'N28: Unexpected non-en locale set in locales.json.');
    for (const code of nonEnCodes) {
      assert.deepEqual(localesMeta[code].translators, EXPECTED_NON_EN_TRANSLATORS[code],
        `N28: Non-en translator list for "${code}" must remain unchanged.`);
    }
  });

  test('N28 (F91): extension UI and player pages set documentElement lang and dir from UI locale', () => {
    const pages = [
      { html: 'options/options.html', script: 'options/options.js' },
      { html: 'options/onboarding.html', script: 'options/onboarding.js' },
      { html: 'options/mass-download.html', script: 'options/mass-download.js' },
      { html: 'options/mass-download-progress.html', script: 'options/mass-download-progress.js' },
      { html: 'player/player.html', script: 'player/player.js' },
    ];
    for (const { html, script } of pages) {
      const htmlText = readFileSync(join(SRC_DIR, html), 'utf8');
      assert.match(htmlText, /<html\b[^>]*\blang="[^"]+"/i, `N28: ${html} must declare default lang attribute.`);
      const jsText = readFileSync(join(SRC_DIR, script), 'utf8');
      assert.match(jsText, /\bgetUILanguage\b/, `N28: ${script} must read browser.i18n.getUILanguage() for lang.`);
      assert.match(jsText, /@@bidi_dir/, `N28: ${script} must read @@bidi_dir for dir.`);
      assert.match(jsText, /documentElement\.lang\b/, `N28: ${script} must set document.documentElement.lang.`);
      assert.match(jsText, /documentElement\.dir\b/, `N28: ${script} must set document.documentElement.dir.`);
    }
  });
});
