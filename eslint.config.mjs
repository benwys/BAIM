import { readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const require = createRequire(import.meta.url);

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

function loadGlobals() {
  const candidates = [];
  if (process.env.BAIM_NODE_MODULES) {
    candidates.push(resolve(process.env.BAIM_NODE_MODULES, 'globals'));
  }
  candidates.push('globals');
  const mainCheckout = mainCheckoutFromGitFile();
  if (mainCheckout) {
    candidates.push(join(mainCheckout, 'node_modules', 'globals'));
  }
  for (const candidate of candidates) {
    try {
      const mod = require(candidate);
      return mod?.default ?? mod;
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
    }
  }
  throw new Error('Could not resolve "globals" package for eslint.config.mjs.');
}

const globals = loadGlobals();

const BASE_RULES = {
  'no-undef': 'error',
  'no-unused-vars': ['error', {
    argsIgnorePattern: '^_',
    varsIgnorePattern: '^_',
    caughtErrors: 'none',
  }],
};

const OPTIONS_SHARED_GLOBALS = {
  ...globals.browser,
  ...globals.webextensions,
  BAIM: 'readonly',
  ace: 'readonly',
  js_beautify: 'readonly',
  $: 'writable',
  _: 'writable',
  app: 'writable',
  buildNodes: 'writable',
  cfg: 'writable',
  platform: 'readonly',
  SieveUI: 'writable',
  PREFS_KEYS: 'writable',
  applyCustomCssOptions: 'writable',
  clearOptionsError: 'writable',
  clearOptionsNotice: 'writable',
  color_trans: 'writable',
  download: 'writable',
  ImprtHandler: 'writable',
  input_changes: 'writable',
  load: 'writable',
  markDirty: 'writable',
  onValueChange: 'writable',
  patchPrefs: 'writable',
  readPrefs: 'writable',
  showOptionsError: 'writable',
  showOptionsNotice: 'writable',
  syncDirtyIndicator: 'writable',
  updateFzExtraKeys: 'writable',
  updateSavedValues: 'writable',
};

export default [
  {
    ignores: ['src/lib/**'],
  },
  {
    linterOptions: {
      reportUnusedDisableDirectives: 'off',
    },
  },
  // Pure non-DOM shared modules (SPEC §2.2, §3).
  {
    files: ['src/shared/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'script',
      globals: {
        ...globals.es2024,
        URL: 'readonly',
        URLSearchParams: 'readonly',
        console: 'readonly',
        BAIM: 'writable',
      },
    },
    rules: BASE_RULES,
  },
  // Background ES modules (SPEC §2.1, §2.4).
  {
    files: ['src/background/**/*.mjs', 'src/background/async_transform.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.webextensions,
        BAIM: 'readonly',
        acorn: 'readonly',
      },
    },
    rules: BASE_RULES,
  },
  // Content scripts running in the Firefox MV2 sandbox (SPEC §2.3, §2.5).
  {
    files: ['src/content/**/*.js'],
    ignores: ['src/content/async_request.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'script',
      globals: {
        ...globals.browser,
        ...globals.webextensions,
        BAIM: 'readonly',
        cloneInto: 'readonly',
        exportFunction: 'readonly',
        wrappedJSObject: 'readonly',
        content: 'readonly',
        videojs: 'readonly',
      },
    },
    rules: BASE_RULES,
  },
  // Inlined async-request shim prepended to transformed sieve rules (defines top-level XMLHttpRequest).
  {
    files: ['src/content/async_request.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'script',
      globals: {
        ...globals.browser,
        ...globals.webextensions,
      },
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['error', {
        vars: 'local',
        argsIgnorePattern: '^_',
        caughtErrors: 'none',
      }],
    },
  },
  // Mass Download module (ES module engine + classic filters/keys/content scripts).
  {
    files: ['src/mass-download/**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: {
        ...globals.browser,
        ...globals.webextensions,
        BAIM: 'readonly',
      },
    },
    rules: BASE_RULES,
  },
  {
    files: ['src/mass-download/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'script',
      globals: {
        ...globals.browser,
        ...globals.webextensions,
        BAIM: 'readonly',
      },
    },
    rules: BASE_RULES,
  },
  // Classic options helper defining top-level globals consumed by options.html scripts.
  {
    files: ['src/common/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'script',
      globals: {
        ...globals.browser,
        ...globals.webextensions,
        BAIM: 'readonly',
      },
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['error', {
        vars: 'local',
        argsIgnorePattern: '^_',
        caughtErrors: 'none',
      }],
    },
  },
  // Options, onboarding, and Mass Download UI scripts.
  {
    files: ['src/options/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'script',
      globals: OPTIONS_SHARED_GLOBALS,
    },
    rules: BASE_RULES,
  },
  // Extension-origin S1 player page.
  {
    files: ['src/player/**/*.js'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'script',
      globals: {
        ...globals.browser,
        ...globals.webextensions,
        videojs: 'readonly',
      },
    },
    rules: BASE_RULES,
  },
];
