# BAIM: Born Again Imagus

**Version 1.0.0 · Firefox desktop 140 ESR or newer**

Hover over a thumbnail or link to preview an image, watch a video or browse an album without leaving the page. BAIM can also open a full-size view, copy a video frame or save a selection from a gallery.

[Quick start](#quick-start) · [Screenshots](#screenshots) · [Permissions and privacy](#permissions-and-privacy) · [Build and test](#build-and-test) · [Changelog](CHANGELOG.md)

## Quick start

1. In Firefox’s Add-ons Manager (`about:addons`), open BAIM’s options. The welcome page lets you choose between automatic previews and holding a key to preview. You can reopen it from **Info** or import settings from Imagus, Imagus mod or Imagus Reborn.
2. Point to a thumbnail on a web page. If you chose a hold key, keep it pressed. Move the pointer away to dismiss the preview.
3. Press **Z** for Full Zoom. Drag to pan, select caption text or use the toolbar to rotate, flip and inspect the file. Press **Esc** to exit.

| While a preview is open | Default shortcut |
| --- | --- |
| Browse the previous or next album item | ← / → |
| Open the gallery grid | A |
| Start a slideshow | Shift+S |
| Slow down or speed up video | `[` / `]` |
| Copy an image or the current video frame | I |
| Save the current file | Ctrl+S |
| Open the media in a tab | O |

Use Options to change shortcuts, choose toolbar buttons and their corner, adjust the hover delay or exclude sites. You can also switch themes, reduce motion and enable a filmstrip for albums.

### Saving files

Choose a filename template and per-site folders. For example, set the folder to `{page_host}` to group files by the site you were browsing. You can convert WebP and AVIF images to PNG or JPEG when saving.

**Mass Download** is off by default. Once enabled, press **A** to open the gallery, tick the tiles you want and choose **Save selected**. You can also start a page scan from the context menu. Choose which albums to expand, filter by size, extension or keyword, then review the selection. The progress page lets you pause, resume and retry downloads.

### Site rules and playback

The **sieve** is a collection of rules that find the original media behind thumbnails and links. Test a URL in the sieve editor, filter modified rules and compare incoming changes with your edits. The release includes the rules and omits the remote rule fetcher. Updates arrive with the add-on or through local imports. **Import only trusted rules** because they can contain JavaScript.

BAIM loads Video.js on demand for HLS and DASH. When a site blocks the player’s workers, BAIM can use an isolated player frame. Streams that require the page’s cookies or Referer may fail there. Press **O** to open the media directly. Picture-in-Picture depends on Firefox support. In the isolated player, use the player’s own control or the shortcut with focus inside the player in Full Zoom.

## Screenshots

| Preview an image | Inspect it in Full Zoom |
| --- | --- |
| ![A larger image and caption over a thumbnail gallery](tests/screenshots/01-hover.png) | ![Full Zoom with the toolbar and media information panel](tests/screenshots/02-zoom.png) |
| **Browse an album** | **Play video** |
| ![Album grid with controls for saving selected items](tests/screenshots/03-gallery.png) | ![Video preview with playback controls](tests/screenshots/04-video.png) |
| **Customize the appearance** | **Set shortcuts** |
| ![BAIM options in the dark theme](tests/screenshots/05-settings.png) | ![Keyboard shortcut settings and conflict detection](tests/screenshots/06-shortcuts.png) |
| **Inspect site rules** | **Manage downloads** |
| ![Sieve editor with rule testing and update comparison](tests/screenshots/07-sieve.png) | ![Mass Download settings and queue progress](tests/screenshots/08-downloads.png) |

## Permissions and privacy

BAIM stores preferences and rules locally and collects no telemetry. Previews, preloading and downloads contact the websites hosting the content. Using reverse image search sends the image URL to the selected search service.

| Required permission | What it enables |
| --- | --- |
| `<all_urls>` | Find thumbnails and links on pages and in frames, then load media from the same or another site. |
| `storage` | Keep settings, shortcuts and sieve rules in Firefox. |
| `downloads` | Save single files and optional batches. |
| `menus` | Ignore an item or start an enabled batch download from the context menu. |
| `clipboardWrite` | Copy a URL, caption, image or video frame on request. |
| `cookies` | Use the tab’s Firefox container or private browsing context for requests and downloads. |

No optional permission is requested at installation.

- **History** (`history`) lets you mark previewed links as visited or toggle an entry with **H**.
- **Allow request header changes for sieve rules** requests `webRequest` and `webRequestBlocking` together. Some hosts check headers such as Referer or Origin before serving media. BAIM identifies and changes only its own marked rule requests to [supported sites](src/data/sieve-headers.json). Turning the switch off removes both permissions.

## Build and test

Use Node.js 22.12 or newer and Firefox desktop. From the repository root, run the following commands.

```bash
npm ci
npm run -s check
npm run -s lint
npm run -s test:unit
npm run -s test:e2e
npm run -s test:e2e:esr
npm run -s build
npm run -s test:release
```

To regenerate the eight screenshots from local fixtures, install FFmpeg with libvpx support and run `npm run screenshots`.

To try the source temporarily, open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and select `src/manifest.json`. Run `npm run build:sieve` to regenerate the rules from the [pinned snapshot](sieve/upstream.json).

The listed build produces `dist/baim-1.0.0.xpi` without a self-hosted update URL. See the [release guide](docs/RELEASE.md), [manual checks](docs/MANUAL-TEST.md) and AMO listing drafts in [English](docs/release/store/en.md) and [Polish](docs/release/store/pl.md).

## Credits and license

BAIM builds on Imagus by Deathamns, Imagus mod, Imagus Reborn and Imagus Mass Download Mod. The bundled sieve draws on [Imagus-Sieve-RuBoard](https://github.com/kuzn123/Imagus-Sieve-RuBoard) and community rule authors. Kenko2 and [Jaidlab](https://github.com/Jaidlab/imagus-sieves) supplied the source material for request header rules. See the [translator credits](src/data/locales.json) and [library provenance](src/lib/PROVENANCE.md).

BAIM is released under the [MIT License](LICENSE). The same license and upstream notices ship in the extension as `common/LICENSE.txt`.
