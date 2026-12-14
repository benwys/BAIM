# AMO Reviewer Notes — BAIM: Born Again Imagus (1.0.0)

Add-on: **BAIM: Born Again Imagus** (`short_name: "BAIM"`)
Gecko ID: `baim@born-again-imagus`
Platform: Manifest V2, Firefox desktop >= 140.0 (ESR)
License: MIT (`common/LICENSE.txt`, identical to repository `LICENSE`)
Repository: `https://github.com/benwys/BAIM`

Paths below are relative to the XPI root (under `src/` in the source repository).

## 1. Source, Build, and Expected Lint Output

- **No bundler or transpiler.** Every first-party `.js`, `.mjs`, `.html`, and `.css` file in the XPI is unminified, human-readable source copied directly from `src/`.
- **Reproducible packaging.** The XPI is built with:
  ```sh
  npm run build
  # web-ext build --source-dir src --artifacts-dir dist --overwrite-dest \
  #   --ignore-files background/sieve-remote.mjs --filename baim-{version}.xpi
  ```
- **Expected `web-ext lint` result (listed, without `--self-hosted`):** 0 errors, 10 warnings:
  - `MANIFEST_CSP` (1, `manifest.json`) — see §2.
  - `KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION` (1, `manifest.json`) — Firefox desktop only (`strict_min_version: 140.0`).
  - `DANGEROUS_EVAL` (1, `content/sieve/runtime.js:242`) — see §3.
  - `UNSAFE_VAR_ASSIGNMENT` (7: `lib/ace/*` ×5, `lib/video.js` ×2) — unmodified upstream libraries; see §5. First-party code has 0 `UNSAFE_VAR_ASSIGNMENT` warnings.

## 2. Content Security Policy (`MANIFEST_CSP`)

`manifest.json` declares:

```json
"content_security_policy": "script-src 'self'; object-src 'self'; worker-src 'self' blob:"
```

- **No `'unsafe-eval'`, no `'unsafe-inline'`, no remote origins.** Only `worker-src 'self' blob:` is added to the MV2 default.
- **Why `blob:` workers are needed:** BAIM plays HLS (`.m3u8`) and DASH (`.mpd`) video popups using the bundled, unmodified Video.js library (`lib/video.js`, which embeds `@videojs/http-streaming` / VHS). VHS spawns a `blob:` Web Worker for its MPEG-TS/fMP4 transmuxer.
- **Strict-CSP page fallback (`player/player.html`):** On normal pages, Video.js runs inside the content script. On pages whose own CSP blocks `blob:` workers (for example `worker-src 'none'` or `default-src 'none'`), a 300 ms worker probe (`content/media/video.js`) detects the block and BAIM loads `player/player.html` — the sole entry in `web_accessible_resources` — inside an iframe where only the extension's CSP applies. Firefox's default MV2 extension CSP blocks `blob:` workers as well, so `worker-src 'self' blob:` is required for the transmuxer worker inside `player/player.html`.
- **Frame isolation (`background/player.mjs`):** The popup lives in an open shadow root, so `player/player.html` never uses `window.postMessage`. Instead, the background pairs two `browser.runtime.connect` ports (`player-host:<token>` and `player:<token>`) using a one-time 128-bit random token bound to `sender.tab.id`, relaying only explicit playback/control operations.

## 3. Dynamic Code Evaluation (`DANGEROUS_EVAL`) and the Sieve Model

### What the sieve is

BAIM is an Imagus-family hover-to-enlarge add-on. Its URL-resolution rules ("sieve", stored in `data/sieve.json` with build metadata in `data/sieve-meta.json`) map hovered thumbnails and links to full-resolution media URLs, albums, and captions.

Each rule defines regex matchers (`link`, `img`) and resolution fields (`url`, `to`, `res`). Roughly 60% of the bundled rules use JavaScript expressions or page-body resolvers (fields starting with `:` or `:\n`), following the standard Imagus sieve format.

### Where sieve JS runs — and why

Sieve JavaScript compiles and runs **exclusively** in `content/sieve/runtime.js` inside Firefox's isolated **content-script sandbox**. It never runs in the background page or the options page (both enforce `script-src 'self'` without `unsafe-eval`).

There are two compilation sites in `content/sieve/runtime.js`:

1. `PVI.toFunction` (line 242): `Function(...)` compiles synchronous `url` and `to` expressions bound to the hover state object (`BAIM.pvi`).
2. `resolverFor` (line 29): `AsyncFunction` (`(async function () {}).constructor`) compiles `res` resolvers fetched from the background by rule index and `sieveRev`. When `hz.asyncRules` is enabled and a `res` rule contains synchronous `XMLHttpRequest`, the background (`background/transform.mjs`, `background/async_transform.js`) parses the rule with bundled `lib/acorn.js` and rewrites sync XHR calls into `await` calls against the bundled `content/async_request.js` helper before compiling in the content script, preventing main-thread freezes.

Content-script `Function`/`AsyncFunction` is used because synchronous `url`/`to` rules read the hovered DOM node (`this.node`, `this.TRG`) and compatibility globals (`content/sieve/compat.js`), and cross-origin rule fetches rely on MV2 content-script host permissions. Dropping JS rules would break the majority of supported sites.

### Security boundaries around sieve execution

- **Bundled and user-supplied rules only (no remote code execution):** Sieve rules come only from the reviewed `data/sieve.json` shipped inside this signed XPI, or from rules the user explicitly writes in Options → Sieve or imports from a local file or pasted JSON. The remote sieve updater is excluded from the packaged XPI, and no shipped resolver rule executes downloaded scripts or evaluates fetched responses (see §4).
- **Multi-stage validation (`shared/sieve-validate.js`):** Every bundled, imported, and edited sieve is validated before entering storage: JSON schema and field allow-list, prototype-pollution key rejection (`__proto__`, `constructor`, `prototype`), regex compilation, static ReDoS analysis, and Acorn JS syntax parsing. The reproducible build script (`scripts/build-sieve.mjs`) enforces the same gate and builds the `sfw` profile plus mainstream allow-list from a pinned upstream snapshot (`sieve/upstream/update.txt`), applying documented hygiene patches (`data/sieve-meta.json`).
- **Sender privilege separation (`background/main.mjs`):**
  - Sieve management commands (`sieve_check`, `sieve_preview`, `sieve_apply`, `sieve_undo`) require `sender.url` on BAIM's own `moz-extension:` origin (`optionsRequest`, lines 203–207).
  - `prefs_patch` from a content script is restricted to an explicit 9-key runtime allow-list under `hz` (`writeRuntimeKeys`, lines 143–155, 209–212: `lockedZoom`, `galleryGridSize`, `resizeMode`, `scaleUp`, `fullspace`, `capWrapByDef`, `mediaVolume`, `videoLoop`, `videoRate`); `replace: true` and all other keys return `{ error: "forbidden" }`.
  - Side-effecting user actions check `event.isTrusted` so web pages cannot dispatch synthetic clicks or keystrokes to trigger downloads, tab opening, clipboard writes, or history entries.
  - The compatibility `Port.send` in `content/sieve/compat.js` forwards only `{ cmd: "open", ... }` and rejects all other commands.
- **Sieve import paths, preview, and Undo:** Bundled updates on add-on upgrade go through a 3-way merge (`shared/sieve-merge.js`) that preserves user edits and custom `_` rules and saves a rollback backup. User-initiated imports take two paths (both accept only local `.json` files or pasted JSON text; URLs are never fetched):
  - **Sieve importer (Options → Sieve → Import `↓`, file or pasted JSON):** Routes through `sieve_preview` (`options/SieveUI.js:241-248`, `options/sieve-update-ui.js`), which always opens an interactive diff preview (flagging rules with new or changed JS), requires clicking "Apply changes", and saves a rollback backup for Undo (`↩`).
  - **Settings backup importer (Options menu → "Import settings" in `options/settings-io.js:76-87`, or Onboarding in `options/onboarding.js:237-258`, file or pasted JSON):** If a settings export contains a `sieve` block, it validates the payload against the settings schema and `validateSieve()` in `background/main.mjs:161-168`, then writes directly via `prefs_patch` without the interactive diff preview.

## 4. No Remote Code Execution and Network Behavior

### 4.1 Excluded remote sieve updater (`background/sieve-remote.mjs`)

- The source repository includes a development-only module `src/background/sieve-remote.mjs` used only for local development/testing of an opt-in remote sieve feed.
- **It is omitted from the packaged XPI** via `--ignore-files background/sieve-remote.mjs` (verified by `npm run test:release -- --xpi dist/baim-1.0.0.xpi`, which asserts `background/sieve-remote.mjs` and all dotfiles are absent from the archive).
- In the packaged add-on, `background/sieve.mjs` (`loadRemoteModule`, lines 329–338) catches the missing dynamic import and returns `null`:
  - `sieve_check` and remote `sieve_preview` return `{ error: "remote_disabled" }`.
  - Options (`options/sieve-update-ui.js`) hides all `[data-remote-control="true"]` elements under Options → Sieve → Details (`≡`), and Onboarding (`options/onboarding.js`) hides `#consent-section`.
  - The `alarms` permission is omitted from `manifest.json`, so no periodic background update check is scheduled.

### 4.2 Shipped resolver rules never evaluate fetched code

Distinct from the excluded remote updater above, the only dynamic compilation in the packaged add-on is `content/sieve/runtime.js` compiling rules already in storage (the reviewed `data/sieve.json` or user-supplied rules). **No shipped rule in `data/sieve.json` executes downloaded scripts or calls `eval`/`Function` on fetched responses** (where a rule fetches a site script such as `motorsport.tv/configuration.js` in `Motorsport.tv`, it reads it strictly as plain text via regex to extract configuration data like `api_key`, never executing it):

- **`YOUTUBE.res`:** Removed the upstream `base.js` fetch, `parseunthrottle` (`new Function`), and `parseDecsig` (`eval`/`new Function`). The rule reads `STS` directly from watch HTML, keeps direct `format.url` / HLS (via local bundled Video.js) / thumbnail / embed fallbacks, and skips obfuscated `signatureCipher` formats.
- **`[EXT].res`:** Removed the jsdelivr CDN Video.js download and `Function()` fallback (local bundled `lib/video.js` handles `videojs` items).
- **`DeviantArt.res` and `Olx.pl|Olx.ua.res`:** Replaced `eval(...)` string-literal decoding with a pure-JS string-escape decoder.
- **Build-time and test enforcement:** `scripts/build-sieve.mjs` enforces an Acorn AST guard (`findDynamicEvalFindings` / `checkNoDynamicEval`, rejecting `eval`, `Function`/`AsyncFunction`, `.constructor`, `import()`, `importScripts`, `setTimeout`/`setInterval` with direct string or other non-function/non-identifier first arguments — allowing function expressions, arrow functions, and identifiers — and `document.write`/`writeln`) on every sieve build, and `tests/unit/sieve-no-remote-code.test.mjs` asserts 0 findings across all 687 shipped rules in `data/sieve.json`.
- **Unreachable CDN URL string in unmodified `lib/video.js`:** Line 11103 of the unmodified upstream `lib/video.js` contains `'https://vjs.zencdn.net/vttjs/0.14.1/vtt.min.js'` inside `Tech.prototype.addWebVttScript_()` (a fallback intended for Video.js's `novtt` build). BAIM ships the full `dist/video.js` build (which already bundles WebVTT), and `player/videojs-baim-adapter.js` (lines 6–8) immediately overrides `videojs.getTech("Tech").prototype.addWebVttScript_` right after `lib/video.js` loads (both in `player/player.html` and in `content/media/video.js`). That URL is never requested and no external script is ever inserted.

### 4.3 Network behavior and no telemetry

- **No telemetry:** `browser_specific_settings.gecko.data_collection_permissions.required` is `["none"]`. BAIM collects no analytics, crash reports, or usage telemetry.
- **Media resolution and optional preloading:** By default, network requests occur only to resolve, display, open, or save media the user hovers or triggers (including optional Mass Download scans). Depending on the matched sieve rule, requests go to the hovered site and to the media providers, streaming/metadata APIs, CDNs, or linked embed hosts required to resolve that item (for example, `Motorsport.tv` posts content IDs to `api.maz.tv/v1/streams/anonymous`, `WallWidgy` maps `cdn.jsdelivr.net` thumbnails to `raw.githubusercontent.com`, and `X.COM` can follow an embedded card `player_url` returned by the post). Two preload features can request media before a specific item is hovered:
  - **Album neighbour preloading (`hz.preloadAlbum`, default `1`):** While an album popup is open, `content/preload.js` (`albumNeighbours`, lines 83–96) preloads `±N` neighbouring items from the already-resolved album URLs (set to `0` in Options → Preferences → General to disable).
  - **Page-level preloading (`hz.preload`, default `0` = off; manual shortcut `Alt+Shift+L`):** Only when the user selects "on page-load" or triggers the manual preload shortcut, `content/preload.js` (`processPreload`, lines 54–81) resolves and preloads unhovered media items on the current page.
- **Removed third-party metadata lookups:** Upstream third-party lookups that would transmit hovered video or post IDs to unrelated services have been removed or disabled in `data/sieve.json` (and are blocked by `tests/unit/sieve-no-remote-code.test.mjs`), keeping BAIM consistent with `data_collection_permissions.required: ["none"]`:
  - `returnyoutubedislikeapi.com` (removed from `YOUTUBE.res`, along with `returnDislikes`).
  - `api.vxtwitter.com` and `api.fxtwitter.com` fallbacks (`use_vxtwitter_api_fallback: false` and `use_fxtwitter_api_fallback: false` in `X.COM.res`, so `x.com`/`twitter.com` hovers never forward tweet IDs to third-party APIs; hovering explicit `vxtwitter.com` or `fxtwitter.com` links still works because those are the hovered site).
  - Unreachable `cdn-icons-png.flaticon.com` fallback string (removed from `Softpedia.res`).

## 5. Vendored Libraries and Provenance (`lib/PROVENANCE.md`)

Every one of the 13 vendored JS/CSS files under `lib/` is an **unmodified** copy extracted from its official npm release tarball (no CDN builds and no local edits); the only other file in `lib/` is the first-party manifest `lib/PROVENANCE.md`. The unit test `tests/unit/vendor-provenance.test.mjs` verifies that all 13 vendored JS/CSS files under `lib/` (every file except `lib/PROVENANCE.md`) are listed and match their recorded SHA-256 digests.

BAIM's own adaptations live in unminified first-party files outside `lib/`:

- `options/ace-mode-regex.js` — regex syntax mode for the Options sieve editor.
- `player/videojs-baim-adapter.js` — disables `addWebVttScript_`, adds the `BaimQualitySelector` menu (Video.js components + `textContent`, no `innerHTML`), theme-aware audio poster, and speed hook.
- `content/media/videojs-worker-bridge.js` — content-script-only Xray/Worker message bridge for unmodified `lib/video.js` (loaded right before `lib/video.js` in `content/media/video.js:33-35`).

| Path in XPI | Version | Official npm tarball (path inside archive) | SHA-256 |
| --- | --- | --- | --- |
| `lib/ace/ace.js` | 1.43.3 | `https://registry.npmjs.org/ace-builds/-/ace-builds-1.43.3.tgz` (`package/src-min-noconflict/`) | `d501268416cea35288e8dd07052907ff56340a00b2e26de86fc5595251e7e37c` |
| `lib/ace/ext-inline_autocomplete.js` | 1.43.3 | `https://registry.npmjs.org/ace-builds/-/ace-builds-1.43.3.tgz` (`package/src-min-noconflict/`) | `69700b38f8624b53b9c2d148599610c4ded234209cbbacdee8ba6933d290d44b` |
| `lib/ace/ext-language_tools.js` | 1.43.3 | `https://registry.npmjs.org/ace-builds/-/ace-builds-1.43.3.tgz` (`package/src-min-noconflict/`) | `7c9bf7051f99c0b6b3ea4560010e26baf294973b636ee7cb0f337f7c143a4cd2` |
| `lib/ace/ext-prompt.js` | 1.43.3 | `https://registry.npmjs.org/ace-builds/-/ace-builds-1.43.3.tgz` (`package/src-min-noconflict/`) | `ee1a853ea837dfe03d9f8a9d56090d57e5cb1da1838e32106278656af69056df` |
| `lib/ace/ext-searchbox.js` | 1.43.3 | `https://registry.npmjs.org/ace-builds/-/ace-builds-1.43.3.tgz` (`package/src-min-noconflict/`) | `ef9c2e9285518fa5e16b6f73d25c464ece1a541ed6387da4449bf8a6d913e982` |
| `lib/ace/ext-settings_menu.js` | 1.43.3 | `https://registry.npmjs.org/ace-builds/-/ace-builds-1.43.3.tgz` (`package/src-min-noconflict/`) | `6e7ebc3bcc56a9b688beb9fdd4296e3bc30be94b3cfdd36c3f5ead4535e67c8f` |
| `lib/ace/keybinding-vscode.js` | 1.43.3 | `https://registry.npmjs.org/ace-builds/-/ace-builds-1.43.3.tgz` (`package/src-min-noconflict/`) | `186d413819d63c7d03af122f7de75aeb6f8651405fa0031fe3e63586ef3c37d7` |
| `lib/ace/mode-javascript.js` | 1.43.3 | `https://registry.npmjs.org/ace-builds/-/ace-builds-1.43.3.tgz` (`package/src-min-noconflict/`) | `11fa1afc31653a6f48f742bbb7cb52cf2c16f9a0b557cbf9e2fa0e6c197f7f14` |
| `lib/ace/theme-chrome.js` | 1.43.3 | `https://registry.npmjs.org/ace-builds/-/ace-builds-1.43.3.tgz` (`package/src-min-noconflict/`) | `2131ded9bfd8835cab931b89f67f0d1cea4f7abf4b67515a9b069f74231354ce` |
| `lib/acorn.js` | 8.19.0 | `https://registry.npmjs.org/acorn/-/acorn-8.19.0.tgz` (`package/dist/acorn.js`, unminified) | `b95392d79457d0357555c5ed3e56302d074b92dff119bcf3b44179500b10e9df` |
| `lib/beautify.js` | 2.0.3 | `https://registry.npmjs.org/js-beautify/-/js-beautify-2.0.3.tgz` (`package/js/lib/beautify.js`, unminified) | `e6faadb6576a35467538daee02f028152808b5b4d82f80aca57e6bfeb4ba11c7` |
| `lib/video-js.css` | 8.23.9 | `https://registry.npmjs.org/video.js/-/video.js-8.23.9.tgz` (`package/dist/video-js.css`) | `fa362aecd5c3248ab96dfb98a97644f1d0fcf851a97cc6f52f3fe0295778a1c6` |
| `lib/video.js` | 8.23.9 | `https://registry.npmjs.org/video.js/-/video.js-8.23.9.tgz` (`package/dist/video.js`, unminified) | `39b2fe4c70e61f8661a69f1d32aef3f7d4c4d1ad63e439a794d9dd114ca424db` |

Where each library loads:

- `lib/ace/*` and `lib/beautify.js`: `options/options.html` only (sieve editor).
- `lib/acorn.js`: `background/background.html` and `options/options.html` (sieve validation and sync-XHR rewrite).
- `lib/video.js` and `lib/video-js.css`: loaded on demand on HLS/DASH hover (`content/media/video.js`, `player/player.html`, `background/main.mjs` `get_asset`).

## 6. Permissions

### Optional permissions (off by default, never requested on install or start-up)

`manifest.json` declares `"optional_permissions": ["history", "webRequest", "webRequestBlocking"]`. BAIM never requests optional permissions at install, in onboarding, or on start-up. Each feature asks via `browser.permissions.request` only when the user clicks its control in Options.

1. **`history`** — Optional "Add hovered links to the browser history" (`#hz_history` in Options → Preferences → General, `options/options.html:177-186`; `hz.history`, default `false`). Requested on change or via the "Grant permission" button in `options/options.js` (lines 819–843, 1541–1550). Private tabs are always skipped (`background/main.mjs:337`). Without the grant, automatic history additions do nothing and the manual shortcut shows a localized toast (`content/actions/history.js`).
2. **`webRequest` + `webRequestBlocking`** — Optional marker-scoped request header adapter (`background/headers.mjs`) for the small set of bundled sieve rules whose target sites require specific `Referer`, `Origin`, or `Sec-Fetch-Mode` headers on metadata fetches (rules that otherwise require a separate header-modifying extension).
   - **Controlled strictly by the permission grant:** There is no settings key; the listener exists if and only if both permissions are granted. The "Allow request header changes for sieve rules" switch in Options → Preferences → General (`#sieve_headers`, `options/options.html:188-196`; `options/options.js:845-895`) toggles `permissions.request` / `permissions.remove` on a trusted click. On `permissions.onRemoved`, `disableHeaderAdapter()` removes the listener and clears state.
   - **Narrow listener scope:** `webRequest.onBeforeSendHeaders` registers with `types: ["xmlhttprequest"]` and **only** the explicit host patterns compiled from `data/sieve-headers.json` (never `<all_urls>`).
   - **Only BAIM's own rule requests are modified:** On enabling, `enableHeaderAdapter()` generates a random 128-bit per-session secret (`crypto.randomUUID()`) and sends it to content scripts (`hello` / `sieve_headers`). `content/sieve/compat.js` appends `.<secret>` to recognized `#<marker>` fragments only on sandbox `XMLHttpRequest.prototype.open` and the resolver's `sieveFetch`. `rewriteHeaderRequest()` verifies the exact marker, session secret, host, and HTTP method (`GET`/`HEAD` by default; `POST` only for `instagram_header`), then strips the fragment and credentials before substituting `{url}`/`{origin}`. Web pages cannot observe or forge the secret, so page requests (even with a bare marker) pass through untouched.
   - **Static, reviewed header table & strict header allow-list:** `data/sieve-headers.json` ships 6 reviewed marker entries (`dcinside_header`, `ddg_header`, `fb_header`, `instagram_header`, `reddit_post_header`, `turboimagehost_header`), each recording its upstream rule source. `compileHeaderTable()` (`background/headers.mjs:2-5`) allows only `Referer`, `Origin`, `Accept`, `Accept-Language`, `User-Agent`, `Sec-Fetch-Dest`, `Sec-Fetch-Mode`, and `Sec-Fetch-Site`. Sensitive headers (`Cookie`, `Authorization`, `Host`, `Proxy-*`, etc.) are rejected at compile time (for example, `imagebam_header` is intentionally placed in `unsupported`). Arbitrary user-defined header rules are not supported.

### Required permissions

| Permission | Reason |
| --- | --- |
| `<all_urls>` | Static content script for hover-to-enlarge on any website, and cross-origin media/page resolution fetches. |
| `storage` | Persists user settings, site grants, and sieve rules in `browser.storage.local`. |
| `downloads` | Core save-media action (`Ctrl+S` / toolbar save) and the optional Mass Download module (off by default). |
| `menus` | Context menu items ("Ignore element...", "Options" on the toolbar button, and optional "Download all media" Mass Download scan). |
| `clipboardWrite` | Copy image, copy URL, and copy caption actions from shortcuts or toolbar buttons. |
| `cookies` | Required by Firefox to pass `cookieStoreId` to `downloads.download`, `tabs.create`, and `windows.create` so saving or opening media from a container tab preserves container isolation. BAIM never calls `browser.cookies` to read or modify cookies. |

## 7. Quick Reviewer Verification

1. **Install & hover:** Install the XPI in a fresh profile; `options/onboarding.html` opens once with no remote-update controls. Hover any thumbnail linking to a larger image to confirm the popup enlarges it without requesting any optional permission.
2. **No remote sieve code:** Open Options → Sieve and click Details (`≡`) to confirm there is no remote repository URL input, auto-update toggle, remote consent checkbox, or "Check & preview remote rules" button (only "Preview bundled rules" remains). Clicking Import (`↓`) to import a local `.json` sieve file opens the diff preview and requires clicking "Apply changes" (with Undo `↩` available afterwards).
3. **Optional permissions:** In Options → Preferences → General, test "Add hovered links to the browser history" (`#hz_history`) and "Allow request header changes for sieve rules" (`#sieve_headers`): verify each prompts for its optional permission only when clicked, and that turning the header adapter switch off revokes `webRequest` and `webRequestBlocking` immediately.
4. **Provenance check:** Compare the SHA-256 of any of the 13 vendored JS/CSS files in `lib/` (all files under `lib/` except first-party `lib/PROVENANCE.md`) against §5 (or `lib/PROVENANCE.md`) and the corresponding file in the official npm tarball.
