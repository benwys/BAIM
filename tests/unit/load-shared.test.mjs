import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { loadShared, loadSharedContext } from './helpers/load-shared.mjs';

describe('unit helper: load-shared.mjs VM sandbox', () => {
  test('provides pure non-DOM globals and excludes window, document, browser, and chrome', () => {
    const { context, extraGlobals } = loadSharedContext([
      ctx => {
        ctx.BAIM = {
          hasURL: typeof ctx.URL === 'function',
          hasTextEncoder: typeof ctx.TextEncoder === 'function',
          hasStructuredClone: typeof ctx.structuredClone === 'function',
          hasWindow: 'window' in ctx,
          hasDocument: 'document' in ctx,
          hasBrowser: 'browser' in ctx,
          hasChrome: 'chrome' in ctx,
        };
      },
    ]);
    assert.deepEqual(extraGlobals, []);
    assert.deepEqual(context.BAIM, {
      hasURL: true,
      hasTextEncoder: true,
      hasStructuredClone: true,
      hasWindow: false,
      hasDocument: false,
      hasBrowser: false,
      hasChrome: false,
    });
  });

  test('rejects unknown shared module names clearly', () => {
    assert.throws(() => loadShared('nonexistent_module'), /Unknown shared module/);
  });
});
