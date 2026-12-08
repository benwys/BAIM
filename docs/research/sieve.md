# BAIM Sieve Research: Cross-Fork Audit, Update Channels & Strategy

**Scope:** Comparative analysis of the site-rules databases ("sieves") and sieve-update mechanisms across all four Imagus forks — **Imagus Reborn `2026.11.29`** (BAIM baseline in `src/`), **Imagus Reborn Mass Download Mod `2026.12.02.1`** (MD), **Imagus mod `0.10.16`** (plus `0.10.15` AMO), and **Original Imagus `0.9.8.74`** (Zren mirror + AMO release) — plus live upstream community sources as of **2026-12-06**.  
**Target runtime:** Firefox 140+ / 161, **Manifest V2** (no `userScripts`, persistent background page, shared `BAIM.pvi` `this` binding per `#32`/`#35`).  
**Reproducible tooling:** Prototype validator, cross-fork analyzer, and build/3-way-merge scripts live under `docs/research/sieve-tools/` (`validate-sieve.mjs`, `analyze-forks.mjs`, `merge-sieve.mjs`).

---

## Executive Summary

1. **All three modern forks descend from one community sieve (`kuzn123/Imagus-Sieve-RuBoard`), at different snapshot dates:**
   - **Original `0.9.8.74` AMO (`318` rules) / Zren mirror (`348` rules):** 2020 Deathamns set + 30 community patches. Largely obsolete (dead hosts, no HLS/DASH, broken Instagram/Twitter/YouTube/Reddit/TikTok/Pinterest/Flickr rules); **0 rules** need backporting.
   - **Imagus mod `0.10.16` (`795` rules; `0.10.15` AMO `757`):** RuBoard Feb 2024 snapshot. Superseded across almost every major site.
   - **MD `2026.12.02.1` (`823` rules):** RuBoard ~July 2026 snapshot (full SFW + 148 `-x` NSFW rules). Staler than Reborn on major sites (`Reddit`, `X.COM`, `YouTube`, `Instagram`, `Flickr`, `4chan`, `Pinterest`, `Steam`, `eBay`, `TikTok`, `Bluesky`, `Google Images`, `Discord`, `Patreon`), **except** it retains mainstream sites that Reborn accidentally stripped.
   - **Reborn `2026.11.29` (`675` keys = `674` rules + `2026-11-15` date sentinel):** RuBoard `2026-11-15` snapshot (`8670155`) with **~145–150 `##*X` rules and `[MediaGrabber]` stripped by `hababr`** for store compliance — inadvertently removing mainstream sites (`DeviantArt`, `Newgrounds`, `CivitAI`, `RedGIFs`, `Danbooru`, `Gelbooru`). Paradoxically, Reborn's `service.js:304-305` immediately downloads the unfiltered `update.txt` (live `2026-12-01`, `954,620` bytes) on first run anyway.
2. **Real defects verified empirically in Reborn's baseline sieve & engine:**
   - **3 confirmed exponential ReDoS rules** in `src/data/sieve.json` (`[Cloudinary]` `127.6–710.4 ms` on 110 chars; `VK` `62.7 ms` on 70 chars; `Medium` `20.8 ms` on 40 chars) — all **100% missed** by MD's broken `isSafeRegex()` (`service.js:306-315`). Rewriting their quantifiers drops latency to `<0.3 ms` (`129×–31,910×` faster).
   - **`async_transform.js` misses 4 of 77 sync-XHR rules in `res`** (`APNews`, `Discogs_2`, `FACEBOOK_vid`, `ImageBam`) because `content.js:49` forbids parentheses inside `.open(...)` arguments, **never transforms sync XHR in `to`** (`[Google_Images]`), and `async_request.js:29-35` silently swallows network errors instead of throwing like sync XHR.
   - **Cyrillic homographs** in rule names (`TWITCH_Сlips`, `DomСlick.ru` use Cyrillic `С` `U+0421`), breaking Latin search (`clips`, `domclick`).
   - **32 major rules** (`Reddit`, `Facebook`, `Instagram`, `DuckDuckGo`, `Pixiv`, `4chan`, `TikTok`, `Tumblr`, `ImageBam`, `Bilibili`, etc.) rely on `#*_header` markers + external **Simple Modify Headers (SMH)** rules; BAIM's MV2 `webRequest` can eliminate this external dependency. *(Not adopted for v1, see the architect note under §4.1 item 4, "Native MV2 `webRequest` header adapter".)*
   - **Runtime global mismatch:** `Displate`, `BHPhotoVideo`, `Postimages|postimg` (and MD's `Danbooru`/`Rule34`) check `platform.firefox` (object in MV2) and `app.name === 'Imagus mod'`; Reborn changed `platform` to a string (`src/common/app.js:7`), making `platform.firefox` always `undefined`.
3. **Trust & AMO policy conflict (answers `#35` U2/U3):**
   - `tiny.cc/Imagus-sieve` is **dead (HTTP 404 on Google Drive)**; `wvxwxvw/Imagus_sieve_RuBoard` is **archived**. The sole active upstream feed is `kuzn123/Imagus-Sieve-RuBoard/master/update.txt` (single maintainer `u/Kenko2`, bi-monthly on the 1st & 15th, 128 commits, **no license, no signatures, no CI validation**).
   - **Mozilla Add-on Policies (updated Dec 1, 2026, §4.2)** prohibit **both listed and self-distributed** add-ons from loading remote code for execution — the exact reason Original `0.9.8.74` stripped remote sieve updates on AMO (`difference-to-chrome-store.diff:29-66`).
4. **Recommendation for BAIM:**
   - **Bundle** a curated, deterministically built sieve derived from the latest `kuzn123` RuBoard snapshot via a reproducible build pipeline (`merge-sieve.mjs build`): apply ReDoS/homograph/dead-rule hygiene patches, explicitly include mainstream sites (`DeviantArt`, `Newgrounds`, `CivitAI`, `RedGIFs` — configurable SFW vs Full profile), drop `[MediaGrabber]`, emit a SHA-256 build manifest, and gate builds on `validate-sieve.mjs`.
   - **Update channels:** Default to **bundled-with-extension** (AMO §4.2 compliant, zero silent supply-chain risk). Offer an **explicit opt-in** remote update feature (disabled by default on AMO builds, or using BAIM-curated/signed manifests with SHA-256 verification and pre-apply diff preview; `kuzn123` + `jsDelivr` mirror selectable as user-configured custom repository, using `ETag`/`If-Modified-Since` instead of rate-limited `api.github.com`).
   - **User edits:** Replace Reborn's destructive overwrite-everything-except-`_` logic with a **3-way hash merge** (`base`, `local`, `upstream`) that preserves `_`-prefixed rules, non-`_` custom rules, unconflicted edits, and user `off` toggles (without re-enabling newly-disabled upstream rules), surfacing a side-by-side diff UI only on genuine conflicts.
   - **Validation:** Enforce a 7-stage pre-apply validator (size/HTTPS → JSON/proto-pollution → schema/bitmasks → regex compile + static ReDoS check → Acorn JS syntax check on `res`/`to`/`url` → AST-based async-transform dry-run → atomic swap with backup).

---

## Corpus & File Inventory

All counts below were generated directly by `node docs/research/sieve-tools/analyze-forks.mjs` against the canonical files in the repository and `other/` in the main checkout.

| Label | Canonical Path | Snapshot Era / Source | Format | Bytes (UTF-8) | Total Keys | Active Rules | `off: 1` | Date Metadata |
|---|---|---|---|---:|---:|---:|---:|---|
| **Reborn** (BAIM baseline) | `src/data/sieve.json` *(identical to `imagus-reborn` & AMO `.xpi`)* | RuBoard `2026-11-15` (`8670155`), SFW-filtered by `hababr` (`9651ac8`) | Pretty LF (4,276 lines) | 738,981 | 675 | 668 | 6 | `"2026-11-15": {link: "^sieve_date$"}` |
| **MD** (`2026.12.02.1`) | `other/imagus-mass-download-mod/src-mv3-overlay-firefox/data/sieve.json` *(0 semantic diffs vs `.zip` pkg, which uses CRLF)* | RuBoard ~July 2026 (full, unfiltered) | Pretty LF (5,025 lines) | 859,555 | 823 | 816 | 7 | None |
| **Mod `0.10.16`** | `other/imagus-mod/src/sieve.jsn` *(identical to `0.10.16-github` pkg; `minified/sieve.jsn` is stale 2020 copy!)* | RuBoard Feb 2024 (`8f9bd91`) | Minified (1 line) | 608,465 | 795 | 789 | 6 | None *(UI checks top-level `"date"` string)* |
| **Mod `0.10.15` AMO** | `other/firefox-packages/imagus-mod-0.10.15-amo/sieve.jsn` | RuBoard Apr 2023 (`5d6ebf4`, `R_`/`O_` prefixes) | Minified (1 line) | 525,834 | 757 | 754 | 3 | None |
| **Original (mirror)** | `other/imagus-original-mirror/src/sieve.jsn` *(Zren `community` branch)* | Deathamns Apr 2020 + 33 community additions / 22 edits / 3 removals | Pretty LF (1,809 lines) | 106,607 | 348 | 348 | 0 | `src/info.json` (`1599402110031`) |
| **Original `0.9.8.74` AMO** | `other/firefox-packages/imagus-original-0.9.8.74/sieve.jsn` | Deathamns Apr 2020 release | Minified (1 line) | 84,990 | 318 | 318 | 0 | None (remote updates stripped) |
| **Live upstream** *(web)* | `raw.githubusercontent.com/kuzn123/Imagus-Sieve-RuBoard/master/update.txt` | RuBoard `2026-12-01` (`aa7abe3`, full unfiltered) | Pretty CRLF | 954,620 | ~820+ | — | — | `"2026-12-01": {link: "^sieve_date$"}` |

> **Package vs Repo Discrepancies Caught:**
> - `imagus-original-mirror/src/sieve.jsn` (`348` rules) is **Zren's community branch**, not Deathamns' exact `0.9.8.74` AMO package (`318` rules; diff: +33 added including `nitter`, `tiktok`, `reddit-gallery`, `vimeo`, adult sites; -3 removed `deviantArt-old`, `peervideo`, `derpibooru`; 22 modified).
> - `imagus-mod/minified/sieve.jsn` (`ebdd600e...`) was **never updated** by TheFantasticWarrior — it is byte-identical to `imagus-original-mirror/minified/sieve.jsn` (2020), while `src/sieve.jsn` (595 KiB minified despite being in `src/`) matches the `0.10.16` GitHub release.
> - `imagus-mass-download-mod`'s release zip (`data/sieve.json`, 843,642 chars) is semantically identical to `src-mv3-overlay-firefox/data/sieve.json` (838,617 chars); the 5,025-byte delta is purely CRLF vs LF line endings.

---

## 1. Format, Schema & Execution-Model Differences

### 1.1 Rule Schema, Keys & Bitmasks

Every fork shares Deathamns' core JSON dictionary structure (`{ "<ruleName>": { ... } }`), where **key insertion order is execution priority** (first matching rule wins in `PVI.find()`, `src/content/content.js:1581-1641`). Generic catch-all rules (`[LinkedMedia]`, `[WordPress]`, `[Chevereto]`, `[MediaGrabber]`) must sit at the tail; high-priority special handlers (`[Google_Images]`, `[data:image]`, `[HLS_Player]`, `[EXT]`) sit at the head.

| Field | Type | Semantics in Engine (`service.js:179-213`, `content.js:1440-1707`) | Reborn (`674`) | MD (`823`) | Mod `0.10.16` (`795`) | Orig Mirror (`348`) |
|---|---|---|---:|---:|---:|---:|
| `link` | `string` (regex) | Tested against `a.href` (scheme stripped); compiled with `i` if `ci & 1` | 520 | 656 | 614 | 216 |
| `img` | `string` (regex) | Tested against `img.currentSrc` / CSS `backgroundImage` (and fallback against `a.href`); `i` if `ci & 2` | 445 | 497 | 454 | 278 |
| `url` | `string` | Target fetch URL template (`$1`..`$9`, optional ` :postBody` suffix for POST) or inline JS expression starting with `:` (`/^:\s*\S/`). Empty string `""` triggers `skip_resolve` (runs `res` without network fetch). | 194 | 214 | 140 | 83 |
| `res` | `string` | Page-fetch extractor: `:\n<JS>` (compiled in content script), or 1-line regex (URL in `$1`), or 2-line regex (line 1 = URL, line 2 = caption; `$0`..`$N` interpolated from URL capture groups at `service.js:485-499`). | 451 | 577 | 521 | 168 |
| `to` | `string` | Direct URL rewrite: single template string, `\n`-separated fallback array (split in `cacheSieve` at `service.js:208`), `#ext1 ext2#` expansion (`content.js:1423-1438`), or `:\n<JS>` function. | 451 | 496 | 455 | 262 |
| `ci` | `int` (`1\|2\|3`) | Case-insensitive regex bitmask (`1` = `link`, `2` = `img`, `3` = both). | 26 (`13/9/4`) | 29 (`13/12/4`) | 29 (`15/11/3`) | 10 (`5/4/1`) |
| `dc` | `int` (`1\|2\|3`) | Double `decodeURIComponent()` on `res` regex `$1` (`1` = `link`, `2` = `img`, `3` = both; `service.js:504-506`). | 16 (`6/9/1`) | 17 (`6/10/1`) | 13 (`6/6/1`) | 10 (`6/3/1`) |
| `loop` | `int` (`1\|2\|3`) | Re-feed resolved URL back into `PVI.find()` up to 5 times (`1` = `link`, `2` = `img`, `3` = both; `content.js:1701-1707`). | 93 (`22/63/8`) | 85 (`27/52/6`) | 49 (`24/22/3`) | 23 (`14/7/2`) |
| `useimg` | `1` | When `link` matches, prefer `img` match on descendant `<img>`/bg-image first (`content.js:1588-1603`). | 48 | 58 | 59 | 50 |
| `off` | `1` | Rule disabled (`cacheSieve` skips via `throw ruleName + " is off"`). | 6 | 7 | 6 | 0 |
| `note` | `string` | Documentation, author/Reddit links, Russian/English notes, and (in Nov 2026) `##` category tags. Stripped in `cacheSieve` (`delete rule.note`). | 673 | 811 | 773 | 11 |
| `keep` | `1` *(Mod only)* | Written by Imagus Mod `SieveUI.js:389-393` when rule is in `cfg.modlist`; absent from bundled files, ignored by all other forks. | 0 | 0 | 0 | 0 |

**Inert rule filter (`cacheSieve`, identical across all four forks):** Any rule where `(!rule.link && !rule.img) || (rule.img && !rule.to && !rule.res)` is silently skipped (`src/background/service.js:187`). Reborn's `2026-11-15` date sentinel (`{ link: "^sieve_date$", note: "" }`) **is NOT filtered out** by `cacheSieve` — it compiles into the live `cfg.sieve` array and is regex-tested on every link hover! (Tiny cost, but BAIM should strip metadata sentinels in `cacheSieve`.)

### 1.2 Naming & Tagging Taxonomy Evolution

Rule naming shifted dramatically across the four eras, which directly breaks exact-name matching across updates:

1. **Original (`0.9.8.74`, 2020):** Plain lowercase/mixed site names (`imgur`, `reddit-media`, `GoogleImages`, `LinkedMedia`), zero suffixes, `dereferers` first.
2. **Mod `0.10.15` (RuBoard Apr 2023):** Origin prefixes `R_` (Ru-Board), `O_` (Reddit/other), unprefixed (original Deathamns), plus `[...]` brackets for generic/special rules (`[R_Google_Images]`, `[Extension]`, `[HLS_Player-Test]`).
3. **Mod `0.10.16` (Feb 2024) & MD (July 2026):** Dropped `R_`/`O_` prefixes after `r/imagus` poll (`2023-07-19`) and introduced **name suffixes** — `-x` (NSFW/adult: `148` in MD, `133` in Mod 0.10.16), `-p` (proxy/SMH/region-blocked: `206` in MD, `151` in Mod 0.10.16), `-h` (hosting: `165` in MD), `-s` (store: `115` in MD), `-g` (gallery: `108` in MD), `-m` (media/news: `36` in MD), `-q` (quality options: `30` in MD), `-b` (broken/beta: `46` in Mod 0.10.16, `3` in MD), plus occasional parenthesis obfuscation (`Po)rn.com`) to dodge Reddit spam filters.
4. **Reborn `2026.11.29` (RuBoard `2026-10-15` → `2026-11-15`):** On `2026-10-15`, `u/Kenko2` removed **all suffixes from rule names** (`0` suffixed names in `src/data/sieve.json`) specifically *"for better compatibility with auto-update"*, moving tags into **`note` hashtags** (`552` rules tagged): `##P` (196), `##S` (120), `##G` (113), `##IH` (76), `##IVH` (75), `##PP` (66), `##M` (49), `##VH` (46), `##SN` (39), `##CDN` (18), `##CMS` (17), `##Q` (13), `##s` (7), `##AI` (4), `##q`/`##m`/`##g` (1 each), plus `##*X` (e.g., `##IVX` on `BUNKR`) in live unfiltered `update.txt`. This works with Reborn's 1-space `SieveUI.search()` note search (`src/options/SieveUI.js:727-728`).
5. **Cyrillic homograph defect in Reborn/RuBoard:** Two rule names in `src/data/sieve.json` contain Cyrillic capital `С` (`U+0421`) instead of Latin `C` (`U+0043`): **`TWITCH_Сlips`** and **`DomСlick.ru`** (inherited into live `update.txt`). Searching `clips` or `domclick` in SieveUI misses them.

### 1.3 `res`, `to`, and `url` Code Conventions & Runtime Coupling

| Convention / API Usage | Reborn (`674`) | MD (`823`) | Mod `0.10.16` (`795`) | Orig Mirror (`348`) | Architectural Implication for BAIM |
|---|---:|---:|---:|---:|---|
| **Any JS rule (`res` / `to` / `url`)** | **411 (61.0%)** | 503 (61.1%) | 422 (53.1%) | 121 (34.8%) | Confirms `#32`/`#35` Firefox MV2 decision; JS is non-negotiable. |
| `res` JS (`:\n...`) / `res` Regex | 357 / 94 | 446 / 131 | 367 / 154 | 69 / 99 | `res` JS executes in `AsyncFunction("$", ...)` (Reborn) vs sync `Function("$", ...)` (Orig/Mod). |
| `to` JS (`:\n...`) / `to` multi-line / `#` ext-fallback | 150 / 38 / 33 | 149 / 44 / 40 | 107 / 39 / 32 | 65 / 26 / 26 | `to` is invoked **synchronously** as `String.prototype.replace` callback (`content.js:1403`). |
| `url` JS (`:...` inline expression) / `data:,` bypass | 104 / 88 | 110 / 72 | 51 / 15 | 11 / 0 | Compiled via `Function("var $ = arguments; return " + rule.url.slice(1))` (`content.js:1460-1465`). **88 rules** use `data:,$&` to bypass background fetch and perform page-context XHR/DOM scraping in `res`! |
| `XMLHttpRequest` in `res` (sync / async) | 83 (77 / 6) | 89 (84 / 5) | 38 (34 / 4) | 0 (0 / 0) | Modern rules heavily rely on sync XHR in page context for cookies/CSRF/GraphQL; **0** existed in Original 2020. |
| `XMLHttpRequest` in `to` | **1** (`[Google_Images]`) | 0 | 0 | 0 | **Not touched by `async_transform.js`**; freezes tab on Google Images pagination (`start=100+`). |
| `fetch()` / `await` keyword in `res` | 4 / 1 | 0 / 1 | 0 / 1 | 0 / 0 | `FLICKR`, `IMDb_mediaindex`, `REDDIT_gallery`, `REDDIT_gallery_ALT` use `.then()`; **0 rules use top-level `await`** (`Postimages|postimg` only uses `await` inside nested `async` methods). |
| `imagus://extension` (`[EXT]` Video.js bridge) | **58** | 63 | 24 | 0 | `content.js:3859-3869` intercepts `imagus://extension` + `this.TRG.IMGS_ext_data` for bundled Video.js HLS/DASH playback (`YouTube`, `Reddit`, `Twitch`, `Instagram`, `Amazon`, `SteamStore_sidebar`, `Bluesky`, `IMDb`, `Xiaohongshu`, etc.). |
| `this.CNT.filename` custom download naming | **11** | 10 | 1 | 0 | Used by `FLICKR`, `INSTAGRAM_*` (5), `PIXIV`, `T.ME_embed`, `TIKTOK`, `X.COM`, `[TUMBLR]`; BAIM must keep `PVI.CNT.filename` → `IMGS_filename` plumbing (`content.js:3848-3850`). |
| Live `PVI` (`this`) coupling: `node` / `TRG` / `find` / `stack` | 100 / 73 / 19 / 7 | 92 / 72 / 10 / 2 | 50 / 30 / 5 / 1 | 14 / 0 / 6 / 0 | Must preserve `this === BAIM.pvi` with `node`, `TRG`, `find`, `stack`, `DIV`, `CNT`, `show`, `album`, `set`, `_preload`, `onMessage`. |
| Live DOM / `window` / `DOMParser` | 60 / 91 / 28 | 57 / 94 / 37 | 33 / 36 / 25 | 5 / 7 / 2 | Rules directly read `document.body.outerHTML`, `document.cookie`, `localStorage`, `DOMParser`. |
| Internal `eval` / `Function` calls inside rules | **3** (`[EXT]`, `Olx.pl\|Olx.ua`, `YOUTUBE`) | 7 | 7 | 2 | `YOUTUBE` compiles cipher/n-sig decoders via `new Function(...)` + `eval(data)`; `Olx` decodes escaped JSON via `eval`. |
| **SMH (`#*_header` / Simple Modify Headers)** | **32** | 32 | 32 | 0 | 32 rules rely on external SMH rules (e.g. `#fb_header`, `#reddit_post_header`, `#instagram_header`, `#instagram_stories_header`, `#ddg_header`, `#imagebam_header`, `#dcinside_header`, `#mp4upload_header`, `#turboimagehost_header`, plus `PIXIV`, `4chan`, `TIKTOK`, `BILIBILI`, `TUMBLR`). |
| Russian-language notes (`note`) | 315 (46.7%) | 427 (51.9%) | 452 (56.9%) | 0 | Bilingual RU/EN notes in RuBoard rules. |

**Hidden Global Runtime Coupling (Critical for BAIM's MV2 Rebrand):**
Auditing all rules for non-`this` extension globals revealed **9 rules** in Reborn (and 4 additional rules in MD) directly referencing extension globals:
- `cfg.*`: `[EXT]`, `iNaturalist`, `INSTAGRAM_html`, `PIXIV`, `X.COM` (read `cfg.hz.hiRes`, `cfg.hz.capWH`, `cfg.keys.hz_open`), plus MD's `DeviantArt` and `[MediaGrabber]` (`cfg.sieve`).
- `Port.send` / `Port.listen`: `[EXT]` (`Port.send({ cmd: 'open', ... })`), `Postimages|postimg` (calls `Port.send({ cmd: 'resolve', id: 9001+, ... })` AND **monkey-patches `Port.listen(...)`, `this.set`, and `this._preload`**!).
- **`platform.firefox` & `app.name` breakage:** `BHPhotoVideo`, `Displate`, `Postimages|postimg` (and MD's `Danbooru`, `Rule34.xxx`, `Rule34gen`) check `platform.firefox` (and `Displate`/`Danbooru`/`Rule34` instantiate `new content.XMLHttpRequest()` when `platform.firefox` is truthy!). In MV2 Imagus/Mod, `platform` was an **object** `{ firefox: true }` and `content.XMLHttpRequest` was Firefox's page-principal XHR. Reborn changed `src/common/app.js:7` to the **string** `"firefox"`, making `platform.firefox` silently `undefined`! In BAIM (MV2), keep `platform` compatible (e.g., `const platform = { firefox: true };` — or handle `platform.firefox` intentionally and test `content.XMLHttpRequest` under MV2) and note that `Postimages|postimg` checks `app.name === 'Imagus mod' && platform.firefox` to select its Firefox album path.

### 1.4 Audit of Reborn's `async_transform.js` & `async_request.js`

Reborn `2026.11.29` introduced an Acorn AST rewriter (`src/background/async_transform.js:1-162`) plus a shadowed `class XMLHttpRequest` shim (`src/content/async_request.js:1-73`) to stop synchronous XHRs from freezing browser tabs (GitHub issue `#64`). Testing it empirically against every rule in all four forks exposes **six concrete flaws**:

1. **Regex trigger misses 4 real sync-XHR rules in `src/data/sieve.json` (and 6 in MD):** `src/content/content.js:49` only invokes `transform_to_async` when `/\bXMLHttpRequest\b[\s\S]+\.open\([^(),]+,[^(),]+,/` matches. Because `[^(),]+` **forbids parentheses** in the 1st or 2nd `.open()` argument, any rule computing its URL with a function call or parenthesized ternary is **skipped** and still runs synchronous main-thread XHR:
   - `APNews`: `x.open('Get','https://cdn.jwplayer.com/v2/media/'+$._.match(/data-media-id="([^"]+)/)[1],false)`
   - `Discogs_2`: `x.open('GET','...'+ ($[3] || $[1]=='release' ? ...),false)`
   - `FACEBOOK_vid`: `x.open('GET',($[1]&&/\/reel\/\d+/.test(location.pathname)?...),false)`
   - `ImageBam`: `x.open('GET','https://www.'+$[1]+($[3] ? $[2]+$[3] : ...)+'#imagebam_header',false)`
   - *(In MD, also `FACEBOOK-h-p` and `PornHub_albums-x-p`.)*
2. **Sync XHR in `to` is completely untouched:** `[Google_Images].to` (`src/data/sieve.json`) performs synchronous `x.open('GET', ..., false); x.send()` on page 2+ (`imgIndex > 0`). Because `to` is compiled via synchronous `Function()` in `PVI.toFunction` (`content.js:1457-1471`), `async_transform` never runs on it.
3. **`async_request.js` swallows network/CORS exceptions (`async_request.js:29-35`):** Real synchronous `xhr.send()` throws `NetworkError` on CORS/DNS/abort failure, which rules like `[TUMBLR]` wrap in `try { x.send(); } catch (e) { return url; }`. Reborn's `async send()` catches the rejection, logs to console, and **resolves to `undefined`** — breaking `try/catch` fallbacks unless `onerror` is set.
4. **Incomplete `XMLHttpRequest` shim (`async_request.js:1-60`):** Exposes `open`, `setRequestHeader`, `send`, `onerror`/`onload`/`onloadend`/`timeout`/`withCredentials` setters, and `status`/`statusText`/`readyState`/`response`/`responseType`/`responseText`/`responseXML` getters — but **omits** `set responseType`, `responseURL`, `getResponseHeader()`, `getAllResponseHeaders()`, `onreadystatechange`, `addEventListener()`, `overrideMimeType()`, and `abort()`. None of the current 77 sync-XHR rules in Reborn hit these today (`shimGaps = 0`), but any upstream rule adopting `x.responseType = 'json'` or `x.responseURL` (redirect resolution) will throw `TypeError` in strict mode or read `undefined`.
5. **AST rewrite blind spots (`async_transform.js:70-144`):**
   - Only tracks `VariableDeclarator` (`const f = () => {}`) and `FunctionDeclaration`, missing `AssignmentExpression` (`f = () => {}`), object methods (`obj.f()`), IIFEs, and higher-order callbacks other than `.map`/`.forEach` (`.filter`, `.reduce`, `.some`, `.every`, `.find`, `.flatMap`).
   - Rewrites `*.send(...)` (except `Port.send`) to `await *.send(...)` without parentheses, which risks precedence bugs if chained, and turns `new Promise(resolve => { ... x.send(); })` (seen in **`IMDb_Video`**) into an `async` Promise executor (`new Promise(async resolve => { ... await x.send(); })`).
   - All 77 sync-XHR `res` rules in `src/data/sieve.json` parse cleanly through Acorn before and after transformation (`asyncTransformOk = 77, fail = 0`), but `Displate`'s `new content.XMLHttpRequest()` would bypass the shadowed `class XMLHttpRequest` if `platform.firefox` becomes truthy in MV2.
6. **Cold-start race (`src/background/service.js:6, 401, 1000-1002`):** `asyncRequest` is populated asynchronously via `fetch("/content/async_request.js")` at module bottom; early `transform_to_async` messages fail with `"Async request code not loaded"` and silently fall back to synchronous XHR (`content.js:3840-3843`). (BAIM's persistent MV2 background + startup gate eliminates this.)

### 1.5 `_`-Prefixed User Rules & Versioning Fields

| Mechanism | Original `0.9.8.74` | Imagus Mod `0.10.16` | Imagus Reborn `2026.11.29` | MD `2026.12.02.1` |
|---|---|---|---|---|
| **Version / Date metadata** | `info.json`: `{"sieve_ver": 1599402110031}` (epoch ms) fetched from `tiny.cc/Imagus-sieve-info` (Chrome only; stripped in AMO). | `info.json` (stale `1599402110031`) + `SieveUI.js:176-179, 339` supports top-level `"date": "YYYY-MM-DD"` string (absent in bundled `sieve.jsn`). | First rule `"2026-11-15": { "link": "^sieve_date$", "note": "" }` + `sieveUpdateLast` / `sieveUpdateNext` in `storage.local` + `api.github.com` latest commit date (`SieveUI.js:770-793`). | No date sentinel in bundled July 2026 JSON; uses `sieveUpdateLast` + `If-Modified-Since` HTTP header (`service.js:189-199`). |
| **User-rule preservation convention** | Only rules placed **above `dereferers`** (`background.js:43-55`: `if (rule === 'dereferers') break`). Moving or renaming `dereferers` breaks it. | Explicit per-rule checkbox `"Keep"` stored in `cfg.modlist` (`background.js:38-60`, `SieveUI.js:479, 622-661`), with side-by-side `SieveUI.compare()` conflict UI. | **`_`-prefix convention** (`service.js:140-144`): rules starting with `_` are kept and hoisted to top; non-`_` custom rules are **deleted**, edits to stock rules are **overwritten**. | Same `_`-prefix logic as Reborn (`service.js:251-270`). |
| **Disabled (`off`) state on update** | Overwritten (lost). | Preserved only for rules in `modlist` (`background.js:49`). | Copied for all matching keys (`merged[key].off = curSieve[key].off`, `service.js:151-155`) — **BUG:** copies `undefined` over newly-disabled upstream rules (`off: 1`), unintentionally re-enabling dead/alternative rules! | Same `off` bug as Reborn (`service.js:264-268`). |

---

## 2. Rule Counts, Overlap, Conflicts & Popular-Site Audit

### 2.1 Pairwise Overlap Matrix

Because RuBoard renamed hundreds of rules between 2024 (`-p`/`-x`/`-b`), July 2026 (`-g`/`-h`/`-m`/`-q`/`-s`/`-p`/`-x`), and November 2026 (clean names + `##` note tags), raw exact-name matching dramatically understates overlap. Both **exact-name** and **normalized-name** (stripping `R_`/`O_`, `[...]`, trailing `-x`/`-p`/`-g`/`-h`/`-m`/`-q`/`-s`/`-b`, parens, and Cyrillic `С`) metrics are shown below (comparing functional fields, ignoring `note`):

| Source A → Target B | A Rules | Exact Name Overlap (Same / Diff) | Normalized Name Overlap (Same / Diff) | Unique to A (Norm) | Key Interpretation |
|---|---:|---:|---:|---:|---|
| **Reborn → MD** | 674 | 197 (156 / 41) | **590 (454 / 136)** | 84 | 87.5% of Reborn rules exist in MD; 136 were updated between Jul–Nov 2026; 84 are brand-new or renamed (`PATREON`, `Discord_album`, `REDDIT_Avatar`, `INSTAGRAM_image`/`redirect`, `[Resize]`, `[CAPCHA]`, `[Video_formats]`, `SteamCommunity`, `Odysee`, `SoundCloud`, `Costco`, `Zillow`, `X.COM_t.co`, etc.). |
| **MD → Reborn** | 823 | 197 (156 / 41) | **590 (454 / 136)** | **233** | Of MD's 233 unmatched names: **143 are `-x` NSFW rules** (129 zero domain overlap, including `DeviantArt`, `Danbooru`, `Gelbooru`, `RedGIFs`, `E-Hentai`), ~35 are renamed equivalents (`FLICKR_albums`→`FLICKR`, `Defense.gov`→`War.gov`, `GetCloudApp`→`Zight`, `Communities.win`→`Scored.co`, `[Extension]`→`[EXT]`), and ~55 are genuinely pruned/stripped SFW rules (`Civitai`, `Newgrounds`, `imgbox`, `iFixit`, `NASA`, `Mobygames`, `Trakt.tv`, `[MediaGrabber]`, plus dead `AnandTech`, `ASK.fm`, `Nuum.ru`, `Omegle_logs`). |
| **Reborn → Mod `0.10.16`** | 674 | 360 (235 / 125) | **472 (287 / 185)** | 202 | Exact-name overlap is *higher* than MD (360 vs 197) because Reborn removed `-h`/`-g`/`-s`/`-p` suffixes added in 2025–2026! 185 matched rules evolved substantially since Feb 2024; 202 are new since Mod `0.10.16`. |
| **Mod `0.10.16` → MD** | 795 | 228 (171 / 57) | **621 (418 / 203)** | 174 | MD (Jul 2026) supersedes Mod (Feb 2024) on all 203 divergent rules and pruned 174 dead/obsolete 2024 rules (46 were already tagged `-b` broken in Mod). |
| **Orig Mirror → Reborn** | 348 | 11 (4 / 7) | **129 (48 / 81)** | 219 | 97 of Original's unique rules match zero domains in Reborn+MD — almost all dead 2010–2020 services (`twitpic`, `tinypic`, `vine`, `gfycat`, `streamja`, `radikal.ru`, `piccy.info`, `panoramio`, `mobypicture`, `newtumbl`, `gawker`, `fotki`). |

> **Critical Discovery — Why Reborn Has 148 Fewer Rules Than MD:**
> Comparing Reborn's `src/data/sieve.json` (`2026-11-15`, 675 keys, 739 KB) against live `kuzn123/Imagus-Sieve-RuBoard/master/update.txt` (`2026-12-01`, 955 KB) proves that **`kuzn123` did NOT drop NSFW rules** — `DeviantArt`, `DeviantArt_sta.sh`, `E-Hentai|Exhentai`, `e621|e926|e6ai`, `BUNKR`, `CivitAI`, and `[MediaGrabber]` (`off: 1`) are all still present in upstream `update.txt`. **`hababr` manually filtered them out** when bundling `src/data/sieve.json` (`9651ac8`), likely for CWS/AMO compliance — but left `defaults.json:104` pointing directly at the unfiltered `update.txt`, so Reborn immediately overwrites its SFW bundle with the full unfiltered upstream sieve on first launch (`service.js:304-305`).

### 2.2 Popular Sites Comparison (36 Major Sites)

Every site below was inspected at the rule-code level across all four forks (`analyze-forks.mjs --sites` + targeted code inspection). **Verdict legend:** `Reborn` = Nov 2026 rule wins; `MD (rescue)` = Reborn stripped it, MD/upstream has the active modern rule; `Tie (Reborn = MD)` = identical functional body; `Broken/Caveat` = requires BAIM fix.

| # | Site | Reborn (`2026-11-15`) | MD (`Jul 2026`) | Mod `0.10.16` (`Feb 2024`) | Orig (`2020`) | Winner & Technical Reason |
|---|---|---|---|---|---|---|
| 1 | **Reddit** | 8 rules: `REDDIT_gallery` (`fetch`), `REDDIT_gallery_ALT` (OFF), `REDDIT_post` (2 KB XHR), `REDDIT_video` (HLS+`packaged-media`), `REDDIT_media` (2.8 KB), `REDDIT_gifs`, `REDDIT_thumbs`, `REDDIT_Avatar` | 6 rules (older `gallery`/`post`/`video`/`gifs`, no `Avatar`) | 7 rules (split `Old.REDDIT_*` / `REDDIT_v.redd.it`) | 6 rules (`[vi].redd.it` DASH only, `redditbooru`) | **Reborn** — handles new Reddit `packaged-media.redd.it`, `blob:` video thumbs, avatars, updated post/gallery JSON (`fetch` + `#reddit_post_header`). |
| 2 | **Imgur** | `IMGUR`, `IMGUR-set`, `IMGUR.io_redirect` | Identical (`-h` suffix) | Older `IMGUR-set` (no `img` match / `loop`) | Older `imgur` (`to` 252B vs 568B), no `imgur.io` | **Tie (Reborn = MD)** — modern `imgur.io` redirect, `.gifv`/`.mp4` handling, album `img` loop. |
| 3 | **X / Twitter** | `X.COM` (14.3 KB `res`, XHR+`CNT.filename`, `api.vx/fxtwitter` fallback, `video-s.twimg`), `X.COM_t.co`, `Sotwe` | `X.COM-h-p` (12.5 KB `res`, older `img`/`to`, no `Sotwe`/`t.co`) | Legacy `TWITTER_ext-p` (4.3 KB) + broken 2020 `TWITTER-p` | Broken 2020 `twitter` + dead `nitter` | **Reborn** — newest GraphQL + `vx`/`fxtwitter` fallback, `video-s.twimg.com`, `images_only` toggle, `CNT.filename`, `Sotwe`. |
| 4 | **Instagram** | 10 rules: active `INSTAGRAM_html` (1.4 KB+`fn`), `INSTAGRAM_image`, `INSTAGRAM_redirect`, `INSTAGRAM_Stories` (1.9 KB), `Imginn` + 5 OFF fallback APIs | 8 rules (older `html` 959B without `fn`, older `Stories` 603B, no `image`/`redirect`) | 5 rules (outdated `pub_api_a1` active; broken endpoints) | Broken 2020 `query_hash` GraphQL | **Reborn** — active `INSTAGRAM_html` + new `INSTAGRAM_image` + `INSTAGRAM_redirect` + rewritten `Stories` (note: relies on `#instagram_header` SMH for external links). |
| 5 | **YouTube** | `YOUTUBE` (15.6 KB `res`, HLS/EXT, `returnyoutubedislike`, `2.20251212` client), `GoogleContent\|YouTube_Gallery`, `redirect`, `clip_redirect` | `YOUTUBE-h-q-p` (13.0 KB `res`, older player params) | `YOUTUBE` (8.4 KB `res`, outdated cipher/API) | Static `ytimg` thumbnail only (`0.jpg`) | **Reborn** — current `youtubei/v1/player` + HLS Video.js + Shorts/Clips/Live support (`disable_on_thumbs = true` default). |
| 6 | **Flickr** | Unified `FLICKR` (`url` 3.6 KB, `res` 3.6 KB, `fetch` + `CNT.filename`, handles photos + groups + albums) | Split `FLICKR-g` (672B) + `FLICKR_albums-g` (886B) | Static API key `Flickr` + `Flickr_albums` | 96B `res` with dead static API key | **Reborn** — consolidated rewrite supporting albums, groups, `fetch()`, dynamic site key, and `CNT.filename`. |
| 7 | **DeviantArt** | **MISSING** *(stripped by `hababr` SFW filter!)* | `DeviantArt-g-x-q-p` (27 KB `res` + `CNT.filename`) + `DeviantArt_sta.sh` | Older `DeviantArt-x` (13.7 KB, no `fn`) | Broken 2020 `__INITIAL_STATE__` | **MD / Upstream (RESCUE!)** — live `update.txt` still has `DeviantArt` & `DeviantArt_sta.sh`; Reborn accidentally dropped a top-10 art site. |
| 8 | **Pinterest** | `PINTEREST` (`res` 4.1 KB, `to` 1.4 KB, Relay + `__PWS_INITIAL_PROPS__`, optional trailing `/`, `addCss()`) | `PINTEREST-g` (`res` 3.8 KB, `to` 636B, requires trailing `/`) | `Pinterest` (573B `__PWS_DATA__`, broken) | `img`-only `to` (383B), no video pins | **Reborn** — handles Pinterest's Relay JSON format (`__PWS_RELAY_REGISTER`), video pins, and links without trailing slash. |
| 9 | **Tumblr** | `[TUMBLR]` (`res` 1.3 KB, XHR upgrade + `CNT.filename`), `TUMBLR_video` | `[TUMBLR]-g-p` (`res` 1.05 KB, no `CNT.filename`) | Legacy `api_key` `res` (443B, no hi-res `/s999999999/` upgrade) | 2020 `api_key` (no NPF `body` srcset upgrade) | **Reborn** — adds `CNT.filename`, upgraded NPF srcset resolution; cleanly transforms via `async_transform.js` (`mapAsync`). |
| 10 | **Wikipedia / Wikimedia** | `Wikimedia` (`res` JS 272B, sorts `<source data-width>` videos + images), `WikiArt` | `Wikimedia-g` (210B JS), `WikiArt-g-p` | `Wikimedia` (regex `res` only), `WikiArt-p-b` (broken) | Regex `res`, old `fullImageLink` | **Reborn** — JS `res` picks highest-resolution non-OGG video stream + hi-res thumb/SVG fallback; fixed `WikiArt`. |
| 11 | **GitHub** | `GITHUB` (`blob` → `raw`, `avatars*.githubusercontent`, `camo.githubusercontent` guard) | Identical | Missing `camo.githubusercontent` guard | Missing `camo` guard | **Tie (Reborn = MD)** — handles `github`/`gitlab` blobs, avatars, and avoids mangling `camo` proxy URLs. |
| 12 | **Google Images** | `[Google_Images]` (`to` 3.9 KB: `udm=2`, `tbm=isch`, SERP image pack, `1.org`, page 2+ pagination), `GOOGLE_Images_legacy` | `[Google_Images]` (`to` 2.2 KB, no pagination/1.org, older `res`) | `[GOOGLE_Images]` (1.5 KB, pre-`udm=2` broken) | 2020 `GoogleImages` (completely broken) | **Reborn (with caveat)** — only version supporting modern `udm=2` + `data-docid` SERP packs + pagination; **caveat:** page 2+ uses sync XHR inside `to`. |
| 13 | **Bing** | `BING` (`mediaurl` fast-path + `detailV2` + XPath `@m`) | Identical | Identical | Identical | **4-way Tie** — stable rule since 2020 (note: Reborn's `skip_resolve` async `onMessage` bug `#24` breaks 2nd hover until engine fixed). |
| 14 | **DuckDuckGo** | `DuckDuckGo` (`url` JS + 859B XHR `i.js` API + `#ddg_header`) | Identical | Legacy `<script>` injection into DOM (CSP-broken!) | Only `fb-g+-ddg-proxy` | **Tie (Reborn = MD)** — avoids Mod's CSP-violating inline `<script>` injection (note: needs `#ddg_header` / Referer). |
| 15 | **4chan** | `4chan` (full 9.5 KB `res`: thread albums via `a.4cdn.org/*.json`, captions, sounds, `img` fallback) | `4chan-p` (`img`-only 25B `to`, no thread albums) | `4chan` (`img`-only 21B `to`) | `4chan` (`img`-only 21B `to`) | **Reborn** — massive upgrade adding full thread-album browsing via official 4cdn JSON API. |
| 16 | **ArtStation** | `ArtStation` (`/projects/<id>.json` API, 489B JS) | Identical (`-g`) | Identical | Older 418B JS | **3-way Tie (Reborn = MD = Mod)** — stable JSON API rule. |
| 17 | **Pixiv** | `PIXIV` (`ajax/illust/$2`, 588B JS, `low_resolution_first` + `CNT.filename`) | `PIXIV-g-x-q-p` (575B JS, minor diff) | Older 261B JS (`loop=1`, no `fn`/quality toggle) | Identical to Mod | **Reborn** — cleanest modern rule (requires `Referer: https://www.pixiv.net/` header for `i.pximg.net`). |
| 18 | **Steam** | 4 rules: `Steam`, `SteamCommunity`, `SteamStore` (253B JS `gamehighlight_d`), `SteamStore_sidebar` (4.5 KB HLS/EXT) | 3 rules (older `SteamStore` 87B, older `sidebar` 2.9 KB, no `SteamCommunity`) | 2 rules (`SteamPowered`, `SteamPowered_store`, no sidebar/video) | 2 rules (old Akamai/Edgecast CDN list) | **Reborn** — adds `fastly`/`shared.steamstatic`, `SteamCommunity`, and HLS trailers in `SteamStore_sidebar` (note: `#75` Video.js CSP worker bug is an engine issue). |
| 19 | **Amazon** | `AMAZON` (`res` 4.5 KB HLS/EXT product galleries + video + `img` hi-res strip) | `AMAZON-s` (almost identical, 5B diff) | `AMAZON` (283B old `'initial':` scraper, broken) | `img`-only (no product links) | **Reborn** — full product page gallery + video extraction across 15+ Amazon TLDs. |
| 20 | **eBay** | `EBAY` (`res` 1.0 KB XHR `mediaList` JSON + error retry cache) | `EBAY-s` (820B `max-width:64px` HTML scraper, brittle) | Identical to MD | Broken 2020 `PicturePanelPH` | **Reborn** — switched to `mediaList` JSON extraction with fallback fetch when SSR omits gallery. |
| 21 | **TikTok** | `TIKTOK` (1.4 KB `res`, `CNT.filename`, carousel `.swiper-wrapper`, `tiktokcdn` `img` + `embed/v2`), `UrleBird_TikTok` | `TIKTOK-p` (1.1 KB, no carousel/`fn`) | Broken `AppContext` JSON (868B) | Broken `pageProps` (320B) | **Reborn** — supports photo carousels, `tiktokcdn`, `v[tm]` short links, and `CNT.filename`. |
| 22 | **Twitch** | `TWITCH`, `TWITCH_Сlips` (1.3 KB GQL), `TWITCH_Video&Live` (1.8 KB HLS/EXT) | `TWITCH`, `TWITCH_clips-q` (1.28 KB, older GQL hash), `TWITCH_Video&Live` | No `Video&Live`; older `TWITCH_clips` | Dead `clips-media-assets` regex | **Reborn (fix name)** — updated GQL clip query (May 2026 fix) + live/VOD HLS; **fix Cyrillic `С` in `TWITCH_Сlips`**. |
| 23 | **Facebook** | `FACEBOOK` (702B async XHR + `#fb_header`), `FACEBOOK_vid` (1.1 KB XHR + reels), `FACEBOOK_fb-g_ddg-proxy` | `FACEBOOK-h-p` (669B), `FACEBOOK_vid-h-p` (1.5 KB HLS/EXT) | Broken 2020 `FACEBOOK` + broken `-b` `og:video` | Broken 2020 | **Reborn (with fix)** — fresher `FACEBOOK` + Reels support; **caveat:** `FACEBOOK_vid` misses `async_transform` regex trigger! |
| 24 | **Bluesky** | `Bluesky\|Bsky` (636B `res` HLS/EXT + 286B `to` multi-image carousel album) | `Bluesky\|Bsky` (502B `res`, single-image `to`) | Missing | Missing | **Reborn** — adds carousel album support via `bsky_album/` synthetic loop + `public.api.bsky.app` XRPC. |
| 25 | **Discord** | `Discord_profile` (`size=4096`) + `Discord_album` (`cdn.discordapp.com/attachments/` multi-image) | `Discord_profile` only | `Discord_profile` only | `cdn.discordapp` profile only | **Reborn** — adds `Discord_album` for multi-attachment messages. |
| 26 | **Vimeo** | `VIMEO` (`link` fixed `^(\w+\.)?` instead of `^(.*\.)?`, 1.66 KB JS) | `Vimeo-h` (unbounded `^(.*\.)?` regex) | Identical to MD | Older 1.5 KB JS | **Reborn** — tightened host regex + updated config parser. |
| 27 | **Bilibili** | `BILIBILI` (adds `m.bilibili.com` mobile support, 318B JS) | `BILIBILI` (desktop only, 270B) | Missing | Missing | **Reborn** — supports mobile links + highest-width DASH stream. |
| 28 | **VK** | `VK` (4.6 KB XHR, `vk.ru` + `vk.com`, albums/docs/pfp), `VK_video`, `VK_Play`, `Userapi` | `VK-h`, `VK_video-h-q`, `VK_Play`, `Userapi_CDN` | Legacy `al_photos.php` (693B) | Legacy 2020 `al_photos.php` | **Reborn (fix ReDoS)** — supports `vk.ru` domain migration + modern API; **must fix `(?:\d+,?)+` ReDoS in `img`**. |
| 29 | **Danbooru / Gelbooru** | **MISSING** *(stripped by `hababr`)* | `Danbooru.Donmai.us-x-p` (372B XHR + `content.XMLHttpRequest`), `Gelbooru\|Hypnohub-x-p` | Older `Danbooru` (no same-origin XHR), same `Gelbooru` | `gelbooru` only (missing `itemprop`) | **MD / Upstream (optional/NSFW)** — present in live `update.txt`; note `Danbooru` uses `platform.firefox ? new content.XMLHttpRequest()`. |
| 30 | **RedGIFs** | **MISSING** *(stripped by `hababr`)* | `REDGIFs-x-p` + `REDGIFs_gallery-x-p` (954B XHR) | `REDGIFs\|Gfycat\|Gifdelivery-x` (includes dead Gfycat) + older gallery | Dead `gfycat` | **MD / Upstream (RESCUE for Reddit)** — ubiquitous on Reddit; live `update.txt` maintains it, while Reborn's strip broke RedGIFs out-of-the-box until first update. |
| 31 | **Streamable / Giphy / Tenor** | `Streamable`, `Giphy` (`og:video:secure_url`), `Tenor` (`og:video` + `.gif`) | Identical | Older `Giphy` JS (broken), older `Tenor` (`image_src`) | Older `Giphy`, no `Tenor` | **Tie (Reborn = MD)** — modern `og:video` extraction for Giphy/Tenor. |
| 32 | **IMDb / TMDb** | `IMDb` (9.3 KB XHR+HLS/EXT, same-origin XHR bypass), `IMDb_Video`, `IMDb_mediaindex`, `TheMovieDB` | Older `IMDb` (8.7 KB, no same-origin XHR), no `TheMovieDB` | Older `IMDb` (8.7 KB), no `TMDb` | `TMDb` only (no `IMDb`) | **Reborn** — newest IMDb (handles WAF via same-origin XHR) + restored `TheMovieDB`. |
| 33 | **Patreon / CivitAI** | `PATREON` (new!); **CivitAI MISSING** *(stripped by `hababr`)* | **Patreon MISSING**; `Civitai-g-q` (1.1 KB `api/v1` + `original=true`) | No Patreon; older `Civitai` (328B) | Neither | **Merge:** Take `PATREON` from **Reborn** + rescue `CivitAI` from **MD / live `update.txt`**. |
| 34 | **Weibo / Xiaohongshu** | `WEIBO` (1.2 KB `ajax/statuses/show` + album), `Xiaohongshu\|RedNote` (adds `rednote.com`) | Same `WEIBO`, `Xiaohongshu` (no `rednote.com`) | `img`-only `Weibo`, no Xiaohongshu | `img`-only `weibo` | **Reborn** — adds `rednote.com` domain alias + full Weibo album/video API. |
| 35 | **Medium / LinkedIn** | `Medium` (374B JS `to`), `LinkedIn` (`media.licdn.com/mpr/mpr/shrink` — **DEAD**) | Same `Medium`, `LinkedIn-b` (marked broken) | `img`-only `Medium`, `LINKEDIN-b` | Same dead `linkedin` | **Reborn for Medium (fix ReDoS)**; **Drop/replace `LinkedIn`** (unchanged dead regex since 2018; MD/Mod even tagged it `-b`). |
| 36 | **Newgrounds / SoundCloud / AliExpress / E-Hentai** | `SoundCloud` (restored!), `ALIEXPRESS` (1.6 KB XHR); **Newgrounds & E-Hentai MISSING** | `Newgrounds-g`, `ALIEXPRESS-s` (identical), `E-Hentai\|Exhentai-x-q-p`; no `SoundCloud` | `Newgrounds`, `SoundCloud`, older `ALIEXPRESS`, older `E-Hentai` | `Newgrounds`, `SoundCloud`, broken `aliexpress`, legacy `e-hentai` | **Reborn + rescue `Newgrounds`** (mainstream art/animation site, non-`-x` in MD); `E-Hentai` stays in full/NSFW profile (note MD's `hardenEhentaiChainState` addresses `this._eh_images` cross-gallery leak, better solved at engine level via `BT-01`). |

### 2.3 Dead, Broken & Hazardous Rules Audit

1. **Defunct services already pruned in Reborn `2026.11.29` (do NOT import from older forks):**
   - `Original` retains dead `twitpic` (2014), `tinypic` (2019), `panoramio` (2016), `vine` (2017), `mobypicture`, `gfycat` (Sep 2023), `streamja` (2023), `streamye`/`streamwo`/`streamgg`, `radikal.ru` (Mar 2022), `nitter`, `fb-g+-ddg-proxy` (Google+).
   - `Mod 0.10.16` still carries `Streamja`, `ASK.fm` (Dec 2024), `AnandTech` (Aug 2024), `GetCloudApp|cl.ly-b`, `Gfycat`, plus **46 `-b` (broken)** rules.
   - `MD` still carries `ASK.fm`, `AnandTech`, `Nuum.ru-h` (Jun 2025), `Omegle_logs` (Nov 2023), `GetCloudApp|cl.ly-h` (rebranded to `Zight` in Reborn), and 3 `-b` rules (`Celeb.gate-x-b`, `LinkedIn-b`, `ShutterStock-g-b`).
2. **Dead / degraded rules still present inside Reborn `src/data/sieve.json`:**
   - **`LinkedIn`:** `^(media\.licdn\.com/mpr/mpr/)shrink[^/]+/` — obsolete LinkedIn CDN format retired ~2018 (tagged `-b` in MD & Mod; stripping `-b` hid its broken status!). Candidate to prune or rewrite for `media.licdn.com/dms/image/`.
   - **`ShutterStock`:** Unanchored `link`/`img`: `shutterstock.com/.*` (matches any URL containing `shutterstock.com/`, runs sync XHR, previously `-b` in MD/Mod, author note warns partial breakage).
   - **`Vidble`:** Legacy `http://` image host (`vidble.com`), unreliable/defunct.
   - **Cloudflare-gated external links (documented in rule notes):** `Gofile.io`, `TurboImageHost`, `Yarn.co` fail on external links due to CF challenges.
   - **`[MediaGrabber]` (present `off: 1` in MD, Mod, and live `update.txt`; omitted from Reborn's bundled file):** Its `url` script dynamically compiles **all active `img` regexes in `cfg.sieve` into one concatenated mega-RegExp** (`new RegExp(cfg.sieve.filter(...).map(i => i.img?.source).join(")|(?:"))`) and fires background fetches on virtually every link containing `img`, `pic`, `photo`, `i`, `g`, `view`, `media`, `watch`, etc. — causing severe false-positive traffic and amplifying every ReDoS pattern in the sieve. **BAIM should never enable or bundle `[MediaGrabber]` by default.**
3. **Empirically verified catastrophic ReDoS rules in `src/data/sieve.json`:**
   Tested in Node v26.13.1 (V8 Irregexp; SpiderMonkey's Irregexp engine uses the same backtracking core) against short adversarial non-matching inputs:

| Rule & Field | Vulnerable Subpattern | Adversarial Input Length | Unfixed Time | Fixed Subpattern | Fixed Time | Speedup |
|---|---|---:|---:|---|---:|---:|
| **`[Cloudinary]` (`img`)** | `(?:(?:[eghloqrtuwxyz]\|...)_[^,/]+,?)+` *(optional `,?`)* | 110 chars (`"e_a".repeat(24)`) | **127.6–710.4 ms** *(freezes tab >45s at 30 reps)* | `<tok>(?:,<tok>)*` *(mandatory comma)* | **0.004 ms** | **31,910×** |
| **`VK` (`img`)** | `(?:\d+,?)+` (×2) & `(?:(\d+x\d+),?)+` *(optional `,?`)* | 70 chars (`"1".repeat(28)`) | **62.73 ms** | `\d+(?:,\d+)*` & `(\d+x\d+)(?:,(\d+x\d+))*` | **0.263 ms** | **238×** |
| **`Medium` (`link`)** | `(?:[\w-]+-)+` *(hyphen `-` inside `[\w-]`)* | 40 chars (`"-".repeat(28)`) | **20.76 ms** *(freezes tab >30s at 38 hyphens)* | `(?:[A-Za-z0-9_]+-+)+` *(disjoint)* | **0.036 ms** | **577×** |

   By contrast, MD's `isSafeRegex()` (`src-mv3-overlay-firefox/background/service.js:306-315`) returned **`true` (safe) on all three rules** and flagged **0 / 674** rules in Reborn because `/(\\[.*\\]\*){2,}/` is double-escaped inside a regex literal and `/(\.\*){2,}/` only checks adjacent `.*.*`.

---

## 3. Update Channels, Trust Model & User-Edit Survival

### 3.1 Community Update Channels Inventory (Verified 2026-12-06)

| Channel / URL | Used By | Status (2026-12-06) | Cadence | Maintainer & Governance | Integrity & Risks |
|---|---|---|---|---|---|
| `https://raw.githubusercontent.com/kuzn123/Imagus-Sieve-RuBoard/master/update.txt` | Reborn (`defaults.json:104`), MD (`defaults.json:122`), Mod `0.10.15`/`0.10.16` (`defaults.jsn:167`) | **LIVE** (`HTTP 200`, 954,620 B, `2026-12-01` `aa7abe3`) | **Clockwork bi-monthly** (1st & 15th of every month; 128 commits; occasional hotfixes like May 17 / Jun 5) | **Single maintainer:** `kuzn123` (`u/Kenko2` on `r/imagus` & `forum.ru-board.com/topic.cgi?forum=5&topic=50874`), aggregating rules from community contributors (`Imagus_fan`, `imqswt`, `64h`, `illogikally`, `R500N`, `hababr`, etc.). | **No LICENSE**, 0 forks, no PR review, no CI syntax/ReDoS check, no release tags, no signatures/checksums. Single GitHub account compromise = arbitrary JS execution on every hovered site for all users! |
| `https://cdn.jsdelivr.net/gh/kuzn123/Imagus-Sieve-RuBoard@master/update.txt` | MD fallback mirror (`service.js:126-133`) | **LIVE** (`HTTP 200`, byte-identical to raw GitHub) | Mirrors `master` (CDN cache TTL) | Same upstream (`kuzn123`), delivered via jsDelivr CDN | Avoids GitHub raw 429 rate limits; adds a second third-party trust anchor (jsDelivr CDN) with no subresource signature. |
| `https://api.github.com/repos/kuzn123/Imagus-Sieve-RuBoard/commits?per_page=1` | Reborn `SieveUI.checkUpdate()` (`SieveUI.js:778`) | **FRAGILE** — returned **`HTTP 403` rate limit exceeded** during our live test! | Unauthenticated API (60 req/hr/IP) | GitHub REST API | Breaks behind shared/NAT/VPN IPs; checks repo-wide latest commit rather than `update.txt`; lacks `try/catch` for network failures. |
| `https://raw.githubusercontent.com/wvxwxvw/Imagus_sieve_RuBoard/master/updated.txt` | Legacy Mod pre-migration (`background.js:736`) | **ARCHIVED / STALE** (MIT license, 401 commits) | Frozen | `wvxwxvw` | Obsolete `R_`/`O_` era rules; do not use. |
| `https://tiny.cc/Imagus-sieve` & `https://tiny.cc/Imagus-sieve-info` | Original Chrome Web Store (`difference-to-chrome-store.diff:65`), `update_sieve.sh` in Orig & Mod | **DEAD** (`Imagus-sieve` redirects to Google Drive `0Bx8fnUCX4W2ITTJ2OGNHbndTUFE` → **HTTP 404**; `Imagus-sieve-info` returns Tinycc HTML) | Dead since Sep 2020 (`1599402110031`) | Deathamns (inactive since 2020) | URL shortener link-rot / takeover hazard (`amibeingpwned.com` flagged it explicitly as medium risk). |
| `r/imagus` bi-monthly threads (`pixeldrain` / `files.fm`) + Ru-Board thread | Manual downloaders | **LIVE** (1st & 15th) | Bi-monthly | `u/Kenko2` | Bundles **SIEVES + `SimpleModifyHeader_*.conf` + uBO filters + `CHANGES_YYYY.MM.DD`**; not machine-consumable for auto-updates. |

### 3.2 Trust, Security & Mozilla AMO Policy Reality

Executing JavaScript inside sieve rules (`411/674` rules, `61%`) fetched from a remote URL creates **two interlocking problems** that BAIM must address explicitly (answering `#35` U2 & U3):

1. **Supply-Chain Threat Model (MD's open F-02):** As MD's `knowledge.md:1317-1320` rightly noted, HTTPS + an 8 MiB size cap bound *transport* and *memory*, **not code integrity**. If `kuzn123`'s GitHub account is compromised — or a malicious rule is accepted from a forum post — every user with auto-update enabled runs attacker JS with full page DOM, `document.cookie`, `localStorage`, and (in MV2!) **cross-origin `<all_urls>` XHR/fetch privileges**.
2. **Mozilla Add-on Policies (effective Dec 1, 2026, fetched live from `extensionworkshop.com`):**
   - **Applies to ALL signed add-ons** (*"All Listed and Self-distributed Add-ons are subject to these policies"*).
   - **§4.2 Development Practices:** *"Add-ons must be self-contained and not load remote code for execution."*
   - **§5 User Scripts:** *"Usage of the `userScripts` API is allowed for user script managers only... cannot be used to extend or modify the functionality of the user script manager itself."* (This validates BAIM's MV2 decision and exposes Reborn's AMO listing risk.)
   - **Historical precedent:** Original Imagus `0.9.8.74` explicitly stripped remote sieve updating (`case "update_sieve"`, `SIV_BUTT_UPD`, `tls_sieveAutoUpdate`, and `tiny.cc/Imagus-sieve-info`) from its Firefox AMO build (`difference-to-chrome-store.diff:29-106`) to comply with Mozilla's remote-code ban.

### 3.3 How User Edits Survive Updates Across All Four Forks

| Dimension | Original `0.9.8.74` | Imagus Mod `0.10.16` | Imagus Reborn `2026.11.29` | MD `2026.12.02.1` |
|---|---|---|---|---|
| **Auto-update cadence** | Disabled on AMO; 15 days on Chrome via `info.json` | **Broken!** Checks *local* `info.json` (`1599402110031`), so `lastCheck < check.sieve_ver` is always `false` (`background.js:767-780`); upgrade migration at `L733` also throws `ReferenceError: sieveRepository is not defined` in strict mode. | Weekly (`7d`), checked hourly via `chrome.alarms`. **Cold-start bug (`service.js:748`):** reads `cachedPrefs.tls?.autoUpdateSieve` before `updatePrefs()` completes, skipping update while still bumping `sieveUpdateNext` by +7d. | Same weekly alarm & cold-start bug (`service.js:1540-1563`), plus mid-scan deferral (`if (scanInProgress)`), 10s timeout, 3 retries + `jsDelivr` fallback, `If-Modified-Since`/304. |
| **Custom user rules** | Kept **only if positioned above `dereferers`**. | Kept **only if manually marked "Keep"** (`cfg.modlist`) + `hz_sievekeepadv` enabled (`SieveUI.js:959-966`). | Kept **only if name starts with `_`** (`service.js:141`). Any custom rule without `_` is **silently deleted**! | Same as Reborn (`service.js:254`). |
| **In-place edits to stock rules** | **Silently overwritten.** | Preserved if in `modlist`; shows `SieveUI.compare()` side-by-side editor (user manually deletes duplicate entry). | **Silently overwritten** on next update (no warning on auto-update). | **Silently overwritten.** |
| **Disabled (`off`) state** | **Lost.** | Kept only for `modlist` rules. | Copied unconditionally (`merged[k].off = curSieve[k].off`) — **bug:** re-enables rules upstream newly disabled (`off: 1`). | Same bug (`service.js:266`). |
| **Rule ordering** | Custom rules above `dereferers` keep order; stock rules reset. | Reset to upstream order. | `_`-prefixed rules forced to top; stock order reset. | Same as Reborn. |
| **Validation & corruption protection** | `JSON.parse` only. | `JSON.parse` only. | `response.json()` only; **P0 save wipe (`options.js:366` → `service.js:296`):** blank/duplicate rule name causes `prepareRules()` to return `null`, stringifying `"null"` and **wiping all 675 rules**! | HTTPS + post-redirect HTTPS + 8 MiB cap (missing `body.cancel()` on header reject) + root object check + `validRuleCount > 0` + `cacheSieve` regex compile + broken `isSafeRegex` + mismatched `D-1` E-Hentai patch key. |

---

## 4. Concrete Recommendations for BAIM

### 4.1 What to Bundle & Reproducible Build Pipeline

**Recommendation:** Do **not** blindly vendor Reborn's SFW-stripped `src/data/sieve.json` as-is, and do **not** pull live `update.txt` blindly at runtime on fresh install. Instead, ship a **curated, deterministically built `src/data/sieve.json`** generated at build/release time by a reproducible script (prototyped in `docs/research/sieve-tools/merge-sieve.mjs`), using the latest `kuzn123/Imagus-Sieve-RuBoard` commit as base plus a small, version-controlled BAIM overlay:

1. **Base:** Latest `kuzn123/Imagus-Sieve-RuBoard/master/update.txt` snapshot pinned by exact Git commit SHA (e.g., `2026-12-01` `aa7abe3`, newer than Reborn's `2026-11-15` `8670155`).
2. **Curated SFW / Mainstream Selection (no accidental deletions):**
   - Keep BAIM's default bundled sieve **SFW-friendly** for AMO listing hygiene (filter out explicit adult-only `##*X` rules by default — or document an explicit build flag `--profile=sfw|full`), **WITH an explicit mainstream allowlist** so major general-purpose sites are NEVER accidentally dropped as Reborn did: **`DeviantArt`**, **`DeviantArt_sta.sh`**, **`Newgrounds`**, **`CivitAI`**, **`PIXIV`**, **`DLsite`**, and **`REDGIFs`** / **`REDGIFs_gallery`** (ubiquitous on Reddit).
   - **Never bundle `[MediaGrabber]`** (mega-RegExp false-positive/ReDoS hazard).
3. **Deterministic BAIM Hygiene Overlay (`applyKnownHygieneFixes` + patch JSON):**
   - **ReDoS patches:** Apply the verified linear-time rewrites to `[Cloudinary]` (`127.6 ms → 0.004 ms`), `VK` (`62.7 ms → 0.26 ms`), and `Medium` (`20.8 ms → 0.036 ms`).
   - **Homograph normalization:** Rename `TWITCH_Сlips` → `TWITCH_Clips` and `DomСlick.ru` → `DomClick.ru`.
   - **Dead rule pruning:** Remove or disable dead `LinkedIn` (`media.licdn.com/mpr/mpr/shrink`) and `Vidble` (or replace `LinkedIn` with a modern `media.licdn.com/dms/image/` rule).
   - **Priority order preservation:** Always keep head handlers (`[Google_Images]`, `[data:image]`, `[HLS_Player]`, `[EXT]`) first, site-specific rules in the middle, and catch-all tail rules (`[Resize]`, `[Audio Formats]`, `[Video_formats]`, `[LinkedMedia]`, `[Local_Files]`, `[phpGraphy]`, `[WordPress]`, `[Chevereto]`) last.
   - **Metadata sentinel handling:** Store a clean top-level or sentinel version/date record (`sieve_meta` or `"YYYY-MM-DD": { "link": "^sieve_date$" }` for backwards export compatibility), and **skip it in `cacheSieve()`** so it never compiles into the hover hot loop.
4. **Companion Engine Improvements (in BAIM `src/`, for Phase 2 coders):**
   - **Fix `async_transform` trigger** (`content.js:49`): Replace the brittle regex `/\bXMLHttpRequest\b[\s\S]+\.open\([^(),]+,[^(),]+,/` with an **Acorn AST check** (or broad `/\bXMLHttpRequest\b/` pre-filter + Acorn check for 3rd arg `false`/`0`/`!1` on `.open()`), immediately fixing `APNews`, `Discogs_2`, `FACEBOOK_vid`, and `ImageBam`.
   - **Harden `async_request.js`:** Rethrow network/CORS errors when no `onerror` handler is attached (preserving `try/catch` fallbacks like `[TUMBLR]`), and add `set responseType`, `get responseURL`, `getResponseHeader`, `getAllResponseHeaders`, `onreadystatechange`, `addEventListener`, `overrideMimeType`, and `abort`.
   - **Native MV2 `webRequest` header adapter:** Because BAIM is **Firefox MV2** (`#32`/`#35`), a small optional `webRequest.onBeforeSendHeaders` module can automatically satisfy `Referer`/`Origin`/`Accept` requirements for the **32 SMH-dependent rules** (`PIXIV`, `FACEBOOK`, `INSTAGRAM_*`, `REDDIT_*`, `DuckDuckGo`, `4chan`, `ImageBam`, `TIKTOK`, `TUMBLR`, `BILIBILI`) — eliminating the third-party Simple Modify Headers extension requirement completely!
     *Architect note (2026-12-07, verifier F16): **not adopted for v1.** SPEC §1.5 requests no `webRequest` permission,
     and SPEC §7.3 rules out `webRequest`/DNR. Adding a blocking request hook to every page would widen the permission
     surface and AMO review for 32 rules that work today when users add SMH. BAIM sets `Referer` only where the platform
     allows it without `webRequest`: `downloads.download({headers})` (N5, MD). Revisit after v1 as an optional
     permission, if users ask for it.*
     *v2 update (2026-12-08): spike S4 ([../spikes/S4-header-adapter.md](../spikes/S4-header-adapter.md)) found 34
     SMH-dependent rules in the bundled `sfw` sieve: 12 marker rules and 22 host rules. N29 covers only the marker rules'
     own XHR and `fetch()` requests, as an optional permission.*
   - **Keep MV2 `platform` compatibility:** Expose `platform.firefox = true` (or guard `content.XMLHttpRequest`) and preserve `PVI.CNT.filename` + `BAIM.pvi` (`this`) + `imagus://extension` Video.js interception.
5. **Reproducible Build Script Design (`scripts/build-sieve.mjs`, modeled on `docs/research/sieve-tools/merge-sieve.mjs`):**
   - Inputs: pinned `upstream/update.txt` (verified by commit SHA + input SHA-256), `sieve/allowlist.json`, `sieve/drop.json`, `sieve/patches.json`.
   - Pipeline: parse → filter/allowlist → insert before tail catch-alls → apply patches & hygiene fixes → **hard-gate through `validateSieve()`** (fail CI on any error or new high-severity ReDoS) → emit canonical pretty-printed `src/data/sieve.json` + `src/data/sieve-manifest.json` (`{ upstreamCommit, date, sha256, ruleCount, patchesApplied }`).

### 4.2 Update Channels, Integrity & AMO Compliance

Because BAIM's AMO distribution status (`U2`) and default source (`U3`) are user decisions (`#35`), design BAIM's updater around a **clean two-tier architecture** that satisfies **both** AMO §4.2 compliance and power users:

| Mode | Default Behavior | Channels Supported | Integrity & UX |
|---|---|---|---|
| **Tier 1: Bundled / Release-Signed *(Default — AMO-safe)*** | **No automatic remote JS fetching.** Fresh install loads local `/data/sieve.json` (never calls remote `updateSieve(false)` on first boot like Reborn `service.js:305`!). Extension updates deliver validated, reviewed sieve snapshots automatically and safely via 3-way merge. | Bundled `/data/sieve.json` (updated on every BAIM release via reproducible CI script). | **100% AMO §4.2 compliant** (zero remote code execution). Full Mozilla review + signed XPI integrity. |
| **Tier 2: Explicit Opt-In Community / Custom Feed *(Power users / self-distributed)*** | Disabled by default (`tls.autoUpdateSieve = false` on AMO builds; opt-in toggle behind an explicit security disclosure: *"Remote sieve rules execute JavaScript on web pages — only enable sources you trust"*). | 1. **BAIM-hosted curated feed** *(recommended primary if BAIM publishes a repo)*: `https://raw.githubusercontent.com/<baim-org>/baim-sieve/main/sieve.json` + companion `sieve.json.meta.json` (`{ date, sha256, ruleCount, sig? }`) + `jsDelivr` mirror.<br>2. **Community RuBoard (`kuzn123`)**: `https://raw.githubusercontent.com/kuzn123/Imagus-Sieve-RuBoard/master/update.txt` + automatic `cdn.jsdelivr.net/gh/...` fallback on 429/timeout.<br>3. **Custom HTTPS URL** (configurable in Options, empty string allowed via `hasOwnProperty` fix!). | - **HTTPS-only** on both initial URL and post-redirect `response.url`.<br>- **8 MiB max size** (check `Content-Length` + `response.body.cancel()`, plus actual decoded byte cap) & **15 s `AbortController` timeout**.<br>- **Conditional HTTP (`ETag` / `If-Modified-Since` → `304`)** for update checks — **eliminate `api.github.com/commits`** (fixes live 403 rate-limit failure).<br>- **Preview & diff before apply** on manual updates (shows +added / ~changed / -removed counts, any newly-JS rules, and SHA-256 fingerprint).<br>- **TOFU / Pinning:** Record last-accepted SHA-256; on manual or opt-in auto-update, validate all rules first, keep automatic pre-update backup (`sieveBackup`) for 1-click rollback, and never auto-apply if validation fails. |

> **Cadence:** Because `kuzn123` updates strictly on the **1st and 15th** of each month, a **7-day** (or configurable 7d / 14d / manual) opt-in check cadence is optimal — with cold-start guard (await `prefsReady` before reading `autoUpdateSieve`, fixing Reborn's `service.js:748` bug) and mid-scan deferral (from MD `service.js:164`).

### 4.3 Conflict Resolution & User-Edit Preservation

Replace Reborn's lossy `_`-prefix-only wipe and Imagus Mod's manual `modlist` checkbox with an **automatic 3-way hash merge** (prototyped & self-tested in `docs/research/sieve-tools/merge-sieve.mjs:mergeSieveThreeWay`):

- **Stored state in `storage.local`:**
  1. `sieve`: user's active sieve object.
  2. `sieveBaseHashes`: compact map `{ [ruleName]: { bodyHash, off, sourceVersion } }` (~25 KB for 700 rules — avoids storing a full duplicate 750 KB JSON, or store compressed `sieveBase` for full 3-way text diffing when conflicts arise).
  3. `sieveBackup`: previous `sieve` snapshot before the last update/import (enables instant 1-click **Undo Update**).
- **Deterministic merge rules:**
  1. **`_`-prefixed user rules:** Always preserved at the top in user's exact order (100% backwards-compatible with Reborn/RuBoard muscle memory).
  2. **Non-`_` custom user rules** (not in `base`, not in `upstream`): **Preserved automatically** — users no longer lose custom rules just because they forgot an underscore!
  3. **Unmodified stock rules (`local.bodyHash === base.bodyHash`):** Fast-forward cleanly to `upstream[k]` (or remove if dropped upstream).
  4. **User `off` toggles (body unchanged):** Keep user's toggle if `local.off !== base.off`; **otherwise inherit `upstream.off`** so newly-disabled upstream rules (`off: 1`) stay disabled (fixes Reborn's `service.js:153` bug).
  5. **User-edited stock rule where upstream did NOT change (`upstream.bodyHash === base.bodyHash`):** Silently preserve user's edited rule!
  6. **True conflict** (both user and upstream modified the body, OR user modified a rule upstream deleted): **Keep user's rule active by default** (never silently destroy user work) and queue structured conflict records (`{ name, kind, local, upstream }`) for a non-blocking conflict banner in `#sieve` offering per-rule **Keep Mine / Take Upstream / Compare Side-by-Side** (evolving Imagus Mod's `SieveUI.compare()` cleanly without breaking `save_button.onclick`).

### 4.4 Pre-Apply Sieve Validation Pipeline

Every sieve entering BAIM — whether from **remote update**, **manual file/text import**, **Options Save**, or **CI bundle build** — must pass a 7-stage validation pipeline before touching `storage.local` or `cachedSieve`:

| Stage | Check | Action on Failure | Fixes Fork Defect |
|---|---|---|---|
| **1. Transport & Size** | Remote URL + post-redirect `response.url` must be `https:`; `Content-Length` & actual byte size `≤ 8 MiB` (call `response.body.cancel()` on oversize); 15 s timeout. | Abort update; keep existing sieve untouched. | MD-12 (`body.cancel`), Reborn missing HTTPS/size bounds. |
| **2. JSON & Root Shape** | `JSON.parse` succeeds; root is a plain non-null non-Array object; **reject prototype-polluting keys** (`__proto__`, `constructor`, `prototype`); at least 1 active rule (`link` or `img`). | Reject entire payload with clear error message. | Reborn P0 wipe (`"null"` / `{}` overwriting 675 rules). |
| **3. Per-Rule Schema** | Rule value is a plain object (or recognized metadata sentinel); fields in allowed set (`link`, `img`, `url`, `res`, `to`, `ci`, `dc`, `loop`, `useimg`, `note`, `off`); strings are strings; `ci`/`dc`/`loop` are integers `0..3`; warn on Cyrillic homographs in names. | Quarantine invalid rule (skip + log + report in UI) on remote updates; block save with inline highlight in Options editor. | Reborn `options.js:366` `prepareRules() === null` wipe. |
| **4. Regex Compilation** | Compile `link` (`ci & 1`), `img` (`ci & 2`), and non-JS `res` lines (up to 2 lines) with `new RegExp(...)`. | Quarantine rule on remote update; reject with exact line/message in editor. | Reborn only compiled `res` in background; broken `link`/`img` crashed content init. |
| **5. Static ReDoS Safety** | Structural regex parser (implemented in `validate-sieve.mjs:analyzeRegexSafety`) checking nested unbounded quantifiers (`STAR_HEIGHT_2`, excluding provably disjoint delimiter pairs like `(?:[^/]+/)*` or `(?:[A-Za-z0-9_]+-+)+`), overlapping alternations under repetition, and adjacent wildcards. | **Hard fail** in CI build for new high-severity ReDoS; **warn / optional quarantine** at runtime (never silently drop valid rules due to false positives). | Replaces MD's completely broken `isSafeRegex` (`0/3` catch rate). |
| **6. JS AST Syntax Check** | Parse with bundled Acorn (`src/lib/acorn.min.js`, 116 KB): `res` (`:\n...`) with `allowAwaitOutsideFunction` + `allowReturnOutsideFunction`; `to` (`:\n...`) sync function body; `url` (`:...`) as `var $ = arguments; return <body>` (also flagging ASI `:\n` newline bugs). | Quarantine rule on remote update; show exact syntax error + line/col in Ace editor before save. | All four forks shipped zero JS syntax validation before saving/applying. |
| **7. Async-Transform & Atomic Swap** | Dry-run `transformToAsync` on any `res` containing `XMLHttpRequest` + sync `.open()`, verifying transformed AST parses cleanly and flagging missing shim APIs. Only after stages 1–7 pass: write `sieveBackup`, persist `sieve` + `sieveBaseHashes` via serialized storage queue, then atomically rebuild `cachedSieve` and notify tabs. | Keep previous sieve intact on any storage or validation failure. | Fixes Reborn's non-atomic save, 4 missed sync-XHR rules, and mid-scan index shift (MD `C3`). |

### 4.5 Erratum: ReDoS counts (2026-12-07, verifier F16; added by the architect)

The "14 high ReDoS flags (3 empirically exponential)" figure below (§5 table) and the claim in stage 5 above are not
consistent. The prototype `analyzeRegexSafety` in `sieve-tools/validate-sieve.mjs` does **not** exclude disjoint
delimiter pairs. It flags every delimiter-led repetition, and those are linear because each iteration starts with a
character that the inner unbounded part cannot match:

| Pattern (rule) | Why it is not exponential |
|---|---|
| `(?:[^/?&]+[?&])*` (`ALIEXPRESS`) | `[^/?&]+` cannot consume the `[?&]` that ends each iteration |
| `(?:(?!\.[A-Za-z]{3,4}$)\.[^A-Z_.]+)*` (`AMAZON`, `IMDb`, `IMDb_mediaindex`) | each iteration starts with `\.`, and `[^A-Z_.]+` excludes `.` |
| `(?:#([\da-zA-z=]+))*` (`Discogs_3`) | each iteration starts with `#`, and the class excludes `#` |
| `(\w+="[^"]+"\s+)*?` (`[XFileSharing_post]` `res`) | `[^"]+` stops at `"`, and each iteration ends with whitespace |
| `(?:,(\d+x\d+))*` (`VK` `img`, after the patch) | `,` cannot be matched by `\d+x\d+` |
| `(?:,(?:…)_[^,/]+)*` and `(?:/(?:…)_[^,/]+…)*` (`[Cloudinary]` `img`, after the patch) | `[^,/]+` excludes the `,`/`/` that starts the next iteration |

Measured on 2026-12-07:
- The **production** analyzer `BAIM.lib.sieveValidate.analyzeRegex` (`src/shared/sieve-validate.js`) implements the
  disjoint-delimiter exclusion, and the build gate (SPEC §6.10, `scripts/build-sieve.mjs`) uses it.
- On the pinned upstream snapshot `sieve/upstream/update.txt` (849 entries), the prototype reports 13 high and the
  production analyzer reports **4**: `EyeCandy`, `Medium`, `VK`, `[Cloudinary]`. These are exactly the rules that
  `sieve/patches.json` rewrites. (`EyeCandy` is tagged `##IX`. The default `sfw` profile drops it, and the patch applies to the `full` profile.)
- On the built `src/data/sieve.json` (682 entries), the prototype reports 8 and the production analyzer reports **0**,
  so `sieve/redos-baseline.json` is `[]`.

The 3 empirically exponential rules in §1 and §3 (`[Cloudinary]`, `VK`, `Medium`) stand. The other prototype flags are
analyzer false positives. The prototype is reference material only and is not part of any gate. Its loader now strips
the `export` keywords of `src/background/async_transform.js` (an ES module since W2-A), so it runs against the current tree.
It counts findings, not rules: 11 high findings in 8 rules on the bundled sieve. `analyze-forks.mjs` reads the fork
sources from `<repo>/other/` or from `BAIM_OTHER_DIR`.

---

## 5. Reproducible Prototype Tooling (`docs/research/sieve-tools/`)

Three zero-dependency Node.js ES modules (reusing the repository's vendored `src/lib/acorn.min.js` and `src/background/async_transform.js`) were built and verified to back every metric in this report and provide a starting point for Phase 2:

| Script | Purpose | Verified Command |
|---|---|---|
| `docs/research/sieve-tools/validate-sieve.mjs` | 7-stage static validator (size, JSON/proto-pollution, schema/bitmasks, regex compile, structural ReDoS analyzer, Acorn AST check on `res`/`to`/`url`, `async_transform` dry-run & shim-gap check). | `node docs/research/sieve-tools/validate-sieve.mjs src/data/sieve.json` → `VALID`, 675 keys, 411 JS rules, 4 `ASYNC_TRIGGER_MISS` warnings, 14 high ReDoS flags (3 empirically exponential; the rest are prototype false positives, see §4.5). |
| `docs/research/sieve-tools/analyze-forks.mjs` | Cross-fork comparison engine generating field/bitmask counts, convention audits, exact & normalized overlap matrices, dead-host probes, and 40-site side-by-side diffs. | `node docs/research/sieve-tools/analyze-forks.mjs` (`--sites`, `--dead`, `--json`). |
| `docs/research/sieve-tools/merge-sieve.mjs` | Reproducible `build` pipeline (base + rescue + patches + ReDoS/homograph hygiene + validator gate + SHA-256 manifest) and `merge3` 3-way user-edit resolver + automated `self-test`. | `node docs/research/sieve-tools/merge-sieve.mjs self-test` → `PASSED` (build SHA-256 deterministic, ReDoS high `14 → 11`, Cyrillic homographs normalized, all 11 3-way merge assertions passing). |
