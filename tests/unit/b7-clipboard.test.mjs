import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import vm from 'node:vm';
import { SRC_DIR } from './helpers/load-shared.mjs';

const MAX_COPY_BYTES = 52_428_800; // 50 MiB (SPEC §12.2 B7)
const MAX_COPY_PIXELS = 100_000_000; // 100 MP (SPEC §12.2 B7)
const VIDEO_SEEK_TIMEOUT_MS = 3_000; // 3 s (SPEC §12.2 B7)
const FRAME_CAPTURE_TIMEOUT_MS = 5_000; // 5 s (SPEC §12.2 B10)

function makePngBytes(width, height) {
  const buf = new Uint8Array(33);
  buf.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const dv = new DataView(buf.buffer);
  dv.setUint32(8, 13, false); // IHDR length
  buf.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  dv.setUint32(16, width, false);
  dv.setUint32(20, height, false);
  buf[24] = 8; // bit depth
  buf[25] = 6; // RGBA
  return buf;
}

function makeJpegBytes(width, height, { marker = 0xc0, exifPad = 128, fillFF = 4 } = {}) {
  const app1Len = 2 + exifPad;
  const sofLen = 11;
  const total = 2 + 2 + app1Len + fillFF + 2 + sofLen + 2;
  const buf = new Uint8Array(total);
  const dv = new DataView(buf.buffer);
  let p = 0;
  buf[p++] = 0xff; buf[p++] = 0xd8; // SOI
  buf[p++] = 0xff; buf[p++] = 0xe1; // APP1 (EXIF)
  dv.setUint16(p, app1Len, false); p += 2;
  p += exifPad;
  for (let i = 0; i < fillFF; i++) buf[p++] = 0xff; // 0xFF fill bytes before marker
  buf[p++] = 0xff; buf[p++] = marker; // SOF0/SOF2
  dv.setUint16(p, sofLen, false); p += 2;
  buf[p++] = 8; // precision
  dv.setUint16(p, height, false); p += 2;
  dv.setUint16(p, width, false); p += 2;
  buf[p++] = 3; // components
  p += 3;
  buf[p++] = 0xff; buf[p++] = 0xd9; // EOI
  return buf;
}

function makeWebpVp8Bytes(width, height) {
  const buf = new Uint8Array(30);
  const dv = new DataView(buf.buffer);
  buf.set(new TextEncoder().encode('RIFF'), 0);
  dv.setUint32(4, 22, true);
  buf.set(new TextEncoder().encode('WEBP'), 8);
  buf.set(new TextEncoder().encode('VP8 '), 12);
  dv.setUint32(16, 10, true);
  buf[20] = 0x10; buf[21] = 0x00; buf[22] = 0x00; // frame tag (keyframe)
  buf[23] = 0x9d; buf[24] = 0x01; buf[25] = 0x2a; // VP8 start code
  dv.setUint16(26, width & 0x3fff, true);
  dv.setUint16(28, height & 0x3fff, true);
  return buf;
}

function makeWebpVp8lBytes(width, height) {
  const buf = new Uint8Array(25);
  const dv = new DataView(buf.buffer);
  buf.set(new TextEncoder().encode('RIFF'), 0);
  dv.setUint32(4, 17, true);
  buf.set(new TextEncoder().encode('WEBP'), 8);
  buf.set(new TextEncoder().encode('VP8L'), 12);
  dv.setUint32(16, 5, true);
  buf[20] = 0x2f; // VP8L signature
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  dv.setUint32(21, bits >>> 0, true);
  return buf;
}

function makeWebpVp8xBytes(width, height) {
  const buf = new Uint8Array(30);
  const dv = new DataView(buf.buffer);
  buf.set(new TextEncoder().encode('RIFF'), 0);
  dv.setUint32(4, 22, true);
  buf.set(new TextEncoder().encode('WEBP'), 8);
  buf.set(new TextEncoder().encode('VP8X'), 12);
  dv.setUint32(16, 10, true);
  const wm1 = width - 1;
  const hm1 = height - 1;
  buf[24] = wm1 & 0xff;
  buf[25] = (wm1 >> 8) & 0xff;
  buf[26] = (wm1 >> 16) & 0xff;
  buf[27] = hm1 & 0xff;
  buf[28] = (hm1 >> 8) & 0xff;
  buf[29] = (hm1 >> 16) & 0xff;
  return buf;
}

function makeGifBytes(width, height) {
  const buf = new Uint8Array(10);
  const dv = new DataView(buf.buffer);
  buf.set(new TextEncoder().encode('GIF89a'), 0);
  dv.setUint16(6, width, true);
  dv.setUint16(8, height, true);
  return buf;
}

function makeBmpBytes(width, height, { core = false } = {}) {
  const buf = new Uint8Array(core ? 26 : 30);
  const dv = new DataView(buf.buffer);
  buf[0] = 0x42; buf[1] = 0x4d; // "BM"
  dv.setUint32(2, buf.length, true);
  dv.setUint32(10, buf.length, true);
  if (core) {
    dv.setUint32(14, 12, true); // BITMAPCOREHEADER
    dv.setUint16(18, width, true);
    dv.setUint16(20, height, true);
  } else {
    dv.setUint32(14, 40, true); // BITMAPINFOHEADER
    dv.setInt32(18, width, true);
    dv.setInt32(22, height, true); // may be negative for top-down BMP
  }
  return buf;
}

function box(type, payload) {
  const out = new Uint8Array(8 + payload.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, out.length, false);
  out.set(new TextEncoder().encode(type), 4);
  out.set(payload, 8);
  return out;
}

function concatBytes(...chunks) {
  const len = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(len);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function makeAvifBytes(width, height) {
  const ftyp = box('ftyp', new TextEncoder().encode('avif\0\0\0\0mif1avif'));
  const ispePayload = new Uint8Array(12);
  const dv = new DataView(ispePayload.buffer);
  dv.setUint32(4, width, false);
  dv.setUint32(8, height, false);
  const ispe = box('ispe', ispePayload);
  const ipco = box('ipco', ispe);
  const iprp = box('iprp', ipco);
  const metaPayload = concatBytes(new Uint8Array(4), iprp); // FullBox version/flags = 0
  const meta = box('meta', metaPayload);
  return concatBytes(ftyp, meta);
}

function makeIcoWithPngBytes(width, height) {
  const png = makePngBytes(width, height);
  const header = new Uint8Array(6 + 16);
  const dv = new DataView(header.buffer);
  dv.setUint16(0, 0, true); // reserved
  dv.setUint16(2, 1, true); // ICO type
  dv.setUint16(4, 1, true); // 1 image entry
  header[6] = width >= 256 ? 0 : width;
  header[7] = height >= 256 ? 0 : height;
  dv.setUint32(14, png.length, true); // bytes in resource
  dv.setUint32(18, header.length, true); // image offset
  return concatBytes(header, png);
}

function createClipboardEnv(overrides = {}) {
  const logs = [];
  const toasts = [];
  const clipboardWrites = [];
  const createdVideos = [];
  const createdCanvases = [];
  const activeTimers = new Map();
  let nextTimerId = 1;
  let createImageBitmapCalls = 0;
  let imageCtorCalls = 0;

  const fakeConsole = {
    log: (...a) => logs.push({ level: 'log', args: a }),
    info: (...a) => logs.push({ level: 'info', args: a }),
    warn: (...a) => logs.push({ level: 'warn', args: a }),
    error: (...a) => logs.push({ level: 'error', args: a }),
  };

  function makeFakeCanvas() {
    const canvas = {
      width: 0,
      height: 0,
      drawImageCalls: [],
      getContext() {
        return {
          drawImage(...args) {
            canvas.drawImageCalls.push(args);
          },
        };
      },
      toBlob(cb, type = 'image/png') {
        if (overrides.canvasToBlob) return overrides.canvasToBlob(canvas, cb, type);
        const w = canvas.width || 64;
        const h = canvas.height || 64;
        cb(new Blob([makePngBytes(w, h)], { type: 'image/png' }));
      },
    };
    createdCanvases.push(canvas);
    return canvas;
  }

  function makeFakeVideo() {
    const listeners = new Map();
    const video = {
      tagName: 'VIDEO',
      localName: 'video',
      src: '',
      currentSrc: '',
      crossOrigin: '',
      preload: '',
      muted: false,
      playsInline: false,
      readyState: 0,
      currentTime: 0,
      videoWidth: 0,
      videoHeight: 0,
      loadCalls: 0,
      removedAttrs: [],
      paused: true,
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatch(type, ev = {}) {
        for (const fn of [...(listeners.get(type) || [])]) fn(ev);
      },
      removeAttribute(attr) {
        this.removedAttrs.push(attr);
        if (attr === 'src') this.src = '';
      },
      load() {
        this.loadCalls++;
      },
      get listenerCount() {
        let total = 0;
        for (const set of listeners.values()) total += set.size;
        return total;
      },
    };
    createdVideos.push(video);
    return video;
  }

  class FakeClipboardItem {
    constructor(items) {
      this.items = items;
    }
  }

  class FakeImage {
    constructor() {
      imageCtorCalls++;
      this.naturalWidth = 0;
      this.naturalHeight = 0;
      this.onload = null;
      this.onerror = null;
      if (overrides.onImageCtor) overrides.onImageCtor(this);
    }
    set src(val) {
      this._src = val;
      if (overrides.onImageSrc) overrides.onImageSrc(this, val);
    }
    get src() {
      return this._src;
    }
  }

  const fakeSetTimeout = (fn, ms = 0, ...args) => {
    const id = nextTimerId++;
    const entry = { id, fn, ms: Number(ms) || 0, args, cleared: false };
    activeTimers.set(id, entry);
    if (!overrides.manualTimers) {
      entry.real = setTimeout(() => {
        activeTimers.delete(id);
        if (!entry.cleared) fn(...args);
      }, Math.min(entry.ms, 5));
    }
    return id;
  };

  const fakeClearTimeout = id => {
    const entry = activeTimers.get(id);
    if (entry) {
      entry.cleared = true;
      if (entry.real) clearTimeout(entry.real);
      activeTimers.delete(id);
    }
  };

  const ctx = vm.createContext({
    console: fakeConsole,
    setTimeout: fakeSetTimeout,
    clearTimeout: fakeClearTimeout,
    URL,
    Blob,
    Response,
    Headers,
    ReadableStream,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    Uint16Array,
    Uint32Array,
    Int32Array,
    DataView,
    ArrayBuffer,
    AbortController,
    AbortSignal,
    DOMException,
    Promise,
    Error,
    TypeError,
    RangeError,
    Number,
    Math,
    Object,
    Array,
    String,
    RegExp,
    Set,
    Map,
    crypto: globalThis.crypto,
    location: new URL('http://127.0.0.1/'),
    ClipboardItem: FakeClipboardItem,
    Image: FakeImage,
    createImageBitmap: async blob => {
      createImageBitmapCalls++;
      if (overrides.createImageBitmap) return overrides.createImageBitmap(blob);
      return { width: 64, height: 64, close() {} };
    },
    fetch: async (url, init) => {
      if (overrides.fetch) return overrides.fetch(url, init);
      throw new Error(`Unexpected fetch in clipboard unit test: ${url}`);
    },
    document: {
      createElement(tag) {
        const lower = String(tag).toLowerCase();
        if (lower === 'canvas') return makeFakeCanvas();
        if (lower === 'video') return makeFakeVideo();
        return { tagName: lower.toUpperCase() };
      },
      createElementNS(_ns, tag) {
        return this.createElement(tag);
      },
    },
    navigator: {
      clipboard: {
        write: async items => {
          clipboardWrites.push(items);
        },
        writeText: async text => {
          clipboardWrites.push(text);
        },
      },
    },
    browser: {
      i18n: {
        getMessage: key => (key === 'COPY_IMG_FAIL' ? 'Failed to copy image' : `LOC:${key}`),
      },
    },
  });
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  // Support Blob object URLs in VM if Image fallback is ever invoked.
  ctx.URL = Object.assign(function WrappedURL(...a) { return new URL(...a); }, {
    createObjectURL: () => 'blob:http://127.0.0.1/fake-obj-url',
    revokeObjectURL: () => {},
  });

  const lifecycleTimers = new Set();
  for (const rel of ['shared/ns.js', 'content/core/state.js', 'content/core/i18n.js', 'content/util/clipboard.js']) {
    const full = join(SRC_DIR, rel);
    vm.runInContext(readFileSync(full, 'utf8'), ctx, { filename: full });
  }

  ctx.BAIM.content.lifecycle = {
    timeout(fn, ms) {
      const id = fakeSetTimeout(fn, ms);
      lifecycleTimers.add(id);
      return id;
    },
    clearAll() {
      for (const id of lifecycleTimers) fakeClearTimeout(id);
      lifecycleTimers.clear();
    },
  };
  ctx.BAIM.pvi.showMsg = msg => toasts.push(String(msg));
  ctx.BAIM.pvi.showToast = msg => toasts.push(String(msg));
  ctx.BAIM.pvi.showMessage = msg => toasts.push(String(msg));
  ctx.BAIM.content.toast = { show: msg => toasts.push(String(msg)) };

  return {
    ctx,
    clipboard: ctx.BAIM.content.clipboard,
    runtime: ctx.BAIM.content,
    pvi: ctx.BAIM.pvi,
    logs,
    toasts,
    clipboardWrites,
    createdVideos,
    createdCanvases,
    activeTimers,
    getDecodeCalls: () => ({ createImageBitmapCalls, imageCtorCalls }),
    flushTimersMatching(ms) {
      for (const [id, entry] of [...activeTimers.entries()]) {
        if (entry.ms === ms && !entry.cleared) {
          activeTimers.delete(id);
          entry.fn(...entry.args);
        }
      }
    },
  };
}

describe('B7 & B10 clipboard budgets, pre-decode dimension checks, and deadlines', () => {
  test('B7: clipboard LIMITS match SPEC §12.2 (50 MiB, 100 MP, 3 s seek, 5 s capture)', () => {
    const { clipboard } = createClipboardEnv();
    assert.equal(clipboard.LIMITS.MAX_COPY_BYTES, MAX_COPY_BYTES);
    assert.equal(clipboard.LIMITS.MAX_COPY_PIXELS, MAX_COPY_PIXELS);
    assert.equal(clipboard.LIMITS.VIDEO_SEEK_TIMEOUT_MS, VIDEO_SEEK_TIMEOUT_MS);
    assert.equal(clipboard.LIMITS.FRAME_CAPTURE_TIMEOUT_MS, FRAME_CAPTURE_TIMEOUT_MS);
  });

  test('B7 (F76): readImageDimensions parses PNG, JPEG, WebP (VP8/VP8L/VP8X), GIF, BMP, AVIF, ICO, SVG and fails closed on corrupt bytes', async () => {
    const { clipboard } = createClipboardEnv();
    const cases = [
      ['PNG normal', new Blob([makePngBytes(640, 360)], { type: 'image/png' }), 640, 360],
      ['PNG 120 MP', new Blob([makePngBytes(12_000, 10_000)], { type: 'image/png' }), 12_000, 10_000],
      ['JPEG SOF0 with EXIF+0xFF fill', new Blob([makeJpegBytes(800, 600, { marker: 0xc0 })], { type: 'image/jpeg' }), 800, 600],
      ['JPEG SOF2 oversized', new Blob([makeJpegBytes(15_000, 10_000, { marker: 0xc2 })], { type: 'image/jpeg' }), 15_000, 10_000],
      ['WebP VP8', new Blob([makeWebpVp8Bytes(1024, 768)], { type: 'image/webp' }), 1024, 768],
      ['WebP VP8L', new Blob([makeWebpVp8lBytes(12_000, 10_000)], { type: 'image/webp' }), 12_000, 10_000],
      ['WebP VP8X', new Blob([makeWebpVp8xBytes(20_000, 6_000)], { type: 'image/webp' }), 20_000, 6_000],
      ['GIF89a', new Blob([makeGifBytes(12_000, 9_000)], { type: 'image/gif' }), 12_000, 9_000],
      ['BMP INFO positive height', new Blob([makeBmpBytes(1920, 1080)], { type: 'image/bmp' }), 1920, 1080],
      ['BMP INFO negative top-down height', new Blob([makeBmpBytes(12_000, -10_000)], { type: 'image/bmp' }), 12_000, 10_000],
      ['BMP CORE', new Blob([makeBmpBytes(320, 240, { core: true })], { type: 'image/bmp' }), 320, 240],
      ['AVIF ispe', new Blob([makeAvifBytes(12_000, 10_000)], { type: 'image/avif' }), 12_000, 10_000],
      ['ICO embedded PNG', new Blob([makeIcoWithPngBytes(12_000, 10_000)], { type: 'image/x-icon' }), 12_000, 10_000],
      ['SVG px attributes', new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="12000" height="10000"></svg>'], { type: 'image/svg+xml' }), 12_000, 10_000],
      ['SVG viewBox', new Blob(['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600"></svg>'], { type: 'image/svg+xml' }), 800, 600],
    ];

    for (const [label, blob, expectedW, expectedH] of cases) {
      const dims = await clipboard.readImageDimensions(blob);
      assert(dims && dims.width === expectedW && dims.height === expectedH,
        `B7/F76: ${label} expected ${expectedW}x${expectedH}, got ${JSON.stringify(dims)}`);
    }

    const corrupt = await clipboard.readImageDimensions(new Blob([new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8])], { type: 'image/png' }));
    assert.equal(corrupt, null, 'B7/F76: Unreadable binary header must return null.');
  });

  test('B7 (F76): imgToPngBlob rejects >100 MP images and corrupt binaries pre-decode with 0 createImageBitmap/Image calls', async () => {
    const oversizedPayloads = [
      ['PNG 120 MP', makePngBytes(12_000, 10_000), 'image/png'],
      ['JPEG 150 MP', makeJpegBytes(15_000, 10_000), 'image/jpeg'],
      ['WebP VP8X 120 MP', makeWebpVp8xBytes(20_000, 6_000), 'image/webp'],
      ['GIF 108 MP', makeGifBytes(12_000, 9_000), 'image/gif'],
      ['BMP top-down 120 MP', makeBmpBytes(12_000, -10_000), 'image/bmp'],
      ['AVIF 120 MP', makeAvifBytes(12_000, 10_000), 'image/avif'],
      ['Corrupt non-SVG binary', new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x00, 0x01]), 'image/jpeg'],
    ];

    for (const [label, bytes, contentType] of oversizedPayloads) {
      const env = createClipboardEnv({
        fetch: async () => new Response(bytes, { status: 200, headers: { 'Content-Type': contentType } }),
      });
      await assert.rejects(
        () => env.clipboard.imgToPngBlob('http://127.0.0.1/test-img'),
        err => err instanceof Error,
        `B7/F76: ${label} must be rejected.`,
      );
      const calls = env.getDecodeCalls();
      assert.equal(calls.createImageBitmapCalls, 0, `B7/F76: ${label} must not call createImageBitmap before dimension check.`);
      assert.equal(calls.imageCtorCalls, 0, `B7/F76: ${label} must not invoke Image decode before dimension check.`);
    }

    // Live <img> with oversized natural dimensions (>100 MP) rejects before canvas allocation or fetch.
    let fetchCalledForOversizedImg = false;
    const liveOverEnv = createClipboardEnv({
      fetch: async () => {
        fetchCalledForOversizedImg = true;
        return new Response(makePngBytes(64, 64), { status: 200, headers: { 'Content-Type': 'image/png' } });
      },
    });
    liveOverEnv.pvi.IMG = {
      tagName: 'IMG',
      localName: 'img',
      complete: true,
      naturalWidth: 12_000,
      naturalHeight: 10_000,
      currentSrc: 'http://127.0.0.1/live-over.png',
      src: 'http://127.0.0.1/live-over.png',
    };
    await assert.rejects(() => liveOverEnv.clipboard.imgToPngBlob('http://127.0.0.1/live-over.png'));
    assert.equal(liveOverEnv.createdCanvases.length, 0, 'B7: >100 MP live <img> must reject before allocating canvas.');
    assert.equal(fetchCalledForOversizedImg, false, 'B7: >100 MP budget error must not fall through to fetch.');

    // Positive control: valid in-budget fetched JPEG decodes cleanly to PNG Blob.
    const validEnv = createClipboardEnv({
      fetch: async () => new Response(makeJpegBytes(64, 64), {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg' },
      }),
    });
    const okPng = await validEnv.clipboard.imgToPngBlob('http://127.0.0.1/ok.jpg');
    assert(okPng instanceof Blob && okPng.size > 0 && okPng.type === 'image/png',
      `B7: Positive control valid JPEG should return a PNG Blob, got ${okPng?.type} (${okPng?.size})`);
    assert.equal(validEnv.getDecodeCalls().createImageBitmapCalls, 1,
      'B7: Positive control valid JPEG should decode once after passing header check.');
  });

  test('B7: imgToPngBlob enforces 50 MiB cap on both Content-Length header and chunked stream without Content-Length', async () => {
    // 1. Content-Length pre-check rejects before reading body.
    let readerOpened = false;
    let bodyRead = false;
    const clEnv = createClipboardEnv({
      fetch: async () => ({
        ok: true,
        status: 200,
        headers: new Headers({
          'Content-Type': 'image/png',
          'Content-Length': String(MAX_COPY_BYTES + 1),
        }),
        body: {
          getReader() {
            readerOpened = true;
            return {
              async read() {
                bodyRead = true;
                return { done: false, value: new Uint8Array(1024) };
              },
              async cancel() {},
            };
          },
        },
      }),
    });
    await assert.rejects(() => clEnv.clipboard.imgToPngBlob('http://127.0.0.1/oversized.png'));
    assert.equal(readerOpened, false, 'B7: Content-Length > 50 MiB must reject without opening a stream reader.');
    assert.equal(bodyRead, false, 'B7: Content-Length > 50 MiB must reject without streaming the body.');

    // 2. Chunked stream without Content-Length cancels reader and aborts signal once >50 MiB.
    let streamCanceled = false;
    let signalAborted = false;
    let chunksPulled = 0;
    const chunkedEnv = createClipboardEnv({
      fetch: async (_url, init) => {
        init?.signal?.addEventListener('abort', () => { signalAborted = true; });
        const chunk = new Uint8Array(1024 * 1024); // 1 MiB
        return new Response(new ReadableStream({
          pull(controller) {
            chunksPulled++;
            if (chunksPulled > 60) {
              controller.close();
              return;
            }
            controller.enqueue(chunk);
          },
          cancel() {
            streamCanceled = true;
          },
        }), { status: 200, headers: { 'Content-Type': 'image/png' } });
      },
    });
    await assert.rejects(() => chunkedEnv.clipboard.imgToPngBlob('http://127.0.0.1/chunked.png'));
    assert.equal(streamCanceled || signalAborted, true,
      'B7: Chunked stream > 50 MiB must cancel the reader or abort the fetch.');
    assert(chunksPulled <= 53,
      `B7: Chunked stream should stop right after crossing 50 MiB, pulled ${chunksPulled} MiB chunks.`);
  });

  test('B7 (F77): vidToPngBlob rejects stalled seek at exact 3000 ms even after lifecycle timers clear, and cleans up offscreen video', async () => {
    const env = createClipboardEnv({ manualTimers: true });
    const stalledLiveVideo = {
      tagName: 'VIDEO',
      localName: 'video',
      readyState: 1, // HAVE_METADATA (< HAVE_CURRENT_DATA)
      currentTime: 0,
      currentSrc: 'http://127.0.0.1/stalled.webm',
      src: 'http://127.0.0.1/stalled.webm',
      videoWidth: 320,
      videoHeight: 180,
    };

    let earlyErr = null;
    const pending = env.clipboard.vidToPngBlob(stalledLiveVideo);
    pending.catch(err => { earlyErr = err; });
    await new Promise(r => setImmediate(r));

    assert.equal(earlyErr, null, `B7: vidToPngBlob rejected prematurely: ${earlyErr?.stack || earlyErr}`);
    assert.equal(env.createdVideos.length, 1, 'B7: readyState < 2 video must spawn an offscreen video fallback.');
    const seekTimer = [...env.activeTimers.values()].find(t => t.ms === VIDEO_SEEK_TIMEOUT_MS);
    assert(seekTimer, `B7: vidToPngBlob must register an exact ${VIDEO_SEEK_TIMEOUT_MS} ms timeout.`);

    // F77: Clearing lifecycle timers (simulating content/main.js deinit/reinit) must NOT clear the seek deadline.
    env.runtime.lifecycle.clearAll();
    assert.equal(seekTimer.cleared, false, 'B7/F77: Seek deadline must not be cleared by lifecycle teardown.');

    env.flushTimersMatching(VIDEO_SEEK_TIMEOUT_MS);
    await assert.rejects(pending, err => err instanceof Error);

    const offscreen = env.createdVideos[0];
    assert.equal(offscreen.src, '', 'B7/F77: Offscreen video src must be cleared in finally.');
    assert(offscreen.loadCalls >= 1 || offscreen.removedAttrs.includes('src'),
      'B7/F77: Offscreen video must be torn down after timeout.');
    assert.equal(offscreen.listenerCount, 0, 'B7/F77: Offscreen video event listeners must be removed after timeout.');

    // Video exceeding 100 MP rejects before allocating a canvas.
    const overVidEnv = createClipboardEnv();
    await assert.rejects(() => overVidEnv.clipboard.vidToPngBlob({
      tagName: 'VIDEO',
      localName: 'video',
      readyState: 2,
      currentTime: 1,
      currentSrc: 'http://127.0.0.1/huge.webm',
      src: 'http://127.0.0.1/huge.webm',
      videoWidth: 12_000,
      videoHeight: 10_000,
    }));
    assert.equal(overVidEnv.createdCanvases.length, 0, 'B7: >100 MP video must reject before allocating canvas.');
  });

  test('B10 & B7 (F77): captureFrameToPng enforces 5000 ms deadline across lifecycle clear, validates PNG/budget, and copyImg uses it first', async () => {
    // 1. 5000 ms deadline survives lifecycle clear (F77).
    const timeoutEnv = createClipboardEnv({ manualTimers: true });
    const pendingCapture = timeoutEnv.clipboard.captureFrameToPng(new Promise(() => {}));
    await new Promise(r => setImmediate(r));
    const captureTimer = [...timeoutEnv.activeTimers.values()].find(t => t.ms === FRAME_CAPTURE_TIMEOUT_MS);
    assert(captureTimer, `B10: captureFrameToPng must register an exact ${FRAME_CAPTURE_TIMEOUT_MS} ms timeout.`);
    timeoutEnv.runtime.lifecycle.clearAll();
    assert.equal(captureTimer.cleared, false, 'B10/F77: Capture deadline must survive lifecycle teardown.');
    timeoutEnv.flushTimersMatching(FRAME_CAPTURE_TIMEOUT_MS);
    await assert.rejects(pendingCapture);

    // 2. Oversized PNG returned by captureFrame is rejected, logged with [BAIM clipboard], and triggers COPY_IMG_FAIL toast.
    const overEnv = createClipboardEnv();
    overEnv.runtime.video = {
      captureFrame: async () => ({
        blob: new Blob([makePngBytes(12_000, 10_000)], { type: 'image/png' }),
        width: 12_000,
        height: 10_000,
      }),
    };
    overEnv.pvi.IMG = { tagName: 'IFRAME' };
    await overEnv.clipboard.copyImg();
    assert.equal(overEnv.clipboardWrites.length, 0, 'B10/B7: Over-budget capture must not write to clipboard.');
    assert(
      overEnv.logs.some(entry => entry.args.some(a => String(a).includes('[BAIM clipboard]'))),
      `B7: Over-budget copy must log [BAIM clipboard], saw ${JSON.stringify(overEnv.logs)}`,
    );
    assert(
      overEnv.toasts.some(msg => msg.includes('Failed to copy image')),
      `B7: Over-budget copy must show localized COPY_IMG_FAIL toast, saw ${JSON.stringify(overEnv.toasts)}`,
    );

    // 2b. Over-50 MiB blob returned by captureFrame is also rejected without writing to clipboard.
    const hugeBlobEnv = createClipboardEnv();
    const fakeHugeBlob = new Blob([makePngBytes(320, 180)], { type: 'image/png' });
    Object.defineProperty(fakeHugeBlob, 'size', { value: MAX_COPY_BYTES + 1 });
    hugeBlobEnv.runtime.video = {
      captureFrame: async () => ({ blob: fakeHugeBlob, width: 320, height: 180 }),
    };
    hugeBlobEnv.pvi.IMG = { tagName: 'IFRAME', localName: 'iframe' };
    await hugeBlobEnv.clipboard.copyImg();
    assert.equal(hugeBlobEnv.clipboardWrites.length, 0, 'B10/B7: >50 MiB capture blob must not write to clipboard.');
    assert(
      hugeBlobEnv.toasts.some(msg => msg.includes('Failed to copy image')),
      'B10/B7: >50 MiB capture blob must show localized COPY_IMG_FAIL toast.',
    );

    // 3. Valid in-budget PNG from captureFrame writes PNG to clipboard directly without spawning offscreen video.
    const okEnv = createClipboardEnv();
    const validPng = new Blob([makePngBytes(320, 180)], { type: 'image/png' });
    let captureCalled = 0;
    okEnv.runtime.video = {
      captureFrame: async () => {
        captureCalled++;
        return { blob: validPng, width: 320, height: 180 };
      },
    };
    okEnv.pvi.IMG = { tagName: 'IFRAME' };
    await okEnv.clipboard.copyImg();
    assert.equal(captureCalled, 1, 'B10: copyImg must call runtime.video.captureFrame() first.');
    assert.equal(okEnv.clipboardWrites.length, 1, 'B10: Valid S1 capture must write PNG to clipboard.');
    assert.equal(okEnv.createdVideos.length, 0, 'B10: Successful S1 capture must not spawn offscreen video fallback.');
  });
});
