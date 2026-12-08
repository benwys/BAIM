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
    const S1_MV2_CSP = "script-src 'self'; object-src 'self'; worker-src 'self' blob:";
    const hasExactS1Csp = !isLegacyMv3 && manifest.content_security_policy === S1_MV2_CSP;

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
    let androidMinVersionCount = 0;
    let manifestCspCount = 0;
    const vendorUnsafeAssignments = new Map([
      ['lib/ace/ace.js', 2],
      ['lib/ace/ext-inline_autocomplete.js', 1],
      ['lib/ace/ext-language_tools.js', 1],
      ['lib/ace/ext-prompt.js', 1],
      ['lib/video.js', 2],
    ]);

    for (const w of warnings) {
      const file = (w.file || '').replaceAll('\\', '/');
      const desc = `${w.code} ${file}:${w.line || ''} ${w.message}`;

      if (w.code === 'UNSAFE_VAR_ASSIGNMENT' && vendorUnsafeAssignments.has(file)) {
        const remaining = vendorUnsafeAssignments.get(file);
        if (!remaining) disallowed.push(`${desc} (exceeds vendored-file allowance)`);
        vendorUnsafeAssignments.set(file, Math.max(0, remaining - 1));
        continue;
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
      if (hasExactS1Csp && w.code === 'MANIFEST_CSP' && file === 'manifest.json') {
        manifestCspCount++;
        if (manifestCspCount > 1) disallowed.push(`${desc} (exceeds max 1)`);
        continue; // S1 W4-A: exact MV2 worker-src 'self' blob: CSP for vendored VHS transmuxer.
      }
      if (isLegacyMv3 && w.code === 'KEY_FIREFOX_UNSUPPORTED_BY_MIN_VERSION') {
        continue; // Removed by M1-A (strict_min_version 140.0).
      }
      if (isLegacyMv3 && w.code === 'UNSUPPORTED_API' && file === 'background/service.js') {
        continue; // Removed by M1-A.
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
