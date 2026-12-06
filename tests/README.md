# Firefox tests

Run from the repository root with Node.js 22.12 or newer, the project dependencies installed with `npm ci`, and Firefox 161 available at `/usr/bin/firefox`.

```sh
npm run -s test:unit
npm run -s test:e2e
npm run -s test:e2e -- --ext /path/to/unpacked/add-on
```

`BAIM_TEST_EXT` also selects an unpacked add-on directory. `--ext` takes precedence. Use `BAIM_FIREFOX` to select a different Firefox executable. The default add-on directory is `src/`. The suite uses the Reborn preference schema and popup DOM. Other builds may need their own selectors or fixture rules.

Set `BAIM_NODE_MODULES` to use a specific dependency directory. By default, the runner looks for Puppeteer in the current checkout and then in the main checkout's `node_modules`, using the worktree's `.git` file to locate it.

## Browser and fixtures

Puppeteer starts Firefox headless over WebDriver BiDi and temporarily installs the selected add-on. Every run gets a disposable profile. For add-ons that declare `userScripts` as optional, the runner seeds Firefox's `extension-preferences.json` under the add-on's Gecko ID before install and verifies the grant and script registration from the options page. The real extension code registers the scripts.

The profile uses Firefox's file-based `storage.local` backend with the selected build's bundled defaults and sieve. This avoids a first-install race in which the options page can read missing grant arrays and throw in [options.js](../src/options/options.js#L313). The runner turns off sieve updates and adds one rule for the local album page. Firefox routes HTTP and HTTPS through the loopback fixture server, which serves only its own URLs and refuses external requests and tunnels.

The smoke check reads Firefox's browser console through the local BiDi session and reports uncaught script errors attributed to the add-on. It covers the hidden background page and the content user-script world. The options test dismisses the preview before saving and verifies the new setting on a fresh fixture load. Reborn can throw when options are saved with the hover highlight still active because a [hide callback](../src/content/content.js#L3463) can run after [reinitialization clears the highlight](../src/content/content.js#L4039).

## Add a scenario

1. Add a fixture in [e2e/fixtures](e2e/fixtures) and register its URL and MIME type in [fixtures.mjs](e2e/fixtures.mjs). The existing PNG and WebM files are generated test media.
2. Add a named subtest in [run.mjs](e2e/run.mjs). Start with `openFixture` to navigate to the local page and wait for the add-on to initialize.
3. Use Puppeteer mouse and keyboard input to drive the feature. For popup assertions, use `waitForPopup` or `waitForImage` with the expected behavior in the message. On timeout the runner prints the last observed media and popup state.
