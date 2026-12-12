import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { test } from 'node:test';
import { serveFixtures } from '../e2e/fixtures.mjs';

test('the loopback server serves local fixtures and rejects proxy traffic to other origins', async t => {
  const fixtures = await serveFixtures();
  t.after(() => fixtures.close());

  const local = await fetch(fixtures.origin);
  assert.equal(local.status, 200);
  assert.match(await local.text(), /BAIM media fixtures/);
  const webp = await fetch(fixtures.origin + '/x.webp');
  assert.equal(webp.status, 200);
  assert.equal(webp.headers.get('content-type'), 'image/webp');
  const bytes = Buffer.from(await webp.arrayBuffer());
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
  assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');

  const video = await fetch(`${fixtures.origin}/clip.webm`, { headers: { Range: 'bytes=0-3' } });
  assert.equal(video.status, 206);
  assert.match(video.headers.get('content-range'), /^bytes 0-3\/\d+$/);
  assert.deepEqual(new Uint8Array(await video.arrayBuffer()), new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]));

  const retry = await fetch(`${fixtures.origin}/clip.webm`, { headers: { Range: 'bytes=1000000-' } });
  assert.equal(retry.status, 416);

  const { port } = fixtures;
  for (const virtualUrl of ['http://x.test/', 'http://yx.test/', 'http://frame.test/iframe-inner.html', 'http://nocors.test/large.png']) {
    const req = request({ host: '127.0.0.1', port, path: virtualUrl });
    const resPromise = once(req, 'response');
    req.end();
    const [res] = await resPromise;
    res.resume();
    assert.equal(res.statusCode, 200, `Fixture proxy should serve virtual host ${virtualUrl}.`);
    if (virtualUrl.startsWith('http://nocors.test/')) {
      assert.equal(res.headers['access-control-allow-origin'], undefined,
        'No-CORS fixture must not send Access-Control-Allow-Origin.');
    }
  }

  const csp = await fetch(`${fixtures.origin}/strict-csp.html`);
  assert.equal(csp.status, 200);
  assert.match(csp.headers.get('content-security-policy') || '', /script-src 'none'/);
  assert.match(csp.headers.get('content-security-policy') || '', /worker-src 'none'/);

  const s1Worker = await fetch(`${fixtures.origin}/s1-worker-none.html`);
  assert.equal(s1Worker.status, 200);
  assert.equal(s1Worker.headers.get('content-security-policy'), "worker-src 'none'");

  const s1Default = await fetch(`${fixtures.origin}/s1-default-none.html`);
  assert.equal(s1Default.status, 200);
  assert.match(s1Default.headers.get('content-security-policy') || '', /default-src 'none'/);
  assert.match(s1Default.headers.get('content-security-policy') || '', /worker-src 'none'/);

  fixtures.clearRequests();
  const noExt = await fetch(`${fixtures.origin}/noext-image`, { headers: { Referer: `${fixtures.origin}/w2-features.html` } });
  assert.equal(noExt.status, 200);
  assert.equal(noExt.headers.get('content-type'), 'image/png');
  assert.equal(fixtures.requests.length, 1);
  assert.equal(fixtures.requests[0].pathname, '/noext-image');
  assert.equal(fixtures.requests[0].referer, `${fixtures.origin}/w2-features.html`);

  const feed = await fetch(`${fixtures.origin}/sieve-feed.json`);
  assert.equal(feed.status, 200);
  const feedJson = await feed.json();
  assert(feedJson.N8_ADDED_PUBLIC && feedJson.N8_UPDATED && feedJson.N8_CONFLICT);

  const m3u8 = await fetch(`${fixtures.origin}/hls/clip.m3u8`);
  assert.equal(m3u8.status, 200);
  assert.equal(m3u8.headers.get('content-type'), 'application/vnd.apple.mpegurl');
  assert.match(await m3u8.text(), /#EXTM3U[\s\S]*clip0\.ts/);

  const tsSeg = await fetch(`${fixtures.origin}/hls/clip0.ts`);
  assert.equal(tsSeg.status, 200);
  assert.equal(tsSeg.headers.get('content-type'), 'video/mp2t');
  const tsBytes = new Uint8Array(await tsSeg.arrayBuffer());
  assert(tsBytes.length > 188 && tsBytes[0] === 0x47, 'HLS segment must start with MPEG-TS sync byte 0x47.');

  for (const pagePath of ['/w3-features.html', '/album-n7.html', '/mass-download.html', '/md4-retry.html', '/index.html']) {
    const res = await fetch(`${fixtures.origin}${pagePath}`);
    assert.equal(res.status, 200, `Fixture ${pagePath} should serve HTTP 200.`);
    assert.match(res.headers.get('content-type') || '', /text\/html/);
  }

  fixtures.setMdFail(true);
  const headOk = await fetch(`${fixtures.origin}/md-fail-once.png`, { method: 'HEAD' });
  assert.equal(headOk.status, 200);
  const getFail = await fetch(`${fixtures.origin}/md-fail-once.png`);
  assert.equal(getFail.status, 404);
  fixtures.setMdFail(false);
  const getOk = await fetch(`${fixtures.origin}/md-fail-once.png`);
  assert.equal(getOk.status, 200);
  assert.equal(getOk.headers.get('content-type'), 'image/png');

  fixtures.setMdFailUrl('/album-two.png?n7=2');
  const failUrlHead = await fetch(`${fixtures.origin}/album-two.png?n7=2`, { method: 'HEAD' });
  assert.equal(failUrlHead.status, 200);
  const failUrlGet = await fetch(`${fixtures.origin}/album-two.png?n7=2`);
  assert.equal(failUrlGet.status, 404);
  fixtures.setMdFailUrl('');
  const failUrlOk = await fetch(`${fixtures.origin}/album-two.png?n7=2`);
  assert.equal(failUrlOk.status, 200);

  const externalRequest = request({ host: '127.0.0.1', port, path: 'http://example.invalid/' });
  const externalResponse = once(externalRequest, 'response');
  externalRequest.end();
  const [blocked] = await externalResponse;
  blocked.resume();
  assert.equal(blocked.statusCode, 403);

  const tunnelRequest = request({
    host: '127.0.0.1', port, method: 'CONNECT', path: 'example.invalid:443',
  });
  const tunnelResponse = once(tunnelRequest, 'connect');
  tunnelRequest.end();
  const [tunnelBlocked, socket] = await tunnelResponse;
  socket.destroy();
  assert.equal(tunnelBlocked.statusCode, 403);
});
