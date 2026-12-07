# BAIM Roadmap

> v1 is complete. The v2 plan is in [ROADMAP-v2.md](ROADMAP-v2.md) (SPEC §11 U5–U11, SPEC §12).

The design and the feature IDs (K, P, M, D, N, T-U) are in [SPEC.md](SPEC.md). Each work package (WP) lists its owner role,
`owns` globs, dependencies, acceptance criteria and gates. Packages in the same wave have **disjoint** `owns` globs.
Staffing: **Core** = Codex Sol (engine and refactor), **UI** = Gemini A (options, themes, i18n), **Feat** = Gemini B
(popup features), **Lib** = Gemini C (pure libraries, sieve update, Mass Download), **Test** = test author. An Opus verifier reviews every batch.

## Rules for every package

- Gates, run from the repository root:
  `npm run -s check && npm run -s lint && npm run -s test:unit && npm run -s test:e2e`. Lint must report 0 errors, and
  its warnings must stay within the SPEC §9 allow-list.
- No silent failures. Every `catch` either rethrows, replies `{error}`, or logs with a `[BAIM <area>]` prefix and shows a localized toast for user actions.
- **Hot files have a single owner per wave.** `src/_locales/**`, `src/options/options.{html,css,js}` and (from W1 on)
  `src/data/defaults.json` belong to the UI package. Feature packages **request** new message keys, settings and controls
  in their `[done]` post (`i18n-request: KEY = "en text"`). The UI package adds them in the same wave. T-U12 (every key referenced in `src/**` exists in `en` and `pl`) closes the gap, and a wave cannot close while it fails.
- Settings names and defaults come from SPEC §5. Read them with `cfg.hz.<key>`. Migrations guarantee that every key exists.
- Commits: subject line only, 5–12 English words. Mechanical moves and behavior changes go in separate commits.
- Tests: the Test package writes tests from SPEC acceptance rows and does not read the implementation. Feature packages may add
  fixtures only through the Test package (file requests on the board).

## M1 — Rebranded modular BAIM on MV2 (exit: all gates green, fresh install works with no permission prompt beyond install)

| WP | Owner | Owns | Depends on | Content |
|---|---|---|---|---|
| **M1-A Platform and split** | Core | `src/manifest.json`, `src/background/**`, `src/content/**`, `src/common/*.js`, `src/data/defaults.json` | — (start immediately) | (1) MV2 manifest from SPEC §1.5 in its **staged** form (existing icons, literal name `BAIM`, existing message keys; SPEC §1.5 "M1 staging"), so `npm run -s check` stays green without M1-B/C/D. Delete `userScripts`, `Port`/`userScriptPorts`, `configureWorld`, `loadScripts`, `get_status`, `resolve_cache`. (2) Background into `background.html` + `main.mjs` modules (§2.4) with the `ready` gate, top-level listeners and the `store` mutex. (3) **Mechanical** split of `content.js` into the §2.3 file list (one commit per file group, e2e after each). (4) Content messaging over `runtime.sendMessage` and `tabs.sendMessage`. (5) Video.js through `inject_videojs`. (6) `content/sieve/compat.js` with the sieve globals and the call-through-the-object rule (SPEC §2.5). (7) The M1 fixes from SPEC §7.4 that do not need `src/shared/**`, including F2. (8) `bridge.js` skeleton. Until M1-F, storage keeps Reborn's version-0 format (JSON strings), so the harness seed keeps loading. **Interim contract:** until W1-C ends, the background also accepts the options-page commands `cfg_get`, `savePrefs`, `cfg_del`, `update_sieve`, `getLocaleList` and `deinit_tabs`, and `common/app.js` keeps `Port.send(msg) → Promise` for the options page |
| **M1-B Shared libraries** | Lib | `src/shared/**` | — | `ns.js`, `url.js`, `grants.js`, `filename.js`, `shortcuts.js` (`fromEvent`, `matches`, `isReserved`; conflicts in W2), `settings-schema.js` (`defaults`, `migrate` with migration 1, `validate`), `messages.js`, exactly per SPEC §3. Classic IIFE scripts, no `browser.*`, no DOM |
| **M1-C Brand, options, i18n** | UI | `src/options/options.{html,css,js}`, `src/options/SieveUI.js`, `src/_locales/**`, `src/data/locales.json` | — | Rename to BAIM (`APP_NAME`, `ACTION_TITLE`, `$APP_NAME$` placeholder fixes `D37`). Remove the userScripts banner and polling. `D02`: abort the save when `SieveUI.prepareRules()` returns null and show the error. `D33`. F3 options half: guard `grants`/`grantUrls` with `Array.isArray` so the first run never throws. Localize every hard-coded string in options. `pl` complete, U+200B removed. Links point to the BAIM repository instead of r/Imagus. Keep the `#hz_capWH`, `#save_button` and `.alert` contracts |
| **M1-D Onboarding and icons** | Feat | `src/options/onboarding.{html,js,css}`, `src/common/img/**` | — | Minimal N1: page opened by the background on `onInstalled` (reason `install` only; M1-A adds the call). It covers activation, 5 shortcuts, the sieve-update consent checkbox writing `tls.sieveConsent`, and a link to the options page. New BAIM icons at 18, 48, 96 and 128 px (original artwork, not the Imagus logo) |
| **M1-F Integration** | Core | same as M1-A | M1-A, M1-B, M1-C, M1-D | Wire `src/shared/**` into the content script list, `background.html` and the options page. Turn on migration 1 and `schemaVersion: 1`. Switch the manifest to the final SPEC §1.5 values (`__MSG_APP_NAME__`, `__MSG_ACTION_TITLE__`, icons 48 and 96). Open onboarding on `onInstalled` (reason `install`). Apply the M1 fixes that use shared libraries (`D11`, `D12`, `D16`, `D19`, `D20`). F3 background half: `prefs_get` always returns arrays for `grants` and `grantUrls`. Accept: the whole M1 acceptance list below |
| **M1-E Tests for M1** | Test | `tests/**`, `package.json` | SPEC only; runs against M1-A..D as they land | `tests/unit/helpers/load-shared.mjs` (vm loader). T-U1, T-U2, T-U3, T-U4 (M1 subset), T-U5 (sieve contract, SPEC §2.5 item 6), T-U6, T-U9, T-U11, T-U12, T-U13 (lint allow-list, SPEC §9). E2E: harness reads MV2 (no userScripts seeding); fresh-install profile with **no seeded storage and the default IndexedDB backend** (SPEC §9, F3); onboarding opens exactly once; `D02`; `D04` (second hover on a `skip_resolve`-style fixture rule); `D11`; K3 gallery pick persists (F2); K7 toggle; sieve-global fixture rules (SPEC §2.5 item 6); the console error check on all pages |

Acceptance for M1 as a whole:
1. Installing `src/` into a fresh Firefox 161 profile asks for no optional permission. Hover works on the first page load, and onboarding opens once.
2. Every existing harness scenario plus the M1-E scenarios pass. `npm run -s lint` reports 0 errors, and its warnings stay within the SPEC §9 allow-list.
3. `grep -R "userScripts\|onUserScript\|userScriptPorts" src/` finds nothing. The manifest is `manifest_version: 2`, and `strict_min_version` is `140.0`.
4. `content.js` and `service.js` no longer exist. No content file is longer than 900 lines.
5. A version-0 storage dump (the harness seed) loads, and storage then holds `schemaVersion: 1` with structured values.

## W1 — Hardening, performance, themes, import/export

| WP | Owner | Owns | Depends | Content and acceptance |
|---|---|---|---|---|
| W1-A Core performance and fixes | Core | `src/content/core/**`, `src/content/sieve/**`, `src/content/input/**`, `src/content/util/dom.js`, `src/content/util/geometry.js`, `src/content/{main,frames,preload,bridge}.js`, `src/background/**`, `src/shared/sieve-index.js`, `src/manifest.json` | M1 | N12 (index, rAF, cursor, LRU, observers), `D23`, `D24`, `D34`, `D35`, `D38`, resolve fetch policy §6.4. Accept: N12 and K9 rows, T-U7 |
| W1-B Popup fixes and first ports | Feat | `src/content/popup/**`, `src/content/media/**`, `src/content/actions/**`, `src/content/util/clipboard.js`, `src/content/styles.css` | M1 | P1, P2, P10, `D26`, `D27`, `D28`, `D29`, `D30` (copy image through a content-script fetch), K5. Accept: those rows |
| W1-C Options: themes, import/export | UI | `src/options/**` (except `onboarding.*`), `src/_locales/**`, `src/data/defaults.json`, `src/data/locales.json` | M1 | N10, N2 (in the options page with `BAIM.lib.schema` and `prefs_patch {replace}`), `D32`, `D36`, N13 review, controls for P1, P2 and P10, and removal of the interim legacy commands (coordinate with W1-A: W1-A removes the aliases after W1-C lands) |
| W1-D Libraries for W2 | Lib | `src/shared/{sieve-merge,sieve-validate,settings-schema,sieve-test}.js` | M1-B | `sieveMerge` exactly per SPEC §6.8 (T-U8), `sieveValidate` stages 2–7 per SPEC §6.9 with injected `parse` (T-U14), schema: `sieveBackup`/`sieveMeta`/`sieveUpdate.conflicts` known keys (SPEC §5), `importFile` for Reborn and mod exports, tester core `sieveTest.match(sieve, url)` (regex rules only). New files are loaded by the background in W2-D and by options in W2-C |
| W1-E Tests | Test | `tests/**`, `package.json`, `docs/MANUAL-TEST.md`* | — | E2E rows for W1, fixtures (CSS background, iframes, strict CSP, cross-origin image without CORS), T-U7, T-U8, T-U14 (validator part), T-U5 stale-exception check (SPEC §2.5 item 6). *Granted: from W1 on, `docs/MANUAL-TEST.md` belongs to the Test package (the architect no longer edits it) |

## W2 — Control: shortcuts, toolbar, filenames, sieve updates

| WP | Owner | Owns | Depends | Content and acceptance |
|---|---|---|---|---|
| W2-A Action registry and shortcuts engine | Core | as W1-A **except** `src/background/downloads.mjs` and `src/background/sieve.mjs`, plus `src/shared/{shortcuts,messages,url,grants,ns}.js`, `src/content/async_request.js` | W1-A | `BAIM.actions.register(name, handler)`. `keyboard.js` maps `cfg.keys` to actions. Every action is rebindable (N3 engine). P4, P5, P6, P11, `D31` (T-U10). From `docs/reviews/post-M1-architecture.md`: remove the interim legacy commands (issue 2), complete `msg` (issue 5), `sieveRev` (issue 7), sieve backup of an unreadable v0 sieve (issue 1), store snapshot (issue 8), and issues 6 (content logs), 10 and 11 |
| W2-B Toolbar and filenames | Feat | `src/content/popup/**`, `src/content/actions/**`, `src/background/downloads.mjs`, `src/content/styles.css`, `src/shared/filename.js` | W1-B, W2-A registry API (agreed at wave start: `register`, `run`, `list`) | N4 (toolbar buttons call registry actions), N5 (`expand`, `saveRules`, `cookieStoreId`, Referer header, `incognito`), review issues 3 (download fallback size cap) and 12. Accept: N4 and N5 rows |
| W2-C Options: shortcuts, sieve update, onboarding | UI | as W1-C, plus `src/options/onboarding.*` and `src/common/app.js` (remove `readCfg`, `shortcut`, `Port`) | W1-C, W1-D | Shortcut capture UI with conflict and reserved warnings (N3 UI). Sieve preview UI (N8): change list, per-conflict Keep mine / Take incoming with a side-by-side view, validation list, SHA-256, Undo, file import (C2), conflict banner; remote controls and consent warning hidden on `remote_disabled` (SPEC §6.7). Full onboarding (N1). Save-rules editor (N5 UI). P9 |
| W2-D Sieve update backend and bundled build | Lib | `src/background/sieve.mjs`, `src/background/sieve-remote.mjs`, `src/shared/sieve-{merge,validate,test}.js`, `src/shared/settings-schema.js`, `scripts/build-sieve.mjs`, `sieve/**`, `src/data/sieve.json`, `src/data/sieve-meta.json` | W1-D, W1-A | `sieve_check`, `sieve_preview`, `sieve_apply`, `sieve_undo` (SPEC §4); C1 merge on `onInstalled` `update`, C2, C3 in `sieve-remote.mjs` only (SPEC §6.7); validation before every write (§6.9); `compileSieve` skips the date sentinel. Reproducible build (§6.10) from a pinned upstream snapshot with the hygiene patches, then regenerate `src/data/sieve.json` in a **separate commit**. Checks only notify. `D14` (`D21` is already fixed in M1 by the `ready` gate; keep its regression test green). Accept: N8 row, T-U8, T-U14, the build run twice gives the same `sha256`, and a check with consent=false makes no network request (e2e via the fixture server log). i18n-request the consent warning and preview strings. `sieve.mjs` exports `onAddonUpdate()`; W2-A adds its call to the top-level `onInstalled` listener in `main.mjs` (agreed at wave start) |
| W2-E Tests | Test | `tests/**`, `package.json` | — | W2 rows, T-U4 full, T-U10, T-U14 bundled-sieve gate, N8 e2e (fixture sieve for import, fixture feed for C3), `npm run build:sieve` script → `node scripts/build-sieve.mjs` |

## W3 — Media and comfort; Mass Download foundation

| WP | Owner | Owns | Depends | Content and acceptance |
|---|---|---|---|---|
| W3-A Gallery, slideshow, preload | Core | `src/content/popup/gallery.js`, `src/content/preload.js`, plus W2-A globs except `src/shared/shortcuts.js` | W2-A | N7, MD hook in `main.mjs`: dynamic `import("../mass-download/engine.mjs")` only when `md.enabled`, and `bridge.js` complete (SPEC §2.3) |
| W3-B Video and motion | Feat | `src/content/media/**`, `src/content/popup/{toast,show,zoom,toolbar}.js`, `src/content/styles.css` | W2-B | N6 (including the feature-detected Picture-in-Picture toolbar button), N14, K2 HLS fixture row |
| W3-C Options: tester, accessibility, Mass Download tab | UI | as W2-C, plus `src/options/mass-download.*` | W2-C | N9 UI, N11, Mass Download settings tab (`md.*` controls, localized) |
| W3-D Mass Download foundation | Lib | `src/mass-download/**` | W3-A bridge (API frozen in SPEC, so work can start against a stub) | MD1 gate, `filters.js` and `keys.js` (pure, unit-tested), `engine.mjs` queue with concurrency, delay, Referer, `cookieStoreId` and circuit breaker |
| W3-E Tests | Test | `tests/**`, `package.json` | — | W3 rows; HLS and Mass Download fixtures |

## W4 — Mass Download features, video isolation, release

| WP | Owner | Owns | Depends | Content and acceptance |
|---|---|---|---|---|
| W4-A Spike S1: Video.js in an extension-origin iframe for strict-CSP pages (`D15`) | **Player** (`@player`, Codex A; reassigned from Core by the coordinator, 2026-12-07) | `src/player/**`, `src/background/player.mjs`, plus a **temporary grant** of `src/manifest.json` (CSP, `web_accessible_resources`) and `src/background/main.mjs` (port relay hook) for the duration of W4-A. Changes in `src/content/media/**` go through Feat (owner) on request | W3 | Implements the decision in `docs/spikes/S1-video-iframe.md` (written; the architect keeps the document): player frame used only when the per-document worker probe fails, manifest `worker-src 'self' blob:`, a `cloneInto` identity adapter in the frame (spike §2 finding 4), port pairing through the background, localized error within 5 s on every HLS/DASH path. Accept: §4 of the spike document |
| W4-B Mass Download features | Lib | `src/mass-download/**`, `src/options/mass-download-progress.*` | W3-D | MD2, MD3, MD4 |
| W4-C Release preparation | UI | `src/options/**` except `src/options/mass-download-progress.*`, `src/_locales/**`, `README.md`* | W1–W3 | Store texts (en, pl), screenshots list, changelog. `web-ext build` artifact per U2 (default: `--ignore-files background/sieve-remote.mjs`; check the XPI has no remote fetcher). *Granted by the coordinator |
| W4-D Tests and manual pass | Test | `tests/**`, `docs/MANUAL-TEST.md` | — | MD2–MD4 rows. A full manual checklist run on Firefox 161 and 140 ESR |

## Dependency graph

```
M1-A ──┐
M1-B ──┼──> M1-F (integration) ──> M1 exit
M1-C ──┤
M1-D ──┘
M1-E (continuous, follows the M1 packages as they land)

M1 exit ──> W1-A ──> W2-A ──> W3-A ──> W4-A
        ──> W1-B ──> W2-B ──> W3-B
        ──> W1-C ──> W2-C ──> W3-C ──> W4-C
        ──> W1-D ──> W2-D ──> W3-D ──> W4-B
```

Waves close when all their packages pass the gates. A package may start before its wave opens if its globs do not overlap those of any running package.

## Out of scope for v1 (revisit after W4)

Per-site profiles, a local history of previewed media, the thumbnail strip, generic gallery detection, HLS/DASH saving,
Firefox for Android, and Chrome. (Picture-in-Picture is in scope: N6 in W3-B, feature-detected, Firefox 153+.)
