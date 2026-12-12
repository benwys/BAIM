import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { compileHeaderTable, rewriteHeaderRequest } from '../../src/background/headers.mjs';
import { buildBundledSieve, checkHeaderCoverage } from '../../scripts/build-sieve.mjs';

const entry = {
  marker: 'probe_header', hosts: ['example.test'], source: 'https://example.test/source',
  headers: { Referer: '{url}', Origin: '{origin}' },
};
const compile = patch => compileHeaderTable({ entries: [{ ...entry, ...patch }], unsupported: [] });

test('N29: restrict methods, hosts and request headers in the table', () => {
  for (const patch of [
    { methods: ['PUT'] }, { hosts: ['<all_urls>'] }, { headers: { Accept: 'x\r\ny' } },
    ...['Cookie', 'Host', 'Authorization', 'Proxy-Authorization', 'X-Other'].map(name => ({ headers: { [name]: 'x' } })),
  ]) assert.throws(() => compile(patch), JSON.stringify(patch));
  for (const name of ['Referer', 'Origin', 'Accept', 'Accept-Language', 'User-Agent',
    'Sec-Fetch-Dest', 'Sec-Fetch-Mode', 'Sec-Fetch-Site']) {
    assert.doesNotThrow(() => compile({ headers: { [name]: 'x' } }));
  }
});

test('N29: only authorized requests get fragment-free URL and origin substitutions', () => {
  const url = 'https://example.test/path?keep=1';
  const details = { url: url + '#probe_header.secret', type: 'xmlhttprequest', method: 'GET', requestHeaders: [] };
  const compiled = compile({});
  const expected = [{ name: 'Referer', value: url }, { name: 'Origin', value: 'https://example.test' }];
  for (const method of ['GET', 'HEAD', 'POST']) {
    const table = method === 'POST' ? compile({ methods: ['POST'] }) : compiled;
    assert.deepEqual(rewriteHeaderRequest(table, 'secret', { ...details, method }).requestHeaders, expected);
  }
  for (const patch of [{ method: 'POST' }, { type: 'image' }, { url }, { url: url + '#probe_header' },
    { url: url + '#probe_header.other' }, { url: 'https://other.test/#probe_header.secret' }]) {
    assert.ok(!rewriteHeaderRequest(compiled, 'secret', { ...details, ...patch })?.requestHeaders);
  }
});

test('N29: both sieve profiles require marker coverage after filtering', async () => {
  const table = JSON.parse(await readFile(new URL('../../src/data/sieve-headers.json', import.meta.url)));
  for (const profile of ['sfw', 'full']) {
    const { ordered } = await buildBundledSieve({ profile, dryRun: true });
    assert.doesNotThrow(() => checkHeaderCoverage(ordered, table));
    assert.throws(() => checkHeaderCoverage(ordered, {
      ...table, entries: table.entries.filter(e => e.marker !== 'ddg_header'),
    }), /ddg_header/);
    const withoutBunkr = () => checkHeaderCoverage(ordered, {
      ...table, unsupported: table.unsupported.filter(marker => marker !== 'bunkr_header'),
    });
    if (profile === 'full') assert.throws(withoutBunkr, /bunkr_header/);
    else assert.doesNotThrow(withoutBunkr);
  }
});
