#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const bin = join(ROOT, 'node_modules', '.bin', 'web-ext');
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
