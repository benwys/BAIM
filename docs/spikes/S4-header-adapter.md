# Spike S4: optional `webRequest` header adapter (N29, U6)

Status: decision document, 2026-12-08 (V2-W2). Probe: Core (board #704) on the targets from #684. Decision owner: the
architect. Implementation: N29 in V2-W3 (Core, Lib, UI, Test).

## 1. Problem

34 bundled rules (`src/data/sieve.json`, profile `sfw`) work fully only when the user also runs the Simple Modify
Headers (SMH) add-on with rules published by the sieve authors. They fall into two kinds:

| Kind | Rules | How the header need is expressed |
|---|---|---|
| **Marker** | 12 rules, 9 markers: `#reddit_post_header` (`REDDIT_post`, `REDDIT_gallery`), `#fb_header` (`FACEBOOK`, `FACEBOOK_vid`), `#instagram_header` (`INSTAGRAM_graphql_pub`, `INSTAGRAM_redirect`), `#instagram_stories_header` (`INSTAGRAM_Stories`), `#ddg_header` (`DuckDuckGo`), `#imagebam_header` (`ImageBam`), `#turboimagehost_header` (`TurboImageHost`), `#dcinside_header` (`dcinside`), `#mp4upload_header` (`mp4upload`) | The rule appends the marker as a URL fragment. Eleven rules do it on a request in `res`: 9 sync XHRs, 1 async XHR (`FACEBOOK`) and 1 `fetch()` (`REDDIT_gallery`). Most are `GET`, but both `#instagram_header` rules send their GraphQL query as a `POST` to `https://www.instagram.com/graphql/query/#instagram_header`. `mp4upload` puts its marker on the media `src`. The user's SMH rule matches the marker and sets the headers |
| **Host** | 22 rules whose notes say "a rule for SMH is required (FAQ p.12)", for example `PIXIV`, `4chan`, `TIKTOK`, `REDGIFs`, `DailyMotion`, `BILIBILI`, `Huaban`, `[TUMBLR]` | No marker. The SMH rule matches the site's hosts and changes every request to them |

The upstream snapshot has 15 marker rules with 12 markers; the `sfw` profile drops `bunkr`, `kemono` and `sankaku`.
The header **values** are not in the sieve. They live in the users' SMH configurations, so BAIM would have to write
its own marker → headers table.

## 2. Probe result (Core, #704)

Firefox 161.0.1 and 140.17.0 ESR, a loopback fixture that records request headers, 21 requests per build: 7 before
the permission, 7 while it was granted, 7 after it was revoked. No live sites, no production change.

1. `webRequest.onBeforeSendHeaders` sees the exact fragment in `details.url` for content-script sync XHR, async XHR
   and `<video src>` on both builds. The HTTP request line carries no fragment.
2. With `webRequestBlocking`, the listener set `Referer`, a same-origin `Origin` and a dummy `X-BAIM-S4`. The server
   received all three on exactly the three marked requests. Plain requests and a request with an unrelated fragment kept
   their original headers.
3. Neither permission was present at install. A trusted click in Options granted both (`optional_permissions`) and armed
   the listener without a reload. `permissions.remove` revoked both, `onRemoved` fired, and later requests produced no
   observation and no write. Firefox may retract the methods of cached event objects during revocation, so the code
   must clear its own listener state even when the API is already gone.
4. Not verified: the native permission prompt (the disposable profiles accepted it automatically), the real header
   values the published SMH rules use, and content-script `fetch()`, which only `REDDIT_gallery` uses. MDN says Firefox
   reports `fetch()` with type `xmlhttprequest`, but whether the fragment survives in `details.url` is untested, so N29
   step 1 checks it (§3.1 item 3).

### 2.1 Still to probe before the rest of V2-W3-A (N29 step 1)

Core runs these on Firefox 161 and 140 ESR with the loopback fixture, before writing `headers.mjs`, and posts the
results. This document records them as §2.2.

| # | Question | If the answer is no |
|---|---|---|
| P1 | Does content-script `fetch()` keep the marker fragment in `details.url`, with type `xmlhttprequest`? | `REDDIT_gallery` stays without headers (logged). The XHR rules are unaffected |
| P2 | Does a `webRequest` field (`originUrl`, `documentUrl` or another) tell a content-script XHR or `fetch()` apart from a page XHR or `fetch()` to the same URL? | Use the `hello` secret in the marker (§3.1 item 3) |
| P3 | Only if P2 is no: does the secret stay invisible to the page (Resource Timing entries, `PerformanceObserver`, the open shadow root) for XHR, `fetch()` and the `async_request.js` shim? | NO-GO for N29 until a request path the page cannot observe exists |
| P4 | Is a marked `POST` with a body (the Instagram GraphQL form) seen and modified like a `GET`? | `#instagram_header` moves to `unsupported` (9 rules, 7 markers) |

Not part of step 1: the native permission prompt (manual row, Test) and the real header values (Lib, from the cited
SMH sources).

### 2.2 Step 1 results (Core, #855 and #856; Firefox 161.0.1 and 140.17.0 ESR, same- and cross-origin loopback)

Step 1 is complete.

| # | Result | Consequence |
|---|---|---|
| P1 | **Pass.** Sync XHR, async XHR, the `async_request.js` shim XHR and `fetch()` all keep the exact fragment in `details.url` and report type `xmlhttprequest` | `REDDIT_gallery` stays in scope |
| P2 | **Insufficient.** Page requests carry `originUrl`/`documentUrl`, but content-script requests omit both rather than identify BAIM, and the other metadata differs between the two versions. An absent field is no proof of origin | The `hello` session secret is required (§3.1 item 3) |
| P3 | **Pass** (#856). A random content-only fragment, appended at native `XMLHttpRequest.open` and `fetch` (including the real `async_request.js` shim), authenticated the request. Per build: 12 authenticated content requests and 10 bare page requests, and only the four authenticated test `POST`s got the header. The token never showed in the page's Resource Timing, `PerformanceObserver`, DOM or shadow roots, or in any HTTP request target | **N29 stays GO** with the session secret (§3.1 item 3), including the `fetch()` and `POST` paths |
| P3b | **Pass** (#861). With a page service worker controlling the page, it saw the 10 page requests and none of the 12 authenticated rule requests | The token does not leak through a service worker either |
| P4 | **Pass.** A marked `POST` delivers both the fixture body and the test `Referer` | `#instagram_header` keeps `POST` in its `methods` |

## 3. Decision

**GO for marker-scoped headers on rule requests (XHR and `fetch()`). NO-GO, deferred, for host rules and the media
marker.**

The adapter may only change requests that BAIM's own rule code started. Marker XHRs and `fetch()` calls meet that bar. Host rules would
change requests the page makes to those sites, and `mp4upload`'s marker sits on a media element in the page's DOM
(open shadow root, SPEC §8), whose requests are the page's. Users who need those 23 rules keep using SMH, as in v1.

### 3.1 Requirements for N29 (V2-W3)

1. **Permissions (U6, SPEC §11.1).** `webRequest` and `webRequestBlocking` are in `optional_permissions` only. The
   feature is on exactly when both are granted. There is no settings key. Options has a switch that calls
   `permissions.request` from the user's click, or `permissions.remove`. Onboarding and start-up never request them.
2. **Listener scope.** One `onBeforeSendHeaders` listener with `["blocking", "requestHeaders"]`. Its `urls` filter lists
   only the host patterns of the table (never `<all_urls>`), and its `types` is `["xmlhttprequest"]`, which covers both
   XHR and `fetch()`. It acts only when the URL fragment equals a marker of the table and the request method is in
   that entry's `methods`. `methods` defaults to `["GET", "HEAD"]`, and the `#instagram_header` entry adds `"POST"`
   for the two GraphQL rules (§1). Everything else is returned unchanged. The originator check (item 3) keeps page
   requests out for every method; `methods` only narrows what BAIM's own requests may receive.
3. **Only BAIM's requests.** A page can append a marker to its own request. Step 1 of N29 (§2.1 P1–P3) checks, on both Firefox
   builds, whether a `webRequest` field (`originUrl`, `documentUrl` or another) tells a content-script XHR or `fetch()`
   apart from a page request to the same URL. Step 1 also confirms that the marker fragment survives in `details.url`
   for content-script `fetch()` (§2 item 4). If no field separates them, BAIM appends a per-session secret issued in
   `hello` (`#reddit_post_header.<secret>`), and the adapter accepts only the current secret. The wrapper sits where
   rule requests leave the sandbox, in `content/sieve/compat.js`. It covers `XMLHttpRequest.prototype.open`, which
   both direct XHRs and the `async_request.js` shim from `transform_async` (D31) go through, and the sandbox's
   `fetch`. Step 1 then also checks that the page cannot see the secret, for example in its Resource Timing entries.
   Either way, a page request carrying a bare marker gets no header. If content-script `fetch()` loses the fragment on
   either build, `REDDIT_gallery` stays without headers (logged per item 7), and the XHR rules are unaffected.
4. **Header allow-list.** The table may set only `Referer`, `Origin`, `Accept`, `Accept-Language`, `User-Agent`,
   `Sec-Fetch-Dest`, `Sec-Fetch-Mode` and `Sec-Fetch-Site`. Values are constants or the templates `{origin}` and
   `{url}` of the request itself. `{url}` is substituted with the fragment removed, so the marker and the secret never
   leave the browser, and a `Referer` never carries a fragment (RFC 9110 §10.1.3). The adapter never sets `Cookie`,
   `Authorization`, `Host`, `Proxy-*` or any other header, and it never removes one.
5. **The table.** `src/data/sieve-headers.json` (Lib) is
   `{ "entries": [{ marker, hosts[], methods?, headers{}, source }], "unsupported": [marker, …] }`. Markers are written
   without `#` (`"reddit_post_header"`). `hosts` takes a bare hostname, `*.domain` for subdomains, or a scoped
   WebExtension pattern `https://hostname/*`. `source` links the published SMH rule the values come from. Core's
   runtime (#861) exports `compileHeaderTable(data)` and `rewriteHeaderRequest(compiled, token, details)` for unit tests. An entry without a checked source is not shipped. `build-sieve` checks the profile it builds: it fails if any
   output rule uses a marker that is neither in the table nor in its `unsupported` list. `unsupported` starts with
   `mp4upload_header` (media marker, §4) and `bunkr_header`, `kemono_header` and `sankaku_header`, which appear only
   in `--profile=full` (the U10 pack, `docs/RELEASE.md` §4.4). At run time, a marker outside the table, for example
   from a user rule or an imported pack, is never acted on, and the first one per session is logged (item 7).
6. **Revocation.** On `permissions.onRemoved`, remove the listener inside `try/catch` and clear the local state even if
   the API object is gone (§2 item 3).
7. **No silent failure.** While the feature is off, marker requests behave as in v1, and the first one per session logs
   `[BAIM headers] <marker> needs the header adapter (Options)`. A table or permission error logs `[BAIM headers]` and
   leaves the request unchanged.

### 3.2 Acceptance (replaces the N29 row's "per spike S4")

- **E2E**, Firefox 161 and 140 ESR, loopback fixture with a test table entry:
  - permission absent: no `webRequest` listener exists, and a marked rule XHR arrives without the header;
  - granted: a marked rule XHR, a marked rule `fetch()` (if step 1 confirms the fragment) and a marked rule `POST` to
    an entry whose `methods` include `POST` arrive with exactly the table's headers. Unchanged: a page `fetch` and XHR
    to the same marked URL (`GET` and `POST`), a rule `POST` to an entry without `POST`, and an unmarked request;
  - revoked: no header and no listener.
- **Unit:** the table schema (including `methods`), the header allow-list, `{url}` substitution without the fragment
  (the value contains no `#`, no marker and no secret), and the `build-sieve` marker coverage check for both
  `--profile=sfw` and `--profile=full`.
- **Manual** (`docs/MANUAL-TEST.md`, Test): the native permission prompt on both builds, and one real marker rule
  (Reddit post) with the shipped table entry.

### 3.3 Owners in V2-W3

| Part | Owner |
|---|---|
| `src/background/headers.mjs`, `optional_permissions`, step 1 (originator field, content-script `fetch()` fragment), the `hello` secret and the `compat.js` XHR/`fetch` wrapper if needed | Core (V2-W3-A) |
| `src/data/sieve-headers.json` with sources, `build-sieve` coverage check | Lib (V2-W3-D; glob extended) |
| Options switch, explanation, strings | UI (V2-W3-C) |
| Fixtures, E2E, unit and manual rows | Test (V2-W3-E) |
| Reviewer notes: why `webRequestBlocking` is optional and scoped | Architect (V2-W4-R) |

## 4. Deferred

- **Host rules (22).** A host-scoped adapter would change requests the page makes. Revisit only with a design that
  limits changes to requests BAIM starts, for example popup media fetched by the background.
- **Media marker (`mp4upload`).** Its request belongs to the page's DOM. It joins once BAIM loads such media through a
  BAIM-owned request.
- **User-defined header mappings.** These stay SMH's job. BAIM ships only reviewed table entries.
