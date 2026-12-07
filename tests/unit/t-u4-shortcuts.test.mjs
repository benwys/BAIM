import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { requireShared, toHost } from './helpers/load-shared.mjs';

describe('T-U4: shared/shortcuts (SPEC §3, N3)', () => {
  test('fromEvent maps Latin keys as-is (including AZERTY) and falls back to code on non-Latin layouts', t => {
    const shortcuts = requireShared(t, 'shortcuts', 'M1-B');
    if (!shortcuts) return;

    assert.equal(shortcuts.fromEvent({ key: 'k', code: 'KeyK' }), 'K');
    assert.equal(
      shortcuts.fromEvent({ key: 'k', code: 'KeyK', ctrlKey: true, shiftKey: true }),
      'Ctrl+Shift+K',
    );
    assert.equal(
      shortcuts.fromEvent({ key: 'd', code: 'KeyD', altKey: true, shiftKey: true }),
      'Alt+Shift+D',
    );
    assert.equal(
      shortcuts.fromEvent({ key: 'g', code: 'KeyG', altKey: true, shiftKey: true }),
      'Alt+Shift+G',
    );
    assert.equal(
      shortcuts.fromEvent({ key: 'H', code: 'KeyH', shiftKey: true }),
      'Shift+H',
    );

    // AZERTY: Latin letter key is used as-is regardless of physical code.
    assert.equal(shortcuts.fromEvent({ key: 'z', code: 'KeyW' }), 'Z');
    assert.equal(shortcuts.fromEvent({ key: 'w', code: 'KeyZ' }), 'W');
    assert.equal(shortcuts.fromEvent({ key: 'a', code: 'KeyQ' }), 'A');
    assert.equal(shortcuts.fromEvent({ key: 'q', code: 'KeyA' }), 'Q');

    // Non-Latin layouts (Cyrillic, Greek, Kana): fall back to physical code.
    assert.equal(shortcuts.fromEvent({ key: 'я', code: 'KeyZ' }), 'Z');
    assert.equal(shortcuts.fromEvent({ key: 'й', code: 'KeyQ', ctrlKey: true }), 'Ctrl+Q');
    assert.equal(shortcuts.fromEvent({ key: 'ζ', code: 'KeyZ' }), 'Z');
    assert.equal(shortcuts.fromEvent({ key: 'あ', code: 'KeyA', shiftKey: true }), 'Shift+A');

    // Digits, navigation, and punctuation/symbol keys used in BAIM defaults.
    assert.equal(shortcuts.fromEvent({ key: '1', code: 'Digit1' }), '1');
    assert.equal(shortcuts.fromEvent({ key: 'Escape', code: 'Escape' }), 'Escape');
    assert.equal(shortcuts.fromEvent({ key: 'Enter', code: 'Enter' }), 'Enter');
    assert.equal(shortcuts.fromEvent({ key: 'Tab', code: 'Tab' }), 'Tab');
    assert.equal(shortcuts.fromEvent({ key: 'Home', code: 'Home' }), 'Home');
    assert.equal(shortcuts.fromEvent({ key: 'End', code: 'End' }), 'End');
    assert.equal(shortcuts.fromEvent({ key: 'ArrowLeft', code: 'ArrowLeft' }), 'ArrowLeft');
    assert.equal(shortcuts.fromEvent({ key: 'ArrowRight', code: 'ArrowRight' }), 'ArrowRight');
    assert.equal(shortcuts.fromEvent({ key: 'ArrowRight', code: 'ArrowRight', shiftKey: true }), 'Shift+ArrowRight');
    assert.equal(shortcuts.fromEvent({ key: ' ', code: 'Space' }), 'Space');
    assert.equal(shortcuts.fromEvent({ key: '-', code: 'Minus' }), '-');
    assert.equal(shortcuts.fromEvent({ key: '[', code: 'BracketLeft' }), '[');
    assert.equal(shortcuts.fromEvent({ key: ']', code: 'BracketRight' }), ']');
    assert.equal(shortcuts.fromEvent({ key: '\\', code: 'Backslash' }), '\\');
  });

  test('fromEvent returns null for lone modifier presses', t => {
    const shortcuts = requireShared(t, 'shortcuts', 'M1-B');
    if (!shortcuts) return;

    assert.equal(shortcuts.fromEvent({ key: 'Control', code: 'ControlLeft', ctrlKey: true }), null);
    assert.equal(shortcuts.fromEvent({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }), null);
    assert.equal(shortcuts.fromEvent({ key: 'Alt', code: 'AltLeft', altKey: true }), null);
    assert.equal(shortcuts.fromEvent({ key: 'Meta', code: 'MetaLeft', metaKey: true }), null);
    assert.equal(shortcuts.fromEvent({ key: 'AltGraph', code: 'AltRight', altKey: true }), null);
  });

  test('fromEvent honors numpadAsNav option', t => {
    const shortcuts = requireShared(t, 'shortcuts', 'M1-B');
    if (!shortcuts) return;

    assert.equal(shortcuts.fromEvent({ key: '4', code: 'Numpad4' }, { numpadAsNav: false }), '4');
    assert.equal(shortcuts.fromEvent({ key: '4', code: 'Numpad4' }, { numpadAsNav: true }), 'ArrowLeft');
    assert.equal(shortcuts.fromEvent({ key: '6', code: 'Numpad6' }, { numpadAsNav: true }), 'ArrowRight');
    assert.equal(shortcuts.fromEvent({ key: '8', code: 'Numpad8' }, { numpadAsNav: true }), 'ArrowUp');
    assert.equal(shortcuts.fromEvent({ key: '2', code: 'Numpad2' }, { numpadAsNav: true }), 'ArrowDown');
    assert.equal(shortcuts.fromEvent({ key: '7', code: 'Numpad7' }, { numpadAsNav: true }), 'Home');
    assert.equal(shortcuts.fromEvent({ key: '1', code: 'Numpad1' }, { numpadAsNav: true }), 'End');
    assert.equal(shortcuts.fromEvent({ key: '9', code: 'Numpad9' }, { numpadAsNav: true }), 'PageUp');
    assert.equal(shortcuts.fromEvent({ key: '3', code: 'Numpad3' }, { numpadAsNav: true }), 'PageDown');
  });

  test('matches compares combos and treats unbound ("") bindings as non-matching', t => {
    const shortcuts = requireShared(t, 'shortcuts', 'M1-B');
    if (!shortcuts) return;

    assert.equal(shortcuts.matches('Ctrl+Shift+K', 'Ctrl+Shift+K'), true);
    assert.equal(shortcuts.matches('Ctrl+K', 'Ctrl+Shift+K'), false);
    assert.equal(shortcuts.matches('Shift+H', 'Shift+H'), true);
    assert.equal(shortcuts.matches('H', 'Shift+H'), false);
    assert.equal(shortcuts.matches('Z', 'Z'), true);
    assert.equal(shortcuts.matches('Z', ''), false);
    assert.equal(shortcuts.matches('', ''), false);
    assert.equal(shortcuts.matches(null, 'Z'), false);
    assert.equal(shortcuts.matches('Z', undefined), false);
  });

  test('isReserved flags Firefox reserved combos and permits normal bindings', t => {
    const shortcuts = requireShared(t, 'shortcuts', 'M1-B');
    if (!shortcuts) return;

    for (const combo of ['Ctrl+Q', 'Ctrl+W', 'Ctrl+T', 'Ctrl+Shift+Q']) {
      assert.equal(shortcuts.isReserved(combo), true, `Expected ${combo} to be reserved.`);
    }
    for (const combo of ['Alt+Shift+D', 'Alt+Shift+G', 'Shift+S', 'Shift+H', 'Ctrl+S', 'Ctrl+C', 'Enter', 'Escape', 'Z', '']) {
      assert.equal(shortcuts.isReserved(combo), false, `Expected ${combo} not to be reserved.`);
    }
  });

  test('conflicts detects all duplicate bindings and ignores unbound entries', t => {
    const shortcuts = requireShared(t, 'shortcuts', 'M1-B');
    if (!shortcuts) return;

    assert.deepEqual(toHost(shortcuts.conflicts({})), []);
    assert.deepEqual(toHost(shortcuts.conflicts({ a: 'A', b: 'B', c: '', d: '' })), []);

    const two = toHost(shortcuts.conflicts({ open: 'O', dup: 'O', unbound1: '', unbound2: '' }))
      .map(pair => [...pair].sort());
    assert.deepEqual(two, [['dup', 'open']]);

    const multi = toHost(shortcuts.conflicts({
      rotL: 'E',
      rotR: 'E',
      flipH: 'Shift+H',
      flipV: 'Shift+H',
      zoomIn: '+',
    })).map(pair => [...pair].sort()).sort((a, b) => a.join(':').localeCompare(b.join(':')));
    assert.deepEqual(multi, [['flipH', 'flipV'], ['rotL', 'rotR']]);

    const triple = toHost(shortcuts.conflicts({ a: 'X', b: 'X', c: 'X' }))
      .map(pair => [...pair].sort()).sort((a, b) => a.join(':').localeCompare(b.join(':')));
    assert.deepEqual(triple, [['a', 'b'], ['a', 'c'], ['b', 'c']]);
  });

  test('N7: default key bindings have zero conflicts and no reserved combos', t => {
    const shortcuts = requireShared(t, 'shortcuts', 'M1-B');
    const schema = requireShared(t, 'schema', 'M1-B');
    if (!shortcuts || !schema) return;
    const defaults = toHost(schema.defaults());
    assert.deepEqual(
      toHost(shortcuts.conflicts(defaults.keys)),
      [],
      `SPEC N7: shortcuts.conflicts(defaults.keys) must be empty, got ${JSON.stringify(toHost(shortcuts.conflicts(defaults.keys)))}`,
    );
    for (const [action, combo] of Object.entries(defaults.keys)) {
      assert.equal(
        shortcuts.isReserved(combo),
        false,
        `Default key ${action}=${JSON.stringify(combo)} must not be a Firefox-reserved combo.`,
      );
    }
    assert.equal(defaults.keys.slideshow, 'Shift+S');
    assert.equal(defaults.keys.pip, '');
    assert.equal(defaults.keys.hz_grants, '');
    assert.equal(Object.hasOwn(defaults.keys, 'downloadAll'), true,
      'MD3: defaults.keys must declare downloadAll.');
    assert.equal(defaults.keys.downloadAll, '',
      'MD3: keys.downloadAll must default to unbound ("").');
    assert.notEqual(defaults.keys.downloadAll, 'Ctrl+Q');
  });

  test('MD3: keys.downloadAll rejects Firefox-reserved Ctrl+Q during migration and import', t => {
    const shortcuts = requireShared(t, 'shortcuts', 'M1-B');
    const schema = requireShared(t, 'schema', 'M1-B');
    if (!shortcuts || !schema) return;

    assert.equal(shortcuts.isReserved('Ctrl+Q'), true, 'Ctrl+Q must be marked reserved.');

    const migrated = toHost(schema.migrate({ keys: JSON.stringify({ downloadAll: 'Ctrl+Q' }) }));
    assert.equal(migrated.data.keys.downloadAll, '',
      'MD3: schema.migrate must clear reserved Ctrl+Q on keys.downloadAll.');
    assert(migrated.notes.some(n => /downloadAll/i.test(n) && /Ctrl\+Q/i.test(n)),
      `MD3: Expected migration note for cleared Ctrl+Q, got ${JSON.stringify(migrated.notes)}`);

    const imported = toHost(schema.importFile({ keys: { downloadAll: 'ctrl+q' } }));
    assert.equal(imported.data.keys.downloadAll, '',
      'MD3: schema.importFile must clear reserved ctrl+q on keys.downloadAll.');
  });
});
