import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, test } from 'node:test';
import vm from 'node:vm';
import { bootBackground } from './helpers/fake-browser.mjs';
import { requireShared, SRC_DIR } from './helpers/load-shared.mjs';

function loadAcorn() {
  const acornPath = join(SRC_DIR, 'lib/acorn.min.js');
  const ctx = vm.createContext({});
  vm.runInContext(readFileSync(acornPath, 'utf8'), ctx, { filename: acornPath });
  return ctx.acorn;
}

// SPEC §4 commands sent strictly B->C (never dispatched to main.mjs's incoming onMessage router).
const BG_TO_CONTENT_ONLY_REQUESTS = new Set([
  'resolve_in_page',
]);
const BG_TO_CONTENT_ONLY_NOTIFIES = new Set([
  'download_state',
  'prefs_changed',
  'reinit',
  'enable',
  'disable',
  'ignore_element',
  'open_failed',
]);

function resolveKeyExpr(node, msgMap) {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') {
    const val = msgMap[node.property.name];
    if (typeof val === 'string') return val;
  }
  return null;
}

function resolvePropertyKey(prop, msgMap) {
  if (!prop.computed) {
    if (prop.key.type === 'Identifier') return prop.key.name;
    if (prop.key.type === 'Literal' && typeof prop.key.value === 'string') return prop.key.value;
    return null;
  }
  return resolveKeyExpr(prop.key, msgMap);
}

function extractMainRoutingMaps(ast, msgMap) {
  const candidates = [];

  function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    if (node.type === 'ObjectExpression' && node.properties.length >= 3) {
      const keys = [];
      let allResolvable = true;
      for (const prop of node.properties) {
        if (prop.type !== 'Property') {
          allResolvable = false;
          break;
        }
        const k = resolvePropertyKey(prop, msgMap);
        if (!k) {
          allResolvable = false;
          break;
        }
        keys.push(k);
      }
      if (allResolvable && keys.length >= 3) {
        candidates.push(keys);
      }
    } else if (
      node.type === 'NewExpression' &&
      node.callee.type === 'Identifier' &&
      node.callee.name === 'Map' &&
      node.arguments[0]?.type === 'ArrayExpression'
    ) {
      const keys = [];
      let allResolvable = true;
      for (const el of node.arguments[0].elements) {
        if (el?.type !== 'ArrayExpression' || !el.elements[0]) {
          allResolvable = false;
          break;
        }
        const k = resolveKeyExpr(el.elements[0], msgMap);
        if (!k) {
          allResolvable = false;
          break;
        }
        keys.push(k);
      }
      if (allResolvable && keys.length >= 3) {
        candidates.push(keys);
      }
    } else if (node.type === 'SwitchStatement' && node.cases.length >= 3) {
      const keys = [];
      for (const c of node.cases) {
        if (!c.test) continue;
        const k = resolveKeyExpr(c.test, msgMap);
        if (k) keys.push(k);
      }
      if (keys.length >= 3) candidates.push(keys);
    }
    for (const [k, v] of Object.entries(node)) {
      if (k === 'type' || k === 'start' || k === 'end') continue;
      if (v && typeof v === 'object') walk(v);
    }
  }

  walk(ast);

  const requestKeys = candidates.find(keys =>
    keys.includes('hello') && keys.includes('prefs_get') && keys.includes('prefs_patch') && keys.includes('resolve'),
  );
  const notifyKeys = candidates.find(keys =>
    keys.includes('open') && keys.includes('from_frame') && keys.includes('to_frame'),
  );
  return { requestKeys, notifyKeys };
}

function walkJsFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walkJsFiles(full, out);
    else if (full.endsWith('.js') || full.endsWith('.mjs')) out.push(full);
  }
  return out;
}

describe('T-U16: background/main.mjs <-> shared/messages.js routing parity (SPEC §4, Q2)', () => {
  test('every main.mjs REQUEST/NOTIFY router key matches BAIM.lib.msg.REQUEST/NOTIFY in both directions', t => {
    const msg = requireShared(t, 'msg', 'M1-B');
    if (!msg) return;

    const acorn = loadAcorn();
    const mainSource = readFileSync(join(SRC_DIR, 'background/main.mjs'), 'utf8');
    const ast = acorn.parse(mainSource, { ecmaVersion: 'latest', sourceType: 'module' });
    const { requestKeys, notifyKeys } = extractMainRoutingMaps(ast, msg);

    assert(Array.isArray(requestKeys) && requestKeys.length > 0,
      'T-U16: Could not locate REQUEST routing map in src/background/main.mjs.');
    assert(Array.isArray(notifyKeys) && notifyKeys.length > 0,
      'T-U16: Could not locate NOTIFY routing map in src/background/main.mjs.');

    const mainReqSet = new Set(requestKeys);
    const mainNotSet = new Set(notifyKeys);

    // 1. Disjointness in main.mjs.
    const overlap = [...mainReqSet].filter(k => mainNotSet.has(k));
    assert.deepEqual(overlap, [], `T-U16: Commands in both main.mjs REQUEST and NOTIFY: ${overlap.join(', ')}`);

    // 2. Every main.mjs REQUEST key is in msg.REQUEST (and not msg.NOTIFY).
    const extraMainReq = [...mainReqSet].filter(k => !msg.REQUEST.has(k));
    assert.deepEqual(extraMainReq, [],
      `T-U16: main.mjs REQUEST key(s) missing from BAIM.lib.msg.REQUEST: ${extraMainReq.join(', ')}`);

    // 3. Every main.mjs NOTIFY key is in msg.NOTIFY (and not msg.REQUEST).
    const extraMainNot = [...mainNotSet].filter(k => !msg.NOTIFY.has(k));
    assert.deepEqual(extraMainNot, [],
      `T-U16: main.mjs NOTIFY key(s) missing from BAIM.lib.msg.NOTIFY: ${extraMainNot.join(', ')}`);

    // 4. Reverse: every msg.REQUEST key (except B->C-only) is handled by main.mjs REQUEST map.
    const missingMainReq = [...msg.REQUEST].filter(k => !mainReqSet.has(k) && !BG_TO_CONTENT_ONLY_REQUESTS.has(k));
    assert.deepEqual(missingMainReq, [],
      `T-U16: BAIM.lib.msg.REQUEST command(s) missing from main.mjs REQUEST router: ${missingMainReq.join(', ')}`);

    // 5. Reverse: every msg.NOTIFY key (except B->C-only) is handled by main.mjs NOTIFY map.
    const missingMainNot = [...msg.NOTIFY].filter(k => !mainNotSet.has(k) && !BG_TO_CONTENT_ONLY_NOTIFIES.has(k));
    assert.deepEqual(missingMainNot, [],
      `T-U16: BAIM.lib.msg.NOTIFY command(s) missing from main.mjs NOTIFY router: ${missingMainNot.join(', ')}`);
  });

  test('runtime routing honors Promise for every REQUEST key and undefined for every NOTIFY key (D18)', async t => {
    const msg = requireShared(t, 'msg', 'M1-B');
    if (!msg) return;
    const bg = await bootBackground(t, {
      initialStorage: {
        schemaVersion: 1,
        sieve: { '2026-12-06': { link: '^sieve_date$' }, R1: { link: '^r\\.test/', to: 'https://r.test/1.png' } },
      },
    });

    const sender = bg.optionsSender;
    for (const cmd of msg.REQUEST) {
      if (BG_TO_CONTENT_ONLY_REQUESTS.has(cmd)) continue;
      const ret = bg.sendMessage({ cmd }, sender);
      assert.equal(typeof ret?.then, 'function',
        `T-U16 runtime: REQUEST "${cmd}" must return a Promise, got ${typeof ret}`);
      const resolved = await ret;
      assert.notEqual(resolved?.error, 'unknown_command',
        `T-U16 runtime: REQUEST "${cmd}" must be routed (not unknown_command).`);
    }

    for (const cmd of msg.NOTIFY) {
      if (BG_TO_CONTENT_ONLY_NOTIFIES.has(cmd)) continue;
      const ret = bg.sendMessage({ cmd }, bg.contentSender(1, 0));
      assert.equal(ret, undefined,
        `T-U16 runtime: NOTIFY "${cmd}" must return undefined (D18), got ${typeof ret}`);
    }
  });

  test('post-M1 issue 2: src/options/** only sends commands declared in msg.REQUEST/NOTIFY or md:*', t => {
    const msg = requireShared(t, 'msg', 'M1-B');
    if (!msg) return;
    const acorn = loadAcorn();
    const allowed = new Set([...msg.REQUEST, ...msg.NOTIFY]);
    const unexpected = [];

    for (const file of walkJsFiles(join(SRC_DIR, 'options'))) {
      const rel = relative(SRC_DIR, file);
      const ast = acorn.parse(readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'script' });
      const walk = node => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
          for (const c of node) walk(c);
          return;
        }
        if (node.type === 'ObjectExpression') {
          for (const prop of node.properties) {
            if (prop.type === 'Property' && !prop.computed &&
                ((prop.key.type === 'Identifier' && prop.key.name === 'cmd') ||
                 (prop.key.type === 'Literal' && prop.key.value === 'cmd')) &&
                prop.value.type === 'Literal' && typeof prop.value.value === 'string') {
              const cmd = prop.value.value;
              if (!allowed.has(cmd) && !cmd.startsWith('md:')) {
                unexpected.push(`${rel}: cmd "${cmd}"`);
              }
            }
          }
        }
        for (const [k, v] of Object.entries(node)) {
          if (k === 'type' || k === 'start' || k === 'end') continue;
          if (v && typeof v === 'object') walk(v);
        }
      };
      walk(ast);
    }

    assert.deepEqual(unexpected, [],
      `Options sent undeclared command(s): ${unexpected.join(', ')}`);
  });
});
