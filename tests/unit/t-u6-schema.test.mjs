import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { types } from 'node:util';
import { loadSharedContext, requireShared, SRC_DIR, toHost } from './helpers/load-shared.mjs';

describe('shared/ns (SPEC §2.2)', () => {
  test('creates globalThis.BAIM.lib once without clobbering existing entries', t => {
    const loaded = requireShared(t, 'ns', 'M1-B');
    if (!loaded) return;
    const { BAIM, extraGlobals } = loaded;
    assert.deepEqual(extraGlobals, []);
    assert.equal(typeof BAIM, 'object');
    assert.equal(typeof BAIM.lib, 'object');

    // Loading ns.js a second time in the same context must preserve existing BAIM.lib properties.
    const { BAIM: reloaded, extraGlobals: extra2 } = loadSharedContext([
      'ns.js',
      ctx => { ctx.BAIM.lib._sentinel = 42; },
      'ns.js',
    ]);
    assert.deepEqual(extra2, []);
    assert.equal(reloaded.lib._sentinel, 42);
  });
});

describe('shared/messages (SPEC §3, §4)', () => {
  test('exports frozen command map with disjoint REQUEST and NOTIFY sets covering SPEC §4', t => {
    const msg = requireShared(t, 'msg', 'M1-B');
    if (!msg) return;
    assert.equal(Object.isFrozen(msg), true, 'BAIM.lib.msg must be frozen.');
    assert(types.isSet(msg.REQUEST), 'msg.REQUEST must be a Set.');
    assert(types.isSet(msg.NOTIFY), 'msg.NOTIFY must be a Set.');

    const expectedRequests = [
      'hello', 'rule_code', 'resolve', 'resolve_in_page', 'transform_async',
      'inject_videojs', 'get_asset', 'download', 'history_add', 'site_toggle',
      'ignore_url', 'prefs_get', 'prefs_patch', 'sieve_check', 'sieve_preview',
      'sieve_apply', 'sieve_undo',
    ];
    const expectedNotifies = [
      'download_state', 'open', 'options', 'prefs_changed', 'reinit', 'enable',
      'disable', 'ignore_element', 'from_frame', 'to_frame',
    ];
    const deleted = [
      'loadScripts', 'get_status', 'resolve_cache', 'cfg_del',
      'cfg_get', 'savePrefs', 'update_sieve', 'getLocaleList', 'deinit_tabs',
    ];

    for (const cmd of expectedRequests) {
      assert(msg.REQUEST.has(cmd), `REQUEST set missing command: ${cmd}`);
      assert(!msg.NOTIFY.has(cmd), `Command ${cmd} must not be in both REQUEST and NOTIFY.`);
    }
    for (const cmd of expectedNotifies) {
      assert(msg.NOTIFY.has(cmd), `NOTIFY set missing command: ${cmd}`);
      assert(!msg.REQUEST.has(cmd), `Command ${cmd} must not be in both REQUEST and NOTIFY.`);
    }
    for (const cmd of deleted) {
      assert(!msg.REQUEST.has(cmd) && !msg.NOTIFY.has(cmd),
        `Deleted/interim command ${cmd} must not appear in REQUEST/NOTIFY.`);
    }

    // SPEC §4: interim legacy commands must no longer exist in background/main.mjs.
    const mainBg = readFileSync(join(SRC_DIR, 'background/main.mjs'), 'utf8');
    for (const legacy of ['cfg_get', 'cfg_del', 'savePrefs', 'update_sieve', 'getLocaleList', 'deinit_tabs']) {
      assert(!new RegExp(`['"]${legacy}['"]`).test(mainBg),
        `SPEC §4: Interim command ${legacy} should be removed from src/background/main.mjs.`);
    }
  });

  test('SPEC §4: shared/messages includes options (OPEN_OPTIONS) in NOTIFY', t => {
    const msg = requireShared(t, 'msg', 'M1-B');
    if (!msg) return;
    assert.equal(msg.NOTIFY.has('options'), true, 'NOTIFY set must include "options"');
    assert.equal(msg.OPEN_OPTIONS, 'options');
    assert.equal(msg.REQUEST.has('options'), false);
  });
});

const APPROVED_TOOLBAR_DEFAULTS = new Set(['XSOCTIG#RP', 'X+-FHVLR?UKSOCTIG#BPZ']);

describe('T-U6: shared/settings-schema (SPEC §3, §5, D02, D19, D20)', () => {
  test('defaults() returns schemaVersion 1 structure with all SPEC §5 keys and D19 fixes', t => {
    const schema = requireShared(t, 'schema', 'M1-B');
    if (!schema) return;
    const d = schema.defaults();

    assert.equal(d.schemaVersion, 1);
    assert.equal(typeof d.hz, 'object');
    assert.equal(typeof d.tls, 'object');
    assert.equal(typeof d.keys, 'object');
    assert(Array.isArray(d.grants));
    assert(Array.isArray(d.grantUrls));
    assert(Array.isArray(d.saveRules));
    assert.equal(typeof d.ui, 'object');
    assert.equal(typeof d.onboarding, 'object');
    assert.equal(typeof d.md, 'object');

    // SPEC §5 new hz keys and D19 toolbarButtons default.
    assert.equal(d.hz.maxW, 0);
    assert.equal(d.hz.maxH, 0);
    assert.equal(d.hz.backdrop, 0);
    assert.equal(d.hz.zoomStep, 25);
    assert.equal(d.hz.zoomInHover, false);
    assert.equal(d.hz.pixelated, false);
    assert.equal(d.hz.albumStep, 5);
    assert.equal(d.hz.toastMs, 2500);
    assert.equal(d.hz.reduceMotion, 'system');
    assert.equal(d.hz.videoRememberVolume, true);
    assert.equal(d.hz.videoRate, 1);
    assert.equal(d.hz.videoLoop, true);
    assert.equal(d.hz.slideshowSec, 4);
    assert.equal(d.hz.preloadAlbum, 1);
    assert.equal(d.hz.saveFilename, '{name}.{ext}');
    assert(APPROVED_TOOLBAR_DEFAULTS.has(d.hz.toolbarButtons),
      `F67: hz.toolbarButtons default must be an exact approved default (${[...APPROVED_TOOLBAR_DEFAULTS].join(' or ')}), got ${JSON.stringify(d.hz.toolbarButtons)}`);
    // F18: hz.history defaults to false because history is an optional permission.
    assert.equal(d.hz.history, false);

    // SPEC §5 tls, keys (D19), ui, onboarding, md.
    assert.equal(d.tls.sieveConsent, false);
    assert.equal(typeof d.tls.sieveRepository, 'string');
    assert.equal(typeof d.keys.hz_save, 'string');
    assert.equal(typeof d.keys.hz_reset, 'string');
    assert.equal(typeof d.keys.hz_copy, 'string');
    assert.equal(d.ui.theme, 'system');
    assert.equal(d.onboarding.completed, null);
    assert.equal(d.md.enabled, false);

    // SPEC §7.5 N7: default keybindings must be conflict-free.
    const shortcuts = requireShared(t, 'shortcuts', 'M1-B');
    if (shortcuts && typeof shortcuts.conflicts === 'function') {
      assert.deepEqual(toHost(shortcuts.conflicts(d.keys)), [], 'Default keys must have no shortcut conflicts.');
    }
  });

  test('migration 1 upgrades a Reborn version-0 JSON-string storage dump cleanly, purely, and idempotently', t => {
    const schema = requireShared(t, 'schema', 'M1-B');
    if (!schema) return;

    const rebornV0Dump = {
      hz: JSON.stringify({
        delay: 0,
        capWH: false,
        history: true,
        toolbarButtons: 'XSOCGIRP',
        thumbAsBG: true,
        minPopupDistance: 0,
      }),
      tls: JSON.stringify({
        autoUpdateSieve: false,
        advanced: false,
        opzoom: false,
        sendToHosts: [['Google Lens', 'https://lens.google.com/uploadbyurl?url=%url']],
      }),
      keys: JSON.stringify({ hz_fullZm: 'Z' }),
      grants: JSON.stringify([{ op: '!', url: 'x.com/' }]),
      grantUrls: JSON.stringify([]),
      sieveRepository: JSON.stringify(''),
      sieve: JSON.stringify({ _CUSTOM: { link: '^https://custom\\.test/' } }),
      sieveUpdateLast: JSON.stringify(1700000000000),
      sieveUpdateNext: JSON.stringify(1700604800000),
      active_options_page: '#sieve',
      open_settings: true,
    };
    const snapshot = structuredClone(rebornV0Dump);

    const bundledSieve = { STOCK_RULE: { link: '^https://stock\\.test/' } };
    const migrated = schema.migrate(rebornV0Dump, { bundledSieve });
    assert.deepEqual(rebornV0Dump, snapshot, 'migrate() must be pure and not mutate input.');
    assert.equal(migrated.from, 0);
    assert.equal(migrated.to, 1);
    assert(Array.isArray(migrated.notes));

    const out = migrated.data;
    assert.equal(out.schemaVersion, 1);
    // D20 & F18: falsy values (0, false, "") and stored hz.history: true survive migration.
    assert.equal(out.hz.delay, 0);
    assert.equal(out.hz.capWH, false);
    assert.equal(out.hz.history, true);
    assert.equal(out.hz.minPopupDistance, 0);
    assert.equal(out.tls.autoUpdateSieve, false);
    assert.equal(out.tls.sieveRepository, '');
    // D19 / B8 / F67: older toolbarButtons normalized to exact approved canonical default.
    assert(APPROVED_TOOLBAR_DEFAULTS.has(out.hz.toolbarButtons),
      `F67: Migrated toolbarButtons must be an exact approved default, got ${JSON.stringify(out.hz.toolbarButtons)}`);
    assert.equal(out.hz.toolbarButtons, schema.defaults().hz.toolbarButtons);
    // Settings with no UI preserved.
    assert.equal(out.hz.thumbAsBG, true);
    // Moved/translated/dropped keys.
    assert.equal(Object.hasOwn(out, 'sieveRepository'), false);
    assert.equal(Object.hasOwn(out, 'open_settings'), false);
    assert.equal(Object.hasOwn(out, 'sieveUpdateNext'), false);
    assert.equal(Object.hasOwn(out, 'sieveUpdateLast'), false);
    assert.equal(Object.hasOwn(out, 'active_options_page'), false);
    assert(out.ui.optionsSection === 'sieve' || out.ui.optionsSection === '#sieve',
      `active_options_page should map to ui.optionsSection, got ${JSON.stringify(out.ui.optionsSection)}`);
    // Grants and sieve preserved as structured objects.
    assert.deepEqual(toHost(out.grants), [{ op: '!', url: 'x.com/' }]);
    assert(Array.isArray(out.grantUrls));
    assert.deepEqual(toHost(out.sieve), { _CUSTOM: { link: '^https://custom\\.test/' } });
    assert.deepEqual(toHost(out.sieveBase), bundledSieve);

    // Idempotence: migrating v1 output again produces identical data with from === to === 1.
    const again = schema.migrate(out);
    assert.equal(again.from, 1);
    assert.equal(again.to, 1);
    assert.deepEqual(toHost(again.data), toHost(out));
  });

  test('migration 1 maps Imagus mod keys (maxw/maxh/cssdim/zoomin) and drops hz_ext*', t => {
    const schema = requireShared(t, 'schema', 'M1-B');
    if (!schema) return;

    const modV0 = {
      hz: JSON.stringify({
        maxw: 800,
        maxh: 600,
        cssdim: 0.5,
        zoomin: 1.25,
        hz_ext: 'jpg|png',
        hz_ext2: { 'image/png': 'png' },
        hz_ext3: { img: 'jpg' },
      }),
      grants: JSON.stringify([{ op: '!', url: 'example.com/' }]),
    };

    const { data } = schema.migrate(modV0);
    assert.equal(data.hz.maxW, 800);
    assert.equal(data.hz.maxH, 600);
    assert.equal(data.hz.backdrop, 50);
    assert.equal(data.hz.zoomStep, 25);
    assert.equal(Object.hasOwn(data.hz, 'hz_ext'), false);
    assert.equal(Object.hasOwn(data.hz, 'hz_ext2'), false);
    assert.equal(Object.hasOwn(data.hz, 'hz_ext3'), false);
  });

  test('D02 & validation: validate() accepts valid defaults and rejects null/non-object sieve or corrupt grants', t => {
    const schema = requireShared(t, 'schema', 'M1-B');
    if (!schema) return;

    const ok = schema.validate(schema.defaults());
    assert.equal(ok.ok, true);
    assert.deepEqual(toHost(ok.errors), []);

    const nullSieve = schema.validate({ ...schema.defaults(), sieve: null });
    assert.equal(nullSieve.ok, false);
    assert(nullSieve.errors.length > 0);

    const badSieve = schema.validate({ ...schema.defaults(), sieve: 'not-an-object' });
    assert.equal(badSieve.ok, false);
    assert(badSieve.errors.length > 0);

    const badGrants = schema.validate({ ...schema.defaults(), grants: [{ op: '!!', url: {} }] });
    assert.equal(badGrants.ok, false);
    assert(badGrants.errors.length > 0);
  });

  test('exportFile and importFile round-trip BAIM v1, Reborn, and Imagus mod exports (W1-D)', t => {
    const schema = requireShared(t, 'schema', 'M1-B');
    if (!schema) return;
    if (typeof schema.importFile !== 'function' || typeof schema.exportFile !== 'function') {
      t.todo('W1-D: schema.exportFile/importFile lands in W1-D');
      return;
    }
    const base = {
      ...schema.defaults(),
      hz: { ...schema.defaults().hz, maxW: 500 },
      sieve: { _LOCAL: { link: '^https://local\\.test/' } },
    };

    const withoutSieve = schema.exportFile(base, { includeSieve: false });
    assert(!JSON.stringify(withoutSieve).includes('_LOCAL'),
      'exportFile({ includeSieve: false }) must omit sieve rules.');
    const importedNoSieve = schema.importFile(withoutSieve);
    assert.equal(importedNoSieve.data.hz.maxW, 500);

    const withSieve = schema.exportFile(base, { includeSieve: true });
    const roundTrip = schema.importFile(withSieve);
    assert.equal(roundTrip.data.hz.maxW, 500);
    assert.deepEqual(toHost(roundTrip.data.sieve), base.sieve);
    assert(Array.isArray(roundTrip.notes));

    // Reborn export fixture.
    const rebornExport = schema.importFile({
      hz: { capWH: false, toolbarButtons: 'XSOCGIRP' },
      tls: { autoUpdateSieve: false },
      sieveRepository: 'https://example.invalid/sieve.txt',
      grants: [{ op: '!', url: 'x.com/' }],
    });
    assert.equal(rebornExport.data.schemaVersion, 1);
    assert.equal(rebornExport.data.hz.capWH, false);
    assert.equal(rebornExport.data.tls.sieveRepository, 'https://example.invalid/sieve.txt');

    // Imagus mod export fixture.
    const modExport = schema.importFile({
      hz: { maxw: 640, maxh: 480, cssdim: 0.4, zoomin: 1.5, hz_ext: 'jpg' },
      grants: [{ op: '!', url: 'mod.test/' }],
    });
    assert.equal(modExport.data.schemaVersion, 1);
    assert.equal(modExport.data.hz.maxW, 640);
    assert.equal(modExport.data.hz.maxH, 480);
    assert.equal(modExport.data.hz.backdrop, 40);
    assert.equal(modExport.data.hz.zoomStep, 50);
  });

  test('W1-D schema keys: sieveBackup, sieveMeta, and sieveUpdate.conflicts (SPEC §5)', t => {
    const schema = requireShared(t, 'schema', 'M1-B');
    if (!schema) return;
    const d = schema.defaults();
    if (!Object.hasOwn(d, 'sieveBackup') || !Object.hasOwn(d, 'sieveMeta')) {
      t.todo('W1-D: sieveBackup, sieveMeta, and sieveUpdate.conflicts land in W1-D');
      return;
    }
    assert.equal(d.sieveBackup, null);
    assert.equal(typeof d.sieveMeta, 'object');
    assert(Array.isArray(d.sieveUpdate?.conflicts));
    assert.equal(schema.validate(d).ok, true);
  });

  test('SPEC §5: migrate(src/data/defaults.json) matches schema.defaults() for every key in defaults.json', t => {
    const schema = requireShared(t, 'schema', 'M1-B');
    if (!schema) return;
    const rawDefaults = JSON.parse(readFileSync(join(SRC_DIR, 'data/defaults.json'), 'utf8'));
    const migrated = toHost(schema.migrate(rawDefaults).data);
    const canonical = toHost(schema.defaults());

    for (const [key, value] of Object.entries(rawDefaults)) {
      if (key === 'sieveRepository') {
        assert.equal(migrated.tls.sieveRepository, canonical.tls.sieveRepository,
          'defaults.json sieveRepository must migrate to canonical tls.sieveRepository.');
        continue;
      }
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        for (const subKey of Object.keys(value)) {
          assert.deepEqual(migrated[key]?.[subKey], canonical[key]?.[subKey],
            `migrate(defaults.json).${key}.${subKey} must equal schema.defaults().${key}.${subKey}`);
        }
      } else {
        assert.deepEqual(migrated[key], canonical[key],
          `migrate(defaults.json).${key} must equal schema.defaults().${key}`);
      }
    }
  });

  test('B5 (F69): schema.validate rejects every reserved combo from shortcuts.isReserved on every keys.* entry, and importFile drops them with a note', t => {
    const schema = requireShared(t, 'schema', 'M1-B');
    const shortcuts = requireShared(t, 'shortcuts', 'M1-B');
    if (!schema || !shortcuts) return;

    const defaults = toHost(schema.defaults());
    const keyNames = Object.keys(defaults.keys);
    assert(keyNames.length >= 50, `Expected full defaults.keys set, got ${keyNames.length}`);

    // Enumerate the complete Firefox reserved combo set from shortcuts.isReserved.
    const candidates = [];
    for (let c = 65; c <= 90; c++) {
      const ch = String.fromCharCode(c);
      candidates.push(`Ctrl+${ch}`, `Ctrl+Shift+${ch}`, `Alt+${ch}`, `Meta+${ch}`, `Meta+Shift+${ch}`);
    }
    for (let n = 0; n <= 9; n++) {
      candidates.push(`Ctrl+${n}`, `Alt+${n}`, `Meta+${n}`);
    }
    for (let n = 1; n <= 12; n++) {
      candidates.push(`F${n}`, `Ctrl+F${n}`, `Alt+F${n}`, `Ctrl+Shift+F${n}`);
    }
    candidates.push('Ctrl+Tab', 'Ctrl+Shift+Tab', 'Ctrl+PageUp', 'Ctrl+PageDown', 'Alt+ArrowLeft', 'Alt+ArrowRight');
    const reservedCombos = candidates.filter(combo => shortcuts.isReserved(combo));
    assert(reservedCombos.length >= 20,
      `F69: Expected full Firefox reserved combo set (>= 20), found ${reservedCombos.length}: ${reservedCombos.join(', ')}`);
    for (const core of ['Ctrl+Q', 'Ctrl+W', 'Ctrl+T', 'Ctrl+Shift+Q']) {
      assert(reservedCombos.includes(core), `Expected core reserved combo ${core} in reserved list.`);
    }

    // Exercise the full reserved-combo × keys.* matrix.
    for (const keyName of keyNames) {
      for (const combo of reservedCombos) {
        const bad = structuredClone(defaults);
        bad.keys[keyName] = combo;
        const res = schema.validate(bad);
        assert.equal(res.ok, false,
          `B5/F69: schema.validate must reject reserved combo ${combo} on keys.${keyName}.`);
        assert(res.errors.length > 0,
          `B5/F69: schema.validate must report an error for keys.${keyName}="${combo}".`);
      }
    }

    // Verify importFile drops every reserved combo with migration notes while keeping valid bindings.
    for (const combo of reservedCombos) {
      const imported = schema.importFile({
        schemaVersion: 1,
        keys: { downloadAll: combo, rotL: 'E' },
      });
      assert.equal(imported.data.keys.downloadAll, '', `B5/F69: importFile must drop reserved ${combo}.`);
      assert.equal(imported.data.keys.rotL, 'E', 'B5/F69: importFile must preserve valid binding.');
      assert(imported.notes.length > 0, `B5/F69: importFile must record a note when dropping ${combo}.`);
    }
  });

  test('B8: schema.defaults().hz.toolbarButtons is the canonical 21-letter layout and migration upgrades untouched v1 defaults while keeping custom layouts', {
    todo: 'B8: awaiting V2-W1-A toolbarButtons default and migration',
  }, t => {
    const schema = requireShared(t, 'schema', 'M1-B');
    if (!schema) return;
    const CANONICAL = 'X+-FHVLR?UKSOCTIG#BPZ';
    assert.equal(schema.defaults().hz.toolbarButtons, CANONICAL);

    for (const untouched of ['XSOCTIG#RP', 'X+-FHVLR?SOCTIG#PZ']) {
      // v0 storage migration.
      const v0 = schema.migrate({ hz: JSON.stringify({ toolbarButtons: untouched }) });
      assert.equal(v0.data.hz.toolbarButtons, CANONICAL,
        `B8: v0 migration must upgrade untouched default ${untouched} to ${CANONICAL}.`);
      // v1 storage migration.
      const v1 = schema.migrate({ schemaVersion: 1, hz: { ...toHost(schema.defaults().hz), toolbarButtons: untouched } });
      assert.equal(v1.data.hz.toolbarButtons, CANONICAL,
        `B8: v1 migration must upgrade untouched default ${untouched} to ${CANONICAL}.`);
    }

    // Custom user layout must survive migration untouched.
    const customV1 = schema.migrate({ schemaVersion: 1, hz: { ...toHost(schema.defaults().hz), toolbarButtons: 'XSOZ' } });
    assert.equal(customV1.data.hz.toolbarButtons, 'XSOZ',
      'B8: Custom user hz.toolbarButtons layout must not be overwritten by migration.');
  });
});
