import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = join(__dirname, '..', '..', '..');
export const SRC_DIR = join(REPO_ROOT, 'src');
export const SHARED_DIR = join(SRC_DIR, 'shared');

const MODULES = {
  grants: { file: 'grants.js', prop: 'grants', deps: ['url'] },
  url: { file: 'url.js', prop: 'url', deps: [] },
  filename: { file: 'filename.js', prop: 'filename', deps: ['url'] },
  shortcuts: { file: 'shortcuts.js', prop: 'shortcuts', deps: [] },
  schema: {
    file: 'settings-schema.js',
    prop: 'schema',
    deps: ['url', 'grants', 'shortcuts', 'filename', 'msg'],
  },
  'settings-schema': {
    file: 'settings-schema.js',
    prop: 'schema',
    deps: ['url', 'grants', 'shortcuts', 'filename', 'msg'],
  },
  sieveMerge: { file: 'sieve-merge.js', prop: 'sieveMerge', deps: [] },
  'sieve-merge': { file: 'sieve-merge.js', prop: 'sieveMerge', deps: [] },
  sieveValidate: { file: 'sieve-validate.js', prop: 'sieveValidate', deps: [] },
  'sieve-validate': { file: 'sieve-validate.js', prop: 'sieveValidate', deps: [] },
  sieveIndex: { file: 'sieve-index.js', prop: 'sieveIndex', deps: ['url'] },
  'sieve-index': { file: 'sieve-index.js', prop: 'sieveIndex', deps: ['url'] },
  sieveTest: { file: 'sieve-test.js', prop: 'sieveTest', deps: ['url', 'sieveIndex'] },
  'sieve-test': { file: 'sieve-test.js', prop: 'sieveTest', deps: ['url', 'sieveIndex'] },
  msg: { file: 'messages.js', prop: 'msg', deps: [] },
  messages: { file: 'messages.js', prop: 'msg', deps: [] },
};

const BASE_SANDBOX_KEYS = new Set([
  'URL',
  'URLSearchParams',
  'TextEncoder',
  'TextDecoder',
  'structuredClone',
]);

function resolveEntry(name) {
  const entry = MODULES[name];
  if (!entry) {
    throw new Error(`Unknown shared module "${name}". Known: ${Object.keys(MODULES).join(', ')}`);
  }
  return entry;
}

export function hasSharedFile(filename) {
  return existsSync(join(SHARED_DIR, filename));
}

export function hasShared(name) {
  if (name === 'ns') return hasSharedFile('ns.js');
  const entry = resolveEntry(name);
  return hasSharedFile('ns.js') && hasSharedFile(entry.file);
}

export function toHost(value) {
  // Normalize VM-realm Arrays/Objects/Sets to the host realm for assert/strict deepEqual.
  return structuredClone(value);
}

export function requireShared(t, name, wp = 'M1-B') {
  if (!hasShared(name)) {
    t.todo(`${wp}: src/shared/${name === 'ns' ? 'ns.js' : resolveEntry(name).file} not landed yet`);
    return null;
  }
  return name === 'ns' ? loadSharedContext(['ns.js']) : loadShared(name);
}

function createPureContext() {
  // Pure JS + standard non-DOM Web globals only; no window, document, or browser.*.
  return vm.createContext({
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    structuredClone,
  });
}

function runSharedFile(context, filename) {
  const fullPath = join(SHARED_DIR, filename);
  const code = readFileSync(fullPath, 'utf8');
  vm.runInContext(code, context, { filename: fullPath });
}

export function loadSharedContext(steps) {
  const context = createPureContext();
  for (const step of steps) {
    if (typeof step === 'function') step(context);
    else runSharedFile(context, step);
  }
  const extraGlobals = Object.keys(context).filter(
    key => key !== 'BAIM' && !BASE_SANDBOX_KEYS.has(key),
  );
  return { context, BAIM: context.BAIM, extraGlobals };
}

export function loadShared(name) {
  const entry = resolveEntry(name);
  const files = ['ns.js'];
  for (const dep of entry.deps) {
    const depFile = resolveEntry(dep).file;
    if (hasSharedFile(depFile) && !files.includes(depFile)) {
      files.push(depFile);
    }
  }
  if (!files.includes(entry.file)) {
    files.push(entry.file);
  }

  const { BAIM, extraGlobals } = loadSharedContext(files);
  assert.deepEqual(
    extraGlobals,
    [],
    `Shared script ${entry.file} leaked global(s): ${extraGlobals.join(', ')}`,
  );
  const api = BAIM?.lib?.[entry.prop];
  assert(api, `Shared script ${entry.file} did not populate BAIM.lib.${entry.prop}`);
  return api;
}
