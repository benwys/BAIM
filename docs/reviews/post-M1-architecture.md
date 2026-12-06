# Post-M1/W1 architecture conformance review

Scope: the integrated head `e16d1ba` (M1 + W1-A..E), all of `src/**` except `src/lib/**`, checked as a whole against
SPEC §2 (architecture), §3 (shared modules), §4 (message protocol), §5 (settings), and §8 (stable contracts). Method:
reading the code, greps across modules (catch blocks, `cmd:` senders, `cfg.<group>.<key>` readers), and a Node check of
`schema.defaults()` against every settings key the code reads. Date: 2026-12-06.

**Summary.** The structure matches the SPEC. There is one persistent MV2 background with a `ready` gate and top-level
listeners, the content scripts load in the §2.3 order with one `BAIM.pvi`, the sieve globals live in `compat.js`, the
bridge is frozen, every storage write goes through `store.patch`, and no content file exceeds 900 lines. Rule methods
are always called through the object: a grep for captured references to `show`, `set`, `reset`, `resetNode`, `wheeler`,
`fzClickAct`, `prepareCaption`, `switchToHiResInFZ` or `find` found none. **No P1 issues.** Most of what follows is
protocol drift that the SPEC now records (section C), plus clean-up that should be scheduled into W2.

## A. Issues

| # | Pri | Where | Problem | Fix | Owner |
|---|---|---|---|---|---|
| 1 | P2 | `src/background/main.mjs:317-323` | If a version-0 `sieve` JSON string fails to parse, it becomes `null` and is replaced by the bundled sieve. The startup patch uses `replace:true`, so the user's rules are deleted without a log entry or a note. This breaks the "no silent failures" rule and `D20` | Before replacing, keep the raw value in `sieveBackup` (the string wrapped as `{ "_corrupt_v0": {note:<text>} }`, or a dedicated `sieveCorrupt` key), log `[BAIM settings] stored sieve unreadable, restored bundled` and set `sieveUpdate.conflicts`-style flag the options page shows once. Unit test with a truncated JSON string | Core (W2-A) |
| 2 | P2 | `src/background/main.mjs:249-259`, `src/common/app.js:57-69` | The interim legacy commands (`cfg_get`, `cfg_del`, `savePrefs`, `update_sieve`, `getLocaleList`, `deinit_tabs`) are still routed. W1-C has landed, and no extension page sends them any more: the only remaining sender is the dead `readCfg()` in `common/app.js`. `cfg_del` can reset `sieve` to the bundled rules without a backup | Delete the six commands from `main.mjs`, as the ROADMAP's W1-C/W1-A handshake requires. Delete `readCfg`, `shortcut` and `Port` from `common/app.js`, which keeps only `buildNodes` and `app`. Add a unit check that `options/**` sends only `msg.*` commands | Core (W2-A) for `main.mjs`, UI (W2-C) for `common/app.js` |
| 3 | P2 | `src/content/actions/download.js:11-17`, `src/background/downloads.mjs:53` | Download fallback (`alterDownload`): when the background download fails, the content script fetches the whole file with `response.blob()` and sends it to the background through `runtime.sendMessage` with no size limit. A large video is buffered in the page process, structured-cloned into the background, and then turned into a `blob:` URL: at least three copies in memory | Check `Content-Length` first and stream-read with a cap (proposal: 512 MiB; above it, show the `DOWNLOAD_FAILED` toast and do not fetch). Only `http(s)` URLs. Test: a fixture with `Content-Length` over the cap produces the toast and no `blob` message | Feat (W2-B) |
| 4 | P2 | ROADMAP W2 `owns` | `src/shared/{ns,url,grants,messages,filename,settings-schema,sieve-test}.js` and `src/common/app.js` have **no owner** in W2. W2-B needs `filename.js` (N5 tokens), W2-A needs `messages.js` (new commands) and W2-D needs `settings-schema.js` (`sieveUpdate`/`sieveMeta` writes) | ROADMAP updated (this commit): W2-A gets `ns`, `url`, `grants` and `messages`, W2-B gets `filename`, W2-D gets `settings-schema` and `sieve-test`, and W2-C gets `src/common/app.js` | Architect (done) |
| 5 | P3 | `src/shared/messages.js:7-36`, `src/background/main.mjs:236-272` | The shared `REQUEST`/`NOTIFY` sets are not used: the background routes through its own maps. They are also incomplete. `sieve_undo` is missing, and `options` (sent by `content/input/keyboard.js:357` and `content/popup/toolbar.js:30`) appears in neither the SPEC nor `msg` | Add `SIEVE_UNDO` and `OPEN_OPTIONS: "options"` to `msg`. Add a unit test (T-U11 extension) that every `REQUEST` map key in `main.mjs` is in `msg.REQUEST` and every `NOTIFY` key is in `msg.NOTIFY`. SPEC §4 now lists `options` | Core (W2-A), Test (W2-E) |
| 6 | P3 | `src/background/sieve.mjs:7-33`, `src/content/sieve/runtime.js:101,222` | `compileSieve` drops rule names, so content logs `[BAIM] Sieve rule failed <index>` or `<app name>: to - <msg>`. SPEC §6.1 requires `[BAIM sieve <name>]`. Invalid regex rules are logged without a prefix (`sieve.mjs:26-27`) | Add `name` to each compiled rule (bundled rules do not read a `name` field; check with T-U5's member scan) and use it in all three log sites | Core (W2-A) for content; Lib (W2-D) for `sieve.mjs` |
| 7 | P3 | `src/background/resolve.mjs:55`, `main.mjs:162` | `ruleId` is an index into the compiled array. After a sieve save, a frame that has not yet re-run `hello` can ask for `rule_code`/`resolve` with an old index, and the background executes or resolves a **different** rule. The window is short: it lasts until `prefs_changed` triggers `reinit` | Add a `sieveRev` counter to `hello`. Content sends it with `rule_code`/`resolve`, and a mismatch replies `{error:"stale_sieve"}`, which content handles by `reinit` and retry once | Core (W2-A) |
| 8 | P3 | `src/background/store.mjs:11,15` | Each `patch` reads the whole `storage.local` (`sieve`, `sieveBase`, and later `sieveBackup`: about 3 × 1 MB) and `JSON.stringify`s every key twice. That is cheap at today's write rate (runtime keys are debounced by 500 ms), but it scales badly once W2-D writes three sieve copies | Keep an in-memory snapshot (the background is the only writer: `storage.local` is not used anywhere else in `src/`). Compare only the keys present in `updates` | Core (W2-A) |
| 9 | P3 | `src/background/main.mjs:334-336, 301-304, 372-375` | The sieve alarm fires hourly (the SPEC says weekly). `checkSieve` is a stub, and `onInstalled` ignores `reason:"update"`. Until W2-D, existing users get no new bundled rules after an add-on update | Already planned in W2-D (`onAddonUpdate()`, C1 merge, weekly cadence). Listed here so the W2-D acceptance checks all three | Lib (W2-D), Core wires `onInstalled` |
| 10 | P3 | `src/background/main.mjs:180` | `history_add` in a private tab answers `no_permission`, so the user sees "permission not granted" although the permission is granted | Reply `{error:"incognito"}` and add a localized toast (`HISTORY_PRIVATE`) | Core (W2-A), Feat for the toast |
| 11 | P3 | `src/content/frames.js:76`; `src/content/input/mouse.js:387,449`, `src/content/sieve/find.js:358` | Inherited from Reborn: `cfg.hz.margin` and `cfg.hz.capNoSBar` do not exist in any defaults, so `clientX` becomes `NaN` in the frame-hide path and `capNoSBar` is always off | Replace `hz.margin` with `0` (or the popup's real margin from `geometry`), and delete the `capNoSBar` branches or add `capNoSBar:false` to `schema.defaults()`. Decision: delete (no UI, no known users) | Core (W2-A) |
| 12 | P3 | `src/content/core/messaging.js:125-126`, `src/background/downloads.mjs:90-104` | A user-cancelled download (`USER_CANCELED`) shows the "download failed" toast | Skip the toast when `error` starts with `USER_` | Feat (W2-B) |
| 13 | P3 | `src/content/bridge.js:17-20` | `resolveElement` is a stub and ignores `{timeoutMs}` | Already planned in W3-A ("bridge.js complete"); keep MD1 blocked on it | Core (W3-A) |

Checked and **not** an issue:
- **Defaults have two sources.** `src/data/defaults.json` is the version-0 seed that the e2e harness writes, and
  `schema.defaults()` is the runtime source. The values agree once migration 1 has run: `keys.hz_toggle: "D"` in version 0
  means Reborn's hard-coded `Alt+Shift+D` (`settings-schema.js:700-705`). SPEC §5 now states this split.
- **Per-frame cost of `hello`.** The bundled sieve without `res` code is about 170 KB per frame. On Node 22, building the
  index takes about 1 ms and constructing the regexes about 0.4 ms. No action.
- **Resolve limits.** The 20 s timeout and the 8 MiB cap are enforced in both places: background `fetchPage` and in-page
  `content/sieve/resolve.js`.
- **Message handling.** NOTIFY handlers return `undefined` (`D18`). REQUEST errors always produce `{error, message}`,
  and a `ready` failure gives `{error:"not_ready"}` plus the `!` badge.

## B. Silent-failure audit

Every `catch` in `src/content`, `src/background`, `src/options` and `src/shared` was listed. All of them log, rethrow,
reply `{error}` or toast, except the intentional ones:
- `downloads.cancel`/`erase` cleanup (`downloads.mjs:100-101`).
- `menus.remove` before re-creating an item (`menus.mjs:16,28`).
- The store chain keeper (`store.mjs:30`; the caller still gets the rejection).
- The album chain keeper (`runtime.js:71`; same).
- `decodeURIComponent` fallbacks.

Issue 1 is the only real gap.

## C. SPEC drift found in the code (SPEC updated in this commit)

The code was right and the SPEC was incomplete in these places:
1. **`prefs_changed` payload.** The SPEC had only `{changed}`. The code sends `{changed, runtimeOnly, replaced}`, where
   `replaced` cancels pending debounced saves after an import or reset.
2. **Runtime-only keys.** The SPEC listed three. The background treats six content-written `hz` keys as runtime-only
   (`lockedZoom`, `galleryGridSize`, `resizeMode`, `scaleUp`, `fullspace`, `capWrapByDef`, `main.mjs:89`), plus
   `ui.theme`. Only `lockedZoom` and `galleryGridSize` are debounced (`messaging.js:13`).
3. **Missing payload fields and the `options` command.** `inject_videojs` carries `{frameToken}`, the per-document id
   that gives once-per-document injection. `resolve_in_page` carries `postData`. `download` has the `alterDownload`
   retry round-trip (B→C `download`, then C→B `download` with a `blob`). The `options` NOTIFY was not listed.
4. **Defaults source of truth.** See section A, "Checked and not an issue".
5. **`src/common/app.js`.** It is now an options-only helper file. §2.2 did not list it.

Nothing in the code contradicts SPEC §2.5 (sieve globals), §3 (module interfaces) or §8 (DOM/options contracts).

## D. Suggested W2 order

Do issues 2, 5 and 7 together at the start of W2-A: they change the message surface once. Do issue 1 with W2-D's backup
logic, because it uses the same `sieveBackup` key. Issue 3 goes with N5 in W2-B, since both touch the same download path.
