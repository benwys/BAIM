# BAIM Manual Test Checklist

Checks that headless automated tests cannot reliably cover: real-site compatibility, browser restarts, private browsing and containers, OS clipboard/filesystem behavior, HiDPI/multi-monitor rendering, and Firefox 140 ESR parity.

Run before milestone releases (especially W4-D) on both **Firefox 161+** and **Firefox 140 ESR**.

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
