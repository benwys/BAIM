# BAIM (Born Again Imagus) — Design Specification

Status: design baseline for Phase 2, 2026-12-06. Inputs: `docs/research/reborn.md` (defects `D01`–`D38`),
`docs/research/imagus-mod.md`, `docs/research/mass-download.md` (defects `MD-01`–`MD-22`), the baseline `src/`
(Imagus Reborn 2026.11.29), and a live platform probe in Firefox 161.0.1 (section 1.2).
The work plan is in [ROADMAP.md](ROADMAP.md). Words in **bold** inside contracts are normative.

## 1. Platform decision

### 1.1 Decision

| Topic | Decision |
|---|---|
| Manifest | **Manifest V2, Firefox only.** No `userScripts` permission. |
| Content code | Static `content_scripts` (`<all_urls>`, `all_frames: true`, `match_about_blank: true`). They work immediately after install. |
| Sieve JS (`url`, `to`, `res`) | Runs in the content-script sandbox with `Function` / `AsyncFunction` and the same `this` object as in Reborn. |
| Background | `background.page` = `background/background.html`, `"persistent": true`. It loads classic shared scripts, then one ES module entry point. |
| `strict_min_version` | **`140.0`**. Firefox 140 is the ESR line. It is the minimum for `data_collection_permissions`, which clears the Reborn lint warning. |
| Gecko ID | New ID `baim@born-again-imagus`, kept by U1 (2026-12-08). Storage is not shared with Reborn. Users bring settings over with Import (N2). |
| Version | `0.1.0` for M1. Semver after that. |

### 1.2 Evidence (Firefox 161.0.1, headless, puppeteer-core 26, test page served with `Content-Security-Policy: default-src 'none'; script-src 'none'; connect-src 'none'; worker-src 'none'`)

| Probe in the content script | MV2 | MV3 (`content_scripts`) |
|---|---|---|
| `Function('return 6*7')()` | `42` | `EvalError: call to Function() blocked by CSP` |
| `AsyncFunction` | works | blocked |
| Cross-origin `fetch` / `XMLHttpRequest` (host permission granted, no CORS headers) | works | `NetworkError` |
| `new Worker(blob:)` | blocked by page CSP | blocked by page CSP |
| `runtime.onMessage` / `tabs.sendMessage` | native | native |
| Background `Function()` | blocked (extension CSP) | blocked |
| MV2 `background.page` with `<script type="module">`, `persistent: true`, `strict_min_version: 140.0` | loads and answers messages; `web-ext lint`: 0 errors, warnings `DANGEROUS_EVAL` and `KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION` | — |

Mozilla has stated that Firefox has no plan to remove MV2. A change would be announced at least 12 months ahead
(Mozilla blog, 2025-02-25, and press coverage in September 2026 after Chrome removed MV2).

### 1.3 Rejected alternatives

- **Reborn's MV3 with `userScripts` only** (`D01`). Nothing works until an optional permission is granted. That is the silent failure this project has to remove.
- **MV3 `ISOLATED` content script plus `userScripts` for sieve JS.** 60.9 % of rules (411/675) would still need an opt-in. It also needs a cross-world bridge for `this.node`, `this.TRG` and `this.stack`, and MV3 content scripts lose cross-origin XHR (probe), which 84 rules use.
- **MV3 sandbox page, AST interpreter, or QuickJS-WASM.** These are asynchronous only, have no DOM access, or carry AMO policy risk. They also break synchronous `to`/`url` rules (`reborn.md` §3a).

### 1.4 Consequences

- `D01`, `D03`, `D05` and `D10` disappear: no permission gate, no async listener registration, `tabs.sendMessage` reaches content, no script registration.
- The `Port` and `userScriptPorts` code, `configureWorld`, `loadScripts` and the options permission banner and polling are deleted.
- Video.js is injected on demand with `tabs.executeScript({ frameId, file })`. Since R2 (V2-W3-P, S3 §3) the files are, in order, `content/media/videojs-worker-bridge.js`, the unmodified `lib/video.js` and `player/videojs-baim-adapter.js`, and `get_asset` `videojs.css` serves `lib/video-js.css`. v1 injected the modified `lib/videojs_mod.js`. This replaces the 2.4 MB `get_file` transfer and `Function(code)()` (`D09`).
- **Not fixed by MV2:** `blob:` workers still follow the page CSP, so `D15` (HLS/DASH on Steam) needs the separate spike W4-S1 in the roadmap.
- **AMO remote-code policy:** sieve JS comes from a remote repository. BAIM never applies remote sieve code silently. Every update goes through the diff preview and needs user confirmation (N8). Automatic checks only *notify*. Onboarding asks for consent before the first remote fetch. The bundled `data/sieve.json` works offline. Listing on AMO versus self-distribution is user decision U2.

### 1.5 Manifest (target for M1)

```jsonc
{
  "manifest_version": 2,
  "name": "__MSG_APP_NAME__", "short_name": "BAIM", "version": "0.1.0",
  "description": "__MSG_APP_DESCRIPTION__", "default_locale": "en",
  "browser_specific_settings": { "gecko": {
    "id": "baim@born-again-imagus", "strict_min_version": "140.0",
    "data_collection_permissions": { "required": ["none"] } } },
  "icons": { "48": "common/img/icon-48.png", "96": "common/img/icon-96.png", "128": "common/img/icon.png" },
  "browser_action": { "default_icon": "common/img/icon-18.png", "default_title": "__MSG_ACTION_TITLE__" },
  "permissions": ["<all_urls>", "storage", "downloads", "menus", "alarms", "clipboardWrite", "cookies"],
  "optional_permissions": ["history"],
  "incognito": "spanning",
  "background": { "page": "background/background.html", "persistent": true },
  "content_scripts": [{ "matches": ["<all_urls>"], "all_frames": true, "match_about_blank": true,
    "run_at": "document_idle", "js": [ /* exact load order: section 2.3 */ ] }],
  "options_ui": { "page": "options/options.html", "open_in_tab": true },
  "commands": { /* none in M1; browser-level shortcuts are optional (N3) */ }
}
```

Permission rationale: `downloads` covers save, the core feature. `history` is optional because it is off by default
(port from the mod, P7). `notifications` is dropped because errors show as in-page toasts. `menus` covers the
"ignore element", "Options" and site toggle items. `alarms` drives sieve update checks.
`clipboardWrite` lets copy image and copy URL work outside the transient user activation window (`D29`).
`cookies` is required by `downloads.download({ cookieStoreId })` (MDN). BAIM passes the tab's `cookieStoreId` so
saving from a container tab uses that container's cookies (§6.4, N5, MD3). BAIM never reads or writes cookies itself. With
`<all_urls>` already requested, it adds no new site access.

**M1 staging:** the manifest above is the M1 *exit* state. Until M1-C (locale keys) and M1-D (icons) land, M1-A keeps
the existing `common/img/icon.png` and `icon-18.png`, a literal `"name": "BAIM"` and the existing `__MSG_APP_DESCRIPTION__`, so
`scripts/check.mjs` (manifest file references) stays green. Package M1-F switches to the final values (ROADMAP).

**v2 changes to the manifest above:**
- V2-W1-A (U8): `browser_specific_settings.gecko.update_url` = `https://benwys.github.io/BAIM/updates.json`. The listed
  1.0.0 package leaves it out (U11).
- V2-W2-A (R3, Core #681):
  - `permissions` = `["<all_urls>", "storage", "downloads", "menus", "clipboardWrite", "cookies"]` (no `alarms`, §11.1),
    and `optional_permissions` stays `["history"]`.
  - `homepage_url` = `https://github.com/benwys/BAIM`, and `developer` = `{ "name": "BAIM contributors", "url":
    "https://github.com/benwys/BAIM" }`.
  - `browser_action.default_icon` = `common/img/icon-18.svg` (self-contained SVG, no external references).
  - The background calls `browser.alarms` only when the API exists. A manifest variant that grants `alarms` keeps the
    weekly C3 check, and without it, C3 checks run only from Options.
  - T-U11 and `test:release` (Q3) assert these values.

## 2. Target architecture

### 2.1 Runtime contexts

| Context | Files | Owns |
|---|---|---|
| Background page (persistent) | `src/background/**`, `src/shared/**`, `lib/acorn.js` (npm `acorn@8.19.0`) | Settings store and migrations, sieve store, compile, update and merge, grants evaluation, `resolve` fetches, downloads, history, menus, toolbar toggle and badge, async transform, frame relay, Mass Download engine (optional) |
| Content script (every frame) | `src/shared/**`, `src/content/**` | Hover engine, sieve matching and JS execution, popup UI in shadow DOM, input, media, gallery, client side of actions |
| Options page | `src/shared/**`, `src/options/**`, `lib/ace`, `lib/acorn.js`, `lib/beautify.js` (npm `js-beautify@2.0.3`) | Settings UI, sieve editor and update preview, grants, import/export, onboarding, themes |
| Mass Download (optional) | `src/mass-download/**` | Section 7.3. Injected only when `md.enabled` |

### 2.2 File layout

```
src/
  manifest.json
  _locales/<14 locales>/messages.json   en + pl complete; others keep existing keys (fallback to en)
  data/defaults.json  data/sieve.json  data/locales.json   (paths are a test contract)
  shared/            classic scripts, pure, no DOM and no browser.* (unit-tested in Node)
    ns.js            creates globalThis.BAIM = { lib: {}, ... } once
    grants.js        BAIM.lib.grants      host-anchored matcher (D11, D16)
    url.js           BAIM.lib.url         safe URL parse, host, extension, isVideoUrl, normalize
    filename.js      BAIM.lib.filename    sanitize, template expansion, MIME→ext (D12, P8, N5)
    shortcuts.js     BAIM.lib.shortcuts   KeyboardEvent → combo string, matching, conflicts (N3)
    settings-schema.js BAIM.lib.schema    defaults merge, validation, migrations (§5)
    sieve-merge.js   BAIM.lib.sieveMerge  three-way merge and diff model (N8, D14)
    sieve-index.js   BAIM.lib.sieveIndex  rule pre-filter index (N12)
    messages.js      BAIM.lib.msg         command names, request/notify kind (§4)
  background/
    background.html  loads acorn, shared/*.js, then <script type="module" src="main.mjs">
    main.mjs         top-level listener registration, ready gate, router
    store.mjs        storage.local access, write queue (mutex), change fan-out
    sieve.mjs        load, compile cache, rule JS lookup, update check/fetch (no auto-apply)
    resolve.mjs      `resolve` page fetch (D07, D08), container/private policy (§6.4)
    downloads.mjs    save pipeline (D12), Referer header, cookieStoreId, incognito
    tabs.mjs         per-tab enable state, toolbar toggle, badge, SPA URL updates (D05, D17)
    menus.mjs        context menus
    transform.mjs    wraps async_transform.js (D31)
    async_transform.js  existing (moved logic, fixed)
  content/           classic scripts sharing one sandbox global; order matters (section 2.3)
    core/state.js core/cfg.js core/messaging.js core/i18n.js
    util/dom.js util/geometry.js util/clipboard.js
    sieve/compat.js sieve/runtime.js sieve/find.js sieve/resolve.js   (compat.js = sieve globals, §2.5)
    popup/create.js popup/show.js popup/caption.js popup/toolbar.js popup/zoom.js popup/gallery.js popup/toast.js
    media/video-frame.js media/video.js   (video-frame.js: S1 frame controller, split out of video.js in V2-W1-P)
    actions/download.js actions/open.js actions/history.js
    input/mouse.js input/keyboard.js input/wheel.js
    frames.js preload.js bridge.js main.js
    styles.css async_request.js
  options/ options.html options.css options.js SieveUI.js + new: settings-io.js theme.js shortcuts-ui.js sieve-update-ui.js onboarding.html onboarding.js
  common/app.js      options-only helpers (`buildNodes`, `app`); the legacy `readCfg`/`shortcut`/`Port` go in W2-C
  player/            W4-A only: extension-origin player frame for strict-CSP pages (docs/spikes/S1-video-iframe.md)
  mass-download/ (optional module, section 7.3)
  lib/ vendored, unmodified releases only; each file listed with source and SHA-256 in lib/PROVENANCE.md (R2)
```

### 2.3 Content script contract

- **Load order** (manifest `js` array): `shared/ns.js`, `shared/url.js`, `shared/grants.js`, `shared/shortcuts.js`,
  `shared/filename.js`, `shared/sieve-index.js`, `shared/messages.js`, then `content/core/*` (state, cfg, i18n, messaging),
  `content/util/*`, `content/sieve/*` (compat, runtime, find, resolve), `content/popup/*` (create, show, caption, toolbar, zoom, gallery, toast),
  `content/media/video-frame.js`, `content/media/video.js`, `content/actions/*`, `content/input/*`, `content/frames.js`, `content/preload.js`,
  `content/bridge.js`, and **`content/main.js` last**. Only `main.js` has side effects at load time (listeners, `hello`).
- **One state object.** `content/core/state.js` creates `BAIM.pvi`, the Reborn `PVI` object, with every state field
  Reborn declares. Each later file *adds methods* with `Object.assign(BAIM.pvi, { … })`, and no file replaces another file's
  methods. Helpers that are not methods go into `BAIM.content.<area>`. All files start with `"use strict"` and an IIFE.
- **Sieve execution environment (frozen; §2.5).** Rule code is compiled with `Function`/`AsyncFunction`, so it sees
  only the content sandbox's *global* scope, not IIFE locals. BAIM therefore defines a fixed set of sandbox globals in
  `content/sieve/compat.js` and keeps the `this` object compatible. Everything else BAIM defines lives under `BAIM`.

- **Lifecycle:** `main.js` exposes `init()`, `deinit()` and `reinit()`. `deinit` **removes every listener, observer,
  timer and Video.js player it created** (`D09`, `D13`, §g leaks). Lifecycle tests count listeners through a debug counter
  (`BAIM.debug.listenerCount()`, compiled in always; read-only).
- **Lazy sieve build (PF2, V2-W2-A, Core #686).** A frame compiles the rule regexes and builds the sieve index on its
  first rule lookup, not at `hello`. A new sieve configuration resets the build, and the next lookup builds again.
  `BAIM.debug.sieveBuildCount()` (compiled in always; read-only) returns the number of builds in that frame, so a frame
  that never receives a mouseover reports `0`.
- **Passive child frames (PF2).** A child frame creates the popup DOM only on its first media lookup. Preload-all stays
  opt-in.
- **Popup creation is synchronous and idempotent** (`D06`). `create()` builds the shadow host and nodes in one go.
  Styles go in as a `<style>` element filled from a cached CSS string loaded once per frame. The popup stays
  `visibility:hidden` until styles are applied.
- **Bridge** (`content/bridge.js`) is the only surface optional modules may use:
  `BAIM.bridge = Object.freeze({ probeElement(el), resolveElement(el, {timeoutMs}) → Promise<{urls, album, error}>,
  onGalleryState(cb) → unsubscribe, getOpenGallery() → {list, index, gridEl}|null, setHoverSuppressed(bool),
  getOverlayRoot() → ShadowRoot, getPrefs(), onPrefsChanged(cb) → unsubscribe })`. Mass Download must not touch `BAIM.pvi`.

### 2.4 Background contract

- `main.mjs` registers **every** `runtime.onMessage`, `menus.onClicked`, `browserAction.onClicked`, `tabs.onUpdated`,
  `tabs.onRemoved`, `downloads.onChanged`, `alarms.onAlarm`, `runtime.onInstalled` and `permissions.onAdded/onRemoved`
  listener synchronously at top level. Since R3 (V2-W2-A) the release manifest has no `alarms`: the alarm listener and
  the start-up alarm exist only when a manifest variant grants the API (`browser.alarms` is defined). Each handler starts with `await ready`, where
  `ready` = migrate, then load settings, then compile the sieve. If `ready` rejects, the error is logged, the badge shows `!`,
  and every request gets `{ error: "not_ready" }`. Nothing fails without a trace.
- `store.mjs`: `get(keys) → object`, `patch(partial, {origin}) → Promise<void>` (serialized by one promise chain;
  A-01/A-07 from MD), `onChange(cb)`. Values are stored as structured objects, never JSON strings, after migration 1.
  Patches compare per key, and only `sieve` changes trigger a recompile (`D23`).
- **Change fan-out:** after a `patch`, the background sends `{cmd:"prefs_changed", changed:[keys], runtimeOnly, replaced, sieveRev}`
  to all tabs. `changed` uses dotted paths for `hz.*` and `ui.*`, and `sieveRev` follows B3 (§4). `runtimeOnly` is true
  when every changed key is live:
  - `ui.theme` (popup chrome theme, N10) or an `md.*` key;
  - a content-origin write of a key in the B2 allow-list ("Write scopes" below);
  - from V2-W2 (PF2, Core #686), from any sender, one of the shared live keys `hz.scrollDelay`, `hz.zoomStep`,
    `hz.zoomInHover`, `hz.fzExitTo`, `hz.albumStep`, `hz.preloadAlbum`, `hz.slideshowSec`, `hz.wheelVolume`,
    `hz.toastMs`, `hz.reduceMotion`, `hz.videoRememberVolume`.

  Content applies live keys without `reinit`, and its list (`content/core/messaging.js` `livePrefs`) matches the
  background's. Any other key, for example `hz.delay`, triggers `reinit`, and so does every `replaced` patch.
  `replaced` (import "replace" mode, factory reset) also cancels pending debounced runtime saves. Content debounces only
  `lockedZoom` and `galleryGridSize`. (Updated after the post-M1 review: the code was right, and the SPEC
  listed three keys.)
- **Write scopes (B2, V2-W1; Core #538, Feat #552, Player #540).** A `prefs_patch` from a content script may only
  patch `hz`, and only these keys: the view keys `lockedZoom`, `galleryGridSize`, `resizeMode`, `scaleUp`, `fullspace`,
  `capWrapByDef`, and the media memory keys `mediaVolume`, `videoLoop`, `videoRate`. `replace` is refused. Anything else
  returns `{error:"forbidden"}` and logs `[BAIM prefs]`. Current writers: Feat `hz.resizeMode` (`popup/toolbar.js`) and
  `hz.lockedZoom` (`popup/zoom.js`); Player `hz.mediaVolume` and `hz.videoLoop` (`media/video.js`); Core's input
  files the other view keys. Senders on BAIM's own origin keep full access: Options, onboarding, and the Mass Download
  page (`options/mass-download.js` writes `{md}`). A new content writer is agreed with Core first and added to this list
  in the same wave.

### 2.5 Sieve compatibility contract

Evidence: a static scan of the bundled `src/data/sieve.json` (675 rules; acorn, free identifiers and `this.`/`that.` members, 2026-12-06).

1. **`this`** is `BAIM.pvi`, which keeps every Reborn `PVI` field and method name. Members read by bundled rules include `node` (100 rules),
   `TRG` (73), `find` (23), `CNT` (11), `stack` (7), `album` (5), `show`, `set`, `DIV`, `timers`, `CAP`, `fullZm`, `KEYS_TARGET`,
   `styleAdded` and `prepareCaption`. More than 60 rules also store their own caches on `this` (`_flickr`, `_vkvideo_token_`, …).
2. **Methods are patched at runtime by rules.** `[EXT]` wraps `show`, `set`, `reset`, `resetNode`, `wheeler`, `fzClickAct`,
   `prepareCaption` and `switchToHiResInFZ`, and `REDDIT_media` wraps `find`. **BAIM's own code must call these methods through the object
   (`BAIM.pvi.show(…)`) on every call, never through a captured local reference**, so the patches take effect.
3. **Sandbox globals that rules read** (in Reborn they came from `common/app.js`):

   | Global | Value in BAIM | Used by (bundled) |
   |---|---|---|
   | `cfg` | getter for the current settings in the Reborn shape (`cfg.hz.*`, `cfg.keys.*`, `cfg.app`). **Existing `hz`/`keys` key names are never renamed** | PIXIV, X.COM, INSTAGRAM_html, iNaturalist, [EXT] (`capWH`, `mediaVolume`, `keys.hz_open`) |
   | `app` | `{ name: "BAIM", version }` (rules compare it with `"Imagus mod"`, so mod-only branches stay off, as in Reborn) | Postimages |
   | `platform` | the string `"firefox"`, exactly as in Reborn (`platform.firefox` stays `undefined`, as in Reborn) | Postimages, Displate, BHPhotoVideo, [EXT] |
   | `Port` | compatibility object: `send(msg)` forwards `{cmd:"open", url, nf}` to `open`. Any other `cmd` logs `[BAIM sieve] unsupported Port command` and returns `Promise<{error:"unsupported"}>`. `listen()` is a logged no-op | [EXT], Postimages (mod branch) |
   | `catchEvent` | a plain object | [EXT] |
   | `videojs` | defined by the injected Video.js (`tabs.executeScript` runs in the same sandbox) | [EXT] |
   | `content` | Firefox-native page window (`content.XMLHttpRequest`). **Never shadowed** | Displate, BHPhotoVideo |
   | `loadVideoJS` | **not defined** (Reborn did not define it, and [EXT] tests `typeof`) | [EXT] |

4. **Sloppy mode.** Rule code is compiled without a `"use strict"` prefix. Bundled rules create implicit globals (`x`, `img`, `i`, `arr`,
   `data`, `$data`, …; 18 rules), which land on the shared sandbox global. BAIM's own code must not read any global besides
   `BAIM`, the table above and standard web/JS globals.
5. **Arguments:** `to`/`url` functions get `$ = arguments` (match groups). `res` gets `$` with `$._` (page body), `$[0]` (URL), and so on,
   as in Reborn. Throwing or returning invalid values follows §6.1.
6. **Tests:** T-U5 checks (a) every `this.X`/`that.X` *read but not assigned* by a bundled rule is a declared `BAIM.pvi` member,
   and (b) every free identifier *read but never assigned* in a bundled rule is a standard global or listed in table 3.
   Scope analysis for (b) follows **sloppy-mode semantics** (item 4): a function declaration inside a block also binds its name in
   the enclosing function scope (ECMAScript Annex B.3.3), so `nt`, `getComments`, `player_response`, `video_response` and
   `getDislikes` in `YOUTUBE.res` are declared, not free. Real upstream rule bugs go into a **named exception list** in the test,
   keyed `rule:field → identifiers`, each with a reason. The only entry today is `Photo.Sibnet.ru:res → imgNum` (it should be
   `this.imgNum`; that path throws a `ReferenceError`, which §6.1 logs and turns into the loader error state). The test fails when an
   exception is stale (the identifier is no longer free), so the list can only shrink. The bundled-sieve build fixes it with a
   hygiene patch (§6.10), and the entry is then removed (verifier F15).
   E2E: one fixture rule per global in table 3 (`cfg.hz.capWH`, `Port.send` open, `platform`, `app.name`) runs without errors, and one
   fixture rule wraps `this.show` and observes the call.

## 3. Shared pure-module interfaces

All of them are deterministic functions with no I/O. They are the first unit-test targets.

| Module | Interface |
|---|---|
| `grants` | `compile(rules) → {matchers, errors}`. `evaluate(compiled, url) → "allow"|"block"|"none"`. Rules are `{op, url}` with `op ∈ {"!","!!","~","~~",";"}`. A host-form rule `!:example.com/path` matches `example.com` and `*.example.com` with a path prefix only. `x.com/` **does not** match `yandex.com`. Invalid regexes go to `errors` and are skipped, never thrown. `toggleOriginRule(rules, url) → rules` for the toolbar toggle. |
| `url` | `parse(str, base?) → URL|null`, `host(str) → string|""`, `extension(str) → string|""`, `isVideoUrl(str)`, `isHttpUrl(str)` |
| `filename` | `sanitizeSegment(s)`: strips `\/:*?"<>|` and control characters, rejects `.` and `..`, trims trailing dots and spaces, guards Windows reserved names, limits to 255 bytes UTF-8. `expand(template, ctx) → path` with tokens `{name} {ext} {index} {album} {page_host} {link_host} {file_host} {Y} {M} {D} {h} {m} {s} {title}`; unknown tokens stay literal and every segment is sanitized. `withExtension(name, ext)` never doubles an extension. `extFromMime(mime)` |
| `shortcuts` | `fromEvent({key, code, ctrlKey, altKey, shiftKey, metaKey}, {numpadAsNav}) → "Ctrl+Shift+K"|null`. Matching rule: a Latin letter or digit `key` is used as-is. Non-Latin layouts fall back to `code`, so `KeyQ` gives `Q`. `matches(combo, binding)`. `conflicts(bindings) → [[a,b]]`. `isReserved(combo)` covers Firefox reserved combos such as `Ctrl+Q`, `Ctrl+W`, `Ctrl+T` and `Ctrl+Shift+Q` |
| `schema` | `defaults()`. `migrate(data) → {data, from, to, notes[]}`. `validate(data) → {ok, errors[]}`. `exportFile(data, {includeSieve}) → object`. `importFile(obj) → {data, notes}`, which accepts BAIM v1, Reborn exports and Imagus mod exports |
| `sieveMerge` | `merge({base, local, remote, renames?}) → {result, changes: [{name, kind: "added"|"updated"|"removed"|"conflict"|"kept-local"|"local-only"|"off-kept"}]}`, where `result` already holds the default choice for every conflict (keep local). `applyChoices(mergeOutput, {[name]: "local"|"remote"}) → sieve`. Exact rules in §6.8 |
| `sieveValidate` | `validate(sieve, {parse?, stages?}) → {ok, errors[], warnings[], quarantined[]}`; each entry is `{rule, field, stage, message}`. `parse` is injected (acorn in the background, absent in Node unit tests unless the test passes it). `analyzeRegex(source) → {severity:"none"|"low"|"high", reason}`. Stages in §6.9 |
| `sieveIndex` | `build(sieve) → index`. `candidates(index, {url, host}) → ruleIds[]`. These are always a superset of the rules whose `link`/`img` regex can match. Rules with no extractable host literal go to a catch-all bucket |
| `msg` | Frozen map of command names, plus `REQUEST` and `NOTIFY` sets (§4) |

## 4. Message protocol

- Envelope: `{ cmd: string, ...payload }`. Transport: content/options to background uses `runtime.sendMessage`. The background replies by
  **returning a Promise only for `REQUEST` commands**. For `NOTIFY` commands it returns `undefined` (`D18`).
  Background to content uses `tabs.sendMessage(tabId, msg, {frameId})`, and the content side routes by `cmd`.
- Errors: a request resolves to `{ error: code, message? }`. It never rejects without a reply, and content shows a toast for user actions.

| cmd | Kind | From → to | Payload → response |
|---|---|---|---|
| `hello` | REQ | C→B | `{}` → `{ enabled, isTop, frameId, incognito, sieveRev, prefs:{hz,keys,tls,grantUrls,ui,sieve*}, app:{name,version}, messages }` (*rules without `res` code). `sieveRev` (B3) is a top-level integer that changes on every sieve compile |
| `rule_code` | REQ | C→B | `{ ruleId, field:"res", sieveRev }` → `{ code }` (cached per frame) or `{ error:"stale_sieve" }` when `sieveRev` differs from the background's (B3) |
| `resolve` | REQ | C→B | `{ url, ruleId, params, sieveRev }` → `{ m, params, noloop? }` or `{ error }` (`D07`). Fetch policy in §6.4. B3: `sieveRev` is required and checked on receipt and again after the fetch completes. A mismatch replies `{ error:"stale_sieve" }`, and content re-runs `hello` and retries the hover once, without needing another mouse move. Only the result of the new request is shown |
| `resolve_in_page` | REQ | B→C | `{ url, postData? }` → `{ status, body, finalUrl, type }` or `{ error }`. Used for private and container tabs (§6.4) |
| `transform_async` | REQ | C→B | `{ code }` → `{ code }` or `{ error }` |
| `inject_videojs` | REQ | C→B | `{ frameToken }` → `{ ok }`. `frameToken` is a random id per content-script instance (`state.js`). The background runs `tabs.executeScript(sender.tab.id, {frameId, file})` once per `(frameId, frameToken)`, so a navigated frame is injected again |
| `get_asset` | REQ | C→B | `{ name: "styles.css"|"videojs.css" }` → `{ text }` (allow-list) |
| `download` | REQ | C→B | `{ url, filenameCtx, referer, priorityExt, blob?, alterDownload? }` → `{ ok, id }` or `{ error }`. Completion arrives later as `download_state`. **Retry:** if the background download fails with a non-`USER_*` error or yields an HTML file, the background sends the same message back as B→C `download` with `alterDownload:true`. Content fetches the file itself and sends it again with `blob` (size cap: post-M1 review issue 3) |
| `download_state` | NOTIFY | B→C | `{ id, state: "complete"|"interrupted", error? }` |
| `open` | NOTIFY | C/O→B | `{ url|urls[], active, inWindow, … }`. The new tab or window keeps the source tab's `cookieStoreId` and private state, also on the fallback attempt (B1). If both attempts fail, the background logs it and sends `open_failed` to the originating frame |
| `open_failed` | NOTIFY | B→C | `{}` to the frame that sent `open` (B1, Core #539). Content shows the localized `OPEN_FAILED` toast |
| `options` | NOTIFY | C→B | `{}`: opens the options page (toolbar button and key). The `msg` constant is `OPEN_OPTIONS` |
| `player_open` | REQ | C→B | Reserved for W4-A (`docs/spikes/S1-video-iframe.md` §3.2): `{ src, type, … }` → `{ token }`. The player frame pairs through `runtime.connect` ports named `player:<token>` and `player-host:<token>` |
| `history_add` | REQ | C→B | `{ url, toggle }` → `{ ok }`, `{ error:"incognito" }` or `{ error:"no_permission" }`. A sender in a private tab gets `incognito` before the permission check, and the background never touches history for it (Q4, Core #586) |
| `site_toggle` | REQ | C→B | `{}` → `{ enabled }` (same effect as the toolbar click) |
| `ignore_url` | REQ | C→B | `{ rule }` → `{ ok }` |
| `prefs_get` | REQ | C/O→B | `{ keys[] }` → `{ …values }` |
| `prefs_patch` | REQ | C/O→B | `{ patch, replace?: bool }` → `{ ok }` or `{ error, details }`. `replace` swaps the whole settings set (import "replace" mode, factory reset). Content debounces runtime keys for 500 ms (`D23`) |
| `prefs_changed` | NOTIFY | B→C/O | `{ changed: [keys], runtimeOnly?, replaced?, sieveRev }` (§2.4; the options page gets `changed` only). Content ignores a `sieveRev` older than the one it already holds, so a late notification cannot undo a completed refresh (B3) |
| `reinit` / `enable` / `disable` | NOTIFY | B→C | `{}` |
| `ignore_element` | NOTIFY | B→C | `{}` to the menu's `frameId` only |
| `from_frame` / `to_frame` | NOTIFY | C→B→C | unchanged Reborn relay (`D34` fixes on the receiving side) |
| `sieve_check` | REQ | O→B | `{}` → `{ available, remoteDate?, error? }` (conditional GET with ETag/Last-Modified on `tls.sieveRepository`; no GitHub API). `{error:"remote_disabled"}` when the build has no remote channel (§6.7) and `{error:"no_consent"}` without consent; neither makes a network request |
| `sieve_preview` | REQ | O→B | `{ source:"remote"|"bundled"|"file", text? }` → `{ token, changes[], validation:{errors[], warnings[], quarantined[]}, meta:{date?, sha256, ruleCount} }`. Never writes |
| `sieve_apply` | REQ | O→B | `{ token, choices }` → `{ ok, counts }`. Writes `sieve`, `sieveBase`, `sieveMeta`, `sieveUpdate` and, **only if the merge changed `sieve`**, `sieveBackup`, all in one patch. The comparison (`sievesEqual`) is per rule and in order, ignores the date sentinel, and compares canonical JSON. A no-op merge therefore keeps the previous backup, so Undo still reaches the last real change. The same rule applies to the C1 merge on add-on update |
| `sieve_undo` | REQ | O→B | `{}` → `{ ok }`, `{ error:"no_backup" }` or `{ error:"invalid_backup" }` (the backup's `sieve` fails `sieveValidate`). Restores the `sieveBackup` envelope (§5) in one patch and sets `sieveBackup` to `null` (one level) |
| `md:*` | — | — | reserved namespace for Mass Download (§7.3) |

Deleted: `loadScripts`, `get_status`, `resolve_cache`, `cfg_del` (replaced by import `replace` mode), and the `get_file` of Video.js.
The interim M1 commands (`cfg_get`, `cfg_del`, `savePrefs`, `update_sieve`, `getLocaleList`, `deinit_tabs`) no longer have
senders after W1-C and are removed in W2-A. `BAIM.lib.msg.REQUEST`/`NOTIFY` must equal the background's routing tables;
a unit test checks this.

## 5. Settings schema and migrations

`storage.local` top-level keys at **schemaVersion 1**:

| Key | Type | Notes |
|---|---|---|
| `schemaVersion` | number | `1`. If it is missing, the data is version 0 (Reborn layout with values stored as JSON strings) |
| `hz` | object | Reborn's 57 keys **plus** `maxW`(0), `maxH`(0), `backdrop`(0..90, %), `zoomStep`(25, %), `zoomInHover`(false), `fzExitTo`("close"|"hover"), `pixelated`(false), `albumStep`(5), `toastMs`(2500), `reduceMotion`("system"|"on"|"off"), `videoRememberVolume`(true), `videoRate`(1), `videoLoop`(true), `slideshowSec`(4), `preloadAlbum`(1), `saveFilename`("{name}.{ext}"), `resizeMode`, and `toolbarButtons` default `"XSOCTIG#RP"` (`D19`; from V2-W1 `"X+-FHVLR?UKSOCTIG#BPZ"`, B8) |
| `tls` | object | Reborn keys (**`autoUpdateSieve` keeps its name**; it now means "check weekly and notify", and only acts when `sieveConsent` is true) plus `sieveRepository` (moved from the top level), `sieveConsent` (false = the opt-in remote channel of §6.7 is off; set only by an explicit user action in onboarding or options) |
| `keys` | object | Reborn keys plus defaults for `hz_save`, `hz_reset`, `hz_copy` (`D19`), and new actions in §7.5 N3. Values are combo strings from `shortcuts.fromEvent`, `""` = unbound |
| `grants`, `grantUrls` | array<`{op,url}`|`{op:";",txt}`> | plain strings only. Never RegExp objects (mod `#76`) |
| `sieve` | object | rule name → rule. Unchanged rule format |
| `sieveBase` | object | last applied upstream snapshot (bundled or remote), used as the merge base (N8). Full rules, not hashes, so conflicts can show a 3-way diff |
| `sieveBackup` | object\|null | One-level undo envelope written by a `sieve_apply` (C2 file import or C3) or a C1 merge that changes `sieve`. Settings import (N2) and the options sieve editor do not write it: `{ sieve, sieveBase, sieveMeta, sieveUpdate:{lastApplied, etag, lastModified, conflicts} }`. That is the whole sieve state before the write, so Undo also restores the merge base and the metadata, and the same file previews as "updated" again. `sieve_undo` also accepts the legacy W2 form, a flat rule map (restores `sieve` only). Not written when the merge leaves `sieve` unchanged (§4 `sieve_apply`). Added in W2-D (envelope since Q38/F31); absent = `null` |
| `sieveMeta` | object | `{ source:"bundled"|"remote"|"file", date, sha256, upstreamCommit?, appliedAt }` of the snapshot in `sieveBase`. Added in W2-D |
| `sieveUpdate` | object | `{ lastCheck, lastApplied, etag, lastModified, available, conflicts:[names] }` (replaces `sieveUpdateLast`/`Next`) |
| `saveRules` | array<`{host, dir}`> | per-site folder templates (N5) |
| `ui` | object | `{ theme:"system"|"light"|"dark", optionsSection }` (replaces raw `active_options_page`) |
| `onboarding` | object | `{ completed: version|null }` |
| `md` | object | Mass Download settings (§7.3), `md.enabled=false` |

Rules:
- **Source of defaults:** `BAIM.lib.schema.defaults()` is the only runtime source. `src/data/defaults.json` is the
  **version-0 seed** that the e2e harness writes (Reborn layout and key encoding: `keys.hz_toggle: "D"` means Reborn's
  hard-coded `Alt+Shift+D`), and migration 1 maps it. Keys added after Reborn exist only in `defaults()`. A unit test
  (T-U6) checks that `migrate(defaults.json)` equals `defaults()` for every key that `defaults.json` holds.
- `migrate()` is a list `[{to: n, run(data) → data}]` applied in order from `schemaVersion` to the latest. It is **pure and idempotent**,
  and runs in the background before `ready`. It is also used by `settings_import`. **Migration 1:** parse JSON-string
  values; move `sieveRepository` into `tls`; translate `active_options_page`; drop `open_settings`, `sieveUpdateNext` and
  `sieveUpdateLast`; normalize `hz.toolbarButtons` for every older value (not only `2026.10.31`); map mod keys
  (`maxw`/`maxh`, `cssdim`, `zoomin` → `zoomStep`, `hz_ext*` dropped); validate grants; seed `sieveBase` from the
  bundled sieve. The merge uses `??`/`hasOwn`, so `""`, `0` and `false` survive (`D20`).
- **Settings with no UI** (`thumbAsBG*`, `capLinkText`, `follow`, `minPopupDistance`, `hoverCss`, `tls.advanced`) are kept as stored
  values. The options page shows them under "Advanced (no UI)" as read-only JSON. They are not deleted.
- A save is **atomic per patch** and validated. An invalid `sieve` (null or not an object) is rejected with an error and nothing is written (`D02`).
- Test contract: the e2e harness seeds `storage.local` in the version-0 format, with `tls.autoUpdateSieve=false`. That data must load through migration 1.

## 6. Sieve subsystem

1. **Execution:** `to`/`url` JS stays synchronous through `Function`, and `res` JS runs through `AsyncFunction`, both in content. JS is compiled lazily and cached per rule id per frame.
   An exception in rule JS logs `[BAIM sieve <name>]` with the error, shows the loader error state, and never leaves the spinner running.
2. **`skip_resolve` (D04):** `find()` never returns a Promise to a synchronous caller. The resolve path is async from start to end. A test covers
   one rule of each kind (regex, sync JS, async `res`) on the second hover.
3. **Async transform:** keep `async_transform.js` and `async_request.js`, with `D31` fixed. `mapAsync`/`forEachAsync` are defined non-enumerable on a
   **private copy**, not by mutating the page `Array.prototype` (content sandbox Xrays already isolate them; this must be documented and tested).
4. **Resolve fetch location:** normal tabs fetch in the background, as Reborn does. If `sender.tab.incognito` is set or
   `cookieStoreId !== "firefox-default"`, the background asks the requesting frame (`resolve_in_page`) to fetch with
   its own cookie jar. This fixes the private and container cookie leak (mod `#50`, Bugzilla 1833842). It times out after 20 s and caps the body at 8 MiB.
5. **Index (N12):** `find()` evaluates only `sieveIndex.candidates()` for the hovered URL's host. Results must be identical to a full scan (T-U7).
6. **Update (N8):** a check never modifies `sieve`. Apply means `sieveMerge.merge({base: sieveBase, local: sieve, remote})` (§6.8), then
   `sieveValidate` (§6.9), then a preview, then the user's choices, then one patch that writes `sieve`, `sieveBase`,
   `sieveMeta` and (only when `sieve` changes) `sieveBackup`. Sources and policy are in §6.7. Evidence for §6.7–§6.10: `docs/research/sieve.md` (§3, §4) and its prototypes in
   `docs/research/sieve-tools/` (reference only; production code lives in `src/shared/**` and `scripts/**`).

`D31` (W2-A) covers the async-transform defects found in `sieve.md` §1.4: the trigger becomes an acorn check for an `.open()` whose
third argument is `false`/`0`/`!1` (fixes `APNews`, `Discogs_2`, `FACEBOOK_vid`, `ImageBam`); the shim rethrows network errors
when no `onerror` is set, and adds `responseType` (setter), `responseURL`, `getResponseHeader`, `getAllResponseHeaders`,
`onreadystatechange`, `addEventListener`, `overrideMimeType` and `abort`. Sync XHR inside `to` (`[Google_Images]`) stays as is in v1
(logged as a known limitation; `to` must remain synchronous).

### 6.7 Sieve sources, consent and Mozilla policy

**Policy fact.** Mozilla's Add-on Policies apply to *all* signed add-ons, listed and self-distributed, and §4.2 says
"Add-ons must be self-contained and not load remote code for execution" (`sieve.md` §3.2). Sieve rules carry JS (411 of 674 bundled rules),
which BAIM runs through `Function`/`AsyncFunction`. Downloading rules from the web and running them is therefore remote code, whatever
the distribution channel. Release Firefox only installs signed XPIs, so "self-distributed" does not avoid the policy. (Imagus mod
and Reborn are listed with remote updates; that is precedent, not permission.)

| Channel | What it is | Policy status | Default |
|---|---|---|---|
| **C1 Bundled** | `src/data/sieve.json`, built by §6.10 and reviewed with each release. On `runtime.onInstalled` with `reason:"update"`, if the bundled `sieve-meta.json` `sha256` differs from `sieveMeta.sha256` and its `date` is not older than `sieveMeta.date` (a newer remote snapshot is never downgraded), the background merges it into the user's sieve (§6.8, after the `ready` gate). Non-conflicting changes apply without a prompt (this is reviewed add-on code), and the same patch writes `sieveBackup` if `sieve` changes (§5). Conflicts keep the local rule and are stored as `sieveUpdate.conflicts` (names); the options page shows a banner that opens the preview, and the toolbar title mentions them. The badge `!` stays reserved for the `ready` failure. **Older bundled date (B11, V2-W1-C):** the rules are not downgraded, but the hygiene patches in `sieve-meta.json` `patches` that the local sieve lacks go through the same 3-way merge: `updated` for rules the user did not edit, a conflict (local rule kept) for edited ones. `sieveMeta.date`, `source` and `sha256` stay as they were, and `sieveBackup` is written if `sieve` changes. `onAddonUpdate()` returns `{ok, applied, hygieneOnly, changed, updated, patchesApplied, conflicts, quarantined}`, or `{skipped:true, reason:"older_date"}` when no patch applies | Compliant | **On** (always) |
| **C2 Local file or text** | Options → Sieve → Import. The user picks a file or pastes JSON. Same preview, validation and merge as C3 | Compliant: user-provided, not fetched by the add-on (the same as editing a rule in the editor) | Available |
| **C3 Remote feed** | Fetch of `tls.sieveRepository` (default `kuzn123/Imagus-Sieve-RuBoard` `update.txt`, jsDelivr mirror on HTTP 429, 5xx or timeout). Checks only notify; Apply always goes through the preview | **Not compliant** for any signed build when the feed contains JS | **Off**: code isolated in `src/background/sieve-remote.mjs`, consent required |

C3 rules (W2-D):
- The fetcher lives only in `src/background/sieve-remote.mjs`. `sieve.mjs` loads it with a dynamic `import()`. If the file is absent,
  `sieve_check` answers `{error:"remote_disabled"}` and options/onboarding hide every remote control (no dead UI). The release build for
  AMO (`web-ext build --ignore-files background/sieve-remote.mjs`, wired by W4-C) leaves it out. The development tree keeps it so the
  tests can cover it.
- **Consent:** nothing is fetched unless `tls.sieveConsent === true`. The consent control shows the warning
  "Remote sieve rules run JavaScript on the pages you visit. Enable only sources you trust." (localized). Changing `sieveRepository`
  resets `sieveConsent` to false. A fresh install never fetches (Reborn `service.js:305` downloaded on first run; BAIM does not).
- **Transport:** HTTPS only, also for the final URL after redirects; 10 s timeout through `AbortController`; 8 MiB cap checked on
  `Content-Length` and on the bytes read, with `body.cancel()` on overflow; conditional requests with `ETag`/`If-Modified-Since`
  (304 = nothing new). No `api.github.com` (it returned 403 rate-limit in testing).
- **Cadence:** with `autoUpdateSieve` and consent, a weekly alarm checks after the `ready` gate (fixes Reborn's cold-start read of
  unloaded prefs). A check stores `sieveUpdate.available` and sets the badge; it never applies.
- **Integrity:** the preview shows the SHA-256 of the fetched text and the change counts, and lists rules whose JS is new or changed.
  BAIM does not sign feeds in v1 (no BAIM-hosted feed exists; see U3).

### 6.8 Three-way merge (`BAIM.lib.sieveMerge`)

Definitions: B = `sieveBase`, L = local `sieve`, R = incoming (bundled, file or remote). `body(rule)` = canonical JSON of the rule with
sorted keys and **without `off`** (`note` is part of the body). `isOff(rule)` = `Boolean(rule.off)`. The date sentinel
(`{link:"^sieve_date$"}`) is metadata: it is always taken from R, never reported, and skipped by `compileSieve`.

| Case | Result | `kind` |
|---|---|---|
| name starts with `_` (in L) | L's rule, untouched, even if R has the same name | `kept-local` (only if R has it) |
| in L, not in B, not in R | keep L (custom rules survive without `_`) | `local-only` |
| not in L, not in B, in R | take R | `added` |
| in L and R, not in B | equal bodies → R; different → conflict | — / `conflict` |
| in B, L, R; `body(L)=body(B)` | take R's body | `updated` if `body(R)≠body(B)` |
| in B, L, R; `body(L)≠body(B)`, `body(R)=body(B)` | keep L | `kept-local` |
| in B, L, R; both changed, `body(L)≠body(R)` | conflict, default keep L | `conflict` |
| in B and L, not in R; `body(L)=body(B)` | remove | `removed` |
| in B and L, not in R; L edited | conflict, default keep L | `conflict` |
| in B and R, not in L (user deleted it) | stays deleted | `kept-local` if `body(R)≠body(B)` |

**`off` toggles**, applied after the body decision for every rule present in both L and the result: if `isOff(L) ≠ isOff(B)` the user
toggled it, so keep `isOff(L)` (`off-kept` when R changed `off` too); otherwise take `isOff(R)`. This fixes Reborn `service.js:151-155`,
which re-enabled rules that upstream had just disabled. A rule not in B counts as `isOff(B)=false`.

**Order** (rule order is match priority): `_` rules first, in L's order; then R's order; then each remaining L rule (local-only or kept
after removal) is inserted right after its nearest preceding L neighbour that is in the result, or after the `_` block if there is none.
`merge` is pure and deterministic: the same input gives byte-identical `JSON.stringify(result)`.

### 6.9 Validation (`BAIM.lib.sieveValidate`)

Every sieve that enters storage goes through it: C1 merge, C2 import, C3 apply, and options Save. Stages:

| # | Check | On failure |
|---|---|---|
| 1 | Transport (C3 only, in `sieve-remote.mjs`, §6.7) | abort, nothing changes |
| 2 | `JSON.parse`; root is a plain object; no `__proto__`/`constructor`/`prototype` keys at any level; at least one rule with `link` or `img` | reject the whole input with a message |
| 3 | Per rule: plain object; fields only `link img url res to ci dc loop useimg note off`; strings are strings; `ci`/`dc`/`loop` integers 0..3; `useimg`/`off` 0/1/boolean; name not blank; warning for non-Latin look-alike letters in names | import/update: quarantine the rule; Save: block with the rule highlighted |
| 4 | `new RegExp` for `link` (flag `i` if `ci&1`), `img` (`ci&2`) and the 1–2 lines of a non-JS `res` | as stage 3 |
| 5 | Static ReDoS analysis (nested unbounded quantifiers, overlapping alternation under repetition) | **warning only** at runtime; never drops a rule. Build gate: §6.10 |
| 6 | JS syntax with the injected acorn, sloppy mode: `res` as an async function body, `to` as a function body, `url` as `var $ = arguments; return <expr>` | as stage 3; the editor shows line and column |
| 7 | `transform_async` dry run on `res` rules that match the `D31` trigger; the output must parse | warning |

After stage 7 the write is one `store.patch` (atomic, §2.4). "Quarantine" = for C1/C2/C3 the incoming version of that rule is not
applied (L's version stays, or the rule is not added) and the preview lists it; nothing is quarantined silently.

### 6.10 Bundled sieve build (reproducible)

`scripts/build-sieve.mjs` (Node, no dependencies beyond the repo's acorn) produces `src/data/sieve.json` and `src/data/sieve-meta.json`
(`{upstreamCommit, date, sha256, ruleCount, profile, patchesApplied[], patches[], renames}`; `sha256` is over the bytes of `sieve.json`;
`patches` (B11, V2-W1-C) lists each applied hygiene patch as `{id, kind, …}` with the data C1 needs to apply it to a
user's rule, and adding it does not change `sieve.json` or its `sha256`) from version-controlled inputs in `sieve/`:
`upstream/update.txt` (pinned snapshot, commit SHA and input SHA-256 recorded in `sieve/upstream.json`), `allowlist.json`,
`drop.json`, `patches.json` and `redos-baseline.json`. Steps: parse → profile filter (default `sfw`: drop rules tagged `##*X`, except the
allowlist `DeviantArt`, `DeviantArt_sta.sh`, `Newgrounds`, `CivitAI`, `REDGIFs`, `REDGIFs_gallery`) → drop list (`[MediaGrabber]`, dead
`LinkedIn`, `Vidble`) → patches (ReDoS rewrites for `[Cloudinary]`, `VK`, `Medium`; Cyrillic `С` → Latin in `TWITCH_Сlips` and
`DomСlick.ru`; `Photo.Sibnet.ru` `imgNum` → `this.imgNum`) → keep head handlers first and catch-all rules last → `sieveValidate` with
acorn → canonical pretty JSON. The build **fails** on any validation error and on any high ReDoS finding not listed in
`redos-baseline.json` (`{rule, field, pattern}` entries with a reason; the analyzer's known false positives go here, verifier F16).
Running it twice gives the same `sha256`. Renamed rules (including the two homograph fixes) are listed as `renames: {old: new}` in
`sieve-meta.json`; `sieveMerge.merge({…, renames})` renames them in B and L before comparing, so a rename is one update, not a removal
plus an addition. The licence of the upstream repository is unknown (no LICENSE file); `sieve/upstream.json` records the source and the
build keeps rule `note` attributions (see U3).
The ReDoS gate uses the production analyzer `sieveValidate.analyzeRegex`, which excludes disjoint delimiter-led repetitions
such as `(?:[^/?&]+[?&])*`. On the pinned snapshot it flags exactly the four patched rules (`EyeCandy`, `Medium`, `VK`,
`[Cloudinary]`), so `redos-baseline.json` is empty today. The higher counts in `docs/research/sieve.md` come from the research
prototype, which lacks that exclusion (erratum §4.5 there, verifier F16).

## 7. Feature catalogue and acceptance criteria

IDs are referenced by the roadmap. Milestone names (M1, W1…W4) are never feature IDs; Mass Download rows are MD1–MD4. "E2E" means testable with the Firefox harness and local fixtures. "Unit" means testable with Node on `src/shared/**`.

### 7.1 Keep from Reborn (K) — must not regress

| ID | Feature | Acceptance |
|---|---|---|
| K1 | Hover a thumbnail or link to show the full image (img, `srcset`, CSS background, link to an image) | E2E: the existing harness scenarios pass, plus a CSS-background fixture |
| K2 | Video and audio popups, with Video.js for HLS/DASH loaded on demand | E2E: WebM plays. A local HLS fixture (`.m3u8` + `.ts`) plays on a page without a strict CSP. `videojs` is injected once per frame, including after `reinit` |
| K3 | Albums: next/previous, gallery grid (`A`), counter | E2E: existing album test. After picking gallery item 2 on a sieve-resolved album, the popup still shows item 2 and the counter `2/3` 1 s later (verifier finding F2: a late `resolved` message at Reborn `content.js:3931` reset it to item 1). Wheel outside the open grid scrolls the page (MD fix) |
| K4 | Full zoom with toolbar, pan, rotate, flip, fit modes | E2E: `Enter`/`Z` enters FZ, rotate `E` four times returns to `data-rotate="0"` (`D26`), and clicking outside closes FZ without following a link under the cursor |
| K5 | Captions, toasts, copy URL, copy caption, copy image | E2E: copy URL puts the exact URL on the clipboard. Copy image of a cross-origin fixture without CORS headers succeeds (`D30`, MV2 content fetch). A toast appears only when the copy succeeded |
| K6 | Save with folder tokens and sieve filename | E2E: `Ctrl+S` on the popup creates a download with the expected path. A missing parent link does not throw (`D12`) |
| K7 | Grants, ignore element, per-site toolbar toggle with badge | E2E: a toolbar toggle on host A disables the popup on A and not on `notA.test`. Grant `!:x.test/` does not block `yx.test` (`D11`) |
| K8 | Options: search, Ace sieve editor, import/export, send-to hosts, 14 locales | E2E: the existing options test (`#hz_capWH`, `#save_button.alert`) passes |
| K9 | Frames: a hover inside an iframe shows the popup in the top frame | E2E: a fixture with a same-origin iframe and a cross-origin iframe positions the popup within ±2 px of the expected box (`D34`) |

### 7.2 Port from Imagus mod (P), each improved

| ID | Feature | Acceptance |
|---|---|---|
| P1 | `hz.maxW`/`hz.maxH` popup clamp (0 = off) | E2E: with maxW=200, a 640 px image renders at ≤200 px wide in hover mode, and FZ ignores the clamp |
| P2 | Backdrop dim (`hz.backdrop` %) as its own element under the popup, which never edits `box-shadow` (`#68`) | E2E: with backdrop=50, an element covering the viewport sits behind the popup with opacity 0.5. Custom `hz.css` box-shadow stays unchanged |
| P3 | Zoom step `hz.zoomStep` used by `+`/`-` and non-smooth wheel zoom | Unit/E2E: step 25 changes the width by ×1.25 and ÷1.25 |
| P4 | Zoom in hover mode without full zoom (`hz.zoomInHover`) | E2E: `+` in hover mode enlarges the popup and the state stays hover |
| P5 | Leaving FZ returns to hover (`hz.fzExitTo="hover"`) | E2E: Enter, then Enter again, leaves the popup visible in hover mode. With "close" the popup hides |
| P6 | Quick grant hotkey (unbound by default, only with a modifier, top frame only, ignored in text fields) | E2E: binding `Alt+Shift+G` on host A adds a host-anchored block rule once. Pressing it inside an `<input>` does nothing |
| P7 | `history` as an optional permission; `hz.history` default **false** (F18) | E2E: enabling "add to history" in options requests the permission. Without the grant, the action shows a localized toast and nothing is thrown |
| P8 | MIME-based extension for files without an extension | Unit: `withExtension("photo", extFromMime("image/webp")) === "photo.webp"`, and `"clip.mp4"` + `video/mp4` stays `"clip.mp4"` |
| P9 | Sieve date and dated export filename `BAIM_sieve_YYYY-MM-DD.json` | E2E/Unit: the export name matches the regex. The date shows next to the rule count |
| P10 | Pixelated rendering above 100 % (`hz.pixelated`), from mod `#71` | E2E: at zoom >1 the image style has `image-rendering: pixelated`, and at ≤1 it does not |
| P11 | Album jump step `hz.albumStep` (mod `#75`) | E2E: with step 2 on a 3-item album, the jump key goes from item 1 to item 3 |

### 7.3 Mass Download (MD), an optional isolated module (off by default)

Files: `src/mass-download/{content-scan.js, content-gallery.js, engine.mjs, filters.js, keys.js}`,
`src/options/mass-download.{html,css,js}`. When `md.enabled` is false, nothing is injected and `md:*` requests return
`{error:"md_disabled"}`. When it is enabled, the background injects the content files into a tab on first use with
`tabs.executeScript` (top frame only). It uses only `BAIM.bridge`. Messages are namespaced `md:*`
(see `mass-download.md` §5.3), and background-to-content requests use `tabs.sendMessage` with responses (this fixes MD-01, MD-02 and MD-04
by construction). Probes run in the page context through the content script. Downloads use `downloads.download({headers:[Referer],
cookieStoreId, incognito})`. No DNR and no `webRequest`.

| ID | Feature | Acceptance |
|---|---|---|
| MD1 | Module gate and bridge | E2E: with md off, `BAIM.bridge` exists but no `md` content globals do, and `md:start` returns `md_disabled` |
| MD2 | Gallery Save: checkboxes and "Select all / Save selected (N) / Save all" in grid `A`, localized | E2E: on the album fixture, selecting 2 of 3 and saving creates exactly 2 downloads in `md.saveDir` order. The buttons re-enable after a failure (MD-16) |
| MD3 | Download all media on the page (hotkey unbound by default and never `Ctrl+Q`; menu item) with filters (min size, excluded extensions and keywords, album mode `visible|current|all`) | E2E: a fixture with 3 images, 1 icon and 1 HTML link downloads 3 files. Unit: filters, `fileKey`, `mergeIntersectingGroups` |
| MD4 | Progress page with incremental DOM updates and cancel/retry; no polling when idle | E2E: the progress page shows counts that match the downloads and makes no network requests to media while idle |

### 7.4 Fixes (F)

The full list is the defect tables in `reborn.md` §5, `imagus-mod.md` §5 and `mass-download.md` §2.2. Disposition:

- **M1 (platform and data safety):** `D01`, `D03`, `D05`, `D10`, `D18` (by design); `D02`, `D04`, `D06`, `D07`, `D08`, `D09`,
  `D11`, `D12`, `D13`, `D16`, `D17`, `D19`, `D20`, `D21` (by the `ready` gate), `D22`, `D25`, `D33`, `D37` (M1-C); verifier findings
  **F2** (gallery pick reverts: a stale `resolved` reply for the same `TRG` must not call `album()` once the user has navigated; M1-A) and
  **F3** (options first run with missing `grants`/`grantUrls` throws at Reborn `options.js:313`: the background guarantees arrays via
  migration/defaults (M1-F), and options guards with `Array.isArray` (M1-C)); mod scroll-delay `hideTime` guard and `fzClickAct`
  `pdsp(e)`; MD core: `updatePrefs` mutex, `PVI.replace()` guard, album-chain isolation BT-01, grid-wheel fix, copy `copied` guard.
- **W1:** `D23`, `D24`, `D26`, `D27`, `D28`, `D29`, `D30`, `D32`, `D34`, `D35` (remove), `D36`, `D38`; MD-15 does not apply.
- **W2:** `D14` (through N8), `D31`.
- **W4:** `D15` (spike S1).
Each fix has a regression test (unit for logic, e2e for behavior), named `D<nn>` in the test title.

### 7.4.1 Recorded decisions from verifier findings

| Finding | Decision | Owner |
|---|---|---|
| F15 (T-U5 free identifiers) | §2.5 item 6: Annex B scope semantics, named exception list (`Photo.Sibnet.ru:res → imgNum`) that fails when stale; the §6.10 build patches the rule | Test (T-U5), Lib (build) |
| F18 (`hz.history` default) | Default `false` in `defaults()` and `defaults.json` (Reborn had `true` with a required permission; BAIM's permission is optional, so `true` would mean a failing action on every popup). Migration and import **keep** a stored `true` (`D20`: no silent value changes). At runtime, `true` without the permission: the automatic add on popup show is skipped and logs `[BAIM history] permission missing` once per session; the explicit `hz_history` key shows the localized toast (P7). Options shows the checkbox checked with a localized "permission not granted" note, and requesting happens on the user's click (the API needs a user gesture) | UI (options), Feat (`actions/history.js`) |
| F20 (blank rule rows in the sieve editor) | A row whose name is blank (empty after trimming and collapsing spaces) **and** whose fields are all empty is an unfinished "add" and is dropped on Save without an error. A blank name with any non-empty field blocks Save with `SIV_ERR_EMPTYNAME`, focuses the row, and writes nothing (`D02`). Duplicate names block Save as today. `sieveValidate` stage 3 rejects blank names for every other source | UI (`SieveUI.js`), Lib (stage 3) |

### 7.5 New BAIM features (N)

| ID | Feature | Decision | Acceptance |
|---|---|---|---|
| N1 | Install onboarding page | **Keep (M1 minimal, W2 full)** | E2E: a fresh profile opens `onboarding.html` once (not on update or restart). It shows the activation method, 5 key shortcuts and, only when the build has the C3 remote feed (§6.7), the sieve-update consent toggle (off by default). Hover works before onboarding is completed |
| N2 | Settings import/export v1, done in the options page with `BAIM.lib.schema` + `prefs_get`/`prefs_patch` (`D32`: each step awaited before reload) | **Keep (W1)** | E2E: export → factory reset → import restores `hz`, `keys`, `grants`. Sieve is included only when ticked. Importing a Reborn export JSON migrates it and shows notes |
| N3 | Configurable shortcuts with modifiers, layout-safe matching, conflict warnings, reserved combo guard, numpad toggle, every action rebindable (album, media, zoom) | **Keep (W2)** | Unit: `shortcuts` cases including AZERTY `key="z"` → `Z`, Cyrillic `key="я" code="KeyZ"` → `Z`, `Ctrl+Q` reserved. E2E: rebinding flipH to `Shift+H` works, and the old key no longer acts |
| N4 | Richer toolbar: zoom ±, flip H/V, fit cycle, info panel (type, dimensions, size from `Content-Length`, URL), plus existing close/save/open/copy/search/rotate | **Keep (W2)** | E2E: every button has a localized `title` and `aria-label` and performs the same action as its key. The info panel shows `640 × 360` and `image/png` for the fixture. **V2 (B8, Feat #552):** the button table in `src/content/popup/create.js` has 21 letters, and the default `hz.toolbarButtons` is all of them in this order: `"X+-FHVLR?UKSOCTIG#BPZ"` (X hide toolbar, + zoom in, - zoom out, F fit cycle, H flip horizontally, V flip vertically, L rotate left, R rotate right, ? media info, U loop, K Picture-in-Picture, S save, O open, C copy URL/album, T copy caption, I copy image/frame, G gallery, # search, B send image, P preferences, Z close) |
| N5 | Filename templates (`hz.saveFilename`) and per-site folders (`saveRules`) | **Keep (W2)** | Unit: `expand` and sanitize cases. E2E: a rule `{host:"127.0.0.1", dir:"baim/{page_host}"}` saves into that folder |
| N6 | Video: remembered volume, speed keys (`[`/`]`, reset `\`), loop toggle, wheel-to-volume option (Reborn `#161`), **Picture-in-Picture** (toolbar button + `keys.pip`, unbound by default). The Picture-in-Picture web API shipped in Firefox 153 and is exposed to MV2 content scripts in 161 (verifier F10). Feature-detect with `document.pictureInPictureEnabled`, and hide the button below 153 (min version is 140). While PiP is active, hiding the popup must not pause, remove or dispose the video until `leavepictureinpicture` | **Keep (W3)** | E2E: set volume 0.3, close, open another video → 0.3. Speed key gives `playbackRate` 1.25. PiP action on the WebM fixture: either `enterpictureinpicture` fires on the popup video and the video keeps playing after mouse-out, or (if headless refuses) a localized error toast appears. Never an uncaught error |
| N7 | Slideshow in albums (`keys.slideshow`, default `Shift+S`, because `S` is already `send`; `hz.slideshowSec`) and preloading of ±N neighbours (`hz.preloadAlbum`) | **Keep (W3)**; the thumbnail strip is **deferred** because grid `A` covers it | E2E: slideshow at 1 s moves through 3 items in ≤3.5 s, and any key stops it. Unit: `shortcuts.conflicts(defaults.keys)` is empty. The neighbour image request is seen by the fixture server before navigation |
| N8 | Sieve updates (§6.7–§6.10): bundled snapshot merged on add-on update, file import and the opt-in remote feed, all through 3-way merge, validation, preview and undo | **Keep (W2)** | Unit (T-U8): one case per row of the §6.8 table, plus `off` cases (user-disabled stays off; upstream-newly-disabled stays off; user-enabled a stock-off rule stays on), `_` rules untouched and first, local-only order kept, renames, determinism. Unit (T-U14): `sieveValidate` stages 2–6 on crafted bad rules; the bundled sieve validates with no errors and no high ReDoS outside `sieve/redos-baseline.json`. E2E: file import of a fixture sieve shows the preview with an added, an updated and a conflict entry; Apply writes them; Undo restores. With `sieveConsent=false` a check makes no request to the fixture server |
| N9 | Sieve tester (lite): enter a URL to see the matching rule(s), the `to`/`url` result for regex rules, and "needs page context" for JS rules | **Keep (W3)**; full JS execution is deferred because the options page CSP forbids eval | Unit: tester core on the bundled sieve. E2E: entering the fixture album URL shows `_BAIM_E2E` |
| N10 | Themes: System/Light/Dark for options, popup chrome and Ace (CSS variables) | **Keep (W1)** | E2E: with `ui.theme="dark"`, the options body has `color-scheme: dark`. With `system`, it follows `prefers-color-scheme` |
| N11 | Keyboard and accessibility: options are reachable by Tab with visible focus and labelled controls; popup toolbar buttons are focusable in FZ | **Keep (W3)** | E2E: an automated pass finds no controls without a label in options. Tab reaches Save |
| N12 | Performance: sieve index, rAF-throttled `m_move`, no `rotate(0)` per move, cursor set only on change, bounded `stack` (LRU 500), pruned observers | **Keep (W1)** | Unit: index equivalence. E2E: 200 `mousemove` events over an FZ image cause ≤ 10 `documentElement.style` writes (counted with a MutationObserver) |
| N13 | Complete Polish locale | **Keep (M1 for new keys, W1 review)** | Unit: `pl` and `en` have identical key sets, no U+200B, and placeholders match. No hard-coded user-facing English in `src/**` outside `_locales` (grep-based check with an allow-list) |
| N14 | Reduce-motion and toast duration options (Reborn `#169`, `#171`) | **Keep (W3)** | E2E: with `reduceMotion=on`, the popup has no transition. With `toastMs=0`, no toast appears |
| — | Per-site profiles | **Deferred.** Grants cover on/off. Full per-site override layering is costly in UI and tests | — |
| — | Opt-in local history of previewed media | **Deferred.** Privacy-sensitive and new storage for low demand. P7 covers browser history | — |
| — | Generic gallery detection (MD), HLS/DASH save | **Dropped for v1** (MD-07 and MD-08 quality; needs a muxer) | — |

## 8. Stable contracts (do not change without updating tests)

- DOM: open shadow root on `div.imagus`; IDs `#imagus-popup`, `#imagus-caption` (children[1] = dimensions),
  `#imagus-gallery [data-idx]`, `#imagus-loader`, `#imagus-hover`, `#imagus-toolbar`, and `img.content`. These are also the **user CSS API**
  (`hz.css` examples target them). A closed shadow root is rejected because it would break test observability for little privacy gain.
- Options: control `id`/`name` = `<section>_<key>` (for example `#hz_capWH`), `#save_button` with the `.alert` dirty class, `defChecked`.
- Data: `src/data/defaults.json`, `src/data/sieve.json`, `tls.autoUpdateSieve`.

## 9. Test strategy

- **Gates for every package:** `npm run -s check`, `npm run -s lint` (0 errors, and warnings only from the allow-list below),
  `npm run -s test:unit`, `npm run -s test:e2e`.
- **Lint warning allow-list.** The baseline has 24 warnings (web-ext 10.9, 2026-12-06), grouped by code and file:

  | Warning (count in baseline) | Status |
  |---|---|
  | `UNSAFE_VAR_ASSIGNMENT` in `lib/**` (8: ace ×5, videojs_mod ×3). **Since R2 (Player #824): 7**, namely `ace/ace.js` ×2, `ace/ext-language_tools.js` ×1, `ace/ext-inline_autocomplete.js` ×1, `ace/ext-prompt.js` ×1, `video.js` ×2 (lines 9143 and 21856). The `videojs_mod` entries are gone, and the R2 lint total is 10 warnings | permanent (vendored, unmodified releases; S3, `lib/PROVENANCE.md`) |
  | `DANGEROUS_EVAL` in `content/content.js` (2) | moves to `content/sieve/runtime.js` (max 2: `Function` and `AsyncFunction`). The Video.js `Function(code)()` warning disappears in M1-A |
  | `KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION` (1), `ANDROID_INCOMPATIBLE_API` (any file) | permanent (Firefox desktop only) |
  | `KEY_FIREFOX_UNSUPPORTED_BY_MIN_VERSION` (1) | removed by M1-A (`strict_min_version` 140) |
  | `UNSUPPORTED_API` in `background/service.js` (3: `userScripts`, Chrome-only `downloads.onDeterminingFilename`) | removed by M1-A |
  | `UNSAFE_VAR_ASSIGNMENT` in `options/options.js` (6) | tolerated until W1-C, which removes them (DOM building instead of `innerHTML`) |
  | `MANIFEST_CSP` in `manifest.json` (max 1), only while `content_security_policy` is exactly `script-src 'self'; object-src 'self'; worker-src 'self' blob:` | permanent from W4-A. `blob:` workers are needed by the transmuxer of the vendored Video.js HTTP streaming code in the extension-origin player frame (`docs/spikes/S1-video-iframe.md` §2 finding 2, §3.1). No remote script and no `unsafe-eval`. Any other CSP value fails |

  Any other warning fails review. The Test package automates this as T-U13 (it runs `web-ext lint --output json` and compares with the table).
- **Unit (Node `--test`, `tests/unit/**`):** a `loadShared(name)` helper evaluates `src/shared/*.js` in `node:vm` with an empty
  `globalThis` and returns `BAIM.lib.<name>`. Targets T-U1 grants, T-U2 url, T-U3 filename, T-U4 shortcuts, T-U5 the sieve `this`
  contract (§2.5 item 6: `this`/`that` members and free globals of the bundled sieve), T-U6 schema and migrations (fixtures: a Reborn
  v0 storage dump, a Reborn export, a mod export), T-U7 sieve index equivalence across the bundled sieve and 200 sample URLs,
  T-U8 sieve merge matrix (§6.8), T-U9 locale parity, T-U10 async transform cases (`D31`), T-U11 manifest invariants (MV2, no
  `userScripts`, the content script order list is exactly §2.3), T-U12 every i18n key referenced in `src/**` (`_("KEY")`, `data-lng`, `__MSG_KEY__`) exists in `en` and `pl`, T-U14 sieve validation (§6.9) and the bundled-sieve gate (§6.10).
- **E2E (Firefox 161 harness, `tests/e2e/**`):** one subtest per acceptance row marked E2E, named with its ID (`K4`, `P5`, `D11` …).
  New fixtures: CSS-background, iframe (same-origin and cross-origin through a second loopback origin), strict-CSP page,
  HLS, cross-origin image without CORS, a page with icons and HTML links (MD3). Global assertions in every run: no uncaught
  add-on errors in the console (existing smoke check), and no Options tab opened unless onboarding.
- **Fresh-install test:** a profile with **no seeded `storage.local` and Firefox's default IndexedDB storage backend** (the
  `extensions.webextensions.ExtensionStorageIDB.enabled=false` pref is *not* set). The bundled sieve must load, hover must work
  immediately, onboarding must open once, and the options page must initialize with Save visible within 6 s (F3).
- **Manual checklist** (`docs/MANUAL-TEST.md`, owned by the Test package from W1-E on): real sites (Reddit, X, Pixiv, YouTube), private window, containers.

## 10. Risks

| Risk | Mitigation |
|---|---|
| Mozilla ends MV2 | No date announced, and at least 12 months' notice is promised. Keep platform code in `background/*` and `content/core/messaging.js` so that a later MV3 port touches few files |
| Mozilla review rejects remote sieve JS (policy §4.2 also binds self-distributed signed XPIs) | Default build has no remote fetcher (§6.7, C3 excluded); sieve updates ship with releases (C1) and user file import (C2) |
| Upstream sieve breaks or is compromised | Pinned snapshot, validator-gated build, review of the diff at each release; C3 never applies without preview |
| The content split changes behavior | The split is mechanical first, with no logic edits in the same commit series. The e2e suite runs after each move. Fixes land afterwards as separate commits |
| Sieve rules depend on undocumented `PVI` internals | T-U5 static contract test. `BAIM.pvi` keeps every Reborn field name |
| Page CSP blocks Video.js workers (`D15`) | Spike S1 (`docs/spikes/S1-video-iframe.md`). The Firefox 161 probe showed that an extension frame loads under `frame-src 'none'`/`default-src 'none'`, and that `blob:` workers run in it once the manifest CSP has `worker-src 'self' blob:`. The frame is used only when a per-document worker probe fails. Every HLS/DASH path shows a localized error within 5 s. The vendored Video.js calls the content-script-only `cloneInto`, so the frame defines a same-realm identity adapter. With it, HLS plays in the frame in headless Firefox 161 within about 1.2 s even under `default-src 'none'` |
| Total Cookie Protection affects in-page resolve for private and container tabs | Used only in those modes, with fallback to a background fetch with `credentials:"omit"`, and a toast on failure |
| Performance regressions from many content files | 25 small classic scripts in the shared sandbox cost about the same as one. Measure the time to first `hello` in e2e (budget < 150 ms over the baseline) |

## 11. User decisions

The user decided U1, U3, U5, U6, U8 and U10 on 2026-12-08, and confirmed U7, U9 and U11 as planned (coordinator #537).
U2 keeps the architect's default, and U4 was settled in v1.

| ID | Question | Decision |
|---|---|---|
| U1 | Final add-on name and Gecko ID. The ID is permanent once published | **Decided 2026-12-08.** The name is "BAIM: Born Again Imagus", or "BAIM" where a short name fits better (manifest `short_name`, toolbar title, narrow UI). The Gecko ID stays `baim@born-again-imagus`, because the signed 0.1.0 already uses it. UI applies the name in V2-W1-D (`APP_NAME` in `en` and `pl`, `README.md`, `CHANGELOG.md`), and the store texts follow in V2-W4-A |
| U2 | Distribution and remote sieve: (a) AMO-listed or self-distributed signed XPI **without** the C3 remote feed (sieve updates only with releases and by file import), or (b) a build **with** C3 behind consent, accepting that Mozilla policy §4.2 forbids remote code for every signed add-on and review may reject it. Both need Mozilla signing to install on release Firefox | (a) for the release build; C3 stays in the development tree and is tested. Decide before W4-C |
| U3 | Sieve upstream and profile: base the bundled sieve on `kuzn123/Imagus-Sieve-RuBoard` (single maintainer, no licence file, no signatures); bundled profile `sfw` + mainstream allow-list or `full`; C3 default URL if (b) in U2 | **Decided 2026-12-08.** The bundled sieve rules are treated as open source. The bundle stays a pinned `kuzn123` snapshot with profile `sfw` and the §6.10 allow-list. Attribution is kept in the rule `note`s, `README.md` and the `LICENSE` credits (U5). No licence request blocks a release. The C3 default URL (development build only, U2) stays `kuzn123` `update.txt`, configurable |
| U4 | Mass Download in v1 (W3–W4) or postponed to after v1 | Settled in v1: an optional module, off by default |
| U5 | Licence of BAIM itself. None of the four source forks ships a licence file (checked in `other/`), and BAIM is derived from them. A listed AMO release needs a licence and the right to use the code | **Decided 2026-12-08.** The user states that the four source forks are MIT/BSD and treats them as open source. BAIM is licensed **MIT** and keeps credit to the original projects (Imagus, Imagus mod, Imagus Reborn, Imagus Mass Download mod) and to the sieve source (U3). Licences no longer block a listed AMO release. UI writes `LICENSE` in V2-W1-D (moved forward from V2-W4-A): the MIT text for BAIM, then a credits section that lists each project with its URL and keeps any copyright and licence notice the project states. The XPI ships the same text as `src/common/LICENSE.txt`, and `test:release` (Q3) checks that it equals `LICENSE` |
| U6 | Optional permissions, starting with the `webRequest` header adapter for the 34 bundled rules that need Simple Modify Headers (v2 input L2) | **Decided 2026-12-08.** By default BAIM asks for no optional permission: not at install, not in onboarding, not at start-up. Every feature that needs one is off by default and requests its permission (`permissions.request` from the user's click) when the user turns it on. If the user declines, the feature stays off and Options shows why. The review of today's permissions is in §11.1. S4 decided GO for the marker-scoped part (11 rules: 10 XHR, 1 `fetch()`), and N29 follows this rule. The 22 host rules and the media marker stay with SMH (S4 §4) |
| U7 | Per-site profiles (host-scoped overrides of `hz` keys) in v2 (v2 inputs FT4, UIN3) | **Confirmed 2026-12-08:** deferred to after v2. V2 ships N18, N19 and N23 instead |
| U8 | Updates for self-distributed builds: the manifest has no `update_url`, so installs of the signed 0.1.0 never auto-update | **Decided 2026-12-08.** `update_url` = `https://benwys.github.io/BAIM/updates.json` (GitHub Pages of the BAIM repository, private now and public later), in the manifest from 0.2.0 (Core, V2-W1-A). The signed XPI files are served from the same site. Hosting, format and checks: [RELEASE.md](RELEASE.md) (R1). Installs of 0.1.0 have no `update_url` and update by hand |
| U9 | Saving HLS/DASH streams as playable files (v2 inputs FT6, L14) | **Confirmed 2026-12-08:** deferred to after v2 (L effort, high risk: segments, remuxing, DRM, memory). A spike may follow v2 |
| U10 | Publish the `full` sieve profile (with `##*X` rules) as an opt-in pack for file import (C2) | **Decided 2026-12-08**, together with U3: the rules are open source, so the `full` profile may be published as an opt-in pack for file import (C2), next to a release on the update site. It is never inside the XPI, and the add-on never fetches it. Release step in [RELEASE.md](RELEASE.md) |
| U11 | Version and channel milestones | **Confirmed 2026-12-08.** 0.2.0 unlisted after V2-W1, 0.3.0 unlisted after V2-W3, 1.0.0 after V2-W4 **listed** on AMO (U3 and U5 are settled; R2 still gates it). The listed package has no `update_url`, because addons-linter rejects it in listed uploads (`MANIFEST_UPDATE_URL`, an error unless `--self-hosted`). The `updates.json` entry for 1.0.0 points self-distributed installs to the listed file (RELEASE.md) |

### 11.1 Permission review (U6, 2026-12-08)

Manifest of 0.1.0 against U6. Required permissions are only those that features on by default need.

| Permission | Today | Used by | v2 decision |
|---|---|---|---|
| `<all_urls>` | required | hover on every page; cross-origin media and resolver fetches (§2) | keep |
| `storage` | required | settings and sieve (§4) | keep |
| `downloads` | required | `Ctrl+S` on a fresh install (K6), Mass Download | keep (v2 input FTN1) |
| `menus` | required | context menu entries, on by default (`menus.mjs`) | keep |
| `clipboardWrite` | required | copy image and URL (`content/util/clipboard.js`) | keep |
| `cookies` | required | `cookieStoreId` on `downloads.download` and `tabs.create` in container tabs (`downloads.mjs:179`, MD engine, B1). Firefox requires `cookies` for that option | keep |
| `alarms` | required | only the weekly C3 check, and the release build has no `sieve-remote.mjs` (U2) | remove from the release manifest (R3, V2-W2-A). The development build may keep it |
| `history` | optional | P7 (mark previewed links as visited) | already compliant: requested in Options when the user turns P7 on (`options.js:590`), never at start-up |
| `webRequest`, `webRequestBlocking` | absent | N29 header adapter (S4: GO, marker-scoped) | optional only, requested when the user turns N29 on |

Any new permission in v2 needs a row here first. From R3 (V2-W2-A) on, `test:release` (Q3) asserts that the release
manifest's `permissions` and `optional_permissions` match this table.

## 12. v2 additions

Status: v2 plan of 2026-12-07, approved by the user on 2026-12-08; V2-W1 is in progress. Inputs: [research/v2-inputs.md](research/v2-inputs.md). Work packages:
[ROADMAP-v2.md](ROADMAP-v2.md). Sections 1–11 stay the v1 contract until a v2 package changes them; each package updates
the affected SPEC section in the same wave. New ID families: **B** defects, **PF** performance, **Q** quality and test
infrastructure, **R** release. Features continue **N** and **MD**, and unit tests continue **T-U**.

### 12.1 Rules for v2

- Defects (B) land before features in every area. A v2 wave cannot close with an open B item of that wave.
- Automated tests never contact live sites and run at most one Firefox instance at a time (v2 inputs TN1, TN2).
- No remote executable sieve code in signed builds, no MV3 port, no framework or bundler, no `PVI` rewrite
  (v2 inputs EN1–EN3, UIN2, LN1).
- The user approved the Player packages on 2026-12-08, so Player runs them. If Player is unavailable in a wave, Feat
  takes the Player package and globs **in the same wave**, after finishing its own package, so the wave exit stays
  reachable. Items may move to the next wave only with the user's consent (ROADMAP-v2 rules).

### 12.2 Defects (B)

| ID | Defect | Acceptance |
|---|---|---|
| B1 | Opening media from a container or private tab loses the browsing context (popup window and fallback paths, `main.mjs` `openUrl`) | E2E (Q4): from a container tab, `O`, background open and `Ctrl+O` (popup window) each create a tab or window with the source `cookieStoreId`. From a private window, every mode stays private. Fallback paths keep the context, or fail with a localized toast instead of opening in the default store |
| B2 | Side-effecting actions accept page-originated events; preference commands give senders different write scopes | Unit and E2E: a synthetic (`isTrusted=false`) key or click dispatched by the page triggers no save, open, copy, history, ignore or preference write. Trusted input still works (toolbar, keys, player port relay). `prefs_patch` from a content script may only write the allow-listed runtime keys (SPEC §2.4, extended with the media memory keys). Anything else returns `{error:"forbidden"}` and logs `[BAIM prefs]`. Options and onboarding pages keep full access |
| B3 | Resolve and rule code use positional rule ids without a sieve generation; rule names are missing in logs (post-M1 review issues 6, 7) | `hello` returns `sieveRev`, an integer that changes on every compile, and `rule_code`/`resolve` send it. A mismatch replies `{error:"stale_sieve"}`, and content re-runs `hello` and retries once. Compiled rules carry `name` (`compileSieve` sets it on each entry of `rules[]` without changing the input sieve, Lib part), and every rule error, including compile errors, logs `[BAIM sieve <name>]`. E2E: a sieve reorder or Undo during an in-flight hover never resolves through another rule |
| B4 | Every preference save reads the whole store (about 3 MB) and compares merged objects (post-M1 review issue 8) | Unit (T-U15): after start-up, `patch({hz:{lockedZoom}})` makes 0 `storage.get` calls and one `storage.set` containing only `hz`. A rejected write leaves the in-memory snapshot unchanged and rejects the caller. Reset, migration and sieve Undo produce the same storage as v1 |
| B5 | `schema.validate` accepts reserved shortcut combos (for example `keys.downloadAll:"Ctrl+Q"`) | Unit (T-U6): `validate` rejects every reserved combo from `shortcuts.isReserved` for every `keys.*` entry. Import shows a note and drops the binding, as migration does |
| B6 | The preload-all queue is unbounded and not deduplicated under DOM churn | Unit or E2E: inserting and removing 2,000 candidates three times keeps the queue at 500 unique nodes or fewer, visible candidates first. Removed nodes are dropped when the queue drains |
| B7 | Copy image buffers the fetched image without a cap, creates full-size canvases, and waits for a video seek without a deadline | Final budgets (Feat #552): 50 MiB (52,428,800 bytes) fetched, 100,000,000 decoded or canvas pixels, 3 s for the offscreen video seek, 5 s for an S1 frame capture (B10). Over budget: the localized copy-failure toast and a `[BAIM clipboard]` log, never a hang. E2E with an oversized chunked fixture and a stalled seek |
| B8 | Toolbar letters: the options tooltip lists only Reborn's 10 letters, custom layouts drop BAIM buttons, the default layout lacks BAIM buttons (`B`) | Unit: every letter of the toolbar's button table appears in the `HZ_TOOLBAR_BTNS_TIP` text of `en` and `pl`. Unit (T-U6): the default `hz.toolbarButtons` in `schema.defaults()` (Core part) contains every letter of the popup's default button set (`"X+-FHVLR?UKSOCTIG#BPZ"`, N4), and migration replaces an untouched earlier default (`"XSOCTIG#RP"` or `"X+-FHVLR?SOCTIG#PZ"`) with it. E2E: a custom layout containing `K` (where PiP is supported) and `U` shows those buttons |
| B9 | Dead ±0.05 speed actions in `keyboard.js` are overwritten by `video.js` ±0.25 | Unit: each speed action has exactly one registered handler, and the step matches N6 (±0.25) |
| B10 | Copy image (`I`) on a video in the S1 player frame copies an empty frame | New port op `{op:"capture"}` → `{ev:"capture", blob, width, height}` or `{ev:"error", op:"capture", code}` (S1 §3.2). Content API (Player #544, Feat #552): `runtime.video.captureFrame()` returns `null` outside an active S1 frame, otherwise a `Promise<{blob, width, height}>` (PNG) that rejects on frame error, disconnect or the 5 s limit. `copyImg` awaits it first and keeps its video and image branches for `null`. `player.js` checks the B7 budgets (100,000,000 pixels before allocating the canvas, 52,428,800 bytes of blob) and reports `code:"over_budget"`. E2E on the strict-CSP fixture: `I` on the frame video puts a PNG with non-zero size on the clipboard |
| B11 | The C1 bundled merge is skipped (`older_date`) after a newer C2 file import, so the add-on's hygiene patches never reach those users | C1 still never downgrades rules imported from a newer file. Bundled hygiene patches (`sieve-meta.json` `patchesApplied`) that the local sieve lacks are applied through the 3-way merge as `updated` changes, unless the user edited that rule. Unit: an import with the unpatched `VK` rule, then an add-on update, leaves `VK` patched and every other rule at the imported version |
| B12 | Options: `Escape` cannot be bound; no per-key Clear/Reset or "Reset shortcuts"; no unsaved-changes guard; search misses advanced rows and has no empty state; grants are not validated before Save | E2E: clear `hz_reset` with the Clear button, then bind it to `Escape` again. "Reset shortcuts" restores only `keys`. Closing Options with unsaved changes triggers the `beforeunload` prompt. Search finds an advanced row and shows a localized empty state. An invalid `~~:` regex grant is highlighted and blocks Save (D16). `keys.hz_open` is **not** a dead key: `[EXT]` reads it (§2.5), so Options keeps writing `""` and shows no control for it. A unit test asserts that Save stores `keys.hz_open === ""` |
| B13 | Four hard-coded English `aria-label`s in `mass-download-progress.html` | T-U12 also scans that page, and the labels are localized in `en` and `pl` |
| B14 | Stale `reddit.com/r/imagus` link in Options | Grep test over `src/options/`, `src/_locales/`, `src/common/`, `src/content/`, `src/background/` and `README.md` finds no `r/imagus` link. `src/data/sieve.json` is excluded, because rule `note` attributions link to upstream threads and stay (U3). The Options link points to the BAIM repository |

### 12.3 Performance (PF)

| ID | Item | Acceptance |
|---|---|---|
| PF1 | Sieve index host extraction: alternations, wildcard subdomains, and rules where only one of `link`/`img` has a host | Unit (T-U7): the catch-all bucket holds 150 rules or fewer (v1: 420), and candidate results equal a full scan on the bundled sieve and 500 URLs |
| PF2 | Content start-up and preference rebuilds | Step 1: record the v1 baseline in the harness: first-`hello` latency, and summed content init time on a 50-iframe fixture. Step 2: frames that never receive a mouseover do not compile regexes or build the index (`BAIM.debug.sieveBuildCount()` is `0`, §2.3), and passive child frames create no popup DOM. More `hz` keys apply without `reinit` (the shared live keys in §2.4). Acceptance: 50-iframe init time at most 50 % of the baseline in the same run, first-`hello` latency within the SPEC §10 budget, every K/N row still green |

### 12.4 Quality and test infrastructure (Q)

| ID | Item | Acceptance |
|---|---|---|
| Q1 | E2E split per area (`core`, `popup`, `sieve`, `video`, `md`, `fresh`) with `--suite=` and predicate waits | The same rows pass. `delay()` calls drop by at least 80 %. A single area runs on its own |
| Q2 | Background unit suite with a fake `browser` (T-U15) and routing parity (T-U16: every `main.mjs` REQUEST/NOTIFY key is in `msg.REQUEST`/`NOTIFY`, and the reverse) | Covers `store`, `sieve`, `sieve-remote` (HTTPS only, 304, size cap), `downloads` (cap, `USER_CANCELED`), `resolve` (8 MiB, 20 s), `menus`, `tabs`, and `main` routing |
| Q3 | `npm run test:release` | Builds the XPI. Asserts no `background/sieve-remote.mjs`, no `.amo-upload-uuid` and no dotfiles in it. Lints the XPI within the §9 allow-list. Runs the E2E smoke on the unpacked XPI (`remote_disabled`, remote UI hidden). Runs a C1 upgrade from a 0.1.0 profile |
| Q4 | Private-window and container isolation E2E with a cookie-echo fixture route | Resolve and downloads from private or container tabs never send default-store cookies. `history_add` from a private tab returns `incognito` and writes no history. Covers B1. First step: verify that BiDi can create containers headless |
| Q5 | S1 frame interaction E2E | Full-zoom key and wheel relay (speed, loop, volume), `O` working after the 5 s error, and `hz.delay=1500` on a video hover (F50) |
| Q6 | Mass Download E2E for the `current`/`all` modes, the `keys.downloadAll` hotkey, and the `alterDownload` HTML fallback and its cap | One row each |
| Q7 | Firefox 140 ESR automated gate | `test:e2e:esr` runs with 0 skipped console checks (Marionette fallback) and a VP8/VP9 S1 fixture |
| Q8 | Offline golden fixtures for 10–15 top bundled rules (recorded and sanitized HTML/JSON) | Each rule resolves its fixture to the expected media URL with no network access. Fixtures are refreshed with `npm run sieve:bump` (N30) |
| Q9 | Static checks: all 14 locales (JSON, placeholders, no U+200B), ESLint (`no-undef`, `no-unused-vars`) for `src/**` outside `src/lib`, N13 grep for hard-coded English | Part of `npm run -s check`, with 0 findings at wave close |
| Q10 | CI workflow (check, lint, unit with coverage, Firefox stable and ESR E2E, `test:release`) and a browser-restart E2E (F17) | The workflow is green on the wave-closing commit. The restart row passes |
| Q11 | DOM-leak and latency guard | 50 hover/hide cycles keep the shadow-root node count flat. First-`hello` latency is reported in every E2E run |

### 12.5 Features (N, MD)

| ID | Feature | Acceptance |
|---|---|---|
| N15 | Video speed HUD, remembered speed (`hz.videoRate` gets a writer and an Options control), audio poster following the theme | E2E: `]` shows a localized toast "1.25×". With "remember" on, the next video starts at 1.25. In the dark theme the audio poster is not white |
| N16 | S1 frame parity: quality selector, original audio track, `hideControlsDelay`, `mediaVolOrient`, `audioPosterMode`, `controls` op (S1 §3.2) | E2E on the strict-CSP fixture: the control bar hides after `hideControlsDelay`, and quality selection appears for a multi-rendition fixture. Built on the unmodified Video.js from R2 |
| N17 | Toolbar configurator: visual button and corner picker writing `hz.toolbarButtons` | E2E: unticking "rotate" and moving the bar to the bottom-left is reflected in the popup |
| N18 | Full-zoom placement option (centered or near the cursor); `1`–`5` fit keys stay in hover mode when `zoomInHover` is on | E2E for both |
| N19 | Hi-Res toggle (`Shift+Tab`) shows a localized on/off toast and lasts until the page is reloaded (the stored `hz.hiRes` is not written) | E2E: toggle shows the toast; after a reload the stored global value applies again |
| N20 | Caption text selectable in full zoom (no drag start on caption text); optional size/type badge in hover mode; long captions sit in a box of bounded height that scrolls and never covers the image | E2E: selecting caption text does not pan the image. The badge shows `640 × 360 · PNG` for the fixture. With a 2,000-character caption, the caption box is at most 30 % of the viewport height, scrolls, and does not overlap the image rectangle |
| N21 | Save: optional WebP/AVIF → PNG/JPEG conversion with a memory cap, tokens `{caption}` and `{total}`, MIME sniffing (P8) in private and container tabs through the content script | Unit: the tokens. E2E: a WebP fixture saved as PNG. In a container tab, a file without an extension gets its extension from the MIME type |
| N22 | Album filmstrip (optional, off by default) | E2E: on a 4-item album, clicking strip item 3 shows item 3, and the strip stays visible |
| N23 | Input options: turn off the right-button long-press for full zoom, opt-in drag-to-save, configurable video frame step | E2E per option. Defaults are unchanged from v1 |
| N24 | Accessibility to WCAG AA: Options headings, tablist, modal focus trap and focus return, contrast of 4.5:1 or more; popup toast `role="status"`, gallery tiles reachable by keyboard; expandable sieve editor rows expose `aria-expanded` | E2E: automated contrast and role checks, a Tab cycle inside each modal, keyboard pick in the gallery. Opening and closing a sieve row switches its `aria-expanded` between `true` and `false` |
| N25 | Options layout: breakpoints, `prefers-reduced-motion`, `forced-colors` | E2E: no horizontal overflow at 640 px. SPEC §8 contracts unchanged |
| N26 | Onboarding: `hz.deactivate` choice, "Import settings from Imagus/Reborn/mod", reopen link in Options → Info | E2E for each |
| N27 | Sieve editor: filter chips (disabled, custom `_`, modified vs `sieveBase`, JS), inline `sieveValidate` messages, keyboard reorder | E2E: each chip filters correctly. An invalid regex shows inline before Save. `Alt+↑` moves a rule, and the move is saved |
| N28 | i18n maintenance: remove dead keys, set `lang`/`dir` from the UI locale, generate `locales.json` completeness, translator export of missing keys; the `en` credit in `locales.json` names BAIM instead of the old Imagus author (other locales keep their translators) | Unit: 0 dead `en` keys, and `locales.json` matches `_locales` names and percentages. The `en` translators list has no `deathamns` entry, and the non-`en` translator lists are unchanged. Pages set `lang` and `dir` |
| N29 | Header adapter for the bundled **marker** rules (S4: GO for marker-scoped headers on rule XHR and `fetch()` requests; host rules and the media marker deferred, [spikes/S4-header-adapter.md](spikes/S4-header-adapter.md) §3) | Step 1 first: the probes P1–P4 in S4 §2.1 (content-script `fetch()`, originator field, secret visibility, marked `POST`) on 161 and 140 ESR. Requirements in S4 §3.1: `webRequest` and `webRequestBlocking` optional only, so the feature is on exactly when both are granted (U6, §11.1); type `xmlhttprequest`, table hosts and exact markers only; per-entry `methods` (default `GET`/`HEAD`; `POST` for `#instagram_header`); BAIM-started requests only; header allow-list; `{url}` without the fragment; Lib table `src/data/sieve-headers.json` with sources and a per-profile `build-sieve` check. Acceptance in S4 §3.2: on 161 and 140 ESR, marked rule requests get exactly the table's headers. Unchanged: a page request to the same marked URL, a rule `POST` to an entry without `POST`, and unmarked requests. With the permission absent or revoked, no listener exists |
| N30 | Sieve upstream bump and diff tool (`npm run sieve:bump`); site gaps (LinkedIn `media.licdn.com/dms/image/`, Mastodon, Misskey, Substack, Telegram, Catbox); anchored `ShutterStock` | Dry run prints added, changed and removed rules and the validator results. Each added rule has a unit URL-match test, and the T-U14 gate stays green |
| N31 | Sieve storage compaction: `sieveBase` and backup are not stored as full copies when they equal the bundled snapshot (stored as a reference by `sha256`). Lib defines the format in `sieve.mjs`, and Core applies it where `sieveBase` is seeded (`main.mjs`, migration). Contract (Core #759): the schema accepts a reference only as a lowercase 64-hex token; malformed references and references to a live sieve are refused at boot; Core writes old references under the serialized store lock; a custom replace import or user edits keep a full base | Unit: a fresh install or reset stores at most one full sieve copy. Undo and C1 merge behave as in v1. Permanent tests: schema migration, boot with an old reference and an old live sieve, C1 update and rule removal, then Undo across a restart |
| MD5 | Mass Download file names: `md.filename` template with `{index:03}`-style padding, `saveRules`, conflict mode (`uniquify`/`overwrite`/`prompt`) | Unit for the filename builder. E2E: MD2 saves `001_…`, `002_…` in order |
| MD6 | Mass Download pause/resume (non-destructive) and opt-in cross-session duplicate skip | E2E: pause stops new downloads and resume continues. A repeat scan with dedup on downloads 0 files |
| MD7 | Mass Download: lazy album items resolved through a second hop, the `albumMode` filter applied before resolving, `sameGallery` robust to rewritten URLs, bounded concurrent scanning (at most 4 per host), CSS background images, a pre-download picker | E2E: a lazy-album fixture, 0 fetches for foreign links in `visible` mode, at most 4 concurrent requests per host on a 20-link fixture, a CSS background image found, picker subset download |
| MD8 | Mass Download: retry 403/WAF failures through a capped page-context Blob fetch (10 MiB), as for single downloads | E2E: a fixture that rejects the background download succeeds through the retry. Over the cap: a localized error |

### 12.6 Release (R)

| ID | Item | Acceptance |
|---|---|---|
| R1 | Unlisted release procedure | `docs/RELEASE.md` (architect) lists the steps: gates, `test:release` (Q3), version bump (U11), `CHANGELOG.md`, `web-ext sign --channel=unlisted`, publishing the signed XPI and `updates.json` on the update site (U8), an update test from the previous version, and the optional `full` sieve pack (U10). `src/.amo-upload-uuid` is in `.gitignore`. The procedure is followed for 0.2.0 |
| R2 | Vendored-library provenance for **every** file in `src/lib/` (`ace/*`, `acorn.js`, `beautify.js`, `video.js`, `video-js.css`, all from official npm tarballs; they replaced `acorn.min.js`, `beautify.min.js` and `videojs_mod.{js,css}`): unmodified releases with recorded URL and SHA-256; BAIM behaviour moved into BAIM-owned files. Plan in [spikes/S3-vendor-provenance.md](spikes/S3-vendor-provenance.md), summarized below the table | S3 is done (2026-12-08). The batches in S3 §4 landed in V2-W3 (ce5c5a3, ca8ef9b, 3e56fa7). `src/lib/PROVENANCE.md` lists each file with its upstream URL, version and SHA-256. A unit test checks that every file under `src/lib/` (except `PROVENANCE.md`) is listed and matches its hash. K2, S1 §4, N6, N16 and the options Ace editor pass on Firefox 161 and 140 ESR |
| R3 | Manifest release hygiene: permissions exactly as in §11.1 (U6; `alarms` leaves the release manifest), `homepage_url`, `developer`, scalable toolbar icon (values in §1.5 "v2 changes") | `test:release` asserts the release manifest, including the §11.1 permission sets. Lint stays within §9 |
| R4 | Listed AMO package (U3 and U5 settled on 2026-12-08; `LICENSE` lands earlier, in V2-W1-D): reviewer notes (`docs/release/AMO-REVIEWER-NOTES.md`: CSP, `DANGEROUS_EVAL`, minified libraries and their provenance, the sieve model), store texts with the U1 name, scripted screenshots; the listed package without `update_url` (U11) | Lint without `--self-hosted` on the listed package: 0 errors. A scripted screenshot run produces the 8 README screenshots from fixtures. The manual checklist passes on 161 and 140 ESR |

**R2 plan (S3 §3–§4):**
- The eight exact Ace files stay.
- Every other vendored file comes from the official npm tarball of its release:
  - `videojs_mod.{js,css}` → unmodified `lib/video.js` and `lib/video-js.css` (8.23.9);
  - `acorn.min.js` → `lib/acorn.js` (`acorn@8.19.0` `dist/acorn.js`), and `beautify.min.js` → `lib/beautify.js`
    (`js-beautify@2.0.3` `js/lib/beautify.js`). The minified files matched only a cdnjs build, not an npm file (F102);
  - `ace/keybinding-vscode.js` → its upstream `src-min-noconflict` build.
- `ace/mode-regex.js` is BAIM code and moves to `options/ace-mode-regex.js`.
- BAIM behaviour lives in `player/videojs-baim-adapter.js` and the content-only `content/media/videojs-worker-bridge.js`,
  and the S1 `cloneInto` shim goes away.
