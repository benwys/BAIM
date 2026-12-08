# BAIM status and resume notes

> **v2 (2026-12-08):** the user approved the v2 plan in [ROADMAP-v2.md](ROADMAP-v2.md) and decided U1, U3, U5, U6, U8
> and U10 ([SPEC.md](SPEC.md) §11, permission review §11.1). V2-W1 (correctness and security) is in progress; the
> release procedure is [RELEASE.md](RELEASE.md). Research dispositions are in
> [research/v2-inputs.md](research/v2-inputs.md), the v2 IDs in SPEC §12. The v1 notes below describe the 0.1.0 state.

Checkpoint: 2026-12-07 18:55 CET. The v1 plan (M1, W1–W4 in `docs/ROADMAP.md`) is complete: all 25 ledger tasks are
accepted, no finding is open, and `main` is the accepted head. The swarm `sw-20261206-113521-4b07` is closed and its
broker is stopped; worker sessions, worktrees and the ledger are kept for follow-up work.

## Where the project is

| Stage | State |
|---|---|
| Phase 1: research, SPEC, ROADMAP, e2e harness | Done |
| M1: rebranded modular BAIM 0.1.0 on MV2 | Done, accepted |
| W1: performance, iframes, popup ports, themes, import/export, sieve libraries | Done, accepted |
| W2: action registry and shortcuts, toolbar and filenames, sieve updates, bundled sieve build | Done, accepted |
| W3: gallery/slideshow/preload (N7), video/PiP/motion (N6, N14, K2), sieve tester, accessibility, Mass Download foundation | Done, accepted |
| W4: strict-CSP player frame (S1), Mass Download MD2–MD4, release docs and store texts, W4 tests, Firefox 140 ESR run | Done, accepted |

Final gates on `main` (Firefox 161.0.1): `check` OK, `lint` 0 errors (11 allow-listed warnings), unit 81/81,
e2e 58/58 with no todo. Firefox 140.17.0esr: no add-on incompatibility (details in `docs/MANUAL-TEST.md` §7).

Release build: `npm run -s build` writes `dist/baim-0.1.0.xpi` (152 files, without `background/sieve-remote.mjs`, per U2).
`npm run -s build:dev` keeps the remote sieve fetcher for local testing.

Key decisions (SPEC §1, §11): Manifest V2, Firefox >= 140 (ESR), no `userScripts`, Gecko ID `baim@born-again-imagus`,
remote sieve feed left out of the release build. User decisions U1–U4 still use the architect's defaults.

## Before publishing

- Licences: settled by U3 and U5 on 2026-12-08 (BAIM is MIT, with credit to the source projects; SPEC §11).
- Items that need a human are listed in `docs/MANUAL-TEST.md` (for example a real Steam trailer on a strict-CSP page,
  PiP activation by hand, real-site sieve rules).
- Known v1 limitations are in `README.md` ("Known Limitations (v1)").

## Out of scope for v1 (candidates for a W5)

From ROADMAP: per-site profiles, a local history of previewed media, the thumbnail strip, generic gallery detection,
HLS/DASH saving, Firefox for Android, Chrome.
[ROADMAP-v2.md](ROADMAP-v2.md) and [research/v2-inputs.md](research/v2-inputs.md) give each of these a v2 disposition.

## Resuming the swarm

```bash
SW=sw-20261206-113521-4b07
SD=~/.local/state/true-swarm/swarms/$SW
TSWARM="python3 ~/workbench/skills/true-swarm/scripts/tswarm.py"
systemd-run --user --unit=tswarm-baim-broker --collect --working-directory=$SD -p StandardOutput=append:$SD/broker.log -p StandardError=append:$SD/broker.log --setenv=PATH="$PATH" --setenv=HOME="$HOME" python3 ~/workbench/skills/true-swarm/scripts/broker.py _daemon $SW
$TSWARM limits
$TSWARM resume
```

Then add the v2 wave tasks from `docs/ROADMAP-v2.md` (`$TSWARM task add ... --owner <name>`), sync the worktrees to `main`
(`$TSWARM sync <name> --discard`), clear stale cooldowns (`$TSWARM cooldown clear <group> --global`) and wake workers
with a board post. Workers: `core` (Codex C), `player` (Codex A), `verifier` and `architect` (Claude, Opus 5.5 xhigh),
`ui`/`lib`/`feat`/`test` (Gemini 4 Neon accounts), interim reviewers `rev-gm`/`rev-cx` (paused). Do not use
`--auto-fallback`. Operational lessons:
- The merge queue integrates a batch only while its author is idle; pause a worker after its done post if it would
  start another turn at once.
- After a sync, check that the worker's `HEAD` matches the integration head (`tswarm sync <name> --from
  tswarm/$SW/integration --discard` while the worker is idle); a stale `HEAD` once reverted an integrated fix (F37).
- After a commit made directly on `main` (such as this file), run `tswarm queue rebase` before workers start;
  otherwise the queue builds on the older integration head and the next landing conflicts.

## Trying the add-on

Load `dist/baim-0.1.0.xpi` or `src/manifest.json` in `about:debugging#/runtime/this-firefox` ("Load Temporary
Add-on"). Tests: `npm run -s check`, `npm run -s lint`, `npm run -s test:unit`, `npm run -s test:e2e`
(`BAIM_FIREFOX=/path/to/firefox` selects another Firefox build).
