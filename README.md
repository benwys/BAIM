# BAIM: Born Again Imagus

**BAIM: Born Again Imagus** is a hover-to-enlarge images, videos, and albums add-on built exclusively for **Firefox desktop (Firefox 140 ESR minimum, verified on Firefox 161)**. It combines the strongest capabilities of Imagus (0.9.8.74), Imagus mod (0.10.16), Imagus Reborn (2026.11.29), and Imagus Mass Download Mod (2026.12.02.1) into a clean, modular Manifest V2 codebase with zero telemetry, no `userScripts` permission prompt, and strict Mozilla Add-on Policy compliance.

## Contents

- [Features](#features)
- [Known Limitations (v1)](#known-limitations-v1)
- [Permissions & Privacy](#permissions--privacy)
- [Development, Testing & Release Build](#development-testing--release-build)
- [AMO Store Listing Texts (EN & PL)](#amo-store-listing-texts-en--pl)
- [AMO Screenshot List](#amo-screenshot-list)
- [Credits & Attribution](#credits--attribution)

---

## Features

- **Hover & Full Zoom:** Hover over thumbnails, `srcset` images, CSS background images, media links, and videos (including inside same-origin and cross-origin iframes) to view them full-size. Enter Full Zoom (`Z` or `Enter`) for drag/follow panning, rotation, horizontal/vertical flip, fit-mode cycling, backdrop dimming (`hz.backdrop`), hover size clamping (`hz.maxW`/`hz.maxH`), zoom-in-hover (`hz.zoomInHover`), exit-to-hover (`hz.fzExitTo`), and crisp pixelated rendering above 100% (`hz.pixelated`).
- **Rich Popup Toolbar & Media Info (`N4`):** Responsive, keyboard-focusable toolbar with one-click zoom ±, fit cycle, rotate, flip, video loop toggle, feature-detected Picture-in-Picture, save, open in tab, copy URL/caption/image (even cross-origin without CORS), reverse image search, and a live Media Info panel (MIME type, dimensions, file size, URL). Hardened against page-script injection with `isTrusted` + private button-action allow-listing.
- **Video, Strict-CSP HLS/DASH & Motion Comfort (`N6`, `N14`, `K2`, `S1`):**
  - Remembered video volume (debounced, persisted without mid-video reload), playback speed keys (`[` / `]` / `\`, ±0.25 step), loop toggle (`keys.videoLoop` + toolbar button), mouse-wheel volume (`hz.wheelVolume`), and feature-detected Picture-in-Picture (Firefox 153+, hidden automatically on Firefox 140–152 ESR; active PiP keeps playing after popup hide until `leavepictureinpicture`).
  - On-demand Video.js for HLS/DASH streams on normal pages, plus an automatic **extension-origin player frame (`player/player.html`)** paired over page-proof `runtime.connect` ports when a site's Content Security Policy blocks `blob:` workers (`worker-src 'none'`, `default-src 'none'`). Includes a 5 s localized error fallback (`O` opens the media page) so loaders never stall.
  - Reduce-motion modes (`hz.reduceMotion`: `system` / `on` / `off`) and configurable toast duration (`hz.toastMs`, `0` disables toasts).
- **Albums, Gallery Grid & Slideshow (`K3`, `P11`, `N7`):** Navigate multi-item albums with arrows, configurable jump steps (`hz.albumStep`), interactive Gallery Grid (`A`), album slideshow (`Shift+S`, interval `hz.slideshowSec`, stops on any key), and ±N neighbouring-item preloading (`hz.preloadAlbum`).
- **Layout-Safe Configurable Shortcuts (`N3`, `P6`):** Rebind every popup, album, media, and global action with modifier combos, layout-safe key matching (QWERTY, AZERTY, Cyrillic, Greek, Kana), live conflict detection, Firefox reserved-shortcut protection (including `Ctrl+Q`), numpad navigation toggle, and a modifier-guarded quick host-anchored site grant hotkey.
- **Private & Container Isolation:** Media resolves and downloads respect each tab's Firefox Multi-Account Container (`cookieStoreId`) and Private Browsing context so cookies never leak across containers.
- **Sieve Rules, Safe Offline Updates & URL Tester (`N8`, `N9`, `P9`):** Host-indexed matcher (`N12`) with a reproducible, syntax- and ReDoS-validated bundled sieve (681 SFW + mainstream allow-listed rules). Updates use a 3-way merge preview with side-by-side conflict resolution (`Keep mine` / `Take incoming`), SHA-256 display, validation & quarantine list, one-level Undo, local file/JSON import (no remote textarea URL fetching), and a built-in URL Rule Tester (`N9`).
- **Smart Saving & Versioned Settings (`N2`, `N5`, `P8`):** Filename templates (`{name}`, `{ext}`, `{host}`, `{date}`, etc.), per-site folder rules (`saveRules`), MIME-based extension detection, versioned JSON import/export (with automatic migration from Reborn and Imagus mod exports), and factory reset.
- **Optional Mass Download Module (`MD1`–`MD4`, Off by Default):**
  - **MD1 (Inert Gate):** Completely off by default (`md.enabled = false`) — zero content scripts injected, zero context menu items, and zero background activity until enabled in Options → **Mass Download**.
  - **MD2 (Gallery Save):** Adds per-tile checkboxes and `Select all` / `Save selected (N)` / `Save all` controls inside Gallery Grid (`A`), saving items in album order into your configured subfolder.
  - **MD3 (Download All Media):** Triggered from the right-click menu or configurable modifier shortcut (`keys.downloadAll`, unbound by default, never `Ctrl+Q`). Supports **`visible`** (skip albums), **`current`** (expand current gallery albums only), and **`all`** (expand all albums) modes, minimum image/video size filters, excluded extensions/keywords, HTML rejection, per-host circuit breaker, concurrency & delay throttling, and container/private-aware `Referer` downloads.
  - **MD4 (Progress Page):** Dedicated incremental-DOM progress tab (`options/mass-download-progress.html`) with live counters, status filters, per-row and batch Cancel/Retry, Clear, log export, theme sync, and zero polling or media fetches while idle.
- **Themes, Keyboard Accessibility & Localization (`N1`, `N10`, `N11`, `N13`):** First-run onboarding, System/Light/Dark themes across Options, Ace editor, Onboarding, Mass Download pages, and popup chrome; full keyboard Tab navigation with visible focus indicators and zero unlabeled controls; complete **English (`en`)** and **Polish (`pl`)** translations plus 12 community locales.

---

## Known Limitations (v1)

- **Strict-CSP Extension Player Frame (`S1`):**
  - *Referer & first-party cookies:* On pages whose CSP blocks `blob:` workers, HLS/DASH streams load inside BAIM's isolated `player/player.html` extension frame under the extension principal, so the page's `Referer` header and first-party cookies are not sent (rare for HLS/DASH; if a stream requires them, BAIM stops the spinner within 5 s and displays a localized error so you can press `O` to open the media page).
  - *Picture-in-Picture activation inside the frame:* Firefox requires user activation inside the player frame document itself for `requestPictureInPicture()`. On strict-CSP pages using the player frame, enter PiP via your shortcut while focused in Full Zoom or via the Video.js in-frame PiP control; triggering PiP from hover mode or the outer BAIM toolbar shows the localized PiP error toast while playback continues uninterrupted. (On normal pages without CSP worker blocking, in-page Video.js runs directly and both hover/Full Zoom shortcuts and the BAIM toolbar PiP button work.)
- **Picture-in-Picture minimum version:** Requires Firefox 153+ (`document.pictureInPictureEnabled`). On Firefox 140–152 ESR, the PiP toolbar button is hidden automatically and the shortcut shows a localized unsupported toast.
- **Synchronous `XMLHttpRequest` inside `to` rules:** Sync XHR rewriting (`D31`) covers async `res` rules; the rare synchronous `to` XHR path stays as-is in v1.

---

## Permissions & Privacy

BAIM declares `data_collection_permissions.required: ["none"]` in `src/manifest.json` and requires **Firefox 140.0 (ESR)** or newer. It collects **zero telemetry, zero analytics, and zero usage data**. Network requests occur strictly when resolving or downloading media you hover over or explicitly save.

| Permission / Manifest Entry | Why BAIM needs it |
|---|---|
| `<all_urls>` | Detect thumbnails and links on web pages, resolve full-size image/video URLs, and copy or save cross-origin media using the active tab's context. |
| `storage` | Save preferences, site grants, keyboard shortcuts, save rules, Mass Download settings, and sieve rules locally on your device. |
| `downloads` | Save hovered images/videos (`Ctrl+S`), expand per-site folders/templates, and handle optional Mass Download saves with proper `Referer` and container/private context. |
| `menus` | Provide right-click context menu actions (ignore element; Mass Download entry created only when `md.enabled` is turned on). |
| `alarms` | Schedule optional weekly checks in development builds (inactive in the self-contained AMO release build). |
| `clipboardWrite` | Copy media URLs, captions, or full cross-origin image data to your clipboard. |
| `cookies` | Read each tab's `cookieStoreId` so Private Windows and Multi-Account Containers fetch and download within their own isolated cookie jar. |
| `history` *(optional, off by default)* | Only requested if you explicitly enable "Add viewed links to browser history" in Options. |
| `content_security_policy` (`worker-src 'self' blob:`) & `web_accessible_resources` (`player/player.html`) | Allows the isolated extension player frame (`player/player.html`) to run bundled Video.js VHS `blob:` transmuxer workers on strict-CSP pages. No remote scripts and no `unsafe-eval`. |

### Self-Contained Release Policy (U2)

Per Mozilla Add-on Policies (§4.2, no remote code execution), the release XPI (`npm run build`) excludes `src/background/sieve-remote.mjs` (`--ignore-files background/sieve-remote.mjs`). In release builds, BAIM never fetches remote sieve rules from the network, and all remote sieve controls and consent banners are automatically hidden in Options and Onboarding. Rules update only through reviewed add-on releases (3-way merged with your edits) and manual local file/JSON import.

---

## Development, Testing & Release Build

### Requirements

- Node.js `>= 22.12`
- Firefox desktop `>= 140` ESR (automated E2E tested on Firefox 161)

### Setup & Verification Gates

```bash
npm ci
npm run -s check       # JSON validity, node --check on all JS/MJS, manifest refs
npm run -s lint        # web-ext lint (0 errors; warnings strictly within SPEC §9 allow-list)
npm run -s test:unit   # Node unit test suite (grants, url, filename, shortcuts, schema, sieve, locales, MD, S1)
npm run -s test:e2e    # Live Firefox 161 WebDriver BiDi end-to-end suite (local loopback fixtures)
npm run build:sieve    # Reproducibly rebuild src/data/sieve.json and src/data/sieve-meta.json
```

### Building the Release XPI (AMO / Self-Contained)

`npm run build` produces `dist/baim-<version>.xpi` without `background/sieve-remote.mjs` (`npm run build:dev` keeps it for local C3 remote-update testing):

```bash
npm run -s build
# Runs: web-ext build --source-dir src --artifacts-dir dist --overwrite-dest --ignore-files background/sieve-remote.mjs --filename baim-{version}.xpi
```

Verify that the built XPI contains no remote fetcher and passes `web-ext lint` with zero errors:

```bash
python3 -m zipfile -l dist/baim-*.xpi | grep sieve-remote   # must print nothing (exit 1)
npx --no-install web-ext lint --source-dir dist/baim-*.xpi
```

To test unpacked in Firefox: open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → select `src/manifest.json` (or `manifest.json` from an unpacked release XPI).

Design documentation, architecture spec, and manual test checklist live in `docs/` (`docs/SPEC.md`, `docs/ROADMAP.md`, `docs/MANUAL-TEST.md`).

---

## AMO Store Listing Texts (EN & PL)

### English (`en-US`)

#### Name

`BAIM: Born Again Imagus`

#### Summary *(198 / 250 chars)*

> Hover over thumbnails and links to view full-size images, videos, and albums in Firefox. Configurable shortcuts, Dark mode, safe offline sieve rules, full keyboard accessibility, and zero telemetry.

#### Description

**BAIM: Born Again Imagus** brings fast, private, hover-to-enlarge media viewing to **Firefox desktop (Firefox 140 ESR and newer)**.

Move your cursor over any thumbnail, image, CSS background, iframe image, or media link to preview the full-size image, video, or multi-item album without leaving the page. BAIM unifies the best features of the Imagus ecosystem in a clean Firefox-native Manifest V2 add-on — no `userScripts` setup prompt, zero telemetry, and full respect for Private Windows and Multi-Account Containers.

**Key Features**
- **Instant Hover & Full Zoom:** Enlarge images, animations, videos, and HLS/DASH streams on hover. Press `Z` or `Enter` for Full Zoom with pan/drag, rotate, flip, fit-mode cycling, backdrop dimming, hover max-size clamping, zoom-in-hover, exit-to-hover, and pixelated scaling for pixel art.
- **Action Toolbar & Media Info:** Access zoom ±, rotate, flip, fit cycle, video loop, Picture-in-Picture, save, open in tab, copy URL/caption/image (even cross-origin without CORS), and inspect live media type, dimensions, file size, and URL.
- **Video, Strict-CSP Streaming & Motion Comfort:** Remembered video volume, playback speed keys (`[` / `]` / `\`), loop toggle, mouse-wheel volume, Picture-in-Picture (Firefox 153+, gracefully hidden on 140–152 ESR), reduce-motion modes, and configurable toast duration. On strict-CSP pages that block web workers, HLS/DASH streams automatically play in an isolated extension player frame with a 5-second localized fallback (`O` opens the media page).
- **Albums, Gallery Grid & Slideshow:** Step through multi-image galleries, jump by custom increments, browse all items in Gallery Grid (`A`), run a timed slideshow (`Shift+S`), and preload neighbouring album items.
- **Customizable Shortcuts:** Rebind every action with modifier combos, layout-safe support (QWERTY, AZERTY, Cyrillic, Greek, Kana), conflict detection, and Firefox reserved-key protection.
- **Safe Offline Sieve Rules & URL Tester:** Ships with 681 validated site rules that work completely offline. Includes a built-in URL rule tester, local file/JSON import, 3-way merge diff preview with side-by-side conflict resolution, and one-level Undo.
- **Smart Saving & Backups:** Customize filename templates and per-site download folders with automatic MIME extension detection. Export/import settings (including migration from Imagus Reborn and Imagus mod).
- **Optional Mass Download (Off by Default):** Completely inert while disabled (zero scripts injected). Enable it in Options for Gallery Grid multi-select saving, whole-page filtered bulk downloads (`visible`, `current`, or `all` album modes; size, extension, and keyword filters; concurrency and delay controls), and an incremental-DOM progress page with cancel/retry and zero idle polling.
- **Themes & Keyboard Accessibility:** System, Light, and Dark themes across Options, rule editor, Onboarding, Mass Download, and popup chrome; full Tab navigation with visible focus rings and labeled controls; complete English and Polish support.

**Known Limitations**
- On strict-CSP sites using the isolated HLS/DASH player frame, page `Referer`/first-party cookies are not sent, and Picture-in-Picture requires pressing the shortcut inside Full Zoom or using the in-frame Video.js PiP button (normal pages support PiP from hover and the toolbar directly).

#### Permissions Rationale (English)

- **Access your data for all websites (`<all_urls>`):** Required to detect hoverable thumbnails/links on pages you browse (including iframes), resolve full-size media URLs, and copy/save cross-origin media.
- **Store local data (`storage`):** Stores your preferences, site block/allow grants, custom shortcuts, save rules, Mass Download settings, and sieve rules locally.
- **Download files (`downloads`):** Saves hovered images/videos (`Ctrl+S`) using your filename templates and per-site folder rules, and powers the optional Mass Download module.
- **Context menus (`menus`):** Adds right-click actions to ignore elements on a page (and the optional Mass Download menu item only when Mass Download is enabled).
- **Clipboard write (`clipboardWrite`):** Copies media URLs, captions, or full images to your clipboard when triggered by you.
- **Cookies / containers (`cookies`):** Keeps media requests and downloads isolated inside each tab's Private Browsing or Multi-Account Container cookie jar.
- **Alarms (`alarms`):** Background scheduler (inactive for remote sieve checks in the self-contained AMO release).
- **History (`history`, optional — off by default):** Only requested if you turn on browser-history logging for previewed links in Options.
- **Extension CSP (`worker-src 'self' blob:`) & `player/player.html`:** Allows bundled Video.js transmuxer workers to play HLS/DASH streams inside the isolated player frame on strict-CSP pages; no remote scripts and no `unsafe-eval`.
- **Privacy & Policy:** Zero telemetry, zero analytics, and zero remote code execution (`data_collection_permissions: ["none"]`). The AMO release omits `background/sieve-remote.mjs` completely; all sieve rules ship with reviewed releases or are imported locally by the user.

---

### Polski (`pl`)

#### Nazwa

`BAIM: Born Again Imagus`

#### Podsumowanie *(195 / 250 znaków)*

> Najeżdżaj na miniatury i linki, aby powiększać obrazy, filmy i albumy w Firefoksie. Konfigurowalne skróty, tryb ciemny, bezpieczne reguły offline, pełna dostępność klawiaturowa i zero telemetrii.

#### Opis

**BAIM: Born Again Imagus** to szybki i dbający o prywatność dodatek do **Firefoksa (od wersji 140 ESR)** do powiększania obrazów, filmów i albumów po najechaniu kursorem.

Najedź na miniaturę, obraz tła CSS, obraz w ramce iframe lub link do multimediów, aby natychmiast zobaczyć pełny rozmiar bez opuszczania strony. BAIM łączy najlepsze funkcje ekosystemu Imagus w czystym dodatku Manifest V2 stworzonym specjalnie dla Firefoksa — bez uprawnień `userScripts`, bez telemetrii i z pełnym poszanowaniem okien prywatnych oraz Kontenerów.

**Najważniejsze funkcje**
- **Natychmiastowy podgląd i Pełne powiększenie:** Powiększaj obrazy, animacje, filmy i strumienie HLS/DASH po najechaniu myszą. Naciśnij `Z` lub `Enter`, aby przejść do pełnego powiększenia z przesuwaniem, obrotem, odbiciem, zmianą dopasowania, przyciemnianiem tła, limitem rozmiaru, powiększaniem w trybie najechania, powrotem do podglądu i skalowaniem pikselowym powyżej 100%.
- **Pasek narzędzi i informacje o mediach:** Szybki dostęp do powiększania ±, obrotu, odbicia, zmiany dopasowania, zapętlania wideo, Obrazu w obrazie, zapisu, otwarcia w nowej karcie, kopiowania adresu/opisu/obrazu (nawet bez nagłówków CORS) oraz panelu informacji (typ MIME, wymiary, rozmiar pliku, URL).
- **Wideo, strumienie HLS/DASH na stronach ze ścisłym CSP i komfort ruchu:** Zapamiętywanie głośności, skróty prędkości odtwarzania (`[` / `]` / `\`), przełącznik zapętlania, regulacja głośności kółkiem myszy, Obraz w obrazie (Firefox 153+, automatycznie ukrywany w 140–152 ESR), tryby ograniczania ruchu i regulowany czas powiadomień. Na stronach ze ścisłą polityką CSP blokującą workery strumienie HLS/DASH odtwarzają się automatycznie w izolowanej ramce odtwarzacza dodatku z 5-sekundowym zlokalizowanym komunikatem błędu (`O` otwiera stronę wideo).
- **Albumy, siatka galerii i pokaz slajdów:** Przeglądaj wieloelementowe albumy klawiszami strzałek, skacz o zadaną liczbę pozycji, otwieraj interaktywną siatkę galerii (`A`), uruchamiaj pokaz slajdów (`Shift+S`) i wstępnie wczytuj sąsiednie elementy albumu.
- **Konfigurowalne skróty:** Dowolnie zmieniaj skróty z modyfikatorami, obsługą różnych układów klawiatury (QWERTY, AZERTY, cyrylica, grecki, kana), wykrywaniem konfliktów i ochroną skrótów zastrzeżonych przez Firefoksa.
- **Bezpieczne reguły (sieve) offline i tester URL:** Zawiera 681 zweryfikowanych reguł działających całkowicie offline, wbudowany tester adresów URL, import z pliku/JSON, trójstronne scalanie zmian z podglądem konfliktów obok siebie oraz cofanie (Cofnij).
- **Inteligentny zapis i kopie zapasowe:** Szablony nazw plików, reguły folderów dla witryn z wykrywaniem rozszerzenia z MIME oraz eksport/import ustawień (z migracją danych z Imagus Reborn i Imagus mod).
- **Opcjonalne Pobieranie masowe (domyślnie wyłączone):** Gdy jest wyłączone, moduł pozostaje całkowicie nieaktywny (brak wstrzykiwanych skryptów). Po włączeniu udostępnia zapis zaznaczonych pozycji w siatce galerii (`A`), filtrowane pobieranie wszystkich mediów ze strony (tryby albumów: tylko widoczne `visible`, bieżąca galeria `current`, wszystkie `all`; filtry rozmiaru, rozszerzeń i słów kluczowych; limity równoległości i opóźnień) oraz stronę postępu z anulowaniem, ponawianiem i brakiem zapytań w stanie bezczynności.
- **Motywy i dostępność klawiaturowa:** Motyw systemowy, jasny i ciemny w Opcjach, edytorze reguł, ekranie powitalnym, Pobieraniu masowym i podglądzie; pełna nawigacja klawiszem Tab z widocznym fokusem i opisanymi kontrolkami; kompletne polskie i angielskie tłumaczenie.

**Znane ograniczenia**
- Na stronach ze ścisłym CSP korzystających z izolowanej ramki odtwarzacza HLS/DASH nie są wysyłane nagłówek `Referer` ani ciasteczka strony, a tryb Obraz w obrazie wymaga użycia skrótu w Pełnym powiększeniu lub przycisku PiP wewnątrz odtwarzacza (na zwykłych stronach skrót i pasek narzędzi działają bezpośrednio).

#### Uzasadnienie uprawnień (Polski)

- **Dostęp do danych na wszystkich stronach (`<all_urls>`):** Niezbędny do wykrywania miniatur i linków na odwiedzanych witrynach (także w ramkach iframe), rozpoznawania pełnych adresów mediów oraz kopiowania/zapisywania obrazów z innych domen.
- **Przechowywanie danych lokalnych (`storage`):** Zapisuje lokalnie ustawienia, listy witryn (filtry), skróty, reguły zapisu, ustawienia Pobierania masowego i reguły (sieve).
- **Pobieranie plików (`downloads`):** Zapisuje podglądane obrazy i filmy (`Ctrl+S`) zgodnie z szablonami nazw i folderów oraz obsługuje opcjonalne Pobieranie masowe.
- **Menu kontekstowe (`menus`):** Dodaje akcję ignorowania elementu w menu prawego przycisku myszy (oraz pozycję Pobierania masowego wyłącznie po jego włączeniu).
- **Zapis do schowka (`clipboardWrite`):** Kopiuje adres URL, podpis lub cały obraz do schowka na żądanie użytkownika.
- **Ciasteczka / kontenery (`cookies`):** Zapewnia izolację zapytań i pobrań w ramach bieżącego okna prywatnego lub Kontenera Firefoksa.
- **Alarmy (`alarms`):** Harmonogram w tle (nieaktywny dla zdalnych reguł w samodzielnym wydaniu AMO).
- **Historia (`history`, opcjonalne — domyślnie wyłączone):** Wymagane wyłącznie po ręcznym włączeniu opcji dodawania odwiedzonych linków do historii w Opcjach.
- **CSP dodatku (`worker-src 'self' blob:`) i `player/player.html`:** Umożliwia wbudowanym workerom Video.js odtwarzanie strumieni HLS/DASH w izolowanej ramce na stronach ze ścisłym CSP; brak zdalnych skryptów i brak `unsafe-eval`.
- **Prywatność i zasady:** Zero telemetrii, zero analityki, zero pobierania zdalnego kodu (`data_collection_permissions: ["none"]`). Wydanie AMO całkowicie pomija plik `background/sieve-remote.mjs` — wszystkie reguły są dostarczane w zweryfikowanych wydaniach lub importowane lokalnie przez użytkownika.

---

## AMO Screenshot List

Target size: **1280×800** (or **2400×1600** HiDPI, 16:10, PNG). Use clean, non-copyrighted demo media or BAIM local fixtures.

| # | Scene | What to highlight | EN Caption | PL Caption |
|---|---|---|---|---|
| 1 | **Hover Preview** | Hovering a thumbnail on a clean gallery page showing crisp full-size popup, caption bar with dimensions, and subtle hover highlight | Instant hover-to-enlarge preview with dimensions and caption | Natychmiastowy podgląd pełnego obrazu z wymiarami i opisem |
| 2 | **Full Zoom, Toolbar & Media Info** | Full Zoom (`Z`) with dimmed backdrop (`hz.backdrop`), expanded toolbar buttons, and open Media Info panel (`image/png`, dimensions, size, URL) | Full Zoom mode with action toolbar, backdrop dimming, and live media info | Tryb pełnego powiększenia z paskiem narzędzi, przyciemnieniem tła i informacjami o pliku |
| 3 | **Album Gallery Grid & Gallery Save** | Multi-image album with Gallery Grid (`A`) open, `2/4` counter, and optional Mass Download checkboxes (`Select all` / `Save selected`) | Browse multi-image albums in the interactive gallery grid with optional bulk save | Przeglądaj wieloelementowe albumy w interaktywnej siatce galerii z opcjonalnym masowym zapisem |
| 4 | **Video Popup, Loop & PiP** | WebM/HLS video playing in popup with playback controls, remembered volume, speed indicator, loop toggle, and PiP button | Video and HLS/DASH playback with remembered volume, speed, loop, and Picture-in-Picture | Odtwarzanie wideo i HLS/DASH z pamięcią głośności, prędkością, zapętlaniem i Obrazem w obrazie |
| 5 | **Options — Dark Theme** | Options `#settings` tab in Dark theme showing theme selector, reduce-motion, toast duration, filename template, and per-site folder rules | Dark, Light, and System themes with motion controls and per-site save folders | Motyw ciemny, jasny i systemowy oraz ustawienia ruchu i folderów zapisu |
| 6 | **Shortcuts & Conflict Guard** | Options `#tools` tab showing layout-safe rebindable shortcuts, modifier badges, and conflict/reserved-key warning banner | Layout-safe configurable shortcuts with conflict and reserved-key protection | Konfigurowalne skróty niezależne od układu klawiatury z wykrywaniem konfliktów |
| 7 | **Sieve Tester & 3-Way Diff Preview** | Options `#sieve` tab showing URL Rule Tester results alongside the 3-way merge diff preview modal (`Keep mine` / `Take incoming`, SHA-256) | Built-in URL rule tester and 3-way merge preview with side-by-side conflict resolution | Wbudowany tester reguł URL i podgląd trójstronnego scalania z porównaniem zmian |
| 8 | **Mass Download Settings & Progress** | Paired view of Options `#mass-download` (album modes `visible`/`current`/`all`, filters, off by default) and the incremental-DOM Progress page (`mass-download-progress.html`) | Optional Mass Download module with album modes, filters, and live progress tracking | Opcjonalny moduł Pobierania masowego z trybami albumów, filtrami i stroną postępu |

---

## Credits & Attribution

- **Imagus** (0.9.8.74) by Deathamns — original hover-zoom architecture and sieve format.
- **Imagus mod** (0.10.16) — community feature additions adapted and hardened in BAIM.
- **Imagus Reborn** (2026.11.29) — MV2/Firefox modernization, Ace editor integration, and async-rule transformer foundation.
- **Imagus Mass Download Mod** (2026.12.02.1) — inspiration for host-anchored grants, gallery saving, and bulk download filtering/circuit-breaker patterns.
- **Bundled Sieve Rules:** Built reproducibly from a pinned snapshot of [`kuzn123/Imagus-Sieve-RuBoard`](https://github.com/kuzn123/Imagus-Sieve-RuBoard) (commit `aa7abe32`, 2026-12-01, SFW + mainstream allow-list profile, 681 rules) with all rule `note` attributions preserved.
- **Translations:** Community translators listed in `src/data/locales.json`, with complete English (`en`) and Polish (`pl`) catalogs maintained in `src/_locales/`.
- **License:** Released under the [MIT License](LICENSE) (also shipped in the XPI as `src/common/LICENSE.txt`), crediting the upstream Imagus projects and bundled sieve contributors.
