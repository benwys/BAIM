# BAIM — Born Again Imagus

**BAIM (Born Again Imagus)** is a hover-to-enlarge images, videos, and albums add-on built exclusively for **Firefox desktop (Firefox 140+ / ESR)**. It combines the strongest capabilities of Imagus (0.9.8.74), Imagus mod (0.10.16), Imagus Reborn (2026.11.29), and Imagus Mass Download Mod (2026.12.02.1) into a clean, modular Manifest V2 codebase with zero telemetry, no `userScripts` permission prompt, and strict Mozilla Add-on Policy compliance.

## Contents

- [Features](#features)
- [Permissions & Privacy](#permissions--privacy)
- [Development, Testing & Release Build](#development-testing--release-build)
- [AMO Store Listing Texts (EN & PL)](#amo-store-listing-texts-en--pl)
- [AMO Screenshot List](#amo-screenshot-list)
- [Credits & Attribution](#credits--attribution)

---

## Features

- **Hover & Full Zoom:** Hover over thumbnails, `srcset` images, CSS background images, media links, and videos to view them full-size. Enter Full Zoom (`Z` or `Enter`) for drag/follow panning, rotation, horizontal/vertical flip, fit-mode cycling, backdrop dimming, hover zoom clamping (`maxW`/`maxH`), zoom-in-hover, and crisp pixelated rendering above 100%.
- **Rich Popup Toolbar & Media Info:** Responsive, keyboard-focusable toolbar with one-click zoom ±, fit cycle, rotate, flip, save, open in tab, copy URL/caption/image, reverse image search, and a live Media Info panel (MIME type, dimensions, file size, URL).
- **Video, HLS/DASH & Motion Comfort:** Remembered volume, playback speed controls (`[` / `]` / `\`), loop toggle, mouse-wheel volume option, Picture-in-Picture support (feature-detected, Firefox 153+), on-demand Video.js for HLS/DASH streams, reduce-motion modes (`system` / `on` / `off`), and configurable toast duration (`0` disables toasts).
- **Albums & Gallery Grid:** Navigate multi-item albums with arrows, configurable jump steps, gallery grid (`A`), slideshow, and neighbouring-item preloading.
- **Layout-Safe Configurable Shortcuts:** Rebind every popup, album, media, and global action with modifier combos, layout-safe key matching (Latin, AZERTY, Cyrillic, Greek, Kana), live conflict detection, Firefox reserved-shortcut protection, numpad navigation toggle, and a modifier-guarded quick site-grant hotkey.
- **Private & Container Isolation:** Media resolves and downloads respect each tab's Firefox Multi-Account Container (`cookieStoreId`) and Private Browsing context so cookies never leak across containers.
- **Sieve Rules, Safe Offline Updates & Tester:** Host-indexed matcher with a reproducible, syntax- and ReDoS-validated bundled sieve (681 SFW + mainstream allow-listed rules). Updates use a 3-way merge preview with side-by-side conflict resolution, SHA-256 display, validation reporting, one-level Undo, local file/JSON import, and a built-in URL Rule Tester.
- **Smart Saving & Versioned Settings:** Filename templates (`{name}`, `{ext}`, `{host}`, `{date}`, etc.), per-site folder rules, MIME-based extension detection, versioned JSON import/export (with automatic migration from Reborn and Imagus mod exports), and factory reset.
- **Optional Mass Download Module (Off by Default):** Completely inert when disabled (zero extra scripts injected). Includes configurable subfolder templates, album modes (`visible` / `current` / `all`), size/extension/keyword filters, concurrency and delay controls, and an isolated progress view.
- **Themes, Accessibility & Localization:** System, Light, and Dark themes across Options, Ace rule editor, Onboarding, and popup chrome; full keyboard Tab navigation with visible focus indicators and labeled controls; complete **English (`en`)** and **Polish (`pl`)** translations plus 12 community locales.

---

## Permissions & Privacy

BAIM declares `data_collection_permissions.required: ["none"]` in `src/manifest.json`. It collects **zero telemetry, zero analytics, and zero usage data**. Network requests occur strictly when resolving or downloading media you hover over or explicitly save.

| Permission | Why BAIM needs it |
|---|---|
| `<all_urls>` | Detect thumbnails and links on web pages, resolve full-size image/video URLs, and copy or save cross-origin media using the active tab's context. |
| `storage` | Save settings, site grants, keyboard shortcuts, save rules, and sieve rules locally on your device. |
| `downloads` | Save hovered images/videos (`Ctrl+S`), expand per-site folders/templates, and handle optional Mass Download saves with proper `Referer` and container/private context. |
| `menus` | Provide right-click context menu actions (ignore element; Mass Download entry only when enabled). |
| `alarms` | Schedule optional weekly update checks in development builds (inactive in the self-contained AMO release build). |
| `clipboardWrite` | Copy media URLs, captions, or full cross-origin image data to your clipboard. |
| `cookies` | Read each tab's `cookieStoreId` so Private Windows and Multi-Account Containers fetch and download within their own isolated cookie jar. |
| `history` *(optional, off by default)* | Only requested if you explicitly enable "Add viewed links to browser history" in Options. |

### Self-Contained Release Policy (U2)

Per Mozilla Add-on Policies (§4.2, no remote code execution), the release XPI excludes `src/background/sieve-remote.mjs` (`--ignore-files background/sieve-remote.mjs`). In release builds, BAIM never fetches remote sieve rules from the network, and all remote sieve controls and consent banners are automatically hidden in Options and Onboarding. Rules are updated through reviewed add-on releases (3-way merged with your edits) and manual local file/JSON import.

---

## Development, Testing & Release Build

### Requirements

- Node.js `>= 22.12`
- Firefox desktop `>= 140` (verified on Firefox 161)

### Setup & Verification Gates

```bash
npm ci
npm run -s check       # JSON validity, node --check on all JS/MJS, manifest refs
npm run -s lint        # web-ext lint (0 errors required; warnings within SPEC §9 allow-list)
npm run -s test:unit   # Node unit test suite (grants, url, filename, shortcuts, schema, sieve, locales, MD)
npm run -s test:e2e    # Live Firefox 161 WebDriver BiDi end-to-end suite (local loopback fixtures)
npm run build:sieve    # Reproducibly rebuild src/data/sieve.json and src/data/sieve-meta.json
```

### Building the Release XPI (AMO / Self-Contained)

The release package omits `background/sieve-remote.mjs`:

```bash
npm run build
# Equivalent direct command:
npx --no-install web-ext build \
  --source-dir src \
  --artifacts-dir dist \
  --overwrite-dest \
  --ignore-files background/sieve-remote.mjs \
  --filename "baim-{version}.xpi"
```

Verify that the built archive contains no remote fetcher and passes `web-ext lint` with zero errors:

```bash
python3 -m zipfile -l dist/baim-*.xpi | grep sieve-remote   # must print nothing (exit 1)
npx --no-install web-ext lint --source-dir dist/baim-*.xpi
```

To test unpacked in Firefox: open `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → select `src/manifest.json` (or `manifest.json` from an unpacked release XPI).

Design documentation and roadmap live in `docs/` (`docs/SPEC.md`, `docs/ROADMAP.md`, `docs/MANUAL-TEST.md`).

---

## AMO Store Listing Texts (EN & PL)

### English (`en-US`)

#### Name

`BAIM — Born Again Imagus`

#### Summary *(198 / 250 chars)*

> Hover over thumbnails and links to view full-size images, videos, and albums in Firefox. Configurable shortcuts, Dark mode, safe offline sieve rules, full keyboard accessibility, and zero telemetry.

#### Description

**BAIM — Born Again Imagus** brings fast, private, hover-to-enlarge media viewing to Firefox.

Move your cursor over any thumbnail, image, CSS background, or media link to preview the full-size image, video, or multi-item album without leaving the page. BAIM unifies the best features of the Imagus ecosystem in a clean Firefox-native Manifest V2 add-on — no `userScripts` setup prompt, no telemetry, and full respect for Private Windows and Multi-Account Containers.

**Key Features**
- **Instant Hover & Full Zoom:** Enlarge images, animations, videos, and HLS/DASH streams on hover. Press `Z` or `Enter` for Full Zoom with pan/drag, rotate, flip, fit modes, backdrop dimming, max-size clamping, zoom-in-hover, and pixelated scaling for pixel art.
- **Action Toolbar & Media Info:** Access zoom, rotate, flip, fit cycle, save, open in tab, copy URL/caption/image (even on cross-origin images without CORS), and inspect live media type, dimensions, file size, and URL.
- **Video Comfort & Accessibility:** Remembered video volume, playback speed keys (`[` / `]` / `\`), loop toggle, mouse-wheel volume, Picture-in-Picture (Firefox 153+), reduce-motion modes, and configurable toast duration.
- **Albums & Gallery Grid:** Step through multi-image galleries, jump by custom increments, or press `A` to browse every item in an interactive grid.
- **Customizable Shortcuts:** Rebind every action with modifier combos, layout-safe support (QWERTY, AZERTY, Cyrillic, Greek, Kana), conflict detection, and Firefox reserved-key protection.
- **Safe Offline Sieve Rules:** Ships with 681 validated site rules that work completely offline. Includes a URL rule tester, local file/JSON import, 3-way merge diff preview with side-by-side conflict resolution, and one-level Undo.
- **Smart Saving & Backups:** Customize filename templates and per-site download folders with automatic MIME extension detection. Export/import settings (including migration from Imagus Reborn and Imagus mod).
- **Optional Mass Download (Off by Default):** Keep it disabled for zero overhead, or enable it in Options for filtered bulk downloads with concurrency and delay controls.
- **Themes & Keyboard Navigation:** System, Light, and Dark themes across Options, rule editor, and popup chrome; complete keyboard accessibility; full English and Polish support.

#### Permissions Rationale (English)

- **Access your data for all websites (`<all_urls>`):** Required to detect hoverable thumbnails/links on pages you browse, resolve full-size media URLs, and copy/save cross-origin media.
- **Store unlimited/local data (`storage`):** Stores your preferences, site block/allow grants, custom shortcuts, save rules, and sieve rules locally.
- **Download files (`downloads`):** Saves hovered images/videos (`Ctrl+S`) using your filename templates and per-site folder rules, and powers the optional Mass Download module.
- **Context menus (`menus`):** Adds right-click actions to ignore elements on a page (and optional Mass Download when enabled).
- **Clipboard write (`clipboardWrite`):** Copies media URLs, captions, or full images to your clipboard when triggered by you.
- **Cookies / containers (`cookies`):** Keeps media requests and downloads isolated inside each tab's Private Browsing or Multi-Account Container cookie jar.
- **Alarms (`alarms`):** Background scheduler (inactive for remote sieve checks in the self-contained AMO release).
- **History (`history`, optional — off by default):** Only requested if you turn on browser-history logging for previewed links in Options.
- **Privacy & Policy:** Zero telemetry, zero third-party analytics, and zero remote code execution. The AMO build omits the remote sieve fetcher entirely; all sieve rules are bundled and reviewed with each release or imported locally by the user.

---

### Polski (`pl`)

#### Nazwa

`BAIM — Born Again Imagus`

#### Podsumowanie *(195 / 250 znaków)*

> Najeżdżaj na miniatury i linki, aby powiększać obrazy, filmy i albumy w Firefoksie. Konfigurowalne skróty, tryb ciemny, bezpieczne reguły offline, pełna dostępność klawiaturowa i zero telemetrii.

#### Opis

**BAIM — Born Again Imagus** to szybki i dbający o prywatność dodatek do Firefoksa do powiększania obrazów, filmów i albumów po najechaniu kursorem.

Najedź na miniaturę, obraz tła CSS lub link do multimediów, aby natychmiast zobaczyć pełny rozmiar bez opuszczania strony. BAIM łączy najlepsze funkcje ekosystemu Imagus w czystym dodatku Manifest V2 stworzonym specjalnie dla Firefoksa — bez uciążliwych uprawnień `userScripts`, bez telemetrii i z pełnym poszanowaniem okien prywatnych oraz Kontenerów.

**Najważniejsze funkcje**
- **Natychmiastowy podgląd i Pełne powiększenie:** Powiększaj obrazy, animacje, filmy i strumienie HLS/DASH po najechaniu myszą. Naciśnij `Z` lub `Enter`, aby przejść do pełnego powiększenia z przesuwaniem, obrotem, odbiciem, przyciemnianiem tła, limitem rozmiaru, powiększaniem w trybie najechania i skalowaniem pikselowym powyżej 100%.
- **Pasek narzędzi i informacje o mediach:** Szybki dostęp do powiększania, obrotu, odbicia, zmiany dopasowania, zapisu, otwarcia w nowej karcie, kopiowania adresu/opisu/obrazu (nawet bez nagłówków CORS) oraz panelu informacji (typ MIME, wymiary, rozmiar pliku, URL).
- **Wideo i komfort ruchu:** Zapamiętywanie głośności, skróty prędkości odtwarzania (`[` / `]` / `\`), przełącznik zapętlania, regulacja głośności kółkiem myszy, Obraz w obrazie (Firefox 153+), tryb ograniczania ruchu oraz regulowany czas powiadomień.
- **Albumy i siatka galerii:** Przeglądaj wieloelementowe albumy klawiszami strzałek, skacz o zadaną liczbę pozycji lub otwórz interaktywną siatkę galerii klawiszem `A`.
- **Konfigurowalne skróty:** Dowolnie zmieniaj skróty z modyfikatorami, obsługą różnych układów klawiatury (QWERTY, AZERTY, cyrylica, grecki, kana), wykrywaniem konfliktów i ochroną skrótów zastrzeżonych przez Firefoksa.
- **Bezpieczne reguły (sieve) offline:** Zawiera 681 zweryfikowanych reguł działających całkowicie offline, wbudowany tester adresów URL, import z pliku/JSON, trójstronne scalanie zmian z podglądem konfliktów obok siebie oraz cofanie (Cofnij).
- **Inteligentny zapis i kopie zapasowe:** Szablony nazw plików, reguły folderów dla witryn z wykrywaniem rozszerzenia z MIME oraz eksport/import ustawień (z migracją danych z Imagus Reborn i Imagus mod).
- **Opcjonalne Pobieranie masowe (domyślnie wyłączone):** Gdy jest wyłączone, moduł pozostaje całkowicie nieaktywny. Po włączeniu udostępnia filtrowane pobieranie wielu plików z kontrolą równoległości i opóźnień.
- **Motywy i dostępność:** Motyw systemowy, jasny i ciemny w Opcjach, edytorze reguł i podglądzie; pełna nawigacja klawiaturą (Tab) z widocznym fokusem; kompletne polskie i angielskie tłumaczenie.

#### Uzasadnienie uprawnień (Polski)

- **Dostęp do danych na wszystkich stronach (`<all_urls>`):** Niezbędny do wykrywania miniatur i linków na odwiedzanych witrynach, rozpoznawania pełnych adresów mediów oraz kopiowania/zapisywania obrazów z innych domen.
- **Przechowywanie danych lokalnych (`storage`):** Zapisuje lokalnie ustawienia, listy witryn (filtry), skróty, reguły zapisu i reguły regułownika (sieve).
- **Pobieranie plików (`downloads`):** Zapisuje podglądane obrazy i filmy (`Ctrl+S`) zgodnie z szablonami nazw i folderów oraz obsługuje opcjonalne Pobieranie masowe.
- **Menu kontekstowe (`menus`):** Dodaje akcję ignorowania elementu w menu prawego przycisku myszy (oraz akcję Pobierania masowego tylko po jego włączeniu).
- **Zapis do schowka (`clipboardWrite`):** Kopiuje adres URL, podpis lub cały obraz do schowka na żądanie użytkownika.
- **Ciasteczka / kontenery (`cookies`):** Zapewnia izolację zapytań i pobrań w ramach bieżącego okna prywatnego lub Kontenera Firefoksa.
- **Alarmy (`alarms`):** Harmonogram w tle (nieaktywny dla zdalnych reguł w samodzielnym wydaniu AMO).
- **Historia (`history`, opcjonalne — domyślnie wyłączone):** Wymagane wyłącznie po ręcznym włączeniu opcji dodawania odwiedzonych linków do historii w Opcjach.
- **Prywatność i zasady:** Zero telemetrii, zero analityki, zero pobierania zdalnego kodu. Wydanie AMO pomija moduł zdalnego pobierania reguł — wszystkie reguły są dostarczane z wydaniem lub importowane lokalnie przez użytkownika.

---

## AMO Screenshot List

Target size: **1280×800** (or **2400×1600** HiDPI, 16:10, PNG). Use clean, non-copyrighted demo media or BAIM local fixtures.

| # | Scene | What to highlight | EN Caption | PL Caption |
|---|---|---|---|---|
| 1 | **Hover Preview** | Hovering a thumbnail on a clean gallery page showing crisp full-size popup, caption bar with dimensions, and subtle hover highlight | Instant hover-to-enlarge preview with dimensions and caption | Natychmiastowy podgląd pełnego obrazu z wymiarami i opisem |
| 2 | **Full Zoom, Toolbar & Media Info** | Full Zoom (`Z`) with dimmed backdrop (`hz.backdrop`), expanded toolbar buttons, and open Media Info panel (`image/png`, dimensions, size, URL) | Full Zoom mode with action toolbar, backdrop dimming, and live media info | Tryb pełnego powiększenia z paskiem narzędzi, przyciemnieniem tła i informacjami o pliku |
| 3 | **Album Gallery Grid** | Multi-image album with gallery grid (`A`) open and `2/4` counter visible | Browse multi-image albums in the interactive gallery grid | Przeglądaj wieloelementowe albumy w interaktywnej siatce galerii |
| 4 | **Video Popup & Controls** | WebM/HLS video playing in popup with custom controls, volume, speed indicator, and PiP toolbar button | Video and HLS playback with remembered volume, speed controls, and Picture-in-Picture | Odtwarzanie wideo i HLS z pamięcią głośności, kontrolą prędkości i Obrazem w obrazie |
| 5 | **Options — Dark Theme** | Options `#settings` tab in Dark theme showing theme selector, reduce-motion, save filename template, and per-site folder rules | Dark, Light, and System themes with filename templates and per-site save folders | Motyw ciemny, jasny i systemowy oraz szablony nazw i folderów zapisu |
| 6 | **Shortcuts & Conflict Guard** | Options `#tools` tab showing rebindable shortcuts, modifier badges, and conflict/reserved-key warning banner | Layout-safe configurable shortcuts with conflict and reserved-key protection | Konfigurowalne skróty niezależne od układu klawiatury z wykrywaniem konfliktów |
| 7 | **Sieve Tester & 3-Way Diff Preview** | Options `#sieve` tab showing URL Rule Tester results alongside the 3-way merge diff preview modal (`Keep mine` / `Take incoming`, SHA-256) | Built-in URL rule tester and 3-way merge preview with side-by-side conflict resolution | Wbudowany tester reguł URL i podgląd trójstronnego scalania z porównaniem zmian |
| 8 | **Onboarding & Mass Download Settings** | Split or paired view of first-run Onboarding (`onboarding.html`) and the optional Mass Download tab (`#mass-download`, off by default) | Clean onboarding and optional Mass Download module (disabled by default) | Przejrzyste wprowadzenie i opcjonalny moduł Pobierania masowego (domyślnie wyłączony) |

---

## Credits & Attribution

- **Imagus** (0.9.8.74) by Deathamns — original hover-zoom architecture and sieve format.
- **Imagus mod** (0.10.16) — community feature additions adapted and hardened in BAIM.
- **Imagus Reborn** (2026.11.29) — MV2/Firefox modernization, Ace editor integration, and async-rule transformer foundation.
- **Imagus Mass Download Mod** (2026.12.02.1) — inspiration for host-anchored grants, gallery saving, and bulk download filtering/circuit-breaker patterns.
- **Bundled Sieve Rules:** Built reproducibly from a pinned snapshot of [`kuzn123/Imagus-Sieve-RuBoard`](https://github.com/kuzn123/Imagus-Sieve-RuBoard) (commit `aa7abe32`, 2026-12-01, SFW + mainstream allow-list profile, 681 rules) with all rule `note` attributions preserved. *(Upstream repository has no explicit LICENSE file; licence confirmation tracked under U3 before public AMO release.)*
- **Translations:** Community translators listed in `src/data/locales.json`, with complete English (`en`) and Polish (`pl`) catalogs maintained in `src/_locales/`.
