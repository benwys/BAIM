import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { requireShared } from './helpers/load-shared.mjs';

describe('T-U3: shared/filename (SPEC §3, D12, P8, N5)', () => {
  test('sanitizeSegment strips forbidden/control chars, rejects dot traversal, trims dots/spaces, and guards Windows reserved names', t => {
    const filename = requireShared(t, 'filename', 'M1-B');
    if (!filename) return;

    const cleaned = filename.sanitizeSegment('a\\b/c:d*e?f"g<h>i|j\x00\x1fk');
    assert.doesNotMatch(cleaned, /[\\/:*?"<>|\x00-\x1f\x7f]/);
    assert(cleaned.includes('a') && cleaned.includes('k'));

    for (const dot of ['.', '..', '...', ' . ', '.. ']) {
      const out = filename.sanitizeSegment(dot);
      assert.notEqual(out, '.');
      assert.notEqual(out, '..');
      assert(!out.endsWith('.'));
    }

    const trimmed = filename.sanitizeSegment('photo...   ');
    assert.equal(trimmed, 'photo');

    for (const reserved of ['CON', 'con', 'PRN', 'AUX', 'NUL', 'COM1', 'com9', 'LPT1', 'lpt9']) {
      const out = filename.sanitizeSegment(reserved);
      assert.notEqual(out.toUpperCase(), reserved.toUpperCase(),
        `Windows reserved name ${reserved} must be guarded.`);
      const withExt = filename.sanitizeSegment(`${reserved}.png`);
      assert.notEqual(withExt.split('.')[0].toUpperCase(), reserved.toUpperCase(),
        `Windows reserved basename in ${reserved}.png must be guarded.`);
    }
  });

  test('sanitizeSegment limits output to 255 UTF-8 bytes without breaking multi-byte characters', t => {
    const filename = requireShared(t, 'filename', 'M1-B');
    if (!filename) return;

    const longAscii = filename.sanitizeSegment('a'.repeat(400));
    assert(Buffer.byteLength(longAscii, 'utf8') <= 255);
    assert(longAscii.length > 0);

    const longEmoji = filename.sanitizeSegment('😀'.repeat(100)); // 400 UTF-8 bytes, 200 UTF-16 units
    assert(Buffer.byteLength(longEmoji, 'utf8') <= 255);
    assert(longEmoji.length > 0);
    // Must not end with an unpaired surrogate.
    assert.equal(longEmoji.isWellFormed(), true);

    const longCjk = filename.sanitizeSegment('漢'.repeat(120)); // 360 UTF-8 bytes
    assert(Buffer.byteLength(longCjk, 'utf8') <= 255);
    assert.equal(longCjk.isWellFormed(), true);
  });

  test('P8: withExtension appends extension cleanly and never doubles an existing extension', t => {
    const filename = requireShared(t, 'filename', 'M1-B');
    if (!filename) return;

    assert.equal(filename.withExtension('photo', filename.extFromMime('image/webp')), 'photo.webp');
    assert.equal(filename.withExtension('clip.mp4', filename.extFromMime('video/mp4')), 'clip.mp4');
    assert.equal(filename.withExtension('PHOTO.JPG', 'jpg'), 'PHOTO.JPG');
    assert.equal(filename.withExtension('photo.jpg', 'webp'), 'photo.jpg');
    assert.equal(filename.withExtension('image_01', 'png'), 'image_01.png');
    assert.equal(filename.withExtension('photo', ''), 'photo');
    assert.equal(filename.withExtension('photo', null), 'photo');
  });

  test('P8: extFromMime maps common media MIME types and strips parameters', t => {
    const filename = requireShared(t, 'filename', 'M1-B');
    if (!filename) return;

    assert.equal(filename.extFromMime('image/webp'), 'webp');
    assert.equal(filename.extFromMime('image/png'), 'png');
    assert.equal(filename.extFromMime('image/gif'), 'gif');
    assert.equal(filename.extFromMime('image/jpeg'), 'jpg');
    assert.equal(filename.extFromMime('video/mp4'), 'mp4');
    assert.equal(filename.extFromMime('video/webm'), 'webm');
    assert.equal(filename.extFromMime('IMAGE/WEBP; charset=utf-8'), 'webp');
    assert.equal(filename.extFromMime('application/octet-stream'), '');
    assert.equal(filename.extFromMime(''), '');
    assert.equal(filename.extFromMime(null), '');
  });

  test('N5 & D12: expand substitutes SPEC §3 tokens, preserves unknown tokens, and sanitizes every path segment', t => {
    const filename = requireShared(t, 'filename', 'M1-B');
    if (!filename) return;
    const date = new Date(2026, 11, 6, 9, 5, 3); // 2026-12-06 09:05:03 local
    const ctx = {
      name: 'cat_01',
      ext: 'png',
      index: '2',
      album: 'Pets',
      page_host: '127.0.0.1',
      link_host: 'links.example',
      file_host: 'cdn.example',
      title: 'Cute:Cat/Photo*',
      date,
      Y: '2026',
      M: '12',
      D: '06',
      h: '09',
      m: '05',
      s: '03',
    };

    assert.equal(
      filename.expand('baim/{page_host}/{name}.{ext}', ctx),
      'baim/127.0.0.1/cat_01.png',
    );
    assert.equal(
      filename.expand('{Y}-{M}-{D}/{album}_{index}_{link_host}_{file_host}.{ext}', ctx),
      '2026-12-06/Pets_2_links.example_cdn.example.png',
    );
    // Date tokens derived from ctx.date when explicit Y..s are omitted.
    assert.equal(
      filename.expand('{Y}-{M}-{D}_{h}-{m}-{s}.{ext}', { date, ext: 'png' }),
      '2026-12-06_09-05-03.png',
    );
    assert.equal(
      filename.expand('{unknown_token}_{name}.{ext}', ctx),
      '{unknown_token}_cat_01.png',
    );

    // Path traversal and illegal chars inside token values must be sanitized per segment.
    const safe = filename.expand('baim/{page_host}/{title}.{ext}', {
      ...ctx,
      page_host: '../escape',
    });
    const segments = safe.split('/');
    assert(!segments.includes('..'), `Path must not contain .. segment: ${safe}`);
    assert(!segments.includes('.'), `Path must not contain . segment: ${safe}`);
    assert.doesNotMatch(safe, /[\\:*?"<>|]/);
  });

  test('N21: caption and album total expand safely within a filename', t => {
    const filename = requireShared(t, 'filename', 'N21');
    const template = '{index}-of-{total}_{caption}.{ext}';
    const ctx = { index: 2, total: 14, caption: ' A  cat\n on\ta mat ', ext: 'png' };
    assert.equal(filename.expand(template, ctx), '2-of-14_A cat on a mat.png');
    assert.equal(filename.expand(template, { ...ctx, caption: 'x'.repeat(121) }),
      '2-of-14_' + 'x'.repeat(120) + '.png');
    assert.doesNotMatch(filename.expand(template, { ...ctx, caption: '../dir\\bad:name' }), /[/:\\]/);
  });

  test('P9: dated sieve export template matches BAIM_sieve_YYYY-MM-DD.json', t => {
    const filename = requireShared(t, 'filename', 'M1-B');
    if (!filename) return;
    const dated = filename.expand('BAIM_sieve_{Y}-{M}-{D}.json', { date: new Date(2026, 11, 6) });
    assert.match(dated, /^BAIM_sieve_\d{4}-\d{2}-\d{2}\.json$/);
    assert.equal(dated, 'BAIM_sieve_2026-12-06.json');
  });
});
