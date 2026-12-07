# Changelog

All notable changes to **BAIM — Born Again Imagus** are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased] — 0.1.0

### Platform & Architecture (M1)

- Rebranded add-on to **BAIM — Born Again Imagus** (`baim@born-again-imagus`) targeting **Firefox desktop 140 ESR minimum** on Manifest V2 with original 18/48/96/128 px icons and `data_collection_permissions: ["none"]`.
- Removed `userScripts` permission, `userScriptPorts`, `configureWorld`, and all Chrome-only APIs; hover works immediately on fresh install without extra setup prompts.
- Replaced monolithic background and content scripts with a persistent ES-module background page (`src/background/main.mjs`, serialized `store` mutex, `ready` gate) and modular content scripts (`src/content/**`) with static injection and explicit `BAIM.pvi` sieve compatibility (`compat.js`).
- Added pure shared libraries (`src/shared/{ns,url,grants,filename,shortcuts,settings-schema,messages}.js`) with `schemaVersion: 1` structured storage and automatic migration from Imagus Reborn and Imagus mod version-0 dumps.
- Added first-install onboarding page (`src/options/onboarding.*`) opening once on fresh install.
- Fixed core data-safety and runtime bugs: host-anchored grants without substring collisions (`D11`) and invalid-regex guards (`D16`), aborted save on invalid/nameless sieve rows (`D02`/`F20`), second-hover `skip_resolve` resolution (`D04`), missing-link save crash (`D12`), `0`/`false`/`""` preference preservation (`D20`), gallery item pick retention against stale replies (`F2`), fresh IndexedDB first-run initialization (`F3`), and removal of zero-width spaces (`D37`).

### Hardening, Performance, Themes & Import/Export (W1)

- Added host-based sieve index (`src/shared/sieve-index.js`, `N12`), `requestAnimationFrame`-throttled Full Zoom pointer handling, cursor preservation (`D24`), and bounded LRU stack pruning.
- Isolated Private Window and Multi-Account Container sieve resolves through in-page frame fetches (`resolve_in_page`, 20 s timeout, 8 MiB cap) to prevent cross-container cookie leaks.
- Fixed same-origin and cross-origin iframe hover positioning (`K9`/`D34`) and pointer-leave hiding (`F34`).
- Ported and hardened Imagus mod features: hover popup size clamp (`hz.maxW`/`hz.maxH`, `P1`), dedicated backdrop dim element that never mutates custom `box-shadow` (`hz.backdrop`, `P2`), and pixelated scaling above 100% (`hz.pixelated`, `P10`).
- Fixed 360° rotation wrap (`D26`), cross-origin no-CORS image copy (`D29`/`D30`), and safe DOM construction removing all `innerHTML` warnings in Options (`D36`).
- Added System, Light, and Dark themes across Options, Ace editor, Onboarding, and popup chrome (`N10`).
- Added versioned JSON settings export (with optional sieve inclusion), import with Reborn/mod migration notes (`D32` awaited steps), and factory reset (`N2`), removing all legacy interim commands.

### Shortcuts, Toolbar, Filenames & Safe Sieve Updates (W2)

- Added unified action registry (`BAIM.actions`) and layout-safe configurable shortcuts (`N3`) with modifier combos, conflict detection, Firefox reserved-key protection, and numpad navigation toggle.
- Added zoom step (`hz.zoomStep`, `P3`), hover-mode zoom (`hz.zoomInHover`, `P4`), Full Zoom exit-to-hover (`hz.fzExitTo`, `P5`), modifier-guarded quick grant hotkey (`P6`), optional `history` permission with inline permission UI and toast fallback (`P7`/`F18`), and album jump step (`hz.albumStep`, `P11`).
- Expanded popup toolbar with zoom ±, fit cycle, flip H/V, rotate L/R, and a live Media Info panel (`N4`), hardened with `isTrusted` + private `WeakMap` action allow-list against page-script tampering (`F36`).
- Added filename templates (`hz.saveFilename`), per-site save folders (`saveRules`, `N5`), and MIME-based extension detection (`P8`), with container/private-aware downloads and `Referer` headers.
- Hardened AST-based sync-XHR async transformation (`D31`) and non-enumerable sandbox array helpers without host `Array.prototype` mutation.
- Built reproducible, validator- and ReDoS-gated bundled sieve pipeline (`scripts/build-sieve.mjs`: 681 SFW + allow-listed rules, homograph & ReDoS patches, dated `BAIM_sieve_YYYY-MM-DD.json` export `P9`).
- Added 3-way merge sieve updates (`N8`/`D14`) with multi-stage validation (`sieve-validate.js`), quarantine reporting, side-by-side conflict preview (`Keep mine` / `Take incoming`), SHA-256 & JS-changed summary, one-level Undo (`F31`), local file/JSON import without direct textarea URL fetching (`F32`), and automatic hiding of remote controls on `remote_disabled` builds.

### Media, Comfort, Slideshow, Tester, Accessibility & Mass Download Foundation (W3)

- Added reduce-motion (`hz.reduceMotion`: `system`/`on`/`off`) and configurable toast duration (`hz.toastMs`, `0` disables toasts) (`N14`).
- Added video comfort features (`N6`): debounced remembered volume (`F40`) without mid-video `reinit`, playback speed keys (`[`/`]`/`\`, ±0.25 step), loop toggle (`keys.videoLoop` + video-only toolbar button + localized toasts), mouse-wheel volume (`hz.wheelVolume`), and feature-detected Picture-in-Picture (`keys.pip` + toolbar button on Firefox 153+, hidden on 140–152 ESR; active PiP keeps playing after popup hide until `leavepictureinpicture`).
- Added inline `data:` resolve decoding (percent-decode + base64, 8 MiB cap, `F38`) unblocking bundled `[HLS_Player]` and 90+ rules, plus verified local HLS (`.m3u8` + `.ts`) playback via on-demand Video.js before and after `reinit` (`K2`).
- Added album slideshow (`keys.slideshow` default `Shift+S`, interval `hz.slideshowSec`, stops on any key) and ±N neighbouring-item preloading (`hz.preloadAlbum`) (`N7`), plus synchronous gallery grid sizing and late-resolve protection (`F45`).
- Added Sieve URL Tester lite UI (`src/options/sieve-test-ui.js`, `N9`) using `BAIM.lib.sieveTest.match` with matching rule display, regex `to`/`url` output, "Needs page context" indicator for JS rules, and click-to-jump rule opening.
- Completed Options and Onboarding accessibility pass (`N11`): visually-hidden Tab-reachable checkboxes with visible `:focus-visible` outlines, zero unlabeled controls across all tabs, modals, and rule editors, zero positive `tabindex`, semantic action/close buttons, and natural Tab navigation to Save.
- Added Mass Download foundation (`src/mass-download/{keys,filters}.js`, `engine.mjs` strictly gated behind `md.enabled === false` `MD1`), content bridge (`src/content/bridge.js`) with background MD hooks, and localized Mass Download settings tab + standalone page (`src/options/mass-download.{html,css,js}`).

### Strict-CSP Player Frame, Mass Download Features & Release Preparation (W4)

- **Strict-CSP Extension Player Frame (`W4-A` / `S1` / `D15`):** Added `src/player/player.{html,js,css}` and `src/background/player.mjs` with `worker-src 'self' blob:` extension CSP and `player/player.html` in `web_accessible_resources`. Normal pages keep in-page Video.js; pages whose CSP blocks `blob:` workers automatically route HLS/DASH and `[EXT]` Video.js playback to the isolated player frame over single-use-token `runtime.connect` ports (`player-host:`/`player:`), with a same-realm `cloneInto` adapter, forwarded Full Zoom keyboard/wheel input, and a 5 s localized error fallback (`VIDEO_BLOCKED_BY_SITE`, press `O` to open the video's page). Documented v1 frame limitations (extension principal without page `Referer`/cookies; in-frame user activation required for PiP).
- **Mass Download Features (`W4-B` / `MD2`–`MD4`):**
  - `MD2` (`src/mass-download/content-gallery.js`): Gallery Grid (`A`) checkboxes and `Select all` / `Save selected (N)` / `Save all` bar, saving in ascending album order with `isTrusted` input checks (`F43`), native checkbox sync (`F44`/`F46`), chunked saves surviving grid close (`F47`), and guaranteed button re-enable on failure (`MD-16`).
  - `MD3` (`src/mass-download/content-scan.js`): Top-frame bridge-only media scanner triggered via context menu or unbound modifier hotkey (`keys.downloadAll`, rejects `Ctrl+Q`), supporting `visible`, `current`, and `all` album modes, size/extension/keyword filters, shared-thumbnail deduplication (`F49`), HTML rejection, per-host circuit breaker, download breather, and shadow-DOM status banner.
  - `MD4` (`src/options/mass-download-progress.{html,css,js}`): Incremental-DOM progress page with live counters, status filters, per-row and batch Cancel/Retry, Clear, log export, theme sync, zero idle polling, and zero remote media requests while idle (`F48`).
- **Release Preparation (`W4-C`):** Configured `npm run build` (`--ignore-files background/sieve-remote.mjs --filename baim-{version}.xpi`, `U2`) and `npm run build:dev`, verified the self-contained XPI excludes `background/sieve-remote.mjs` and hides all remote sieve UI, finalized bilingual (`en` & `pl`) AMO store texts, permission rationale, screenshot list, and 588-key `en`/`pl` localization parity (`T-U9`, `T-U12`).
