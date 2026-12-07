import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';

const routes = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/album.html': ['album.html', 'text/html; charset=utf-8'],
  '/album-n7.html': ['album-n7.html', 'text/html; charset=utf-8'],
  '/sieve-compat.html': ['sieve-compat.html', 'text/html; charset=utf-8'],
  '/w1-media.html': ['w1-media.html', 'text/html; charset=utf-8'],
  '/w2-features.html': ['w2-features.html', 'text/html; charset=utf-8'],
  '/w3-features.html': ['w3-features.html', 'text/html; charset=utf-8'],
  '/mass-download.html': ['mass-download.html', 'text/html; charset=utf-8'],
  '/md4-retry.html': ['md4-retry.html', 'text/html; charset=utf-8'],
  '/md-fail-once.png': ['large.png', 'image/png'],
  '/album3.html': ['album3.html', 'text/html; charset=utf-8'],
  '/iframes.html': ['iframes.html', 'text/html; charset=utf-8'],
  '/iframe-inner.html': ['iframe-inner.html', 'text/html; charset=utf-8'],
  '/strict-csp.html': ['strict-csp.html', 'text/html; charset=utf-8'],
  '/s1-worker-none.html': ['s1-csp-hls.html', 'text/html; charset=utf-8'],
  '/s1-default-none.html': ['s1-csp-hls.html', 'text/html; charset=utf-8'],
  '/thumb.png': ['thumb.png', 'image/png'],
  '/large.png': ['large.png', 'image/png'],
  '/noext-image': ['large.png', 'image/png'],
  '/album-one.png': ['album-one.png', 'image/png'],
  '/album-two.png': ['album-two.png', 'image/png'],
  '/clip.webm': ['clip.webm', 'video/webm'],
  '/hls/clip.m3u8': ['hls/clip.m3u8', 'application/vnd.apple.mpegurl'],
  '/hls/clip0.ts': ['hls/clip0.ts', 'video/mp2t'],
  '/favicon.ico': ['thumb.png', 'image/png'],
};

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

export async function serveFixtures() {
  const files = new Map(await Promise.all(Object.entries(routes).map(
    async ([path, [filename, type]]) => [
      path, { type, body: await readFile(new URL(`fixtures/${filename}`, import.meta.url)) },
    ],
  )));
  files.set('/sieve-feed.json', { type: 'application/json; charset=utf-8', body: fixtureSieveFeed });

  const requests = [];
  let albumRefresh;
  let mdFailGet = false;
  let mdFailUrl = '';
  const server = createServer(async (request, response) => {
    const url = URL.parse(request.url, origin);
    if (!url || (url.origin !== origin && !virtualOrigins.has(url.origin))) {
      response.writeHead(403).end('BAIM fixtures allow loopback only.');
      return;
    }
    requests.push({
      method: request.method,
      url: url.href,
      pathname: url.pathname,
      referer: request.headers.referer ?? '',
    });
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    const file = files.get(url.pathname);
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
    clearRequests() {
      requests.length = 0;
    },
    setMdFail(fail) {
      mdFailGet = Boolean(fail);
    },
    setMdFailUrl(substring) {
      mdFailUrl = String(substring || '');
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
      const closed = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
