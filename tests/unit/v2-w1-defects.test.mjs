import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, test } from 'node:test';
import vm from 'node:vm';
import { REPO_ROOT, requireShared, SRC_DIR, toHost } from './helpers/load-shared.mjs';

const CANONICAL_TOOLBAR_LETTERS = 'X+-FHVLR?UKSOCTIG#BPZ';

function loadAcorn() {
  const acornPath = join(SRC_DIR, 'lib/acorn.min.js');
  const ctx = vm.createContext({});
  vm.runInContext(readFileSync(acornPath, 'utf8'), ctx, { filename: acornPath });
  return ctx.acorn;
}

function walkFiles(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

describe('V2-W1 defect unit contracts (SPEC §12.2: B8, B9, B12, B14)', () => {
  test('B8 (F73): every letter of the canonical toolbar button table has its own documented entry in HZ_TOOLBAR_BTNS_TIP of en and pl', () => {
    for (const lang of ['en', 'pl']) {
      const messages = JSON.parse(readFileSync(join(SRC_DIR, `_locales/${lang}/messages.json`), 'utf8'));
      const tip = messages.HZ_TOOLBAR_BTNS_TIP?.message || '';
      assert(tip.length > 0, `B8: ${lang} must define non-empty HZ_TOOLBAR_BTNS_TIP.`);
      assert(tip.includes(CANONICAL_TOOLBAR_LETTERS),
        `B8: ${lang} HZ_TOOLBAR_BTNS_TIP must document default ${CANONICAL_TOOLBAR_LETTERS}.`);

      // F73: Strip the default layout string before verifying each letter has its own documented entry.
      const withoutDefault = tip.replaceAll(CANONICAL_TOOLBAR_LETTERS, '');
      const documented = new Set();
      for (const line of withoutDefault.split(/\r?\n/)) {
        const m = /^\s*(?:<b>(.)<\/b>|([^\s<]))\s*[-–:]\s*\S+/.exec(line);
        if (m) documented.add(m[1] ?? m[2]);
      }

      const missing = [];
      for (const ch of CANONICAL_TOOLBAR_LETTERS) {
        if (!documented.has(ch)) missing.push(ch);
      }
      assert.deepEqual(missing, [],
        `B8/F73: ${lang} HZ_TOOLBAR_BTNS_TIP is missing individual button explanation(s) for: ${missing.join(', ')}`);
    }
  });

  test('B9: each video speed action has exactly one registered handler across src/content/** with step ±0.25 (no dead ±0.05)', {
    todo: 'B9: awaiting V2-W1-A removal of dead ±0.05 speed actions in keyboard.js',
  }, () => {
    const acorn = loadAcorn();
    const speedKeys = ['videoSpeedUp', 'videoSpeedDown', 'videoSpeedReset'];
    const registrations = Object.fromEntries(speedKeys.map(k => [k, []]));

    for (const file of walkFiles(join(SRC_DIR, 'content'))) {
      if (!file.endsWith('.js')) continue;
      const rel = relative(SRC_DIR, file);
      const source = readFileSync(file, 'utf8');
      const ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script' });

      const walk = node => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
          for (const c of node) walk(c);
          return;
        }
        // Object literal handler map: { videoSpeedUp: fn } or { videoSpeedUp: whenVideo(...) }
        if (node.type === 'Property' && !node.computed) {
          const name = node.key.type === 'Identifier' ? node.key.name
            : (node.key.type === 'Literal' && typeof node.key.value === 'string' ? node.key.value : null);
          if (name && Object.hasOwn(registrations, name) &&
              ['FunctionExpression', 'ArrowFunctionExpression', 'CallExpression'].includes(node.value.type)) {
            registrations[name].push({
              file: rel,
              fileSource: source,
              code: source.slice(node.value.start, node.value.end),
            });
          }
        }
        // Property assignment: actions.videoSpeedUp = fn or actions['videoSpeedUp'] = whenVideo(...)
        if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression' &&
            ['FunctionExpression', 'ArrowFunctionExpression', 'CallExpression'].includes(node.right.type)) {
          const prop = !node.left.computed && node.left.property.type === 'Identifier'
            ? node.left.property.name
            : (node.left.computed && node.left.property.type === 'Literal' ? node.left.property.value : null);
          if (prop && Object.hasOwn(registrations, prop)) {
            registrations[prop].push({
              file: rel,
              fileSource: source,
              code: source.slice(node.right.start, node.right.end),
            });
          }
        }
        // Call-based registration: registerAction('videoSpeedUp', fn)
        if (node.type === 'CallExpression' && node.arguments.length >= 2 &&
            node.arguments[0].type === 'Literal' && typeof node.arguments[0].value === 'string' &&
            Object.hasOwn(registrations, node.arguments[0].value)) {
          registrations[node.arguments[0].value].push({
            file: rel,
            fileSource: source,
            code: source.slice(node.start, node.end),
          });
        }
        // Switch case: case 'videoSpeedUp': ...
        if (node.type === 'SwitchCase' && node.test?.type === 'Literal' &&
            typeof node.test.value === 'string' && Object.hasOwn(registrations, node.test.value)) {
          registrations[node.test.value].push({ file: rel, fileSource: source, code: source.slice(node.start, node.end) });
        }
        // Equality dispatch: action === 'videoSpeedUp'
        if (node.type === 'BinaryExpression' && (node.operator === '===' || node.operator === '==')) {
          const lit = node.left.type === 'Literal' ? node.left : (node.right.type === 'Literal' ? node.right : null);
          if (lit && typeof lit.value === 'string' && Object.hasOwn(registrations, lit.value)) {
            registrations[lit.value].push({ file: rel, fileSource: source, code: source.slice(node.start, node.end) });
          }
        }
        for (const [k, v] of Object.entries(node)) {
          if (k === 'type' || k === 'start' || k === 'end') continue;
          if (v && typeof v === 'object') walk(v);
        }
      };
      walk(ast);
    }

    for (const key of speedKeys) {
      assert.equal(registrations[key].length, 1,
        `B9: ${key} must have exactly 1 registered handler across src/content/**, found ${registrations[key].length}: ${registrations[key].map(r => r.file).join(', ')}`);
    }
    assert.doesNotMatch(registrations.videoSpeedUp[0].code, /\b0\.05\b/,
      'B9: videoSpeedUp must not use dead 0.05 step.');
    assert.doesNotMatch(registrations.videoSpeedDown[0].code, /\b0\.05\b/,
      'B9: videoSpeedDown must not use dead 0.05 step.');
    const speedFile = registrations.videoSpeedUp[0].fileSource ||
      readFileSync(join(SRC_DIR, registrations.videoSpeedUp[0].file), 'utf8');
    assert.match(speedFile, /\b0\.25\b/,
      'B9: speed handler module must use ±0.25 step (N6).');
  });

  test('B12 (F70): Options Save explicitly stores keys.hz_open === "" for [EXT] compatibility with no visible control in options.html', t => {
    const schema = requireShared(t, 'schema', 'M1-B');
    if (!schema) return;
    const defaults = toHost(schema.defaults());
    assert.equal(defaults.keys.hz_open, '', 'B12: schema.defaults().keys.hz_open must be "".');
    const migrated = toHost(schema.migrate({ keys: {} }).data);
    assert.equal(migrated.keys.hz_open, '', 'B12: migrate() must preserve keys.hz_open === "".');

    // F70: Recognize both underscore and hyphenated Options ID/name spellings.
    const optionsHtml = readFileSync(join(SRC_DIR, 'options/options.html'), 'utf8');
    assert.doesNotMatch(optionsHtml, /\b(?:id|name|data-shortcut-target)=["'](?:keys[_-])?hz[_-]open["']/i,
      'B12/F70: options.html must not render a visible binding control for keys.hz_open.');

    // F70: Verify options.js Save path explicitly sets hz_open to "" in the keys payload.
    const acorn = loadAcorn();
    const optSource = readFileSync(join(SRC_DIR, 'options/options.js'), 'utf8');
    const ast = acorn.parse(optSource, { ecmaVersion: 'latest', sourceType: 'script' });
    let setsHzOpenEmpty = false;
    const walk = node => {
      if (!node || typeof node !== 'object' || setsHzOpenEmpty) return;
      if (Array.isArray(node)) {
        for (const c of node) walk(c);
        return;
      }
      if (node.type === 'AssignmentExpression' && node.operator === '=' &&
          node.left.type === 'MemberExpression' && !node.left.computed &&
          node.left.property.type === 'Identifier' && node.left.property.name === 'hz_open' &&
          node.right.type === 'Literal' && node.right.value === '') {
        setsHzOpenEmpty = true;
        return;
      }
      if (node.type === 'Property' && !node.computed &&
          ((node.key.type === 'Identifier' && node.key.name === 'hz_open') ||
           (node.key.type === 'Literal' && node.key.value === 'hz_open')) &&
          node.value.type === 'Literal' && node.value.value === '') {
        setsHzOpenEmpty = true;
        return;
      }
      for (const [k, v] of Object.entries(node)) {
        if (k === 'type' || k === 'start' || k === 'end') continue;
        if (v && typeof v === 'object') walk(v);
      }
    };
    walk(ast);
    assert.equal(setsHzOpenEmpty, true,
      'B12/F70: options.js Save path must explicitly write keys.hz_open = "" so [EXT] compatibility survives Save.');
  });

  test('B14 (F78): no stale r/imagus links remain outside src/data/sieve.json and Options links to the BAIM repository', () => {
    const redditImagusRe = /(?:reddit\.com\/r\/imagus(?![\w-])|(?<![\w/])\/?r\/imagus(?![\w-]))/i;
    // F78: Match Reddit links and standalone r/imagus references without falsely flagging github.com/hababr/Imagus-Reborn.
    assert.equal(redditImagusRe.test('https://www.reddit.com/r/imagus'), true);
    assert.equal(redditImagusRe.test('visit r/imagus for help'), true);
    assert.equal(redditImagusRe.test('https://github.com/hababr/Imagus-Reborn'), false);

    const dirs = ['options', '_locales', 'common', 'content', 'background'].map(d => join(SRC_DIR, d));
    const files = dirs.flatMap(d => walkFiles(d));
    const readme = join(REPO_ROOT, 'README.md');
    if (existsSync(readme)) files.push(readme);

    const hits = [];
    for (const file of files) {
      const text = readFileSync(file, 'utf8');
      if (redditImagusRe.test(text)) {
        hits.push(relative(REPO_ROOT, file));
      }
    }
    assert.deepEqual(hits, [],
      `B14: Found stale r/imagus reference(s) outside src/data/sieve.json:\n${hits.join('\n')}`);

    const optionsHtml = readFileSync(join(SRC_DIR, 'options/options.html'), 'utf8');
    assert.match(optionsHtml, /https:\/\/github\.com\/benwys\/BAIM\b/,
      'B14: Options page must link to the BAIM repository (https://github.com/benwys/BAIM).');
  });
});
