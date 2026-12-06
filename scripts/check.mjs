#!/usr/bin/env node
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = new URL('..', import.meta.url).pathname;
const SRC = join(ROOT, 'src');
const SKIP_DIRS = new Set(['node_modules', '.git']);
const quiet = process.argv.includes('-q');
const errors = [];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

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
  for (const icon of Object.values(manifest.icons || {})) refs.push(icon);
  for (const r of refs) {
    if (!existsSync(join(SRC, r))) errors.push(`manifest references missing file: src/${r}`);
  }
} catch (e) {
  errors.push(`manifest check failed: ${e.message}`);
}

if (errors.length) {
  console.error(errors.join('\n'));
  console.error(`check: FAILED (${errors.length} problem(s))`);
  process.exit(1);
}
if (!quiet) console.log(`check: OK (${jsCount} JS, ${jsonCount} JSON)`);
