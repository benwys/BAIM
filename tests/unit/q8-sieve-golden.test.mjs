import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import vm from 'node:vm';
import { REPO_ROOT, requireShared, SRC_DIR, toHost } from './helpers/load-shared.mjs';

const FIXTURES_DIR = join(REPO_ROOT, 'tests', 'fixtures', 'sieve-golden');

function stripForSieveMatch(rawUrl) {
  return rawUrl.replace(/^(?:https?:)?\/\/(?:www\.)?/i, '');
}

function expandCaptureTemplate(template, match) {
  return template.replace(/\$(\d+|&)/g, (_, token) => {
    if (token === '&') return match[0] ?? '';
    return match[Number(token)] ?? '';
  });
}

function createOfflineSandbox() {
  const blockedNetwork = () => {
    throw new Error('Q8 offline golden fixture test must never make network requests.');
  };
  const sandbox = {
    URL,
    URLSearchParams,
    Date,
    RegExp,
    JSON,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    Promise,
    Error,
    TypeError,
    SyntaxError,
    decodeURIComponent,
    encodeURIComponent,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    cfg: { hz: { hiRes: true, capWH: false } },
    app: { name: 'BAIM', version: '0.2.0' },
    platform: 'firefox',
    catchEvent: {},
    fetch: blockedNetwork,
    XMLHttpRequest: class BlockedXHR {
      constructor() {
        blockedNetwork();
      }
    },
    console: { log() {}, warn() {}, error() {} },
  };
  return vm.createContext(sandbox);
}

async function runRuleCode(codeBody, thisObj, matchArg, { isAsync = false, inline = false } = {}) {
  const ctx = createOfflineSandbox();
  const body = inline ? `return ${codeBody}` : codeBody;
  const wrapper = isAsync
    ? `(async function($) {\n${body}\n})`
    : `(function($) {\n${body}\n})`;
  const fn = vm.runInContext(wrapper, ctx, { timeout: 2_000 });
  return await fn.call(thisObj, matchArg);
}

function extractFirstMediaAndCaption(resValue) {
  if (typeof resValue === 'string') {
    const lines = resValue.split('\n').map(s => s.trim()).filter(Boolean);
    return { mediaUrl: lines[0] || '', caption: '' };
  }
  if (Array.isArray(resValue) && resValue.length > 0) {
    // Either [urlOrUrls, caption] OR [[urlOrUrls, caption], ...]
    const first = resValue[0];
    if (typeof first === 'string') {
      return { mediaUrl: first, caption: typeof resValue[1] === 'string' ? resValue[1] : '' };
    }
    if (Array.isArray(first)) {
      const mediaSlot = first[0];
      const mediaUrl = Array.isArray(mediaSlot) ? String(mediaSlot[0] || '') : String(mediaSlot || '');
      const caption = typeof first[1] === 'string' ? first[1] : '';
      return { mediaUrl, caption };
    }
  }
  return { mediaUrl: '', caption: '' };
}

describe('Q8: offline golden fixtures for 14 top bundled sieve rules (SPEC §12.4 Q8)', () => {
  const manifest = JSON.parse(readFileSync(join(FIXTURES_DIR, 'manifest.json'), 'utf8'));
  const sieve = JSON.parse(readFileSync(join(SRC_DIR, 'data', 'sieve.json'), 'utf8'));

  test('golden manifest covers 10-15 bundled rules and all fixture files are tracked and sanitized', () => {
    assert(Array.isArray(manifest.cases) && manifest.cases.length >= 10 && manifest.cases.length <= 15,
      `Q8: Expected 10-15 golden cases, got ${manifest.cases?.length}`);

    const referencedFiles = new Set(['manifest.json']);
    for (const c of manifest.cases) {
      assert(Object.hasOwn(sieve, c.rule), `Q8: Bundled sieve.json is missing golden rule "${c.rule}".`);
      if (c.fixtureFile) {
        referencedFiles.add(c.fixtureFile);
        const body = readFileSync(join(FIXTURES_DIR, c.fixtureFile), 'utf8');
        assert(body.length > 0, `Q8: Fixture file ${c.fixtureFile} must be non-empty.`);
        assert.equal(/set-cookie|authorization:\s*bearer|sessionid=|csrf_token=/i.test(body), false,
          `Q8: Fixture file ${c.fixtureFile} appears unsanitized (contains auth/session/cookie token).`);
      }
    }

    const diskFiles = readdirSync(FIXTURES_DIR).sort();
    assert.deepEqual(diskFiles, [...referencedFiles].sort(),
      'Q8: Every file in tests/fixtures/sieve-golden/ must be tracked in manifest.json.');
  });

  test('every golden case resolves to the expected media URL via bundled sieve.json with zero network access', async t => {
    const sieveIndex = requireShared(t, 'sieveIndex', 'W1-A');
    if (!sieveIndex) return;
    const index = sieveIndex.build(sieve);

    for (const c of manifest.cases) {
      const rule = sieve[c.rule];
      assert(rule && !rule.off, `Q8 (${c.id}): Rule "${c.rule}" must exist and be enabled in src/data/sieve.json.`);

      // 1. Verify sieveIndex pre-filter includes the rule for the golden input URL.
      const host = new URL(c.inputUrl).hostname.toLowerCase();
      const candidates = new Set(toHost(sieveIndex.candidates(index, { url: c.inputUrl, host })));
      assert(candidates.has(c.rule),
        `Q8 (${c.id}): sieveIndex.candidates() missed rule "${c.rule}" for ${c.inputUrl}`);

      // 2. Match rule.link or rule.img regex using the rule's ci bitmask.
      const pattern = rule[c.matchType];
      assert.equal(typeof pattern, 'string', `Q8 (${c.id}): Rule "${c.rule}" missing "${c.matchType}" pattern.`);
      const ciBit = c.matchType === 'link' ? 1 : 2;
      const re = new RegExp(pattern, (rule.ci & ciBit) ? 'i' : '');
      const stripped = stripForSieveMatch(c.inputUrl);
      const match = re.exec(stripped) || re.exec(c.inputUrl);
      assert(match, `Q8 (${c.id}): Rule "${c.rule}".${c.matchType} failed to match ${c.inputUrl}`);

      const thisObj = { CNT: {}, TRG: {}, node: null };

      if (c.fixtureFile) {
        // 3a. Resolve path (optional url rewrite + res execution against sanitized offline fixture).
        if (rule.url) {
          const fetchUrl = rule.url.startsWith(':')
            ? await runRuleCode(rule.url.slice(1), thisObj, match, { inline: true })
            : expandCaptureTemplate(rule.url, match);
          if (c.expectedFetchUrl) {
            assert.equal(fetchUrl, c.expectedFetchUrl,
              `Q8 (${c.id}): Rule "${c.rule}".url mismatch for ${c.inputUrl}`);
          }
        }

        const fixtureBody = readFileSync(join(FIXTURES_DIR, c.fixtureFile), 'utf8');
        let mediaUrl = '';
        let caption = '';

        if (typeof rule.res === 'string' && rule.res.startsWith(':')) {
          const resArg = Object.assign([...match], { _: fixtureBody, base: c.inputUrl, url: [c.expectedFetchUrl || c.inputUrl] });
          const resOut = await runRuleCode(rule.res.slice(1), thisObj, resArg, { isAsync: true });
          ({ mediaUrl, caption } = extractFirstMediaAndCaption(resOut));
        } else if (typeof rule.res === 'string') {
          const [mediaReStr, capReStr] = rule.res.split('\n');
          const mMedia = new RegExp(mediaReStr).exec(fixtureBody);
          assert(mMedia && mMedia[1], `Q8 (${c.id}): Regex res failed to match fixture ${c.fixtureFile}`);
          mediaUrl = mMedia[1];
          if (capReStr) {
            const mCap = new RegExp(capReStr).exec(fixtureBody);
            caption = mCap?.[1] || '';
          }
        } else {
          assert.fail(`Q8 (${c.id}): Rule "${c.rule}" expected a res handler for fixture ${c.fixtureFile}.`);
        }

        assert.equal(mediaUrl, c.expectedMediaUrl,
          `Q8 (${c.id}): Resolved media URL mismatch for "${c.rule}".`);
        if (c.expectedCaptionSubstr) {
          assert(caption.includes(c.expectedCaptionSubstr),
            `Q8 (${c.id}): Expected caption to include ${JSON.stringify(c.expectedCaptionSubstr)}, got ${JSON.stringify(caption)}`);
        }
      } else {
        // 3b. Direct `to` rule path.
        assert.equal(typeof rule.to, 'string', `Q8 (${c.id}): Rule "${c.rule}" missing "to" handler.`);
        const rawTo = rule.to.startsWith(':')
          ? await runRuleCode(rule.to.slice(1), thisObj, match)
          : expandCaptureTemplate(rule.to, match);
        const { mediaUrl } = extractFirstMediaAndCaption(String(rawTo || ''));
        assert.equal(mediaUrl, c.expectedMediaUrl,
          `Q8 (${c.id}): Direct to URL mismatch for "${c.rule}".`);
      }
    }
  });
});
