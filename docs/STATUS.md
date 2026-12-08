# BAIM status and resume notes

Checkpoint: 2026-12-08 07:15 CET. v2 is in progress and the swarm `sw-20261206-113521-4b07` is stopped at the user's
request: no turn is running, the broker is stopped, and worker sessions, worktrees and the ledger are kept.

The v2 plan is [ROADMAP-v2.md](ROADMAP-v2.md), approved by the user on 2026-12-08 with decisions U1–U11
([SPEC.md](SPEC.md) §11, permission review §11.1). The v2 IDs are in SPEC §12, the release procedure is
[RELEASE.md](RELEASE.md), and research dispositions are in [research/v2-inputs.md](research/v2-inputs.md).

## v2 progress

`main` is at the last accepted head (verdict V60). Gates there: `check` OK, `lint` 0 errors (11 allow-listed
warnings), ESLint clean, unit 130/130, E2E 73/73 on Firefox 161 and on Firefox 140.17.0 ESR (`npm run -s test:e2e:esr`).

| Wave | State |
|---|---|
| V2-W1 correctness and security | Done: T27–T33 accepted (B1–B14, Q2–Q5, R1, U1 name, U5 MIT licence, U8 `update_url`) |
| Release 0.2.0 | Prepared: version bump, CHANGELOG, release check. `npm run -s build` writes `dist/baim-0.2.0.xpi`. Not signed or published (RELEASE.md §4.1–§4.3 are the user's steps) |
| V2-W2 robustness, performance, tests, accessibility | T34 (PF2, R3, N31, S4 probe), T35 (N24 popup), T36 (N24 options, N25, N26, N28, R3 icon) and T38 (spike S3, N28 player) accepted. Open: T37 Lib (N30; PF1 and N31 are in), T39 Test (Q1 E2E split in progress, Q6, Q10 CI, Q11; Q3, Q7, Q8, Q9 are in), T40 Architect (S3 document; S4 is decided: GO for marker-scoped headers) |
| V2-W3 features | Started early. T41 Core: settings keys, N20/N23 input and N18 are integrated but not accepted (findings F97–F100 P1, F101 P2). T43 UI: N17 configurator in progress. T42 Feat, T44 Player, T45 Lib, T46 Test not started |
| V2-W4 release 1.0.0 | Not started |

The integration branch `tswarm/sw-20261206-113521-4b07/integration` holds three commits over `main` that are not
accepted: the V2-W3 settings keys, the N20/N23 input change and N18.

## Work in progress (in the worktrees; copies in `<swarm_dir>/wip/2026-12-08/`)

- `core`: the F97/F98 fix in `keyboard.js`, `mouse.js` and `zoom.js`; F99–F101 are still to fix.
- `ui`: the N17 toolbar configurator (`options.*`, `SieveUI.js`, new `toolbar-ui.js`).
- `test`: the Q1 E2E split (`tests/e2e/helpers.mjs`, `tests/e2e/suites/`).

## Accounts and placement at the checkpoint

- Antigravity C (`google-c`) reached its weekly limit; it resets on 2026-12-12 at 23:28. Do not place workers on it.
- The other accounts reset within hours of the checkpoint (Claude B 07:10, Antigravity A 07:20, Codex C 07:40,
  Antigravity B 08:00 on 2026-12-08).
- Temporary placement to undo on resume: `architect` and `verifier` run on Claude A (move back to `claude-b`), `core`
  runs on Codex A (move back to `cx-sol-c`), `test` and `feat` sit on `agy-neon-c` (move them to `agy-neon` and
  `agy-neon-b`). Save Claude A: workers use it only when about half of its 5-hour window is left near its reset.
- Ownership grants: `core` holds `src/content/popup/zoom.js` for the N18 hooks (give it back to `feat` before V2-W3-B)
  and `src/background/headers.mjs` (N29); `player` holds `src/lib/**` (R2); `lib` holds `src/data/sieve-headers.json`.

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

Then move the members as listed above (`$TSWARM migrate <name> --peer <peer> --model <model> --effort xhigh
--no-wake`), refresh Antigravity logins with `$TSWARM limits --probe <agy peer>` if a turn fails with "authentication
required", and wake the workers with a board post. Order: `core` fixes F97–F101; `test` finishes T39; `lib` does N30;
the architect writes the S3 document; then the remaining V2-W3 packages (Player starts with R2), and release 0.3.0
after V2-W3. Do not use `--auto-fallback`.

Operational lessons:
- The merge queue integrates a batch only while its author is idle; pause a worker after its done post if it would
  start another turn at once, and resume it after the batch integrates.
- Workers end their turn after each step and are not woken again by themselves; wake idle workers that still have an
  open task.
- `tswarm queue add` on a worker in cooldown can put a batch ahead of the change it depends on (F93 came from that).
- After a sync, check that the worker's `HEAD` matches the integration head; a stale `HEAD` once reverted an
  integrated fix (F37).
- After a commit made directly on `main` (such as this file), run `tswarm queue rebase` before workers start.

## v1 (0.1.0) summary

The v1 plan (M1, W1–W4 in [ROADMAP.md](ROADMAP.md)) was completed on 2026-12-07: 25 tasks accepted, released as
`dist/baim-0.1.0.xpi`. Decisions that still hold: Manifest V2, Firefox >= 140 (ESR), no `userScripts`, Gecko ID
`baim@born-again-imagus`, no remote sieve feed in the release build. Items that need a human are in
`docs/MANUAL-TEST.md`; known v1 limitations are in `README.md`.

## Trying the add-on

Load `dist/baim-0.2.0.xpi` or `src/manifest.json` in `about:debugging#/runtime/this-firefox` ("Load Temporary
Add-on"). Tests: `npm run -s check`, `npm run -s lint`, `npm run -s test:unit`, `npm run -s test:e2e`,
`npm run -s test:e2e:esr`, `npm run -s test:release`.
