# AMO validation warnings: listed 1.0.0

Upload of `dist/baim-1.0.0.xpi` (SHA-256 `345a4e830120294f63d993285078f76fc6763d3114d86ac4c5eec44f9ad93bf0`) to the
listed channel on 2026-12-19. AMO reported 0 errors and the warnings below. All of them are known and explained in
[AMO-REVIEWER-NOTES.md](AMO-REVIEWER-NOTES.md).

| # | Warning | File | Explanation | Action for a later version |
|---|---|---|---|---|
| 1 | `"content_security_policy" allows remote code execution` / a custom `content_security_policy` needs additional review | `manifest.json` | CSP is `script-src 'self'; object-src 'self'; worker-src 'self' blob:`. It has no `unsafe-eval`, no `unsafe-inline` and no remote origins. `worker-src blob:` is needed for Video.js HLS/DASH workers | None while Video.js needs blob workers |
| 2 | `strict_min_version` requires Firefox for Android 140, before 142 introduced `browser_specific_settings.gecko.data_collection_permissions` | `manifest.json` | BAIM targets Firefox desktop only. Android is not selected as a compatible platform | Optional: add `browser_specific_settings.gecko_android.strict_min_version: "142.0"` or keep Android off |
| 3 | The Function constructor is eval | `content/sieve/runtime.js` line 242, column 33 | `PVI.toFunction` compiles sieve `url`/`to` rules from storage in the content-script sandbox (reviewer notes, "Sieve model") | None. This is how the sieve works. Keep the reviewer notes up to date after a sieve refresh |
| 4 | Unsafe assignment to innerHTML | `lib/ace/ace.js` 1:60509 and 1:144767 | Unmodified vendored Ace (`lib/PROVENANCE.md`) | None. Do not patch vendored files |
| 5 | Unsafe assignment to innerHTML | `lib/ace/ext-language_tools.js`, `ext-inline_autocomplete.js`, `ext-prompt.js`, each 1:45304 | Unmodified vendored Ace extensions | None |
| 6 | Unsafe assignment to innerHTML | `lib/video.js` 9143:7 and 21856:7 | Unmodified vendored Video.js | None |

**Channel mistake:** 1.0.0 was uploaded to the **unlisted** channel ("On your own"), so AMO signed it but did not list
it. A version cannot change channel, so the same code was resubmitted as listed **1.0.2** ("On this site"). 1.0.1 had already been uploaded and deleted, so AMO refuses that number.

## Next version checklist

- The version number must be higher than 1.0.0, because AMO never accepts a used number again.
- Choose the **MIT** license in the upload form. 1.0.0 was approved with an empty license field, and AMO does not
  allow editing the license of an approved version.
- After `npm run sieve:bump`, check that `scripts/build-sieve.mjs` (Acorn guard) still finds no remote code, and update
  the rule list in the reviewer notes.
- Run the manual checks in [MANUAL-TEST.md](../MANUAL-TEST.md). They were skipped for 1.0.0.
- Compare the new AMO warnings with this file. Any new warning outside `lib/` needs a fix or a reviewer-notes entry.
