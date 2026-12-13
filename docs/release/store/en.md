# BAIM: Born Again Imagus

## Summary

Hover over a thumbnail or link to preview images, videos and albums in Firefox. Zoom in, browse with the arrow keys or save selected files without leaving the page.

## Description

Point to a thumbnail to see a larger image, read its caption or play a video. Press Z for Full Zoom, then drag to explore details. In an album, use the left and right arrows to move between items or press A to see the whole gallery.

Choose which buttons appear on the preview toolbar and where it sits. Change keyboard shortcuts, set a delay before previews open or limit previews to selected sites. You can import settings from Imagus, Imagus mod or Imagus Reborn.

Press Ctrl+S to save the current file. Choose a filename template and separate folders for different sites. For larger collections, enable Mass Download to pick items from a gallery, filter files by size or type, and pause or resume the queue.

BAIM runs on Firefox for desktop, version 140 or later. It stores settings locally and collects no telemetry. Previews and downloads contact the sites that host the content. The add-on includes site rules called the sieve. You can inspect and test them in Options. Only import rules you trust, as they can contain JavaScript.

## Permissions

- Access to data on all websites lets BAIM detect thumbnails and links, including in embedded frames, and load media from other domains.
- Local storage (storage) keeps your settings and site rules.
- Download access (downloads) saves individual files and batches.
- Context menus (menus) let you ignore an item or start a batch download when enabled.
- Clipboard access (clipboardWrite) copies a link, caption or image at your request.
- Cookie access (cookies) lets BAIM use the correct Firefox container or private browsing context for media requests and downloads.

### Optional permissions

Both features are off by default. BAIM requests access only when you choose to enable them.

- Browsing history (history) lets BAIM mark previewed links as visited or remove a link from history with a shortcut.
- Some sites require specific request headers before they return media. When you select “Allow request header changes for sieve rules”, Firefox asks for webRequest to identify matching requests and webRequestBlocking to change headers such as Referer or Origin before sending them. BAIM changes only its own marked rule requests to supported sites. Turning the option off removes both permissions.
