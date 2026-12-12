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

    // Embedded SVG follows the popup's color-scheme, including live theme changes.
    const audioPoster = "data:image/svg+xml," + encodeURIComponent(`
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 75">
            <style>
                rect { fill: #f8f8ff }
                path { fill: #181820 }
                @media (prefers-color-scheme: dark) {
                    rect { fill: #1c1c22 }
                    path { fill: #f0f0f5 }
                }
            </style>
            <rect width="100" height="75"/>
            <path d="M43 24l19-4v22a5 4 -15 1 1-3-4V26l-13 3v17a5 4 -15 1 1-3-4z"/>
        </svg>`);

    videojs.registerPlugin("baimMediaControls", function(onSpeedSelected) {
        const bar = this.getChild("ControlBar");
        bar.addChild("BaimQualitySelector");
        for (const item of bar.getChild("PlaybackRateMenuButton").items) {
            const select = event => {
                if (event.isTrusted && (event.type === "click" || event.key === " " || event.key === "Enter")) {
                    onSpeedSelected(item.rate);
                }
            };
            const element = item.el();
            element.addEventListener("click", select);
            element.addEventListener("keydown", select);
            item.one("dispose", () => {
                element.removeEventListener("click", select);
                element.removeEventListener("keydown", select);
            });
        }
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
