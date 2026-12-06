import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { requireShared, toHost } from './helpers/load-shared.mjs';

describe('T-U4: shared/shortcuts (M1 subset: SPEC §3, N3)', () => {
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

    // AZERTY: key="z" at physical KeyW must stay "Z".
    assert.equal(shortcuts.fromEvent({ key: 'z', code: 'KeyW' }), 'Z');
    assert.equal(shortcuts.fromEvent({ key: 'w', code: 'KeyZ' }), 'W');

    // Cyrillic fallback: non-Latin key="я" with code="KeyZ" falls back to "Z".
    assert.equal(shortcuts.fromEvent({ key: 'я', code: 'KeyZ' }), 'Z');
    assert.equal(
      shortcuts.fromEvent({ key: 'й', code: 'KeyQ', ctrlKey: true }),
      'Ctrl+Q',
    );

    // Digits and standard navigation keys.
    assert.equal(shortcuts.fromEvent({ key: '1', code: 'Digit1' }), '1');
    assert.equal(shortcuts.fromEvent({ key: 'Escape', code: 'Escape' }), 'Escape');
    assert.equal(shortcuts.fromEvent({ key: 'Enter', code: 'Enter' }), 'Enter');
    assert.equal(shortcuts.fromEvent({ key: 'ArrowRight', code: 'ArrowRight' }), 'ArrowRight');
    assert.equal(shortcuts.fromEvent({ key: ' ', code: 'Space' }), 'Space');
  });

  test('fromEvent returns null for lone modifier presses', t => {
    const shortcuts = requireShared(t, 'shortcuts', 'M1-B');
    if (!shortcuts) return;

    assert.equal(shortcuts.fromEvent({ key: 'Control', code: 'ControlLeft', ctrlKey: true }), null);
    assert.equal(shortcuts.fromEvent({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }), null);
    assert.equal(shortcuts.fromEvent({ key: 'Alt', code: 'AltLeft', altKey: true }), null);
    assert.equal(shortcuts.fromEvent({ key: 'Meta', code: 'MetaLeft', metaKey: true }), null);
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
    assert.equal(shortcuts.matches('Z', 'Z'), true);
    assert.equal(shortcuts.matches('Z', ''), false);
    assert.equal(shortcuts.matches('', ''), false);
    assert.equal(shortcuts.matches(null, 'Z'), false);
  });

  test('isReserved flags Firefox reserved combos and permits normal bindings', t => {
    const shortcuts = requireShared(t, 'shortcuts', 'M1-B');
    if (!shortcuts) return;

    for (const combo of ['Ctrl+Q', 'Ctrl+W', 'Ctrl+T', 'Ctrl+Shift+Q']) {
      assert.equal(shortcuts.isReserved(combo), true, `Expected ${combo} to be reserved.`);
    }
    for (const combo of ['Alt+Shift+D', 'Shift+S', 'Enter', 'Escape', 'Z', '']) {
      assert.equal(shortcuts.isReserved(combo), false, `Expected ${combo} not to be reserved.`);
    }
  });

  test('conflicts detects duplicate shortcut bindings (W2)', t => {
    const shortcuts = requireShared(t, 'shortcuts', 'M1-B');
    if (!shortcuts) return;
    if (typeof shortcuts.conflicts !== 'function') {
      t.todo('W2-A: shortcuts.conflicts lands in W2');
      return;
    }
    const pairs = toHost(shortcuts.conflicts({ open: 'O', dup: 'O', unbound1: '', unbound2: '' }))
      .map(pair => [...pair].sort());
    assert.deepEqual(pairs, [['dup', 'open']]);
  });
});
