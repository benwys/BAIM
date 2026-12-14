# Firefox tests

Run from the repository root with Node.js 22.12 or newer, the project dependencies installed with `npm ci`, and Firefox 161 available at `/usr/bin/firefox`.

```sh
npm run -s test:unit
npm run -s test:e2e
npm run -s test:e2e -- --fresh-profile
npm run -s test:e2e -- --ext /path/to/unpacked/add-on
```

`BAIM_TEST_EXT` also selects an unpacked add-on directory. `--ext` takes precedence. Use `BAIM_FIREFOX` to select a different Firefox executable. The default add-on directory is `src/`. The suite uses the Reborn preference schema and popup DOM. Other builds may need their own selectors or fixture rules.

Set `BAIM_NODE_MODULES` to use a specific dependency directory. By default, the runner looks for Puppeteer in the current checkout and then in the main checkout's `node_modules`, using the worktree's `.git` file to locate it.

## Browser and fixtures

Puppeteer starts Firefox headless over WebDriver BiDi and temporarily installs the selected add-on. Every run gets a disposable profile. The runner reads `manifest_version` and `browser_specific_settings.gecko.id` (falling back to `applications.gecko.id`, or Firefox's temporary ID when omitted):

- For **MV2** add-ons, no `userScripts` permission is seeded or checked; Firefox loads static `content_scripts` immediately.
- For **MV3** add-ons that declare `userScripts` as optional, the runner seeds Firefox's `extension-preferences.json` under the add-on's Gecko ID before install and verifies the grant and script registration from the options page. The real extension code registers the scripts.

When the add-on declares a Gecko ID and bundles `data/defaults.json` and `data/sieve.json`, the seeded suite writes Firefox's file-based `storage.local` backend in version-0 format (JSON-stringified top-level keys) so MV2 migration 1 is exercised and the baseline first-install grant race in [options.js](../src/options/options.js) is avoided. The runner turns off sieve updates and adds local rules for the album, 3-item album, D04 second-hover, D31 sync-XHR, strict-CSP JS, and sieve-compatibility fixtures. Firefox's own Remote Settings polling is disabled, and Firefox downloads are directed into a disposable `downloads/` folder inside each temporary profile. The loopback fixture proxy serves `127.0.0.1` plus virtual test hosts `http://x.test` and `http://yx.test` (grants and per-site toggle), `http://frame.test` (cross-origin iframe positioning), and `http://nocors.test` (cross-origin image without `Access-Control-Allow-Origin` for copy-image), along with W1/W2/W3/S1 fixtures (`w1-media.html`, `w2-features.html`, `w3-features.html`, `album3.html`, `album-n7.html`, `mass-download.html`, `strict-csp.html`, `s1-worker-none.html`, `s1-default-none.html`, `hls/clip.m3u8`, `hls/clip0.ts`, `/noext-image`, `/sieve-feed.json`), logs received requests/Referers for download, preload, and consent assertions, and refuses all other external requests and tunnels.

For MV2 BAIM builds (and whenever `--fresh-profile` is passed), the runner executes a sequential fresh-install suite using Firefox's default IndexedDB storage backend and an empty extension store (at most one Firefox instance runs at a time). It verifies that onboarding opens exactly once with no extra Options tab, hovering works immediately before onboarding completes, `tls.sieveConsent` persists, Options initializes cleanly, reloading the add-on does not reopen onboarding, and zero uncaught script errors occur.

The smoke check reads Firefox's browser console through the local BiDi session and reports uncaught script errors attributed to the add-on across all options sections, onboarding, fixture pages, the background page, and content scripts. The options test dismisses the preview before saving and verifies the new setting on a fresh fixture load.

The gallery test holds any repeat album request until the second image has rendered after the click. It then releases the response and checks that the second image stays selected. It reports the late-album-response revert as an expected failure if the response restores the first image. A click that never selects the second image fails the test.

## Add a scenario

1. Add a fixture in [e2e/fixtures](e2e/fixtures) and register its URL and MIME type in [fixtures.mjs](e2e/fixtures.mjs). The existing PNG and WebM files are generated test media.
2. Add a named subtest in [run.mjs](e2e/run.mjs). Start with `openFixture` to navigate to the local page and wait for the add-on to initialize.
3. Use Puppeteer mouse and keyboard input to drive the feature. For popup assertions, use `waitForPopup` or `waitForImage` with the expected behavior in the message. On timeout the runner prints the last observed media and popup state.

## Release screenshots

Run `npm run screenshots` from the repository root with Firefox and FFmpeg
(with the libvpx encoder) on the machine. The command replaces the eight
1280×800 PNGs in `tests/screenshots/`. Run it again after changing the manifest
version because the Options sidebar displays the installed version.
Set `BAIM_TEST_EXT` to capture a specific unpacked BAIM build instead of `src/`.

The run uses one disposable Firefox profile and the loopback fixture server.
The gallery illustrations are drawn locally, and FFmpeg encodes a short zoom
into one of the prints. The script enables Mass Download in that profile only.
The sieve and download PNGs each stack two unscaled Firefox captures to show
both stages of the workflow. Review the crops before publication. The local
port, video frame and font rendering can differ between runs.

## Listed release candidate

After `npm run build`, run
`npm run -s test:release -- --xpi dist/baim-1.0.0.xpi` with the unsigned
candidate’s actual filename. The command compares every unpacked file with a
fresh build, then runs the archive checks, listed lint, smoke and upgrade
tests against that candidate. Omitting `--xpi` runs the same checks against
the fresh build alone, as in CI.
