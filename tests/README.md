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

When the add-on declares a Gecko ID and bundles `data/defaults.json` and `data/sieve.json`, the full suite seeds Firefox's file-based `storage.local` backend in version-0 format (JSON-stringified top-level keys) so MV2 migration 1 is exercised and the baseline first-install grant race in [options.js](../src/options/options.js) is avoided. The runner turns off sieve updates and adds one rule for the local album page. Firefox's own Remote Settings polling is disabled. The loopback fixture server refuses external requests and tunnels.

`--fresh-profile` runs the install, options startup, and error checks with Firefox's default IndexedDB storage backend and an empty extension store. For MV3 builds declaring optional `userScripts`, it still grants `userScripts` in the temporary profile. Use this mode to reproduce the first-install grant race. If the startup race occurs, the command fails and reports the exception.

The smoke check reads Firefox's browser console through the local BiDi session and reports uncaught script errors attributed to the add-on. It covers the hidden background page, content scripts, and the MV3 content user-script world. The options test dismisses the preview before saving and verifies the new setting on a fresh fixture load. Reborn can throw when options are saved with the hover highlight still active because `showHVR` schedules a callback that can run after `init` clears the highlight. [Content script](../src/content/content.js)

The gallery test holds any repeat album request until the second image has rendered after the click. It then releases the response and checks that the second image stays selected. It reports the late-album-response revert as an expected failure if the response restores the first image. A click that never selects the second image fails the test.

## Add a scenario

1. Add a fixture in [e2e/fixtures](e2e/fixtures) and register its URL and MIME type in [fixtures.mjs](e2e/fixtures.mjs). The existing PNG and WebM files are generated test media.
2. Add a named subtest in [run.mjs](e2e/run.mjs). Start with `openFixture` to navigate to the local page and wait for the add-on to initialize.
3. Use Puppeteer mouse and keyboard input to drive the feature. For popup assertions, use `waitForPopup` or `waitForImage` with the expected behavior in the message. On timeout the runner prints the last observed media and popup state.
