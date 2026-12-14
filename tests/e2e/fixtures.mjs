import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { deflateSync } from 'node:zlib';

const routes = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/album.html': ['album.html', 'text/html; charset=utf-8'],
  '/album-n7.html': ['album-n7.html', 'text/html; charset=utf-8'],
  '/sieve-compat.html': ['sieve-compat.html', 'text/html; charset=utf-8'],
  '/w1-media.html': ['w1-media.html', 'text/html; charset=utf-8'],
  '/w2-features.html': ['w2-features.html', 'text/html; charset=utf-8'],
  '/w3-features.html': ['w3-features.html', 'text/html; charset=utf-8'],
  '/q4-isolation.html': ['q4-isolation.html', 'text/html; charset=utf-8'],
  '/v2-w1.html': ['v2-w1.html', 'text/html; charset=utf-8'],
  '/mass-download.html': ['mass-download.html', 'text/html; charset=utf-8'],
  '/md-albums.html': ['md-albums.html', 'text/html; charset=utf-8'],
  '/q6-alter.html': ['q6-alter.html', 'text/html; charset=utf-8'],
  '/md4-retry.html': ['md4-retry.html', 'text/html; charset=utf-8'],
  '/md-fail-once.png': ['large.png', 'image/png'],
  '/cookie-download.png': ['large.png', 'image/png'],
  '/album3.html': ['album3.html', 'text/html; charset=utf-8'],
  '/iframes.html': ['iframes.html', 'text/html; charset=utf-8'],
  '/iframe-inner.html': ['iframe-inner.html', 'text/html; charset=utf-8'],
  '/strict-csp.html': ['strict-csp.html', 'text/html; charset=utf-8'],
  '/s1-worker-none.html': ['s1-csp-hls.html', 'text/html; charset=utf-8'],
  '/s1-default-none.html': ['s1-csp-hls.html', 'text/html; charset=utf-8'],
  '/thumb.png': ['thumb.png', 'image/png'],
  '/x.webp': ['x.webp', 'image/webp'],
  '/large.png': ['large.png', 'image/png'],
  '/noext-image': ['large.png', 'image/png'],
  '/album-one.png': ['album-one.png', 'image/png'],
  '/album-two.png': ['album-two.png', 'image/png'],
  '/clip.webm': ['clip.webm', 'video/webm'],
  '/silent.mp3': ['silent.mp3', 'audio/mpeg'],
  '/hls/master.m3u8': ['hls/master.m3u8', 'application/vnd.apple.mpegurl'],
  '/hls/high.m3u8': ['hls/high.m3u8', 'application/vnd.apple.mpegurl'],
  '/hls/high0.ts': ['hls/high0.ts', 'video/mp2t'],
  '/hls/clip.m3u8': ['hls/clip.m3u8', 'application/vnd.apple.mpegurl'],
  '/hls/clip0.ts': ['hls/clip0.ts', 'video/mp2t'],
  '/favicon.ico': ['thumb.png', 'image/png'],
};

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    tbl[n] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

let cached120MpPng;
function build120MpPng() {
  if (cached120MpPng) return cached120MpPng;
  const width = 12_000;
  const height = 10_000;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 1; // 1-bit grayscale
  ihdr[9] = 0;
  const rowBytes = 1 + Math.ceil(width / 8);
  const raw = Buffer.alloc(rowBytes * height); // all zeros -> ~14.6 KB deflated
  const idat = deflateSync(raw, { level: 6 });
  cached120MpPng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  return cached120MpPng;
}

const wideSvgBody = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="70000" height="1"></svg>');

const fixtureSieveFeed = Buffer.from(JSON.stringify({
  '2026-12-06': { link: '^sieve_date$' },
  _N8_ADDED: { link: '^n8-added\\.invalid/(\\d+)$', to: 'https://n8-added.invalid/$1.png' },
  N8_ADDED_PUBLIC: { link: '^n8-public\\.invalid/(\\d+)$', to: 'https://n8-public.invalid/$1.png' },
  N8_UPDATED: { link: '^n8-updated\\.invalid/v2/(\\d+)$', to: 'https://n8-updated.invalid/$1.png' },
  N8_CONFLICT: { link: '^n8-conflict\\.invalid/remote/(\\d+)$', to: 'https://n8-conflict.invalid/$1.png' },
}, null, 2));

const virtualOrigins = new Set([
  'http://x.test',
  'http://yx.test',
  'http://frame.test',
  'http://nocors.test',
]);

const strictCsp =
  "default-src 'none'; script-src 'none'; connect-src 'none'; worker-src 'none'; img-src 'self' data: blob:";

export async function serveFixtures(extraFiles = new Map()) {
  const files = new Map(await Promise.all(Object.entries(routes).map(
    async ([path, [filename, type]]) => [
      path, { type, body: await readFile(new URL(`fixtures/${filename}`, import.meta.url)) },
    ],
  )));
  files.set('/sieve-feed.json', { type: 'application/json; charset=utf-8', body: fixtureSieveFeed });

  const requests = [];
  const openStreams = new Set();
  let albumRefresh;
  let b3SlowGate;
  const mdHops = { active: 0, peak: 0 };
  let mdFailGet = false;
  let mdFailUrl = '';
  let b7ChunkedGets = 0;
  let b7ChunkedBytesSent = 0;
  let b7ChunkedAborted = false;
  let q6HtmlGets = 0;
  let q6OvercapGets = 0;
  let q6OvercapBytesSent = 0;
  let q6OvercapAborted = false;
  const clipWebm = files.get('/clip.webm').body;
  const clipHeaderEnd = clipWebm.indexOf(Buffer.from([0x1f, 0x43, 0xb6, 0x75]));
  const clipHeaderOnly = clipWebm.subarray(0, clipHeaderEnd > 0 ? clipHeaderEnd : 486);

  const server = createServer(async (request, response) => {
    const url = URL.parse(request.url, origin);
    if (!url || (url.origin !== origin && !virtualOrigins.has(url.origin))) {
      response.writeHead(403).end('BAIM fixtures allow loopback only.');
      return;
    }
    if (url.pathname === '/n29') {
      let body = '';
      for await (const chunk of request) body += chunk;
      requests.push({ pathname: url.pathname, method: request.method, headers: request.headers, body });
      response.writeHead(200, { 'Cache-Control': 'no-store' }).end('ok');
      return;
    }
    requests.push({
      method: request.method,
      url: url.href,
      pathname: url.pathname,
      mode: request.headers['sec-fetch-mode'],
      referer: request.headers.referer ?? '',
      cookie: request.headers.cookie ?? '',
    });
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }

    // Q4 cookie routes.
    if (url.pathname === '/set-cookie') {
      const val = url.searchParams.get('val') || 'unset';
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Set-Cookie': `baim_jar=${encodeURIComponent(val)}; Path=/`,
      }).end(`<!doctype html><meta charset="utf-8"><title>Cookie set</title><p id="cookie-val">${val}</p>`);
      return;
    }
    if (url.pathname === '/cookie-resolve') {
      const body = Buffer.from(request.headers.cookie || 'NO_COOKIE', 'utf8');
      response.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': body.length,
      }).end(request.method === 'HEAD' ? undefined : body);
      return;
    }

    // B3 slow-resolve route.
    if (url.pathname === '/b3-slow') {
      if (b3SlowGate) {
        b3SlowGate.onRequest?.();
        await b3SlowGate.promise;
        if (response.destroyed) return;
      }
      const body = Buffer.from('B3_PAGE_BODY', 'utf8');
      response.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Length': body.length,
      }).end(request.method === 'HEAD' ? undefined : body);
      return;
    }

    // B7 copy-image budget fixtures (#599).
    if (url.pathname === '/b7-oversized-100mp.png') {
      const png = build120MpPng();
      response.writeHead(200, {
        'Content-Type': 'image/png',
        'Cache-Control': 'no-store',
        'Content-Length': png.length,
      }).end(request.method === 'HEAD' ? undefined : png);
      return;
    }
    if (url.pathname === '/b7-oversized-chunked.svg') {
      if (request.method === 'HEAD') {
        response.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' }).end();
        return;
      }
      b7ChunkedGets++;
      if (b7ChunkedGets === 1) {
        response.writeHead(200, {
          'Content-Type': 'image/svg+xml',
          'Cache-Control': 'no-store',
          'Content-Length': wideSvgBody.length,
        }).end(wideSvgBody);
        return;
      }
      // GET #2+: stream >50 MiB chunked with NO Content-Length header to exercise streaming cap.
      response.writeHead(200, {
        'Content-Type': 'image/png',
        'Cache-Control': 'no-store',
      });
      openStreams.add(response);
      response.on('close', () => {
        openStreams.delete(response);
        if (!response.writableEnded) b7ChunkedAborted = true;
      });
      const chunk = Buffer.alloc(1024 * 1024);
      for (let i = 0; i < 128; i++) {
        if (response.destroyed || response.writableEnded) {
          b7ChunkedAborted = true;
          break;
        }
        b7ChunkedBytesSent += chunk.length;
        const ok = response.write(chunk);
        if (!ok) await new Promise(r => response.once('drain', r));
        else await new Promise(r => setTimeout(r, 2));
      }
      if (!response.destroyed && !response.writableEnded) response.end();
      openStreams.delete(response);
      return;
    }
    if (url.pathname === '/b7-stalled-video.webm') {
      // Serve WebM metadata header (tracks/dimensions) and stall before first video frame cluster.
      response.writeHead(200, {
        'Content-Type': 'video/webm',
        'Cache-Control': 'no-store',
        'Content-Length': clipWebm.length,
      });
      if (request.method === 'HEAD') {
        response.end();
        return;
      }
      openStreams.add(response);
      response.on('close', () => openStreams.delete(response));
      response.write(clipHeaderOnly);
      return;
    }

    // Q6 alterDownload HTML fallback and 100 MiB limit fixtures.
    if (url.pathname === '/q6-alter-html.png') {
      const large = files.get('/large.png');
      if (request.method === 'HEAD') {
        response.writeHead(200, {
          'Content-Type': 'image/png',
          'Cache-Control': 'no-store',
          'Content-Length': large.body.length,
        }).end();
        return;
      }
      q6HtmlGets++;
      if (q6HtmlGets === 2) {
        const htmlBody = Buffer.from('<!doctype html><meta charset="utf-8"><title>Blocked</title><p>HTML error</p>', 'utf8');
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Length': htmlBody.length,
        }).end(htmlBody);
        return;
      }
      response.writeHead(200, {
        'Content-Type': 'image/png',
        'Cache-Control': 'no-store',
        'Content-Length': large.body.length,
      }).end(large.body);
      return;
    }
    if (url.pathname === '/md-lazy') {
      response.writeHead(200, { 'Content-Type': 'text/html' }).end('album');
      return;
    }
    if (url.pathname.startsWith('/md-hop/')) {
      mdHops.peak = Math.max(mdHops.peak, ++mdHops.active);
      response.once('close', () => mdHops.active--);
      setTimeout(() => response.writeHead(200, { 'Content-Type': 'text/html' })
        .end(url.pathname.split('/').pop()), 80);
      return;
    }
    if (url.pathname.startsWith('/md8-')) {
      const png = files.get('/large.png').body;
      const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'image/png' };
      if (request.method === 'HEAD') {
        response.writeHead(200, { ...headers, 'Content-Length': png.length }).end();
      } else if (request.headers['sec-fetch-mode'] !== 'cors') {
        const html = url.pathname === '/md8-html.png';
        response.writeHead(html ? 200 : 403, { ...headers, 'Content-Type': 'text/html' }).end('<html>Blocked</html>');
      } else {
        const bytes = url.pathname === '/md8-limit.png' ? Buffer.alloc(10 * 1024 * 1024 + 1) : png;
        response.writeHead(200, { ...headers, 'Content-Length': bytes.length }).end(bytes);
      }
      return;
    }
    if (url.pathname === '/q6-alter-overcap.png') {
      const large = files.get('/large.png');
      if (request.method === 'HEAD') {
        response.writeHead(200, {
          'Content-Type': 'image/png',
          'Cache-Control': 'no-store',
          'Content-Length': large.body.length,
        }).end();
        return;
      }
      q6OvercapGets++;
      if (q6OvercapGets === 1) {
        response.writeHead(200, {
          'Content-Type': 'image/png',
          'Cache-Control': 'no-store',
          'Content-Length': large.body.length,
        }).end(large.body);
        return;
      }
      if (q6OvercapGets === 2) {
        const errBody = Buffer.from('Blocked by WAF', 'utf8');
        response.writeHead(403, {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Length': errBody.length,
        }).end(errBody);
        return;
      }
      // GET #3+: advertise 100 MiB + 1 byte (> the 100 MiB alterDownload fallback limit) and stream gently so client aborts pre-body.
      const declaredBytes = 100 * 1024 * 1024 + 1;
      response.writeHead(200, {
        'Content-Type': 'image/png',
        'Cache-Control': 'no-store',
        'Content-Length': String(declaredBytes),
      });
      response.flushHeaders();
      openStreams.add(response);
      response.on('close', () => {
        openStreams.delete(response);
        if (!response.writableEnded) q6OvercapAborted = true;
      });
      const chunk = Buffer.alloc(64 * 1024);
      for (let i = 0; i < 16; i++) {
        if (response.destroyed || response.writableEnded) {
          q6OvercapAborted = true;
          break;
        }
        q6OvercapBytesSent += chunk.length;
        const ok = response.write(chunk);
        if (!ok) await new Promise(r => response.once('drain', r));
        else await new Promise(r => setTimeout(r, 25));
      }
      if (!response.destroyed && !response.writableEnded) response.destroy();
      openStreams.delete(response);
      return;
    }

    // B6 preload candidate images (/b6-img/<n>.png).
    if (url.pathname.startsWith('/b6-img/')) {
      const thumb = files.get('/thumb.png');
      response.writeHead(200, {
        'Content-Type': thumb.type,
        'Cache-Control': 'no-store',
        'Content-Length': thumb.body.length,
      }).end(request.method === 'HEAD' ? undefined : thumb.body);
      return;
    }

    const file = extraFiles.get(url.pathname) ?? files.get(url.pathname);
    if (!file) {
      response.writeHead(404).end();
      return;
    }
    if (url.pathname === '/md-fail-once.png' && request.method === 'GET' && mdFailGet) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Simulated MD4 failure');
      return;
    }
    if (mdFailUrl && request.method === 'GET' && url.href.includes(mdFailUrl)) {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Simulated MD2 failure');
      return;
    }
    if (url.pathname === '/album.html' && request.method === 'GET' && albumRefresh) {
      if (albumRefresh.initialRequestSeen) await albumRefresh.promise;
      else albumRefresh.initialRequestSeen = true;
      if (response.destroyed) return;
    }
    const { type, body } = file;
    response.setHeader('Content-Type', type);
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Accept-Ranges', 'bytes');
    if (url.pathname === '/strict-csp.html' || url.pathname === '/s1-default-none.html') {
      response.setHeader('Content-Security-Policy', strictCsp);
    } else if (url.pathname === '/s1-worker-none.html') {
      response.setHeader('Content-Security-Policy', "worker-src 'none'");
    }

    // Firefox uses a single byte range when requesting the WebM resource.
    if (request.headers.range) {
      const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range);
      const start = range ? Number(range[1]) : body.length;
      const end = range?.[2] ? Math.min(Number(range[2]), body.length - 1) : body.length - 1;
      if (start > end) {
        response.writeHead(416, { 'Content-Range': `bytes */${body.length}` }).end();
        return;
      }
      response.writeHead(206, {
        'Content-Length': end - start + 1,
        'Content-Range': `bytes ${start}-${end}/${body.length}`,
      }).end(request.method === 'HEAD' ? undefined : body.subarray(start, end + 1));
      return;
    }

    response.writeHead(200, { 'Content-Length': body.length })
      .end(request.method === 'HEAD' ? undefined : body);
  });

  // This server doubles as Firefox's HTTP/HTTPS proxy and never opens an upstream connection.
  server.on('connect', (_request, socket) => {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  return {
    origin,
    port,
    requests,
    mdHops,
    clearRequests() {
      requests.length = 0;
    },
    setMdFail(fail) {
      mdFailGet = Boolean(fail);
    },
    setMdFailUrl(substring) {
      mdFailUrl = String(substring || '');
    },
    resetB7() {
      b7ChunkedGets = 0;
      b7ChunkedBytesSent = 0;
      b7ChunkedAborted = false;
    },
    getB7Stats() {
      return {
        gets: b7ChunkedGets,
        bytesSent: b7ChunkedBytesSent,
        aborted: b7ChunkedAborted,
      };
    },
    resetQ6Alter() {
      q6HtmlGets = 0;
      q6OvercapGets = 0;
      q6OvercapBytesSent = 0;
      q6OvercapAborted = false;
    },
    getQ6AlterStats() {
      return {
        htmlGets: q6HtmlGets,
        overcapGets: q6OvercapGets,
        overcapBytesSent: q6OvercapBytesSent,
        overcapAborted: q6OvercapAborted,
      };
    },
    deferB3Resolve(onRequest) {
      const gate = { ...Promise.withResolvers(), onRequest };
      b3SlowGate = gate;
      return () => {
        if (b3SlowGate === gate) b3SlowGate = undefined;
        gate.resolve();
      };
    },
    deferAlbumRefresh() {
      const gate = { ...Promise.withResolvers(), initialRequestSeen: false };
      albumRefresh = gate;
      return () => {
        if (albumRefresh === gate) albumRefresh = undefined;
        gate.resolve();
      };
    },
    async close() {
      albumRefresh?.resolve();
      b3SlowGate?.resolve();
      for (const stream of openStreams) stream.destroy();
      openStreams.clear();
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
