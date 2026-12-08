#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SRC = join(ROOT, 'src');
const SKIP_DIRS = new Set(['node_modules', '.git']);

// N13 allow-list for non-translatable key caps, brand names, and shortcut hints in HTML/JS.
const N13_HTML_TEXT_ALLOW = /^(?:BAIM|Enter|ctrl|alt|shift|px|%|ms|s|MB|KB|\d+[\s\w%]*)$/i;
const N13_HTML_ATTR_ALLOW = /^\[(?:Esc|Ctrl \+ S|Alt \+ [A-Z])\]$/;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function mainCheckoutFromGitFile(rootDir = ROOT) {
  const dotGit = join(rootDir, '.git');
  try {
    if (!statSync(dotGit).isFile()) return null;
    const text = readFileSync(dotGit, 'utf8');
    const gitdir = /^gitdir:[ \t]+([^\r\n]+)\r?\n?$/.exec(text)?.[1];
    if (!gitdir) return null;
    const worktreesDir = dirname(resolve(rootDir, gitdir));
    const metadataDir = dirname(worktreesDir);
    if (basename(worktreesDir) === 'worktrees' && basename(metadataDir) === '.git') {
      return dirname(metadataDir);
    }
  } catch {
    return null;
  }
  return null;
}

export function findEslintBin(rootDir = ROOT) {
  if (process.env.BAIM_NODE_MODULES) {
    const envBin = resolve(process.env.BAIM_NODE_MODULES, '.bin', 'eslint');
    if (existsSync(envBin)) return envBin;
  }
  const local = join(rootDir, 'node_modules', '.bin', 'eslint');
  if (existsSync(local)) return local;
  const mainCheckout = mainCheckoutFromGitFile(rootDir);
  if (mainCheckout) {
    const shared = join(mainCheckout, 'node_modules', '.bin', 'eslint');
    if (existsSync(shared)) return shared;
  }
  return 'eslint';
}

function extractPlaceholders(entry) {
  const named = new Set();
  for (const match of (entry?.message || '').matchAll(/\$([A-Za-z0-9_]+)\$/g)) {
    named.add(match[1].toLowerCase());
  }
  const defined = new Set(Object.keys(entry?.placeholders || {}).map(k => k.toLowerCase()));
  const positional = new Set();
  for (const match of (entry?.message || '').matchAll(/(?<!\$)\$(\d+)(?!\$)/g)) {
    positional.add(match[1]);
  }
  return {
    named: [...named].sort(),
    defined: [...defined].sort(),
    positional: [...positional].sort(),
  };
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

// Q9: validate all 14 locales (JSON structure, non-empty messages, placeholders vs en, no U+200B).
export function checkAllLocales(srcDir = SRC) {
  const errors = [];
  const localesDir = join(srcDir, '_locales');
  if (!existsSync(localesDir)) {
    return { localeCount: 0, errors: ['_locales directory missing'] };
  }
  const codes = readdirSync(localesDir)
    .filter(name => statSync(join(localesDir, name)).isDirectory())
    .sort();
  if (!codes.includes('en')) {
    return { localeCount: codes.length, errors: ['_locales/en/messages.json missing'] };
  }

  let en;
  try {
    en = JSON.parse(readFileSync(join(localesDir, 'en', 'messages.json'), 'utf8'));
  } catch (e) {
    return { localeCount: codes.length, errors: [`_locales/en/messages.json: invalid JSON: ${e.message}`] };
  }
  if (!en || typeof en !== 'object' || Array.isArray(en)) {
    return { localeCount: codes.length, errors: ['_locales/en/messages.json: root must be a plain object'] };
  }

  for (const code of codes) {
    const filePath = join(localesDir, code, 'messages.json');
    if (!existsSync(filePath)) {
      errors.push(`_locales/${code}/messages.json: missing`);
      continue;
    }
    let catalog;
    try {
      catalog = JSON.parse(readFileSync(filePath, 'utf8'));
    } catch (e) {
      errors.push(`_locales/${code}/messages.json: invalid JSON: ${e.message}`);
      continue;
    }
    if (!catalog || typeof catalog !== 'object' || Array.isArray(catalog)) {
      errors.push(`_locales/${code}/messages.json: root must be a plain object`);
      continue;
    }
    for (const [key, entry] of Object.entries(catalog)) {
      if (!entry || typeof entry !== 'object' || typeof entry.message !== 'string' || entry.message.length === 0) {
        errors.push(`_locales/${code}: "${key}" has missing or empty message`);
        continue;
      }
      if (entry.message.includes('\u200b')) {
        errors.push(`_locales/${code}: "${key}" contains U+200B zero-width space`);
      }
      if (!Object.hasOwn(en, key)) {
        errors.push(`_locales/${code}: "${key}" does not exist in en`);
        continue;
      }
      const enPh = extractPlaceholders(en[key]);
      const locPh = extractPlaceholders(entry);
      if (JSON.stringify(enPh) !== JSON.stringify(locPh)) {
        errors.push(`_locales/${code}: "${key}" placeholder mismatch (en=${JSON.stringify(enPh)}, ${code}=${JSON.stringify(locPh)})`);
      }
    }
  }
  return { localeCount: codes.length, errors };
}

// Q9 / N13: grep for hard-coded user-facing English strings in src/** outside _locales and lib.
export function checkHardcodedEnglishText(rel, content) {
  const errors = [];
  if (rel.endsWith('.html')) {
    const cleaned = content
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');

    for (const m of cleaned.matchAll(/<([a-zA-Z0-9-]+)\b([^>]*)>/g)) {
      const [, tag, attrs] = m;
      const lngAttrs = /\bdata-lngattr="([^"]*)"/.exec(attrs)?.[1]?.split(/[\s,]+/) || [];
      const hasLng = /\bdata-lng="[^"]+"/.test(attrs);
      for (const attrName of ['aria-label', 'placeholder', 'title', 'alt']) {
        const am = new RegExp(`\\b${attrName}="([^"]*)"`).exec(attrs);
        if (!am) continue;
        const val = am[1].trim();
        if (!val || /^__MSG_[A-Za-z0-9_]+__$/.test(val)) continue;
        if (hasLng && lngAttrs.includes(attrName)) continue;
        if (N13_HTML_ATTR_ALLOW.test(val)) continue;
        if (/[A-Za-z]{2,}/.test(val)) {
          errors.push(`N13 ${rel}: hard-coded <${tag} ${attrName}="${val}">`);
        }
      }
    }

    for (const m of cleaned.matchAll(/<([a-zA-Z0-9-]+)\b([^>]*)>([^<]+)<\/\1>/g)) {
      const [, tag, attrs, inner] = m;
      if (['kbd', 'code', 'pre'].includes(tag.toLowerCase())) continue;
      if (/\bdata-lng="[^"]+"/.test(attrs)) continue;
      const txt = inner.replace(/&[a-z0-9#]+;/gi, '').trim();
      if (!txt || /^__MSG_[A-Za-z0-9_]+__$/.test(txt)) continue;
      if (N13_HTML_TEXT_ALLOW.test(txt)) continue;
      if (/[A-Za-z]{3,}/.test(txt)) {
        errors.push(`N13 ${rel}: hard-coded <${tag}>${txt}</${tag}>`);
      }
    }
  } else if (rel.endsWith('.js') || rel.endsWith('.mjs')) {
    const clean = stripJsComments(content);
    for (const m of clean.matchAll(/\b(?:showMsg|showOptionsError|showOptionsNotice|alert|confirm|prompt)\(\s*(['"])([^'"\\]*[A-Za-z]{3,}[^'"\\]*)\1/g)) {
      errors.push(`N13 ${rel}: hard-coded UI message literal ${m[0]}`);
    }
    for (const m of clean.matchAll(/\.setAttribute\(\s*(['"])(aria-label|title|placeholder)\1\s*,\s*(['"])([^'"\\]*[A-Za-z]{3,}[^'"\\]*)\3/g)) {
      if (!N13_HTML_ATTR_ALLOW.test(m[4].trim())) {
        errors.push(`N13 ${rel}: hard-coded UI attribute ${m[0]}`);
      }
    }
    for (const m of clean.matchAll(/\.(title|placeholder|ariaLabel)\s*=\s*(['"])([^'"\\]*[A-Za-z]{3,}[^'"\\]*)\2/g)) {
      if (!N13_HTML_ATTR_ALLOW.test(m[3].trim())) {
        errors.push(`N13 ${rel}: hard-coded UI property ${m[0]}`);
      }
    }
    for (const m of clean.matchAll(/\.textContent\s*=\s*(['"])([^'"\\]*[A-Za-z]{2,}\s+[A-Za-z]{2,}[^'"\\]*)\1/g)) {
      errors.push(`N13 ${rel}: hard-coded UI textContent ${m[0]}`);
    }
  }
  return errors;
}

export function checkHardcodedEnglish(srcDir = SRC) {
  const errors = [];
  for (const file of walk(srcDir)) {
    const rel = relative(srcDir, file).replaceAll('\\', '/');
    if (rel.startsWith('lib/') || rel.startsWith('_locales/') || rel.startsWith('data/')) continue;
    if (!/\.(?:html|js|mjs)$/.test(rel)) continue;
    errors.push(...checkHardcodedEnglishText(rel, readFileSync(file, 'utf8')));
  }
  return errors;
}

export function runEslintCheck(rootDir = ROOT) {
  const bin = findEslintBin(rootDir);
  const configPath = join(rootDir, 'eslint.config.mjs');
  const r = spawnSync(bin, ['--no-config-lookup', '--config', configPath, '--format', 'json', join(rootDir, 'src')], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) {
    return { checkedFiles: 0, errors: [`ESLint failed to launch (${bin}): ${r.error.message}`] };
  }
  const rawOut = (r.stdout || '').trim();
  if (r.status !== 0 && !rawOut) {
    return {
      checkedFiles: 0,
      errors: [`ESLint exited with status ${r.status}: ${(r.stderr || '').trim().slice(0, 1000) || 'no output'}`],
    };
  }
  let report;
  try {
    report = JSON.parse(rawOut || '[]');
  } catch {
    return {
      checkedFiles: 0,
      errors: [`ESLint returned unparseable output (status ${r.status}): ${(r.stderr || r.stdout || '').slice(0, 1000)}`],
    };
  }
  if (!Array.isArray(report) || report.length === 0) {
    return {
      checkedFiles: 0,
      errors: [`ESLint checked 0 files (status ${r.status}): ${(r.stderr || '').trim().slice(0, 1000)}`],
    };
  }
  const errors = [];
  for (const entry of report) {
    const rel = relative(rootDir, entry.filePath).replaceAll('\\', '/');
    for (const msg of entry.messages || []) {
      const sev = msg.severity === 2 ? 'error' : 'warn';
      errors.push(`ESLint ${sev} ${rel}:${msg.line || 0}:${msg.column || 0} [${msg.ruleId || 'parse'}] ${msg.message}`);
    }
  }
  return { checkedFiles: report.length, errors };
}

function main() {
  const quiet = process.argv.includes('-q');
  const errors = [];

  if (!existsSync(join(SRC, 'manifest.json'))) {
    console.error('check: src/manifest.json missing');
    process.exit(1);
  }

  const files = walk(SRC);
  let jsCount = 0;
  let jsonCount = 0;

  for (const f of files) {
    const rel = relative(ROOT, f);
    if (f.endsWith('.json')) {
      jsonCount++;
      try {
        JSON.parse(readFileSync(f, 'utf8'));
      } catch (e) {
        errors.push(`${rel}: invalid JSON: ${e.message}`);
      }
    } else if (f.endsWith('.js') || f.endsWith('.mjs')) {
      jsCount++;
      const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
      if (r.status !== 0) errors.push(`${rel}: syntax error\n${(r.stderr || '').trim()}`);
    }
  }

  try {
    const manifest = JSON.parse(readFileSync(join(SRC, 'manifest.json'), 'utf8'));
    const refs = [];
    const bg = manifest.background || {};
    for (const s of bg.scripts || []) refs.push(s);
    if (bg.page) refs.push(bg.page);
    for (const cs of manifest.content_scripts || []) {
      for (const s of cs.js || []) refs.push(s);
      for (const s of cs.css || []) refs.push(s);
    }
    if (manifest.options_ui?.page) refs.push(manifest.options_ui.page);
    const action = manifest.action || manifest.browser_action || {};
    if (action.default_popup) refs.push(action.default_popup);
    if (typeof action.default_icon === 'string') refs.push(action.default_icon);
    else if (action.default_icon && typeof action.default_icon === 'object') {
      for (const icon of Object.values(action.default_icon)) refs.push(icon);
    }
    for (const icon of Object.values(manifest.icons || {})) refs.push(icon);
    for (const r of refs) {
      if (!existsSync(join(SRC, r))) errors.push(`manifest references missing file: src/${r}`);
    }
  } catch (e) {
    errors.push(`manifest check failed: ${e.message}`);
  }

  // Q9 static checks: all 14 locales, ESLint (no-undef, no-unused-vars), N13 hard-coded English grep.
  const localeCheck = checkAllLocales(SRC);
  errors.push(...localeCheck.errors);

  const eslintCheck = runEslintCheck(ROOT);
  errors.push(...eslintCheck.errors);

  const n13Errors = checkHardcodedEnglish(SRC);
  errors.push(...n13Errors);

  if (errors.length) {
    console.error(errors.join('\n'));
    console.error(`check: FAILED (${errors.length} problem(s))`);
    process.exit(1);
  }
  if (!quiet) {
    console.log(
      `check: OK (${jsCount} JS, ${jsonCount} JSON, ${localeCheck.localeCount} locales, ${eslintCheck.checkedFiles} ESLint files, 0 N13 hits)`,
    );
  }
}

if (resolve(process.argv[1] || '') === resolve(fileURLToPath(import.meta.url))) {
  main();
}
