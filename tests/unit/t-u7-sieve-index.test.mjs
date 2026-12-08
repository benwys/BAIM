import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { requireShared, SRC_DIR, toHost } from './helpers/load-shared.mjs';

function buildSampleUrls(sieve, targetCount = 200) {
  const urls = [
    'https://i.imgur.com/abc1234.jpg',
    'https://imgur.com/a/xyz987',
    'https://www.reddit.com/r/pics/comments/12345/title/',
    'https://i.redd.it/sampleimage123.png',
    'https://v.redd.it/samplevid123/DASH_720.mp4',
    'https://x.com/user/status/1234567890123456789',
    'https://pbs.twimg.com/media/AbCdEfG?format=jpg&name=small',
    'https://www.pixiv.net/en/artworks/12345678',
    'https://i.pximg.net/img-master/img/2026/12/06/00/00/00/12345678_p0_master1200.jpg',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    'https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/Example.jpg/320px-Example.jpg',
    'https://en.wikipedia.org/wiki/File:Example.jpg',
    'https://www.instagram.com/p/AbCdEfGhIjK/',
    'https://www.flickr.com/photos/user/12345678901/',
    'https://live.staticflickr.com/65535/12345678901_abcdef_m.jpg',
    'https://www.artstation.com/artwork/AbCdEf',
    'https://cdna.artstation.com/p/assets/images/images/000/000/001/smaller_square/test.jpg',
    'https://store.steampowered.com/app/620/Portal_2/',
    'https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/620/header.jpg',
    'https://www.amazon.com/dp/B000000001',
    'https://m.media-amazon.com/images/I/71abcdef._AC_SX300_.jpg',
    'https://www.ebay.com/itm/123456789012',
    'https://i.ebayimg.com/images/g/abc/s-l300.jpg',
    'https://www.imdb.com/title/tt0111161/',
    'https://m.media-amazon.com/images/M/MV5Babcdef._V1_UY268_.jpg',
    'https://github.com/user/repo/blob/main/image.png',
    'https://avatars.githubusercontent.com/u/12345?s=64',
    'https://cdn.discordapp.com/attachments/1/2/photo.png?size=256',
    'https://media.giphy.com/media/abcdef/200w.gif',
    'https://static.wikia.nocookie.net/wiki/images/a/ab/Test.png/revision/latest/scale-to-width-down/200',
    'https://www.pinterest.com/pin/123456789012345/',
    'https://i.pinimg.com/236x/ab/cd/ef/abcdef.jpg',
    'https://www.tumblr.com/blog/view/example/123456',
    'https://64.media.tumblr.com/abcdef/tumblr_inline_123_500.jpg',
    'https://www.tiktok.com/@user/video/7123456789012345678',
    'https://www.twitch.tv/videos/123456789',
    'https://clips.twitch.tv/AwesomeClipName',
    'https://postimages.org/abc123',
    'https://i.postimg.cc/abc123/photo.jpg',
    'https://imgbb.com/abc123',
    'https://i.ibb.co/abc123/photo.jpg',
    'https://vk.com/photo123_456',
    'https://www.inaturalist.org/observations/123456',
    'https://displate.com/displate/123456',
    'https://www.bhphotovideo.com/c/product/123456-REG/item.html',
    'https://www.4chan.org/wg/thread/123456',
    'https://i.4cdn.org/wg/1234567890s.jpg',
    'https://www.startpage.com/av/anon-image?piurl=https%3A%2F%2Fexample.com%2Fa.jpg',
    'https://www.bing.com/images/search?q=cat&id=0123456789ABCDEF0123456789ABCDEF01234567',
    'https://duckduckgo.com/?q=cats&iax=images&ia=images',
    'https://www.google.com/imgres?imgurl=https://example.com/a.jpg',
    'https://unmatched-host.example.invalid/photo.jpg',
    'https://UPPER.EXAMPLE.COM/image.WEBP?w=100',
    'http://127.0.0.1:8080/album.html',
    'http://localhost:3000/thumb.png',
    'data:image/png;base64,iVBORw0KGgo=',
    'https://example.org/plain.html',
  ];

  // Deterministically harvest additional real example URLs from bundled sieve notes and host literals up to targetCount.
  const seenUrls = new Set(urls);
  for (const rule of Object.values(sieve)) {
    if (urls.length >= targetCount) break;
    if (!rule || typeof rule !== 'object' || rule.off || typeof rule.note !== 'string') continue;
    for (const m of rule.note.matchAll(/https?:\/\/[^\s"'<>()]+/g)) {
      if (urls.length >= targetCount) break;
      const candidate = m[0].replace(/[.,;]+$/, '');
      try {
        new URL(candidate);
      } catch {
        continue;
      }
      if (!seenUrls.has(candidate)) {
        seenUrls.add(candidate);
        urls.push(candidate);
      }
    }
  }

  const seenHosts = new Set(urls.map(u => {
    try { return new URL(u).hostname; } catch { return ''; }
  }));
  const hostRe = /([a-z0-9-]+(?:\\\.[a-z0-9-]+)+)/i;
  for (const rule of Object.values(sieve)) {
    if (urls.length >= targetCount) break;
    if (!rule || typeof rule !== 'object' || rule.off) continue;
    for (const field of ['link', 'img']) {
      if (urls.length >= targetCount) break;
      const pattern = rule[field];
      if (typeof pattern !== 'string') continue;
      const m = hostRe.exec(pattern);
      if (!m) continue;
      const host = m[1].replaceAll('\\.', '.').toLowerCase();
      if (!host.includes('.') || seenHosts.has(host)) continue;
      seenHosts.add(host);
      urls.push(`https://${host}/media/12345/sample.jpg`);
      if (urls.length < targetCount) {
        urls.push(`https://sub.${host}/gallery/67890/thumb.png`);
      }
    }
  }

  return urls.slice(0, targetCount);
}

function compileActiveRules(sieve) {
  const compiled = [];
  for (const [name, rule] of Object.entries(sieve)) {
    if (!rule || typeof rule !== 'object' || rule.off) continue;
    if (rule.link === '^sieve_date$') continue;
    const entry = { name, link: null, img: null };
    if (typeof rule.link === 'string' && rule.link) {
      try { entry.link = new RegExp(rule.link, (rule.ci & 1) ? 'i' : ''); } catch {}
    }
    if (typeof rule.img === 'string' && rule.img) {
      try { entry.img = new RegExp(rule.img, (rule.ci & 2) ? 'i' : ''); } catch {}
    }
    if (entry.link || entry.img) compiled.push(entry);
  }
  return compiled;
}

function fullScanMatches(compiledRules, url) {
  const stripped = url.replace(/^https?:\/\//i, '');
  const matched = [];
  for (const rule of compiledRules) {
    const linkHit = rule.link && (rule.link.test(stripped) || rule.link.test(url));
    const imgHit = rule.img && (rule.img.test(stripped) || rule.img.test(url));
    if (linkHit || imgHit) matched.push(rule.name);
  }
  return matched;
}

describe('T-U7: shared/sieve-index equivalence & PF1 budget (SPEC §3, §6.5, N12, §12.3 PF1)', () => {
  test('PF1: catch-all bucket holds <= 150 rules and candidates() equals full-scan across bundled sieve and 500 URLs', t => {
    const sieveIndex = requireShared(t, 'sieveIndex', 'W1-A');
    if (!sieveIndex) return;

    const sieve = JSON.parse(readFileSync(join(SRC_DIR, 'data/sieve.json'), 'utf8'));
    const compiled = compileActiveRules(sieve);
    const sampleUrls = buildSampleUrls(sieve, 500);
    assert.equal(sampleUrls.length, 500, 'T-U7 / PF1 must exercise 500 sample URLs.');

    const index = sieveIndex.build(sieve);
    const generalBucket = toHost(index.general || []);
    assert(generalBucket.length <= 150,
      `PF1: Catch-all bucket must hold <= 150 rules (v1 was 420), got ${generalBucket.length}`);
    const misses = [];

    for (const url of sampleUrls) {
      let host = '';
      try { host = new URL(url).hostname.toLowerCase(); } catch {}
      const candidates = new Set(toHost(sieveIndex.candidates(index, { url, host })));
      const expected = fullScanMatches(compiled, url);
      for (const ruleId of expected) {
        if (!candidates.has(ruleId)) {
          misses.push(`${url} missed rule ${ruleId}`);
        }
      }
    }

    assert.deepEqual(misses, [], `sieveIndex missed matching rule(s):\n${misses.slice(0, 20).join('\n')}`);

    // Verify the index actually pre-filters rather than returning every rule for an unrelated host.
    const unrelated = toHost(sieveIndex.candidates(index, {
      url: 'https://unmatched-host.example.invalid/photo.jpg',
      host: 'unmatched-host.example.invalid',
    }));
    assert(unrelated.length < compiled.length,
      `Expected pre-filtering on unmatched host (${unrelated.length} vs ${compiled.length} active rules).`);
  });

  test('handles exact hosts, subdomains, alternations, catch-all rules, and empty sieve', t => {
    const sieveIndex = requireShared(t, 'sieveIndex', 'W1-A');
    if (!sieveIndex) return;

    const crafted = {
      EXACT: { link: '^example\\.com/i/(\\d+)' },
      SUB: { link: '^(?:[^/]+\\.)?example\\.org/p/' },
      ALT: { link: '^(?:alpha|beta)\\.test/img/' },
      CATCHALL: { link: '\\.jpe?g\\?full=1$' },
      IMG_ONLY: { img: '^cdn\\.media\\.test/thumbs/' },
    };
    const index = sieveIndex.build(crafted);

    const onExample = new Set(toHost(sieveIndex.candidates(index, {
      url: 'https://example.com/i/42',
      host: 'example.com',
    })));
    assert(onExample.has('EXACT'));
    assert(onExample.has('CATCHALL'));

    const onSub = new Set(toHost(sieveIndex.candidates(index, {
      url: 'https://a.b.example.org/p/1',
      host: 'a.b.example.org',
    })));
    assert(onSub.has('SUB'));
    assert(onSub.has('CATCHALL'));

    const onAlpha = new Set(toHost(sieveIndex.candidates(index, {
      url: 'https://alpha.test/img/1',
      host: 'alpha.test',
    })));
    const onBeta = new Set(toHost(sieveIndex.candidates(index, {
      url: 'https://beta.test/img/1',
      host: 'beta.test',
    })));
    assert(onAlpha.has('ALT'));
    assert(onBeta.has('ALT'));

    const onCdn = new Set(toHost(sieveIndex.candidates(index, {
      url: 'https://cdn.media.test/thumbs/1.jpg',
      host: 'cdn.media.test',
    })));
    assert(onCdn.has('IMG_ONLY'));
    assert(onCdn.has('CATCHALL'));

    const empty = sieveIndex.build({});
    assert.deepEqual(toHost(sieveIndex.candidates(empty, {
      url: 'https://example.com/',
      host: 'example.com',
    })), []);
  });
});
