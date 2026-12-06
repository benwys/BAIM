"use strict";

(function () {
	const ext = typeof browser !== "undefined" ? browser : typeof chrome !== "undefined" ? chrome : null;
	const MSG = (globalThis.BAIM && globalThis.BAIM.lib && globalThis.BAIM.lib.msg) || {};
	const CMD_PREFS_GET = MSG.PREFS_GET || "prefs_get";
	const CMD_PREFS_PATCH = MSG.PREFS_PATCH || "prefs_patch";
	const CMD_PREFS_CHANGED = MSG.PREFS_CHANGED || "prefs_changed";
	const CMD_SIEVE_CHECK = MSG.SIEVE_CHECK || "sieve_check";

	let currentTls = null;
	let pendingWrites = 0;
	let userToggled = false;
	let writeChain = Promise.resolve();

	function _(key, fallback) {
		try {
			const translated = ext && ext.i18n && ext.i18n.getMessage(key);
			if (translated) return translated;
		} catch (err) {
			console.warn("[BAIM onboarding] i18n lookup failed:", key, err);
		}
		return fallback || "";
	}

	function applyLanguage() {
		try {
			const lang = ext && ext.i18n && typeof ext.i18n.getUILanguage === "function"
				? ext.i18n.getUILanguage()
				: "";
			if (lang) document.documentElement.lang = lang;
		} catch (err) {
			console.warn("[BAIM onboarding] UI language detection failed:", err);
		}

		const nodes = document.querySelectorAll("[data-lng]");
		for (const el of nodes) {
			const key = el.dataset.lng;
			if (!key) continue;
			const translated = _(key, "");
			if (translated) {
				const attr = el.dataset.lngattr;
				if (attr && /^(title|placeholder|aria-label)$/i.test(attr)) {
					el.setAttribute(attr, translated);
				} else {
					el.textContent = translated;
				}
			}
		}
	}

	function applyTheme(theme) {
		if (globalThis.BAIM?.options?.theme?.apply) {
			globalThis.BAIM.options.theme.apply(theme);
			return;
		}
		if (theme === "light" || theme === "dark") {
			document.documentElement.dataset.theme = theme;
		} else {
			delete document.documentElement.dataset.theme;
		}
	}

	function setStatus(id, text, state) {
		const el = document.getElementById(id);
		if (!el) return;
		el.textContent = text;
		if (state) {
			el.dataset.state = state;
		} else {
			delete el.dataset.state;
		}
	}

	function sendRequest(payload) {
		if (!ext || !ext.runtime || typeof ext.runtime.sendMessage !== "function") {
			return Promise.resolve({ error: "no_runtime" });
		}
		return Promise.resolve(ext.runtime.sendMessage(payload));
	}

	async function checkRemoteAvailability() {
		const section = document.getElementById("consent-section");
		if (!section) return;
		try {
			const res = await sendRequest({ cmd: CMD_SIEVE_CHECK });
			if (res && typeof res === "object" && res.error === "remote_disabled") {
				section.classList.add("remote_disabled_hidden");
				section.setAttribute("hidden", "");
			} else {
				section.classList.remove("remote_disabled_hidden");
				section.removeAttribute("hidden");
			}
		} catch (err) {
			console.warn("[BAIM onboarding] sieve_check failed:", err);
		}
	}

	async function loadPreferences({ allowCheckboxUpdate = true } = {}) {
		const checkbox = document.getElementById("tls_sieveConsent");
		const themeSel = document.getElementById("onboard_theme");
		const triggerSel = document.getElementById("onboard_actTrigger");
		try {
			const res = await sendRequest({ cmd: CMD_PREFS_GET, keys: ["tls", "ui", "hz", "onboarding"] });
			if (!res || typeof res !== "object" || res.error) {
				if (res && res.error) {
					console.error("[BAIM onboarding] prefs_get returned error:", res.error);
				}
				return;
			}
			if (res.tls && typeof res.tls === "object") {
				currentTls = Object.assign({}, res.tls);
				if (checkbox && pendingWrites === 0 && (allowCheckboxUpdate || !userToggled)) {
					checkbox.checked = Boolean(res.tls.sieveConsent);
				}
			}
			if (res.ui && typeof res.ui === "object") {
				applyTheme(res.ui.theme);
				if (themeSel && res.ui.theme) {
					themeSel.value = res.ui.theme;
				}
			}
			if (res.hz && typeof res.hz === "object" && triggerSel && typeof res.hz.actTrigger === "string") {
				triggerSel.value = res.hz.actTrigger;
			}
		} catch (err) {
			console.error("[BAIM onboarding] failed to load preferences:", err);
		}
	}

	async function saveConsent(checked, checkbox) {
		try {
			if (!currentTls) {
				const loaded = await sendRequest({ cmd: CMD_PREFS_GET, keys: ["tls"] });
				if (loaded && typeof loaded === "object" && !loaded.error && loaded.tls && typeof loaded.tls === "object") {
					currentTls = Object.assign({}, loaded.tls);
				}
			}
			const nextTls = Object.assign({}, currentTls || {}, { sieveConsent: checked });
			const res = await sendRequest({ cmd: CMD_PREFS_PATCH, patch: { tls: nextTls } });
			if (!res || res.error) {
				const reason = res && res.error ? res.error : "empty_response";
				throw new Error(String(reason));
			}
			currentTls = nextTls;
			setStatus("consent-status", _("ONBOARD_CONSENT_SAVED", "Preference saved."), "saved");
		} catch (err) {
			console.error("[BAIM onboarding] failed to save sieveConsent:", err);
			if (checkbox) {
				checkbox.checked = Boolean(currentTls && currentTls.sieveConsent);
			}
			setStatus("consent-status", _("ONBOARD_CONSENT_ERROR", "Could not save preference. Please try again from Options."), "error");
		} finally {
			pendingWrites = Math.max(0, pendingWrites - 1);
		}
	}

	async function saveQuickPatch(patch) {
		try {
			const res = await sendRequest({ cmd: CMD_PREFS_PATCH, patch });
			if (!res || res.error) {
				throw new Error(String(res?.error || "empty_response"));
			}
			setStatus("setup-status", _("ONBOARD_CONSENT_SAVED", "Preference saved."), "saved");
		} catch (err) {
			console.error("[BAIM onboarding] failed to save quick preference:", err);
			setStatus("setup-status", _("ONBOARD_CONSENT_ERROR", "Could not save preference. Please try again from Options."), "error");
		}
	}

	async function markCompleted() {
		try {
			const version = ext?.runtime?.getManifest?.().version || "1";
			await sendRequest({ cmd: CMD_PREFS_PATCH, patch: { onboarding: { completed: version } } });
		} catch (err) {
			console.warn("[BAIM onboarding] failed to mark onboarding completed:", err);
		}
	}

	function onConsentChange(event) {
		const checkbox = event.currentTarget;
		const checked = Boolean(checkbox.checked);
		userToggled = true;
		pendingWrites += 1;
		writeChain = writeChain.then(() => saveConsent(checked, checkbox));
	}

	function onBackgroundMessage(msg) {
		if (!msg || typeof msg !== "object" || msg.cmd !== CMD_PREFS_CHANGED) {
			return undefined;
		}
		if (Array.isArray(msg.changed) && (
			msg.changed.includes("tls") ||
			msg.changed.includes("ui") ||
			msg.changed.includes("ui.theme") ||
			msg.changed.some(k => k.startsWith("hz."))
		)) {
			loadPreferences({ allowCheckboxUpdate: true });
		}
		return undefined;
	}

	function init() {
		applyLanguage();

		const checkbox = document.getElementById("tls_sieveConsent");
		if (checkbox) {
			checkbox.addEventListener("change", onConsentChange);
		}

		const themeSel = document.getElementById("onboard_theme");
		if (themeSel) {
			themeSel.addEventListener("change", function () {
				const value = this.value;
				applyTheme(value);
				writeChain = writeChain.then(() => saveQuickPatch({ ui: { theme: value } }));
			});
		}

		const triggerSel = document.getElementById("onboard_actTrigger");
		if (triggerSel) {
			triggerSel.addEventListener("change", function () {
				const value = this.value;
				writeChain = writeChain.then(() => saveQuickPatch({ hz: { actTrigger: value } }));
			});
		}

		const openOptions = document.getElementById("open_options");
		if (openOptions) {
			openOptions.addEventListener("click", function () {
				markCompleted();
			});
		}

		if (ext && ext.runtime && ext.runtime.onMessage && typeof ext.runtime.onMessage.addListener === "function") {
			ext.runtime.onMessage.addListener(onBackgroundMessage);
		}

		loadPreferences({ allowCheckboxUpdate: false });
		checkRemoteAvailability();
	}

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", init, { once: true });
	} else {
		init();
	}
})();
