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
| Gecko ID | New ID `baim@born-again-imagus`, which needs confirmation (U1). Storage is not shared with Reborn. Users bring settings over with Import (N2). |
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
- Video.js is injected on demand with `tabs.executeScript({ frameId, file: "lib/videojs_mod.js" })`. This replaces the 2.4 MB `get_file` transfer and `Function(code)()` (`D09`).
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

## 2. Target architecture

### 2.1 Runtime contexts

| Context | Files | Owns |
|---|---|---|
| Background page (persistent) | `src/background/**`, `src/shared/**`, `lib/acorn.min.js` | Settings store and migrations, sieve store, compile, update and merge, grants evaluation, `resolve` fetches, downloads, history, menus, toolbar toggle and badge, async transform, frame relay, Mass Download engine (optional) |
| Content script (every frame) | `src/shared/**`, `src/content/**` | Hover engine, sieve matching and JS execution, popup UI in shadow DOM, input, media, gallery, client side of actions |
| Options page | `src/shared/**`, `src/options/**`, `lib/ace`, `lib/beautify.min.js` | Settings UI, sieve editor and update preview, grants, import/export, onboarding, themes |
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
    media/video.js
    actions/download.js actions/open.js actions/history.js
    input/mouse.js input/keyboard.js input/wheel.js
    frames.js preload.js bridge.js main.js
    styles.css async_request.js
  options/ options.html options.css options.js SieveUI.js + new: settings-io.js theme.js shortcuts-ui.js sieve-update-ui.js onboarding.html onboarding.js
  mass-download/ (optional module, section 7.3)
  lib/ vendored, untouched
```

### 2.3 Content script contract

- **Load order** (manifest `js` array): `shared/ns.js`, `shared/url.js`, `shared/grants.js`, `shared/shortcuts.js`,
  `shared/filename.js`, `shared/sieve-index.js`, `shared/messages.js`, then `content/core/*` (state, cfg, i18n, messaging),
  `content/util/*`, `content/sieve/*` (compat, runtime, find, resolve), `content/popup/*` (create, show, caption, toolbar, zoom, gallery, toast),
  `content/media/video.js`, `content/actions/*`, `content/input/*`, `content/frames.js`, `content/preload.js`,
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
  listener synchronously at top level. Each handler starts with `await ready`, where
  `ready` = migrate, then load settings, then compile the sieve. If `ready` rejects, the error is logged, the badge shows `!`,
  and every request gets `{ error: "not_ready" }`. Nothing fails without a trace.
- `store.mjs`: `get(keys) → object`, `patch(partial, {origin}) → Promise<void>` (serialized by one promise chain;
  A-01/A-07 from MD), `onChange(cb)`. Values are stored as structured objects, never JSON strings, after migration 1.
  Patches compare per key, and only `sieve` changes trigger a recompile (`D23`).
- **Change fan-out:** after a `patch`, the background sends `{cmd:"prefs_changed", changed:[keys]}` to all tabs.
  Content applies runtime-only keys (`hz.lockedZoom`, `hz.galleryGridSize`) without `reinit`. Other keys trigger `reinit`.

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
| `sieveMerge` | `merge({base, local, remote}) → {result, changes: [{name, kind: "added"|"updated"|"removed"|"conflict"|"kept-local"|"local-only"}]}`. `applyChoices(mergeOutput, choices) → sieve` |
| `sieveIndex` | `build(sieve) → index`. `candidates(index, {url, host}) → ruleIds[]`. These are always a superset of the rules whose `link`/`img` regex can match. Rules with no extractable host literal go to a catch-all bucket |
| `msg` | Frozen map of command names, plus `REQUEST` and `NOTIFY` sets (§4) |

## 4. Message protocol

- Envelope: `{ cmd: string, ...payload }`. Transport: content/options to background uses `runtime.sendMessage`. The background replies by
  **returning a Promise only for `REQUEST` commands**. For `NOTIFY` commands it returns `undefined` (`D18`).
  Background to content uses `tabs.sendMessage(tabId, msg, {frameId})`, and the content side routes by `cmd`.
- Errors: a request resolves to `{ error: code, message? }`. It never rejects without a reply, and content shows a toast for user actions.

| cmd | Kind | From → to | Payload → response |
|---|---|---|---|
| `hello` | REQ | C→B | `{}` → `{ enabled, isTop, frameId, incognito, prefs:{hz,keys,tls,grantUrls,sieve*}, app:{name,version}, messages }` (*rules without `res` code) |
| `rule_code` | REQ | C→B | `{ ruleId, field:"res" }` → `{ code }` (cached per frame) |
| `resolve` | REQ | C→B | `{ url, ruleId, params }` → `{ m, params, noloop? }` or `{ error }` (`D07`). Fetch policy in §6.4 |
| `resolve_in_page` | REQ | B→C | `{ url, reqId }` → `{ status, body, finalUrl, type }`. Used for private and container tabs (§6.4) |
| `transform_async` | REQ | C→B | `{ code }` → `{ code }` or `{ error }` |
| `inject_videojs` | REQ | C→B | `{}` → `{ ok }`. The background runs `tabs.executeScript(sender.tab.id, {frameId, file})` once per frame |
| `get_asset` | REQ | C→B | `{ name: "styles.css"|"videojs.css" }` → `{ text }` (allow-list) |
| `download` | REQ | C→B | `{ url, filenameCtx, referer, priorityExt }` → `{ ok, id }` or `{ error }`. Completion arrives later as `download_state` |
| `download_state` | NOTIFY | B→C | `{ id, state: "complete"|"interrupted", error? }` |
| `open` | NOTIFY | C/O→B | `{ url|urls[], active, inWindow, … }` |
| `history_add` | REQ | C→B | `{ url, toggle }` → `{ ok }` or `{ error:"no_permission" }` |
| `site_toggle` | REQ | C→B | `{}` → `{ enabled }` (same effect as the toolbar click) |
| `ignore_url` | REQ | C→B | `{ rule }` → `{ ok }` |
| `prefs_get` | REQ | C/O→B | `{ keys[] }` → `{ …values }` |
| `prefs_patch` | REQ | C/O→B | `{ patch, replace?: bool }` → `{ ok }` or `{ error, details }`. `replace` swaps the whole settings set (import "replace" mode, factory reset). Content debounces runtime keys for 500 ms (`D23`) |
| `prefs_changed` | NOTIFY | B→C/O | `{ changed: [keys] }` |
| `reinit` / `enable` / `disable` | NOTIFY | B→C | `{}` |
| `ignore_element` | NOTIFY | B→C | `{}` to the menu's `frameId` only |
| `from_frame` / `to_frame` | NOTIFY | C→B→C | unchanged Reborn relay (`D34` fixes on the receiving side) |
| `sieve_check` | REQ | O→B | `{}` → `{ available, remoteDate?, error? }` (HEAD with ETag/Last-Modified on `tls.sieveRepository`; no GitHub API) |
| `sieve_preview` | REQ | O→B | `{ source:"remote"|"bundled"|"file", text? }` → `{ token, changes[] }` |
| `sieve_apply` | REQ | O→B | `{ token, choices }` → `{ ok, counts }` |
| `md:*` | — | — | reserved namespace for Mass Download (§7.3) |

Deleted: `loadScripts`, `get_status`, `resolve_cache`, `cfg_del` (replaced by import `replace` mode), and the `get_file` of Video.js.

## 5. Settings schema and migrations

`storage.local` top-level keys at **schemaVersion 1**:

| Key | Type | Notes |
|---|---|---|
| `schemaVersion` | number | `1`. If it is missing, the data is version 0 (Reborn layout with values stored as JSON strings) |
| `hz` | object | Reborn's 57 keys **plus** `maxW`(0), `maxH`(0), `backdrop`(0..90, %), `zoomStep`(25, %), `zoomInHover`(false), `fzExitTo`("close"|"hover"), `pixelated`(false), `albumStep`(5), `toastMs`(2500), `reduceMotion`("system"|"on"|"off"), `videoRememberVolume`(true), `videoRate`(1), `videoLoop`(true), `slideshowSec`(4), `preloadAlbum`(1), `saveFilename`("{name}.{ext}"), `resizeMode`, and `toolbarButtons` default `"XSOCTIG#RP"` (`D19`) |
| `tls` | object | Reborn keys (**`autoUpdateSieve` keeps its name**; it now means "check and notify") plus `sieveRepository` (moved from the top level), `sieveConsent` (false until onboarding) |
| `keys` | object | Reborn keys plus defaults for `hz_save`, `hz_reset`, `hz_copy` (`D19`), and new actions in §7.5 N3. Values are combo strings from `shortcuts.fromEvent`, `""` = unbound |
| `grants`, `grantUrls` | array<`{op,url}`|`{op:";",txt}`> | plain strings only. Never RegExp objects (mod `#76`) |
| `sieve` | object | rule name → rule. Unchanged rule format |
| `sieveBase` | object | last applied upstream snapshot, used as the merge base (N8) |
| `sieveUpdate` | object | `{ lastCheck, lastApplied, etag, lastModified, available }` (replaces `sieveUpdateLast`/`Next`) |
| `saveRules` | array<`{host, dir}`> | per-site folder templates (N5) |
| `ui` | object | `{ theme:"system"|"light"|"dark", optionsSection }` (replaces raw `active_options_page`) |
| `onboarding` | object | `{ completed: version|null }` |
| `md` | object | Mass Download settings (§7.3), `md.enabled=false` |

Rules:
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
6. **Update (N8):** a check never modifies `sieve`. Apply means `sieveMerge.merge({base: sieveBase, local: sieve, remote})`, then a preview, then the user's choices,
   then a write of `sieve` and `sieveBase` in one patch. Source safety: HTTPS only (including after redirects), 10 s timeout, 8 MiB cap with body
   cancel, and a jsDelivr fallback for `raw.githubusercontent.com` (MD port, without `isSafeRegex`/`hardenSieveRes`).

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
| P7 | `history` as an optional permission | E2E: enabling "add to history" in options requests the permission. Without the grant, the action shows a localized toast and nothing is thrown |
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

### 7.5 New BAIM features (N)

| ID | Feature | Decision | Acceptance |
|---|---|---|---|
| N1 | Install onboarding page | **Keep (M1 minimal, W2 full)** | E2E: a fresh profile opens `onboarding.html` once (not on update or restart). It shows the activation method, 5 key shortcuts and the sieve-update consent toggle. Hover works before onboarding is completed |
| N2 | Settings import/export v1, done in the options page with `BAIM.lib.schema` + `prefs_get`/`prefs_patch` (`D32`: each step awaited before reload) | **Keep (W1)** | E2E: export → factory reset → import restores `hz`, `keys`, `grants`. Sieve is included only when ticked. Importing a Reborn export JSON migrates it and shows notes |
| N3 | Configurable shortcuts with modifiers, layout-safe matching, conflict warnings, reserved combo guard, numpad toggle, every action rebindable (album, media, zoom) | **Keep (W2)** | Unit: `shortcuts` cases including AZERTY `key="z"` → `Z`, Cyrillic `key="я" code="KeyZ"` → `Z`, `Ctrl+Q` reserved. E2E: rebinding flipH to `Shift+H` works, and the old key no longer acts |
| N4 | Richer toolbar: zoom ±, flip H/V, fit cycle, info panel (type, dimensions, size from `Content-Length`, URL), plus existing close/save/open/copy/search/rotate | **Keep (W2)** | E2E: every button has a localized `title` and `aria-label` and performs the same action as its key. The info panel shows `640 × 360` and `image/png` for the fixture |
| N5 | Filename templates (`hz.saveFilename`) and per-site folders (`saveRules`) | **Keep (W2)** | Unit: `expand` and sanitize cases. E2E: a rule `{host:"127.0.0.1", dir:"baim/{page_host}"}` saves into that folder |
| N6 | Video: remembered volume, speed keys (`[`/`]`, reset `\`), loop toggle, wheel-to-volume option (Reborn `#161`), **Picture-in-Picture** (toolbar button + `keys.pip`, unbound by default). The Picture-in-Picture web API shipped in Firefox 153 and is exposed to MV2 content scripts in 161 (verifier F10). Feature-detect with `document.pictureInPictureEnabled`, and hide the button below 153 (min version is 140). While PiP is active, hiding the popup must not pause, remove or dispose the video until `leavepictureinpicture` | **Keep (W3)** | E2E: set volume 0.3, close, open another video → 0.3. Speed key gives `playbackRate` 1.25. PiP action on the WebM fixture: either `enterpictureinpicture` fires on the popup video and the video keeps playing after mouse-out, or (if headless refuses) a localized error toast appears. Never an uncaught error |
| N7 | Slideshow in albums (`keys.slideshow`, default `Shift+S`, because `S` is already `send`; `hz.slideshowSec`) and preloading of ±N neighbours (`hz.preloadAlbum`) | **Keep (W3)**; the thumbnail strip is **deferred** because grid `A` covers it | E2E: slideshow at 1 s moves through 3 items in ≤3.5 s, and any key stops it. Unit: `shortcuts.conflicts(defaults.keys)` is empty. The neighbour image request is seen by the fixture server before navigation |
| N8 | Sieve update with diff preview that keeps local edits and local-only rules | **Keep (W2)**, needed for AMO compliance | Unit: `sieveMerge` matrix (unchanged→take remote; local edit→keep; both→conflict; local-only→kept; upstream removal of an unedited rule→removed). E2E: preview lists the changes, and Apply writes them |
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
  | `UNSAFE_VAR_ASSIGNMENT` in `lib/**` (8: ace ×5, videojs_mod ×3) | permanent (vendored, untouched) |
  | `DANGEROUS_EVAL` in `content/content.js` (2) | moves to `content/sieve/runtime.js` (max 2: `Function` and `AsyncFunction`). The Video.js `Function(code)()` warning disappears in M1-A |
  | `KEY_FIREFOX_ANDROID_UNSUPPORTED_BY_MIN_VERSION` (1), `ANDROID_INCOMPATIBLE_API` (any file) | permanent (Firefox desktop only) |
  | `KEY_FIREFOX_UNSUPPORTED_BY_MIN_VERSION` (1) | removed by M1-A (`strict_min_version` 140) |
  | `UNSUPPORTED_API` in `background/service.js` (3: `userScripts`, Chrome-only `downloads.onDeterminingFilename`) | removed by M1-A |
  | `UNSAFE_VAR_ASSIGNMENT` in `options/options.js` (6) | tolerated until W1-C, which removes them (DOM building instead of `innerHTML`) |

  Any other warning fails review. The Test package automates this as T-U13 (it runs `web-ext lint --output json` and compares with the table).
- **Unit (Node `--test`, `tests/unit/**`):** a `loadShared(name)` helper evaluates `src/shared/*.js` in `node:vm` with an empty
  `globalThis` and returns `BAIM.lib.<name>`. Targets T-U1 grants, T-U2 url, T-U3 filename, T-U4 shortcuts, T-U5 the sieve `this`
  contract (§2.5 item 6: `this`/`that` members and free globals of the bundled sieve), T-U6 schema and migrations (fixtures: a Reborn
  v0 storage dump, a Reborn export, a mod export), T-U7 sieve index equivalence across the bundled sieve and 200 sample URLs,
  T-U8 sieve merge matrix, T-U9 locale parity, T-U10 async transform cases (`D31`), T-U11 manifest invariants (MV2, no
  `userScripts`, the content script order list is exactly §2.3), T-U12 every i18n key referenced in `src/**` (`_("KEY")`, `data-lng`, `__MSG_KEY__`) exists in `en` and `pl`.
- **E2E (Firefox 161 harness, `tests/e2e/**`):** one subtest per acceptance row marked E2E, named with its ID (`K4`, `P5`, `D11` …).
  New fixtures: CSS-background, iframe (same-origin and cross-origin through a second loopback origin), strict-CSP page,
  HLS, cross-origin image without CORS, a page with icons and HTML links (MD3). Global assertions in every run: no uncaught
  add-on errors in the console (existing smoke check), and no Options tab opened unless onboarding.
- **Fresh-install test:** a profile with **no seeded `storage.local` and Firefox's default IndexedDB storage backend** (the
  `extensions.webextensions.ExtensionStorageIDB.enabled=false` pref is *not* set). The bundled sieve must load, hover must work
  immediately, onboarding must open once, and the options page must initialize with Save visible within 6 s (F3).
- **Manual checklist** (`docs/MANUAL-TEST.md`, W1): real sites (Reddit, X, Pixiv, YouTube), private window, containers.

## 10. Risks

| Risk | Mitigation |
|---|---|
| Mozilla ends MV2 | No date announced, and at least 12 months' notice is promised. Keep platform code in `background/*` and `content/core/messaging.js` so that a later MV3 port touches few files |
| AMO rejects the listing because of remote sieve JS | Updates are never silent, with preview and consent (N8, N1). Fallback: self-distributed signed XPI (U2) |
| The content split changes behavior | The split is mechanical first, with no logic edits in the same commit series. The e2e suite runs after each move. Fixes land afterwards as separate commits |
| Sieve rules depend on undocumented `PVI` internals | T-U5 static contract test. `BAIM.pvi` keeps every Reborn field name |
| Page CSP blocks Video.js workers (`D15`) | Spike W4-S1: player in an extension-origin iframe. Until then, show a localized "blocked by site policy" error instead of an endless spinner |
| Total Cookie Protection affects in-page resolve for private and container tabs | Used only in those modes, with fallback to a background fetch with `credentials:"omit"`, and a toast on failure |
| Performance regressions from many content files | 25 small classic scripts in the shared sandbox cost about the same as one. Measure the time to first `hello` in e2e (budget < 150 ms over the baseline) |

## 11. Decisions that need the user

| ID | Question | Architect's default if no answer |
|---|---|---|
| U1 | Final add-on name and Gecko ID. The ID is permanent once published | Name "BAIM — Born Again Imagus", ID `baim@born-again-imagus` |
| U2 | Distribution: listed on AMO (review of remote sieve JS; Imagus mod and Reborn are listed) or a self-distributed signed XPI | Build for AMO compliance (N1 consent + N8 preview) and decide before W4-C |
| U3 | Sieve upstream: keep `kuzn123/Imagus-Sieve-RuBoard` as the default repository | Keep it, and make it configurable |
| U4 | Mass Download in v1 (W3–W4) or postponed to after v1 | Keep it in v1 as an optional module that is off by default |
