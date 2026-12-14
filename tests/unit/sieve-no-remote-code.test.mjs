import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import vm from 'node:vm';
import { findDynamicEvalFindings } from '../../scripts/build-sieve.mjs';
import { SRC_DIR, toHost } from './helpers/load-shared.mjs';

const sieve = JSON.parse(readFileSync(join(SRC_DIR, 'data', 'sieve.json'), 'utf8'));

let cachedYoutubeBodies;
async function getYoutubeCompiledBodies() {
  if (cachedYoutubeBodies) return cachedYoutubeBodies;

  const prevAcorn = globalThis.acorn;
  const prevBrowser = globalThis.browser;
  const prevFetch = globalThis.fetch;

  try {
    if (!globalThis.acorn?.parse) {
      const acornCtx = vm.createContext({});
      const acornPath = join(SRC_DIR, 'lib', 'acorn.js');
      vm.runInContext(readFileSync(acornPath, 'utf8'), acornCtx, { filename: acornPath });
      assert(acornCtx.acorn?.parse, 'Vendored acorn.js must expose acorn.parse');
      globalThis.acorn = acornCtx.acorn;
    }

    globalThis.browser = {
      storage: { local: { get: async () => ({}) } },
      runtime: { getURL: relPath => `mock-ext://${relPath}` },
    };
    globalThis.fetch = async (url) => {
      const prefix = 'mock-ext://';
      if (typeof url === 'string' && url.startsWith(prefix)) {
        const text = readFileSync(join(SRC_DIR, url.slice(prefix.length)), 'utf8');
        return { ok: true, text: async () => text };
      }
      throw new Error(`Unexpected fetch(${url}) during loadTransform`);
    };

    const { compileSieve } = await import('../../src/background/sieve.mjs');
    const { loadTransform } = await import('../../src/background/transform.mjs');
    const { rules, resolvers } = compileSieve(sieve);
    const ytIndex = rules.findIndex(r => r.name === 'YOUTUBE');
    assert(ytIndex >= 0, 'compileSieve must include enabled YOUTUBE rule');
    const syncBody = resolvers[ytIndex];
    assert.equal(typeof syncBody, 'string', 'Compiled YOUTUBE resolver must be JS source');

    const transform = await loadTransform();
    const { code: asyncBody } = transform(syncBody);
    assert.notEqual(asyncBody, syncBody, 'loadTransform must transform YOUTUBE.res for asyncRules=true');
    assert(asyncBody.includes('await'), 'Transformed YOUTUBE.res must contain await expressions');

    cachedYoutubeBodies = { syncBody, asyncBody };
    return cachedYoutubeBodies;
  } finally {
    globalThis.acorn = prevAcorn;
    globalThis.browser = prevBrowser;
    globalThis.fetch = prevFetch;
  }
}

async function runYoutubeResMock({
  onPlayerRequest,
  asyncRules = false,
  watchHtml = '{"STS":19999,"VISITOR_DATA":"Cgt2aXNpdG9y"}',
}) {
  const { syncBody, asyncBody } = await getYoutubeCompiledBodies();

  const requests = [];
  const fetches = [];

  const handleRequest = (xhr, body) => {
    const parsedBody = typeof body === 'string' && body.startsWith('{') ? JSON.parse(body) : null;
    const clientName = parsedBody?.context?.client?.clientName || null;
    const clientScreen = parsedBody?.context?.client?.clientScreen || null;
    requests.push({ method: xhr._method, url: xhr._url, clientName, clientScreen });
    if (xhr._url.includes('/youtubei/v1/%70%6C%61%79%65%72')) {
      const resp = onPlayerRequest({ clientName, clientScreen, body: parsedBody, requests });
      xhr.status = 200;
      xhr.responseText = JSON.stringify(resp);
    } else {
      xhr.status = 404;
      xhr.responseText = '';
    }
  };

  class MockSyncXHR {
    open(method, url) {
      this._method = method;
      this._url = url;
      this._headers = {};
    }
    setRequestHeader(name, value) {
      this._headers[name] = value;
    }
    send(body) {
      handleRequest(this, body);
    }
  }

  class MockNativeAsyncXHR {
    constructor() {
      this._headers = {};
      this._listeners = new Map();
      this._aborted = false;
      this.readyState = 0;
      this.status = 0;
      this.statusText = '';
      this.response = '';
      this.responseText = '';
      this.responseURL = '';
      this.onload = null;
      this.onerror = null;
      this.onloadend = null;
      this.onreadystatechange = null;
    }
    open(method, url, asyncFlag) {
      assert.equal(asyncFlag, true, 'async_request.js shim must open native XHR asynchronously');
      this._method = method;
      this._url = url;
      this._aborted = false;
      this.readyState = 1;
      this.responseURL = String(url);
    }
    setRequestHeader(name, value) {
      this._headers[name] = value;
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
      queueMicrotask(() => {
        if (this._aborted) return;
        handleRequest(this, body);
        this.response = this.responseText;
        this.readyState = 4;
        this._emit('readystatechange', { type: 'readystatechange' });
        this._emit('load', { type: 'load' });
        this._emit('loadend', { type: 'loadend' });
      });
    }
  }

  const dollar = ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'dQw4w9WgXcQ', '', '', ''];
  dollar._ = watchHtml;

  const ctxObj = {
    TRG: {},
    DIV: { querySelector: () => null },
  };
  const sandbox = {
    $: dollar,
    XMLHttpRequest: asyncRules ? MockNativeAsyncXHR : MockSyncXHR,
    window: asyncRules ? { XMLHttpRequest: MockNativeAsyncXHR } : {},
    DOMException,
    queueMicrotask,
    fetch: (url) => {
      fetches.push(url);
      throw new Error(`Unexpected fetch(${url})`);
    },
    URLSearchParams,
    setTimeout: () => {},
    console,
    __ctx: ctxObj,
  };

  const wrapped = asyncRules
    ? `(async function() {\n${asyncBody}\n}).call(__ctx)`
    : `(function() {\n${syncBody}\n}).call(__ctx)`;
  const rawResult = await vm.runInNewContext(wrapped, sandbox, {
    filename: asyncRules ? 'YOUTUBE.res.async' : 'YOUTUBE.res',
  });
  return { result: toHost(rawResult), extData: toHost(ctxObj.TRG.IMGS_ext_data), requests, fetches };
}

async function runYoutubeParityCase(opts) {
  const syncOut = await runYoutubeResMock({ ...opts, asyncRules: false });
  const asyncOut = await runYoutubeResMock({ ...opts, asyncRules: true });
  assert.deepEqual(asyncOut.fetches, syncOut.fetches, 'asyncRules=true must match sync fetches');
  assert.deepEqual(asyncOut.requests, syncOut.requests, 'asyncRules=true must issue identical requests as asyncRules=false');
  assert.deepEqual(asyncOut.result, syncOut.result, 'asyncRules=true must return identical result as asyncRules=false');
  assert.deepEqual(asyncOut.extData, syncOut.extData, 'asyncRules=true must produce identical extData as asyncRules=false');
  return syncOut;
}

const VALID_WEB_OK = {
  playabilityStatus: { status: 'OK' },
  microformat: {
    playerMicroformatRenderer: {
      title: { simpleText: 'Protected Demo' },
      publishDate: '2026-01-01',
      thumbnail: { thumbnails: [{ url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg' }] },
    },
  },
  videoDetails: {
    videoId: 'dQw4w9WgXcQ',
    title: 'Protected Demo',
    lengthSeconds: '65',
    channelId: 'UC123',
    author: 'Demo Channel',
    viewCount: '1234',
    shortDescription: 'Video description',
    averageRating: '5',
  },
};

const FORBIDDEN_THIRD_PARTY_HOSTS = [
  'returnyoutubedislikeapi.com',
  'api.vxtwitter.com',
  'api.fxtwitter.com',
  'cdn-icons-png.flaticon.com',
];

describe('F145/F148: bundled sieve has no remote code execution or third-party telemetry', () => {
  test('findDynamicEvalFindings reports zero findings on src/data/sieve.json', () => {
    const findings = findDynamicEvalFindings(sieve);
    assert.deepEqual(
      findings,
      [],
      `Expected 0 dynamic-eval findings in src/data/sieve.json, got ${JSON.stringify(findings)}`,
    );
  });

  test('findDynamicEvalFindings catches forbidden dynamic code evaluation constructs', () => {
    const synthetic = {
      BadEval: { res: ':\nreturn eval(data);' },
      BadFunction: { res: ':\nreturn new Function("a", body)(1);' },
      BadConstructor: { res: ':\nreturn ({}).constructor.constructor("return 1")();' },
      BadImport: { res: ':\nreturn import(url);' },
      BadImportScripts: { res: ':\nimportScripts("https://example.com/a.js");' },
      BadSetTimeoutString: { res: ':\nsetTimeout("alert(1)", 0);' },
      BadDocumentWrite: { res: ':\ndocument.write("<script>");' },
      GoodRule: { res: ':\nreturn JSON.parse($._).url;' },
    };
    const findings = findDynamicEvalFindings(synthetic);
    const flaggedRules = new Set(findings.map(f => f.rule));
    for (const bad of [
      'BadEval',
      'BadFunction',
      'BadConstructor',
      'BadImport',
      'BadImportScripts',
      'BadSetTimeoutString',
      'BadDocumentWrite',
    ]) {
      assert(flaggedRules.has(bad), `Expected findDynamicEvalFindings to flag ${bad}`);
    }
    assert(!flaggedRules.has('GoodRule'), 'Expected GoodRule not to be flagged');
  });

  test('no shipped rule contains forbidden third-party API hosts', () => {
    const hits = [];
    for (const [name, rule] of Object.entries(sieve)) {
      if (!rule || typeof rule !== 'object' || Array.isArray(rule)) continue;
      for (const [field, value] of Object.entries(rule)) {
        if (typeof value !== 'string') continue;
        const lower = value.toLowerCase();
        for (const host of FORBIDDEN_THIRD_PARTY_HOSTS) {
          if (lower.includes(host)) {
            hits.push(`${name}.${field}: ${host}`);
          }
        }
      }
    }
    assert.deepEqual(
      hits,
      [],
      `Shipped sieve must not contain forbidden third-party hosts, found: ${hits.join(', ')}`,
    );
  });

  test('X.COM disables third-party vxtwitter/fxtwitter fallback defaults while matching explicit links', () => {
    const xRule = sieve['X.COM'];
    assert(xRule && typeof xRule.res === 'string', 'X.COM rule must be present');
    assert.match(
      xRule.res,
      /\buse_vxtwitter_api_fallback:\s*false\b/,
      'X.COM must set use_vxtwitter_api_fallback: false by default',
    );
    assert.match(
      xRule.res,
      /\buse_fxtwitter_api_fallback:\s*false\b/,
      'X.COM must set use_fxtwitter_api_fallback: false by default',
    );
    const linkRe = new RegExp(xRule.link);
    assert(linkRe.test('vxtwitter.com/user/status/1234567890'), 'Explicit vxtwitter.com links stay matched');
    assert(linkRe.test('fxtwitter.com/user/status/1234567890'), 'Explicit fxtwitter.com links stay matched');
  });

  test('YOUTUBE does not fetch base.js or returnyoutubedislikeapi.com', () => {
    const ytRule = sieve.YOUTUBE;
    assert(ytRule && typeof ytRule.res === 'string', 'YOUTUBE rule must be present');
    assert(!ytRule.res.includes('base.js'), 'YOUTUBE.res must not fetch base.js');
    assert(!ytRule.res.toLowerCase().includes('returnyoutubedislike'), 'YOUTUBE.res must not call ReturnYouTubeDislike');
  });

  test('F153: YOUTUBE.res retains thumbnail/HLS/embed fallbacks when WEB is OK and ANDROID returns LOGIN_REQUIRED without streamingData (asyncRules=false and true)', async () => {
    // Subcase A: VISIONOS returns HLS manifest
    const withHls = await runYoutubeParityCase({
      onPlayerRequest: ({ clientName }) => {
        if (clientName === 'WEB') return VALID_WEB_OK;
        if (clientName === 'VISIONOS') {
          return {
            playabilityStatus: { status: 'OK' },
            streamingData: { hlsManifestUrl: 'https://manifest.googlevideo.com/api/manifest/hls_variant/demo.m3u8' },
          };
        }
        return {
          playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm your age' },
        };
      },
    });

    assert.equal(withHls.fetches.length, 0);
    assert.deepEqual(withHls.result, { loop: 'imagus://extension' });
    // Confirms video_response used vo.playabilityStatus (retried null, embed, agegate)
    const videoCalls = withHls.requests.filter(r => r.clientName === 'ANDROID' || r.clientName === 'TVHTML5_SIMPLY_EMBEDDED_PLAYER');
    assert.equal(videoCalls.length, 3, `Expected 3 video_response retries, got ${JSON.stringify(videoCalls)}`);
    assert(Array.isArray(withHls.extData) && withHls.extData.length === 3,
      `Expected [thumbnail, hls, embed], got ${JSON.stringify(withHls.extData)}`);
    assert(withHls.extData[0][0].includes('maxresdefault.jpg'));
    assert(withHls.extData[0][1].includes('LOGIN_REQUIRED'));
    assert(withHls.extData[1][1].includes('type="videojs"') && withHls.extData[1][1].includes('demo.m3u8'));
    assert(withHls.extData[2][1].includes('type="iframe"') && withHls.extData[2][1].includes('youtube.com/embed/dQw4w9WgXcQ'));

    // Subcase B: VISIONOS returns no HLS -> still retains thumbnail + embed
    const withoutHls = await runYoutubeParityCase({
      onPlayerRequest: ({ clientName }) => {
        if (clientName === 'WEB') return VALID_WEB_OK;
        if (clientName === 'VISIONOS') return { playabilityStatus: { status: 'LOGIN_REQUIRED' } };
        return { playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in' } };
      },
    });
    assert.deepEqual(withoutHls.result, { loop: 'imagus://extension' });
    assert.equal(withoutHls.extData.length, 2, `Expected [thumbnail, embed], got ${JSON.stringify(withoutHls.extData)}`);
    assert(withoutHls.extData[0][0].includes('maxresdefault.jpg'));
    assert(withoutHls.extData[1][1].includes('type="iframe"'));
  });

  test('F153: YOUTUBE.res handles OK video_response with missing streamingData without throwing (asyncRules=false and true)', async () => {
    const missingStreaming = await runYoutubeParityCase({
      onPlayerRequest: ({ clientName }) => {
        if (clientName === 'WEB') return VALID_WEB_OK;
        if (clientName === 'VISIONOS') {
          return {
            playabilityStatus: { status: 'OK' },
            streamingData: { hlsManifestUrl: 'https://manifest.googlevideo.com/api/manifest/hls_variant/live.m3u8' },
          };
        }
        return { playabilityStatus: { status: 'OK' } };
      },
    });

    assert.deepEqual(missingStreaming.result, { loop: 'imagus://extension' });
    assert.equal(missingStreaming.extData.length, 3,
      `Expected [thumbnail, hls, embed], got ${JSON.stringify(missingStreaming.extData)}`);
    assert(missingStreaming.extData[0][0].includes('maxresdefault.jpg'));
    assert(missingStreaming.extData[1][1].includes('live.m3u8'));
    assert(missingStreaming.extData[2][1].includes('type="iframe"'));
  });

  test('YOUTUBE.res resolves direct format.url MP4, HLS, thumbnail, and embed with zero third-party fetches (asyncRules=false and true)', async () => {
    const normal = await runYoutubeParityCase({
      onPlayerRequest: ({ clientName }) => {
        if (clientName === 'WEB') return VALID_WEB_OK;
        if (clientName === 'VISIONOS') {
          return {
            playabilityStatus: { status: 'OK' },
            streamingData: { hlsManifestUrl: 'https://manifest.googlevideo.com/api/manifest/hls_variant/ok.m3u8' },
          };
        }
        return {
          playabilityStatus: { status: 'OK' },
          streamingData: {
            formats: [{ itag: 18, url: 'https://example.googlevideo.com/videoplayback?itag=18', width: 640, height: 360 }],
          },
        };
      },
    });

    assert.equal(normal.fetches.length, 0);
    assert.deepEqual(normal.result, { loop: 'imagus://extension' });
    assert.equal(normal.extData.length, 4, `Expected [thumbnail, mp4, hls, embed], got ${JSON.stringify(normal.extData)}`);
    assert(normal.extData[0][0].includes('maxresdefault.jpg'));
    assert(Array.isArray(normal.extData[1][0]) && normal.extData[1][0][0].includes('videoplayback?itag=18'));
    assert(normal.extData[2][1].includes('ok.m3u8'));
    assert(normal.extData[3][1].includes('type="iframe"'));
  });
});
