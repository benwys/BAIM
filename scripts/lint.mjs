#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { existsSync } from 'node:fs';

const ROOT = new URL('..', import.meta.url).pathname;
function findBin() {
  const local = join(ROOT, 'node_modules', '.bin', 'web-ext');
  if (existsSync(local)) return local;
  const g = spawnSync('git', ['-C', ROOT, 'rev-parse', '--git-common-dir'], { encoding: 'utf8' });
  if (g.status === 0) {
    const main = dirname(resolve(ROOT, g.stdout.trim()));
    const cand = join(main, 'node_modules', '.bin', 'web-ext');
    if (existsSync(cand)) return cand;
  }
  return 'web-ext';
}
const bin = findBin();
const r = spawnSync(bin, ['lint', '--source-dir', join(ROOT, 'src'), '--self-hosted', '--output', 'json'], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
});
let report;
try {
  report = JSON.parse(r.stdout);
} catch {
  console.error('lint: could not parse web-ext output');
  console.error((r.stderr || r.stdout || '').slice(0, 4000));
  process.exit(2);
}
const errors = report.errors || [];
const warnings = report.warnings || [];
for (const m of errors) console.error(`ERROR ${m.code} ${m.file || ''}:${m.line || ''} ${m.message}`);
if (process.argv.includes('-v')) {
  for (const m of warnings) console.error(`warn  ${m.code} ${m.file || ''}:${m.line || ''} ${m.message}`);
}
console.log(`lint: ${errors.length} error(s), ${warnings.length} warning(s)`);
process.exit(errors.length ? 1 : 0);
