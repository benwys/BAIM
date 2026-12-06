import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { describe, test } from 'node:test';
import { REPO_ROOT, SRC_DIR } from './helpers/load-shared.mjs';

function mainCheckoutFromGitFile() {
  const dotGit = join(REPO_ROOT, '.git');
  try {
    if (!statSync(dotGit).isFile()) return null;
    const text = readFileSync(dotGit, 'utf8');
    const gitdir = /^gitdir:[ \t]+([^\r\n]+)\r?\n?$/.exec(text)?.[1];
    if (!gitdir) return null;
    const worktreesDir = dirname(resolve(REPO_ROOT, gitdir));
    const metadataDir = dirname(worktreesDir);
    if (basename(worktreesDir) === 'worktrees' && basename(metadataDir) === '.git') {
      return dirname(metadataDir);
    }
  } catch {
    return null;
  }
  return null;
}

function findWebExtBin() {
  if (process.env.BAIM_NODE_MODULES) {
    const envBin = resolve(process.env.BAIM_NODE_MODULES, '.bin', 'web-ext');
    if (existsSync(envBin)) return envBin;
  }
  const local = join(REPO_ROOT, 'node_modules', '.bin', 'web-ext');
  if (existsSync(local)) return local;
  const mainCheckout = mainCheckoutFromGitFile();
  if (mainCheckout) {
    const shared = join(mainCheckout, 'node_modules', '.bin', 'web-ext');
    if (existsSync(shared)) return shared;
  }
  return 'web-ext';
}

describe('T-U13: web-ext lint warning allow-list (SPEC §9)', () => {
  test('web-ext lint reports 0 errors and only SPEC §9 allow-listed warnings', () => {
    const manifest = JSON.parse(readFileSync(join(SRC_DIR, 'manifest.json'), 'utf8'));
    const isLegacyMv3 = Number(manifest.manifest_version) === 3;

    const bin = findWebExtBin();
    const run = spawnSync(
      bin,
      ['lint', '--source-dir', SRC_DIR, '--self-hosted', '--output', 'json'],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
    assert.equal(run.error, undefined, `Could not run web-ext (${bin}): ${run.error?.message}`);
    const report = JSON.parse(run.stdout);

    const errors = report.errors || [];
    assert.deepEqual(
      errors.map(e => `${e.code} ${e.file || ''}:${e.line || ''} ${e.message}`),
      [],
      'web-ext lint must report 0 errors.',
    );

    const warnings = report.warnings || [];
    const disallowed = [];
    let dangerousEvalCount = 0;
    let optionsUnsafeVarCount = 0;
    let androidMinVersionCount = 0;

    for (const w of warnings) {
      const file = (w.file || '').replaceAll('\\', '/');
      const desc = `${w.code} ${file}:${w.line || ''} ${w.message}`;

      if (w.code === 'UNSAFE_VAR_ASSIGNMENT' && file.startsWith('lib/')) {
        continue; // Permanent: vendored ace / videojs_mod untouched.
      }
      if (w.code === 'DANGEROUS_EVAL' &&
          (file === 'content/sieve/runtime.js' || (isLegacyMv3 && file === 'content/content.js'))) {
        dangerousEvalCount++;
        if (dangerousEvalCount > 2) disallowed.push(`${desc} (exceeds max 2)`);
        continue;
      }
      if (w.code === 'KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION') {
        androidMinVersionCount++;
        if (androidMinVersionCount > 1) disallowed.push(`${desc} (exceeds max 1)`);
        continue;
      }
      if (w.code === 'ANDROID_INCOMPATIBLE_API') {
        continue; // Permanent: Firefox desktop only.
      }
      if (w.code === 'UNSAFE_VAR_ASSIGNMENT' && file === 'options/options.js') {
        optionsUnsafeVarCount++;
        if (optionsUnsafeVarCount > 6) disallowed.push(`${desc} (exceeds max 6)`);
        continue; // Tolerated until W1-C.
      }
      if (isLegacyMv3 && w.code === 'KEY_FIREFOX_UNSUPPORTED_BY_MIN_VERSION') {
        continue; // Removed by M1-A (strict_min_version 140.0).
      }
      if (isLegacyMv3 && w.code === 'UNSUPPORTED_API' && file === 'background/service.js') {
        continue; // Removed by M1-A.
      }
      if (w.code === 'UNSUPPORTED_API' && file === 'options/options.js' && /userScripts/i.test(w.message)) {
        continue; // Temporary until M1-C removes legacy options.js userScripts polling.
      }

      disallowed.push(desc);
    }

    assert.deepEqual(
      disallowed,
      [],
      `web-ext lint reported warning(s) outside the SPEC §9 allow-list:\n${disallowed.join('\n')}`,
    );
  });
});
