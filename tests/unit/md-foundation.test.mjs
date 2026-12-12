import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { requireShared, SHARED_DIR, SRC_DIR, toHost } from './helpers/load-shared.mjs';

const MD_DIR = join(SRC_DIR, 'mass-download');

const BASE_SANDBOX_KEYS = new Set([
  'URL',
  'URLSearchParams',
  'TextEncoder',
  'TextDecoder',
  'structuredClone',
]);

function loadMdPure() {
  const context = vm.createContext({
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    structuredClone,
  });
  for (const fullPath of [
    join(SHARED_DIR, 'ns.js'),
    join(MD_DIR, 'keys.js'),
    join(MD_DIR, 'filters.js'),
  ]) {
    vm.runInContext(readFileSync(fullPath, 'utf8'), context, { filename: fullPath });
  }
  const extraGlobals = Object.keys(context).filter(
    key => key !== 'BAIM' && !BASE_SANDBOX_KEYS.has(key),
  );
  return {
    BAIM: context.BAIM,
    keys: context.BAIM?.md?.keys,
    filters: context.BAIM?.md?.filters,
    extraGlobals,
  };
}

function requireMdPure(t) {
  const missing = ['keys.js', 'filters.js'].filter(f => !existsSync(join(MD_DIR, f)));
  if (missing.length > 0) {
    t.todo(`W3-D: src/mass-download/${missing.join(', ')} not landed yet`);
    return null;
  }
  return loadMdPure();
}

describe('W3-D: Mass Download pure modules (SPEC §7.3 MD1, MD3)', () => {
  test('keys.js and filters.js load in a pure non-DOM VM with zero leaked globals', t => {
    const loaded = requireMdPure(t);
    if (!loaded) return;

    assert.deepEqual(loaded.extraGlobals, [],
      `Mass Download pure modules leaked globals: ${loaded.extraGlobals.join(', ')}`);
    assert.equal(typeof loaded.keys, 'object');
    assert.equal(typeof loaded.filters, 'object');

    for (const fn of [
      'ensureAbsoluteUrl', 'mediaHashKey', 'fileKey', 'candidateKey',
      'isDirectMediaUrl', 'classifyUrlQuality', 'sameGallery',
    ]) {
      assert.equal(typeof loaded.keys[fn], 'function', `BAIM.md.keys.${fn} must be a function.`);
    }
    for (const fn of [
      'normalizeExt', 'extFromMime', 'extFromUrl', 'mediaKind',
      'isHtmlContent', 'isExcludedExtension', 'hasExcludedKeyword',
      'checkMediaFilter', 'scoreCandidateUrl', 'mergeIntersectingGroups',
      'createCircuitBreaker', 'createDownloadBreather',
    ]) {
      assert.equal(typeof loaded.filters[fn], 'function', `BAIM.md.filters.${fn} must be a function.`);
    }
    assert.equal(typeof loaded.filters.MIME_TO_EXT, 'object');
    assert.equal(typeof loaded.filters.EXT_ALIASES, 'object');
  });

  test('keys.js: ensureAbsoluteUrl, isDirectMediaUrl, fileKey, candidateKey, mediaHashKey, classifyUrlQuality, sameGallery', t => {
    const loaded = requireMdPure(t);
    if (!loaded) return;
    const { keys } = loaded;

    // ensureAbsoluteUrl resolves relative & protocol-relative URLs and rejects unsafe schemes.
    assert.equal(
      keys.ensureAbsoluteUrl('/img/photo.png', 'https://gallery.test/album/1'),
      'https://gallery.test/img/photo.png',
    );
    assert.equal(
      keys.ensureAbsoluteUrl('//cdn.gallery.test/full.webp', 'https://gallery.test/album/1'),
      'https://cdn.gallery.test/full.webp',
    );
    assert.equal(
      keys.ensureAbsoluteUrl('https://cdn.gallery.test/a.jpg', 'https://gallery.test/'),
      'https://cdn.gallery.test/a.jpg',
    );
    assert(!keys.ensureAbsoluteUrl('javascript:alert(1)', 'https://gallery.test/'));
    assert(!keys.ensureAbsoluteUrl('', 'https://gallery.test/'));

    // isDirectMediaUrl identifies media extensions vs HTML pages.
    assert.equal(keys.isDirectMediaUrl('https://cdn.test/photos/123.jpg'), true);
    assert.equal(keys.isDirectMediaUrl('https://cdn.test/photos/123.png?w=1000'), true);
    assert.equal(keys.isDirectMediaUrl('https://cdn.test/clips/movie.webm'), true);
    assert.equal(keys.isDirectMediaUrl('https://cdn.test/clips/movie.mp4'), true);
    assert.equal(keys.isDirectMediaUrl('https://site.test/post/123.html'), false);
    assert.equal(keys.isDirectMediaUrl('https://site.test/post/123'), false);

    // fileKey / candidateKey dedup stability.
    const fk1 = keys.fileKey('https://cdn.test/img/photo_01.jpg');
    const fk2 = keys.fileKey('https://cdn.test/img/photo_01.jpg#section');
    const fkOther = keys.fileKey('https://cdn.test/img/photo_02.jpg');
    assert(typeof fk1 === 'string' && fk1.length > 0);
    assert.equal(fk1, fk2, 'Fragment must not change fileKey.');
    assert.notEqual(fk1, fkOther, 'Distinct files must yield distinct fileKeys.');

    const ck1 = keys.candidateKey('https://cdn.test/img/photo_01.jpg');
    const ck2 = keys.candidateKey('https://cdn.test/img/photo_01.jpg#frag');
    const ckOther = keys.candidateKey('https://cdn.test/img/photo_02.jpg');
    assert(typeof ck1 === 'string' && ck1.length > 0);
    assert.equal(ck1, ck2);
    assert.notEqual(ck1, ckOther);

    // mediaHashKey extracts stable hash/basename keys for media URLs.
    const hashA = keys.mediaHashKey('https://cdn.test/a/0123456789abcdef0123456789abcdef.jpg');
    const hashB = keys.mediaHashKey('https://other.test/b/0123456789abcdef0123456789abcdef.png');
    assert(hashA !== undefined);
    if (hashA) assert.equal(hashA, hashB, 'Identical 32-hex media hashes should produce the same mediaHashKey.');

    // classifyUrlQuality distinguishes high-quality originals from thumbnails/samples.
    assert.equal(keys.classifyUrlQuality('https://cdn.test/original/12345.png'), 'high');
    assert.equal(keys.classifyUrlQuality('https://cdn.test/full/12345.png'), 'high');
    assert.equal(keys.classifyUrlQuality('https://cdn.test/thumb/12345_s.jpg'), 'low');
    assert.equal(keys.classifyUrlQuality('https://cdn.test/samples/sample_12345.jpg'), 'low');

    // MD7: page rewrites preserve the gallery identity, including its numeric ID.
    const first = 'https://site.test/gallery/123/page/1';
    assert.equal(keys.sameGallery(first, 'https://site.test/gallery/123/?page=2'), true);
    assert.equal(keys.sameGallery(first, 'https://site.test/gallery/124/page/2'), false);
    // sameGallery distinguishes same-origin gallery URLs from unrelated origins.
    assert.equal(typeof keys.sameGallery('https://site.test/g/1/a.jpg', 'https://site.test/g/1/b.jpg'), 'boolean');
    assert.equal(keys.sameGallery('https://site-a.test/g/1', 'https://site-b.test/g/2'), false);
  });

  test('filters.js: MIME/ext helpers, HTML rejection, exclusions, and checkMediaFilter (MD3)', t => {
    const loaded = requireMdPure(t);
    if (!loaded) return;
    const { filters } = loaded;

    assert.equal(filters.normalizeExt('.PNG'), 'png');
    assert.equal(filters.normalizeExt('  .JpG  '), 'jpg');
    assert.equal(filters.extFromMime('image/webp'), 'webp');
    assert.equal(filters.extFromMime('image/png; charset=utf-8'), 'png');
    assert.equal(filters.extFromMime('video/webm'), 'webm');
    assert.equal(filters.extFromUrl('https://cdn.test/path/photo.PNG?size=orig#1'), 'png');
    assert.equal(filters.extFromUrl('https://cdn.test/path/noext'), '');

    assert.equal(filters.mediaKind('https://cdn.test/a.png', 'image/png'), 'image');
    assert.equal(filters.mediaKind('https://cdn.test/a.mp4', 'video/mp4'), 'video');
    assert.equal(filters.mediaKind('https://cdn.test/a.webp'), 'image');
    assert.equal(filters.mediaKind('', 'video/webm'), 'video');

    assert.equal(filters.isHtmlContent('', 'text/html'), true);
    assert.equal(filters.isHtmlContent('', 'text/html; charset=UTF-8'), true);
    assert.equal(filters.isHtmlContent('', 'application/xhtml+xml'), true);
    assert.equal(filters.isHtmlContent('https://site.test/page.html', ''), true);
    assert.equal(filters.isHtmlContent('https://cdn.test/a.png', 'image/png'), false);
    assert.equal(filters.isHtmlContent('https://cdn.test/clip.webm', 'video/webm'), false);

    assert.equal(filters.isExcludedExtension('https://cdn.test/logo.svg', '', ['svg', 'ico']), true);
    assert.equal(filters.isExcludedExtension('https://cdn.test/logo', 'image/svg+xml', ['svg', 'ico']), true);
    assert.equal(filters.isExcludedExtension('https://cdn.test/favicon.ICO', '', ['.svg', '.ico']), true);
    assert.equal(filters.isExcludedExtension('https://cdn.test/photo.png', 'image/png', ['svg', 'ico']), false);

    assert.equal(filters.hasExcludedKeyword('https://cdn.test/user-avatar-64.png', ['avatar', 'banner']), true);
    assert.equal(filters.hasExcludedKeyword('https://cdn.test/sunset-photo.png', ['avatar', 'banner']), false);

    const cfg = {
      minImageSize: 45 * 1024,
      minVideoSize: 2 * 1024 * 1024,
      excludedExtensions: ['svg', 'ico'],
      excludedKeywords: ['icon', 'avatar', 'banner'],
      downloadOnUnknown: true,
    };

    const allow = toHost(filters.checkMediaFilter({
      url: 'https://cdn.test/gallery/photo_01.png',
      mime: 'image/png',
      size: 120 * 1024,
    }, cfg));
    assert.equal(allow.ok ?? allow.pass ?? allow.allowed, true,
      `Expected full-size image to pass filter, got ${JSON.stringify(allow)}`);

    const rejectHtml = toHost(filters.checkMediaFilter({
      url: 'https://site.test/page.html',
      mime: 'text/html; charset=utf-8',
      size: 120 * 1024,
    }, cfg));
    assert.equal(Boolean(rejectHtml.ok ?? rejectHtml.pass ?? rejectHtml.allowed), false,
      `Expected HTML to be rejected, got ${JSON.stringify(rejectHtml)}`);

    const rejectExt = toHost(filters.checkMediaFilter({
      url: 'https://cdn.test/vector.svg',
      mime: 'image/svg+xml',
      size: 120 * 1024,
    }, cfg));
    assert.equal(Boolean(rejectExt.ok ?? rejectExt.pass ?? rejectExt.allowed), false,
      `Expected excluded extension .svg to be rejected, got ${JSON.stringify(rejectExt)}`);

    const rejectKw = toHost(filters.checkMediaFilter({
      url: 'https://cdn.test/site-icon-large.png',
      mime: 'image/png',
      size: 120 * 1024,
    }, cfg));
    assert.equal(Boolean(rejectKw.ok ?? rejectKw.pass ?? rejectKw.allowed), false,
      `Expected excluded keyword "icon" to be rejected, got ${JSON.stringify(rejectKw)}`);

    const rejectSmallImg = toHost(filters.checkMediaFilter({
      url: 'https://cdn.test/tiny.png',
      mime: 'image/png',
      size: 1024,
    }, cfg));
    assert.equal(Boolean(rejectSmallImg.ok ?? rejectSmallImg.pass ?? rejectSmallImg.allowed), false,
      `Expected small image below minImageSize to be rejected, got ${JSON.stringify(rejectSmallImg)}`);

    const rejectSmallVid = toHost(filters.checkMediaFilter({
      url: 'https://cdn.test/clip.mp4',
      mime: 'video/mp4',
      size: 200 * 1024,
    }, cfg));
    assert.equal(Boolean(rejectSmallVid.ok ?? rejectSmallVid.pass ?? rejectSmallVid.allowed), false,
      `Expected small video below minVideoSize to be rejected, got ${JSON.stringify(rejectSmallVid)}`);

    const unknownAllowed = toHost(filters.checkMediaFilter({
      url: 'https://cdn.test/unknown-size.png',
      mime: 'image/png',
      size: null,
    }, { ...cfg, downloadOnUnknown: true }));
    assert.equal(Boolean(unknownAllowed.ok ?? unknownAllowed.pass ?? unknownAllowed.allowed), true,
      `Expected unknown size to pass when downloadOnUnknown=true, got ${JSON.stringify(unknownAllowed)}`);

    const unknownRejected = toHost(filters.checkMediaFilter({
      url: 'https://cdn.test/unknown-size.png',
      mime: 'image/png',
      size: null,
    }, { ...cfg, downloadOnUnknown: false }));
    assert.equal(Boolean(unknownRejected.ok ?? unknownRejected.pass ?? unknownRejected.allowed), false,
      `Expected unknown size to be rejected when downloadOnUnknown=false, got ${JSON.stringify(unknownRejected)}`);
  });

  test('filters.js: scoreCandidateUrl, mergeIntersectingGroups, circuit breaker, and breather (MD3)', t => {
    const loaded = requireMdPure(t);
    if (!loaded) return;
    const { filters } = loaded;

    // Direct full-size image scores higher than thumbnail/HTML candidate.
    const high = filters.scoreCandidateUrl('https://cdn.test/originals/photo_1920.png');
    const low = filters.scoreCandidateUrl('https://site.test/thumb/small_icon.html');
    assert.equal(typeof high, 'number');
    assert.equal(typeof low, 'number');
    assert(high > low, `Expected direct original image (${high}) to outscore thumbnail/HTML (${low}).`);

    // Union-Find transitive merge of intersecting candidate groups.
    assert.deepEqual(toHost(filters.mergeIntersectingGroups([])), []);
    const merged = toHost(filters.mergeIntersectingGroups([
      ['https://a.test/1.jpg', 'https://a.test/2.jpg'],
      ['https://a.test/2.jpg', 'https://a.test/3.jpg'],
      ['https://b.test/9.png'],
      ['https://a.test/3.jpg', 'https://a.test/4.jpg'],
    ])).map(g => [...g].sort()).sort((x, y) => x[0].localeCompare(y[0]));
    assert.deepEqual(merged, [
      ['https://a.test/1.jpg', 'https://a.test/2.jpg', 'https://a.test/3.jpg', 'https://a.test/4.jpg'],
      ['https://b.test/9.png'],
    ]);

    // Per-host circuit breaker trips at threshold 8 for flaky.test without blocking healthy.test.
    const cb = filters.createCircuitBreaker();
    assert.equal(cb.isOpen('flaky.test'), false);
    for (let i = 0; i < 7; i++) {
      cb.recordFailure('flaky.test');
      assert.equal(cb.isOpen('flaky.test'), false, `Should stay closed after ${i + 1} failures.`);
    }
    cb.recordFailure('flaky.test');
    assert.equal(cb.isOpen('flaky.test'), true, 'Circuit breaker must trip at 8 consecutive failures.');
    assert.equal(cb.isOpen('healthy.test'), false, 'Circuit breaker must stay closed for other hosts.');
    cb.reset('flaky.test');
    assert.equal(cb.isOpen('flaky.test'), false, 'Circuit breaker reset must re-open host.');

    // F-17 download breather throttles concurrency to 1 after 3 failures and resets cleanly.
    const breather = filters.createDownloadBreather();
    assert.equal(breather.isThrottled(), false);
    assert.equal(breather.concurrencyLimit(3), 3);
    breather.noteFailure();
    breather.noteFailure();
    assert.equal(breather.isThrottled(), false);
    breather.noteFailure();
    assert.equal(breather.isThrottled(), true, 'F-17 breather must throttle after 3 consecutive failures.');
    assert.equal(breather.concurrencyLimit(3), 1, 'F-17 breather must throttle concurrency to 1.');
    breather.reset();
    assert.equal(breather.isThrottled(), false);
    assert.equal(breather.concurrencyLimit(3), 3);
  });

  test('engine.mjs enforces MD1 gate when md.enabled is false and matches schema md defaults', async t => {
    const enginePath = join(MD_DIR, 'engine.mjs');
    if (!existsSync(enginePath)) {
      t.todo('W3-D: src/mass-download/engine.mjs not landed yet');
      return;
    }

    const schema = requireShared(t, 'schema', 'M1-B');
    if (!schema) return;
    const defaults = toHost(schema.defaults());
    assert.equal(defaults.md.enabled, false, 'MD1: md.enabled must default to false.');
    assert.equal(defaults.md.concurrency, 3);
    assert.equal(defaults.md.delayMs, 0);
    assert.equal(defaults.md.albumMode, 'visible');
    assert.equal(defaults.md.downloadOnUnknown, true);
    assert.equal(defaults.md.showProgressTab, true);

    const engine = await import(pathToFileURL(enginePath).href);
    for (const exp of ['keys', 'filters', 'createEngine', 'handleMessage', 'onDownloadChange', 'onTabRemoved', 'onDisabled']) {
      assert(exp in engine, `engine.mjs must export ${exp}.`);
    }

    for (const cmd of ['md:start', 'md:stop', 'md:getStatus', 'md:enqueueItems']) {
      const resDisabled = await engine.handleMessage({ cmd }, { tab: { id: 1 } }, { md: { enabled: false } });
      assert.deepEqual(resDisabled, { error: 'md_disabled' },
        `MD1: ${cmd} must return { error: "md_disabled" } when md.enabled=false, got ${JSON.stringify(resDisabled)}`);
      const resMissing = await engine.handleMessage({ cmd }, {}, {});
      assert.deepEqual(resMissing, { error: 'md_disabled' },
        `MD1: ${cmd} must return { error: "md_disabled" } when prefs.md is missing.`);
    }

    // Lifecycle hooks must be safe no-ops when no jobs are active.
    assert.doesNotThrow(() => engine.onDisabled());
    assert.doesNotThrow(() => engine.onTabRemoved(99999));
    assert.doesNotThrow(() => engine.onDownloadChange({ id: 99999, state: { current: 'complete' } }));
  });
});

test('MD5: filenames use the first matching page rule, template folders and Firefox conflict mode', async () => {
  const { createEngine } = await import('../../src/mass-download/engine.mjs');
  const previous = globalThis.browser;
  const calls = [];
  globalThis.browser = { downloads: { download: async options => calls.push(options) } };
  try {
    for (const conflictAction of ['uniquify', 'overwrite', 'prompt']) {
      const engine = createEngine();
      try {
        const result = await engine.handleMessage({
          cmd: 'md:enqueueItems', items: [{ url: 'https://cdn.test/photo.png' }],
        }, { tab: { id: 5, url: 'https://sub.gallery.test/' } }, {
          saveRules: [{ host: 'cdn.test', dir: 'wrong' }, { host: 'gallery.test', dir: 'photos' },
            { host: 'gallery.test', dir: 'later' }],
          md: { enabled: true, filename: 'set/{index:03}_{name}.{ext}', conflictAction },
        });
        assert.equal(result.enqueued, 1);
        assert.equal(calls.length, 1);
        const call = calls.pop();
        assert.equal(call.filename, 'photos/set/001_photo.png');
        if (conflictAction === 'prompt') assert.equal(call.saveAs, true);
        else assert.equal(call.conflictAction, conflictAction);
      } finally {
        engine.onDisabled();
      }
    }
  } finally {
    if (previous === undefined) delete globalThis.browser;
    else globalThis.browser = previous;
  }
});
