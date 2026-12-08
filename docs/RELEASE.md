# BAIM release procedure (R1)

Status: 2026-12-08, for the unlisted releases 0.2.0 and 0.3.0 (SPEC §11 U8, U11; §12.6 R1). The switch to the listed
channel for 1.0.0 is in §7. The user signs and publishes, because both steps need the user's AMO API credentials and
push access. The swarm prepares everything before that.

## 1. Fixed facts

| Item | Value |
|---|---|
| Gecko ID | `baim@born-again-imagus` (U1; permanent) |
| Channel | AMO **unlisted** (signed by Mozilla, self-distributed) |
| `update_url` (U8) | `https://benwys.github.io/BAIM/updates.json`, in `browser_specific_settings.gecko`, from 0.2.0 |
| Signed XPI URL | `https://benwys.github.io/BAIM/xpi/baim-<version>.xpi` |
| Optional sieve pack (U10) | `https://benwys.github.io/BAIM/sieve/baim-sieve-full-<version>.json` |
| Minimum Firefox | `140.0` (manifest `strict_min_version`, repeated in `updates.json`) |
| Upload state | `src/.amo-upload-uuid`, written by `web-ext sign`. Never edit, delete or commit it (it is in `.gitignore`, R1). web-ext 10 never packs it, because it skips dotfiles |

Version numbers are never reused. AMO refuses a number it has seen once, even when that upload failed or was deleted.
A failed release therefore continues with the next patch version (for example 0.2.1).

## 2. Hosting (U8)

`updates.json` and the signed XPI files live on GitHub Pages of the BAIM repository, on an orphan branch `gh-pages`
that holds only the site:

```
gh-pages/
  .nojekyll
  updates.json
  xpi/baim-0.2.0.xpi
  sieve/baim-sieve-full-0.2.0.json    (optional, U10)
```

Settings → Pages → "Deploy from a branch", branch `gh-pages`, folder `/ (root)`. Never publish the `main` branch or
`docs/`: the site must contain only the files above.

**While the repository is private.** GitHub Pages works for a private repository only on GitHub Pro, Team or
Enterprise plans, and the published site is public anyway. GitHub Release assets of a private repository need a login,
so Firefox cannot download an XPI from there. That is why the XPI is served from Pages too, not from Releases. Without
a paid plan, one of these keeps the same URLs:
- make the BAIM repository public before 0.2.0, or
- publish the same tree from a public repository `benwys/benwys.github.io` under a folder `BAIM/`. When the BAIM
  repository later turns public and gets its own Pages site, move the files in one step and run §5 again.
  Never serve both at the same time.

Installed copies keep asking the `update_url` of the version they run. If the URL ever stops working, those installs
cannot find a new one by themselves, so the path `/BAIM/updates.json` must stay stable.

## 3. `updates.json` format

```json
{
  "addons": {
    "baim@born-again-imagus": {
      "updates": [
        {
          "version": "0.2.0",
          "update_link": "https://benwys.github.io/BAIM/xpi/baim-0.2.0.xpi",
          "update_hash": "sha256:<sha256 of the signed XPI, lower-case hex>",
          "applications": { "gecko": { "strict_min_version": "140.0" } }
        }
      ]
    }
  }
}
```

Rules:
- One entry per released version, in ascending order. Old entries and old XPI files stay, so a user can go back by hand.
- `update_link` is HTTPS. `update_hash` is the hash of the **signed** file that is uploaded, never of the unsigned build.
- `version` equals the manifest version in that XPI.
- No `update_info_url` while the repository is private.

Check before publishing (any Node ≥ 20):

```sh
node -e '
const fs = require("fs"), crypto = require("crypto");
const [json, xpi, version] = process.argv.slice(1);
const u = JSON.parse(fs.readFileSync(json, "utf8")).addons["baim@born-again-imagus"].updates.at(-1);
const hash = "sha256:" + crypto.createHash("sha256").update(fs.readFileSync(xpi)).digest("hex");
const ok = u.version === version && u.update_hash === hash
  && u.update_link === `https://benwys.github.io/BAIM/xpi/baim-${version}.xpi`
  && u.applications?.gecko?.strict_min_version === "140.0";
console.log(ok ? "updates.json OK" : "updates.json MISMATCH", u, hash); process.exit(ok ? 0 : 1);
' site/updates.json site/xpi/baim-0.2.0.xpi 0.2.0
```

## 4. Steps for an unlisted release

| # | Step | Who |
|---|---|---|
| 1 | The wave exit is reached on `main`: every row of the wave is green and no P0/P1 finding is open | Coordinator, verifier |
| 2 | Version bump: `src/manifest.json` `version` (Core) and `package.json` `version` (Test), same number, one commit | Core, Test |
| 3 | `CHANGELOG.md`: a section for the version with the B/N/MD/R IDs, in the existing style | UI |
| 4 | Gates on the release head: `npm run -s check && npm run -s lint && npm run -s test:unit && npm run -s test:e2e`, then the same E2E run with `BAIM_FIREFOX=<path to the Firefox 140 ESR binary>` (in the main checkout: `other/firefox-esr-140/firefox/firefox`). One Firefox at a time | Test |
| 5 | `npm run -s build` → `dist/baim-<version>.xpi`, then `npm run -s test:release` on it (Q3: file list without `background/sieve-remote.mjs` and dotfiles, manifest `update_url`, from R3 on the SPEC §11.1 permissions, `common/LICENSE.txt` equal to `LICENSE`, upgrade from a 0.1.0 profile) | Test |
| 6 | The rows of `docs/MANUAL-TEST.md` that need a human, on Firefox 161 and 140 ESR | Test, with the user |
| 7 | Sign (§4.1) | User |
| 8 | Check the signed file (§4.2) | User, or any member given the file |
| 9 | Publish on `gh-pages` (§4.3) | User |
| 10 | Update test (§5) | User, Test |
| 11 | Tag the release commit `v<version>`. Push only when the user asks | User |

### 4.1 Sign

```sh
export WEB_EXT_API_KEY=…  WEB_EXT_API_SECRET=…   # AMO API credentials; never in the repo, a commit or the board
npx web-ext sign --channel=unlisted --source-dir src --artifacts-dir dist \
  --ignore-files background/sieve-remote.mjs
```

The `--ignore-files` value must match the `build` script in `package.json`, because the release build leaves the remote
sieve feed out (U2). If the command times out while waiting for approval, run it again unchanged: web-ext resumes the
same upload through `src/.amo-upload-uuid`. If AMO rejects the upload, fix the cause and continue with the next patch
version (§1).

### 4.2 Check the signed file

1. `unzip -l` on the signed file shows `META-INF/mozilla.rsa`, `META-INF/cose.sig` and the other signature files.
2. Apart from `META-INF/`, its file list equals that of `dist/baim-<version>.xpi` from step 5. It does not contain
   `background/sieve-remote.mjs` or `.amo-upload-uuid`.
3. Its `manifest.json` has the release `version` and the U8 `update_url`.
4. Copy it to the site tree as `xpi/baim-<version>.xpi` (the name web-ext gives the download differs).

### 4.3 Publish

1. On `gh-pages`: add `xpi/baim-<version>.xpi`, then append the entry to `updates.json` (§3) and run the §3 check.
2. Commit the XPI and `updates.json` together and push `gh-pages`.
3. After the Pages deployment finishes (and up to about 10 minutes of CDN caching), check:
   - `curl -sSfI https://benwys.github.io/BAIM/updates.json` returns 200.
   - The XPI downloaded from its `update_link` has the same SHA-256 as `update_hash`.

### 4.4 Optional full sieve pack (U10)

The `full` profile is published as a file for Options → Sieve → Import (C2). It never goes into the XPI, and the
add-on never downloads it or links to it by itself.

```sh
mkdir -p /tmp/baim-full-pack
node scripts/build-sieve.mjs --profile=full \
  --out=/tmp/baim-full-pack/baim-sieve-full-<version>.json --meta=/tmp/baim-full-pack/meta.json
git status --short src/data   # must print nothing: both paths are given, so src/data stays untouched
```

Without `--meta`, the script overwrites `src/data/sieve-meta.json`, so both options are required. Before publishing,
import the file in a clean profile and check that the preview lists the extra rules and Apply works. Then add it under
`sieve/` on `gh-pages` and mention it in the `CHANGELOG.md` section.

## 5. Update test

Run it on Firefox 161 and on 140 ESR, one instance at a time, in fresh profiles. Set `extensions.logging.enabled` to
`true` in `about:config` so that the Browser Console shows the update check.

1. **Upgrade keeps data (every release).** Install the previous signed XPI. Change a shortcut, an `hz` option and one
   custom sieve rule. Install the new signed XPI over it from `about:addons` → gear → "Install Add-on From File". The
   changes are kept, the bundled sieve is merged (C1), and the console shows no `[BAIM` error. `test:release` covers the
   same path with unsigned builds; this step covers the signed files.
2. **Update check (0.2.0).** 0.2.0 is the first version with `update_url`, and installs of 0.1.0 never ask. In a
   profile with signed 0.2.0, `about:addons` → gear → "Check for Updates" reports no update. The console shows that
   `https://benwys.github.io/BAIM/updates.json` was fetched and parsed without an error. This proves the URL and the
   JSON before any user depends on them.
3. **Automatic update (from 0.3.0 on).** Publish the new version, then take a profile with the previous signed version
   installed and click "Check for Updates". The new version is installed (with automatic updates off it shows under
   "Available Updates"), and step 1's changes are still there.

If step 2 or 3 fails, put back the previous `updates.json` on `gh-pages` straight away. Users who already updated stay
on the new version, and the fix ships as the next patch version.

## 6. Who changes what

| File | Owner (ROADMAP-v2 groups) |
|---|---|
| `src/manifest.json` (`version`, `update_url`, permissions) | Core |
| `package.json` `version`, `test:release`, `docs/MANUAL-TEST.md` | Test |
| `CHANGELOG.md`, `README.md`, `LICENSE`, `src/common/LICENSE.txt` | UI |
| `docs/RELEASE.md` | Architect |
| AMO signing, `gh-pages`, tags, pushes | the user |

## 7. Listed 1.0.0 (U11)

U3 and U5 are settled, so 1.0.0 goes to the **listed** channel once R2, R3 and R4 are green.

- The listed package has **no** `update_url` (V2-W4-B). addons-linter reports `MANIFEST_UPDATE_URL` as an error for
  listed uploads; `npm run -s lint` runs with `--self-hosted` and does not show it, so R4 adds a lint run without that
  flag on the listed package.
- Sign with `--channel=listed`. This needs the AMO listing (name per U1, store texts, screenshots, licence MIT) and
  goes through human review. `docs/release/AMO-REVIEWER-NOTES.md` (V2-W4-R) answers the expected questions.
- After approval, add a final `updates.json` entry for 1.0.0 whose `update_link` is the AMO download URL of the listed
  file and whose `update_hash` is that file's SHA-256. Self-distributed installs then update to the listed 1.0.0. That
  version has no `update_url`, so from then on Firefox asks AMO for updates.
- Installs of 0.1.0 have no `update_url` either, so they too ask AMO, and should receive the listed version once it
  exists. Check this with a 0.1.0 profile after approval and record the result here.
- Keep `updates.json` online after the switch, for installs that have not updated yet.
