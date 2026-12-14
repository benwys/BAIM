import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import vm from 'node:vm';
import { SRC_DIR } from './helpers/load-shared.mjs';

let cachedAcorn;
function getAcorn() {
  if (!cachedAcorn) {
    const ctx = vm.createContext({});
    const acornPath = join(SRC_DIR, 'lib/acorn.js');
    vm.runInContext(readFileSync(acornPath, 'utf8'), ctx, { filename: acornPath });
    assert(ctx.acorn?.parse, 'Vendored acorn.js must expose acorn.parse.');
    cachedAcorn = ctx.acorn;
  }
  return cachedAcorn;
}

let cachedTransform;
async function getTransformModule() {
  if (!cachedTransform) {
    globalThis.acorn = getAcorn();
    cachedTransform = await import('../../src/background/async_transform.js');
  }
  return cachedTransform;
}

function parseAsyncBody(code) {
  return getAcorn().parse(code, {
    ecmaVersion: 'latest',
    sourceType: 'script',
    allowAwaitOutsideFunction: true,
    allowReturnOutsideFunction: true,
  });
}

function createAsyncRequestHarness(mockBehavior) {
  const shimSource = readFileSync(join(SRC_DIR, 'content/async_request.js'), 'utf8');
  const calls = [];

  class MockNativeXHR {
    constructor() {
      this._headers = {};
      this._responseHeaders = {};
      this._listeners = new Map();
      this._aborted = false;
      this._overrideMime = null;
      this.readyState = 0;
      this.status = 0;
      this.statusText = '';
      this.response = '';
      this.responseText = '';
      this.responseXML = null;
      this.responseType = '';
      this.responseURL = '';
      this.withCredentials = false;
      this.timeout = 0;
      this.onload = null;
      this.onerror = null;
      this.onloadend = null;
      this.onreadystatechange = null;
      calls.push(this);
    }
    open(method, url, asyncFlag) {
      this._openArgs = { method, url, asyncFlag };
      this.readyState = 1;
      this.responseURL = String(url);
    }
    setRequestHeader(name, value) {
      this._headers[name] = value;
    }
    overrideMimeType(mime) {
      this._overrideMime = mime;
    }
    getResponseHeader(name) {
      const target = String(name).toLowerCase();
      for (const [k, v] of Object.entries(this._responseHeaders)) {
        if (k.toLowerCase() === target) return v;
      }
      return null;
    }
    getAllResponseHeaders() {
      return Object.entries(this._responseHeaders).map(([k, v]) => `${k}: ${v}\r\n`).join('');
    }
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn);
    }
    _emit(type, evt = { type }) {
      const prop = this[`on${type}`];
      if (typeof prop === 'function') prop.call(this, evt);
      for (const fn of this._listeners.get(type) || []) fn.call(this, evt);
    }
    abort() {
      this._aborted = true;
      this._emit('abort', { type: 'abort' });
      this._emit('loadend', { type: 'loadend' });
    }
    send(body) {
      this._sentBody = body;
      queueMicrotask(() => {
        if (this._aborted) return;
        mockBehavior(this);
      });
    }
  }

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    DOMException,
    queueMicrotask,
  };
  sandbox.window = { XMLHttpRequest: MockNativeXHR };
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);

  const runRule = async bodyCode => {
    const wrapped = `(async () => {\n${shimSource}\n${bodyCode}\n})()`;
    return vm.runInContext(wrapped, ctx, { filename: 'async-request-test.js' });
  };

  return { runRule, calls, sandbox };
}

describe('T-U10: async_transform and async_request (SPEC §6, D31)', () => {
  test('rewrites basic sync XHR send, enclosing functions, callers, and .map/.forEach while skipping Port.send', async () => {
    const { transformToAsync } = await getTransformModule();
    const input = `
function fetchItem(u) {
  const x = new XMLHttpRequest();
  x.open('GET', u, false);
  x.send();
  return x.responseText;
}
Port.send({ cmd: 'open', url: 'https://example.test/' });
const items = ['a', 'b'].map(id => fetchItem('https://example.test/' + id));
return items;
`;
    const out = transformToAsync(input);
    parseAsyncBody(out);
    assert.match(out, /async\s+function\s+fetchItem/);
    assert.match(out, /await\s+x\.send\(/);
    assert.match(out, /mapAsync/);
    assert.doesNotMatch(out, /await\s+Port\.send/);
  });

  test('D31: handles object method shorthand and precedence around await x.send()', async t => {
    const { transformToAsync } = await getTransformModule();
    const shorthand = `
const api = {
  load(u) {
    const x = new XMLHttpRequest();
    x.open('GET', u, false);
    x.send();
    return x.responseText;
  },
};
return api.load('https://example.test/');
`;
    const outShorthand = transformToAsync(shorthand);
    parseAsyncBody(outShorthand);

    const precedence = `
const x = new XMLHttpRequest();
x.open('GET', 'https://example.test/', false);
const r = x.send() || 'ok';
return r;
`;
    const outPrec = transformToAsync(precedence);
    parseAsyncBody(outPrec);
    assert.match(outPrec, /\(await\s+x\.send\(/);
  });

  // F152: a transformed rule can parse but call the preceding expression or
  // accidentally make send conditional. Exercise both branches through the shim.
  for (const [label, statements, expected] of [
    ['open then send', "x.send('direct')", ['direct', 'direct', 'direct']],
    ['conditional assignment then send', `
      if (param) data.params = param
      x.send(JSON.stringify(data))`, ['{}', '{"params":"hd"}', '{}']],
    ['unbraced if/else', `
      if (param) x.send(param)
      else x.send('default')`, ['default', 'hd', 'default']],
  ]) {
    test(`F152: preserve semicolon-free XHR statements for ${label}`, async () => {
      const { transformToAsync } = await getTransformModule();
      const sent = [];
      const { runRule } = createAsyncRequestHarness(xhr => {
        sent.push(xhr._sentBody);
        xhr.readyState = 4;
        xhr.status = 200;
        xhr.responseText = 'response-' + sent.length;
        xhr._emit('load');
        xhr._emit('loadend');
      });
      const transformed = transformToAsync(`
        const responses = []
        for (const param of ['', 'hd', '']) {
          const data = {}
          const x = new XMLHttpRequest()
          x.open('POST', 'https://player.test/', false)
          ${statements}
          responses.push(x.responseText)
        }
        return responses
      `);
      const responses = await runRule(transformed);
      assert.deepEqual(sent, expected);
      assert.deepEqual([...responses], ['response-1', 'response-2', 'response-3']);
    });
  }

  test('D31: sync-XHR trigger detects parenthesized .open() URLs and 0/!1 flags (APNews, Discogs_2, FACEBOOK_vid, ImageBam)', async t => {
    const { transformToAsync, needsAsyncTransform } = await getTransformModule();
    const sieve = JSON.parse(readFileSync(join(SRC_DIR, 'data/sieve.json'), 'utf8'));

    for (const ruleName of ['APNews', 'Discogs_2', 'FACEBOOK_vid', 'ImageBam']) {
      const rule = sieve[ruleName];
      assert(rule?.res?.startsWith(':'), `Expected bundled JS res rule ${ruleName}.`);
      const body = rule.res.slice(1);
      const transformed = transformToAsync(body);
      parseAsyncBody(transformed);
      assert.match(transformed, /await\s+\w+\.send\(/,
        `D31: ${ruleName} sync XHR send() must be rewritten to await send().`);
    }

    assert.equal(typeof needsAsyncTransform, 'function',
      'D31: async_transform.js must export needsAsyncTransform Acorn trigger.');

    assert.equal(needsAsyncTransform(`const x = new XMLHttpRequest(); x.open('GET', 'https://a.test/' + fn(), false); x.send();`), true);
    assert.equal(needsAsyncTransform(`const x = new XMLHttpRequest(); x.open('GET', u, 0); x.send();`), true);
    assert.equal(needsAsyncTransform(`const x = new XMLHttpRequest(); x.open('GET', u, !1); x.send();`), true);
    assert.equal(needsAsyncTransform(`const x = new XMLHttpRequest(); x.open('GET', u, true); x.send();`), false);
    for (const ruleName of ['APNews', 'Discogs_2', 'FACEBOOK_vid', 'ImageBam']) {
      assert.equal(needsAsyncTransform(sieve[ruleName].res.slice(1)), true,
        `D31: Acorn trigger must detect sync XHR in ${ruleName}.`);
    }
  });

  test('D31: async_request defines non-enumerable mapAsync/forEachAsync without polluting host Array.prototype', async t => {
    const { runRule } = createAsyncRequestHarness(xhr => {
      xhr.readyState = 4;
      xhr.status = 200;
      xhr._emit('load');
      xhr._emit('loadend');
    });

    const result = await runRule(`
      const forInKeys = [];
      for (const k in []) forInKeys.push(k);
      const mapped = await [1, 2, 3].mapAsync(async n => n * 10);
      const visited = [];
      await [4, 5].forEachAsync(async n => { visited.push(n); });
      return {
        forInKeys,
        protoKeys: Object.keys(Array.prototype),
        mapped,
        visited,
      };
    `);

    // Host Array.prototype must never be touched.
    assert.equal(Object.hasOwn(Array.prototype, 'mapAsync'), false);
    assert.equal(Object.hasOwn(Array.prototype, 'forEachAsync'), false);

    assert.deepEqual([...result.mapped], [10, 20, 30]);
    assert.deepEqual([...result.visited], [4, 5]);
    assert.equal(result.forInKeys.includes('mapAsync'), false, 'mapAsync must be non-enumerable.');
    assert.equal(result.forInKeys.includes('forEachAsync'), false, 'forEachAsync must be non-enumerable.');
    assert.equal(result.protoKeys.includes('mapAsync'), false);
    assert.equal(result.protoKeys.includes('forEachAsync'), false);
  });

  test('D31: async_request rethrows network errors when no onerror is set, and runs onerror when set', async t => {
    const failHarness = createAsyncRequestHarness(xhr => {
      xhr.readyState = 4;
      xhr.status = 0;
      xhr._emit('error', { type: 'error' });
      xhr._emit('loadend', { type: 'loadend' });
    });

    const outcome = await failHarness.runRule(`
      let threwWithoutHandler = false;
      try {
        const x1 = new XMLHttpRequest();
        x1.open('GET', 'https://fail.test/', false);
        await x1.send();
      } catch (e) {
        threwWithoutHandler = true;
      }

      let handlerCalled = false;
      let threwWithHandler = false;
      try {
        const x2 = new XMLHttpRequest();
        x2.open('GET', 'https://fail.test/', false);
        x2.onerror = () => { handlerCalled = true; };
        await x2.send();
      } catch (e) {
        threwWithHandler = true;
      }
      return { threwWithoutHandler, handlerCalled, threwWithHandler };
    `);

    assert.equal(outcome.handlerCalled, true, 'Attached onerror handler must be invoked on error.');
    assert.equal(outcome.threwWithoutHandler, true, 'send() must reject/throw on network error when no onerror is set.');
    assert.equal(outcome.threwWithHandler, false, 'send() must not reject when onerror handled the error.');
  });

  test('D31: async_request exposes full XHR shim (responseType setter, responseURL, headers, onreadystatechange, addEventListener, overrideMimeType, abort)', async t => {
    const { runRule, calls } = createAsyncRequestHarness(xhr => {
      xhr.responseURL = 'https://cdn.example.test/final.json';
      xhr._responseHeaders = { 'Content-Type': 'application/json', 'X-Test': '42' };
      xhr.readyState = 2;
      xhr._emit('readystatechange');
      xhr.readyState = 4;
      xhr.status = 200;
      xhr.statusText = 'OK';
      xhr.response = { ok: true };
      xhr.responseText = '{"ok":true}';
      xhr._emit('readystatechange');
      xhr._emit('load');
      xhr._emit('loadend');
    });

    const probe = await runRule(`
      const x = new XMLHttpRequest();
      const missing = [];
      for (const method of ['getResponseHeader', 'getAllResponseHeaders', 'addEventListener', 'overrideMimeType', 'abort']) {
        if (typeof x[method] !== 'function') missing.push(method);
      }
      if (missing.length) return { missing };

      let readyStates = [];
      let listenerFired = false;
      x.open('GET', 'https://start.example.test/', false);
      x.responseType = 'json';
      x.overrideMimeType('application/json');
      x.onreadystatechange = () => { readyStates.push(x.readyState); };
      x.addEventListener('load', () => { listenerFired = true; });
      await x.send();

      const xAbort = new XMLHttpRequest();
      xAbort.open('GET', 'https://abort.example.test/', false);
      let aborted = false;
      xAbort.addEventListener('abort', () => { aborted = true; });
      const p = xAbort.send();
      xAbort.abort();
      await p.catch(() => {});

      return {
        missing: [],
        responseType: x.responseType,
        responseURL: x.responseURL,
        contentType: x.getResponseHeader('content-type'),
        allHeaders: x.getAllResponseHeaders(),
        readyStates,
        listenerFired,
        aborted,
      };
    `);

    assert.deepEqual([...probe.missing], [],
      `D31: async_request missing XHR methods: ${JSON.stringify(probe.missing)}`);

    assert.equal(calls[0]._openArgs.asyncFlag, true, 'Shim must force underlying XHR async=true.');
    assert.equal(probe.responseType, 'json');
    assert.equal(probe.responseURL, 'https://cdn.example.test/final.json');
    assert.equal(probe.contentType, 'application/json');
    assert.match(probe.allHeaders, /X-Test:\s*42/);
    assert(probe.readyStates.includes(4), `Expected readyState 4 in onreadystatechange, got ${JSON.stringify(probe.readyStates)}`);
    assert.equal(probe.listenerFired, true);
    assert.equal(probe.aborted, true);
  });
});
