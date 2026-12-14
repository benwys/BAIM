# BAIM Manual Test Checklist

Checks that headless automated tests cannot reliably cover: real-site compatibility, browser restarts, private browsing and containers, OS clipboard/filesystem behavior, HiDPI/multi-monitor rendering, and Firefox 140 ESR parity.

Run before milestone releases (especially W4-D) on both **Firefox 161+** and **Firefox 140 ESR**.

## 1.0.0 human sign-off

Run the following checks separately on Firefox 161 and Firefox 140 ESR.
Record the exact browser build, OS, signed XPI version and pass, fail or blocked
for each row. The historical results in §7 apply only to 0.1.0.

| Rows below | What needs a person | 161 | 140 ESR |
|---|---|---|---|
| §1, all five | Inspect install prompts, toolbar Options and onboarding after a normal restart. Upgrade a signed installation with edited preferences and rules. For C1 use builds with different bundled hashes and check the conflict banner and Undo. | Pending | Pending |
| §2, first four | Compare signed-in and signed-out requests in private windows and containers, check history and inspect fresh-install traffic in Browser Toolbox. | Pending | Pending |
| §2, both N29 rows | Deny, grant and revoke the native permission prompt. Compare Reddit headers and preview with the switch on and off. | Pending | Pending |
| §3, all six | Exercise old and new Reddit, X, Pixiv, YouTube, Imgur, Wikipedia and a Steam trailer, including audio and site-specific actions. | Pending | Pending |
| §4, all eight | Check paste into another application, downloaded files, AZERTY and Cyrillic layouts, trackpad, scaled displays, OS theme changes, PiP and Polish wording. | Pending | Pending |
| §5, all three | Inspect the listed build’s visible controls, file import and Undo. Check the default menu and gallery, then save an album subset and run a real page scan with Cancel and Retry. | Pending | Pending |
| §6 | Review the Browser Console for errors and unhandled rejections from the interactive session. | Pending | Pending |

The 1.0.0 candidate uses the 2026-12-01 sieve. For the C1 row, choose an
older signed build with a different snapshot if the immediate predecessor
has the same hash. Record a blocked row if no suitable signed pair is available.

## 1. Install, Upgrade & Browser Restart

- [ ] **Fresh install (no extra permission prompt):** Load BAIM into a clean Firefox profile (`about:debugging` or signed XPI). Confirm Firefox requests only install-time permissions (no `userScripts` prompt), `onboarding.html` opens exactly once, and hovering an image works immediately before touching onboarding.
- [ ] **Toolbar "Options" context menu survives browser restart (F17):** Right-click the BAIM toolbar icon → confirm **Options** appears. Quit Firefox completely, reopen the same profile (normal restart, not reinstall), right-click the toolbar icon again → confirm **Options** is still present and opens Options.
- [ ] **Onboarding does not reopen after browser restart:** After quitting and reopening Firefox, confirm `onboarding.html` does **not** open a second time.
- [ ] **Upgrade migration:** Install an older release (or seed version-0 Reborn storage), then upgrade to the candidate build. Confirm `hz`, `keys`, `grants`, and custom `_` / edited sieve rules survive, `schemaVersion` is `1`, and no console errors appear.
- [ ] **C1 bundled sieve update on add-on update (W2+):** Upgrade between two builds with different `sieve-meta.json` hashes; verify non-conflicting upstream updates apply, local edits and custom rules remain, conflicts keep local with a preview banner, and **Undo** restores the previous sieve.

## 2. Privacy: Private Browsing & Multi-Account Containers

- [ ] **Private window resolve isolation (§6.4):** Sign in to a site in a normal window; open a Private Window where you are logged out. Hover a link resolved by a `res` rule (e.g., Reddit/Pixiv/X) and verify no normal-window cookies leak into the Private Window request.
- [ ] **Private window history guard (P7 / D38):** With `hz.history` enabled and `history` permission granted, hover an image in a Private Window and confirm the URL is **not** added to browser history.
- [ ] **Container tab cookie isolation (§6.4, N5):** Open a site logged in inside a Firefox Multi-Account Container (e.g. "Personal") while logged out in the default container. Confirm hover `resolve` fetches and `Ctrl+S` downloads (`cookieStoreId`) succeed using that container's cookies without leaking into the default jar.
- [ ] **No unexpected network traffic on fresh install:** Watch Browser Toolbox Network Monitor during install and normal browsing with `tls.sieveConsent = false`. Confirm BAIM makes **zero** background requests to GitHub, jsDelivr, or any remote sieve host.

- [ ] **N29 native permission prompt.** On a clean profile open Options and enable sieve headers. Deny the Firefox prompt and verify that the switch stays off with an explanation. Enable it again and grant both permissions. Check that the switch stays on after reopening Options without pressing Save. Turn it off and verify both permissions are removed.
- [ ] **N29 Reddit post.** With other header modifiers disabled, enable sieve headers and hover a Reddit post handled by the bundled rule. In Browser Toolbox verify that the marked rule request gets Origin `https://www.reddit.com` and Referer `https://www.reddit.com/`. Confirm the preview opens. Disable the switch, reload and verify that BAIM no longer adds those headers.

## 3. Real-World Sites

Test hover preview, full zoom (`Z`/`Enter`), rotate (`E`/`R`), album navigation (`ArrowRight`/`ArrowLeft`, gallery `A`), and save (`Ctrl+S`) on each site:

- [ ] **Reddit (old & new):** Single images, multi-image galleries (picking item 2 in grid `A` stays on item 2), `v.redd.it` videos play with audio and remembered volume (W3).
- [ ] **X / Twitter:** Single images, 4-image posts (album navigation), embedded video playback, high-res image copy (`I`) and save (`Ctrl+S`).
- [ ] **Pixiv:** Illustration thumbnails enlarge with Referer handling; `Ctrl+S` saves the real image file (not an HTML error page); `I` (Copy image) pastes cleanly into an OS image editor.
- [ ] **YouTube:** Video thumbnails enlarge without freezing or hanging the tab; hover delay behaves normally on SPA navigation.
- [ ] **Imgur & Wikipedia:** Direct links, albums, and Wikimedia thumbnail-to-full-size rules work; captions display dimensions cleanly.
- [ ] **Steam Store (strict CSP, D15 / S1):** Hover a store trailer/video. Confirm HLS plays inside the extension player frame within 5 s (no infinite black spinner), Full Zoom keyboard/wheel controls work inside the frame, and pressing `O` opens the video page. (Note: PiP from inside the strict-CSP frame uses the frame's own controls rather than the parent shortcut per S1 §3.5.)

## 4. OS, Input & Display Interactions

- [ ] **Copy image into OS clipboard (K5 / D30):** Press `I` (or toolbar Copy Image) on a cross-origin image without CORS headers. Paste (`Ctrl+V`) into GIMP / Krita / LibreOffice / browser rich editor and confirm the actual PNG image pastes and the success toast appears only when the copy succeeded.
- [ ] **Real filesystem downloads (K6 / D12 / N5):** Save images via `Ctrl+S` on: (a) a standalone image without a parent `<a>`, (b) a URL with no extension served as `image/webp` (P8), (c) a page title containing `\/:*?"<>|` or `..`, and (d) a long UTF-8 / CJK / emoji filename. Verify clean filenames on disk in the configured Downloads subfolder.
- [ ] **Keyboard layouts (N3):** Switch OS layout to AZERTY and to Cyrillic (Russian/Polish). Confirm `Z` / `E` / `R` / `A` / `Ctrl+S` match per SPEC §3 (AZERTY uses Latin `key`, Cyrillic falls back to physical `code`).
- [ ] **Trackpad / smooth wheel zoom & Full Zoom panning (D23 / D24 / N12):** Smooth-scroll zoom in Full Zoom and `Ctrl+Wheel` in Gallery grid; confirm fluid frame rate with no disk thrash, and scrolling outside an open gallery grid scrolls the underlying page.
- [ ] **HiDPI & multi-monitor placement (K9 / D34 / P1 / P2):** Test at 150%/200% display scaling and on a secondary monitor: popup stays within viewport, `hz.maxW`/`hz.maxH` clamps hover mode only, `hz.backdrop` dims cleanly without altering custom `hz.css` `box-shadow`, and iframe hovers position within ±2 px.
- [ ] **System theme live switch (N10):** With `ui.theme = "system"`, toggle OS light/dark mode and confirm Options page, Ace editor, Onboarding, and popup chrome update live without reload.
- [ ] **Picture-in-Picture (W3, Firefox 153+ vs 140 ESR):** On Firefox 161, trigger PiP on a hovered video and mouse away — video continues playing until PiP closes. On Firefox 140 ESR, confirm the PiP button is hidden and no errors are thrown.
- [ ] **Polish (`pl`) UI pass (N13):** Set Firefox UI locale to `pl` (`intl.locale.requested = "pl"`), inspect Onboarding, all 6 Options tabs (including Mass Download and Sieve Tester), Mass Download Progress page, tooltips, and popups; confirm natural Polish wording and no untranslated English labels.

## 5. Release XPI & Optional Mass Download (W3–W4)

- [ ] **Release XPI without C3 remote feed (U2 / §6.7):** Run `npm run -s build` and install `dist/baim-*.xpi` into a clean Firefox profile. Verify the archive contains zero `background/sieve-remote.mjs` entries, Onboarding and Options → Sieve hide all remote-update/consent controls (`remote_disabled`), and C2 file import + Undo still work.
- [ ] **Mass Download inert by default (MD1):** On a fresh profile, confirm `md.enabled` is off, right-clicking a page shows no "Download all media" context menu item, and no bulk-download UI appears in gallery grid `A`.
- [ ] **Mass Download Gallery Save & Page Scan (MD2–MD4):** Enable Mass Download in Options → **Mass Download** and set a `saveDir` subfolder. On a real multi-image album (e.g. Reddit/Imgur/Pixiv), open grid `A`, select a subset, and click **Save selected** — confirm only selected images download into `saveDir` in order. Then run **Download all media** from the page context menu, open the Progress tab, verify Cancel and Retry work cleanly, and confirm zero network requests occur while the Progress tab sits idle.

## 6. Browser Console Hygiene

- [ ] Open the Browser Console (`Ctrl+Shift+J`) and filter by BAIM's `moz-extension://` UUID after completing sections 1–5. Confirm **zero** uncaught errors or unhandled promise rejections.

## 7. Verification Record (W4-D, 2026-12-07)

Tested offline on Linux x86_64 against **Firefox 161.0.1** (`/usr/bin/firefox`) and official **Firefox ESR 140.17.0esr** (`strict_min_version: "140.0"`), commit `99efbe7` (plus gallery grid sizing / F45 / F46 landed in `Q74 6709682`).

### Automated Gates
- `npm run -s check`: OK (`82 JS, 19 JSON`).
- `npm run -s lint`: `0` errors, `11` allow-listed warnings (`T-U13`).
- `npm run -s test:unit`: `80/80` pass, `0` fail, `0` todo (includes U2 release-XPI build-script check and S1 §4.4 token pairing).
- `npm run -s test:e2e` on **Firefox 161.0.1**: `56/56` pass, `0` fail, `0` todo (`MD1`–`MD4`, `F42`–`F44`, `N7`, `S1 §4.1`–`§4.3` all unconditional).
- `npm run -s test:e2e` + Marionette chrome-scope pass on **Firefox ESR 140.17.0esr**: `0` real BAIM add-on incompatibilities (`strict_min_version: "140.0"` holds).
  - `48/56` BiDi rows pass directly (including fresh-install `5/5`, `N6` PiP fallback, `MD1`/`MD3`/`MD4`, `S1 §4.2`).
  - `K7` (toolbar toggle/badge/reload/`yx.test`), `K5/D29` (`Ctrl+C` URL clipboard), and `Services.console` (`0` errors) pass via Marionette (`-remote-allow-system-access`, since Firefox 140 BiDi lacks `moz:scope: 'chrome'`).
  - `K5/D30` (`I` cross-origin PNG copy): `browser.clipboard.setImageData` resolves with `"Image copied"` toast and `0` errors; Firefox 140 `HeadlessClipboard` only retains `text/plain` (`hasPngAfterSetData: false`).
  - `S1 §4.1` (`player/player.html` + 128-bit token pairing): verified playing WebM (`readyState: 4, videoWidth: 320, paused: false`) on both `/s1-worker-none.html` and `/s1-default-none.html`. Local H.264 HLS fixture (`avc1`) could not decode on this host because the host ships `libavcodec.so.63`, which ESR 140's `FFmpegRuntimeLinker` does not dlopen (`MSE avc1: false`, WebM VP8/VP9: `true`).
  - `MD2` + `F43` + `F44` verified passing on ESR 140 (`[false,false,false]` on untrusted clicks, `[true,false,true]` on trusted clicks, ordered downloads in `md-gal/`).

### Checklist Items Verified Headlessly on Both Firefox 161.0.1 and Firefox 140.17.0esr
- **§1 Fresh install, migration & storage persistence across browser quit/restart:** PASS on both (`onboarding.html` opens once on fresh install, hover works immediately before completing onboarding, `browser.runtime.reload()` does not reopen onboarding, v0 migration produces `schemaVersion: 1`, IndexedDB prefs survive full browser quit + reopen).
- **§2 Zero unexpected network traffic on fresh install (`tls.sieveConsent = false`):** PASS on both (`0` non-loopback / GitHub / jsDelivr requests).
- **§4 Picture-in-Picture (161 vs 140 ESR):** PASS on both (Firefox 161 enters PiP and keeps playing on mouse-out; Firefox 140 ESR omits the PiP button from `#imagus-toolbar` and shows a localized toast on `Alt+Shift+P` with `0` errors).
- **§4 Polish (`pl`) UI pass (`N13`):** PASS on both (Onboarding `Witamy w Born Again Imagus (BAIM)`, all 6 Options tabs `Preferencje`/`Skróty`/`Reguły`/`Filtry`/`Pobieranie masowe`/`Info`, `Zapisz`, and Mass Download Progress `Postęp pobierania masowego`/`Anuluj wszystkie`; `0` raw `__MSG_` tokens, `0` console errors).
- **§5 Release XPI (`npm run -s build` → `dist/baim-0.1.0.xpi`):** PASS on both (`152` entries, `0` `background/sieve-remote.mjs` entries; `sieve_check` returns `remote_disabled`; Onboarding and Options → Sieve hide remote consent/update controls; C2 `sieve_preview` → `sieve_apply` → `sieve_undo` succeeds; `0` errors).
- **§5 Mass Download (`MD1`–`MD4`):** PASS on both (`md.enabled=false` inert by default; MD2 gallery save, MD3 visible-mode page scan, MD4 live counters + in-place retry/cancel + idle silence).
- **§6 Browser Console Hygiene:** PASS on both (`0` uncaught add-on errors in `Services.console`).

### Remaining Interactive Human Sign-Off (Requires Live Internet / Physical Desktop GUI)
- **§1** Signed XPI install + toolbar "Options" context menu surviving normal non-temporary browser restart (`F17`), and C1 bundled sieve upgrade between two signed builds.
- **§2** Live Private Window cookie isolation and Multi-Account Containers UI (`cookieStoreId`).
- **§3** Real-world websites (Reddit, X/Twitter, Pixiv, YouTube, Imgur, Wikipedia, Steam Store strict-CSP trailer).
- **§4** Physical OS clipboard paste into GIMP/Krita/LibreOffice, OS AZERTY/Cyrillic keyboard layout switch, physical trackpad smooth wheel, HiDPI 150%/200% & secondary monitor, and OS light/dark theme live switch.
