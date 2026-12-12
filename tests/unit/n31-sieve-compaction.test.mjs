import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { bootBackground } from './helpers/fake-browser.mjs';
import { requireShared, SRC_DIR, toHost } from './helpers/load-shared.mjs';

// SPEC §12.5 N31 and the Core #759 contract: a full sieve copy is stored at most once; sieveBase (and backup copies)
// that equal the bundled snapshot are stored as { $bundledRef: <lowercase 64-hex sha256> }.

const REF_KEY = '$bundledRef';

const bundledSieve = JSON.parse(readFileSync(join(SRC_DIR, 'data', 'sieve.json'), 'utf8'));
const bundledMeta = JSON.parse(readFileSync(join(SRC_DIR, 'data', 'sieve-meta.json'), 'utf8'));

function isRef(value) {
  return value !== null && typeof value === 'object' && Object.keys(value).length === 1
    && typeof value[REF_KEY] === 'string' && /^[0-9a-f]{64}$/.test(value[REF_KEY]);
}

function isFullSieve(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) && !Object.hasOwn(value, REF_KEY);
}

function fullCopies(storage) {
  const slots = {
    sieve: storage.sieve,
    sieveBase: storage.sieveBase,
    'sieveBackup.sieve': storage.sieveBackup?.sieve,
    'sieveBackup.sieveBase': storage.sieveBackup?.sieveBase,
  };
  return Object.entries(slots).filter(([, v]) => isFullSieve(v) && Object.keys(v).length > 0).map(([k]) => k);
}

// sieve-meta sha256 is over the bytes of sieve.json (SPEC §6.10): two-space JSON plus a final newline.
const shaOf = sieve => createHash('sha256').update(`${JSON.stringify(sieve, null, 2)}\n`).digest('hex');
const SHA_OLD = shaOf(oldBundle());
const SHA_NEW = shaOf(newBundle());

function oldBundle() {
  return {
    '2026-12-01': { link: '^sieve_date$' },
    KEEP_UNTOUCHED: { link: '^old\\.test/(\\d+)$', to: 'https://old.test/$1.png' },
    REMOVED_UPSTREAM: { link: '^gone\\.test/(\\d+)$', to: 'https://gone.test/$1.png' },
  };
}

function newBundle() {
  return {
    '2026-12-09': { link: '^sieve_date$' },
    KEEP_UNTOUCHED: { link: '^new\\.test/(\\d+)$', to: 'https://new.test/$1.png' },
    BRAND_NEW: { link: '^brand\\.test/(\\d+)$', to: 'https://brand.test/$1.png' },
  };
}

function bundleFiles(sieve, date, sha256) {
  return {
    'data/sieve.json': sieve,
    'data/sieve-meta.json': { date, sha256, ruleCount: Object.keys(sieve).length - 1, patchesApplied: [], renames: {} },
  };
}

const settle = () => new Promise(r => setTimeout(r, 80));

describe('N31: sieve storage compaction (SPEC §12.5 N31, Core #759)', () => {
  test('schema accepts only a lowercase 64-hex $bundledRef as sieveBase', t => {
    const schema = requireShared(t, 'schema', 'N31');
    if (!schema) return;
    const valid = sha => schema.validate({ ...toHost(schema.defaults()), sieveBase: sha }).ok;

    assert.equal(valid({ [REF_KEY]: SHA_OLD }), true, 'N31: a lowercase 64-hex reference must validate.');
    assert.equal(valid({ [REF_KEY]: 'a'.repeat(64) }), true);
    for (const [label, bad] of [
      ['uppercase hex', { [REF_KEY]: 'A'.repeat(64) }],
      ['63 characters', { [REF_KEY]: 'a'.repeat(63) }],
      ['65 characters', { [REF_KEY]: 'a'.repeat(65) }],
      ['non-hex', { [REF_KEY]: 'g'.repeat(64) }],
      ['empty', { [REF_KEY]: '' }],
      ['non-string', { [REF_KEY]: 12345 }],
      ['null', { [REF_KEY]: null }],
      ['extra key', { [REF_KEY]: SHA_OLD, extra: 1 }],
      ['array', [SHA_OLD]],
    ]) {
      assert.equal(valid(bad), false, `N31: ${label} must be refused as sieveBase, got ok.`);
    }
    assert.equal(valid({ KEEP: { link: '^a\\.test/', to: 'https://a.test/x.png' } }), true,
      'N31: a full rule map stays a valid sieveBase (custom replace import / user edits keep a full base).');
  });

  test('schema migration seeds sieveBase without storing a second full copy that differs from the bundled snapshot', t => {
    const schema = requireShared(t, 'schema', 'N31');
    if (!schema) return;
    const stock = { STOCK_RULE: { link: '^https://stock\\.test/' } };
    const { data } = schema.migrate({ hz: { maxW: 500 } }, { bundledSieve: stock });
    assert.equal(schema.validate(toHost(data)).ok, true, 'N31: migrated data must validate.');
    const base = toHost(data.sieveBase);
    assert(isRef(base) || JSON.stringify(base) === JSON.stringify(stock),
      `N31: migrated sieveBase must be a valid reference or the bundled snapshot, got ${JSON.stringify(base)}`);
    assert.equal(data.sieve && typeof data.sieve === 'object' && !Object.hasOwn(data.sieve, REF_KEY), true,
      'N31: the live sieve is never a reference.');
  });

  test('fresh install stores at most one full sieve copy; sieveBase equals the bundled snapshot by reference', async t => {
    const bg = await bootBackground(t, { initialStorage: {} });
    bg.browser.runtime.onInstalled.emit({ reason: 'install' });
    await settle();

    const copies = fullCopies(bg.storageData);
    assert(copies.length <= 1, `N31: fresh install must store at most one full sieve copy, saw ${JSON.stringify(copies)}`);
    assert.equal(copies.includes('sieve') || copies.length === 0, true,
      `N31: the one full copy must be the live sieve, saw ${JSON.stringify(copies)}`);
    assert.equal(isRef(bg.storageData.sieveBase) && bg.storageData.sieveBase[REF_KEY] === bundledMeta.sha256, true,
      `N31: sieveBase must reference the bundled sha256, got ${JSON.stringify(bg.storageData.sieveBase)?.slice(0, 120)}`);

    const hello = await bg.sendMessage({ cmd: 'hello' }, bg.contentSender(1, 0));
    assert(hello.prefs.sieve.length > 0, 'N31: compaction must not change the compiled live rules.');
  });

  test('factory reset (replace) stores at most one full sieve copy', async t => {
    const schema = requireShared(t, 'schema', 'N31');
    if (!schema) return;
    const bg = await bootBackground(t, { initialStorage: {} });
    bg.browser.runtime.onInstalled.emit({ reason: 'install' });
    await settle();

    const patch = { ...toHost(schema.defaults()), sieve: structuredClone(bundledSieve), sieveBase: structuredClone(bundledSieve) };
    const res = await bg.sendMessage({ cmd: 'prefs_patch', patch, replace: true }, bg.optionsSender);
    assert.equal(res?.ok, true, `N31: replace failed: ${JSON.stringify(res)}`);
    await settle();
    const copies = fullCopies(bg.storageData);
    assert(copies.length <= 1, `N31: reset must store at most one full sieve copy, saw ${JSON.stringify(copies)}`);
  });

  test('a custom replace import keeps a full base and never a reference', async t => {
    const bg = await bootBackground(t, { initialStorage: {} });
    bg.browser.runtime.onInstalled.emit({ reason: 'install' });
    await settle();

    const custom = { '2026-12-10': { link: '^sieve_date$' }, MINE: { link: '^mine\\.test/(\\d+)$', to: 'https://mine.test/$1.png' } };
    const schema = requireShared(t, 'schema', 'N31');
    if (!schema) return;
    const res = await bg.sendMessage({
      cmd: 'prefs_patch',
      patch: { ...toHost(schema.defaults()), sieve: custom, sieveBase: structuredClone(custom) },
      replace: true,
    }, bg.optionsSender);
    assert.equal(res?.ok, true, `N31: custom replace failed: ${JSON.stringify(res)}`);
    await settle();
    assert.deepEqual(bg.storageData.sieveBase, custom, 'N31: a custom base must be stored in full.');
    assert.deepEqual(bg.storageData.sieve, custom);
  });

  test('boot refuses malformed references and a reference used as the live sieve', async t => {
    const bad = [
      ['uppercase', { [REF_KEY]: SHA_OLD.replace(/1/g, 'A') }],
      ['short', { [REF_KEY]: 'a'.repeat(63) }],
      ['non-string', { [REF_KEY]: 7 }],
      ['extra key', { [REF_KEY]: SHA_OLD, extra: true }],
    ];
    for (const [label, ref] of bad) {
      const bg = await bootBackground(t, {
        allowNotReady: true,
        initialStorage: {
          schemaVersion: 1,
          sieve: structuredClone(bundledSieve),
          sieveBase: structuredClone(ref),
          sieveMeta: { source: 'bundled', date: bundledMeta.date, sha256: bundledMeta.sha256, appliedAt: 1700000000000 },
        },
      });
      await settle();
      assert.notDeepEqual(bg.storageData.sieveBase, ref,
        `N31: malformed reference (${label}) must not survive boot as sieveBase.`);
      const stored = bg.storageData.sieveBase;
      assert(isRef(stored) || isFullSieve(stored),
        `N31: after boot (${label}) sieveBase must be a valid reference or a full map, got ${JSON.stringify(stored)?.slice(0, 120)}`);
    }

    const live = await bootBackground(t, {
      allowNotReady: true,
      initialStorage: {
        schemaVersion: 1,
        sieve: { [REF_KEY]: bundledMeta.sha256 },
        sieveBase: { [REF_KEY]: bundledMeta.sha256 },
        sieveMeta: { source: 'bundled', date: bundledMeta.date, sha256: bundledMeta.sha256, appliedAt: 1700000000000 },
      },
    });
    await settle();
    assert.equal(isRef(live.storageData.sieve), false,
      'N31: a reference to a live sieve must be refused at boot (the live sieve is never a reference).');
  });

  test('old reference and old live sieve: C1 update merges, removes dropped rules, and Undo works across a restart', async t => {
    const oldFiles = bundleFiles(oldBundle(), '2026-12-01', SHA_OLD);
    const first = await bootBackground(t, { initialStorage: {}, extensionFiles: oldFiles });
    first.browser.runtime.onInstalled.emit({ reason: 'install' });
    await settle();
    assert.equal(isRef(first.storageData.sieveBase) && first.storageData.sieveBase[REF_KEY] === SHA_OLD, true,
      `N31: install of the old bundle must store a reference to ${SHA_OLD}, got ${JSON.stringify(first.storageData.sieveBase)?.slice(0, 120)}`);
    const sieveBeforeUpdate = structuredClone(first.storageData.sieve);

    // Add-on update: the bundle changes (rule updated, rule removed, rule added). Browser restart = fresh boot from storage.
    const persisted = structuredClone(first.storageData);
    const second = await bootBackground(t, {
      initialStorage: persisted,
      extensionFiles: bundleFiles(newBundle(), '2026-12-09', SHA_NEW),
    });
    second.browser.runtime.onInstalled.emit({ reason: 'update', previousVersion: '0.1.0' });
    await settle();

    const merged = await second.sendMessage({ cmd: 'prefs_get', keys: ['sieve', 'sieveMeta', 'sieveBackup'] }, second.optionsSender);
    assert.equal(merged.sieve.KEEP_UNTOUCHED.link, '^new\\.test/(\\d+)$', 'N31 C1: unmodified rule must be updated.');
    assert(merged.sieve.BRAND_NEW, 'N31 C1: new bundled rule must be added.');
    assert.equal(merged.sieve.REMOVED_UPSTREAM, undefined, 'N31 C1: an unmodified rule dropped upstream must be removed.');
    assert.equal(merged.sieveMeta.sha256, SHA_NEW);
    assert(merged.sieveBackup?.sieve, 'N31 C1: a merge that changes sieve must write the undo backup.');
    assert(fullCopies(second.storageData).length <= 3,
      `N31: after the merge no more than live sieve + one backup envelope may be full, saw ${JSON.stringify(fullCopies(second.storageData))}`);

    // Restart again, then Undo.
    const third = await bootBackground(t, {
      initialStorage: structuredClone(second.storageData),
      extensionFiles: bundleFiles(newBundle(), '2026-12-09', SHA_NEW),
    });
    const undone = await third.sendMessage({ cmd: 'sieve_undo' }, third.optionsSender);
    assert.equal(undone?.ok, true, `N31: Undo across a restart failed: ${JSON.stringify(undone)}`);
    const restored = await third.sendMessage({ cmd: 'prefs_get', keys: ['sieve', 'sieveMeta', 'sieveBackup'] }, third.optionsSender);
    assert.deepEqual(toHost(restored.sieve), toHost(sieveBeforeUpdate), 'N31: Undo must restore the pre-merge live sieve.');
    assert.equal(restored.sieveMeta.sha256, SHA_OLD, 'N31: Undo must restore the old sieveMeta.');
    assert.equal(restored.sieveBackup, null, 'N31: Undo is one level.');

    // The restored state must stay usable: a second Undo reports no_backup, and a restart after Undo boots ready.
    assert.equal((await third.sendMessage({ cmd: 'sieve_undo' }, third.optionsSender))?.error, 'no_backup');
    const fourth = await bootBackground(t, {
      initialStorage: structuredClone(third.storageData),
      extensionFiles: bundleFiles(newBundle(), '2026-12-09', SHA_NEW),
    });
    const afterRestart = await fourth.sendMessage({ cmd: 'prefs_get', keys: ['sieve'] }, fourth.optionsSender);
    assert.deepEqual(toHost(afterRestart.sieve), toHost(sieveBeforeUpdate), 'N31: the restored sieve must survive another restart.');
  });
});
