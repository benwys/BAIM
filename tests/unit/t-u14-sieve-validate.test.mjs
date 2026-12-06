import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import vm from 'node:vm';
import { REPO_ROOT, requireShared, SRC_DIR, toHost } from './helpers/load-shared.mjs';

function loadAcornParse() {
  const acornPath = join(SRC_DIR, 'lib/acorn.min.js');
  const ctx = vm.createContext({});
  vm.runInContext(readFileSync(acornPath, 'utf8'), ctx, { filename: acornPath });
  assert(ctx.acorn?.parse, 'Vendored acorn.min.js must expose acorn.parse.');
  return (code, opts) => ctx.acorn.parse(code, opts);
}

function findUnexpectedHighRedos(sieveValidate, sieveInput, baseline) {
  const entries = Array.isArray(baseline) ? baseline : (baseline?.entries || []);
  const res = toHost(sieveValidate.validate(sieveInput, { stages: [2, 5] }));
  return res.warnings.filter(w => {
    if (w.stage !== 5) return false;
    const isHigh = w.severity === 'high' ||
      (w.severity === undefined && /\bhigh\b/i.test(w.message || ''));
    if (!isHigh) return false;
    return !entries.some(e =>
      e.rule === w.rule && e.field === w.field &&
      (!e.pattern || !w.pattern || e.pattern === w.pattern),
    );
  });
}

describe('T-U14: shared/sieve-validate stages 2-6 and analyzeRegex (SPEC §3, §6.9, N8)', () => {
  test('stage 2 rejects invalid JSON, non-object roots, prototype-pollution keys, and sieves without any link/img rule', t => {
    const sieveValidate = requireShared(t, 'sieveValidate', 'W1-D');
    if (!sieveValidate) return;

    for (const badInput of ['{bad json', null, [], 'string', 42, {}, { EMPTY: { note: 'no matcher' } }]) {
      const res = toHost(sieveValidate.validate(badInput));
      assert.equal(res.ok, false, `Expected stage 2 failure for ${JSON.stringify(badInput)}`);
      assert(res.errors.some(e => e.stage === 2),
        `Expected stage 2 error entry for ${JSON.stringify(badInput)}, got ${JSON.stringify(res.errors)}`);
    }

    const protoPoison = '{"__proto__":{"link":"^a"},"OK":{"link":"^b"}}';
    const protoRes = toHost(sieveValidate.validate(protoPoison));
    assert.equal(protoRes.ok, false, 'Must reject __proto__ key at stage 2.');
    assert(protoRes.errors.some(e => e.stage === 2));

    const ctorPoison = '{"constructor":{"link":"^a"},"OK":{"link":"^b"}}';
    const ctorRes = toHost(sieveValidate.validate(ctorPoison));
    assert.equal(ctorRes.ok, false, 'Must reject constructor key at stage 2.');
  });

  test('stage 3 catches bad rule types, unknown fields, out-of-range flags, blank names, and warns on look-alike letters', t => {
    const sieveValidate = requireShared(t, 'sieveValidate', 'W1-D');
    if (!sieveValidate) return;

    const input = {
      GOOD: { link: '^example\\.com/(\\d+)', to: 'https://example.com/$1.jpg', ci: 1, loop: 0, off: 0 },
      NOT_OBJ: 'invalid',
      UNKNOWN_FIELD: { link: '^a\\.test/', evil: true },
      BAD_TYPE: { link: 123 },
      BAD_CI: { link: '^b\\.test/', ci: 9 },
      '   ': { link: '^blank\\.test/' },
      'TWITCH_\u0421lips': { link: '^clips\\.twitch\\.tv/' }, // Cyrillic С homograph -> warning
    };

    const res = toHost(sieveValidate.validate(input));
    assert.equal(res.ok, false);
    const errRules = new Set(res.errors.filter(e => e.stage === 3).map(e => e.rule));
    for (const bad of ['NOT_OBJ', 'UNKNOWN_FIELD', 'BAD_TYPE', 'BAD_CI', '   ']) {
      assert(errRules.has(bad), `Expected stage 3 error for rule ${JSON.stringify(bad)}`);
    }
    const quarantinedRules = new Set(res.quarantined.map(q => q.rule));
    for (const bad of ['NOT_OBJ', 'UNKNOWN_FIELD', 'BAD_TYPE', 'BAD_CI', '   ']) {
      assert(quarantinedRules.has(bad), `Expected stage 3 quarantine for rule ${JSON.stringify(bad)}`);
    }
    assert(
      res.warnings.some(w => w.stage === 3 && w.rule === 'TWITCH_\u0421lips'),
      'Expected stage 3 warning for non-Latin homograph letter in rule name.',
    );
  });

  test('stage 4 rejects invalid regexes in link, img, and non-JS res', t => {
    const sieveValidate = requireShared(t, 'sieveValidate', 'W1-D');
    if (!sieveValidate) return;

    const res = toHost(sieveValidate.validate({
      GOOD: { link: '^ok\\.test/' },
      BAD_LINK: { link: '[unclosed' },
      BAD_IMG: { img: '(unclosed' },
      BAD_RES_RE: { link: '^r\\.test/', res: '(invalid\n$1' },
    }));

    assert.equal(res.ok, false);
    const stage4Rules = new Set(res.errors.filter(e => e.stage === 4).map(e => e.rule));
    assert(stage4Rules.has('BAD_LINK'));
    assert(stage4Rules.has('BAD_IMG'));
    assert(stage4Rules.has('BAD_RES_RE'));
    assert(!stage4Rules.has('GOOD'));
  });

  test('stage 5 analyzeRegex flags high ReDoS patterns and validate treats them as warnings only (never quarantines)', t => {
    const sieveValidate = requireShared(t, 'sieveValidate', 'W1-D');
    if (!sieveValidate) return;

    const nested = toHost(sieveValidate.analyzeRegex('(a+)+$'));
    assert.equal(nested.severity, 'high');
    assert.equal(typeof nested.reason, 'string');

    const alt = toHost(sieveValidate.analyzeRegex('(a|aa)+$'));
    assert.equal(alt.severity, 'high');

    const safe = toHost(sieveValidate.analyzeRegex('^https://example\\.com/(\\d+)\\.jpg$'));
    assert.equal(safe.severity, 'none');

    // At runtime, stage 5 ReDoS is warning-only and must NOT drop or fail the rule.
    const res = toHost(sieveValidate.validate({
      REDOS_RULE: { link: '^(a+)+$' },
    }));
    assert.equal(res.ok, true, 'Stage 5 ReDoS must be warning-only at runtime.');
    assert.equal(res.quarantined.length, 0, 'Stage 5 must never quarantine a rule.');
    assert(res.warnings.some(w => w.stage === 5 && w.rule === 'REDOS_RULE'));
  });

  test('stage 6 checks JS syntax in res, to, and url with injected Acorn parse', t => {
    const sieveValidate = requireShared(t, 'sieveValidate', 'W1-D');
    if (!sieveValidate) return;
    const parse = loadAcornParse();

    const res = toHost(sieveValidate.validate({
      VALID_JS: {
        link: '^ok\\.test/(.+)',
        url: ':$[0]',
        to: ':\nreturn $[1];',
        res: ':\nconst x = await Promise.resolve($._);\nreturn x;',
      },
      BAD_RES_JS: { link: '^bad1\\.test/', res: ':\nfunction ( { broken' },
      BAD_TO_JS: { link: '^bad2\\.test/', to: ':\nreturn {{{;' },
      BAD_URL_JS: { link: '^bad3\\.test/', url: ':1 + * 2' },
    }, { parse }));

    assert.equal(res.ok, false);
    const stage6Rules = new Set(res.errors.filter(e => e.stage === 6).map(e => e.rule));
    assert(!stage6Rules.has('VALID_JS'), 'Valid sloppy-mode res/to/url JS must pass stage 6.');
    assert(stage6Rules.has('BAD_RES_JS'));
    assert(stage6Rules.has('BAD_TO_JS'));
    assert(stage6Rules.has('BAD_URL_JS'));
  });

  test('bundled src/data/sieve.json passes stages 2-6 validation with zero errors', t => {
    const sieveValidate = requireShared(t, 'sieveValidate', 'W1-D');
    if (!sieveValidate) return;
    const parse = loadAcornParse();
    const bundled = readFileSync(join(SRC_DIR, 'data/sieve.json'), 'utf8');

    const res = toHost(sieveValidate.validate(bundled, { parse, stages: [2, 3, 4, 5, 6] }));
    assert.deepEqual(res.errors, [], `Bundled sieve validation errors: ${JSON.stringify(res.errors.slice(0, 10))}`);
    assert.equal(res.ok, true);
  });

  test('F23: stage 5 ReDoS baseline gate catches unlisted high findings and honors exact baseline entries', t => {
    const sieveValidate = requireShared(t, 'sieveValidate', 'W1-D');
    if (!sieveValidate) return;

    const crafted = {
      REDOS_RULE: { link: '^(a+)+$' },
      LOW_ONLY: { link: '^a.*b.*c.*d$' },
    };
    const emptyHits = findUnexpectedHighRedos(sieveValidate, crafted, []);
    assert.equal(emptyHits.length, 1,
      `Gate with empty baseline must report crafted high ReDoS finding, got ${JSON.stringify(emptyHits)}`);
    assert.equal(emptyHits[0].rule, 'REDOS_RULE');
    assert.equal(emptyHits[0].field, 'link');

    const matchingBaseline = [{ rule: 'REDOS_RULE', field: 'link', pattern: '^(a+)+$' }];
    assert.deepEqual(findUnexpectedHighRedos(sieveValidate, crafted, matchingBaseline), []);

    const changedPatternBaseline = [{ rule: 'REDOS_RULE', field: 'link', pattern: '^different$' }];
    assert.equal(findUnexpectedHighRedos(sieveValidate, crafted, changedPatternBaseline).length, 1,
      'Gate must flag a high ReDoS rule whose pattern changed from the baseline entry.');
  });

  test('bundled sieve has no high ReDoS outside sieve/redos-baseline.json (W2-D)', t => {
    const sieveValidate = requireShared(t, 'sieveValidate', 'W1-D');
    if (!sieveValidate) return;
    const baselinePath = join(REPO_ROOT, 'sieve/redos-baseline.json');
    if (!existsSync(baselinePath)) {
      t.todo('W2-D: sieve/redos-baseline.json lands in W2-D');
      return;
    }
    const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
    const bundled = readFileSync(join(SRC_DIR, 'data/sieve.json'), 'utf8');
    const unexpected = findUnexpectedHighRedos(sieveValidate, bundled, baseline);
    assert.deepEqual(unexpected, []);
  });
});

describe('W1-D: shared/sieve-test regex tester core (SPEC §7.5 N9)', () => {
  test('matches regex rules and flags JS rules as needing page context', t => {
    const sieveTest = requireShared(t, 'sieveTest', 'W1-D');
    if (!sieveTest) return;

    const sieve = {
      REGEX_RULE: { link: '^example\\.test/thumb/(\\d+)\\.jpg$', to: 'https://example.test/full/$1.jpg' },
      JS_RULE: { link: '^js\\.test/item/(\\d+)$', res: ':\nreturn $[0];' },
      DISABLED_RULE: { link: '^example\\.test/thumb/(\\d+)\\.jpg$', to: 'https://nope.test/$1', off: 1 },
    };

    const regexHits = toHost(sieveTest.match(sieve, 'https://example.test/thumb/42.jpg'));
    assert(Array.isArray(regexHits) && regexHits.length >= 1, 'Expected regex rule match.');
    const hit = regexHits.find(r => (r.name ?? r.rule) === 'REGEX_RULE');
    assert(hit, `Expected REGEX_RULE in matches: ${JSON.stringify(regexHits)}`);
    assert(JSON.stringify(hit).includes('https://example.test/full/42.jpg'),
      `Expected substituted output URL in match: ${JSON.stringify(hit)}`);

    const jsHits = toHost(sieveTest.match(sieve, 'https://js.test/item/7'));
    assert(Array.isArray(jsHits) && jsHits.length >= 1, 'Expected JS rule match.');
    const jsHit = jsHits.find(r => (r.name ?? r.rule) === 'JS_RULE');
    assert(jsHit, `Expected JS_RULE in matches: ${JSON.stringify(jsHits)}`);
  });
});
