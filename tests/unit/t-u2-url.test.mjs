import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { requireShared } from './helpers/load-shared.mjs';

describe('T-U2: shared/url (SPEC §3, D12)', () => {
  test('parse resolves absolute and relative URLs and returns null on invalid input without throwing', t => {
    const url = requireShared(t, 'url', 'M1-B');
    if (!url) return;

    const abs = url.parse('https://Example.COM:8443/path/image.png?a=1#h');
    assert(abs instanceof URL);
    assert.equal(abs.hostname, 'example.com');
    assert.equal(abs.pathname, '/path/image.png');

    const rel = url.parse('../large.png', 'https://example.com/dir/page.html');
    assert(rel instanceof URL);
    assert.equal(rel.href, 'https://example.com/large.png');

    assert.equal(url.parse(''), null);
    assert.equal(url.parse('not a valid url'), null);
    assert.equal(url.parse(null), null);
    assert.equal(url.parse(undefined), null);
    assert.equal(url.parse('/relative-without-base'), null);
  });

  test('host extracts lowercase hostname or empty string', t => {
    const url = requireShared(t, 'url', 'M1-B');
    if (!url) return;

    assert.equal(url.host('https://Sub.Example.COM:8080/a/b'), 'sub.example.com');
    assert.equal(url.host('http://127.0.0.1:9999/test'), '127.0.0.1');
    assert.equal(url.host('data:image/png;base64,AAAA'), '');
    assert.equal(url.host(''), '');
    assert.equal(url.host(':::invalid:::'), '');
    assert.equal(url.host(null), '');
  });

  test('extension returns lowercase extension from pathname only', t => {
    const url = requireShared(t, 'url', 'M1-B');
    if (!url) return;

    assert.equal(url.extension('https://example.com/a/photo.JPG?w=800#top'), 'jpg');
    assert.equal(url.extension('https://example.com/a/clip.WebM'), 'webm');
    assert.equal(url.extension('https://example.com/a/file.tar.gz'), 'gz');
    assert.equal(url.extension('https://example.com/v1.2/noext'), '');
    assert.equal(url.extension('https://example.com/'), '');
    assert.equal(url.extension('https://example.com/noext?fmt=png'), '');
    assert.equal(url.extension('not-a-url'), '');
    assert.equal(url.extension(''), '');
  });

  test('isVideoUrl detects common video/stream URLs and rejects images or plain pages', t => {
    const url = requireShared(t, 'url', 'M1-B');
    if (!url) return;

    for (const video of [
      'https://cdn.example/clip.mp4',
      'https://cdn.example/clip.WEBM?token=abc',
      'https://cdn.example/video.ogv',
      'https://cdn.example/video.mov',
      'https://cdn.example/video.mkv',
      'https://cdn.example/stream.m3u8',
      'https://cdn.example/manifest.mpd',
    ]) {
      assert.equal(url.isVideoUrl(video), true, `Expected video URL: ${video}`);
    }

    for (const nonVideo of [
      'https://cdn.example/photo.jpg',
      'https://cdn.example/photo.png',
      'https://cdn.example/photo.webp',
      'https://cdn.example/page.html',
      'https://cdn.example/mp4-guide',
      '',
      null,
    ]) {
      assert.equal(url.isVideoUrl(nonVideo), false, `Expected non-video URL: ${nonVideo}`);
    }
  });

  test('isHttpUrl accepts only http and https schemes', t => {
    const url = requireShared(t, 'url', 'M1-B');
    if (!url) return;

    assert.equal(url.isHttpUrl('http://example.com/a'), true);
    assert.equal(url.isHttpUrl('https://example.com/a'), true);
    assert.equal(url.isHttpUrl('HTTPS://EXAMPLE.COM/'), true);

    for (const nonHttp of [
      'javascript:alert(1)',
      'data:image/png;base64,iVBORw0KGgo=',
      'blob:https://example.com/1234',
      'file:///etc/passwd',
      'moz-extension://uuid/options.html',
      'about:blank',
      '',
      null,
    ]) {
      assert.equal(url.isHttpUrl(nonHttp), false, `Expected non-HTTP URL: ${nonHttp}`);
    }
  });
});
