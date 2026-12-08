# Spike S4: optional `webRequest` header adapter (N29, U6)

Status: decision document, 2026-12-08 (V2-W2). Probe: Core (board #704) on the targets from #684. Decision owner: the
architect. Implementation: N29 in V2-W3 (Core, Lib, UI, Test).

## 1. Problem

34 bundled rules (`src/data/sieve.json`, profile `sfw`) work fully only when the user also runs the Simple Modify
Headers (SMH) add-on with rules published by the sieve authors. They fall into two kinds:

| Kind | Rules | How the header need is expressed |
|---|---|---|
| **Marker** | 12 rules, 9 markers: `#reddit_post_header` (`REDDIT_post`, `REDDIT_gallery`), `#fb_header` (`FACEBOOK`, `FACEBOOK_vid`), `#instagram_header` (`INSTAGRAM_graphql_pub`, `INSTAGRAM_redirect`), `#instagram_stories_header` (`INSTAGRAM_Stories`), `#ddg_header` (`DuckDuckGo`), `#imagebam_header` (`ImageBam`), `#turboimagehost_header` (`TurboImageHost`), `#dcinside_header` (`dcinside`), `#mp4upload_header` (`mp4upload`) | The rule appends the marker as a URL fragment. Eleven rules do it on a sync or async XHR in `res`, and `mp4upload` does it on the media `src`. The user's SMH rule matches the marker and sets the headers |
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
4. Not verified: the native permission prompt (the disposable profiles accepted it automatically), and the real
   header values the published SMH rules use.

## 3. Decision

**GO for marker-scoped XHR headers. NO-GO, deferred, for host rules and the media marker.**

The adapter may only change requests that BAIM's own rule code started. Marker XHRs meet that bar. Host rules would
change requests the page makes to those sites, and `mp4upload`'s marker sits on a media element in the page's DOM
(open shadow root, SPEC §8), whose requests are the page's. Users who need those 23 rules keep using SMH, as in v1.

### 3.1 Requirements for N29 (V2-W3)

1. **Permissions (U6, SPEC §11.1).** `webRequest` and `webRequestBlocking` are in `optional_permissions` only. The
   feature is on exactly when both are granted. There is no settings key. Options has a switch that calls
   `permissions.request` from the user's click, or `permissions.remove`. Onboarding and start-up never request them.
2. **Listener scope.** One `onBeforeSendHeaders` listener with `["blocking", "requestHeaders"]`. Its `urls` filter lists
   only the host patterns of the table (never `<all_urls>`), and its `types` is `["xmlhttprequest"]`. It acts only on
   `GET` and `HEAD`, and only when the URL fragment equals a marker of the table. Everything else is returned unchanged.
3. **Only BAIM's requests.** A page can append a marker to its own request. Step 1 of N29 therefore checks, on both
   Firefox builds, whether a `webRequest` field (`originUrl`, `documentUrl` or another) tells a content-script XHR apart
   from a page XHR to the same URL. If none does, the sieve XHR wrapper (`content/sieve/compat.js`) appends a
   per-session secret issued in `hello` (`#reddit_post_header.<secret>`). The adapter accepts only the current secret.
   Step 1 then also checks that the page cannot see the secret, for example in its Resource Timing entries. Either way,
   a page request carrying a bare marker gets no header.
4. **Header allow-list.** The table may set only `Referer`, `Origin`, `Accept`, `Accept-Language`, `User-Agent`,
   `Sec-Fetch-Dest`, `Sec-Fetch-Mode` and `Sec-Fetch-Site`. Values are constants or the templates `{origin}` and
   `{url}` of the request itself. It never sets `Cookie`, `Authorization`, `Host`, `Proxy-*` or any other header, and it
   never removes one.
5. **The table.** `src/data/sieve-headers.json` (Lib): one entry per marker,
   `{marker, hosts[], headers{}, source}`, where `source` links the published SMH rule the values come from. An entry
   without a checked source is not shipped. `build-sieve` fails if a bundled rule uses a marker that is neither in the
   table nor in its `unsupported` list (`mp4upload_header` at first).
6. **Revocation.** On `permissions.onRemoved`, remove the listener inside `try/catch` and clear the local state even if
   the API object is gone (§2 item 3).
7. **No silent failure.** While the feature is off, marker requests behave as in v1, and the first one per session logs
   `[BAIM headers] <marker> needs the header adapter (Options)`. A table or permission error logs `[BAIM headers]` and
   leaves the request unchanged.

### 3.2 Acceptance (replaces the N29 row's "per spike S4")

- **E2E**, Firefox 161 and 140 ESR, loopback fixture with a test table entry:
  - permission absent: no `webRequest` listener exists, and a marked rule XHR arrives without the header;
  - granted: the marked rule XHR arrives with exactly the table's headers, while a page `fetch` and XHR to the same
    marked URL, a `POST`, and an unmarked request arrive unchanged;
  - revoked: no header and no listener.
- **Unit:** the table schema, the header allow-list, and the `build-sieve` marker coverage check.
- **Manual** (`docs/MANUAL-TEST.md`, Test): the native permission prompt on both builds, and one real marker rule
  (Reddit post) with the shipped table entry.

### 3.3 Owners in V2-W3

| Part | Owner |
|---|---|
| `src/background/headers.mjs`, `optional_permissions`, the originator check or `hello` secret, the `compat.js` wrapper | Core (V2-W3-A) |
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
