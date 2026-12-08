import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { REPO_ROOT, requireShared, SRC_DIR, toHost } from './helpers/load-shared.mjs';

const sieve = JSON.parse(readFileSync(join(SRC_DIR, 'data', 'sieve.json'), 'utf8'));
const sieveMeta = JSON.parse(readFileSync(join(SRC_DIR, 'data', 'sieve-meta.json'), 'utf8'));

function findHit(sieveTest, url, ruleName) {
  const hits = toHost(sieveTest.match(sieve, url));
  return hits.find(h => h.name === ruleName) ?? null;
}

describe('N30: site-gap rules, ShutterStock anchoring, and sieve:bump dry-run (SPEC §12.5 N30)', () => {
  test('bundled sieve and sieve-meta include all 6 N30 custom rules and ShutterStock anchor patches', () => {
    for (const name of ['LinkedIn', 'Mastodon', 'Misskey', 'Substack', 'Telegram', 'Catbox', 'ShutterStock']) {
      assert(Object.hasOwn(sieve, name) && !sieve[name].off,
        `N30: Bundled src/data/sieve.json must contain enabled rule "${name}".`);
    }
    assert(Array.isArray(sieveMeta.customRules), 'N30: sieve-meta.json must list customRules.');
    for (const name of ['LinkedIn', 'Mastodon', 'Misskey', 'Substack', 'Telegram', 'Catbox']) {
      assert(sieveMeta.customRules.includes(name),
        `N30: sieve-meta.json customRules missing "${name}".`);
    }
    assert(Array.isArray(sieveMeta.patchesApplied) &&
      sieveMeta.patchesApplied.includes('anchor-shutterstock-link') &&
      sieveMeta.patchesApplied.includes('anchor-shutterstock-img'),
    `N30: sieve-meta.json must record anchor-shutterstock patches, got ${JSON.stringify(sieveMeta.patchesApplied)}`);
  });

  test('LinkedIn matches media.licdn.com/dms/image/ and rejects legacy /mpr/mpr/ and unanchored URLs', t => {
    const sieveTest = requireShared(t, 'sieveTest', 'N30');
    if (!sieveTest) return;

    const valid = 'https://media.licdn.com/dms/image/v2/D4E03AQAbc123/profile-displayphoto-shrink_800_800/0/1700000000000?e=1750000000&v=beta&t=sig123';
    const hit = findHit(sieveTest, valid, 'LinkedIn');
    assert(hit, `N30 LinkedIn: Expected match for ${valid}`);
    assert.deepEqual(hit.results, [valid], `N30 LinkedIn: Expected direct media URL unchanged, got ${JSON.stringify(hit)}`);

    for (const rejected of [
      'https://media.licdn.com/mpr/mpr/shrinknp_400_400/photo.jpg',
      'https://evil.com/media.licdn.com/dms/image/v2/D4E03AQAbc123/photo.jpg',
    ]) {
      assert.equal(findHit(sieveTest, rejected, 'LinkedIn'), null,
        `N30 LinkedIn: Must reject ${rejected}`);
    }
  });

  test('Mastodon rewrites media_attachments and avatars to /original/ and rejects non-media paths', t => {
    const sieveTest = requireShared(t, 'sieveTest', 'N30');
    if (!sieveTest) return;

    const mediaUrl = 'https://files.mastodon.social/media_attachments/files/111/222/333/444/555/666/small/abcdef1234567890.png';
    const mediaHit = findHit(sieveTest, mediaUrl, 'Mastodon');
    assert(mediaHit, `N30 Mastodon: Expected match for ${mediaUrl}`);
    assert.deepEqual(
      mediaHit.results,
      ['https://files.mastodon.social/media_attachments/files/111/222/333/444/555/666/original/abcdef1234567890.png'],
    );

    const avatarUrl = 'https://mastodon.example/system/accounts/avatars/000/001/234/static/ava.webp';
    const avatarHit = findHit(sieveTest, avatarUrl, 'Mastodon');
    assert(avatarHit, `N30 Mastodon: Expected match for ${avatarUrl}`);
    assert.deepEqual(
      avatarHit.results,
      ['https://mastodon.example/system/accounts/avatars/000/001/234/original/ava.webp'],
    );

    assert.equal(findHit(sieveTest, 'https://mastodon.example/about', 'Mastodon'), null,
      'N30 Mastodon: Must reject non-media pages.');
  });

  test('Misskey matches Misskey media URLs (proxy unwrapper after F114) and rejects non-media URLs', t => {
    const sieveTest = requireShared(t, 'sieveTest', 'N30');
    if (!sieveTest) return;

    if (/proxy/i.test(String(sieve.Misskey?.link || ''))) {
      // Post-F114 (#878): Misskey/Sharkey/Firefish media-proxy unwrapper.
      const expected = 'https://media.misskeyusercontent.jp/io/12345678-1234-1234-1234-123456789abc.png';
      for (const proxyUrl of [
        'https://misskey.io/proxy/image.webp?url=https%3A%2F%2Fmedia.misskeyusercontent.jp%2Fio%2F12345678-1234-1234-1234-123456789abc.png&preview=1',
        'https://proxy.misskeyusercontent.jp/avatar.webp?url=https%3A%2F%2Fmedia.misskeyusercontent.jp%2Fio%2F12345678-1234-1234-1234-123456789abc.png',
        'https://misskey.io/proxy/static.webp?static=1&url=https%3A%2F%2Fmedia.misskeyusercontent.jp%2Fio%2F12345678-1234-1234-1234-123456789abc.png',
      ]) {
        const hit = findHit(sieveTest, proxyUrl, 'Misskey');
        assert(hit, `N30 Misskey (F114): Expected match for ${proxyUrl}`);
        assert.deepEqual(hit.results, [expected],
          `N30 Misskey (F114): Expected unwrapped media URL, got ${JSON.stringify(hit)}`);
      }
      assert.equal(
        findHit(sieveTest, 'https://misskey.io/files/thumbnail-12345678-1234-1234-1234-123456789abc.webp', 'Misskey'),
        null,
        'N30 Misskey (F114): Must not rewrite unrelated thumbnail-<uuid> URLs.',
      );
    } else {
      // Pre-F114 snapshot: matches thumbnail-<uuid> and rejects non-file note URLs.
      const thumbUrl = 'https://misskey.example/files/thumbnail-01234567-89ab-cdef-0123-456789abcdef.webp';
      const hit = findHit(sieveTest, thumbUrl, 'Misskey');
      assert(hit, `N30 Misskey: Expected match for ${thumbUrl}`);
      assert((Array.isArray(hit.results) && hit.results.length > 0) || hit.needsPageContext,
        `N30 Misskey: Matched rule must yield target URL(s) or resolver, got ${JSON.stringify(hit)}`);
    }

    assert.equal(findHit(sieveTest, 'https://misskey.example/notes/9abcd1234', 'Misskey'), null,
      'N30 Misskey: Must reject non-file note URLs.');
  });

  test('Substack unwraps substackcdn fetch proxy URLs and passes direct S3 image URLs', t => {
    const sieveTest = requireShared(t, 'sieveTest', 'N30');
    if (!sieveTest) return;

    const direct = 'https://substack-post-media.s3.amazonaws.com/public/images/01234567-89ab-cdef-0123-456789abcdef_1200x800.png';
    const proxied = 'https://substackcdn.com/image/fetch/w_1456,c_limit,f_webp,q_auto:good/https%3A%2F%2Fsubstack-post-media.s3.amazonaws.com%2Fpublic%2Fimages%2F01234567-89ab-cdef-0123-456789abcdef_1200x800.png';

    const proxiedHit = findHit(sieveTest, proxied, 'Substack');
    assert(proxiedHit, `N30 Substack: Expected match for proxied URL ${proxied}`);
    assert.deepEqual(proxiedHit.results, [direct],
      `N30 Substack: Expected unwrapped S3 URL, got ${JSON.stringify(proxiedHit)}`);

    const directHit = findHit(sieveTest, direct, 'Substack');
    assert(directHit, `N30 Substack: Expected match for direct URL ${direct}`);
    assert.deepEqual(directHit.results, [direct]);

    assert.equal(
      findHit(sieveTest, 'https://evil.com/substackcdn.com/image/fetch/w_1456/https%3A%2F%2Fexample.com%2Fa.png', 'Substack'),
      null,
      'N30 Substack: Must reject unanchored look-alike URLs.',
    );
  });

  test('Telegram matches telesco.pe CDN and t.me/s/ + telegram.me embeds while preserving T.ME_embed', t => {
    const sieveTest = requireShared(t, 'sieveTest', 'N30');
    if (!sieveTest) return;

    const cdnUrl = 'https://cdn4.telesco.pe/file/AbCdEf123456.jpg?size=small';
    const cdnHit = findHit(sieveTest, cdnUrl, 'Telegram');
    assert(cdnHit, `N30 Telegram: Expected match for ${cdnUrl}`);
    assert.deepEqual(cdnHit.results, ['https://cdn4.telesco.pe/file/AbCdEf123456.jpg']);

    for (const postUrl of [
      'https://t.me/s/my_channel/42',
      'https://telegram.me/my_channel/42',
    ]) {
      const hit = findHit(sieveTest, postUrl, 'Telegram');
      assert(hit, `N30 Telegram: Expected match for ${postUrl}`);
      assert.equal(hit.url, 'https://t.me/my_channel/42?embed=1',
        `N30 Telegram: Expected embed fetch URL for ${postUrl}, got ${JSON.stringify(hit)}`);
    }

    const bareEmbedHit = findHit(sieveTest, 'https://t.me/my_channel/42', 'T.ME_embed');
    assert(bareEmbedHit, 'N30 Telegram: https://t.me/my_channel/42 must stay matched by T.ME_embed.');

    assert.equal(findHit(sieveTest, 'https://evil.com/cdn4.telesco.pe/file/AbCdEf123456.jpg', 'Telegram'), null,
      'N30 Telegram: Must reject unanchored CDN look-alike URL.');
  });

  test('Catbox matches files.catbox.moe and litter.catbox.moe media and rejects HTML pages', t => {
    const sieveTest = requireShared(t, 'sieveTest', 'N30');
    if (!sieveTest) return;

    for (const valid of [
      'https://files.catbox.moe/abc123.png',
      'https://litter.catbox.moe/temp99.webp',
    ]) {
      const hit = findHit(sieveTest, valid, 'Catbox');
      assert(hit, `N30 Catbox: Expected match for ${valid}`);
      assert.deepEqual(hit.results, [valid]);
    }

    assert.equal(findHit(sieveTest, 'https://files.catbox.moe/index.html', 'Catbox'), null,
      'N30 Catbox: Must reject .html URLs.');
  });

  test('ShutterStock is host-anchored out of index.general and rejects unanchored look-alike domains', t => {
    const sieveIndex = requireShared(t, 'sieveIndex', 'N30');
    const sieveTest = requireShared(t, 'sieveTest', 'N30');
    if (!sieveIndex || !sieveTest) return;

    const index = sieveIndex.build(sieve);
    const generalBucket = toHost(index.general || []);
    assert.equal(generalBucket.includes('ShutterStock'), false,
      'N30/PF1: Anchored ShutterStock must be host-indexed, not in index.general.');

    for (const valid of [
      'https://www.shutterstock.com/ru/image-photo/stylish-man-1823945150',
      'https://www.shutterstock.com/search/cats',
      'https://www.shutterstock.com/g/author',
      'https://www.shutterstock.com/editorial/image-editorial/event-123',
    ]) {
      const hit = findHit(sieveTest, valid, 'ShutterStock');
      assert(hit, `N30 ShutterStock: Expected anchored match for ${valid}`);
    }

    for (const rejected of [
      'https://evil.com/shutterstock.com/image-photo/cat-123',
      'https://shutterstockXcom/image-photo/cat-123',
    ]) {
      assert.equal(findHit(sieveTest, rejected, 'ShutterStock'), null,
        `N30 ShutterStock: Must reject unanchored URL ${rejected}`);
    }
  });

  test('npm run sieve:bump offline dry-run prints diff summary, validator, PF1 budget, and Q8 golden status', () => {
    const run = spawnSync(process.execPath, [join(REPO_ROOT, 'scripts', 'sieve-bump.mjs'), '--json'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      timeout: 15_000,
    });
    assert.equal(run.status, 0,
      `N30: scripts/sieve-bump.mjs --json exited ${run.status}:\n${run.stderr || run.stdout}`);
    const report = JSON.parse(run.stdout);
    assert.equal(report.dryRun, true);
    assert.equal(report.applied, false);
    assert(Array.isArray(report.built?.diff?.added), 'N30: sieve:bump report must include built.diff.added.');
    assert(Array.isArray(report.built?.diff?.changed), 'N30: sieve:bump report must include built.diff.changed.');
    assert(Array.isArray(report.built?.diff?.removed), 'N30: sieve:bump report must include built.diff.removed.');
    assert.equal(report.validation?.ok, true, `N30: Validation failed: ${JSON.stringify(report.validation)}`);
    assert.equal(report.validation?.errors?.length, 0);
    assert.equal(report.validation?.highRedosCount, 0);
    assert.equal(report.index?.withinBudget, true);
    assert(report.index?.general <= 150, `N30/PF1: Expected general <= 150, got ${report.index?.general}`);
    assert.equal(report.golden?.passed, 14, `N30/Q8: Expected 14/14 golden fixtures, got ${JSON.stringify(report.golden)}`);
    assert.deepEqual(report.golden?.failed, []);
  });
});
