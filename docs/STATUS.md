# BAIM status and resume notes

Checkpoint: 2026-12-14, end of V2-W4 (release 1.0.0 candidate). Tasks T49, T50, T51 and T53 of swarm
`sw-20261206-113521-4b07` are accepted (V83–V86); T52 (sieve refresh) is not scheduled. No work is planned after 1.0.0
for now, and the swarm is stopped.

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
| V2-W4 release 1.0.0 | Done: T49, T50, T51 and T53 accepted (V83–V86); T52 not scheduled. Unsigned candidate built as `dist/baim-1.0.0.xpi` (ships the `2026-12-01` sieve) |

Release 1.0.0 hand-off and findings:
- **Not signed or submitted yet.** The 1.0.0 candidate is accepted (`npm run -s check`, `lint`, `test:unit`, `test:e2e`,
  `test:e2e:esr` 104/104, and `test:release` with listed lint 0 errors / 10 allowed warnings). Signing, listed AMO
  submission, `updates.json` hand-over and tagging `v1.0.0` are the user's steps ([RELEASE.md](RELEASE.md) §7).
- **Manual sign-off pending.** The human rows in [MANUAL-TEST.md](MANUAL-TEST.md) on Firefox 161 and 140 ESR wait for
  the user.
- **Sieve refresh (T52) not scheduled.** 1.0.0 ships the `2026-12-01` bundled sieve; whether to run `npm run sieve:bump`
  with the newer Kenko2 package later is the user's decision.
- **Findings and fixes.** F125 and F126 (intermittent console errors on 140 ESR under automation) were closed in V86 as
  no longer reproducible; their root causes remain unconfirmed. F144 (AMO reviewer notes UI paths) was fixed in T51.
  Q190 (`52288f1`, covered in `3ce0457`) fixed duplicate execution of slow async sieve rules on hover.

## Swarm state and operational lessons

Swarm `sw-20261206-113521-4b07` is stopped. No further work is planned after 1.0.0 for now. If the user later decides
to resume it (for example after AMO review feedback or for a future sieve refresh):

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
`npm run -s test:e2e:esr`, `npm run -s test:release`.
