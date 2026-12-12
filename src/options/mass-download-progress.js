"use strict";

(function (root) {
	const ext = typeof root.browser !== "undefined"
		? root.browser
		: (typeof root.chrome !== "undefined" ? root.chrome : null);
	const getI18nMessage = ext && ext.i18n && typeof ext.i18n.getMessage === "function"
		? ext.i18n.getMessage.bind(ext.i18n)
		: null;
	const MSG = (root.BAIM && root.BAIM.lib && root.BAIM.lib.msg) || {};
	const CMD_PREFS_GET = MSG.PREFS_GET || "prefs_get";
	const CMD_PREFS_CHANGED = MSG.PREFS_CHANGED || "prefs_changed";

	const STATUS_META = Object.freeze({
		queued: { key: "MD_PROG_STATUS_QUEUED", fallback: "Queued", cls: "status-queued" },
		in_progress: { key: "MD_PROG_STATUS_IN_PROGRESS", fallback: "In progress", cls: "status-in_progress" },
		completed: { key: "MD_PROG_STATUS_COMPLETED", fallback: "Completed", cls: "status-completed" },
		failed: { key: "MD_PROG_STATUS_FAILED", fallback: "Failed", cls: "status-failed" },
		skipped: { key: "MD_PROG_STATUS_SKIPPED", fallback: "Skipped", cls: "status-skipped" },
		canceled: { key: "MD_PROG_STATUS_CANCELED", fallback: "Canceled", cls: "status-canceled" },
	});

	const PHASE_META = Object.freeze({
		idle: { key: "MD_PROG_PHASE_IDLE", fallback: "Idle" },
		scanning: { key: "MD_PROG_PHASE_SCANNING", fallback: "Scanning page..." },
		downloading: { key: "MD_PROG_PHASE_DOWNLOADING", fallback: "Downloading..." },
		picking: { key: "MD_PROG_PICKING", fallback: "Choose files" },
		paused: { key: "MD_PROG_PHASE_PAUSED", fallback: "Paused" },
		done: { key: "MD_PROG_PHASE_DONE", fallback: "Complete" },
		disabled: { key: "DISABLED", fallback: "Disabled" },
	});

	const PAUSE = { key: "MD_PROG_PAUSE", fallback: "Pause" };
	const RESUME = { key: "MD_PROG_RESUME", fallback: "Resume" };
	const PREVIOUS = { key: "MD_PROG_PREVIOUS_DOWNLOAD", fallback: "Downloaded previously" };
	const labels = {
		picker: ["MD_PROG_PICKER", "Review files before downloading from scans this session"],
		forget: ["MD_PROG_FORGET", "Forget download history"],
		forgot: ["MD_PROG_FORGOT", "Download history cleared"],
		forgetError: ["MD_PROG_FORGET_ERROR", "Could not clear download history"],
		tooLarge: ["MD_BLOB_TOO_LARGE", "Page retry exceeds the 10 MiB limit"],
	};
	const rowRecords = new Map();
	let activeFilter = "all";
	let mdDisabled = false;
	let lastState = {
		sessionId: 0,
		active: false,
		phase: "idle",
		stats: { total: 0, queued: 0, inProgress: 0, completed: 0, failed: 0, skipped: 0, canceled: 0 },
	};

	const els = {};

	function _(key, fallback) {
		if (getI18nMessage && key) {
			try {
				const translated = getI18nMessage(key);
				if (translated) return translated;
			} catch (err) {
				console.warn("[BAIM md-progress] i18n lookup failed:", key, err);
			}
		}
		return fallback || key || "";
	}

	function applyLanguage() {
		try {
			const lang = ext && ext.i18n && typeof ext.i18n.getUILanguage === "function"
				? ext.i18n.getUILanguage()
				: "";
			if (lang) document.documentElement.lang = lang;
			const dir = getI18nMessage ? getI18nMessage("@@bidi_dir") : "";
			document.documentElement.dir = dir === "rtl" ? "rtl" : "ltr";
		} catch (err) {
			console.warn("[BAIM md-progress] UI language detection failed:", err);
			if (!document.documentElement.dir) document.documentElement.dir = "ltr";
		}

		const nodes = document.querySelectorAll("[data-lng]");
		for (const el of nodes) {
			const key = el.dataset.lng;
			if (!key) continue;
			const translated = _(key, "");
			if (!translated) continue;
			const attrs = el.dataset.lngattr;
			if (attrs) {
				for (const name of attrs.split(",")) {
					const trimmed = name.trim();
					if (/^(title|placeholder|aria-label)$/i.test(trimmed)) {
						el.setAttribute(trimmed, translated);
					}
				}
			} else {
				el.textContent = translated;
			}
		}
	}

	function applyTheme(theme) {
		if (root.BAIM && root.BAIM.options && root.BAIM.options.theme && typeof root.BAIM.options.theme.apply === "function") {
			root.BAIM.options.theme.apply(theme);
			return;
		}
		if (theme === "light" || theme === "dark") {
			document.documentElement.dataset.theme = theme;
		} else {
			delete document.documentElement.dataset.theme;
		}
	}

	function sendRequest(payload) {
		if (!ext || !ext.runtime || typeof ext.runtime.sendMessage !== "function") {
			return Promise.resolve({ error: "no_runtime" });
		}
		return Promise.resolve(ext.runtime.sendMessage(payload)).catch((err) => ({
			error: "send_failed",
			message: err?.message || String(err),
		}));
	}

	function showError(message) {
		if (!els.errorBanner || !els.errorText) return;
		if (!message) {
			els.errorBanner.hidden = true;
			els.errorText.textContent = "";
			return;
		}
		els.errorText.textContent = message;
		els.errorBanner.hidden = false;
	}

	function setDisabledState(disabled) {
		mdDisabled = Boolean(disabled);
		els.forget.disabled = mdDisabled;
		els.picker.disabled = mdDisabled;
		if (mdDisabled) els.saveSelected.hidden = true;
		if (els.disabledBanner) {
			els.disabledBanner.hidden = !mdDisabled;
		}
		if (mdDisabled) {
			updatePhase("disabled");
			if (els.pauseResume) els.pauseResume.disabled = true;
			if (els.cancelAll) els.cancelAll.disabled = true;
			if (els.retryFailed) els.retryFailed.disabled = true;
			if (els.clearCompleted) els.clearCompleted.disabled = true;
			if (els.clearAll) els.clearAll.disabled = true;
			if (els.saveLog) els.saveLog.disabled = true;
		} else if (els.saveLog) {
			els.saveLog.disabled = false;
		}
	}

	function isSafeHttpUrl(rawUrl) {
		if (typeof rawUrl !== "string") return false;
		try {
			const u = new URL(rawUrl);
			return u.protocol === "http:" || u.protocol === "https:";
		} catch {
			return false;
		}
	}

	function displayNameForRow(row) {
		if (row.filename) return row.filename;
		if (typeof row.url === "string" && row.url) {
			try {
				const u = new URL(row.url);
				const seg = u.pathname.slice(u.pathname.lastIndexOf("/") + 1);
				if (seg) return decodeURIComponent(seg);
			} catch {
				// Fall through to URL.
			}
			return row.url.slice(0, 80);
		}
		return `#${row.index || ""}`;
	}

	function detailTextForRow(row) {
		const parts = [];
		if (row.error === "md_blob_too_large") parts.push(_(...labels.tooLarge));
		else if (row.error) parts.push(String(row.error));
		else if (row.reason === "previous_download") parts.push(_(PREVIOUS.key, PREVIOUS.fallback));
		else if (row.reason) parts.push(String(row.reason));
		if (typeof row.attempts === "number" && row.attempts > 1) {
			parts.push(`#${row.attempts}`);
		}
		if (typeof row.candidateCount === "number" && row.candidateCount > 1) {
			parts.push(`${(row.candidateIdx || 0) + 1}/${row.candidateCount}`);
		}
		return parts.join(" \u00b7 ");
	}

	function matchesFilter(status, filter) {
		if (filter === "all") return true;
		if (filter === "active") return status === "queued" || status === "in_progress";
		return status === filter;
	}

	function updateEmptyState() {
		if (!els.emptyState) return;
		let visibleCount = 0;
		for (const rec of rowRecords.values()) {
			if (!rec.tr.hidden) {
				visibleCount += 1;
				break;
			}
		}
		els.emptyState.hidden = visibleCount > 0;
	}

	function updatePhase(phase) {
		if (!els.phase) return;
		const key = Object.prototype.hasOwnProperty.call(PHASE_META, phase) ? phase : "idle";
		const meta = PHASE_META[key];
		els.phase.dataset.phase = key;
		els.phase.textContent = _(meta.key, meta.fallback);
	}

	function updateSelection() {
		const picking = lastState.phase === "picking";
		els.saveSelected.hidden = !picking;
		let count = 0;
		for (const rec of rowRecords.values()) {
			rec.pick.hidden = !picking || rec.status !== "queued";
			if (!rec.pick.hidden && rec.pick.checked) count++;
		}
		if (picking) {
			els.saveSelected.disabled = count === 0;
			els.saveSelected.textContent = getI18nMessage("MD_GAL_SAVE_SELECTED", [String(count)]);
		}
	}

	function updateStats(stats, meta = {}) {
		const wasPicking = lastState.phase === "picking";
		if (typeof meta.picker === "boolean") lastState.picker = meta.picker;
		if (meta.active === false) lastState.picker = false;
		if (stats && typeof stats === "object") {
			lastState.stats = {
				total: Number(stats.total) || 0,
				queued: Number(stats.queued) || 0,
				inProgress: Number(stats.inProgress) || 0,
				completed: Number(stats.completed) || 0,
				failed: Number(stats.failed) || 0,
				skipped: Number(stats.skipped) || 0,
				canceled: Number(stats.canceled) || 0,
			};
		}
		if (typeof meta.active === "boolean") lastState.active = meta.active;
		if (typeof meta.phase === "string" && meta.phase) lastState.phase = meta.phase;
		if (typeof meta.sessionId === "number") lastState.sessionId = meta.sessionId;

		const st = lastState.stats;
		if (els.countTotal) els.countTotal.textContent = String(st.total);
		if (els.countCompleted) els.countCompleted.textContent = String(st.completed);
		if (els.countInProgress) els.countInProgress.textContent = String(st.inProgress);
		if (els.countQueued) els.countQueued.textContent = String(st.queued);
		if (els.countFailed) els.countFailed.textContent = String(st.failed);
		if (els.countSkipped) els.countSkipped.textContent = String(st.skipped);
		if (els.countCanceled) els.countCanceled.textContent = String(st.canceled);

		if (mdDisabled) return;

		updatePhase(lastState.phase);
		if (wasPicking || lastState.phase === "picking") updateSelection();
		const hasActive = lastState.active || st.inProgress > 0 || st.queued > 0;
		const hasRetryable = st.failed > 0 || st.canceled > 0;
		const hasFinishedRows = Array.from(rowRecords.values()).some(
			(rec) => rec.status !== "queued" && rec.status !== "in_progress"
		);

		if (els.pauseResume) {
			const action = lastState.phase === "paused" ? RESUME : PAUSE;
			els.pauseResume.textContent = _(action.key, action.fallback);
			els.pauseResume.disabled = !lastState.active || lastState.picker;
		}
		if (els.cancelAll) els.cancelAll.disabled = !hasActive;
		if (els.retryFailed) els.retryFailed.disabled = !hasRetryable || lastState.picker;
		if (els.clearCompleted) els.clearCompleted.disabled = !hasFinishedRows;
		if (els.clearAll) els.clearAll.disabled = hasActive || (st.total === 0 && rowRecords.size === 0);
	}

	function createUrlNode(url) {
		if (isSafeHttpUrl(url)) {
			const a = document.createElement("a");
			a.className = "file-url";
			a.href = url;
			a.target = "_blank";
			a.rel = "noopener noreferrer";
			a.textContent = url;
			a.title = url;
			return a;
		}
		const span = document.createElement("span");
		span.className = "file-url";
		span.textContent = typeof url === "string" ? url.slice(0, 120) : "";
		span.title = typeof url === "string" ? url.slice(0, 240) : "";
		return span;
	}

	function syncRowRecord(rec, row) {
		const status = Object.prototype.hasOwnProperty.call(STATUS_META, row.status) ? row.status : "queued";
		const statusMeta = STATUS_META[status];
		rec.status = status;
		rec.tr.dataset.status = status;

		const indexText = String(row.index ?? "");
		if (rec.idxCell.textContent !== indexText) {
			rec.idxCell.textContent = indexText;
		}

		const fileName = displayNameForRow(row);
		if (rec.fileNameEl.textContent !== fileName) {
			rec.fileNameEl.textContent = fileName;
			rec.fileNameEl.title = fileName;
		}

		const nextUrl = typeof row.url === "string" ? row.url : "";
		if (rec.url !== nextUrl) {
			rec.url = nextUrl;
			const nextNode = createUrlNode(nextUrl);
			rec.urlNode.replaceWith(nextNode);
			rec.urlNode = nextNode;
		}

		const badgeText = _(statusMeta.key, statusMeta.fallback);
		if (rec.statusBadge.textContent !== badgeText) {
			rec.statusBadge.textContent = badgeText;
		}
		const nextBadgeClass = `status-badge ${statusMeta.cls}`;
		if (rec.statusBadge.className !== nextBadgeClass) {
			rec.statusBadge.className = nextBadgeClass;
		}

		const details = detailTextForRow(row);
		if (rec.detailCell.textContent !== details) {
			rec.detailCell.textContent = details;
			rec.detailCell.title = details;
		}

		const canCancel = status === "queued" || status === "in_progress";
		const canRetry = status === "failed" || status === "canceled";
		rec.cancelBtn.hidden = !canCancel;
		rec.cancelBtn.disabled = false;
		rec.retryBtn.hidden = !canRetry;
		rec.retryBtn.disabled = false;

		rec.tr.hidden = !matchesFilter(status, activeFilter);
	}

	function upsertRow(row) {
		if (!row || !row.id || !els.tbody) return;
		const existing = rowRecords.get(row.id);
		if (existing) {
			syncRowRecord(existing, row);
			return;
		}

		const trEl = document.createElement("tr");
		trEl.dataset.rowId = row.id;

		const idxCell = document.createElement("td");
		idxCell.className = "col-index";

		const fileCell = document.createElement("td");
		fileCell.className = "col-file";
		const fileWrap = document.createElement("div");
		fileWrap.className = "file-cell";
		const fileNameEl = document.createElement("span");
		fileNameEl.className = "file-name";
		const urlNode = createUrlNode(row.url || "");
		fileWrap.appendChild(fileNameEl);
		fileWrap.appendChild(urlNode);
		fileCell.appendChild(fileWrap);

		const statusCell = document.createElement("td");
		statusCell.className = "col-status";
		const statusBadge = document.createElement("span");
		statusBadge.className = "status-badge";
		statusCell.appendChild(statusBadge);

		const detailCell = document.createElement("td");
		detailCell.className = "col-details";

		const actionsCell = document.createElement("td");
		actionsCell.className = "col-actions";
		const actionsWrap = document.createElement("div");
		actionsWrap.className = "row-actions";

		const pick = document.createElement("input");
		pick.type = "checkbox";
		pick.className = "md-pick";
		pick.checked = true;
		pick.hidden = true;
		pick.setAttribute("aria-label", displayNameForRow(row));
		actionsWrap.appendChild(pick);

		const cancelBtn = document.createElement("button");
		cancelBtn.type = "button";
		cancelBtn.className = "btn btn-danger btn-sm";
		cancelBtn.dataset.action = "cancel";
		cancelBtn.dataset.rowId = row.id;
		cancelBtn.textContent = _("MD_PROG_ACTION_CANCEL", "Cancel");

		const retryBtn = document.createElement("button");
		retryBtn.type = "button";
		retryBtn.className = "btn btn-primary btn-sm";
		retryBtn.dataset.action = "retry";
		retryBtn.dataset.rowId = row.id;
		retryBtn.textContent = _("MD_PROG_ACTION_RETRY", "Retry");

		actionsWrap.appendChild(cancelBtn);
		actionsWrap.appendChild(retryBtn);
		actionsCell.appendChild(actionsWrap);

		trEl.appendChild(idxCell);
		trEl.appendChild(fileCell);
		trEl.appendChild(statusCell);
		trEl.appendChild(detailCell);
		trEl.appendChild(actionsCell);

		const record = {
			id: row.id,
			tr: trEl,
			idxCell,
			fileNameEl,
			urlNode,
			url: typeof row.url === "string" ? row.url : "",
			statusBadge,
			detailCell,
			pick,
			cancelBtn,
			retryBtn,
			status: row.status || "queued",
		};
		syncRowRecord(record, row);
		rowRecords.set(row.id, record);
		els.tbody.appendChild(trEl);
	}

	function removeRows(ids) {
		if (!Array.isArray(ids) || ids.length === 0) return;
		for (const id of ids) {
			const rec = rowRecords.get(id);
			if (rec) {
				rec.tr.remove();
				rowRecords.delete(id);
			}
		}
	}

	function resetRows(rows) {
		if (!els.tbody) return;
		if (!Array.isArray(rows) || rows.length === 0) {
			els.tbody.replaceChildren();
			rowRecords.clear();
			updateEmptyState();
			return;
		}
		const keepIds = new Set();
		for (const row of rows) {
			if (row && row.id) keepIds.add(row.id);
		}
		for (const [id, rec] of rowRecords.entries()) {
			if (!keepIds.has(id)) {
				rec.tr.remove();
				rowRecords.delete(id);
			}
		}
		for (const row of rows) {
			upsertRow(row);
		}
		updateEmptyState();
	}

	function setFilter(nextFilter) {
		activeFilter = nextFilter || "all";
		for (const btn of els.filterBtns) {
			btn.setAttribute("aria-pressed", btn.dataset.filter === activeFilter ? "true" : "false");
		}
		for (const rec of rowRecords.values()) {
			rec.tr.hidden = !matchesFilter(rec.status, activeFilter);
		}
		updateEmptyState();
	}

	function formatLogReport(log) {
		const lines = [];
		const ts = new Date().toISOString();
		lines.push(`BAIM Mass Download Log (${ts})`);
		if (log.session) {
			lines.push(
				`Session #${log.session.id || 0} | phase=${log.session.phase || "idle"} | active=${Boolean(log.session.active)} | throttled=${Boolean(log.throttled)}`
			);
			if (log.session.scanStats) {
				const ss = log.session.scanStats;
				lines.push(
					`Scan: scanned=${ss.scanned || 0} candidates=${ss.candidates || 0} filtered=${ss.filtered || 0} duplicates=${ss.duplicates || 0} enqueued=${ss.enqueued || 0}`
				);
			}
		}
		if (log.stats) {
			const s = log.stats;
			lines.push(
				`Stats: total=${s.total || 0} completed=${s.completed || 0} inProgress=${s.inProgress || 0} queued=${s.queued || 0} failed=${s.failed || 0} skipped=${s.skipped || 0} canceled=${s.canceled || 0}`
			);
		}
		lines.push("");
		const rows = Array.isArray(log.rows) ? log.rows : [];
		for (const r of rows) {
			const detail = [r.error, r.reason].filter(Boolean).join("/");
			lines.push(
				`#${r.index ?? ""} [${r.status || ""}] attempts=${r.attempts || 0} ${r.filename || ""} | ${r.url || ""}${detail ? ` | ${detail}` : ""}`
			);
		}
		return `${lines.join("\n")}\n`;
	}

	async function handleSaveLog() {
		showError("");
		const res = await sendRequest({ cmd: "md:getLog" });
		if (!res || res.error) {
			showError(res?.message || res?.error || "Could not fetch Mass Download log.");
			return;
		}
		const text = formatLogReport(res);
		const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
		const blobUrl = URL.createObjectURL(blob);
		const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
		const link = document.createElement("a");
		link.href = blobUrl;
		link.download = `BAIM_mass_download_log_${stamp}.txt`;
		document.body.appendChild(link);
		link.click();
		link.remove();
		setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
	}

	async function runCommand(cmdPayload, triggerBtn) {
		showError("");
		if (triggerBtn) triggerBtn.disabled = true;
		const res = await sendRequest(cmdPayload);
		if (!res || res.error) {
			if (res?.error === "md_disabled") {
				setDisabledState(true);
			} else {
				showError(res?.message || res?.error || `Command ${cmdPayload.cmd} failed.`);
				if (triggerBtn) triggerBtn.disabled = false;
			}
			return;
		}
		// Refresh button states cleanly from current stats if no reset arrived yet.
		updateStats(lastState.stats);
	}

	async function loadTheme() {
		const res = await sendRequest({ cmd: CMD_PREFS_GET, keys: ["ui"] });
		if (res && !res.error && res.ui && typeof res.ui.theme === "string") {
			applyTheme(res.ui.theme);
		}
	}

	async function registerAndHydrate() {
		showError("");
		const res = await sendRequest({ cmd: "md:registerProgressTab" });
		if (!res || res.error) {
			if (res && res.error === "md_disabled") {
				setDisabledState(true);
				resetRows([]);
				updateStats({ total: 0, queued: 0, inProgress: 0, completed: 0, failed: 0, skipped: 0, canceled: 0 }, { active: false, phase: "disabled" });
				return;
			}
			showError(res?.message || res?.error || "Could not load Mass Download progress.");
			return;
		}

		setDisabledState(false);
		els.picker.checked = res.pickerEnabled;
		resetRows(res.rows || []);
		updateStats(res.stats, {
			sessionId: res.sessionId,
			active: Boolean(res.active),
			picker: res.picker,
			phase: res.phase || "idle",
		});
	}

	function onRuntimeMessage(msg) {
		if (!msg || typeof msg !== "object") return undefined;

		if (msg.cmd === CMD_PREFS_CHANGED) {
			if (Array.isArray(msg.changed)) {
				if (msg.changed.includes("ui") || msg.changed.includes("ui.theme")) {
					loadTheme();
				}
				if (msg.changed.includes("md")) {
					registerAndHydrate();
				}
			}
			return undefined;
		}

		if (msg.channel !== "md-progress") return undefined;

		if (mdDisabled) {
			setDisabledState(false);
		}

		if (msg.cmd === "md:progressRow") {
			if (Array.isArray(msg.evictedIds) && msg.evictedIds.length > 0) {
				removeRows(msg.evictedIds);
			}
			if (msg.row) {
				upsertRow(msg.row);
				updateEmptyState();
			}
			return undefined;
		}

		if (msg.cmd === "md:progressStats") {
			updateStats(msg.stats, {
				sessionId: msg.sessionId,
				active: msg.active,
				picker: msg.picker,
				phase: msg.phase,
			});
			return undefined;
		}

		if (msg.cmd === "md:progressComplete") {
			updateStats(msg.stats, {
				sessionId: msg.sessionId,
				active: false,
				phase: "done",
			});
			return undefined;
		}

		if (msg.cmd === "md:progressReset") {
			resetRows(msg.rows || []);
			if (msg.stats) {
				updateStats(msg.stats, {
					sessionId: msg.sessionId,
					active: typeof msg.active === "boolean" ? msg.active : false,
					phase: typeof msg.phase === "string" ? msg.phase : "idle",
				});
			} else {
				updateStats(lastState.stats);
			}
			return undefined;
		}

		return undefined;
	}

	function init() {
		els.phase = document.getElementById("md-phase");
		els.disabledBanner = document.getElementById("md-disabled-banner");
		els.errorBanner = document.getElementById("md-error-banner");
		els.errorText = document.getElementById("md-error-text");
		els.countTotal = document.getElementById("md-count-total");
		els.countCompleted = document.getElementById("md-count-completed");
		els.countInProgress = document.getElementById("md-count-in-progress");
		els.countQueued = document.getElementById("md-count-queued");
		els.countFailed = document.getElementById("md-count-failed");
		els.countSkipped = document.getElementById("md-count-skipped");
		els.countCanceled = document.getElementById("md-count-canceled");
		els.pauseResume = document.getElementById("md-pause-resume");
		els.cancelAll = document.getElementById("md-cancel-all");
		els.retryFailed = document.getElementById("md-retry-failed");
		els.clearCompleted = document.getElementById("md-clear-completed");
		els.clearAll = document.getElementById("md-clear-all");
		els.saveLog = document.getElementById("md-save-log");
		els.tbody = document.getElementById("md-rows");
		els.emptyState = document.getElementById("md-empty-state");
		els.filterBtns = Array.from(document.querySelectorAll(".filter-btn[data-filter]"));

		applyLanguage();
		els.forget = document.getElementById("md-forget-history");
		els.picker = document.getElementById("md-picker-enabled");
		els.saveSelected = document.getElementById("md-save-selected");
		document.getElementById("md-picker-label").textContent = _(...labels.picker);
		els.forget.textContent = _(...labels.forget);
		els.forget.addEventListener("click", async () => {
			els.forget.disabled = true;
			const result = await sendRequest({ cmd: "md:forgetHistory" });
			els.forget.disabled = mdDisabled;
			if (result?.ok) {
				showError("");
				els.forget.textContent = _(...labels.forgot);
				setTimeout(() => { els.forget.textContent = _(...labels.forget); }, 2500);
			} else showError(_(...labels.forgetError));
		});
		els.picker.addEventListener("change", async () => {
			const result = await sendRequest({ cmd: "md:setPicker", enabled: els.picker.checked });
			if (!result?.ok) {
				els.picker.checked = !els.picker.checked;
				showError(result?.message || result?.error);
			}
		});
		els.tbody.addEventListener("change", updateSelection);
		els.saveSelected.addEventListener("click", () => {
			const ids = [...rowRecords.values()].filter(rec => !rec.pick.hidden && rec.pick.checked).map(rec => rec.id);
			runCommand({ cmd: "md:saveSelected", sessionId: lastState.sessionId, ids }, els.saveSelected);
		});

		if (els.pauseResume) {
			els.pauseResume.textContent = _(PAUSE.key, PAUSE.fallback);
			els.pauseResume.addEventListener("click", () => {
				const cmd = lastState.phase === "paused" ? "md:resume" : "md:pause";
				runCommand({ cmd }, els.pauseResume);
			});
		}
		if (els.cancelAll) {
			els.cancelAll.addEventListener("click", () => runCommand({ cmd: "md:stop" }, els.cancelAll));
		}
		if (els.retryFailed) {
			els.retryFailed.addEventListener("click", () => runCommand({ cmd: "md:retryFailed" }, els.retryFailed));
		}
		if (els.clearCompleted) {
			els.clearCompleted.addEventListener("click", () => runCommand({ cmd: "md:clearCompleted" }, els.clearCompleted));
		}
		if (els.clearAll) {
			els.clearAll.addEventListener("click", () => runCommand({ cmd: "md:clearAll" }, els.clearAll));
		}
		if (els.saveLog) {
			els.saveLog.addEventListener("click", handleSaveLog);
		}
		for (const btn of els.filterBtns) {
			btn.addEventListener("click", () => setFilter(btn.dataset.filter));
		}
		if (els.tbody) {
			els.tbody.addEventListener("click", (ev) => {
				const btn = ev.target && typeof ev.target.closest === "function"
					? ev.target.closest("button[data-action][data-row-id]")
					: null;
				if (!btn || btn.disabled) return;
				const action = btn.dataset.action;
				const id = btn.dataset.rowId;
				if (!id) return;
				if (action === "cancel") {
					runCommand({ cmd: "md:cancelItem", id }, btn);
				} else if (action === "retry") {
					runCommand({ cmd: "md:retryItem", id }, btn);
				}
			});
		}

		if (ext && ext.runtime && ext.runtime.onMessage && typeof ext.runtime.onMessage.addListener === "function") {
			ext.runtime.onMessage.addListener(onRuntimeMessage);
		}

		loadTheme();
		registerAndHydrate();
	}

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", init, { once: true });
	} else {
		init();
	}
})(globalThis);
