# BAIM status and resume notes

Checkpoint: 2026-12-14, final sign-off of V2-W4 (release 1.0.0 candidate at `c944ee7`). Tasks T49, T50, T51 and T53 of
swarm `sw-20261206-113521-4b07` are accepted (V83–V86, V89–V90); T52 (sieve refresh) is not scheduled. No work is
planned after 1.0.0 for now, and the swarm stops after landing this status update.

The v2 plan is [ROADMAP-v2.md](ROADMAP-v2.md), approved by the user on 2026-12-08 with decisions U1–U11
([SPEC.md](SPEC.md) §11, permission review §11.1). The v2 IDs are in SPEC §12, the release procedure is
[RELEASE.md](RELEASE.md), AMO reviewer notes are in [release/AMO-REVIEWER-NOTES.md](release/AMO-REVIEWER-NOTES.md),
and research dispositions are in [research/v2-inputs.md](research/v2-inputs.md).

## v2 progress

| Wave | State |
|---|---|
| V2-W1 correctness and security | Done: T27–T33 accepted |
| Release 0.2.0 | Built as `dist/baim-0.2.0.xpi`; not signed or published (RELEASE.md §4.1–§4.3 are the user's steps) |
| V2-W2 robustness, performance, tests, accessibility | Done: T34–T40 accepted (V60, V72). S3 and S4 documents are in `docs/spikes/` |
| V2-W3 features | Done: T41–T47 accepted (N15–N23, N27, N29, MD5–MD8, R2) |
| Release 0.3.0 | Built as `dist/baim-0.3.0.xpi` (T48, accepted in V81); not signed or published (RELEASE.md §4.1–§4.3 are the user's steps) |
| V2-W4 release 1.0.0 | Accepted at `c944ee7` (T49, T50, T51, T53 accepted in V83–V86 and V89–V90; T52 not scheduled). Ships the hardened `2026-12-01` sieve; unsigned candidate built as `dist/baim-1.0.0.xpi` |

## Release 1.0.0 verification and changes since V84

Final sign-off on `c944ee7`:
- **Verdicts and gates:** V89 (`@rev-cx`) accepted `c944ee7` and T51, closing F125, F146, F148, F152 and F153 (`npm run -s check` OK, `lint` 0 errors / 10 allowed warnings, `test:unit` 173/173, Firefox 162 E2E 104/104, Firefox 140.17 ESR E2E 104/104, listed XPI verification `test:release -- --xpi dist/baim-1.0.0.xpi` passed, 24 YouTube mock cases passed, ESR teardown probe 90 cycles / 0 errors). V90 (`@verifier`, cross-family) accepted Q201, Q204 and Q206 on `c944ee7`.
- **No executed remote code in bundled sieve (F145, `e76d822`):** removed `YOUTUBE.res` `base.js` fetch/`parseunthrottle`/`parseDecsig`, removed the `[EXT].res` jsdelivr Video.js CDN download and `Function()` fallback, and replaced `eval(...)` string decoding in `DeviantArt.res` and `Olx.pl|Olx.ua.res` with a pure-JS escape decoder. Enforced by the Acorn AST guard in `scripts/build-sieve.mjs` and `tests/unit/sieve-no-remote-code.test.mjs`.
- **Removed third-party lookups (F145/F148, `641ef88`):** removed `returnyoutubedislikeapi.com` from `YOUTUBE.res`, disabled the `api.vxtwitter.com` and `api.fxtwitter.com` fallbacks in `X.COM.res` (explicit `vxtwitter.com`/`fxtwitter.com` link hovers keep working), and removed the unreachable `flaticon` string in `Softpedia.res`, consistent with `data_collection_permissions.required: ["none"]`.
- **New YouTube hover behaviour:** shows high-res thumbnail and sidebar metadata (without dislike count), direct unscrambled InnerTube `format.url` MP4 when available (obfuscated `signatureCipher` formats skipped without executing remote JS), HLS via local bundled Video.js when available, and `youtube.com/embed` iframe fallback.
- **Async-transform semicolon fix (F152, `9febfbc`, covered in `c944ee7`):** preserved Acorn's original implicit semicolons in `src/background/async_transform.js` so rewritten `(await ...)` expressions do not continue the preceding statement.
- **YouTube fallback fix (F153, `08d5a9b`, covered in `7062549`):** fixed `YOUTUBE.res` `video_response` playability status and missing `streamingData` handling so thumbnail, `VISIONOS` HLS (when available), and `youtube.com/embed` iframe fallbacks work cleanly under both `asyncRules=false` and `asyncRules=true`.
- **Other fixes:** F125 (`0ed3ddf`) was attributed to Puppeteer's main-realm ARIA preload scripts on Firefox ESR teardown and fixed in the E2E harness (0 errors across 90 teardown cycles). F126 was closed in V86 as no longer reproducible (root cause unconfirmed). Q190 (`52288f1`, covered in `3ce0457`) fixed duplicate execution of slow async sieve rules on hover. Release docs findings F144 and F146–F151 were fixed in [release/AMO-REVIEWER-NOTES.md](release/AMO-REVIEWER-NOTES.md) and [RELEASE.md](RELEASE.md).

Still open (user steps):
- **Manual sign-off:** the human rows in [MANUAL-TEST.md](MANUAL-TEST.md) on Firefox 161 and Firefox 140 ESR wait for the user.
- **Signing and listed AMO submission:** the 1.0.0 candidate is unsigned; signing, listed AMO submission, `updates.json` hand-over and tagging `v1.0.0` are the user's steps ([RELEASE.md](RELEASE.md) §7).
- **Sieve refresh (T52) not scheduled:** 1.0.0 ships the hardened `2026-12-01` bundled sieve; whether to run `npm run sieve:bump` with the newer Kenko2 package later is the user's decision.

## Swarm state and operational lessons

Swarm `sw-20261206-113521-4b07` stops after this final status update lands. No further work is planned after 1.0.0 for
now. If the user later decides to resume it (for example after AMO review feedback or for a future sieve refresh):

```bash
SW=sw-20261206-113521-4b07
SD=~/.local/state/true-swarm/swarms/$SW
TSWARM="python3 ~/workbench/skills/true-swarm/scripts/tswarm.py"
systemd-run --user --unit=tswarm-baim-broker --collect --working-directory=$SD -p StandardOutput=append:$SD/broker.log -p StandardError=append:$SD/broker.log --setenv=PATH="$PATH" --setenv=HOME="$HOME" python3 ~/workbench/skills/true-swarm/scripts/broker.py _daemon $SW
$TSWARM limits
$TSWARM queue rebase    # if any commits were made directly on main
$TSWARM resume --no-broker --discard-pending
```

Then move members back to their usual accounts if needed (`$TSWARM migrate <name> --peer <peer> --model <model>
--effort xhigh --no-wake`) and wake only the workers needed for the new task. Do not use `--auto-fallback`.

Operational lessons:
- The merge queue integrates a batch only while its author is idle; wake an author only after its batch integrates.
- Workers end their turn after each step and are not woken again by themselves; wake idle workers that still have an
  open task.
- Only the reviewer who filed a finding can close it; when that reviewer's account is out, migrate the reviewer.
- A P1 outside the wave being accepted blocks every accept verdict; defer it (`tswarm finding set F<n> deferred --note
  ...`) only with a reason and a target.
- A turn that hits its quota right after a done post can leave the batch unqueued: check the worktree and run
  `tswarm queue add <name>`.
- A coordinator post that contains the literal done tag is treated as a closing post and refused.
- After a commit made directly on `main` (such as this file), run `tswarm queue rebase` before workers start.
- The coordinator's watcher scripts live in `<swarm_dir>/coord/`, because a reboot clears `/tmp`.
- Write board posts from a file, because a shell expands backticks inside double quotes.

## v1 (0.1.0) summary

The v1 plan (M1, W1–W4 in [ROADMAP.md](ROADMAP.md)) was completed on 2026-12-07: 25 tasks accepted, released as
`dist/baim-0.1.0.xpi`. Decisions that still hold: Manifest V2, Firefox >= 140 (ESR), no `userScripts`, Gecko ID
`baim@born-again-imagus`, no remote sieve feed in the release build. Items that need a human are in
`docs/MANUAL-TEST.md`; known v1 limitations are in `README.md`.

## Trying the add-on

Load `dist/baim-1.0.0.xpi` or `src/manifest.json` in `about:debugging#/runtime/this-firefox` ("Load Temporary
Add-on"). Tests: `npm run -s check`, `npm run -s lint`, `npm run -s test:unit`, `npm run -s test:e2e`,
`npm run -s test:e2e:esr`, `npm run -s test:release -- --xpi dist/baim-1.0.0.xpi`.
