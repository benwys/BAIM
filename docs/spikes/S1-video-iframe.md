# Spike S1: HLS/DASH on strict-CSP pages through an extension-origin player frame (`D15`, W4-A)

Status: decision document, 2026-12-06. Owner of the document: the architect (grant per ROADMAP W4-A). Implementation:
W4-A (Core), which owns `src/content/media/**`, `src/player/**`, `src/manifest.json` and a new `src/background/player.mjs`.

## 1. Problem

Video.js runs in the content-script sandbox, and its HTTP streaming code (VHS) starts its transmuxer with
`new Worker(blob:…)`. Page CSP applies to that worker (SPEC §1.2), so on a page with `worker-src 'none'` (Steam, among
others) HLS/DASH never starts and the loader spins forever. MV2 does not change this.

## 2. Feasibility probe (Firefox 161, headless, scratch only)

Setup: scratch MV2 add-on in `/tmp`, not in `src/`. A content script on a local test page appends
`<iframe src="moz-extension://…/player.html">`. The player page loads the vendored `lib/videojs_mod.js` (Video.js 8.23.9).
It then tries a `blob:` worker and a file worker, checks MSE, fetches the cross-origin playlist, and plays a local HLS
fixture: H.264 baseline plus AAC, three 2 s MPEG-TS segments made with ffmpeg, served **without** CORS headers. There
were two add-on variants: (A) the default MV2 extension CSP, and (B)
`"content_security_policy": "script-src 'self'; object-src 'self'; worker-src 'self' blob:"`.

| Page CSP | Frame loads | `blob:` worker in frame, A / B | File worker in frame | MSE `avc1` | Cross-origin fetch from frame | HLS plays in frame (B + `cloneInto` adapter, finding 4) |
|---|---|---|---|---|---|---|
| none | yes | blocked (`worker-src` violation) / **ok** | ok | true | 200 | **yes**, `currentTime` 1.12 at about 1.2 s |
| `worker-src 'none'` | yes | blocked / **ok** | ok | true | 200 | **yes**, about 1.2 s |
| `frame-src 'none'; worker-src 'none'` | **yes** | blocked / **ok** | ok | true | 200 | not rerun (same frame result) |
| `default-src 'none'; script-src 'none'; connect-src 'none'; worker-src 'none'` | **yes** | blocked / **ok** | ok | true | 200 | **yes**, about 1.2 s |

Findings:
1. **Page CSP does not block the frame.** A `moz-extension:` frame inserted by a content script loads even under
   `frame-src 'none'` and `default-src 'none'`. Inside the frame, only the extension's own CSP applies.
2. **The default MV2 extension CSP blocks `blob:` workers too.** Firefox 161 accepts variant B, and with it the worker
   runs. So the manifest needs `worker-src 'self' blob:`. The other choice is to patch VHS to use a file worker, but
   vendored libraries stay untouched (SPEC §2.2), so the manifest change is the way.
3. **In content, a `blob:` worker blocked by page CSP does not throw.** `new Worker(blob:)` constructs, and the failure
   arrives later as an `error` event. Detection must therefore wait for the event (or a `securitypolicyviolation`); a
   `try/catch` is not enough.
4. **The vendored Video.js calls `cloneInto`, which exists only in content scripts.** The first probe run stalled in
   every variant: VHS fetched the playlist and the first segment, then stayed in `WAITING` with `readyState 0`. A control
   on a plain page stalled the same way. The first version of this document blamed the headless environment, and that
   was wrong. @player found the cause (board #319): `lib/videojs_mod.js:55537` calls `cloneInto(...)` on Firefox for the
   transmuxer's reply. `cloneInto` is a Firefox **content-script-only** global, so the call throws
   `ReferenceError: cloneInto is not defined` in an extension page, and in a page script too (which explains the
   control). Rerun on 2026-12-07 with `globalThis.cloneInto ??= value => value;` defined in the player frame before
   playback: in variant B, HLS played in headless Firefox 161 within about 1.2 s on every page CSP tested. Variant A
   still stalls, **silently** (no `error` event), which is one more reason for the 5 s limit in §3.4. The in-page path
   (content sandbox, K2) has the real `cloneInto` and is not affected.

## 3. Decision

**Adopt the extension-origin player frame, used only when the page blocks workers.** Normal pages keep today's in-page
Video.js, so hover, keys and wheel keep working exactly as now.

### 3.1 Components

- `src/player/player.html`, `player.js` and `player.css`. The page loads `../lib/videojs_mod.js` and `videojs_mod.css`
  with `<script>`/`<link>` (since R2: `../lib/video-js.css`, `../lib/video.js`, then `videojs-baim-adapter.js` and
  `player.js`; S3 §3). Only `player/player.html` goes into `web_accessible_resources`. Its sub-resources are loaded
  by an extension page and do not need to be listed. W4-A must confirm this; if the frame fails, list the scripts as well.
- Manifest: `"content_security_policy": "script-src 'self'; object-src 'self'; worker-src 'self' blob:"`. The only
  relaxation is `blob:` workers created by bundled code. There is no remote script and no `unsafe-eval`, so it stays
  within AMO policy §4. W4-A runs `web-ext lint`. It reports exactly one new `MANIFEST_CSP` warning, which is now in the SPEC §9 allow-list
  for this exact CSP string (T-U13).
- `src/background/player.mjs` pairs and relays ports (§3.2).
- `player.js` defines a same-realm identity adapter, `globalThis.cloneInto ??= value => value`, before Video.js starts
  playback. The frame and its typed arrays share one realm, so no cloning is needed. The vendored file stays untouched
  (§2 finding 4). *Superseded by R2 (spike S3, 2026-12-08):* the unmodified `lib/video.js` does not call `cloneInto`,
  so the frame needs no shim. The content-sandbox Xray handling moves to `content/media/videojs-worker-bridge.js`
  ([S3-vendor-provenance.md](S3-vendor-provenance.md) §2 item 4).

### 3.2 Channel (page-proof)

Do not use `window.postMessage`. The popup lives in an *open* shadow root (SPEC §8), so the page can read the frame's
URL and see or forge window messages. Use `runtime.connect` ports instead, which the page cannot reach:

1. Content → background: `player_open {src, type, volume, muted, rate, loop, startTime}` (REQUEST). The reply is
   `{token}`, a random 128-bit value stored with `sender.tab.id`/`frameId`.
2. Content inserts `<iframe src="…/player/player.html#<token>" allow="autoplay; fullscreen; picture-in-picture">` in the
   popup in place of the `<video>`. It then opens `runtime.connect({name: "player-host:" + token})`.
3. The player reads the token and opens `runtime.connect({name: "player:" + token})`. The background accepts it only if
   `sender.tab.id` matches the stored tab and the token has not been used yet, and then pairs the two ports. Port
   messages:
   - Player → host: `{ev:"ready"|"loadedmetadata"|"playing"|"timeupdate"(≤4/s)|"volumechange"|"ended"|"error", …}`.
   - Host → player: `{op:"play"|"pause"|"seek"|"volume"|"rate"|"loop"|"pip"|"controls"|"dispose"}`. `controls` carries
     `{value: boolean}` and shows or hides the Video.js control bar, mirroring the in-page `player.controls(bool)` used by
     the N3 `videoControls` key and N6 hold-to-speed. It is the only display option the host may set (decision on #340).
     There is no generic `options` pass-through: the frame fixes every other Video.js option itself, and speed stays on `rate`.
   - Player → host errors name the failed operation: `{ev:"error", op?, code}`, for example
     `{ev:"error", op:"pip", code:"NotAllowedError"}`. The host maps them to the existing localized toasts.

   Either port disconnecting disposes the other side.
4. Input: in hover mode the frame has `pointer-events:none`, so mouse events still reach the page and the hover engine
   works unchanged. In full zoom the frame receives pointer events, and `player.js` forwards `keydown` and `wheel` as
   `{ev:"key"|"wheel", …}` so the shortcuts keep working (N3/N6). The host runs them through the normal action path.
5. Volume memory, speed keys, loop and PiP (N6) run as port operations. There is no second implementation of these
   features.

### 3.3 When to use the frame

For each document, the content side decides once and caches the result. Before the first HLS/DASH playback in a frame,
it starts a `blob:` worker probe (`postMessage(1)`) and waits up to 300 ms for `message`. If it gets `error`, a
`securitypolicyviolation` with `worker-src`/`script-src`, or a timeout, the page counts as **blocked** and the frame
player is used. Otherwise the in-page Video.js is used. Native media (`mp4`/`webm`, no Video.js) never uses the frame.

### 3.4 Fallback: always a localized error within 5 s

From the moment the user hovers an HLS/DASH item, the popup must reach `loadedmetadata` within **5 s**. If it does not,
or on a frame load error, a missing `player:` port after 3 s, or a VHS `error`, the loader shows the error state with a
localized message and the spinner stops. Then:
- The message is `i18n-request: VIDEO_BLOCKED_BY_SITE = "This site blocks the video player. Press O to open the video's page."`
  and is also shown as a toast.
- `[BAIM video]` logs the reason (`csp_worker`, `frame_timeout`, `vhs_error:<code>`, `no_metadata`).
- The open action (`O`) still works.

The same 5 s limit also covers the in-page path, so the current endless spinner goes away even before the frame player
lands.

### 3.5 Known limitations (v1)

- Requests from the frame use the extension's principal. The page's `Referer` and first-party cookies are not sent, so
  CDNs that check `Referer` (rare for HLS) still fail. The 5 s error applies to them. No `webRequest`/DNR (SPEC §7.3).
- **Picture-in-Picture needs user activation inside the frame** (Firefox 161, @player probe #340).
  `requestPictureInPicture()` runs in the frame's document, and Firefox checks the frame's own transient activation. A
  trusted key press or click in the frame (full zoom, where the frame has focus and pointer events) round-trips over the
  port and enters PiP. The same shortcut pressed in the page while the frame lacks focus (hover mode) reaches the frame as
  a port `pip` op without activation, and fails with `NotAllowedError`. The player reports
  `{ev:"error", op:"pip", code:"NotAllowedError"}`, playback continues, and the host shows the existing localized PiP
  failure toast (N6). The BAIM toolbar's PiP button lives in the page's popup, not in the frame, so it fails the same way.
  The Video.js control bar's own PiP button is inside the frame, so it works whenever the controls are shown. The N6
  acceptance for the frame path is therefore "PiP via a key pressed in full zoom or the in-frame control bar". From hover
  mode or the BAIM toolbar, the localized toast is the expected result, never an uncaught error.
- On a blocked page, `videojs` is not injected into the content sandbox. W4-A must route the `[EXT]`
  `<imagus-extension type="videojs">` items (`content/media/video.js:219`) to the frame player as well. A fixture rule
  covers this case.

## 4. Acceptance for W4-A (replaces the ROADMAP row's wording)

1. **E2E.** On the HLS fixture page with `worker-src 'none'`, and on the one with `default-src 'none'`, hovering the
   `.m3u8` link starts playback in the frame player. Pass means `currentTime > 0.5` within 5 s, reported through the host
   port. Headless Firefox 161 plays the fixture in the frame once the `cloneInto` adapter is in place (§2 finding 4), so
   this stays an automated check. `docs/MANUAL-TEST.md` adds one real-site row (Steam store trailer).
2. **E2E.** With the frame player disabled by a test-only build flag, the same page shows the localized error within 5 s
   and no spinner is visible afterwards.
3. **E2E.** On a page without CSP, HLS still plays in-page (K2 unchanged) and no `player/player.html` frame is created.
4. **Unit.** Token pairing: wrong tab, reused token and unknown token are rejected.
5. **Lint.** 0 errors. Any new warning is in the SPEC §9 allow-list.

## 5. Reproducing the probe

The scratch files are not kept in the repository. To reproduce:
1. Build an MV2 add-on with a content script on `http://127.0.0.1/*` that appends the frame.
2. Add a `player.html` that loads `lib/videojs_mod.js` and posts its results to `parent`, and list `player.html` in
   `web_accessible_resources`.
3. Serve the test page with the four CSP headers from §2.
4. Drive it with `puppeteer-core` over WebDriver BiDi, using the same launch options as `tests/e2e/firefox.mjs`.
