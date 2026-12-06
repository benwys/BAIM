import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { requireShared, toHost } from './helpers/load-shared.mjs';

describe('T-U1: shared/grants (SPEC §3, D11, D16)', () => {
  test('D11: host-anchored block rule matches exact host, subdomains, and path prefix without substring collision', t => {
    const grants = requireShared(t, 'grants', 'M1-B');
    if (!grants) return;
    const compiled = grants.compile([
      { op: '!', url: 'x.com/' },
      { op: '!', url: 'example.com/private/' },
    ]);
    assert.deepEqual(toHost(compiled.errors), []);

    assert.equal(grants.evaluate(compiled, 'https://x.com/'), 'block');
    assert.equal(grants.evaluate(compiled, 'https://x.com/home'), 'block');
    assert.equal(grants.evaluate(compiled, 'https://mobile.x.com/post/1'), 'block');
    assert.equal(grants.evaluate(compiled, 'https://X.COM/UPPER'), 'block');

    // D11 regression: x.com/ must NOT match yandex.com or box.com.
    assert.equal(grants.evaluate(compiled, 'https://yandex.com/'), 'none');
    assert.equal(grants.evaluate(compiled, 'https://yandex.com/search?q=x.com/'), 'none');
    assert.equal(grants.evaluate(compiled, 'https://box.com/file'), 'none');
    assert.equal(grants.evaluate(compiled, 'https://example.org/x.com/'), 'none');

    // Path prefix matching.
    assert.equal(grants.evaluate(compiled, 'https://example.com/private/photo.jpg'), 'block');
    assert.equal(grants.evaluate(compiled, 'https://sub.example.com/private/a'), 'block');
    assert.equal(grants.evaluate(compiled, 'https://example.com/public/photo.jpg'), 'none');
    assert.equal(grants.evaluate(compiled, 'https://example.com/'), 'none');
  });

  test('allow rules (~, ~~), regex block rules (!!), and comments (;) behave per SPEC §3', t => {
    const grants = requireShared(t, 'grants', 'M1-B');
    if (!grants) return;
    const compiled = grants.compile([
      { op: ';', txt: 'comment line' },
      { op: '!', url: 'example.com/' },
      { op: '~', url: 'allowed.example.com/' },
      { op: '!!', url: '^https://cdn\\.test/ads/' },
      { op: '~~', url: '^https://cdn\\.test/ads/safe\\.png$' },
    ]);
    assert.deepEqual(toHost(compiled.errors), []);

    assert.equal(grants.evaluate(compiled, 'https://example.com/page'), 'block');
    assert.equal(grants.evaluate(compiled, 'https://allowed.example.com/page'), 'allow');
    assert.equal(grants.evaluate(compiled, 'https://cdn.test/ads/banner.jpg'), 'block');
    assert.equal(grants.evaluate(compiled, 'https://cdn.test/ads/safe.png'), 'allow');
    assert.equal(grants.evaluate(compiled, 'https://other.test/'), 'none');

    // Last matching rule wins and wildcard '*' matches all non-empty URLs.
    const allowlistMode = grants.compile([
      { op: '!', url: '*' },
      { op: '~', url: 'example.com/' },
      { op: '!', url: 'blocked.example.com/' },
    ]);
    assert.deepEqual(toHost(allowlistMode.errors), []);
    assert.equal(grants.evaluate(allowlistMode, 'https://other.test/'), 'block');
    assert.equal(grants.evaluate(allowlistMode, 'https://example.com/ok'), 'allow');
    assert.equal(grants.evaluate(allowlistMode, 'https://blocked.example.com/no'), 'block');
  });

  test('D16: invalid regex rules are reported in errors and skipped without throwing', t => {
    const grants = requireShared(t, 'grants', 'M1-B');
    if (!grants) return;
    const compiled = grants.compile([
      { op: '!!', url: '[unclosed' },
      { op: '~~', url: '(bad' },
      { op: '!', url: 'blocked.test/' },
    ]);

    assert(Array.isArray(compiled.errors) && compiled.errors.length >= 2,
      'Invalid regex entries must be recorded in errors.');
    assert.equal(grants.evaluate(compiled, 'https://blocked.test/index.html'), 'block');
    assert.equal(grants.evaluate(compiled, 'https://ok.test/index.html'), 'none');
  });

  test('handles empty rules and non-URL inputs gracefully', t => {
    const grants = requireShared(t, 'grants', 'M1-B');
    if (!grants) return;
    const empty = grants.compile([]);
    assert.deepEqual(toHost(empty.errors), []);
    assert.equal(grants.evaluate(empty, 'https://example.com/'), 'none');
    assert.equal(grants.evaluate(empty, ''), 'none');
    assert.equal(grants.evaluate(empty, 'not-a-url'), 'none');
  });

  test('toggleOriginRule toggles blocking for an origin without affecting suffix-similar hosts or corrupting regex rules', t => {
    const grants = requireShared(t, 'grants', 'M1-B');
    if (!grants) return;
    const initial = [
      { op: '!!', url: '^https://ads\\.test/' },
      { op: ';', txt: 'keep comment' },
    ];
    const snapshot = structuredClone(initial);

    const blocked = grants.toggleOriginRule(initial, 'https://x.test/gallery/1');
    assert.deepEqual(initial, snapshot, 'toggleOriginRule must not mutate the input array.');
    assert.equal(grants.evaluate(grants.compile(blocked), 'https://x.test/other'), 'block');
    assert.equal(grants.evaluate(grants.compile(blocked), 'https://yx.test/other'), 'none');
    assert.equal(grants.evaluate(grants.compile(blocked), 'https://ads.test/a'), 'block');
    for (const rule of blocked) {
      if (rule.op !== ';') {
        assert.equal(typeof rule.url, 'string', 'Grant rule url must remain a plain string.');
      }
    }

    const unblocked = grants.toggleOriginRule(blocked, 'https://x.test/gallery/2');
    assert.notEqual(grants.evaluate(grants.compile(unblocked), 'https://x.test/other'), 'block');
    assert.equal(grants.evaluate(grants.compile(unblocked), 'https://ads.test/a'), 'block');
  });
});
