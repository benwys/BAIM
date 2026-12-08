import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { bootBackground } from './helpers/fake-browser.mjs';

function instrumentRealisticDownloads(bg) {
  const removedFiles = [];
  const origCancel = bg.browser.downloads.cancel;
  bg.browser.downloads.removeFile = async id => {
    removedFiles.push(id);
  };
  bg.browser.downloads.cancel = async id => {
    const rec = bg.downloadsMap.get(id);
    if (rec && rec.state === 'complete') {
      throw new Error(`Cannot cancel completed download ${id}`);
    }
    return origCancel(id);
  };
  return { removedFiles };
}

describe('Q6 & F121: background/downloads.mjs HTML MIME fallback (SPEC §4, §12.4 Q6)', () => {
  test('completed download with text/html MIME removes bogus file, erases entry, and sends alterDownload:true', async t => {
    const bg = await bootBackground(t, {
      tabs: [
        { id: 1, windowId: 1, index: 0, active: true, url: 'https://site.test/p', incognito: false, cookieStoreId: 'firefox-default' },
      ],
    });
    const { removedFiles } = instrumentRealisticDownloads(bg);

    const dl = await bg.sendMessage({
      cmd: 'download',
      url: 'https://site.test/photo.png',
      referer: 'https://site.test/p',
      filenameCtx: { name: 'photo', ext: 'png' },
    }, bg.contentSender(1, 2));
    assert.equal(dl?.ok, true, `download failed: ${JSON.stringify(dl)}`);

    const rec = bg.downloadsMap.get(dl.id);
    assert(rec, 'Expected download record in downloadsMap.');
    rec.state = 'complete';
    rec.mime = 'text/html; charset=utf-8';

    bg.calls.tabMessages.length = 0;
    bg.calls.downloadsErase.length = 0;
    bg.emitDownloadChange({ id: dl.id, state: { current: 'complete' } });
    await new Promise(r => setTimeout(r, 30));

    assert.deepEqual(removedFiles, [dl.id],
      `F121: Completed HTML download must delete bogus file with removeFile, saw ${JSON.stringify(removedFiles)}`);
    assert(bg.calls.downloadsErase.some(q => q.id === dl.id),
      `F121: Completed HTML download must erase download entry, saw ${JSON.stringify(bg.calls.downloadsErase)}`);
    assert(
      bg.calls.tabMessages.some(m => m.tabId === 1 && m.opts?.frameId === 2 && m.msg?.cmd === 'download' && m.msg?.alterDownload === true),
      `F121: Completed text/html download must send B->C alterDownload:true, saw ${JSON.stringify(bg.calls.tabMessages)}`,
    );
  });

  test('in-progress application/xhtml+xml download cancels, erases, and sends alterDownload:true', async t => {
    const bg = await bootBackground(t, {
      tabs: [
        { id: 1, windowId: 1, index: 0, active: true, url: 'https://site.test/p', incognito: false, cookieStoreId: 'firefox-default' },
      ],
    });
    instrumentRealisticDownloads(bg);

    const dl = await bg.sendMessage({
      cmd: 'download',
      url: 'https://site.test/photo2.png',
      referer: 'https://site.test/p',
      filenameCtx: { name: 'photo2', ext: 'png' },
    }, bg.contentSender(1, 0));
    assert.equal(dl?.ok, true);

    const rec = bg.downloadsMap.get(dl.id);
    rec.mime = 'application/xhtml+xml';
    bg.calls.tabMessages.length = 0;
    bg.calls.downloadsCancel.length = 0;
    bg.calls.downloadsErase.length = 0;
    bg.emitDownloadChange({ id: dl.id, mime: { current: 'application/xhtml+xml' } });
    await new Promise(r => setTimeout(r, 30));

    assert(bg.calls.downloadsCancel.includes(dl.id),
      `F121: In-progress xhtml download must call downloads.cancel, saw ${JSON.stringify(bg.calls.downloadsCancel)}`);
    assert(bg.calls.downloadsErase.some(q => q.id === dl.id),
      `F121: In-progress xhtml download must erase entry, saw ${JSON.stringify(bg.calls.downloadsErase)}`);
    assert(
      bg.calls.tabMessages.some(m => m.tabId === 1 && m.msg?.cmd === 'download' && m.msg?.alterDownload === true),
      `F121: In-progress xhtml download must trigger alterDownload:true, saw ${JSON.stringify(bg.calls.tabMessages)}`,
    );
  });

  test('normal image/png completed download notifies download_state without removing file or retrying', async t => {
    const bg = await bootBackground(t, {
      tabs: [
        { id: 1, windowId: 1, index: 0, active: true, url: 'https://site.test/p', incognito: false, cookieStoreId: 'firefox-default' },
      ],
    });
    const { removedFiles } = instrumentRealisticDownloads(bg);

    const dl = await bg.sendMessage({
      cmd: 'download',
      url: 'https://site.test/real.png',
      referer: 'https://site.test/p',
      filenameCtx: { name: 'real', ext: 'png' },
    }, bg.contentSender(1, 0));
    assert.equal(dl?.ok, true);

    const rec = bg.downloadsMap.get(dl.id);
    rec.state = 'complete';
    rec.mime = 'image/png';
    bg.calls.tabMessages.length = 0;
    bg.calls.downloadsErase.length = 0;
    bg.emitDownloadChange({ id: dl.id, state: { current: 'complete' } });
    await new Promise(r => setTimeout(r, 30));

    assert.deepEqual(removedFiles, [], 'Normal image/png download must not call removeFile.');
    assert.deepEqual(bg.calls.downloadsErase, [], 'Normal image/png download must not erase entry.');
    assert.equal(
      bg.calls.tabMessages.some(m => m.msg?.cmd === 'download' && m.msg?.alterDownload),
      false,
      'Normal image/png download must not trigger alterDownload.',
    );
    assert(
      bg.calls.tabMessages.some(m => m.tabId === 1 && m.msg?.cmd === 'download_state' && m.msg?.state === 'complete'),
      `Normal image/png download must emit download_state complete, saw ${JSON.stringify(bg.calls.tabMessages)}`,
    );
  });
});
