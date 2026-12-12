# Spike S3: provenance of the vendored libraries (R2)

Status: decision document, 2026-12-08 (V2-W2); implemented in V2-W3 (§6). §1–§5 record the state before R2. Probe: Feat, running the Player package V2-W2-P (board #747, #748), with
prototypes on Firefox 161. Decision owner: the architect. Implementation: R2 in V2-W3-P (Player), with the
cross-group steps in §4.

Mozilla's policy accepts third-party libraries only as unmodified releases from an official source, and that also
applies to self-distributed signed add-ons. Every file under `src/lib/` must therefore match a published release
byte for byte. BAIM's own behaviour must live in BAIM-owned files.

## 1. Inventory (14 files)

Local SHA-256 values were re-checked by the architect at `70bc675`, and all 14 match the probe. Upstream hashes are
from the probe, except for the two npm replacements in the `acorn.min.js` and `beautify.min.js` rows: the architect
computed those from the official tarballs (§5). No step depends on cdnjs.

| File | Bytes | SHA-256 | Upstream | Verdict | R2 action |
|---|---|---|---|---|---|
| `ace/ace.js` | 473183 | `d501268416cea35288e8dd07052907ff56340a00b2e26de86fc5595251e7e37c` | `ace-builds@1.43.3` `src-min-noconflict/` (npm) | exact | keep |
| `ace/ext-inline_autocomplete.js` | 78643 | `69700b38f8624b53b9c2d148599610c4ded234209cbbacdee8ba6933d290d44b` | same | exact | keep |
| `ace/ext-language_tools.js` | 57890 | `7c9bf7051f99c0b6b3ea4560010e26baf294973b636ee7cb0f337f7c143a4cd2` | same | exact | keep |
| `ace/ext-prompt.js` | 67050 | `ee1a853ea837dfe03d9f8a9d56090d57e5cb1da1838e32106278656af69056df` | same | exact | keep |
| `ace/ext-searchbox.js` | 14152 | `ef9c2e9285518fa5e16b6f73d25c464ece1a541ed6387da4449bf8a6d913e982` | same | exact | keep |
| `ace/ext-settings_menu.js` | 17111 | `6e7ebc3bcc56a9b688beb9fdd4296e3bc30be94b3cfdd36c3f5ead4535e67c8f` | same | exact | keep |
| `ace/mode-javascript.js` | 28095 | `11fa1afc31653a6f48f742bbb7cb52cf2c16f9a0b557cbf9e2fa0e6c197f7f14` | same | exact | keep |
| `ace/theme-chrome.js` | 3877 | `2131ded9bfd8835cab931b89f67f0d1cea4f7abf4b67515a9b069f74231354ce` | same | exact | keep |
| `ace/keybinding-vscode.js` | 9178 | `6263b785ed03754d84892200d36d1decb34686195d9bacdcb512ef551b5213ad` | unminified `src-noconflict/` copy with one edit (`jumptomatching` on `Ctrl-\`/`Command-\` instead of `Ctrl-Shift-\`) | modified | replace with `src-min-noconflict/keybinding-vscode.js` (5735 B, `186d413819d63c7d03af122f7de75aeb6f8651405fa0031fe3e63586ef3c37d7`); the binding moves to a one-line `bindKey` in `SieveUI.js` |
| `ace/mode-regex.js` | 3037 | `7a2937ad7965e473bbd6ff842b15381e55c747dcf6d7fdd11a004c5976df0c8d` | none: a Reborn-authored regex mode, not in `ace-builds` | not vendored | move to `src/options/ace-mode-regex.js` (BAIM code), loaded after `ace.js` |
| `acorn.min.js` | 118389 | `b848ebea676e60b2fd03b35ea6d971130383e50dc524450e3732b139e028f4d2` | `acorn@8.19.0`: matches only the cdnjs build `ajax/libs/acorn/8.19.0/acorn.min.js` (probe). The official npm tarball has no minified file | third-party build (F102) | replace with `src/lib/acorn.js` = npm `acorn-8.19.0.tgz` → `package/dist/acorn.js` (246643 B, `b95392d79457d0357555c5ed3e56302d074b92dff119bcf3b44179500b10e9df`). Architect check: it defines the global `acorn` with `parse` (version 8.19.0) |
| `beautify.min.js` | 68073 | `54b80cfbe739da9aaf7f26e12d929e5ff80f02604eefb9ebc5f7c085861c1be5` | `js-beautify@2.0.3`: matches only the cdnjs build `ajax/libs/js-beautify/2.0.3/beautify.min.js` (probe). The official npm tarball has no minified file | third-party build (F102) | replace with `src/lib/beautify.js` = npm `js-beautify-2.0.3.tgz` → `package/js/lib/beautify.js` (149933 B, `e6faadb6576a35467538daee02f028152808b5b4d82f80aca57e6bfeb4ba11c7`). Architect check: it defines `js_beautify`, the only name `SieveUI.js` uses |
| `videojs_mod.css` | 55484 | `75f27d1b5e9303fcb512ef97a9e7001cd217aa644d71d6eec01eb8829fa1d171` | `video.js@8.23.9` `dist/video-js.css` plus `videojs-max-quality-selector@1.0.0` CSS, reformatted, no semantic change | concatenated | replace with `src/lib/video-js.css` = `dist/video-js.css` (54409 B, `fa362aecd5c3248ab96dfb98a97644f1d0fcf851a97cc6f52f3fe0295778a1c6`) |
| `videojs_mod.js` | 2442954 | `69b23164e5746f0cd84c001478cef0e342bd3a9fe683db91dfae86af1b65b0dd` | `video.js@8.23.9` `dist/video.js` plus the quality-selector plugin and 8 edited hunks (§2) | modified | replace with `src/lib/video.js` = `dist/video.js` from the npm tarball (2421968 B, `39b2fe4c70e61f8661a69f1d32aef3f7d4c4d1ad63e439a794d9dd114ca424db`). Unminified for reviewers; same lint warnings as the minified build |

## 2. The 8 changes in `videojs_mod.js` and where each one goes

| # | Change (mod line) | Class | New home and evidence |
|---|---|---|---|
| 1 | Fork banner (1–9) | drop | — |
| 2 | `Tech.addWebVttScript_()` emptied (11087) | adapter | `Tech.prototype.addWebVttScript_ = function () {}` in `player/videojs-baim-adapter.js`. `dist/video.js` bundles vtt.js and Firefox has `VTTCue`, so the remote `vjs.zencdn.net` loader is never needed. The reviewer notes (V2-W4-R) mention that unreachable URL string |
| 3 | `ownerDocument` → `getRootNode()` in sliders and `Player.handleKeyDown` (8 places) | drop | Probe 3: seek-bar drag in the open shadow root works without them (`composed` events reach the document). A `handleKeyDown` guard for `activeElement` inside the shadow root goes into the adapter only with an E2E that fails without it |
| 4 | `cloneInto(new Uint8Array(…), window)` in the VHS worker callback (55536–55538) | adapter, content only | Probe 1 reproduced the Xray error on the unmodified file in the content sandbox. `content/media/videojs-worker-bridge.js` wraps the sandbox `blob:` Worker's message listeners and adopts `event.data` shells into the content compartment, keeping `ArrayBuffer`s by reference. The S1 frame needs nothing: its `cloneInto` shim (S1 §3.1) goes away |
| 5 | `simpleSelector` uses `innerWidth × devicePixelRatio` (56869–56889, 57048, 57096) | upstream option | `html5.vhs.limitRenditionByPlayerDimensions: false` (with the existing bandwidth options) in `content/media/video.js` and `player/player.js`. This also removes the S1 frame's small-`innerWidth` cap |
| 6a | `window.isNaN` → `isNaN` (57399) | adapter, content only | Probe 2a: the window Xray lacks ES globals (`isNaN`, `BigInt`, `Number`, `Symbol`, `Infinity`, `parseFloat`). The worker bridge copies them as Xray expandos. The page's window is untouched |
| 6b | `deprecateOldCue(cue)` commented out (57410) | adapter, content only | Probe 2a: fixed by the same `event.data` adoption in the worker bridge |
| 7 | `Component` → `VjsComponent` (68481, 68493) | drop | No name clash inside the unmodified IIFE |
| 8 | `videojs-max-quality-selector@1.0.0` plus 3 Video.js 8 patches (69216–69881) | drop and replace | A BAIM `baimQualitySelector` plugin in the adapter, built on `player.qualityLevels()` with `textContent` only (no `innerHTML`). It is the base for N16 |

Prototype check (Firefox 161, all with 0 script errors): inline HLS played; the shadow-root drag worked; a multi-rendition
HLS picked 360p and showed a 3-item quality menu; the S1 strict-CSP frame played with `typeof cloneInto ===
"undefined"`; the Options Ace editor loaded the `regex`, `javascript` and `vscode` parts. Prototype lint: 0 errors,
10 warnings.

## 3. Decision

**R2 goes ahead as in §1 and §2.** The eight exact Ace files stay as they are. Every other vendored file comes from
the official npm tarball of its release:
- `videojs_mod.{js,css}` become the unmodified `video.js` and `video-js.css`;
- `acorn.min.js` and `beautify.min.js` become the unminified `acorn.js` and `beautify.js`. A CDN build is not a
  first-party distribution (F102), and the unminified files are also easier for reviewers to audit. `keybinding-vscode.js` becomes its upstream build. `mode-regex.js` leaves `src/lib/`.
BAIM behaviour moves into three BAIM-owned files:
- `src/player/videojs-baim-adapter.js`: shared by the in-page player and the S1 frame. It holds item 2, the item 8
  plugin, and the item 3 guard only if a test needs it.
- `src/content/media/videojs-worker-bridge.js`: content sandbox only. It holds items 4, 6a and 6b.
- the VHS options of item 5 in `content/media/video.js` and `player/player.js`.

Load order:
- in-page injection (`tabs.mjs`): `content/media/videojs-worker-bridge.js` → `lib/video.js` →
  `player/videojs-baim-adapter.js`;
- `player.html`: `lib/video-js.css`, `lib/video.js` → `videojs-baim-adapter.js` → `player.js`.

`src/lib/PROVENANCE.md` lists each file with its package, version, source URL (npm tarball and the path inside it) and
SHA-256.

## 4. Batches and owners (V2-W3)

| Step | Change | Owner |
|---|---|---|
| 1 | Add `src/options/ace-mode-regex.js` (moved code), load it in `options.html` after `ace.js`, and add the `jumptomatching` `bindKey` in `SieveUI.js` | UI (V2-W3-C) |
| 2 | One atomic batch: the new `src/lib` files, `PROVENANCE.md`, deletion of `videojs_mod.*` and `ace/mode-regex.js`, the upstream `keybinding-vscode.js`, the adapter, the worker bridge, the VHS options, `player.html`, and removal of the `cloneInto` shim | Player (V2-W3-P) |
| 2 | Same batch: the `tabs.mjs` injection list in the §3 order, and the `main.mjs` `get_asset` path for `videojs.css` → `lib/video-js.css` | Core (cross-group hunks) |
| 2 | Same batch: the provenance unit test (every file under `src/lib/` except `PROVENANCE.md` is listed, and its hash matches), and the T-U13 lint allow-list for the new files | Test (cross-group hunks) |
| 3 | SPEC §9 allow-list row for `lib/**` updated to the warnings `web-ext lint` reports after step 2. The prototype had ace ×5 plus `video.js`; Player posts the exact list (done: Player #824, SPEC 010b41d) | Architect |
| 4 | One atomic batch (F102): add `src/lib/acorn.js` and `src/lib/beautify.js` from the npm tarballs, delete `acorn.min.js` and `beautify.min.js`, update `PROVENANCE.md`, and switch **both** script tags in `options/options.html`: `../lib/acorn.min.js` → `../lib/acorn.js` (added for N27 by Q133) and `../lib/beautify.min.js` → `../lib/beautify.js`. Done check: `git grep -n 'acorn.min.js\|beautify.min.js' -- src scripts tests` prints nothing outside `src/lib/PROVENANCE.md` | Player |
| 4 | Same batch: `background/background.html` loads `../lib/acorn.js` | Core (cross-group hunk) |
| 4 | Same batch: `scripts/build-sieve.mjs` `acornPath` → `src/lib/acorn.js` | Lib (cross-group hunk) |
| 4 | Same batch: the acorn path in `tests/unit/helpers/fake-browser.mjs`, `t-u5`, `t-u10`, `t-u14`, `t-u16` and `v2-w1-defects` tests, and T-U13 if lint reports new warnings for the unminified files | Test (cross-group hunks) |
| 5 | SPEC §9 updated to the lint result of step 4 | Architect |

Steps 1 and 2 must land in that order: deleting `ace/mode-regex.js` before `options.html` loads the new file would
break the editor. The coordinator grants step 2's cross-group hunks or stages the owners' hunks together, as for the
V2-W1 `video.js` split.

Acceptance (SPEC R2): the provenance unit test passes; K2, S1 §4, N6 and N16 pass, as does the Options Ace editor (regex
mode, `Ctrl-\` jump), on Firefox 161 **and 140 ESR**. The probe ran on 161 only, so 140 ESR is first verified in
step 2.

## 5. Not verified here

- Firefox 140 ESR for all prototype probes.
- The lint warnings for the unminified `acorn.js` and `beautify.js` (step 4).

The npm hashes of `acorn.js` and `beautify.js` were computed by the architect from the official tarballs
(`registry.npmjs.org`), so step 4 no longer depends on cdnjs, which returned HTTP 403 here.

## 6. As landed (V2-W3)

R2 is in: ce5c5a3 (Ace regex mode), ca8ef9b (Video.js), 3e56fa7 (Acorn and JS Beautifier, step 4). `src/lib/` now
holds only files from official npm tarballs, and `src/lib/PROVENANCE.md` is the authoritative list:

| File | Source (npm tarball → path) | SHA-256 |
|---|---|---|
| `ace/*` (9 files) | `ace-builds-1.43.3.tgz` → `package/src-min-noconflict/` | per file in `PROVENANCE.md` |
| `acorn.js` | `acorn-8.19.0.tgz` → `package/dist/acorn.js` | `b95392d79457d0357555c5ed3e56302d074b92dff119bcf3b44179500b10e9df` |
| `beautify.js` | `js-beautify-2.0.3.tgz` → `package/js/lib/beautify.js` | `e6faadb6576a35467538daee02f028152808b5b4d82f80aca57e6bfeb4ba11c7` |
| `video.js` | `video.js-8.23.9.tgz` → `package/dist/video.js` | `39b2fe4c70e61f8661a69f1d32aef3f7d4c4d1ad63e439a794d9dd114ca424db` |
| `video-js.css` | `video.js-8.23.9.tgz` → `package/dist/video-js.css` | `fa362aecd5c3248ab96dfb98a97644f1d0fcf851a97cc6f52f3fe0295778a1c6` |

`acorn.min.js`, `beautify.min.js`, `videojs_mod.{js,css}` and `ace/mode-regex.js` are gone, and nothing is taken
from cdnjs.
