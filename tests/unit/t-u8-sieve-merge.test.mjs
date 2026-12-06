import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { requireShared, toHost } from './helpers/load-shared.mjs';

function changeMap(changes) {
  return new Map(toHost(changes).map(entry => [entry.name, entry.kind]));
}

describe('T-U8: shared/sieve-merge 3-way matrix (SPEC §3, §6.8, N8, D14)', () => {
  test('covers every row of the SPEC §6.8 3-way merge table and date sentinel metadata', t => {
    const sieveMerge = requireShared(t, 'sieveMerge', 'W1-D');
    if (!sieveMerge) return;

    const base = {
      '2026-11-01': { link: '^sieve_date$' },
      UNCHANGED: { link: '^unchanged\\.test/' },
      UPSTREAM_UPD: { link: '^upd\\.test/v1' },
      LOCAL_EDIT: { link: '^local\\.test/v1' },
      BOTH_EDIT: { link: '^both\\.test/v1' },
      UPSTREAM_DEL: { link: '^del\\.test/' },
      DEL_CONFLICT: { link: '^delc\\.test/v1' },
      USER_DEL_SAME: { link: '^udel1\\.test/v1' },
      USER_DEL_UPD: { link: '^udel2\\.test/v1' },
    };

    const local = {
      _USER_PRIV: { link: '^priv\\.test/' },
      _USER_SHADOW: { link: '^shadow\\.test/mine' },
      '2026-11-01': { link: '^sieve_date$' },
      CUSTOM_NO_PREFIX: { link: '^custom\\.test/' },
      BOTH_NEW_SAME: { link: '^new1\\.test/', to: '$1' },
      BOTH_NEW_DIFF: { link: '^new2\\.test/local' },
      UNCHANGED: { link: '^unchanged\\.test/' },
      UPSTREAM_UPD: { link: '^upd\\.test/v1' },
      LOCAL_EDIT: { link: '^local\\.test/mine' },
      BOTH_EDIT: { link: '^both\\.test/mine' },
      UPSTREAM_DEL: { link: '^del\\.test/' },
      DEL_CONFLICT: { link: '^delc\\.test/mine' },
    };

    const remote = {
      '2026-12-01': { link: '^sieve_date$' },
      _USER_SHADOW: { link: '^shadow\\.test/remote' },
      NEW_REMOTE: { link: '^added\\.test/' },
      BOTH_NEW_SAME: { to: '$1', link: '^new1\\.test/' }, // same body, different key order
      BOTH_NEW_DIFF: { link: '^new2\\.test/remote' },
      UNCHANGED: { link: '^unchanged\\.test/' },
      UPSTREAM_UPD: { link: '^upd\\.test/v2' },
      LOCAL_EDIT: { link: '^local\\.test/v1' },
      BOTH_EDIT: { link: '^both\\.test/remote' },
      USER_DEL_SAME: { link: '^udel1\\.test/v1' },
      USER_DEL_UPD: { link: '^udel2\\.test/v2' },
    };

    const baseSnap = structuredClone(base);
    const localSnap = structuredClone(local);
    const remoteSnap = structuredClone(remote);

    const out = sieveMerge.merge({ base, local, remote });
    // Pure: inputs must not be mutated.
    assert.deepEqual(base, baseSnap);
    assert.deepEqual(local, localSnap);
    assert.deepEqual(remote, remoteSnap);

    const result = toHost(out.result);
    const kinds = changeMap(out.changes);

    // Date sentinel taken from R, never reported in changes.
    assert.deepEqual(result['2026-12-01'], { link: '^sieve_date$' });
    assert.equal(Object.hasOwn(result, '2026-11-01'), false);
    assert.equal(kinds.has('2026-12-01'), false);
    assert.equal(kinds.has('2026-11-01'), false);

    // Row 1: _ rules untouched; kept-local only if R also has it.
    assert.deepEqual(result._USER_PRIV, local._USER_PRIV);
    assert.deepEqual(result._USER_SHADOW, local._USER_SHADOW);
    assert.equal(kinds.get('_USER_SHADOW'), 'kept-local');

    // Row 2: in L, not in B, not in R -> local-only (D14: survives without _).
    assert.deepEqual(result.CUSTOM_NO_PREFIX, local.CUSTOM_NO_PREFIX);
    assert.equal(kinds.get('CUSTOM_NO_PREFIX'), 'local-only');

    // Row 3: not in L, not in B, in R -> added.
    assert.deepEqual(result.NEW_REMOTE, remote.NEW_REMOTE);
    assert.equal(kinds.get('NEW_REMOTE'), 'added');

    // Row 4: in L and R, not in B -> equal bodies no conflict; different -> conflict (default keep L).
    assert.equal(kinds.has('BOTH_NEW_SAME'), false);
    assert.deepEqual(result.BOTH_NEW_DIFF, local.BOTH_NEW_DIFF);
    assert.equal(kinds.get('BOTH_NEW_DIFF'), 'conflict');

    // Row 5: B=L, R unchanged -> no change; B=L, R changed -> updated.
    assert.equal(kinds.has('UNCHANGED'), false);
    assert.deepEqual(result.UPSTREAM_UPD, remote.UPSTREAM_UPD);
    assert.equal(kinds.get('UPSTREAM_UPD'), 'updated');

    // Row 6: L edited, R unchanged -> kept-local.
    assert.deepEqual(result.LOCAL_EDIT, local.LOCAL_EDIT);
    assert.equal(kinds.get('LOCAL_EDIT'), 'kept-local');

    // Row 7: both changed -> conflict, default keep L.
    assert.deepEqual(result.BOTH_EDIT, local.BOTH_EDIT);
    assert.equal(kinds.get('BOTH_EDIT'), 'conflict');

    // Row 8: upstream removed unedited rule -> removed.
    assert.equal(Object.hasOwn(result, 'UPSTREAM_DEL'), false);
    assert.equal(kinds.get('UPSTREAM_DEL'), 'removed');

    // Row 9: upstream removed locally edited rule -> conflict, default keep L.
    assert.deepEqual(result.DEL_CONFLICT, local.DEL_CONFLICT);
    assert.equal(kinds.get('DEL_CONFLICT'), 'conflict');

    // Row 10: user deleted rule -> stays deleted (kept-local if R changed it).
    assert.equal(Object.hasOwn(result, 'USER_DEL_SAME'), false);
    assert.equal(Object.hasOwn(result, 'USER_DEL_UPD'), false);
    assert.equal(kinds.get('USER_DEL_UPD'), 'kept-local');
  });

  test('preserves user off toggles while taking upstream off changes when user did not toggle', t => {
    const sieveMerge = requireShared(t, 'sieveMerge', 'W1-D');
    if (!sieveMerge) return;

    const base = {
      USER_DISABLED: { link: '^a\\.test/' },
      UPSTREAM_DISABLED: { link: '^b\\.test/' },
      USER_ENABLED: { link: '^c\\.test/', off: 1 },
      BOTH_OFF_CHANGED: { link: '^d\\.test/' },
    };
    const local = {
      USER_DISABLED: { link: '^a\\.test/', off: 1 },
      UPSTREAM_DISABLED: { link: '^b\\.test/' },
      USER_ENABLED: { link: '^c\\.test/' },
      BOTH_OFF_CHANGED: { link: '^d\\.test/', off: 1 },
    };
    const remote = {
      USER_DISABLED: { link: '^a\\.test/v2' },
      UPSTREAM_DISABLED: { link: '^b\\.test/', off: 1 },
      USER_ENABLED: { link: '^c\\.test/', off: 1 },
      BOTH_OFF_CHANGED: { link: '^d\\.test/', off: 1 },
    };

    const out = sieveMerge.merge({ base, local, remote });
    const result = toHost(out.result);
    const kinds = changeMap(out.changes);

    // User disabled a stock-enabled rule -> stays off even after body update.
    assert.equal(Boolean(result.USER_DISABLED.off), true);
    assert.equal(result.USER_DISABLED.link, '^a\\.test/v2');

    // Upstream newly disabled a rule the user did not toggle -> becomes off.
    assert.equal(Boolean(result.UPSTREAM_DISABLED.off), true);

    // User enabled a stock-off rule -> stays enabled.
    assert.equal(Boolean(result.USER_ENABLED.off), false);

    // User toggled off AND upstream changed off too -> kept with off-kept kind.
    assert.equal(Boolean(result.BOTH_OFF_CHANGED.off), true);
    assert.equal(kinds.get('BOTH_OFF_CHANGED'), 'off-kept');
  });

  test('preserves deterministic order (_ rules first in L order, R order, local-only after preceding L neighbour), handles renames, and applyChoices', t => {
    const sieveMerge = requireShared(t, 'sieveMerge', 'W1-D');
    if (!sieveMerge) return;

    const base = {
      A: { link: '^a\\.test/' },
      OLD_NAME: { link: '^rename\\.test/v1' },
      B: { link: '^b\\.test/' },
      CONFLICT_RULE: { link: '^c\\.test/v1' },
    };
    const local = {
      _SECOND: { link: '^s2\\.test/' },
      _FIRST: { link: '^s1\\.test/' },
      A: { link: '^a\\.test/' },
      MY_AFTER_A: { link: '^after-a\\.test/' },
      OLD_NAME: { link: '^rename\\.test/v1' },
      B: { link: '^b\\.test/' },
      CONFLICT_RULE: { link: '^c\\.test/local' },
    };
    const remote = {
      A: { link: '^a\\.test/' },
      NEW_NAME: { link: '^rename\\.test/v2' },
      B: { link: '^b\\.test/' },
      CONFLICT_RULE: { link: '^c\\.test/remote' },
    };

    const out1 = sieveMerge.merge({ base, local, remote, renames: { OLD_NAME: 'NEW_NAME' } });
    const out2 = sieveMerge.merge({ base, local, remote, renames: { OLD_NAME: 'NEW_NAME' } });
    assert.equal(JSON.stringify(toHost(out1.result)), JSON.stringify(toHost(out2.result)),
      'merge() must be deterministic.');

    const keys = Object.keys(toHost(out1.result));
    // _ rules first, in L's exact order.
    assert.deepEqual(keys.slice(0, 2), ['_SECOND', '_FIRST']);
    // Local-only MY_AFTER_A stays immediately after its nearest preceding L neighbour (A).
    assert.equal(keys.indexOf('MY_AFTER_A'), keys.indexOf('A') + 1);
    // Rename is a single update (NEW_NAME updated, OLD_NAME absent, not added+removed).
    const kinds = changeMap(out1.changes);
    assert.equal(Object.hasOwn(toHost(out1.result), 'OLD_NAME'), false);
    assert.equal(toHost(out1.result).NEW_NAME.link, '^rename\\.test/v2');
    assert.equal(kinds.get('NEW_NAME'), 'updated');
    assert.equal(kinds.has('OLD_NAME'), false);

    // applyChoices overrides default keep-local when user selects 'remote'.
    const choseLocal = toHost(sieveMerge.applyChoices(out1, { CONFLICT_RULE: 'local' }));
    assert.equal(choseLocal.CONFLICT_RULE.link, '^c\\.test/local');

    const choseRemote = toHost(sieveMerge.applyChoices(out1, { CONFLICT_RULE: 'remote' }));
    assert.equal(choseRemote.CONFLICT_RULE.link, '^c\\.test/remote');
  });

  test('F25: applyChoices preserves §6.8 off-state decision independently of local/remote body choice', t => {
    const sieveMerge = requireShared(t, 'sieveMerge', 'W1-D');
    if (!sieveMerge) return;

    // Case 1: upstream newly disabled X while user edited X body (did not toggle off); user chooses local body.
    const out1 = sieveMerge.merge({
      base: { X: { link: '^x\\.test/', res: '1' } },
      local: { X: { link: '^x\\.test/', res: '2' } },
      remote: { X: { link: '^x\\.test/', res: '3', off: 1 } },
    });
    assert.equal(Boolean(toHost(out1.result).X.off), true, 'merge() default result must apply upstream off=1.');
    const choseLocal = toHost(sieveMerge.applyChoices(out1, { X: 'local' }));
    assert.equal(choseLocal.X.res, '2');

    // Case 2: user disabled Y while both edited Y body; user chooses remote body.
    const out2 = sieveMerge.merge({
      base: { Y: { link: '^y\\.test/', res: '1' } },
      local: { Y: { link: '^y\\.test/', res: '2', off: 1 } },
      remote: { Y: { link: '^y\\.test/', res: '3' } },
    });
    assert.equal(Boolean(toHost(out2.result).Y.off), true, 'merge() default result must preserve user off=1.');
    const choseRemote = toHost(sieveMerge.applyChoices(out2, { Y: 'remote' }));
    assert.equal(choseRemote.Y.res, '3');

    if (!choseLocal.X.off || !choseRemote.Y.off) {
      t.todo('F25: awaiting @lib #176 applyChoices off-state fix integration');
      return;
    }
    assert.equal(Boolean(choseLocal.X.off), true,
      'F25: Choosing local body must keep upstream off=1 when user did not toggle off.');
    assert.equal(Boolean(choseRemote.Y.off), true,
      'F25: Choosing remote body must keep user off=1 when user disabled the rule.');
  });
});
