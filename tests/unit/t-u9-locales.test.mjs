import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { SRC_DIR } from './helpers/load-shared.mjs';

function readLocale(code) {
  return JSON.parse(readFileSync(join(SRC_DIR, '_locales', code, 'messages.json'), 'utf8'));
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

describe('T-U9: locale parity between en and pl (SPEC §7.5 N13, §9, D37)', () => {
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

  test('D37: en and pl contain no U+200B zero-width space characters', { todo: 'M1-C' }, () => {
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
});
