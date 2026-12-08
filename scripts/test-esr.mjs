#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

function mainCheckoutFromGitFile() {
  const dotGit = join(ROOT, '.git');
  try {
    if (!statSync(dotGit).isFile()) return null;
    const text = readFileSync(dotGit, 'utf8');
    const gitdir = /^gitdir:[ \t]+([^\r\n]+)\r?\n?$/.exec(text)?.[1];
    if (!gitdir) return null;
    const worktreesDir = dirname(resolve(ROOT, gitdir));
    const metadataDir = dirname(worktreesDir);
    if (basename(worktreesDir) === 'worktrees' && basename(metadataDir) === '.git') {
      return dirname(metadataDir);
    }
  } catch {
    return null;
  }
  return null;
}

function findEsrBinary() {
  if (process.env.BAIM_FIREFOX_ESR) {
    if (!existsSync(process.env.BAIM_FIREFOX_ESR)) {
      console.error(`test:e2e:esr: BAIM_FIREFOX_ESR does not exist: ${process.env.BAIM_FIREFOX_ESR}`);
      process.exit(1);
    }
    return process.env.BAIM_FIREFOX_ESR;
  }
  const candidates = [
    join(ROOT, 'other', 'firefox-esr-140', 'firefox', 'firefox'),
  ];
  const mainCheckout = mainCheckoutFromGitFile();
  if (mainCheckout) {
    candidates.push(join(mainCheckout, 'other', 'firefox-esr-140', 'firefox', 'firefox'));
  }
  candidates.push('/usr/bin/firefox-esr');

  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

const esrBin = findEsrBinary();
if (!esrBin) {
  console.error(
    'test:e2e:esr: could not locate Firefox 140 ESR binary.\n' +
    'Set BAIM_FIREFOX_ESR=/path/to/firefox (or place Firefox 140 ESR under other/firefox-esr-140/firefox/firefox).',
  );
  process.exit(1);
}

const runner = join(ROOT, 'tests', 'e2e', 'run.mjs');
const result = spawnSync(process.execPath, [runner, ...process.argv.slice(2)], {
  stdio: 'inherit',
  env: {
    ...process.env,
    BAIM_FIREFOX: esrBin,
  },
});

if (result.error) {
  console.error(`test:e2e:esr: failed to launch E2E runner: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
