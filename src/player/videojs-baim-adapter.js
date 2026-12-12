"use strict";

(() => {
    // The full Video.js build already supplies WebVTT. Keep the upstream
    // novtt fallback from attempting to download a script.
    videojs.getTech("Tech").prototype.addWebVttScript_ = function() {
        this.trigger(typeof window.WebVTT === "function" ? "vttjsloaded" : "vttjserror");
    };

    const MenuButton = videojs.getComponent("MenuButton");
    const MenuItem = videojs.getComponent("MenuItem");
    const qualityLabel = browser.i18n.getMessage("VIDEO_QUALITY");
    const autoLabel = browser.i18n.getMessage("VIDEO_QUALITY_AUTO");

    class BaimQualitySelector extends MenuButton {
        constructor(player, options) {
            super(player, options);
            this.controlText(qualityLabel);
            this.setIcon("cog");

            const levels = player.qualityLevels();
            this.on(levels, ["addqualitylevel", "removequalitylevel"], () => {
                if (this.preferred && !Array.from(levels).includes(this.preferred)) this.preferred = null;
                this.applySelection();
                this.update();
            });
            this.on(player, "loadstart", () => {
                this.previous = undefined;
                this.select(null);
            });
            this.on(player, "fullscreenchange", () => {
                if (player.isFullscreen()) {
                    this.previous = this.preferred ?? null;
                    this.select(null);
                } else if (this.previous !== undefined) {
                    const previous = this.previous;
                    this.previous = undefined;
                    this.select(Array.from(levels).includes(previous) ? previous : null);
                }
            });
        }

        buildWrapperCSSClass() {
            return "vjs-max-quality-selector-button " + super.buildWrapperCSSClass();
        }

        createItems() {
            const levels = Array.from(this.player().qualityLevels());
            if (levels.length < 2) return [];

            const choices = levels.sort((a, b) => b.height - a.height || b.bitrate - a.bitrate).map(level => {
                const resolution = level.height ? level.height + "p" : "";
                const bitrate = level.bitrate ? Math.round(level.bitrate / 1000) + " kb/s" : "";
                const text = [resolution, bitrate].filter(Boolean).join(" · ") || level.id;
                return this.createItem(level, text);
            });
            return [this.createItem(null, autoLabel), ...choices];
        }

        createItem(level, text) {
            const item = new MenuItem(this.player(), {
                label: text,
                selectable: true,
                multiSelectable: false,
                selected: level === (this.preferred ?? null),
            });
            item.qualityLevel = level;
            this.on(item, ["click", "tap"], () => this.select(level));
            return item;
        }

        select(level) {
            const levels = this.player().qualityLevels();
            if (level && levels[levels.selectedIndex] !== level && level.enabled) {
                // VHS requests a fast switch when a rendition becomes enabled.
                level.enabled = false;
            }
            this.preferred = level;
            this.applySelection();
        }

        applySelection() {
            const chosen = this.preferred ?? null;
            for (const level of Array.from(this.player().qualityLevels())) {
                if (level !== chosen) level.enabled = !chosen;
            }
            if (chosen) chosen.enabled = true;
            for (const item of this.items ?? []) item.selected(item.qualityLevel === chosen);
        }
    }

    videojs.registerComponent("BaimQualitySelector", BaimQualitySelector);

    const audioPoster = `data:image/svg+xml;base64,PHN2ZyB2aWV3Qm94PSIwIDAgMTAwIDc1IiB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjxyZWN0IHdpZHRoPSIxMDAiIGhlaWdodD0iNzUiIGZpbGw9IiNmZmYiLz48cGF0aCBkPSJtMjkuNzYgMThoMi41MTg2djAuODE1MDNjNi4zMDI1IDEuMzkzOCA3LjAyMjcgNC4zMzExIDMuMzY4OSA4LjkzNzggMC4zODY1My00LjU3OTEtMC4wODk1MS01LjU1OTUtMy4zNjg5LTUuNzcyMnYxMS41NzZhMS40NzI5IDEuNDI1MyAwIDAgMSAwIDAuMTg1MDZjMCAxLjUwNDEtMS42Mjc1IDIuOTk2My0zLjY0MTYgMy4zMzQ5cy0zLjYzNzUtMC42MTAyOS0zLjYzNzUtMi4xMTgzYzAtMi4wNTE0IDIuOTEzMi0zLjgzNSA0Ljc2MDUtMy4yMDV6bTM3LjE0OCAwaDIuNTE4NnYwLjgxNTAzYzYuMjk4NSAxLjM5MzggNy4wMTg2IDQuMzMxMSAzLjM2NDkgOC45Mzc4IDAuNDA2ODgtNC41NzkxLTAuMDg5NTEtNS41NTk1LTMuMzY0OS01Ljc3MjJ2MTEuNTc2IDAuMTg1MDZjMCAxLjUwNDEtMS42Mjc1IDIuOTk2My0zLjY2MTkgMy4zMzQ5LTIuMDM0NCAwLjMzODYxLTMuNjYxOS0wLjYxMDI5LTMuNjYxOS0yLjExODMgMC0yLjA1MTQgMi45MTMyLTMuODM1IDQuNzYwNS0zLjIwNXYtMTMuNzUzem0tMTMuMjE5IDI3LjAyNmE0LjU4MTQgNC40MzM1IDAgMCAxIDEuODMwOSAwLjAzMTV2LTEyLjQzOGwtMTMuNjAyIDMuNzc1OXEwIDcuMzQ3MSAwIDE0LjY4NmMwIDIuMjkxNS0yLjYxMjIgMy45NjEtNC43MDc2IDQuMzMxMS0yLjU5OTkgMC40MzMxMS00LjcxMTYtMC43ODc0Ny00LjcxMTYtMi43NTYyczIuMTIzOS0zLjg3NDQgNC43MDc2LTQuMzA3NWE1LjI4OTQgNS4xMTg2IDAgMCAxIDIuNjQwNiAwLjE2NTM3di0xNy43ODFsMTcuNzE1LTMuOTAxOXYyMC4wMzNjMC4xOTUzIDIuMTI2Mi0yLjAzNDQgMy43MzY2LTMuODg5NyA0LjA0NzYtMi4xNzI3IDAuMzYyMjQtMy45MzA0LTAuNjYxNDgtMy45MzA0LTIuMjg3NiAwLTEuNjI2MSAxLjc1NzctMy4yMzY1IDMuOTMwNC0zLjU5ODd6Ii8+PC9zdmc+`;

    videojs.registerPlugin("baimMediaControls", function() {
        this.getChild("ControlBar").addChild("BaimQualitySelector");
        this.on("loadedmetadata", () => {
            const original = Array.from(this.audioTracks()).find(track =>
                /original/i.test(track.id) || /original/i.test(track.label));
            if (original) original.enabled = true;

            const audio = this.videoHeight() === 0;
            this.audioPosterMode(audio);
            this.poster(audio ? audioPoster : "");
        });
    });
})();
