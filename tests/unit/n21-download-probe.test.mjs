import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bootBackground } from './helpers/fake-browser.mjs';

for (const cookieStoreId of ['firefox-private', 'firefox-container-2']) {
  test('N21: delegate an extensionless MIME probe once in ' + cookieStoreId, async t => {
    const incognito = cookieStoreId === 'firefox-private';
    const bg = await bootBackground(t, {
      tabs: [{ id: 1, windowId: 1, index: 0, active: true, url: 'https://site.test/', incognito, cookieStoreId }],
    });
    const sender = bg.contentSender(1);
    const request = { cmd: 'download', url: 'https://cdn.test/photo', filenameCtx: { name: 'photo' } };
    const before = bg.calls.fetches.length;
    assert.deepEqual(await bg.sendMessage(request, sender), { needProbe: true });
    assert.equal(bg.calls.downloads.length, 0);

    const result = await bg.sendMessage({ ...request, probed: true, mime: 'image/png' }, sender);
    assert.equal(result.ok, true);
    assert.equal(bg.calls.downloads.length, 1);
    const [download] = bg.calls.downloads;
    assert.equal(download.cookieStoreId, cookieStoreId);
    assert.equal(download.incognito, incognito);
    assert.match(download.filename, /photo\.png$/);
    assert.equal(bg.calls.fetches.length, before, 'The background must not probe using the default cookie jar');
  });
}

test('N21: default tabs save extensionless URLs without a content probe', async t => {
  const bg = await bootBackground(t, {
    tabs: [{ id: 1, windowId: 1, index: 0, active: true, url: 'https://site.test/',
      incognito: false, cookieStoreId: 'firefox-default' }],
  });
  bg.setFetchHandler(async () => new Response(null, { headers: { 'Content-Type': 'image/png' } }));
  const result = await bg.sendMessage({
    cmd: 'download', url: 'https://cdn.test/photo', filenameCtx: { name: 'photo' },
  }, bg.contentSender(1));
  assert.equal(result.ok, true);
  assert.equal(bg.calls.downloads.length, 1);
  assert.match(bg.calls.downloads[0].filename, /photo\.png$/);
});
