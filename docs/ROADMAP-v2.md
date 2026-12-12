# BAIM v2 Roadmap (approved 2026-12-08)

v1 is complete (`main` 31c0326, `docs/STATUS.md`). This plan turns the five v2 research reports into four waves. Every
research item is planned, deferred or rejected in [research/v2-inputs.md](research/v2-inputs.md). The IDs (B, PF, Q, N,
MD, R) and their acceptance rows are in [SPEC.md](SPEC.md) §12, and the user decisions are in SPEC §11. The user
approved the plan on 2026-12-08 and decided U1, U3, U5, U6, U8 and U10 (SPEC §11, permission review §11.1). V2-W1 is in
progress.

Order (coordinator, #509): **correctness and security first** (V2-W1), then robustness, tests and release readiness
(V2-W2), then features (V2-W3), then the listed release (V2-W4).

## Rules for every v2 package

- The v1 rules still apply (ROADMAP "Rules for every package"): the four gates, no silent failures, hot files with one
  owner per wave, `i18n-request` lines, commits of 5–12 words, mechanical moves separate from behaviour changes.
- From V2-W2 on, the gates also include the Q9 static checks and, once Q3 exists, `npm run -s test:release`.
- A package updates the SPEC sections it changes in the same wave, by request to the architect. For example, B2 extends
  §2.4 and B3 extends §4.
- No live sites in automated tests. At most one Firefox instance per worker, two in total.
- **Player** packages are approved by the user (2026-12-08), and Player runs them. If Player is unavailable in a wave,
  **Feat takes the Player package and the Player group in the same wave, after finishing its own package**, so wave
  exits stay unchanged and reachable. Feat's and Player's groups are disjoint from all others,
  so the union stays disjoint. If Feat cannot finish both, the coordinator may move named Player items to the next wave
  only with the user's consent, and records them in the wave exit.
- **Cross-group edits** go through an explicit request to the owning group in the same wave, as in v1. The known ones
  are listed under "Cross-group requests" below.

## Ownership groups (disjoint)

| Group | Globs |
|---|---|
| **Core** | `src/background/**` except `downloads.mjs`, `sieve.mjs`, `sieve-remote.mjs`, `player.mjs`; `src/content/core/**`, `src/content/sieve/**`, `src/content/input/**`, `src/content/{main,frames,preload,bridge,async_request}.js`, `src/content/util/{dom,geometry}.js`; `src/shared/{settings-schema,url,grants,ns,messages,shortcuts}.js`; `src/manifest.json` |
| **Feat** | `src/content/popup/**`, `src/content/actions/**`, `src/content/util/clipboard.js`, `src/content/styles.css`, `src/shared/filename.js`, `src/background/downloads.mjs` |
| **Player** | `src/player/**`, `src/content/media/**`, `src/background/player.mjs`; in V2-W3 also `src/lib/**` (R2 grant: every vendored file and the new `src/lib/PROVENANCE.md`) |
| **Lib** | `src/background/{sieve,sieve-remote}.mjs`, `src/shared/{sieve-merge,sieve-validate,sieve-test,sieve-index}.js`, `scripts/build-sieve.mjs`, `scripts/sieve-*.mjs`, `sieve/**`, `src/data/{sieve,sieve-meta,sieve-headers}.json`, `src/mass-download/**`, `src/options/mass-download-progress.*` |
| **UI** | `src/options/**` except `mass-download-progress.*`; `src/_locales/**`, `src/data/{defaults,locales}.json`, `src/common/**`, `README.md`, `CHANGELOG.md`, `LICENSE` |
| **Test** | `tests/**`, `package.json`, `package-lock.json`, `docs/MANUAL-TEST.md`, `.gitignore`, `.github/**`, `eslint.config.*`, `scripts/**` except the Lib scripts |
| **Architect** | `docs/**` except `docs/MANUAL-TEST.md` |

Changes from the v1 end state:
- `src/shared/sieve-index.js` moves to Lib (PF1).
- `src/content/input/{keyboard,wheel}.js` return to Core (B2, B9, N18).
- `src/content/popup/show.js` and `src/content/styles.css` return to Feat.

## Cross-group requests (agreed at wave start)

| Item | Needs | Owner of the file | Wave |
|---|---|---|---|
| B3 | Compiled rules carry `name` in `compileSieve()` (`src/background/sieve.mjs`) | Lib (V2-W1-C) | V2-W1 |
| B8 | Default `hz.toolbarButtons` and migration of the untouched v1 default (`src/shared/settings-schema.js`) | Core (V2-W1-A) | V2-W1 |
| B8, B12, B13 | New or changed strings in `src/_locales/**` | UI (V2-W1-D) | V2-W1 |
| B10, R2, N15, N16 | Mechanical split of `src/content/media/video.js` (897 lines, cap 900 in T-U11): Player splits it, Core adds the new file to the manifest `content_scripts` list (SPEC §2.3 order), Test updates T-U11's expected list | Player, Core, Test | V2-W1 |
| N31 | Reference format applied where `sieveBase` is seeded: fresh install, reset and replace import (`src/background/main.mjs`), migration (`src/shared/settings-schema.js`) | Core (V2-W2-A), format defined by Lib | V2-W2 |
| R3 | Scalable toolbar icon: `src/common/img/icon-18.svg`/`icon.svg` exist; UI checks or adjusts them, and Core references them in the manifest | UI (V2-W2-C), Core (V2-W2-A) | V2-W2 |
| N30, Q9 | `package.json` scripts (`sieve:bump`, lint) and `package-lock.json` (ESLint dev dependency) | Test (V2-W2-F) | V2-W2 |
| U5, U8 | `test:release` (Q3) also checks that the XPI's `common/LICENSE.txt` equals the root `LICENSE`, and that the release manifest's `update_url` is `https://benwys.github.io/BAIM/updates.json` | Test (V2-W1-E) | V2-W1 |
| N28 | `lang`/`dir` on `src/player/player.html` (the Options and MD pages are UI's) | Player (V2-W2-P) | V2-W2 |
| N15, N18, N20, N21, N22, N23, MD5, MD6 (N29 has no key: its switch is the permission, S4 §3.1) | New settings keys with defaults, validation and migration in `src/shared/settings-schema.js` (`hz.*`, `keys.*`, `md.*`; key list fixed at wave start from the SPEC §12.5 rows) | Core (V2-W3-A) | V2-W3 |
| R2 | S3 §4: UI first moves `ace/mode-regex.js` code to `src/options/ace-mode-regex.js` and adds the `jumptomatching` binding in `SieveUI.js`. Then one atomic batch: Player's `src/lib` swap, adapter and worker bridge; Core's `tabs.mjs` injection order and `main.mjs` `get_asset` path; Test's provenance unit test and T-U13 allow-list. Then (F102, S3 §4 step 4) one atomic batch replacing the cdnjs builds `acorn.min.js` and `beautify.min.js` with the npm `acorn.js` (`acorn@8.19.0` `dist/acorn.js`) and `beautify.js` (`js-beautify@2.0.3` `js/lib/beautify.js`): Player's `src/lib` and both `options.html` script tags (acorn and beautify), Core's `background.html`, Lib's `build-sieve.mjs` `acornPath`, and Test's acorn paths in six unit test files. Done: ce5c5a3, ca8ef9b, 3e56fa7 | UI (V2-W3-C), then Player (V2-W3-P) with Core and Test hunks | V2-W3 |
| N29 | `optional_permissions` becomes `["history", "webRequest", "webRequestBlocking"]` (SPEC §11.1): Core changes the manifest (V2-W3-A), and T-U11 and `test:release` accept exactly that set, in the same batch | Core (V2-W3-A), Test (V2-W3-E) | V2-W3 |
| N15, N18, N20, N21, N22, N23, MD5, MD6; N29 | Options controls and strings for those keys; for N29 the permission switch and its explanation (no settings key, S4 §3.1) | UI (V2-W3-C) | V2-W3 |

## V2-W1: Correctness and security (exit: every B item green; release 0.2.0 unlisted)

| WP | Owner | Owns | Depends | Content and acceptance |
|---|---|---|---|---|
| V2-W1-A Context, trust, revision, storage | Core | Core group | — | **B1** (open modes keep `cookieStoreId` and private state), **B2** (trusted input, `prefs_patch` sender scopes), **B3** (`sieveRev`, `stale_sieve`, rule names in logs), **B4** (store snapshot), **B5** (reserved combos rejected), **B6** (bounded preload queue), **B9** (dead speed actions), the default-layout part of **B8**, the manifest entry for the `video.js` split, and `browser_specific_settings.gecko.update_url` = `https://benwys.github.io/BAIM/updates.json` (U8). Accept: the SPEC §12.2 rows for those IDs. Agree the `prefs_patch` allow-list with Feat and Player at wave start, from a grep of the content writers |
| V2-W1-B Media and toolbar defects | Feat | Feat group | — | **B7** (copy-image budgets), **B8** (toolbar letters; `i18n-request` for the tooltip), the clipboard side of **B10** (uses the Player `capture` op). Accept: §12.2 rows |
| V2-W1-C Sieve and MD defects | Lib | Lib group | — | **B11** (bundled hygiene patches after a newer file import), **B13** (MD progress labels; `i18n-request`), and the Lib part of **B3** (`name` on compiled rules). Accept: §12.2 rows |
| V2-W1-D Options defects | UI | UI group | — | **B12** (shortcut capture, resets, unsaved guard, grants validation, search), **B14** (stale link), the tooltip text for **B8**, and the strings requested in this wave. After the architect's decisions post: the **U1** name ("BAIM: Born Again Imagus" in `APP_NAME` `en`/`pl`, `README.md`, `CHANGELOG.md`) and the **U5** licence (`LICENSE`: MIT for BAIM plus credits to the four source projects and the sieve source; the same text as `src/common/LICENSE.txt` for the XPI). Accept: §12.2 rows, SPEC §11 U1 and U5 |
| V2-W1-P Player capture op | Player | Player group | — | First, a mechanical split of `src/content/media/video.js` into two files under the 900-line cap, in its own commit (cross-group request). Then the frame side of **B10**: port op `capture` (S1 §3.2, SPEC §12.2). Accept: B10 row, together with V2-W1-B; T-U11 green |
| V2-W1-E Tests and release check | Test | Test group | SPEC only | **Q2** (T-U15 background suite, T-U16 routing parity), **Q3** (`test:release`, including the C1 upgrade from a 0.1.0 profile), **Q4** (private/container isolation, starting with the BiDi container probe), **Q5** (S1 interaction, F50). Plus the E2E/unit rows for B1–B14, the U5/U8 checks in `test:release` (cross-group table), and `src/.amo-upload-uuid` in `.gitignore` (R1) |
| V2-W1-R Decisions and release procedure | Architect | Architect group | — | Record U1, U3, U5, U6, U8 and U10 in SPEC §11 (with the §11.1 permission review) and in this plan. **R1**: `docs/RELEASE.md` (unlisted steps, `updates.json` and XPI hosting per U8, update test, optional `full` pack per U10). After the wave: release 0.2.0 unlisted (U11) |

## V2-W2: Robustness, performance, tests, accessibility (exit: Q gates in CI; spikes S3 and S4 decided)

| WP | Owner | Owns | Depends | Content and acceptance |
|---|---|---|---|---|
| V2-W2-A Start-up and manifest | Core | Core group | V2-W1-A | **PF2** (baseline first, then lazy per-frame compile and fewer rebuilds), **R3** (release manifest hygiene), the Core part of **N31** (`sieveBase` references in `main.mjs` and migration), and the scratch probe for spike **S4** (header adapter, U6; the architect writes `docs/spikes/S4-header-adapter.md`). Accept: PF2 and R3 rows; S4 recommends go or no-go with evidence |
| V2-W2-B Popup accessibility | Feat | Feat group | V2-W1-B | Popup part of **N24** (toast `role="status"`, keyboard gallery). Accept: those parts of the N24 row |
| V2-W2-C Options quality | UI | UI group | V2-W1-D | Options part of **N24**, plus **N25**, **N26**, **N28**, and the icon part of **R3**. Accept: those rows; SPEC §8 contracts unchanged |
| V2-W2-E Sieve index, upstream tooling, storage | Lib | Lib group | V2-W1-C | **PF1**, **N30** (bump/diff tool, site gaps; the bundled sieve is regenerated in a separate commit), **N31** (storage compaction). Accept: those rows, T-U7 and T-U14 green |
| V2-W2-P Vendor provenance spike | Player | Player group (no `src/lib` changes) | V2-W1-P | `lang`/`dir` on `player.html` for N28 (cross-group request). Spike **S3** for **R2**, covering **every** file in `src/lib/`: hash-compare `ace/*`, `acorn.min.js` and `beautify.min.js` (since R2: npm `acorn.js` and `beautify.js`) with their upstream releases, and diff `videojs_mod.{js,css}` against Video.js 8.23.9. Classify each change (adapter, upstream option, drop) and prototype the adapters in scratch. The architect writes `docs/spikes/S3-vendor-provenance.md` from the result |
| V2-W2-F Test infrastructure | Test | Test group | V2-W1-E | **Q1** (E2E split), **Q6**, **Q7** (ESR gate), the `package.json` scripts for N30 and Q9, **Q8** (golden fixtures; Lib posts the expected media URL per rule, and Test owns the fixture files), **Q9** (static checks), **Q10** (CI, restart row), **Q11**. Accept: those rows; the CI workflow is green on the wave head |

## V2-W3: Features (exit: N and MD rows green; release 0.3.0 unlisted)

| WP | Owner | Owns | Depends | Content and acceptance |
|---|---|---|---|---|
| V2-W3-A Input and placement | Core | Core group | V2-W2-A | **N18**, the input side of **N20** (no drag start on caption text) and **N23** (long-press opt-out, frame step), the V2-W3 settings keys in `settings-schema.js` (cross-group table), and **N29** (S4: GO for marker-scoped headers on rule XHR and `fetch()`; `src/background/headers.mjs`, optional permissions, step 1 checks (originator field, content-script `fetch()` fragment), then the `hello` secret and the `compat.js` XHR/`fetch` wrapper if needed; S4 §3). Accept: those rows |
| V2-W3-B Popup and save features | Feat | Feat group | V2-W2-B | **N17** (popup side), **N19**, **N20** (caption and badge), **N21**, **N22**, **N23** (drag-to-save). Accept: those rows |
| V2-W3-C Options features | UI | UI group | V2-W2-C | **N17** (configurator), **N27**, plus the controls for N15, N18, N20, N21, N22, N23, MD5 and MD6, and the N29 switch with its explanation (S4 §3.1). Accept: those rows |
| V2-W3-D Mass Download v2 and header table | Lib | Lib group | V2-W2-E | **MD5**, **MD6**, **MD7**, **MD8**, and for **N29** `src/data/sieve-headers.json` (one entry per supported marker, each with its SMH source) plus the `build-sieve` marker coverage check (S4 §3.1 item 5). Accept: those rows |
| V2-W3-P Player | Player | Player group plus `src/lib/**` | V2-W2-P | **R2** implementation per [S3](spikes/S3-vendor-provenance.md) §3–§4: unmodified `lib/video.js` and `lib/video-js.css`, `player/videojs-baim-adapter.js` (with the `baimQualitySelector` plugin that N16 builds on), `content/media/videojs-worker-bridge.js`, upstream `ace/keybinding-vscode.js`, and `src/lib/PROVENANCE.md` with URL and SHA-256 for every vendored file (cross-group row R2). Then **N16** and **N15**. Accept: R2, N15, N16 rows; K2, S1 §4 and N6 on 161 and 140 ESR |
| V2-W3-E Tests | Test | Test group | V2-W2-F | E2E and unit rows for V2-W3, including the N29 rows of S4 §3.2 and the T-U11/`test:release` optional-permission set (cross-group table) |

## V2-W4: Release 1.0.0 (exit: listed AMO submission)

| WP | Owner | Owns | Depends | Content and acceptance |
|---|---|---|---|---|
| V2-W4-A Store package | UI | UI group | V2-W3-C | **R4**: store texts (en, pl) with the U1 name, `README.md` and `CHANGELOG.md` for 1.0.0, `LICENSE` credits re-checked (written in V2-W1-D) |
| V2-W4-B Final manifest | Core | Core group | V2-W3-A | Version 1.0.0 **without** `update_url` for the listed package (U11; addons-linter `MANIFEST_UPDATE_URL`); final R3 check |
| V2-W4-C Release verification | Test | Test group | V2-W3-E | Scripted screenshots (R4), `test:release` on the final XPI, full manual pass on 161 and 140 ESR (`docs/MANUAL-TEST.md`) |
| V2-W4-D Sieve refresh | Lib | Lib group | V2-W3-D | Bump to the latest upstream with `sieve:bump` (N30), review the diff, regenerate in a separate commit |
| V2-W4-R Reviewer notes | Architect | Architect group | V2-W3 | `docs/release/AMO-REVIEWER-NOTES.md` (CSP, `DANGEROUS_EVAL`, minified libraries and provenance, sieve model, no remote code); update `docs/STATUS.md` |

## Release track

| Step | When | Channel | Content | Gate |
|---|---|---|---|---|
| 0.1.0 | now (signing started by the user, 2026-12-07) | AMO **unlisted**, self-distributed | v1 | Done in v1. No `update_url`, so these installs update by hand (U8 default) |
| 0.2.0 | after V2-W1 | unlisted, `updates.json` on GitHub Pages | B1–B14, U1 name, U5 `LICENSE`, `update_url` (U8) | V2-W1 exit, `test:release`, R1 procedure |
| 0.3.0 | after V2-W3 | unlisted, `updates.json` | V2-W2 and V2-W3 | V2-W3 exit, R1 |
| 1.0.0 | after V2-W4 | **listed** on AMO; `updates.json` points self-distributed installs to the listed file | everything | R2, R3, R4, manual pass |

U3 and U5 were settled on 2026-12-08, so licences no longer block a listed release. R2 (unmodified vendored libraries)
is still needed for both channels, since Mozilla's policy covers self-distributed signed add-ons too. It is scheduled
before the 1.0.0 submission.

## Dependency graph

```
V2-W1-A ──> V2-W2-A ──> V2-W3-A ──> V2-W4-B
V2-W1-B ──> V2-W2-B ──> V2-W3-B
V2-W1-C ──> V2-W2-E ──> V2-W3-D ──> V2-W4-D
V2-W1-D ──> V2-W2-C ──> V2-W3-C ──> V2-W4-A
V2-W1-P ──> V2-W2-P (S3) ──> V2-W3-P
V2-W1-E ──> V2-W2-F ──> V2-W3-E ──> V2-W4-C
V2-W2-A (S4 probe: GO, marker-scoped) ──> N29 in V2-W3-A/C/D (optional permission per U6)
```

Packages in one wave have disjoint `owns` (the groups above). A wave closes when all its packages pass the gates and its
B/PF/Q/N/MD/R rows are green.

## Deferred or rejected (details in v2-inputs.md)

- **Deferred:**
  - per-site profiles (U7)
  - HLS/DASH saving (U9)
  - local preview history
  - generic album detection
  - ZIP export
  - JS execution in the sieve tester
  - sync XHR in `to`
  - signed C3 feeds
  - multi-step Undo
  - already-downloaded badge
  - non-CSS style pickers
  - human translations (accepted as contributions)
- **Rejected:**
  - MV3 or Chromium port
  - remote executable sieve code in signed builds
  - `PVI` rewrite
  - Options framework or bundler
  - machine translations
  - optional `downloads` permission
  - Android
  - proxy routing
  - verbatim MD generic scraper or `[MediaGrabber]`
  - native `ffmpeg` host
  - live sites or parallel Firefox in automated tests
  - replacing puppeteer-core
