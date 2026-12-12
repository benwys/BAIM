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

// SPEC §2.3 content script groups in exact load order (shared/sieve-index.js arrives in W1-A).
const EXPECTED_CONTENT_GROUPS = [
  { ordered: true, files: ['shared/ns.js', 'shared/url.js', 'shared/grants.js', 'shared/shortcuts.js', 'shared/filename.js', 'shared/messages.js'] },
  { ordered: false, first: 'content/core/state.js', files: ['content/core/state.js', 'content/core/cfg.js', 'content/core/i18n.js', 'content/core/messaging.js'] },
  { ordered: false, files: ['content/util/dom.js', 'content/util/geometry.js', 'content/util/clipboard.js'] },
  { ordered: true, files: ['content/sieve/compat.js', 'content/sieve/runtime.js', 'content/sieve/find.js', 'content/sieve/resolve.js'] },
  { ordered: true, files: ['content/popup/create.js', 'content/popup/show.js', 'content/popup/caption.js', 'content/popup/toolbar.js', 'content/popup/zoom.js', 'content/popup/gallery.js', 'content/popup/toast.js'] },
  { ordered: true, files: ['content/media/video-frame.js', 'content/media/video.js'] },
  { ordered: false, files: ['content/actions/download.js', 'content/actions/open.js', 'content/actions/history.js'] },
  { ordered: false, files: ['content/input/mouse.js', 'content/input/keyboard.js', 'content/input/wheel.js'] },
  { ordered: true, files: ['content/frames.js', 'content/preload.js', 'content/bridge.js', 'content/main.js'] },
];

const manifest = readManifest();
const mv2Todo = manifest.manifest_version === 2 ? false : 'M1-A';
const m1fTodo = manifest.name === '__MSG_APP_NAME__' ? false : 'M1-F';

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
    assert.equal(
      manifest.browser_specific_settings?.gecko?.update_url,
      'https://benwys.github.io/BAIM/updates.json',
      'U8: Gecko manifest must declare update_url pointing to https://benwys.github.io/BAIM/updates.json.',
    );

    const perms = new Set(manifest.permissions || []);
    const optPerms = new Set(manifest.optional_permissions || []);
    assert(!perms.has('userScripts') && !optPerms.has('userScripts'),
      'MV2 manifest must not declare userScripts.');
    assert(!perms.has('notifications'), 'MV2 manifest drops notifications permission.');
    assert(!perms.has('alarms') && !optPerms.has('alarms'),
      'R3 (§11.1): Release manifest must not declare alarms permission.');
    assert.equal(manifest.host_permissions, undefined, 'MV2 uses permissions, not host_permissions.');

    const expectedPerms = ['<all_urls>', 'storage', 'downloads', 'menus', 'clipboardWrite', 'cookies'];
    assert.equal(manifest.permissions?.length, expectedPerms.length,
      `R3 (§11.1): Manifest permissions must have no duplicates, got ${JSON.stringify(manifest.permissions)}`);
    assert.deepEqual(perms, new Set(expectedPerms));
    assert.deepEqual(manifest.optional_permissions, ['history', 'webRequest', 'webRequestBlocking']);

    // R3 (SPEC §1.5 v2 changes): release metadata and self-contained SVG toolbar icon.
    assert.equal(manifest.homepage_url, 'https://github.com/benwys/BAIM',
      'R3: Manifest homepage_url must point to https://github.com/benwys/BAIM.');
    assert.deepEqual(manifest.developer, {
      name: 'BAIM contributors',
      url: 'https://github.com/benwys/BAIM',
    }, 'R3: Manifest developer metadata must match SPEC §1.5.');
    assert.equal(manifest.browser_action?.default_icon, 'common/img/icon-18.svg',
      'R3: browser_action.default_icon must be common/img/icon-18.svg.');
    const svgIconPath = join(SRC_DIR, 'common/img/icon-18.svg');
    assert.equal(existsSync(svgIconPath), true, 'R3: src/common/img/icon-18.svg must exist.');
    const svgText = readFileSync(svgIconPath, 'utf8');
    assert.match(svgText, /<svg\b/i, 'R3: common/img/icon-18.svg must be a valid SVG document.');
    assert.equal(/<script\b/i.test(svgText), false, 'R3: common/img/icon-18.svg must not contain <script>.');
    assert.equal(/(?:href|src)\s*=\s*["']\s*https?:|url\(\s*["']?\s*https?:/i.test(svgText), false,
      'R3: common/img/icon-18.svg must be self-contained with no external HTTP(S) references.');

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

  test('no userScripts, onUserScript, or userScriptPorts references remain in src/', () => {
    const hits = [];
    const re = /\b(?:userScripts|onUserScript\w*|userScriptPorts)\b/;
    for (const file of walkFiles(SRC_DIR)) {
      if (!/\.(?:js|mjs|html|json)$/.test(file)) continue;
      const content = readFileSync(file, 'utf8');
      if (re.test(content)) hits.push(relative(SRC_DIR, file));
    }
    assert.deepEqual(hits, [], `Found userScripts references in: ${hits.join(', ')}`);
  });

  test('M1-A content split: content.js and service.js are removed and no content file exceeds 900 lines', () => {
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

  test('M1-F exit manifest: localized name/action title, 48/96/128 icons, exact §2.3 script order', {
    todo: m1fTodo,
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
    let cursor = 0;
    for (const group of EXPECTED_CONTENT_GROUPS) {
      const slice = normalized.slice(cursor, cursor + group.files.length);
      if (group.ordered) {
        assert.deepEqual(slice, group.files);
      } else {
        assert.deepEqual([...slice].sort(), [...group.files].sort());
        if (group.first) assert.equal(slice[0], group.first);
      }
      cursor += group.files.length;
    }
    assert.equal(cursor, normalized.length, `Unexpected trailing content scripts: ${normalized.slice(cursor).join(', ')}`);
    assert.equal(js.at(-1), 'content/main.js', 'content/main.js must load last.');
    if (js.includes('shared/sieve-index.js')) {
      assert.equal(js.indexOf('shared/sieve-index.js'), js.indexOf('shared/filename.js') + 1);
    }
  });

  test('U2 release packaging: package.json build excludes background/sieve-remote.mjs', () => {
    const pkg = JSON.parse(readFileSync(join(SRC_DIR, '..', 'package.json'), 'utf8'));
    const buildCmd = pkg.scripts?.build || '';
    const buildDevCmd = pkg.scripts?.['build:dev'] || '';
    assert.match(buildCmd, /\bweb-ext\s+build\b/, 'scripts.build must invoke web-ext build.');
    assert.match(buildCmd, /--ignore-files\s+[^\n]*background\/sieve-remote\.mjs/,
      'scripts.build must exclude background/sieve-remote.mjs from the AMO release XPI.');
    assert.match(buildCmd, /--filename\s+baim-\{version\}\.xpi/,
      'scripts.build must emit baim-{version}.xpi.');
    assert.match(buildDevCmd, /\bweb-ext\s+build\b/, 'scripts["build:dev"] must invoke web-ext build.');
    assert.equal(buildDevCmd.includes('sieve-remote.mjs'), false,
      'scripts["build:dev"] must retain background/sieve-remote.mjs for local dev builds.');
  });
});
