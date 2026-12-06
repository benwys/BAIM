import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, test } from 'node:test';
import { SRC_DIR } from './helpers/load-shared.mjs';

function readManifest() {
  return JSON.parse(readFileSync(join(SRC_DIR, 'manifest.json'), 'utf8'));
}

function walkFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      if (name === 'lib') continue;
      walkFiles(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

// SPEC §2.3 exact content script load order (shared/sieve-index.js arrives in W1-A).
const EXPECTED_CONTENT_ORDER_M1 = [
  'shared/ns.js',
  'shared/url.js',
  'shared/grants.js',
  'shared/shortcuts.js',
  'shared/filename.js',
  'shared/messages.js',
  'content/core/state.js',
  'content/core/cfg.js',
  'content/core/i18n.js',
  'content/core/messaging.js',
  'content/util/dom.js',
  'content/util/geometry.js',
  'content/util/clipboard.js',
  'content/sieve/compat.js',
  'content/sieve/runtime.js',
  'content/sieve/find.js',
  'content/sieve/resolve.js',
  'content/popup/create.js',
  'content/popup/show.js',
  'content/popup/caption.js',
  'content/popup/toolbar.js',
  'content/popup/zoom.js',
  'content/popup/gallery.js',
  'content/popup/toast.js',
  'content/media/video.js',
  'content/actions/download.js',
  'content/actions/open.js',
  'content/actions/history.js',
  'content/input/mouse.js',
  'content/input/keyboard.js',
  'content/input/wheel.js',
  'content/frames.js',
  'content/preload.js',
  'content/bridge.js',
  'content/main.js',
];

const manifest = readManifest();
const mv2Todo = manifest.manifest_version === 2 ? false : 'M1-A';

describe('T-U11: manifest invariants and content layout (SPEC §1.5, §2.3, §9)', () => {
  test('baseline manifest invariants: options_ui and data_collection_permissions', () => {
    assert.deepEqual(manifest.options_ui, { page: 'options/options.html', open_in_tab: true });
    assert.deepEqual(
      manifest.browser_specific_settings?.gecko?.data_collection_permissions?.required,
      ['none'],
    );
    assert.equal(manifest.default_locale, 'en');
    assert.equal(manifest.incognito, 'spanning');
  });

  test('MV2 platform invariants: gecko id, strict_min_version 140.0, no userScripts, persistent background.html, static content_scripts', {
    todo: mv2Todo,
  }, () => {
    assert.equal(manifest.manifest_version, 2);
    assert.equal(manifest.browser_specific_settings?.gecko?.id, 'baim@born-again-imagus');
    assert.equal(manifest.browser_specific_settings?.gecko?.strict_min_version, '140.0');

    const perms = new Set(manifest.permissions || []);
    const optPerms = new Set(manifest.optional_permissions || []);
    assert(!perms.has('userScripts') && !optPerms.has('userScripts'),
      'MV2 manifest must not declare userScripts.');
    assert(!perms.has('notifications'), 'MV2 manifest drops notifications permission.');
    assert.equal(manifest.host_permissions, undefined, 'MV2 uses permissions, not host_permissions.');

    for (const required of ['<all_urls>', 'storage', 'downloads', 'menus', 'alarms', 'clipboardWrite', 'cookies']) {
      assert(perms.has(required), `MV2 manifest missing required permission: ${required}`);
    }
    assert.deepEqual(manifest.optional_permissions, ['history']);

    assert.deepEqual(manifest.background, {
      page: 'background/background.html',
      persistent: true,
    });
    assert(Array.isArray(manifest.content_scripts) && manifest.content_scripts.length === 1);
    const [cs] = manifest.content_scripts;
    assert.deepEqual(cs.matches, ['<all_urls>']);
    assert.equal(cs.all_frames, true);
    assert.equal(cs.match_about_blank, true);
    assert.equal(cs.run_at, 'document_idle');
  });

  test('no userScripts, onUserScript, or userScriptPorts references remain in src/', {
    todo: 'M1-C',
  }, () => {
    const hits = [];
    const re = /\b(?:userScripts|onUserScript\w*|userScriptPorts)\b/;
    for (const file of walkFiles(SRC_DIR)) {
      if (!/\.(?:js|mjs|html|json)$/.test(file)) continue;
      const content = readFileSync(file, 'utf8');
      if (re.test(content)) hits.push(relative(SRC_DIR, file));
    }
    assert.deepEqual(hits, [], `Found userScripts references in: ${hits.join(', ')}`);
  });

  test('M1-F exit manifest: localized name/action title, 48/96/128 icons, exact §2.3 script order, <=900 line content files', {
    todo: 'M1-F',
  }, () => {
    assert.equal(manifest.name, '__MSG_APP_NAME__');
    assert.equal(manifest.short_name, 'BAIM');
    assert.equal(manifest.description, '__MSG_APP_DESCRIPTION__');
    assert.equal(manifest.browser_action?.default_title, '__MSG_ACTION_TITLE__');
    assert.deepEqual(manifest.icons, {
      '48': 'common/img/icon-48.png',
      '96': 'common/img/icon-96.png',
      '128': 'common/img/icon.png',
    });

    const js = manifest.content_scripts?.[0]?.js || [];
    const normalized = js.filter(file => file !== 'shared/sieve-index.js');
    assert.deepEqual(normalized, EXPECTED_CONTENT_ORDER_M1);
    if (js.includes('shared/sieve-index.js')) {
      assert.equal(js.indexOf('shared/sieve-index.js'), js.indexOf('shared/filename.js') + 1);
    }

    assert.equal(existsSync(join(SRC_DIR, 'content/content.js')), false, 'content.js must be removed.');
    assert.equal(existsSync(join(SRC_DIR, 'background/service.js')), false, 'service.js must be removed.');

    const oversized = [];
    for (const file of walkFiles(join(SRC_DIR, 'content'))) {
      if (!file.endsWith('.js')) continue;
      const lines = readFileSync(file, 'utf8').split('\n').length;
      if (lines > 900) oversized.push(`${relative(SRC_DIR, file)} (${lines} lines)`);
    }
    assert.deepEqual(oversized, [], `Content files exceeding 900 lines: ${oversized.join(', ')}`);
  });
});
