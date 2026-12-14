import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { getExtensionOrigin, getScriptErrors, launchFirefox, readExtension } from '../firefox.mjs';
import { serveFixtures } from '../fixtures.mjs';
import { closeOnboardingTabs, largeImage, openFixture, openOptions, waitFor, waitForImage } from '../helpers.mjs';

export function registerHeaderTests(directory) {
  test('N29: only marked rule requests receive headers while both permissions are granted', { timeout: 60000 }, async t => {
    const root = await mkdtemp(join(tmpdir(), 'baim-n29-'));
    const fixtures = await serveFixtures();
    let browser;
    t.after(async () => {
      try { await browser?.close(); } finally {
        await Promise.all([fixtures.close(), rm(root, { recursive: true, force: true })]);
      }
    });
    const copy = join(root, 'extension');
    const profile = join(root, 'profile');
    await mkdir(profile);
    await cp(directory, copy, { recursive: true });
    const tablePath = join(copy, 'data/sieve-headers.json');
    const table = JSON.parse(await readFile(tablePath, 'utf8'));
    // Keep published headers and methods intact. Redirect only the host filter in the disposable copy.
    const expected = {
      reddit_post_header: { Origin: 'https://www.reddit.com', Referer: 'https://www.reddit.com/' },
      dcinside_header: { Origin: 'https://gall.dcinside.com', Referer: 'https://gall.dcinside.com/' },
      fb_header: { Origin: 'https://www.facebook.com', 'Sec-Fetch-Mode': 'navigate' },
      instagram_header: { Origin: 'https://www.instagram.com', Referer: 'https://www.instagram.com/' },
    };
    const markers = Object.keys(expected);
    table.entries = markers.map(marker => {
      const entry = table.entries.find(e => e.marker === marker);
      assert.deepEqual(entry?.headers, expected[marker], marker);
      return { ...entry, hosts: ['127.0.0.1'] };
    });
    await writeFile(tablePath, JSON.stringify(table));
    const { origin } = fixtures;
    const sievePath = join(copy, 'data/sieve.json');
    const sieve = JSON.parse(await readFile(sievePath, 'utf8'));
    // The first GET uses fetch. Remaining requests use the transformed synchronous XHR path.
    const probes = [
      ['GET', 'reddit_post_header'], ['GET', 'dcinside_header'], ['GET', 'fb_header'],
      ['POST', 'instagram_header'], ['POST', 'reddit_post_header'], ['GET', ''],
    ];
    const endpoint = origin + '/n29';
    const calls = probes.map(([method, marker], i) => {
      const url = endpoint + (marker ? '#' + marker : '');
      if (i === 0) return "await fetch('" + url + "');";
      return `{const x = new XMLHttpRequest(); x.open('${method}', '${url}', false); x.send(${method === 'POST' ? "'body'" : 'null'});}`;
    });
    await writeFile(sievePath, JSON.stringify({ _N29: {
      link: `^127\\.0\\.0\\.1:${fixtures.port}/probe-[0-2]$`, url: ':""',
      res: ':\n' + calls.join('\n') + "\nreturn '" + origin + "/large.png';",
    }, ...sieve }));
    const ext = await readExtension(copy);
    ext.uuid = randomUUID();
    browser = await launchFirefox(profile, ext, fixtures, { autoGrantOptional: true });
    await browser.installExtension(copy);
    const base = await getExtensionOrigin(browser, ext.id, ext.uuid);
    await closeOnboardingTabs(browser, base);
    const opt = await openOptions(browser, new URL(ext.options, base).href);
    // A slow rule can still be running when the activation timer fires and
    // starts the same probes again. Isolate header handling from that timer.
    const configured = await opt.evaluate(async () => {
      const { hz } = await browser.runtime.sendMessage({ cmd: 'prefs_get', keys: ['hz'] });
      return browser.runtime.sendMessage({ cmd: 'prefs_patch', patch: { hz: { ...hz, delay: 0 } } });
    });
    assert.equal(configured?.ok, true, 'N29: disable hover delay in the disposable profile');
    const page = await browser.newPage();
    let baseline;
    const observed = () => fixtures.requests.filter(r => r.pathname === '/n29').map(({ method, headers, body }) => ({
      method, body, origin: headers.origin, referer: headers.referer, mode: headers['sec-fetch-mode'],
    }));
    for (let phase = 0; phase < 3; phase++) {
      if (phase) {
        await opt.evaluate(async () => browser.tabs.update((await browser.tabs.getCurrent()).id, { active: true }));
        await opt.click('label[for="sieve_headers"]');
      }
      const enabled = phase === 1;
      await waitFor(() => opt.evaluate(async expected => {
        const perms = await browser.permissions.getAll();
        return ['webRequest', 'webRequestBlocking'].every(p => perms.permissions.includes(p) === expected) &&
          document.querySelector('#sieve_headers').checked === expected;
      }, enabled), { description: 'N29: permission state ' + phase });
      // Firefox removes the whole event API from the background when permissions are absent.
      await waitFor(() => opt.evaluate(async expected => {
        const bg = await browser.runtime.getBackgroundPage();
        return Boolean(bg.browser.webRequest?.onBeforeSendHeaders) === expected;
      }, enabled), { description: 'N29: background event availability ' + phase });
      await openFixture(page, origin);
      await page.$eval('#album', (a, n) => { a.href = '/probe-' + n; }, phase);
      fixtures.clearRequests();
      await page.hover('#album');
      await waitForImage(page, origin, largeImage, 'N29: execute rule');
      // Page script knows the same bare markers. Neither transport should gain headers.
      await page.evaluate(async () => {
        for (const method of ['GET', 'POST']) {
          const url = '/n29#' + (method === 'GET' ? 'reddit_post_header' : 'instagram_header');
          await fetch(url, { method });
          await new Promise((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open(method, url);
            xhr.onload = resolve;
            xhr.onerror = reject;
            xhr.send();
          });
        }
      });
      const requests = observed();
      assert.deepEqual(requests.map(r => r.method), [...probes.map(([method]) => method), 'GET', 'GET', 'POST', 'POST']);
      assert.equal(requests[3].body, 'body');
      if (phase === 0) {
        baseline = requests;
        assert.ok(requests.every(r => !r.origin || r.origin === origin));
        assert.ok(requests.every(r => !r.referer || r.referer.startsWith(origin + '/')));
        assert.ok(requests.every(r => r.mode !== 'navigate'));
      } else {
        const wanted = structuredClone(baseline);
        if (enabled) {
          for (const [index, marker] of markers.entries()) {
            const headers = expected[marker];
            wanted[index].origin = headers.Origin;
            if (headers.Referer) wanted[index].referer = headers.Referer;
            if (headers['Sec-Fetch-Mode']) wanted[index].mode = headers['Sec-Fetch-Mode'];
          }
        }
        assert.deepEqual(requests, wanted, enabled ? 'granted' : 'revoked');
      }
    }
    assert.deepEqual(await getScriptErrors(browser, base), []);
  });
}
