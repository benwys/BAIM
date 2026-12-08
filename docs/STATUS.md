# BAIM status and resume notes

Checkpoint: 2026-12-08 14:00 CET, after V2-W2 was accepted. The swarm `sw-20261206-113521-4b07` is stopped at the
user's request: no turn is running, the broker is stopped, and worker sessions, worktrees and the ledger are kept.

The v2 plan is [ROADMAP-v2.md](ROADMAP-v2.md), approved by the user on 2026-12-08 with decisions U1–U11
([SPEC.md](SPEC.md) §11, permission review §11.1). The v2 IDs are in SPEC §12, the release procedure is
[RELEASE.md](RELEASE.md), and research dispositions are in [research/v2-inputs.md](research/v2-inputs.md).

## v2 progress

`main` is at the accepted integration head 7522ab8 (verdict V72; this file is committed on top). Gates there: `check`
OK, `lint` 0 errors (10 allow-listed warnings), unit 145/145, E2E 83/83 on Firefox 161. On Firefox 140.17.0 ESR every
functional row passes; the console check shows only the deferred F125 errors.

| Wave | State |
|---|---|
| V2-W1 correctness and security | Done: T27–T33 accepted |
| Release 0.2.0 | Built as `dist/baim-0.2.0.xpi` from the V2-W1 state; not signed or published (RELEASE.md §4.1–§4.3 are the user's steps) |
| V2-W2 robustness, performance, tests, accessibility | Done: T34–T40 accepted (V60, V72). S3 and S4 documents are in `docs/spikes/` |
| V2-W3 features | In progress (T41–T46, below) |
| V2-W4 release 1.0.0 | Not started |

V2-W3 state on `main`:

- T41 Core: the V2-W3 settings keys, N18, and the N20/N23 input side are in. N29 remains; its draft is uncommitted in
  the `core` worktree (base ce5c5a3).
- T42 Feat: N17 popup side (toolbar corner), N19 (Hi-Res toast), N20 (caption box, selection, badge) and the F121
  HTML-download fallback are in. N21, N22 and N23 (drag-to-save) remain.
- T43 UI: batch 1 is in (N17 configurator, N27 sieve editor). Batch 2 remains: controls for N15, N18, N20–N23, MD5,
  MD6 and the N29 switch.
- T44 Player: the Ace regex-mode move, R2 (unmodified Video.js 8.23.9 with adapters) and the F115 lazy loading are in.
  Remaining: the official npm Acorn and JS Beautifier builds (F102 step of S3 §4), then N16 and N15.
- T45 Lib and T46 Test: not started.

Findings: F125 and F126 (P1, intermittent console errors on 140 ESR under automation) are deferred to V2-W3 before
0.3.0; the player traced F125 to a Puppeteer/Remote Agent artifact (board #962), and F126 needs the extra
`getScriptErrors` diagnostics. Open: F122, F127, F129 (P2, Test) and F128 (P3, Test).

## Work in progress (copies in `<swarm_dir>/wip/2026-12-08-w2/`)

- `core`: the N29 draft (`src/background/headers.mjs` new, plus `main.mjs`, `messaging.js`, `content/main.js`,
  `sieve/compat.js`, `shared/messages.js`). It sits on ce5c5a3, so `main.mjs` and `messages.js` may conflict with the
  player's Q147 changes when it is brought up to date.

## Accounts and placement at the checkpoint

- Limits: Codex A until 16:10 and Codex C until 16:06 (5-hour windows); Claude B until 17:10 (5-hour window);
  Antigravity A weekly limit until 2026-12-13 11:17; Antigravity C weekly limit until 2026-12-12 23:28. Antigravity B
  was still available. Claude A (the coordinator) was near its weekly limit (reset 2026-12-09 22:00); the user allowed
  it as a fallback for workers.
- Temporary placement to undo on resume: `player` and `rev-cx` back to Codex A (`cx-sol`); `test` and `lib` off
  Antigravity A until its reset (Codex or Antigravity C after its reset). `feat` runs on Claude B. `rev-gm` is paused.
- Temporary grants: `player` holds the R2 and F115 files from other groups (`tabs.mjs`, `main.mjs`, `background.html`,
  `options.html`, `SieveUI.js`, `ace-mode-regex.js`, `build-sieve.mjs`, the en/pl locales, `messages.js`, `state.js`
  and several unit tests); `feat` holds `input/wheel.js`, `input/mouse.js` and `tests/e2e/suites/md.mjs`. Remove them
  once the Acorn/Beautifier batch lands. `core` keeps `src/background/headers.mjs` for N29.
- The swarm turn budget is 470 (406 used); raise it before resuming.

## Resuming the swarm

```bash
SW=sw-20261206-113521-4b07
SD=~/.local/state/true-swarm/swarms/$SW
TSWARM="python3 ~/workbench/skills/true-swarm/scripts/tswarm.py"
systemd-run --user --unit=tswarm-baim-broker --collect --working-directory=$SD -p StandardOutput=append:$SD/broker.log -p StandardError=append:$SD/broker.log --setenv=PATH="$PATH" --setenv=HOME="$HOME" python3 ~/workbench/skills/true-swarm/scripts/broker.py _daemon $SW
$TSWARM limits
$TSWARM queue rebase    # this file was committed on main only
$TSWARM resume --no-broker --discard-pending
```

Then bring `core` up to date without losing its draft (`git stash push -u` in its worktree, `tswarm sync core --from
tswarm/$SW/integration`, `git stash pop`, resolve conflicts), move members as listed above (`$TSWARM migrate <name>
--peer <peer> --model <model> --effort xhigh --no-wake`), refresh Antigravity logins with `$TSWARM limits --probe <agy
peer>` if a turn fails with "authentication required", and wake the workers with a board post. Order: Core N29;
Player Acorn/Beautifier, then N16 and N15; Feat N21–N23; UI batch 2; Lib T45; Test T46 with the open Test findings and
the F125/F126 diagnostics; then release 0.3.0. Do not use `--auto-fallback`.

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

## v1 (0.1.0) summary

The v1 plan (M1, W1–W4 in [ROADMAP.md](ROADMAP.md)) was completed on 2026-12-07: 25 tasks accepted, released as
`dist/baim-0.1.0.xpi`. Decisions that still hold: Manifest V2, Firefox >= 140 (ESR), no `userScripts`, Gecko ID
`baim@born-again-imagus`, no remote sieve feed in the release build. Items that need a human are in
`docs/MANUAL-TEST.md`; known v1 limitations are in `README.md`.

## Trying the add-on

Load `dist/baim-0.2.0.xpi` or `src/manifest.json` in `about:debugging#/runtime/this-firefox` ("Load Temporary
Add-on"). Tests: `npm run -s check`, `npm run -s lint`, `npm run -s test:unit`, `npm run -s test:e2e`,
`npm run -s test:e2e:esr`, `npm run -s test:release`.
