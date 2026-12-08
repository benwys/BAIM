# v2 inputs: research items and their disposition

Sources: the five `[v2-research]` board reports on `main` 31c0326 (2026-12-07): #503 test, #504 engine (core),
#505 features (feat), #506 ui, #507 sieve and Mass Download (lib). Each item gets a short ID here (`T`, `E`, `FT`,
`UI`, `L`, plus `N` for "do not do" items). Measurements and file:line evidence are in the reports. Where a report says
"not verified", the planned acceptance starts with a verification step.

The plan is in [ROADMAP-v2.md](../ROADMAP-v2.md), and the v2 IDs are in [SPEC.md](../SPEC.md) §12.

Dispositions:
- **Planned**: has a v2 ID and a work package.
- **Deferred**: after v2, with the reason.
- **Rejected**: will not be done, with the reason.
- **Decision**: depends on a user decision (SPEC §11, U5+). The default is applied in the plan.

Ordering rule (coordinator, #509): correctness and security defects come first (V2-W1), then robustness, tests and
release readiness (V2-W2), then features (V2-W3), then the listed AMO release (V2-W4).

## Test (#503)

| ID | Item | Disposition | v2 ID / WP | Reason |
|---|---|---|---|---|
| T1 | Split `tests/e2e/run.mjs` (3,081 lines) per area, predicate waits instead of `delay()`, `--suite=` | Planned | Q1, V2-W2-F | Every later wave adds E2E rows; the monolith is the main source of slow, cascading failures |
| T2 | Unit tests for `src/background/*.mjs` with a fake `browser`; `main.mjs` ↔ `msg` routing parity | Planned | Q2 (T-U15, T-U16), V2-W1-E | The W1 fixes (B1–B4, B11) change background code that has no direct unit tests today |
| T3 | Private-window and container isolation E2E (D38, §6.4) | Planned | Q4, V2-W1-E | Needed to accept B1. Headless container creation over BiDi is not verified, so the WP starts with a probe |
| T4 | `npm run test:release`: XPI contents, XPI lint, E2E on the unpacked XPI, C1 upgrade | Planned | Q3, V2-W1-E | The release track (R1) needs it before the next unlisted release |
| T5 | S1 frame E2E: full-zoom key and wheel relay, `O` after the 5 s error, `hz.delay` race (F50) | Planned | Q5, V2-W1-E | Covers S1 §3.2 item 4 and §3.4, which have no automated test |
| T6 | MD3 `current`/`all` modes, `keys.downloadAll`, `alterDownload` and its cap | Planned | Q6, V2-W2-F | MD rows only test `visible`, and the download fallback cap is untested |
| T7 | Firefox 140 ESR automated gate: Marionette fallback for chrome scope, VP8/VP9 S1 fixture | Planned | Q7, V2-W2-F | ESR is the minimum version; four rows are skipped on it today |
| T8 | Offline golden-fixture regression tests for 10–15 top bundled rules | Planned | Q8, V2-W2-F | Rule breakage is the most likely user-visible regression; fixtures stay offline (see TN1) |
| T9 | All-14-locale hygiene, ESLint (`no-undef`, `no-unused-vars`), N13 hard-coded-English grep; `schema.validate` accepts reserved combos | Planned | Q9 (V2-W2-F); the schema bug is B5 (V2-W1-A) | The reserved-key bug is a correctness defect, so it goes in W1. The lint tooling goes in W2 |
| T10 | GitHub Actions CI, coverage, browser-restart E2E (F17) | Planned | Q10, V2-W2-F | CI only for the repository's own gates. No live sites (TN1) |
| T11 | DOM-leak and first-`hello` latency guard | Planned | Q11 and PF2, V2-W2 | SPEC §10 sets a 150 ms budget that nothing measures |
| TN1 | Do not hit live sites in automated tests | Accepted | §12 rules | Determinism; live sites stay in `docs/MANUAL-TEST.md` |
| TN2 | Do not run parallel Firefox instances by default | Accepted | §12 rules | RAM cap and shared clipboard |
| TN3 | Do not replace puppeteer-core/BiDi | Accepted | — | Works, one dev dependency, Firefox-only product |

## Engine (#504)

| ID | Item | Disposition | v2 ID / WP | Reason |
|---|---|---|---|---|
| E1 | Unmodified vendored libraries with recorded provenance (`videojs_mod.js` is a modified Video.js 8.23.9) | Planned | R2: spike S3 (V2-W2-P), implementation (V2-W3-P) | Mozilla policy requires unmodified third-party libraries for listed and self-distributed builds. It blocks the listed release (R4) |
| E2 | Opening media keeps the browsing context (container popup opened in `firefox-default`) | Planned | B1, V2-W1-A | Breaks container account separation. Private-window behaviour is not verified, so acceptance covers it |
| E3 | Trusted input for side-effecting actions; narrower sender write scopes for preference commands | Planned | B2, V2-W1-A | Page-originated events must not save, open, change settings or copy. Found by inspection, so acceptance proves it |
| E4 | Bind resolve and rule code to the installed sieve generation; rule names in diagnostics | Planned | B3, V2-W1-A | Post-M1 review issues 6 and 7, still open. Can resolve the wrong rule after a save or Undo |
| E5 | Small preference saves stay small (3 MB read per edit, 13.9 ms vs 3.2 ms) | Planned | B4, V2-W1-A | Post-M1 review issue 8. Grows with the backup envelope |
| E6 | Bound and dedupe the preload-all queue under DOM churn | Planned | B6, V2-W1-A | 2,000 candidates queue 4,000 references. The setting is opt-in, but the queue is unbounded |
| E7 | Measure startup (36 scripts, 356 KB per frame, 170 KB sieve per `hello`); fewer full rebuilds on preference changes | Planned | PF2, V2-W2-A | Measure first, then optimize. Firefox CPU and heap impact is not verified |
| E8 | Byte, pixel and time budgets for copy image and the video-frame seek | Planned | B7, V2-W1-B | Unbounded buffering and seek waits. The download fallback already has a cap |
| EN1 | No MV3 or Chromium port | Accepted | — | SPEC §1.2 evidence still holds |
| EN2 | No remote executable sieve feeds in signed builds; no relaxed page CSP | Accepted | — | Mozilla policy §4.2/§4.4 (SPEC §6.7) |
| EN3 | No wholesale `PVI` or sieve runtime rewrite | Accepted | — | The SPEC §2.5 compatibility contract and T-U5 protect bundled and user rules |

## Features (#505)

| ID | Item | Disposition | v2 ID / WP | Reason |
|---|---|---|---|---|
| FT1 | S1 frame parity: copy image (`I`) fails in the frame; quality selector, original audio track, control-bar options missing | Planned | B10 (copy, V2-W1-P) and N16 (parity, V2-W3-P) | The copy failure is a defect. Parity is a feature |
| FT2 | Toolbar: stale tooltip letters, custom layouts drop BAIM buttons, `B` missing from the default; visual configurator | Planned | B8 (V2-W1-B/D) and N17 (V2-W3) | Silent loss of buttons is a defect. The picker is a feature |
| FT3 | Speed HUD, `hz.videoRate` has no writer or control, dead ±0.05 actions, white audio poster in dark theme | Planned | B9 (dead actions, V2-W1-A), N15 (V2-W3-P) | Dead code first, then the feature |
| FT4 | Per-site profiles | Decision | U7 (default: deferred) | The UI report argues against them (UIN3). Override layering costs UI and tests; grants cover on/off |
| FT5 | Save: WebP/AVIF conversion, `{caption}`/`{total}` tokens, MIME sniff skipped in private/container tabs (P8), already-downloaded badge | Planned except the badge | N21, V2-W3-B | The badge needs a downloads lookup on every hover: deferred (privacy and cost) |
| FT6 | Save HLS/DASH as playable video | Decision | U9 (default: deferred, spike after v2) | L effort, high risk (segments, remux, DRM, memory). Same as L14 |
| FT7 | Full-zoom placement near the cursor; hover-mode `1`–`5` fit keys | Planned | N18, V2-W3-A | Small and requested in issues and reviews |
| FT8 | Hi-Res toggle (`Shift+Tab`): feedback and persistence | Planned | N19, V2-W3-B | Small |
| FT9 | Selectable captions in full zoom; inline size/type badge; long captions clip or cover the image | Planned | N20, V2-W3-A/B | Small. Long captions get a bounded, scrollable box instead of covering the image |
| FT10 | Album thumbnail filmstrip | Planned | N22, V2-W3-B | Deferred in v1 only for capacity |
| FT11 | Opt-in local preview history | Deferred | — | Privacy-sensitive new storage (deferred in v1 too); P7 covers browser history |
| FT12 | RMB long-press opt-out, opt-in drag-to-save, configurable frame step | Planned | N23, V2-W3-A/B | Fixes conflicts with mouse-gesture add-ons |
| FT13 | Opt-in generic album detection | Deferred | — | High false-positive risk and speculative fetches (MD-07/MD-08). Needs its own design first |
| FTN1 | Do not make `downloads` optional | Accepted | — | `Ctrl+S` on a fresh install must work (K6) |
| FTN2 | No verbatim port of the MD generic hover album, and nothing on by default | Accepted | — | See FT13 |
| FTN3 | No Android, Chrome or per-site proxy | Accepted | — | Out of the product's scope |

## UI (#506)

| ID | Item | Disposition | v2 ID / WP | Reason |
|---|---|---|---|---|
| UI1 | Shortcut capture: `Escape` cannot be bound, no per-key clear/reset, dead `keys.hz_open` | Planned (capture, resets); Rejected (`hz_open`) | B12, V2-W1-D | Defect: the default `hz_reset` cannot be restored. `keys.hz_open` is not dead: `[EXT]` reads it (SPEC §2.5), and Options writes `""` on purpose (`options.js` "to avoid conflicts with EXTENSION") |
| UI2 | No unsaved-changes guard; search misses advanced rows and has no empty state; grants not validated before save | Planned | B12, V2-W1-D | Silent loss of edits and invalid grants (D16) |
| UI3 | Sieve editor: filter chips, inline validation, keyboard reorder; non-CSS style pickers | Planned except the style pickers | N27, V2-W3-C | Style pickers are deferred: `hz.css` covers them, and SPEC §8 keeps the CSS API |
| UI4 | Options: no breakpoints, no reduced-motion or forced-colors rules; large global files | Planned (CSS); modularity only where touched | N25, V2-W2-C | No framework rewrite (UIN2) |
| UI5 | Accessibility: headings, tablist, modal focus traps, contrast 4.29:1 and 4.36:1; popup toast and gallery ARIA; no `aria-expanded` on sieve editor rows | Planned | N24, V2-W2-C (options) and V2-W2-B (popup) | WCAG AA. Popup files belong to Feat. Sieve rows toggle `.opened` (`SieveUI.js:733`) with no state for assistive tech |
| UI6 | Onboarding: `hz.deactivate`, import from a fork export, reopen link | Planned | N26, V2-W2-C | Small; settings import already exists |
| UI7 | i18n: 12 locales at 40.3 %, static `lang`, no `dir`, 12 dead keys, `locales.json` mismatch; old Imagus credit for `en` in `locales.json` | Planned (tooling, `en` credit); translations deferred | N28, V2-W2-C | Human translations come in as contributions. No machine fill (UIN1). The `en` entry credits the Imagus author for strings BAIM has since rewritten; other locales keep their translators |
| UI8 | Release blockers: licence, stale `r/imagus` link, `homepage_url`, icons, release-unused `alarms`, reviewer notes, screenshots | Planned | B14 (link, V2-W1-D), licence (U5, V2-W1-D), R3 (V2-W2-A), R4 (V2-W4) | Required for the listed AMO release |
| UIN1 | No machine translations or English copies | Accepted | — | Hides untranslated text |
| UIN2 | No framework or bundler for Options | Accepted | — | Zero-build reviewable source; SPEC §8 contracts |
| UIN3 | No port of the mod's static themes; no full per-site profile UI yet | Accepted | U7 | CSS variables already cover themes |

## Sieve and Mass Download (#507)

| ID | Item | Disposition | v2 ID / WP | Reason |
|---|---|---|---|---|
| L1 | Sieve index: 420/674 rules (62.3 %) in the catch-all bucket | Planned | PF1, V2-W2-E | Linear work on every hover. T-U7 guards equivalence |
| L2 | Optional `webRequest` header adapter for 34 SMH-dependent rules | Planned (marker part); Deferred (host part) | S4 GO (`docs/spikes/S4-header-adapter.md`), N29 (V2-W3-A/C/D) | 34 = 12 marker rules + 22 host rules. N29 covers the 11 marker rules (10 XHR, 1 `fetch()`; `POST` allowed for `#instagram_header`); the 22 host rules and the `mp4upload` media marker would change requests the page makes, so they stay with SMH. Permission model per U6: optional, requested when the user turns the adapter on |
| L3 | Sieve licence (U3), upstream bump/diff tool, signed C3 feed | Planned (bump tool); Settled (licence: U3, 2026-12-08, open source); Deferred (signing) | N30 (V2-W2-E), U3 | Signing only matters for C3, which release builds leave out (U2) |
| L4 | Site gaps (LinkedIn, Mastodon, Misskey, Substack, Telegram, Catbox), unanchored ShutterStock; opt-in full-profile pack | Planned | N30, V2-W2-E; pack: U10 (decided 2026-12-08), R1 release step | The pack is published on the update site for C2 import, never inside the XPI |
| L5 | N9 tester runs JS rules | Deferred | — | Needs an isolated execution context outside the options CSP; medium risk, low frequency |
| L6 | C1 skipped after a newer C2 import; 3–4 sieve copies in storage; one-level Undo | Planned (date gate, compaction); Deferred (multi-step Undo) | B11 (V2-W1-C), N31 (V2-W2-E) | Skipped hygiene patches are a defect. Multi-step Undo is a feature with storage cost |
| L7 | Sync XHR in a `to` rule (`[Google_Images]`) | Deferred | — | One rule; `to` must stay synchronous (SPEC §6) |
| L8 | MD filename templates, `{index:03}`, `saveRules`, conflict mode | Planned | MD5, V2-W3-D | High value for S effort |
| L9 | MD lazy-album second hop, `albumMode` pre-filter, `sameGallery` on rewritten URLs | Planned | MD7, V2-W3-D | Wasted fetches and wrong grouping |
| L10 | MD3 serial scan, CSS backgrounds, pre-download picker | Planned | MD7, V2-W3-D | 30–60 s scans on large pages |
| L11 | MD4 pause/resume, cross-session dedup; English `aria-label`s | Planned | MD6 (V2-W3-D); labels: B13 (V2-W1-C) | The labels are a localization defect |
| L12 | MD 403/WAF fallback through a page-context Blob | Planned | MD8, V2-W3-D | Same pattern and cap as the single-download fallback |
| L13 | ZIP export for bulk saves | Deferred | — | Memory limits for large files; the download shelf is a cosmetic problem |
| L14 | MD HLS/DASH saving | Decision | U9 (default: deferred) | Same as FT6 |
| LN1 | No C3 remote JS fetcher in signed builds | Accepted | — | SPEC §6.7, U2 |
| LN2 | No MD generic HTML scraper, no `[MediaGrabber]` | Accepted | — | False positives, ReDoS |
| LN3 | No MV3 service-worker forensics, no native `ffmpeg` host | Accepted | — | Not relevant to persistent MV2; breaks zero-setup install |

## Conflicts resolved

- **Per-site profiles** (FT4 for, UIN3 against): deferred by default (U7). V2 ships the cheaper wins (N18, N19, N23).
- **`webRequest` header adapter** (L2 for; SPEC §7.3 and the v1 note in `sieve.md` against): spike first. The spike
  has to show a declarative header mapping that applies only to bundled rules marked as needing headers. U6 (decided
  2026-12-08) fixes the permission model: optional, off by default, requested when the user turns the adapter on.
- **Vendored Video.js**: E1 (provenance) and FT1/N16 (more player features) touch the same code. The spike S3 comes
  first, so the new player features are built on the unmodified library.
