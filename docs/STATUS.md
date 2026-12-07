# BAIM status and resume notes

> **v2 planning (2026-12-07):** the v2 plan is in [ROADMAP-v2.md](ROADMAP-v2.md). Research dispositions are in
> [research/v2-inputs.md](research/v2-inputs.md), the v2 IDs in [SPEC.md](SPEC.md) §12, and the new user decisions
> U5–U11 in SPEC §11. Nothing in v2 is implemented until the user approves the plan.

Checkpoint: 2026-12-06 16:05 CET. The swarm `sw-20261206-113521-4b07` is paused and its broker is stopped; all
worker sessions, worktrees and the work ledger are kept, so the work can resume where it stopped.

## Where the project is

| Stage | State |
|---|---|
| Phase 1: research, SPEC, ROADMAP, e2e harness | Done (`docs/research/`, `docs/SPEC.md`, `docs/ROADMAP.md`, `tests/e2e`) |
| M1: rebranded modular BAIM 0.1.0 on MV2 | Done, accepted, on `main` |
| W1: performance, iframes, popup ports, themes, import/export, sieve libraries | Done, accepted, on `main` |
| W2: action registry and shortcuts, toolbar and filenames, sieve update backend and UI, bundled sieve build | Done; accepted on `main` up to `0ced37a`; the last W2 commits are on the integration branch |
| W3: gallery/slideshow, video/PiP/motion, tester/accessibility/Mass Download tab, Mass Download foundation | Partly done (see below) |
| W4: video iframe spike S1, Mass Download features, release preparation, manual pass | Not started |

Key decisions (SPEC §1, §11): Manifest V2, Firefox >= 140 (ESR), no `userScripts`, Gecko ID `baim@born-again-imagus`,
remote sieve feed left out of the release build by default (Mozilla remote-code policy). User decisions U1–U4 still use
the architect's defaults.

## Branches

- `main` = `0ced37a`: last state accepted by the verifier. `npm run -s check`, `lint`, `test:unit` are green.
- `tswarm/sw-20261206-113521-4b07/integration` = `beb8dc2`: 7 commits on top of `main`, all queue gates green
  (check, lint 0 errors, unit 72/72, e2e 43/43 on Firefox 161) but **not yet reviewed** by the verifier:
  N4 toolbar and info panel, removal of URL fetching from the options import box, D31 sync-XHR AST conversion,
  Mass Download foundation (`src/mass-download/`), final W2 tests (K9/D34 at default settings), W3-B runtime hooks,
  F36 toolbar injection fix.

## Work in progress (uncommitted, kept in worker worktrees)

Worktrees live in `~/.local/state/true-swarm/swarms/sw-20261206-113521-4b07/worktrees/<name>`; copies of the
changes are in `.../wip/` (`<name>-wip-20261206-1601.{diff,tar.gz}`).

| Worker | Task | Files |
|---|---|---|
| `ui` | W3-C: sieve tester UI, accessibility, Mass Download options tab | 13 (options, locales, `mass-download.*`, `sieve-test-ui.js`) |
| `test` | W3-E: HLS and Mass Download fixtures, W3 e2e rows, MD unit tests | 12 (tests only) |
| `core` | F34: iframe popups do not hide when the pointer leaves the thumbnail | `src/content/input/mouse.js` |

Open tasks in the ledger: T15 (W2-E bookkeeping), T16 W3-B (feat), T17 W3-C (ui), T19 W3-E (test), T20 W3-A (core).
Open findings: F34 (P2, core), F35 and F16 (P3, architect: SPEC/research doc updates).

## How to resume

```bash
SW=sw-20261206-113521-4b07
SD=~/.local/state/true-swarm/swarms/$SW
TSWARM="python3 ~/workbench/skills/true-swarm/scripts/tswarm.py"
systemd-run --user --unit=tswarm-baim-broker --collect --working-directory=$SD -p StandardOutput=append:$SD/broker.log -p StandardError=append:$SD/broker.log --setenv=PATH="$PATH" --setenv=HOME="$HOME" python3 ~/workbench/skills/true-swarm/scripts/broker.py _daemon $SW
$TSWARM limits
$TSWARM resume
```

Then, in order:
1. Clear stale cooldowns if the accounts have reset (`$TSWARM cooldown clear <group> --global`) and `retry` members
   left in the `quota` state (`core`, `ui`, `verifier`).
2. Wake `@verifier` to review the 7 unreviewed integration commits, then `$TSWARM queue land` (or fast-forward
   `main` to the accepted commit).
3. Wake `@ui`, `@test` and `@core` to finish their WIP (table above); `@core` then does W3-A (T20), `@feat` continues
   W3-B (T16). Then W4 per `docs/ROADMAP.md`.

Worker allocation (user rule: the coordinator never uses its own Claude account): `core` on Codex C (Sol 6.2),
`verifier` and `architect` on Claude B (Opus 5.5, xhigh), `ui`/`lib`/`feat`/`test` on Gemini 4 Neon accounts A/B/C
(`--model gemini-4-neon-xhigh`). Do not use `--auto-fallback` (it would fall back to the coordinator's accounts).

## Trying the add-on

```bash
npx --no-install web-ext build --source-dir src --artifacts-dir dist --overwrite-dest
```

Load `dist/baim_born_again_imagus-<version>.zip` or `src/manifest.json` in `about:debugging#/runtime/this-firefox`
("Load Temporary Add-on"). Tests: `npm run -s check`, `npm run -s lint`, `npm run -s test:unit`, `npm run -s test:e2e`.
