import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, test } from 'node:test';
import { SRC_DIR } from './helpers/load-shared.mjs';

function walkSource(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (name === 'lib' || name === '_locales') continue;
      walkSource(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

function stripJsComments(source) {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '"' || ch === "'" || ch === '`') {
      const quote = ch;
      out += ch;
      i++;
      while (i < source.length) {
        const c = source[i];
        out += c;
        i++;
        if (c === '\\' && i < source.length) {
          out += source[i];
          i++;
        } else if (c === quote) {
          break;
        }
      }
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function collectReferencedKeys() {
  const refs = [];
  for (const file of walkSource(SRC_DIR)) {
    const rel = relative(SRC_DIR, file);
    const text = readFileSync(file, 'utf8');

    if (file.endsWith('.html')) {
      const noComments = text.replace(/<!--[\s\S]*?-->/g, '');
      for (const m of noComments.matchAll(/\bdata-lng="([^"]*)"/g)) {
        refs.push({ key: m[1], ref: `${rel}: data-lng="${m[1]}"` });
      }
      for (const m of noComments.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) {
        refs.push({ key: m[1], ref: `${rel}: __MSG_${m[1]}__` });
      }
    } else if (file.endsWith('.json') || file.endsWith('.css')) {
      for (const m of text.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) {
        refs.push({ key: m[1], ref: `${rel}: __MSG_${m[1]}__` });
      }
    } else if (file.endsWith('.js') || file.endsWith('.mjs')) {
      const clean = stripJsComments(text);
      for (const m of clean.matchAll(/(?<![.\w$])_\(\s*(['"])([A-Za-z0-9_]+)\1\s*[,)]/g)) {
        refs.push({ key: m[2], ref: `${rel}: _(${m[1]}${m[2]}${m[1]})` });
      }
      for (const m of clean.matchAll(/\bi18n\.getMessage\(\s*(['"])([A-Za-z0-9_]+)\1\s*[,)]/g)) {
        refs.push({ key: m[2], ref: `${rel}: i18n.getMessage(${m[1]}${m[2]}${m[1]})` });
      }
      for (const m of clean.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) {
        refs.push({ key: m[1], ref: `${rel}: __MSG_${m[1]}__` });
      }
    }
  }
  return refs;
}

describe('T-U12: every i18n key referenced in src/** exists in en and pl (SPEC §9)', () => {
  test('all _("KEY"), data-lng, and __MSG_KEY__ references exist in en and pl with non-empty messages', () => {
    const en = JSON.parse(readFileSync(join(SRC_DIR, '_locales/en/messages.json'), 'utf8'));
    const pl = JSON.parse(readFileSync(join(SRC_DIR, '_locales/pl/messages.json'), 'utf8'));

    const missing = [];
    for (const { key, ref } of collectReferencedKeys()) {
      if (!key) {
        missing.push(`${ref} (empty key)`);
        continue;
      }
      if (!en[key]?.message) missing.push(`${ref} (missing in en)`);
      if (!pl[key]?.message) missing.push(`${ref} (missing in pl)`);
    }

    assert.deepEqual(missing, [], `Missing i18n keys:\n${missing.join('\n')}`);
  });

  test('N28 (F91): 0 dead en keys — every key in _locales/en/messages.json is referenced in src/**', () => {
    const en = JSON.parse(readFileSync(join(SRC_DIR, '_locales/en/messages.json'), 'utf8'));
    const referenced = new Set();

    for (const file of walkSource(SRC_DIR)) {
      const rel = relative(SRC_DIR, file).replaceAll('\\', '/');
      if (rel === 'data/sieve.json' || rel === 'data/sieve-meta.json') continue;
      if (!/\.(?:js|mjs|html|json|css)$/.test(file)) continue;
      let text = readFileSync(file, 'utf8');
      if (file.endsWith('.js') || file.endsWith('.mjs')) {
        text = stripJsComments(text);
        for (const m of text.matchAll(/["']([A-Z][A-Z0-9_]+)["']/g)) {
          referenced.add(m[1]);
        }
      }
      for (const m of text.matchAll(/\bdata-lng="([A-Za-z0-9_]+)"/g)) {
        referenced.add(m[1]);
      }
      for (const m of text.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)) {
        referenced.add(m[1]);
      }
    }

    const deadKeys = Object.keys(en).filter(k => !referenced.has(k)).sort();
    assert.deepEqual(deadKeys, [], `N28: Found ${deadKeys.length} dead en locale key(s): ${deadKeys.join(', ')}`);
  });

  test('B13 (F74): options/mass-download-progress.html localizes all four landmark aria-labels in en and pl with no hard-coded English aria-labels', () => {
    const htmlPath = join(SRC_DIR, 'options/mass-download-progress.html');
    const html = readFileSync(htmlPath, 'utf8').replace(/<!--[\s\S]*?-->/g, '');
    const en = JSON.parse(readFileSync(join(SRC_DIR, '_locales/en/messages.json'), 'utf8'));
    const pl = JSON.parse(readFileSync(join(SRC_DIR, '_locales/pl/messages.json'), 'utf8'));

    const missingKeys = [];
    const checkLocalizedAttrs = (tag, attrs, labelDesc) => {
      const ariaMatch = /\baria-label="([^"]*)"/.exec(attrs);
      const msgMatch = ariaMatch && /^__MSG_([A-Za-z0-9_]+)__$/.exec(ariaMatch[1]);
      if (msgMatch) {
        const key = msgMatch[1];
        if (!en[key]?.message) missingKeys.push(`${labelDesc}: ${key} (missing in en)`);
        if (!pl[key]?.message) missingKeys.push(`${labelDesc}: ${key} (missing in pl)`);
        return true;
      }
      const lngMatch = /\bdata-lng="([A-Za-z0-9_]+)"/.exec(attrs);
      const attrMatch = /\bdata-lngattr="([^"]+)"/.exec(attrs);
      const targetsAria = Boolean(attrMatch && attrMatch[1].split(/[\s,]+/).includes('aria-label'));
      if (lngMatch && targetsAria) {
        const key = lngMatch[1];
        if (!en[key]?.message) missingKeys.push(`${labelDesc}: ${key} (missing in en)`);
        if (!pl[key]?.message) missingKeys.push(`${labelDesc}: ${key} (missing in pl)`);
        return true;
      }
      return false;
    };

    // F74: Require a localized accessible name on EACH of the four expected progress-page landmarks.
    const requiredLandmarks = [
      { tag: 'section', className: 'stats-grid' },
      { tag: 'section', className: 'controls-bar' },
      { tag: 'div', className: 'filter-group' },
      { tag: 'section', className: 'table-card' },
    ];
    const unlocalizedLandmarks = [];
    for (const { tag, className } of requiredLandmarks) {
      const re = new RegExp(`<${tag}\\b([^>]*\\bclass="[^"]*\\b${className}\\b[^"]*"[^>]*)>`);
      const m = re.exec(html);
      assert(m, `B13/F74: Expected <${tag} class="${className}"> in options/mass-download-progress.html.`);
      if (!checkLocalizedAttrs(tag, m[1], `${tag}.${className}`)) {
        unlocalizedLandmarks.push(`<${tag} class="${className}">`);
      }
    }

    // Also forbid any hard-coded aria-label anywhere else on the page.
    const unlocalizedAny = [];
    for (const m of html.matchAll(/<([a-zA-Z0-9-]+)\b([^>]*\baria-label="([^"]*)"[^>]*)>/g)) {
      const [, tag, attrs, labelVal] = m;
      if (!checkLocalizedAttrs(tag, attrs, `<${tag} aria-label="${labelVal}">`)) {
        unlocalizedAny.push(`<${tag} aria-label="${labelVal}">`);
      }
    }

    assert.deepEqual(unlocalizedLandmarks, [],
      `B13/F74: Required progress-page landmark(s) missing localized aria-label:\n${unlocalizedLandmarks.join('\n')}`);
    assert.deepEqual(unlocalizedAny, [],
      `B13: Hard-coded aria-label(s) in options/mass-download-progress.html:\n${unlocalizedAny.join('\n')}`);
    assert.deepEqual(missingKeys, [],
      `B13: Missing en/pl locale key(s) for mass-download-progress.html:\n${missingKeys.join('\n')}`);
  });
});
