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
})();
