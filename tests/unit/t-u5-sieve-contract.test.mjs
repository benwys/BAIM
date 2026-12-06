import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import vm from 'node:vm';
import { SRC_DIR } from './helpers/load-shared.mjs';

function loadAcorn() {
  const acornPath = join(SRC_DIR, 'lib/acorn.min.js');
  const ctx = vm.createContext({});
  vm.runInContext(readFileSync(acornPath, 'utf8'), ctx, { filename: acornPath });
  assert(ctx.acorn?.parse, 'Vendored src/lib/acorn.min.js must expose acorn.parse.');
  return ctx.acorn;
}

// Standard JS + Web/DOM globals available in Firefox MV2 content scripts.
const STANDARD_GLOBALS = new Set([
  'arguments', 'undefined', 'NaN', 'Infinity', 'globalThis', 'self', 'window',
  'Object', 'Function', 'Boolean', 'Symbol', 'Error', 'EvalError', 'RangeError',
  'ReferenceError', 'SyntaxError', 'TypeError', 'URIError', 'AggregateError',
  'Number', 'BigInt', 'Math', 'Date', 'String', 'RegExp', 'Array',
  'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array',
  'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array', 'BigInt64Array',
  'BigUint64Array', 'ArrayBuffer', 'SharedArrayBuffer', 'DataView', 'Atomics',
  'Map', 'Set', 'WeakMap', 'WeakSet', 'JSON', 'Promise', 'Proxy', 'Reflect', 'Intl',
  'eval', 'isFinite', 'isNaN', 'parseFloat', 'parseInt',
  'decodeURI', 'decodeURIComponent', 'encodeURI', 'encodeURIComponent', 'escape', 'unescape',
  'atob', 'btoa', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'queueMicrotask', 'structuredClone', 'fetch', 'Headers', 'Request', 'Response',
  'XMLHttpRequest', 'FormData', 'Blob', 'File', 'FileReader', 'URL', 'URLSearchParams',
  'TextEncoder', 'TextDecoder', 'AbortController', 'AbortSignal', 'DOMException',
  'DOMParser', 'XMLSerializer', 'XPathResult', 'Node', 'NodeFilter', 'Element',
  'HTMLElement', 'HTMLImageElement', 'HTMLVideoElement', 'Document', 'DocumentFragment',
  'Image', 'Audio', 'Option', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent',
  'PointerEvent', 'UIEvent', 'FocusEvent', 'InputEvent', 'WheelEvent', 'MutationObserver',
  'document', 'location', 'navigator', 'history', 'screen', 'performance', 'crypto',
  'localStorage', 'sessionStorage', 'indexedDB', 'getComputedStyle', 'matchMedia',
  'requestAnimationFrame', 'cancelAnimationFrame', 'alert', 'confirm', 'prompt',
  'origin', 'innerWidth', 'innerHeight', 'devicePixelRatio',
]);

// SPEC §2.5 table 3 sandbox globals provided (or intentionally left undefined) for sieve rules.
const SPEC_TABLE_3_GLOBALS = new Set([
  'cfg',
  'app',
  'platform',
  'Port',
  'catchEvent',
  'videojs',
  'content',
  'loadVideoJS',
]);

// Known pre-existing upstream sieve rule bugs (typos in bundled sieve.json, not missing BAIM APIs).
// Empty: Photo.Sibnet.ru:res -> imgNum was fixed by the §6.10 bundled-sieve hygiene patch (F15).
const KNOWN_UPSTREAM_BUGS = new Map();

const KNOWN_UPSTREAM_THIS_BUGS = new Map([
  ['1.org:url', new Set(['_1_org_'])], // res writes computed this['_1_org_'+id]
  ['Lenta|DomLenta:res', new Set(['_lenta_captcha_'])], // typo: res assigns this._lenta_401_
  ['Motorsport.tv:url', new Set(['key'])], // typo: res assigns this.motorsport_key
]);

function parseRuleCode(acorn, field, raw) {
  const body = raw.slice(1);
  const opts = { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true };
  if (field === 'res') {
    return acorn.parse(`(async function($) {\n${body}\n});`, opts);
  }
  const inline = raw[1] !== '\n';
  if (inline) {
    try {
      return acorn.parse(`(function() { var $ = arguments; return (\n${body}\n); });`, opts);
    } catch {
      return acorn.parse(`(function() { var $ = arguments; return ${body}\n});`, opts);
    }
  }
  return acorn.parse(`(function() { var $ = arguments;\n${body}\n});`, opts);
}

function collectPatternNames(pattern, targetSet) {
  if (!pattern) return;
  switch (pattern.type) {
    case 'Identifier':
      targetSet.add(pattern.name);
      break;
    case 'AssignmentPattern':
      collectPatternNames(pattern.left, targetSet);
      break;
    case 'RestElement':
      collectPatternNames(pattern.argument, targetSet);
      break;
    case 'ArrayPattern':
      for (const el of pattern.elements) collectPatternNames(el, targetSet);
      break;
    case 'ObjectPattern':
      for (const prop of pattern.properties) {
        if (prop.type === 'RestElement') collectPatternNames(prop.argument, targetSet);
        else collectPatternNames(prop.value, targetSet);
      }
      break;
  }
}

function hoistFunctionDecls(node, fnScope) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) hoistFunctionDecls(child, fnScope);
    return;
  }
  if (node.type === 'FunctionDeclaration') {
    if (node.id) fnScope.add(node.id.name); // Sloppy-mode Annex B hoists block functions to fn scope.
    return;
  }
  if (node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
    return;
  }
  if (node.type === 'VariableDeclaration' && node.kind === 'var') {
    for (const decl of node.declarations) collectPatternNames(decl.id, fnScope);
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === 'type' || key === 'start' || key === 'end') continue;
    if (value && typeof value === 'object') hoistFunctionDecls(value, fnScope);
  }
}

function collectBlockLexicals(statements, blockScope) {
  for (const stmt of statements) {
    if (stmt.type === 'VariableDeclaration' && stmt.kind !== 'var') {
      for (const decl of stmt.declarations) collectPatternNames(decl.id, blockScope);
    } else if (stmt.type === 'ClassDeclaration' && stmt.id) {
      blockScope.add(stmt.id.name);
    }
  }
}

function analyzeFreeIdentifiers(ast) {
  const readFree = new Set();
  const assignedFree = new Set();

  function isDeclared(name, scopes) {
    for (let i = scopes.length - 1; i >= 0; i--) {
      if (scopes[i].has(name)) return true;
    }
    return false;
  }

  function recordRead(name, scopes) {
    if (!isDeclared(name, scopes)) readFree.add(name);
  }

  function recordAssign(pattern, scopes, isPureAssign) {
    if (!pattern) return;
    switch (pattern.type) {
      case 'Identifier':
        if (!isDeclared(pattern.name, scopes)) {
          if (isPureAssign) assignedFree.add(pattern.name);
          else readFree.add(pattern.name);
        }
        break;
      case 'AssignmentPattern':
        recordAssign(pattern.left, scopes, isPureAssign);
        walk(pattern.right, scopes);
        break;
      case 'RestElement':
        recordAssign(pattern.argument, scopes, isPureAssign);
        break;
      case 'ArrayPattern':
        for (const el of pattern.elements) recordAssign(el, scopes, isPureAssign);
        break;
      case 'ObjectPattern':
        for (const prop of pattern.properties) {
          if (prop.type === 'RestElement') recordAssign(prop.argument, scopes, isPureAssign);
          else {
            if (prop.computed) walk(prop.key, scopes);
            recordAssign(prop.value, scopes, isPureAssign);
          }
        }
        break;
      default:
        walk(pattern, scopes);
    }
  }

  function walkFunction(node, scopes) {
    const fnScope = new Set();
    if (node.id && node.type === 'FunctionExpression') fnScope.add(node.id.name);
    for (const param of node.params) collectPatternNames(param, fnScope);
    hoistFunctionDecls(node.body, fnScope);
    const nextScopes = [...scopes, fnScope];
    for (const param of node.params) {
      if (param.type === 'AssignmentPattern') walk(param.right, nextScopes);
    }
    walk(node.body, nextScopes);
  }

  function walk(node, scopes) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child, scopes);
      return;
    }

    switch (node.type) {
      case 'Identifier':
        recordRead(node.name, scopes);
        return;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        walkFunction(node, scopes);
        return;
      case 'BlockStatement': {
        const blockScope = new Set();
        collectBlockLexicals(node.body, blockScope);
        const nextScopes = blockScope.size ? [...scopes, blockScope] : scopes;
        for (const stmt of node.body) walk(stmt, nextScopes);
        return;
      }
      case 'ForStatement': {
        const loopScope = new Set();
        if (node.init?.type === 'VariableDeclaration' && node.init.kind !== 'var') {
          for (const decl of node.init.declarations) collectPatternNames(decl.id, loopScope);
        }
        const nextScopes = loopScope.size ? [...scopes, loopScope] : scopes;
        walk(node.init, nextScopes);
        walk(node.test, nextScopes);
        walk(node.update, nextScopes);
        walk(node.body, nextScopes);
        return;
      }
      case 'ForInStatement':
      case 'ForOfStatement': {
        const loopScope = new Set();
        if (node.left.type === 'VariableDeclaration') {
          if (node.left.kind !== 'var') {
            for (const decl of node.left.declarations) collectPatternNames(decl.id, loopScope);
          }
          walk(node.right, scopes);
          const nextScopes = loopScope.size ? [...scopes, loopScope] : scopes;
          walk(node.body, nextScopes);
        } else {
          recordAssign(node.left, scopes, true);
          walk(node.right, scopes);
          walk(node.body, scopes);
        }
        return;
      }
      case 'CatchClause': {
        const catchScope = new Set();
        collectPatternNames(node.param, catchScope);
        walk(node.body, [...scopes, catchScope]);
        return;
      }
      case 'SwitchStatement': {
        walk(node.discriminant, scopes);
        const switchScope = new Set();
        for (const c of node.cases) collectBlockLexicals(c.consequent, switchScope);
        const nextScopes = switchScope.size ? [...scopes, switchScope] : scopes;
        for (const c of node.cases) {
          walk(c.test, nextScopes);
          for (const stmt of c.consequent) walk(stmt, nextScopes);
        }
        return;
      }
      case 'VariableDeclarator':
        if (node.init) walk(node.init, scopes);
        return;
      case 'AssignmentExpression':
        recordAssign(node.left, scopes, node.operator === '=');
        walk(node.right, scopes);
        return;
      case 'UpdateExpression':
        walk(node.argument, scopes);
        return;
      case 'MemberExpression':
        walk(node.object, scopes);
        if (node.computed) walk(node.property, scopes);
        return;
      case 'Property':
        if (node.computed) walk(node.key, scopes);
        walk(node.value, scopes);
        return;
      case 'MethodDefinition':
      case 'PropertyDefinition':
        if (node.computed) walk(node.key, scopes);
        walk(node.value, scopes);
        return;
      case 'ClassDeclaration':
      case 'ClassExpression': {
        const classScope = node.id ? new Set([node.id.name]) : null;
        const nextScopes = classScope ? [...scopes, classScope] : scopes;
        walk(node.superClass, scopes);
        walk(node.body, nextScopes);
        return;
      }
      case 'LabeledStatement':
        walk(node.body, scopes);
        return;
      case 'BreakStatement':
      case 'ContinueStatement':
      case 'Literal':
      case 'ThisExpression':
      case 'Super':
      case 'MetaProperty':
        return;
      default:
        for (const [key, value] of Object.entries(node)) {
          if (key === 'type' || key === 'start' || key === 'end') continue;
          if (value && typeof value === 'object') walk(value, scopes);
        }
    }
  }

  walk(ast, [new Set()]);
  return [...readFree].filter(name => !assignedFree.has(name));
}

const OBJECT_PROTO_PROPS = new Set(Object.getOwnPropertyNames(Object.prototype));

function analyzeRuleThisReads(ast) {
  const reads = new Set();
  const writes = new Set();
  const aliases = new Set();

  // The rule wrapper is `((async) function(...) { ... });` — walk its body directly.
  const wrapper = ast.body[0]?.expression;
  if (!wrapper?.body) return [];

  function isThisTarget(obj, atRuleThis) {
    return (atRuleThis && obj.type === 'ThisExpression') ||
      (obj.type === 'Identifier' && aliases.has(obj.name));
  }

  function walk(node, atRuleThis) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child, atRuleThis);
      return;
    }

    switch (node.type) {
      case 'FunctionDeclaration':
      case 'FunctionExpression':
        walk(node.params, false);
        walk(node.body, false);
        return;
      case 'ArrowFunctionExpression':
        walk(node.params, atRuleThis);
        walk(node.body, atRuleThis);
        return;
      case 'VariableDeclarator':
        if (atRuleThis && node.id.type === 'Identifier' && node.init?.type === 'ThisExpression') {
          aliases.add(node.id.name);
        }
        walk(node.init, atRuleThis);
        return;
      case 'AssignmentExpression':
        if (atRuleThis && node.left.type === 'Identifier' && node.right?.type === 'ThisExpression') {
          aliases.add(node.left.name);
        }
        if (node.left.type === 'MemberExpression' && !node.left.computed &&
            node.left.property.type === 'Identifier' && isThisTarget(node.left.object, atRuleThis)) {
          const prop = node.left.property.name;
          if (node.operator === '=') writes.add(prop);
          else {
            reads.add(prop);
            writes.add(prop);
          }
          walk(node.right, atRuleThis);
          return;
        }
        walk(node.left, atRuleThis);
        walk(node.right, atRuleThis);
        return;
      case 'UpdateExpression':
        if (node.argument.type === 'MemberExpression' && !node.argument.computed &&
            node.argument.property.type === 'Identifier' &&
            isThisTarget(node.argument.object, atRuleThis)) {
          reads.add(node.argument.property.name);
          writes.add(node.argument.property.name);
          return;
        }
        walk(node.argument, atRuleThis);
        return;
      case 'UnaryExpression':
        if (node.operator === 'delete' && node.argument.type === 'MemberExpression' &&
            !node.argument.computed && node.argument.property.type === 'Identifier' &&
            isThisTarget(node.argument.object, atRuleThis)) {
          writes.add(node.argument.property.name);
          return;
        }
        walk(node.argument, atRuleThis);
        return;
      case 'MemberExpression':
        if (!node.computed && node.property.type === 'Identifier' &&
            isThisTarget(node.object, atRuleThis)) {
          reads.add(node.property.name);
          return;
        }
        walk(node.object, atRuleThis);
        if (node.computed) walk(node.property, atRuleThis);
        return;
      default:
        for (const [key, value] of Object.entries(node)) {
          if (key === 'type' || key === 'start' || key === 'end') continue;
          if (value && typeof value === 'object') walk(value, atRuleThis);
        }
    }
  }

  walk(wrapper.body, true);
  return {
    reads: [...reads].filter(prop => !OBJECT_PROTO_PROPS.has(prop)),
    writes: [...writes],
  };
}

function walkJsFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walkJsFiles(full, out);
    else if (full.endsWith('.js')) out.push(full);
  }
  return out;
}

function isPviRef(node) {
  if (!node) return false;
  if (node.type === 'Identifier' && node.name === 'PVI') return true;
  if (node.type === 'MemberExpression' && !node.computed &&
      node.property.type === 'Identifier' && node.property.name === 'pvi') {
    return (node.object.type === 'Identifier' && node.object.name === 'BAIM') ||
      (node.object.type === 'MemberExpression' && node.object.property?.name === 'BAIM');
  }
  return false;
}

function propKeyName(prop) {
  if (prop.computed) return null;
  if (prop.key?.type === 'Identifier') return prop.key.name;
  if (prop.key?.type === 'Literal' && typeof prop.key.value === 'string') return prop.key.value;
  return null;
}

function collectDeclaredPviMembers(acorn) {
  const members = new Set();
  const contentDir = join(SRC_DIR, 'content');
  for (const file of walkJsFiles(contentDir)) {
    const ast = acorn.parse(readFileSync(file, 'utf8'), {
      ecmaVersion: 'latest',
      sourceType: 'script',
    });

    function addObjectKeys(objExpr) {
      if (objExpr?.type !== 'ObjectExpression') return;
      for (const prop of objExpr.properties) {
        const name = propKeyName(prop);
        if (name) members.add(name);
      }
    }

    function walk(node, inPviMethod) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const child of node) walk(child, inPviMethod);
        return;
      }

      // Object.assign(BAIM.pvi, { ... }) / Object.assign(PVI, { ... })
      if (node.type === 'CallExpression' &&
          node.callee.type === 'MemberExpression' &&
          node.callee.object.type === 'Identifier' && node.callee.object.name === 'Object' &&
          node.callee.property.type === 'Identifier' && node.callee.property.name === 'assign' &&
          node.arguments.length >= 2 && isPviRef(node.arguments[0])) {
        for (const arg of node.arguments.slice(1)) {
          addObjectKeys(arg);
          walk(arg, true);
        }
        return;
      }

      // BAIM.pvi = { ... } / PVI = { ... } / BAIM.pvi.X = ... / PVI.X = ...
      if (node.type === 'AssignmentExpression') {
        if (isPviRef(node.left)) {
          addObjectKeys(node.right);
          walk(node.right, true);
          return;
        }
        if (node.left.type === 'MemberExpression' && !node.left.computed &&
            node.left.property.type === 'Identifier') {
          if (isPviRef(node.left.object) || (inPviMethod && node.left.object.type === 'ThisExpression')) {
            members.add(node.left.property.name);
          }
        }
      }

      // var/const PVI = { ... }
      if (node.type === 'VariableDeclarator' && isPviRef(node.id) &&
          node.init?.type === 'ObjectExpression') {
        addObjectKeys(node.init);
        walk(node.init, true);
        return;
      }

      for (const [key, value] of Object.entries(node)) {
        if (key === 'type' || key === 'start' || key === 'end') continue;
        if (value && typeof value === 'object') walk(value, inPviMethod);
      }
    }

    walk(ast, false);
  }
  return members;
}

function findStaleExceptions(exceptionMap, usedKeys) {
  const stale = [];
  for (const [site, names] of exceptionMap.entries()) {
    for (const name of names) {
      if (!usedKeys.has(`${site}:${name}`)) {
        stale.push(`${site} -> ${name}`);
      }
    }
  }
  return stale;
}

describe('T-U5: sieve compatibility contract (SPEC §2.5)', () => {
  test('T-U5(b): every free identifier read-but-never-assigned in bundled sieve.json is a standard global or in SPEC §2.5 table 3 (and named exceptions fail if stale)', () => {
    const acorn = loadAcorn();
    const sieve = JSON.parse(readFileSync(join(SRC_DIR, 'data/sieve.json'), 'utf8'));
    const unexpected = [];
    const usedExceptions = new Set();

    for (const [ruleName, rule] of Object.entries(sieve)) {
      if (!rule || typeof rule !== 'object') continue;
      for (const field of ['res', 'to', 'url']) {
        const code = rule[field];
        if (typeof code !== 'string' || !code.startsWith(':')) continue;
        const ast = parseRuleCode(acorn, field, code);
        const free = analyzeFreeIdentifiers(ast);
        const site = `${ruleName}:${field}`;
        const knownBugs = KNOWN_UPSTREAM_BUGS.get(site);
        for (const name of free) {
          if (STANDARD_GLOBALS.has(name) || SPEC_TABLE_3_GLOBALS.has(name)) {
            continue;
          }
          if (knownBugs?.has(name)) {
            usedExceptions.add(`${site}:${name}`);
            continue;
          }
          unexpected.push(`${ruleName}.${field}: ${name}`);
        }
      }
    }

    assert.deepEqual(
      unexpected,
      [],
      `Bundled sieve rules read unlisted free global(s):\n${unexpected.join('\n')}`,
    );

    const stale = findStaleExceptions(KNOWN_UPSTREAM_BUGS, usedExceptions);
    assert.deepEqual(
      stale,
      [],
      `Stale T-U5(b) exception(s) — remove fixed entry from KNOWN_UPSTREAM_BUGS:\n${stale.join('\n')}`,
    );
  });

  test('T-U5(a): every this.X/that.X read-but-not-assigned in bundled sieve.json is a declared BAIM.pvi member (and named exceptions fail if stale)', t => {
    if (!existsSync(join(SRC_DIR, 'content/core/state.js'))) {
      t.todo('M1-A: content/core/state.js not landed yet');
      return;
    }
    const acorn = loadAcorn();
    const declared = collectDeclaredPviMembers(acorn);
    assert(declared.size > 0, 'Expected declared BAIM.pvi members under src/content/.');

    const sieve = JSON.parse(readFileSync(join(SRC_DIR, 'data/sieve.json'), 'utf8'));
    const allWrites = new Set();
    const readSites = [];
    for (const [ruleName, rule] of Object.entries(sieve)) {
      if (!rule || typeof rule !== 'object') continue;
      for (const field of ['res', 'to', 'url']) {
        const code = rule[field];
        if (typeof code !== 'string' || !code.startsWith(':')) continue;
        const ast = parseRuleCode(acorn, field, code);
        const { reads, writes } = analyzeRuleThisReads(ast);
        for (const prop of writes) allWrites.add(prop);
        for (const prop of reads) readSites.push({ ruleName, field, prop });
      }
    }

    const missing = [];
    const usedThisExceptions = new Set();
    for (const { ruleName, field, prop } of readSites) {
      if (allWrites.has(prop) || declared.has(prop)) continue;
      const site = `${ruleName}:${field}`;
      const known = KNOWN_UPSTREAM_THIS_BUGS.get(site);
      if (known?.has(prop)) {
        usedThisExceptions.add(`${site}:${prop}`);
        continue;
      }
      missing.push(`${ruleName}.${field}: this.${prop}`);
    }

    assert.deepEqual(
      missing,
      [],
      `Bundled sieve rules read undeclared BAIM.pvi member(s):\n${missing.join('\n')}`,
    );

    const stale = findStaleExceptions(KNOWN_UPSTREAM_THIS_BUGS, usedThisExceptions);
    assert.deepEqual(
      stale,
      [],
      `Stale T-U5(a) exception(s) — remove fixed entry from KNOWN_UPSTREAM_THIS_BUGS:\n${stale.join('\n')}`,
    );
  });

  test('T-U5 stale-exception detector reports unused entries so exception lists can only shrink', () => {
    const sample = new Map([
      ['Photo.Sibnet.ru:res', new Set(['imgNum', 'alreadyFixed'])],
    ]);
    assert.deepEqual(
      findStaleExceptions(sample, new Set(['Photo.Sibnet.ru:res:imgNum'])),
      ['Photo.Sibnet.ru:res -> alreadyFixed'],
    );
    assert.deepEqual(
      findStaleExceptions(sample, new Set(['Photo.Sibnet.ru:res:imgNum', 'Photo.Sibnet.ru:res:alreadyFixed'])),
      [],
    );
  });
});
