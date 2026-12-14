import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { findDynamicEvalFindings } from '../../scripts/build-sieve.mjs';
import { SRC_DIR } from './helpers/load-shared.mjs';

const sieve = JSON.parse(readFileSync(join(SRC_DIR, 'data', 'sieve.json'), 'utf8'));

const FORBIDDEN_THIRD_PARTY_HOSTS = [
  'returnyoutubedislikeapi.com',
  'api.vxtwitter.com',
  'api.fxtwitter.com',
  'cdn-icons-png.flaticon.com',
];

describe('F145/F148: bundled sieve has no remote code execution or third-party telemetry', () => {
  test('findDynamicEvalFindings reports zero findings on src/data/sieve.json', () => {
    const findings = findDynamicEvalFindings(sieve);
    assert.deepEqual(
      findings,
      [],
      `Expected 0 dynamic-eval findings in src/data/sieve.json, got ${JSON.stringify(findings)}`,
    );
  });

  test('findDynamicEvalFindings catches forbidden dynamic code evaluation constructs', () => {
    const synthetic = {
      BadEval: { res: ':\nreturn eval(data);' },
      BadFunction: { res: ':\nreturn new Function("a", body)(1);' },
      BadConstructor: { res: ':\nreturn ({}).constructor.constructor("return 1")();' },
      BadImport: { res: ':\nreturn import(url);' },
      BadImportScripts: { res: ':\nimportScripts("https://example.com/a.js");' },
      BadSetTimeoutString: { res: ':\nsetTimeout("alert(1)", 0);' },
      BadDocumentWrite: { res: ':\ndocument.write("<script>");' },
      GoodRule: { res: ':\nreturn JSON.parse($._).url;' },
    };
    const findings = findDynamicEvalFindings(synthetic);
    const flaggedRules = new Set(findings.map(f => f.rule));
    for (const bad of [
      'BadEval',
      'BadFunction',
      'BadConstructor',
      'BadImport',
      'BadImportScripts',
      'BadSetTimeoutString',
      'BadDocumentWrite',
    ]) {
      assert(flaggedRules.has(bad), `Expected findDynamicEvalFindings to flag ${bad}`);
    }
    assert(!flaggedRules.has('GoodRule'), 'Expected GoodRule not to be flagged');
  });

  test('no shipped rule contains forbidden third-party API hosts', () => {
    const hits = [];
    for (const [name, rule] of Object.entries(sieve)) {
      if (!rule || typeof rule !== 'object' || Array.isArray(rule)) continue;
      for (const [field, value] of Object.entries(rule)) {
        if (typeof value !== 'string') continue;
        const lower = value.toLowerCase();
        for (const host of FORBIDDEN_THIRD_PARTY_HOSTS) {
          if (lower.includes(host)) {
            hits.push(`${name}.${field}: ${host}`);
          }
        }
      }
    }
    assert.deepEqual(
      hits,
      [],
      `Shipped sieve must not contain forbidden third-party hosts, found: ${hits.join(', ')}`,
    );
  });

  test('X.COM disables third-party vxtwitter/fxtwitter fallback defaults while matching explicit links', () => {
    const xRule = sieve['X.COM'];
    assert(xRule && typeof xRule.res === 'string', 'X.COM rule must be present');
    assert.match(
      xRule.res,
      /\buse_vxtwitter_api_fallback:\s*false\b/,
      'X.COM must set use_vxtwitter_api_fallback: false by default',
    );
    assert.match(
      xRule.res,
      /\buse_fxtwitter_api_fallback:\s*false\b/,
      'X.COM must set use_fxtwitter_api_fallback: false by default',
    );
    const linkRe = new RegExp(xRule.link);
    assert(linkRe.test('vxtwitter.com/user/status/1234567890'), 'Explicit vxtwitter.com links stay matched');
    assert(linkRe.test('fxtwitter.com/user/status/1234567890'), 'Explicit fxtwitter.com links stay matched');
  });

  test('YOUTUBE does not fetch base.js or returnyoutubedislikeapi.com', () => {
    const ytRule = sieve.YOUTUBE;
    assert(ytRule && typeof ytRule.res === 'string', 'YOUTUBE rule must be present');
    assert(!ytRule.res.includes('base.js'), 'YOUTUBE.res must not fetch base.js');
    assert(!ytRule.res.toLowerCase().includes('returnyoutubedislike'), 'YOUTUBE.res must not call ReturnYouTubeDislike');
  });
});
