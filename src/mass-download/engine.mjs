import "../shared/filename.js";
import "./keys.js";
import "./filters.js";
import { createHistory } from "./history.mjs";

export const keys = globalThis.BAIM.md.keys;
export const filters = globalThis.BAIM.md.filters;

const DEFAULT_CONTENT_SCRIPTS = Object.freeze([
    "mass-download/keys.js",
    "mass-download/filters.js",
    "mass-download/content-scan.js",
    "mass-download/content-gallery.js",
]);

const RETRYABLE_ERRORS = new Set([
    "SERVER_FAILED",
    "NETWORK_FAILED",
    "NETWORK_TIMEOUT",
    "NETWORK_DISCONNECTED",
]);

const LEGACY_DIR_TOKENS = Object.freeze({
    page_domain: "page_host",
    link_domain: "link_host",
    file_domain: "file_host",
});

function isHttpUrl(raw) {
    return typeof raw === "string" && /^https?:\/\//i.test(raw);
}

function parseUrlSafe(raw) {
    if (typeof raw !== "string" || !raw.trim()) return null;
    try {
        return new URL(raw.trim());
    } catch {
        return null;
    }
}

function cleanReferer(raw) {
    const parsed = parseUrlSafe(raw);
    if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return "";
    parsed.hash = "";
    return parsed.href;
}

function clampConcurrency(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 1) return 3;
    return Math.min(10, Math.floor(n));
}

function clampMaxRecords(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 10) return 500;
    return Math.min(5000, Math.floor(n));
}

function normalizeDirTemplate(template) {
    if (typeof template !== "string") return "";
    return template.trim().replace(/\{(page_domain|link_domain|file_domain)\}/gi, (_, k) =>
        `{${LEGACY_DIR_TOKENS[k.toLowerCase()]}}`
    );
}

// Match single-download saveRules in order against the page, even for CDN files.
function directoryForPage(rules, pageHost, fallback) {
    if (!pageHost || !Array.isArray(rules)) return fallback;
    for (const rule of rules) {
        if (typeof rule?.host !== "string" || typeof rule.dir !== "string") continue;
        const pattern = rule.host.trim().toLowerCase();
        if (pattern === "*") return rule.dir;
        const host = parseUrlSafe(pattern.includes("://")
            ? pattern : `https://${pattern.replace(/^\*\./, "")}`)?.hostname;
        if (host && (pageHost === host || pageHost.endsWith(`.${host}`))) return rule.dir;
    }
    return fallback;
}

function padIndexes(template, index) {
    // Limit width before allocating padding for an imported template.
    return template.replace(/\{index:0(\d{1,2})\}/g, (_, width) => index.padStart(Number(width), "0"));
}

function filenameFromUrlPath(pathname) {
    if (typeof pathname !== "string" || !pathname) return "";
    const seg = pathname.slice(pathname.lastIndexOf("/") + 1);
    if (!seg) return "";
    try {
        return decodeURIComponent(seg);
    } catch {
        return seg;
    }
}

function isHtmlDownload(mime, filename) {
    if (typeof mime === "string" && /^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(mime)) {
        return true;
    }
    if (typeof filename === "string" && /\.(?:html?|xhtml)$/i.test(filename.trim())) {
        return true;
    }
    return false;
}

export function createEngine(deps = {}) {
    const getDownloadsApi = () => deps.downloads ?? globalThis.browser?.downloads;
    const getTabsApi = () => deps.tabs ?? globalThis.browser?.tabs;
    const getRuntimeApi = () => deps.runtime ?? globalThis.browser?.runtime;
    const filenameLib = deps.filenameLib ?? globalThis.BAIM.lib.filename;
    const nowFn = typeof deps.now === "function" ? deps.now : () => Date.now();
    const sleepFn = typeof deps.sleep === "function"
        ? deps.sleep
        : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const createObjectURL = typeof deps.createObjectURL === "function"
        ? deps.createObjectURL
        : (blob) => URL.createObjectURL(blob);
    const revokeObjectURL = typeof deps.revokeObjectURL === "function"
        ? deps.revokeObjectURL
        : (url) => URL.revokeObjectURL(url);
    const contentScripts = Array.isArray(deps.contentScripts)
        ? deps.contentScripts
        : DEFAULT_CONTENT_SCRIPTS;
    const retryBackoffMs = typeof deps.retryBackoffMs === "number" && deps.retryBackoffMs >= 0
        ? deps.retryBackoffMs : 1200;
    const maxTransientRetries = typeof deps.maxTransientRetries === "number" && deps.maxTransientRetries >= 0
        ? Math.floor(deps.maxTransientRetries) : 2;

    const breaker = filters.createCircuitBreaker({
        failureThreshold: 8,
        cooldownMs: 30_000,
        maxHosts: 64,
        ...(deps.breakerOpts || {}),
        now: nowFn,
    });
    const breather = filters.createDownloadBreather({
        failureThreshold: 3,
        pauseMs: 300,
        budgetMs: 15_000,
        ...(deps.breatherOpts || {}),
        now: nowFn,
    });

    const history = deps.history ?? createHistory();
    const injectedTabs = new Set();
    const activeByDownloadId = new Map();
    const rowsById = new Map();
    const seenFileKeys = new Set();
    const retryTimers = new Set();

    let rowOrder = [];
    let queue = [];
    let sessionSeq = 0;
    let taskSeq = 0;
    let itemIndex = 0;
    let activeCount = 0;
    let lastDownloadStartAt = null;
    let pickerEnabled = false;
    let paused = false;
    let pumping = false;
    let pumpRequested = false;
    let currentMdPrefs = null;
    let saveRules = [];
    let progressTabId = null;

    let session = {
        id: 0,
        active: false,
        phase: "idle",
        tabId: null,
        startedAt: 0,
        finishedAt: 0,
        scanStats: null,
    };

    let stats = {
        total: 0,
        queued: 0,
        inProgress: 0,
        completed: 0,
        failed: 0,
        skipped: 0,
        canceled: 0,
    };

    function serializeRow(task) {
        return {
            id: task.id,
            index: task.index,
            url: task.url,
            filename: task.targetFilename || task.filename || "",
            status: task.status,
            error: task.error,
            reason: task.reason,
            attempts: task.attempts,
            candidateIdx: task.candidateIdx,
            candidateCount: task.candidates.length,
            createdAt: task.createdAt,
            startedAt: task.startedAt,
            finishedAt: task.finishedAt,
        };
    }

    function emitProgress(cmd, payload = {}) {
        const runtimeApi = getRuntimeApi();
        if (!runtimeApi?.sendMessage) return;
        Promise.resolve(runtimeApi.sendMessage({ channel: "md-progress", cmd, ...payload }))
            .catch((err) => {
                if (/Receiving end does not exist|message port closed/i.test(err?.message || "")) return;
                console.warn("[BAIM md] Progress broadcast failed:", err);
            });
    }

    // Pausing gates dispatch only. A scan can finish while downloads are held.
    function progressPhase() {
        return session.active && paused ? "paused" : session.phase;
    }

    function emitStats() {
        emitProgress("md:progressStats", {
            sessionId: session.id,
            active: session.active,
            phase: progressPhase(),
            picker: session.picker,
            stats: { ...stats },
        });
    }

    function evictOverflowRows() {
        const limit = clampMaxRecords(currentMdPrefs?.maxProgressRecords);
        const evictedIds = [];
        if (rowOrder.length <= limit) return evictedIds;
        const evictionPriority = { skipped: 0, canceled: 1, completed: 2, failed: 3 };
        while (rowOrder.length > limit) {
            let victimIdx = -1;
            let bestRank = Infinity;
            for (let i = 0; i < rowOrder.length; i++) {
                const task = rowsById.get(rowOrder[i]);
                if (!task) {
                    victimIdx = i;
                    break;
                }
                const rank = evictionPriority[task.status];
                if (rank !== undefined && rank < bestRank) {
                    bestRank = rank;
                    victimIdx = i;
                    if (rank === 0) break;
                }
            }
            if (victimIdx === -1) break; // all rows are live
            const [removedId] = rowOrder.splice(victimIdx, 1);
            rowsById.delete(removedId);
            evictedIds.push(removedId);
        }
        return evictedIds;
    }

    function buildTargetFilename(task, candidateUrl, mdPrefs) {
        const parsedUrl = parseUrlSafe(candidateUrl);
        const parsedPage = parseUrlSafe(task.pageUrl || task.referer || "");
        const sanitize = filenameLib.sanitizeSegment;

        const rawBaseName = task.filename ||
            (isHttpUrl(candidateUrl) ? filenameFromUrlPath(parsedUrl?.pathname) : "") ||
            `media_${task.index}`;
        const sanitizedBase = sanitize(rawBaseName) || `media_${task.index}`;
        // Preserve an existing media suffix (including aliases like .jpeg) even
        // when the response filename differs from the URL or MIME type.
        const dot = sanitizedBase.lastIndexOf(".");
        const inferred = filters.normalizeExt(task.ext) || filters.extFromUrl(candidateUrl) || filters.extFromMime(task.mime);
        const hasSuffix = dot > 0 && filenameLib.withExtension(sanitizedBase, inferred || "__probe__") === sanitizedBase;
        const ext = hasSuffix ? sanitizedBase.slice(dot + 1) : inferred;
        const stem = hasSuffix ? sanitizedBase.slice(0, dot) : sanitizedBase;

        const expandCtx = {
            name: stem,
            ext,
            index: String(task.index),
            album: task.album || "",
            title: task.title || "",
            page_host: parsedPage?.hostname?.toLowerCase() || "",
            link_host: task.linkHost || "",
            file_host: parsedUrl?.hostname?.toLowerCase() || "",
            date: new Date(nowFn()),
        };

        const dirTemplate = normalizeDirTemplate(directoryForPage(saveRules, expandCtx.page_host, mdPrefs?.saveDir));
        const nameTemplate = mdPrefs?.filename || "{name}.{ext}";
        const directory = filenameLib.expand(padIndexes(dirTemplate, expandCtx.index), expandCtx);
        const expanded = filenameLib.expand(padIndexes(nameTemplate, expandCtx.index), expandCtx);
        // expand sanitizes each segment. Only the last one can grow when
        // withExtension appends a missing suffix.
        const parts = filenameLib.withExtension(expanded || sanitizedBase, ext).split("/");
        parts[parts.length - 1] = sanitize(parts.at(-1));
        const finalName = parts.join("/");

        return [directory, finalName].filter(Boolean).join("/");
    }

    function transitionStatus(task, nextStatus, { error = null, reason = null } = {}) {
        const prev = task.status;
        if (prev === nextStatus) return;

        if (prev === "queued") stats.queued = Math.max(0, stats.queued - 1);
        else if (prev === "in_progress") stats.inProgress = Math.max(0, stats.inProgress - 1);
        else if (prev === "completed") stats.completed = Math.max(0, stats.completed - 1);
        else if (prev === "failed") stats.failed = Math.max(0, stats.failed - 1);
        else if (prev === "skipped") stats.skipped = Math.max(0, stats.skipped - 1);
        else if (prev === "canceled") stats.canceled = Math.max(0, stats.canceled - 1);

        task.status = nextStatus;
        task.error = error;
        task.reason = reason;
        if (nextStatus === "in_progress") {
            task.startedAt = nowFn();
        } else if (nextStatus === "completed" || nextStatus === "failed" || nextStatus === "skipped" || nextStatus === "canceled") {
            task.finishedAt = nowFn();
        }

        if (nextStatus === "queued") stats.queued += 1;
        else if (nextStatus === "in_progress") stats.inProgress += 1;
        else if (nextStatus === "completed") stats.completed += 1;
        else if (nextStatus === "failed") stats.failed += 1;
        else if (nextStatus === "skipped") stats.skipped += 1;
        else if (nextStatus === "canceled") stats.canceled += 1;

        emitProgress("md:progressRow", { sessionId: session.id, row: serializeRow(task) });
        emitStats();
    }

    function findNextOpenCandidate(task, startIdx = task.candidateIdx + 1) {
        for (let i = startIdx; i < task.candidates.length; i++) {
            if (!breaker.isOpen(task.candidates[i])) return i;
        }
        return -1;
    }

    function checkSessionComplete() {
        if (!session.active) return;
        if (queue.length === 0 && activeCount === 0 && retryTimers.size === 0 && session.phase !== "scanning") {
            session.active = false;
            paused = false;
            session.picker = false;
            session.phase = "done";
            session.finishedAt = nowFn();
            const snapshotStats = { ...stats };
            emitProgress("md:progressComplete", {
                sessionId: session.id,
                stats: snapshotStats,
            });
            const tabsApi = getTabsApi();
            if (session.tabId !== null && tabsApi?.sendMessage) {
                Promise.resolve(tabsApi.sendMessage(session.tabId, {
                    cmd: "md:sessionComplete",
                    sessionId: session.id,
                    stats: snapshotStats,
                }, { frameId: 0 })).catch(() => {});
            }
        }
    }

    function scheduleRetry(task) {
        const expectedSessionId = session.id;
        const timer = setTimeout(() => {
            retryTimers.delete(timer);
            if (!session.active || session.id !== expectedSessionId) {
                if (task.status === "queued") transitionStatus(task, "canceled", { reason: "stopped" });
                checkSessionComplete();
                return;
            }
            if (task.status === "queued") {
                queue.push(task.id);
                pumpQueue();
            }
        }, retryBackoffMs);
        retryTimers.add(timer);
    }

    function handleTaskFailure(task, errorCode, { allowTransientRetry = false } = {}) {
        if (!session.active) {
            transitionStatus(task, "canceled", { reason: "stopped" });
            return;
        }

        if (allowTransientRetry && RETRYABLE_ERRORS.has(errorCode) && task.transientRetries < maxTransientRetries) {
            task.transientRetries += 1;
            transitionStatus(task, "queued", { error: errorCode, reason: "transient_retry" });
            scheduleRetry(task);
            return;
        }

        breaker.recordFailure(task.url);
        breather.noteFailure();

        const nextIdx = findNextOpenCandidate(task, task.candidateIdx + 1);
        if (nextIdx >= 0) {
            task.candidateIdx = nextIdx;
            task.url = task.candidates[nextIdx];
            task.transientRetries = 0;
            transitionStatus(task, "queued", { error: errorCode, reason: "fallback_candidate" });
            queue.push(task.id);
            return;
        }

        transitionStatus(task, "failed", { error: errorCode || "download_failed" });
    }

    function abortPageFetch(task) {
        if (!task.requestId) return;
        getTabsApi().sendMessage(task.tabId, {
            cmd: "md:abortFetch", documentKey: task.documentKey, requestId: task.requestId,
        }, { frameId: 0 }).catch(error => console.warn("[BAIM md] Could not stop page fetch", error));
        task.requestId = null;
    }

    function queuePageRetry(task, error) {
        if (!session.active || task.blob || !task.documentKey || !isHttpUrl(task.url) ||
            task.pageAttempt === task.url || !/^(?:SERVER_(?:FORBIDDEN|UNAUTHORIZED|FAILED|BAD_CONTENT)|NETWORK_FAILED|html_content|.*\b403\b.*)$/i.test(error)) {
            return false;
        }
        task.pageAttempt = task.url;
        task.fetchFromPage = true;
        task.downloadId = null;
        transitionStatus(task, "queued", { error, reason: "page_retry" });
        queue.unshift(task.id);
        return true;
    }

    async function removeBadDownload(downloadId) {
        const downloadsApi = getDownloadsApi();
        if (!downloadsApi) return;
        if (typeof downloadsApi.cancel === "function") {
            await Promise.resolve(downloadsApi.cancel(downloadId)).catch(() => {});
        }
        if (typeof downloadsApi.removeFile === "function") {
            await Promise.resolve(downloadsApi.removeFile(downloadId)).catch(() => {});
        }
        if (typeof downloadsApi.erase === "function") {
            await Promise.resolve(downloadsApi.erase({ id: downloadId })).catch(() => {});
        }
    }

    async function startTaskDownload(task) {
        const downloadsApi = getDownloadsApi();
        if (!downloadsApi?.download) {
            activeCount = Math.max(0, activeCount - 1);
            transitionStatus(task, "failed", { error: "downloads_api_unavailable" });
            pumpQueue();
            return;
        }

        const candidateUrl = task.url;
        let blob = task.blob;
        if (task.fetchFromPage) {
            task.fetchFromPage = false;
            const requestId = `${task.id}-${++task.attempts}`;
            task.requestId = requestId;
            let response;
            try {
                response = await getTabsApi().sendMessage(task.tabId, {
                    cmd: "md:fetchBlob", url: candidateUrl, documentKey: task.documentKey, requestId,
                }, { frameId: 0 });
            } catch (error) {
                response = { error: error.message };
            }
            if (task.requestId !== requestId) return;
            task.requestId = null;
            blob = response?.blob;
            if (!blob || blob.size > 10 * 1024 * 1024 || isHtmlDownload(blob.type, "")) {
                activeCount--;
                const error = response?.error || "invalid_page_download";
                if (error === "md_blob_too_large") transitionStatus(task, "failed", { error });
                else handleTaskFailure(task, error);
                pumpQueue();
                return;
            }
            if (paused) {
                activeCount--;
                task.fetchFromPage = true;
                transitionStatus(task, "queued");
                queue.unshift(task.id);
                return;
            }
        }
        const objectUrl = blob ? createObjectURL(blob) : undefined;
        const downloadUrl = objectUrl || candidateUrl;
        const targetFilename = buildTargetFilename(task, candidateUrl, currentMdPrefs);
        task.targetFilename = targetFilename;
        const dispatch = ++task.attempts;

        const options = {
            url: downloadUrl,
            conflictAction: currentMdPrefs?.conflictAction === "overwrite" ? "overwrite" : "uniquify",
            // Firefox ESR rejects conflictAction "prompt". Use its native file picker.
            ...(currentMdPrefs?.conflictAction === "prompt" ? { saveAs: true } : {}),
            incognito: Boolean(task.incognito),
        };
        if (targetFilename) options.filename = targetFilename;
        if (task.cookieStoreId) options.cookieStoreId = task.cookieStoreId;
        if (!objectUrl && isHttpUrl(candidateUrl) && isHttpUrl(task.referer)) {
            options.headers = [{ name: "Referer", value: task.referer }];
        }

        let downloadId;
        try {
            downloadId = await downloadsApi.download(options);
        } catch (err) {
            if (objectUrl) revokeObjectURL(objectUrl);
            if (task.status !== "in_progress" || task.attempts !== dispatch) return;
            activeCount = Math.max(0, activeCount - 1);
            if (options.saveAs && /download cancel(?:l)?ed by the user/i.test(err?.message)) {
                transitionStatus(task, "canceled", { reason: "user_canceled" });
            } else if (!queuePageRetry(task, err?.message)) {
                handleTaskFailure(task, err?.message || "download_failed", { allowTransientRetry: false });
            }
            pumpQueue();
            return;
        }

        if (task.status !== "in_progress" || task.attempts !== dispatch) {
            if (objectUrl) revokeObjectURL(objectUrl);
            await Promise.resolve(downloadsApi.cancel?.(downloadId)).catch(() => {});
            return;
        }

        task.downloadId = downloadId;
        task._objectUrl = objectUrl || null;
        activeByDownloadId.set(downloadId, task);

        // Fast cached downloads can complete before downloads.download resolves.
        if (typeof downloadsApi.search === "function") {
            try {
                const items = await downloadsApi.search({ id: downloadId });
                const item = Array.isArray(items) ? items[0] : null;
                if (item && item.state && item.state !== "in_progress") {
                    await onDownloadChange({
                        id: downloadId,
                        state: { current: item.state },
                        error: { current: item.error },
                        mime: { current: item.mime },
                        filename: { current: item.filename },
                    });
                }
            } catch (err) {
                console.warn("[BAIM md] Could not inspect initial download state:", downloadId, err);
            }
        }
    }

    function downloadLimit() {
        // Avoid opening multiple native file pickers at once.
        if (currentMdPrefs?.conflictAction === "prompt") return 1;
        return breather.concurrencyLimit(clampConcurrency(currentMdPrefs?.concurrency));
    }

    async function pumpQueue() {
        if (pumping) {
            pumpRequested = true;
            return;
        }
        pumping = true;
        try {
            do {
                pumpRequested = false;
                while (session.active && !session.picker && !paused && queue.length > 0) {
                    if (activeCount >= downloadLimit()) break;

                    const task = rowsById.get(queue[0]);
                    if (!task || task.status !== "queued") {
                        queue.shift();
                        continue;
                    }
                    // Keep the row queued while awaiting storage, so pause, stop
                    // and cancel can still act on it. Recheck before dispatch.
                    if (task.checkHistory && currentMdPrefs?.crossSessionDedup) {
                        try {
                            const result = await history.lookup(task.fileKey, task.cookieStoreId);
                            if (!task.checkHistory || queue[0] !== task.id || task.status !== "queued") continue;
                            if (result.found && currentMdPrefs?.crossSessionDedup) {
                                queue.shift();
                                transitionStatus(task, "skipped", { reason: "previous_download" });
                                continue;
                            }
                            task.historyKey = result.key;
                        } catch (error) {
                            console.warn("[BAIM md] Could not check download history", error);
                        } finally {
                            task.checkHistory = false;
                        }
                        continue;
                    }

                    const configuredDelay = Math.max(0, Number(currentMdPrefs?.delayMs) || 0);
                    const breatherPause = breather.consumePause();
                    const requiredGap = Math.max(configuredDelay, breatherPause);
                    if (requiredGap > 0 && lastDownloadStartAt !== null) {
                        const elapsed = nowFn() - lastDownloadStartAt;
                        if (elapsed < requiredGap) {
                            await sleepFn(requiredGap - elapsed);
                            if (!session.active || paused) break;
                        }
                    }

                    if (activeCount >= downloadLimit()) {
                        break;
                    }

                    if (queue[0] !== task.id || task.status !== "queued") continue;
                    queue.shift();

                    if (breaker.isOpen(task.url)) {
                        const altIdx = findNextOpenCandidate(task, task.candidateIdx + 1);
                        if (altIdx >= 0) {
                            task.candidateIdx = altIdx;
                            task.url = task.candidates[altIdx];
                        } else {
                            transitionStatus(task, "failed", { error: "circuit_open" });
                            continue;
                        }
                    }

                    activeCount += 1;
                    transitionStatus(task, "in_progress");
                    lastDownloadStartAt = nowFn();
                    startTaskDownload(task);
                }
            } while (pumpRequested && session.active && queue.length > 0);

            checkSessionComplete();
        } finally {
            pumping = false;
        }
    }

    async function onDownloadChange(delta) {
        const id = delta?.id;
        if (id === undefined || id === null || !activeByDownloadId.has(id)) {
            return false;
        }
        const task = activeByDownloadId.get(id);
        const state = delta.state?.current;
        const error = delta.error?.current;
        let mime = delta.mime?.current || "";
        let filename = delta.filename?.current || "";
        if (state === "complete" && !mime && !task._objectUrl && getDownloadsApi()?.search) {
            try {
                const [item] = await getDownloadsApi().search({ id });
                mime = item?.mime || "";
                filename ||= item?.filename || "";
            } catch (err) {
                console.warn("[BAIM md] Could not verify completed download", err);
            }
            if (activeByDownloadId.get(id) !== task) return true;
        }

        // Reject HTML error/login pages delivered for a media download
        if (isHtmlDownload(mime, filename) && (state === "complete" || state === "in_progress" || !state)) {
            activeByDownloadId.delete(id);
            if (task._objectUrl) {
                revokeObjectURL(task._objectUrl);
                task._objectUrl = null;
            }
            await removeBadDownload(id);
            if (task.status !== "in_progress" || task.downloadId !== id) return true;
            activeCount = Math.max(0, activeCount - 1);
            if (queuePageRetry(task, "html_content")) {
                pumpQueue();
                return true;
            }
            const nextIdx = findNextOpenCandidate(task, task.candidateIdx + 1);
            if (session.active && nextIdx >= 0) {
                task.candidateIdx = nextIdx;
                task.url = task.candidates[nextIdx];
                task.transientRetries = 0;
                transitionStatus(task, "queued", { reason: "html_fallback" });
                queue.push(task.id);
            } else {
                transitionStatus(task, "skipped", { reason: "html_content" });
            }
            pumpQueue();
            return true;
        }

        if (state !== "complete" && state !== "interrupted") {
            return true;
        }

        activeByDownloadId.delete(id);
        if (task._objectUrl) {
            revokeObjectURL(task._objectUrl);
            task._objectUrl = null;
        }
        activeCount = Math.max(0, activeCount - 1);

        if (state === "complete") {
            breaker.recordSuccess(task.url);
            breather.noteSuccess();
            if (task.historyKey && currentMdPrefs?.crossSessionDedup) {
                history.remember(task.historyKey).catch(error => {
                    console.warn("[BAIM md] Could not save download history", error);
                });
            }
            transitionStatus(task, "completed");
        } else if (error === "USER_CANCELED" || !session.active) {
            transitionStatus(task, "canceled", { error: error || null, reason: "canceled" });
        } else if (!queuePageRetry(task, error)) {
            handleTaskFailure(task, error || "interrupted", { allowTransientRetry: true });
        }

        pumpQueue();
        return true;
    }

    function ensureSessionStarted(context, mdPrefs, phase = "downloading", { reset = false } = {}) {
        currentMdPrefs = mdPrefs;
        if (!session.active) {
            paused = false;
            sessionSeq += 1;
            session = {
                id: sessionSeq,
                active: true,
                phase,
                tabId: context?.tabId ?? null,
                startedAt: nowFn(),
                finishedAt: 0,
                scanStats: null,
            };
            seenFileKeys.clear();
            breather.reset();
            lastDownloadStartAt = null;
            if (reset && (rowOrder.length > 0 || stats.total > 0)) {
                rowsById.clear();
                rowOrder = [];
                itemIndex = 0;
                stats = { total: 0, queued: 0, inProgress: 0, completed: 0, failed: 0, skipped: 0, canceled: 0 };
                emitProgress("md:progressReset", {
                    sessionId: session.id,
                    active: session.active,
                    phase: progressPhase(),
                    stats: { ...stats },
                    rows: [],
                });
            } else {
                emitStats();
            }
        } else if (phase === "scanning") {
            session.phase = "scanning";
            emitStats();
        }
    }

    function enqueueItems(rawItems, context, mdPrefs, { reset = false } = {}) {
        if (!Array.isArray(rawItems) || rawItems.length === 0) {
            return { ok: true, enqueued: 0, skipped: 0, duplicates: 0, sessionId: session.id };
        }
        ensureSessionStarted(context, mdPrefs, session.phase === "scanning" ? "scanning" : "downloading", { reset });

        const pageUrl = context?.pageUrl || "";
        const baseReferer = cleanReferer(context?.referer || pageUrl);
        let enqueued = 0;
        let skipped = 0;
        let duplicates = 0;

        for (let i = 0; i < rawItems.length; i++) {
            const raw = rawItems[i];
            const item = typeof raw === "string" ? { url: raw } : (raw && typeof raw === "object" ? raw : null);
            if (!item) continue;

            const rawCandidates = Array.isArray(item.candidates) && item.candidates.length > 0
                ? item.candidates
                : [item.url];
            const seenCands = new Set();
            const absCandidates = [];
            for (const c of rawCandidates) {
                const abs = keys.ensureAbsoluteUrl(c, pageUrl);
                if (!abs) continue;
                const ck = keys.candidateKey(abs) || abs;
                if (!seenCands.has(ck)) {
                    seenCands.add(ck);
                    absCandidates.push(abs);
                }
            }
            if (absCandidates.length === 0) {
                skipped += 1;
                continue;
            }

            const fKey = keys.fileKey(absCandidates[0], pageUrl);
            if (fKey && seenFileKeys.has(fKey)) {
                duplicates += 1;
                continue;
            }
            if (fKey) seenFileKeys.add(fKey);

            // Filter candidates; keep all that pass md filter criteria
            const validCandidates = [];
            let firstRejectReason = "filtered";
            for (const cUrl of absCandidates) {
                const check = filters.checkMediaFilter({
                    url: cUrl,
                    mime: item.mime,
                    size: item.size,
                    filename: item.filename,
                    alt: item.alt,
                    title: item.title,
                    text: item.text,
                }, mdPrefs);
                if (check.ok) {
                    validCandidates.push(cUrl);
                } else if (validCandidates.length === 0 && firstRejectReason === "filtered") {
                    firstRejectReason = check.reason;
                }
            }

            const task = {
                id: `md-${session.id}-${++taskSeq}`,
                index: ++itemIndex,
                fileKey: fKey,
                checkHistory: Boolean(mdPrefs.crossSessionDedup && !context?.incognito && fKey),
                candidates: validCandidates.length > 0 ? validCandidates : [absCandidates[0]],
                candidateIdx: 0,
                url: validCandidates.length > 0 ? validCandidates[0] : absCandidates[0],
                filename: typeof item.filename === "string" ? item.filename : "",
                targetFilename: "",
                mime: typeof item.mime === "string" ? item.mime : "",
                size: typeof item.size === "number" && Number.isFinite(item.size) ? item.size : null,
                ext: typeof item.ext === "string" ? item.ext : "",
                album: typeof item.album === "string" ? item.album : "",
                title: typeof item.title === "string" ? item.title : "",
                linkHost: typeof item.linkHost === "string" ? item.linkHost : "",
                pageUrl,
                referer: cleanReferer(item.referer || baseReferer),
                tabId: context?.tabId ?? null,
                incognito: Boolean(context?.incognito),
                cookieStoreId: context?.cookieStoreId || undefined,
                documentKey: context.documentKey,
                blob: item.blob || null,
                status: validCandidates.length > 0 ? "queued" : "skipped",
                error: null,
                reason: validCandidates.length > 0 ? null : firstRejectReason,
                downloadId: null,
                _objectUrl: null,
                attempts: 0,
                transientRetries: 0,
                createdAt: nowFn(),
                startedAt: 0,
                finishedAt: validCandidates.length > 0 ? 0 : nowFn(),
            };

            rowsById.set(task.id, task);
            rowOrder.push(task.id);
            stats.total += 1;

            if (task.status === "queued") {
                stats.queued += 1;
                queue.push(task.id);
                enqueued += 1;
            } else {
                stats.skipped += 1;
                skipped += 1;
            }

            const evictedIds = evictOverflowRows();
            emitProgress("md:progressRow", {
                sessionId: session.id,
                row: serializeRow(task),
                ...(evictedIds.length > 0 ? { evictedIds } : {}),
            });
        }

        emitStats();
        pumpQueue();
        return { ok: true, enqueued, skipped, duplicates, sessionId: session.id };
    }

    function enqueueGroups(groups, context, mdPrefs) {
        const merged = filters.mergeIntersectingGroups(groups);
        const items = merged.map((groupUrls) => {
            const ranked = groupUrls
                .map((url, idx) => ({ url, idx, score: filters.scoreCandidateUrl(url) }))
                .sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx))
                .map((entry) => entry.url);
            return { url: ranked[0], candidates: ranked };
        });
        return enqueueItems(items, context, mdPrefs);
    }

    async function ensureInjected(tabId) {
        if (injectedTabs.has(tabId)) return { ok: true };
        const tabsApi = getTabsApi();
        if (!tabsApi?.executeScript) {
            return { error: "tabs_api_unavailable", message: "tabs.executeScript is not available" };
        }
        for (const file of contentScripts) {
            try {
                await tabsApi.executeScript(tabId, {
                    frameId: 0,
                    file: file.startsWith("/") ? file : `/${file}`,
                });
            } catch (err) {
                console.warn("[BAIM md] Could not inject content script", file, err);
                return { error: "inject_failed", message: err?.message || `Failed to inject ${file}` };
            }
        }
        injectedTabs.add(tabId);
        return { ok: true };
    }

    async function openProgressTabIfConfigured(mdPrefs, { focus = false } = {}) {
        if (!focus && !mdPrefs?.showProgressTab) return;
        const tabsApi = getTabsApi();
        const runtimeApi = getRuntimeApi();
        if (!tabsApi?.create || !runtimeApi?.getURL) return;
        const url = runtimeApi.getURL("options/mass-download-progress.html");
        if (progressTabId !== null) {
            try {
                await tabsApi.get(progressTabId);
                if (focus && typeof tabsApi.update === "function") {
                    await Promise.resolve(tabsApi.update(progressTabId, { active: true })).catch(() => {});
                }
                return;
            } catch {
                progressTabId = null;
            }
        }
        try {
            const tab = await tabsApi.create({ url, active: Boolean(focus) });
            progressTabId = tab?.id ?? null;
        } catch (err) {
            console.warn("[BAIM md] Could not open progress tab:", err);
        }
    }

    async function stopAll(reason = "stopped") {
        session.active = false;
        paused = false;
        session.picker = false;
        session.phase = "idle";
        session.finishedAt = nowFn();

        for (const timer of retryTimers) clearTimeout(timer);
        retryTimers.clear();

        queue = [];

        const downloadsApi = getDownloadsApi();
        for (const task of rowsById.values()) {
            abortPageFetch(task);
            if (task.status === "in_progress" || task.status === "queued") transitionStatus(task, "canceled", { reason });
        }
        const activeDownloads = [...activeByDownloadId.entries()];
        activeByDownloadId.clear();
        activeCount = 0;

        for (const [downloadId, task] of activeDownloads) {
            if (task._objectUrl) {
                revokeObjectURL(task._objectUrl);
                task._objectUrl = null;
            }
            if (downloadsApi?.cancel) {
                await Promise.resolve(downloadsApi.cancel(downloadId)).catch(() => {});
            }
        }

        const tabsApi = getTabsApi();
        if (session.tabId !== null && tabsApi?.sendMessage) {
            await Promise.resolve(tabsApi.sendMessage(session.tabId, { cmd: "md:stopScan" }, { frameId: 0 }))
                .catch(() => {});
        }

        emitStats();
        return { ok: true };
    }

    async function cancelItem(taskId, reason = "user_canceled") {
        const task = rowsById.get(taskId);
        if (!task) return { error: "not_found", message: "Download item not found" };
        if (task.status !== "queued" && task.status !== "in_progress") {
            return { error: "invalid_state", message: `Cannot cancel item in state ${task.status}` };
        }

        if (task.status === "queued") {
            const qIdx = queue.indexOf(taskId);
            if (qIdx >= 0) queue.splice(qIdx, 1);
            transitionStatus(task, "canceled", { reason });
            checkSessionComplete();
            return { ok: true, id: task.id };
        }

        abortPageFetch(task);
        const downloadId = task.downloadId;
        activeByDownloadId.delete(downloadId);
        activeCount = Math.max(0, activeCount - 1);
        if (task._objectUrl) {
            revokeObjectURL(task._objectUrl);
            task._objectUrl = null;
        }
        task.downloadId = null;
        transitionStatus(task, "canceled", { reason });

        const downloadsApi = getDownloadsApi();
        if (downloadId !== null && downloadsApi?.cancel) {
            await Promise.resolve(downloadsApi.cancel(downloadId)).catch(() => {});
        }
        pumpQueue();
        return { ok: true, id: task.id };
    }

    function retryItem(taskId, mdPrefs, { skipPump = false } = {}) {
        const task = rowsById.get(taskId);
        if (!task) return { error: "not_found", message: "Download item not found" };
        if (task.status !== "failed" && task.status !== "canceled") {
            return { error: "invalid_state", message: `Cannot retry item in state ${task.status}` };
        }
        currentMdPrefs = mdPrefs || currentMdPrefs;
        for (const cUrl of task.candidates) {
            breaker.reset(cUrl);
        }
        breather.noteSuccess();
        task.downloadId = null;
        task.pageAttempt = null;
        task.fetchFromPage = false;
        task.candidateIdx = 0;
        task.url = task.candidates[0];
        task.transientRetries = 0;
        if (!session.active) {
            session.active = true;
            session.phase = "downloading";
        }
        transitionStatus(task, "queued", { error: null, reason: "manual_retry" });
        queue.push(task.id);
        if (!skipPump) pumpQueue();
        return { ok: true, id: task.id };
    }

    function retryFailed(mdPrefs) {
        let retried = 0;
        for (const id of rowOrder) {
            const task = rowsById.get(id);
            if (task && (task.status === "failed" || task.status === "canceled")) {
                const res = retryItem(id, mdPrefs, { skipPump: true });
                if (res.ok) retried += 1;
            }
        }
        if (retried > 0) pumpQueue();
        return { ok: true, retried };
    }

    function clearRows(all = false) {
        if (all && session.active) {
            return { error: "session_active", message: "Stop active downloads before clearing all rows" };
        }
        if (all) {
            rowsById.clear();
            rowOrder = [];
            seenFileKeys.clear();
            itemIndex = 0;
            stats = { total: 0, queued: 0, inProgress: 0, completed: 0, failed: 0, skipped: 0, canceled: 0 };
            emitProgress("md:progressReset", {
                sessionId: session.id,
                active: session.active,
                phase: progressPhase(),
                stats: { ...stats },
                rows: [],
            });
            return { ok: true };
        }
        const keptOrder = [];
        for (const id of rowOrder) {
            const task = rowsById.get(id);
            if (!task) continue;
            if (task.status === "queued" || task.status === "in_progress") {
                keptOrder.push(id);
            } else {
                rowsById.delete(id);
            }
        }
        rowOrder = keptOrder;
        emitProgress("md:progressReset", {
            sessionId: session.id,
            active: session.active,
            phase: progressPhase(),
            stats: { ...stats },
            rows: rowOrder.map((id) => serializeRow(rowsById.get(id))),
        });
        return { ok: true };
    }

    function getStatus(compact = false) {
        return {
            ok: true,
            sessionId: session.id,
            active: session.active,
            phase: progressPhase(),
            pickerEnabled,
            picker: session.picker,
            stats: { ...stats },
            ...(compact ? {} : { rows: rowOrder.map((id) => serializeRow(rowsById.get(id))).filter(Boolean) }),
        };
    }

    function getLog() {
        return {
            ok: true,
            session: { ...session, phase: progressPhase() },
            stats: { ...stats },
            throttled: breather.isThrottled(),
            rows: rowOrder.map((id) => serializeRow(rowsById.get(id))).filter(Boolean),
        };
    }

    async function handleMessage(message, sender, prefs) {
        if (!prefs?.md?.enabled) {
            return { error: "md_disabled" };
        }
        const mdPrefs = prefs.md;
        saveRules = prefs.saveRules;
        currentMdPrefs = mdPrefs;
        const cmd = message?.cmd;

        if (cmd === "md:forgetHistory") {
            try {
                await history.clear();
                return { ok: true };
            } catch (error) {
                console.warn("[BAIM md] Could not clear history", error);
                return { error: "history_clear_failed" };
            }
        }

        if (cmd === "md:setPicker") {
            pickerEnabled = Boolean(message.enabled);
            return { ok: true, pickerEnabled };
        }

        if (cmd === "md:saveSelected") {
            if (session.phase !== "picking" || session.id !== message.sessionId || !Array.isArray(message.ids)) {
                return { error: "invalid_selection" };
            }
            const selected = new Set(message.ids);
            session.picker = false;
            session.phase = "downloading";
            queue = queue.filter(id => {
                if (selected.has(id)) return true;
                transitionStatus(rowsById.get(id), "skipped");
                return false;
            });
            emitStats();
            pumpQueue();
            return getStatus(true);
        }

        if (cmd === "md:start") {
            const picker = message.picker ?? pickerEnabled;
            const tabsApi = getTabsApi();
            let targetTab = null;
            if (typeof message.tabId === "number" && tabsApi?.get) {
                try { targetTab = await tabsApi.get(message.tabId); } catch { targetTab = null; }
            }
            if (!targetTab && sender?.tab && (!sender.tab.url || /^https?:/i.test(sender.tab.url))) {
                targetTab = sender.tab;
            }
            if (!targetTab && tabsApi?.query) {
                const activeTabs = await tabsApi.query({ active: true, currentWindow: true });
                targetTab = activeTabs?.[0] || null;
            }
            if (!targetTab?.id) return { error: "no_tab", message: "No active tab for Mass Download" };

            const injected = await ensureInjected(targetTab.id);
            if (injected.error) return injected;
            if (session.active && (picker || session.picker || session.phase === "scanning")) {
                return { error: "session_active" };
            }

            ensureSessionStarted(
                { tabId: targetTab.id, pageUrl: targetTab.url },
                mdPrefs,
                "scanning",
                { reset: message.reset !== false }
            );
            session.picker = Boolean(picker);
            emitStats();
            const scanId = session.id;
            await openProgressTabIfConfigured(mdPrefs, { focus: session.picker });
            if (!session.active || session.id !== scanId) return { error: "stale_scan" };
            if (session.picker && progressTabId === null) {
                await stopAll("picker_unavailable");
                return { error: "picker_unavailable" };
            }

            if (!tabsApi?.sendMessage) {
                if (queue.length === 0 && activeCount === 0) {
                    session.active = false;
                    session.picker = false;
                    session.phase = "idle";
                    emitStats();
                }
                return { error: "tabs_api_unavailable" };
            }
            const startPayload = {
                cmd: "md:beginScan",
                sessionId: session.id,
                md: mdPrefs,
            };
            try {
                const reply = await tabsApi.sendMessage(targetTab.id, startPayload, { frameId: 0 });
                return { ok: true, sessionId: session.id, tabReply: reply || null };
            } catch (err) {
                // Tab may have navigated since last injection; re-inject once and retry.
                if (injectedTabs.has(targetTab.id) && /Receiving end does not exist/i.test(err?.message || "")) {
                    injectedTabs.delete(targetTab.id);
                    const reinjected = await ensureInjected(targetTab.id);
                    if (!reinjected.error) {
                        try {
                            const retryReply = await tabsApi.sendMessage(targetTab.id, startPayload, { frameId: 0 });
                            return { ok: true, sessionId: session.id, tabReply: retryReply || null };
                        } catch (retryErr) {
                            err = retryErr;
                        }
                    }
                }
                if (queue.length === 0 && activeCount === 0) {
                    session.active = false;
                    session.picker = false;
                    session.phase = "idle";
                    emitStats();
                }
                console.warn("[BAIM md] Could not start scan in tab:", targetTab.id, err);
                return { error: "scan_start_failed", message: err?.message || "Failed to contact page" };
            }
        }

        if (cmd === "md:ensureInjected") {
            const tabId = message.tabId ?? sender?.tab?.id ?? null;
            if (typeof tabId !== "number") {
                return { error: "no_tab", message: "No target tab for Mass Download injection" };
            }
            if (message.force) injectedTabs.delete(tabId);
            return ensureInjected(tabId);
        }

        if (cmd === "md:pause" || cmd === "md:resume") {
            if (session.picker) return { error: "selection_pending" };
            paused = session.active && cmd === "md:pause";
            emitStats();
            if (!paused) pumpQueue();
            return getStatus(true);
        }

        if (cmd === "md:stop") {
            return stopAll("user_stopped");
        }

        if (cmd === "md:enqueueItems") {
            if (session.picker && session.active && message.sessionId !== session.id) return { error: "selection_pending" };
            if (message.sessionId && (!session.active || session.id !== message.sessionId)) {
                return { error: "stale_scan" };
            }
            const tab = sender?.tab || {};
            const context = {
                documentKey: message.documentKey,
                tabId: tab.id ?? message.tabId ?? null,
                pageUrl: message.pageUrl || tab.url || "",
                referer: message.referer || message.pageUrl || tab.url || "",
                incognito: Boolean(tab.incognito || message.incognito),
                cookieStoreId: tab.cookieStoreId || message.cookieStoreId || undefined,
            };
            const res = enqueueItems(message.items, context, mdPrefs, { reset: Boolean(message.reset) });
            if (res.enqueued > 0 && message.openProgress !== false) {
                await openProgressTabIfConfigured(mdPrefs);
            }
            return res;
        }

        if (cmd === "md:enqueueGroups") {
            if (session.picker && session.active) return { error: "selection_pending" };
            const tab = sender?.tab || {};
            const context = {
                documentKey: message.documentKey,
                tabId: tab.id ?? message.tabId ?? null,
                pageUrl: message.pageUrl || tab.url || "",
                referer: message.referer || message.pageUrl || tab.url || "",
                incognito: Boolean(tab.incognito || message.incognito),
                cookieStoreId: tab.cookieStoreId || message.cookieStoreId || undefined,
            };
            return enqueueGroups(message.groups, context, mdPrefs);
        }

        if (cmd === "md:scanDone") {
            if (message.sessionId && message.sessionId !== session.id) return { error: "stale_scan" };
            if (message.scanStats && typeof message.scanStats === "object") {
                session.scanStats = { ...message.scanStats };
            }
            if (session.active && session.phase === "scanning") {
                session.phase = session.picker && queue.length ? "picking" : "downloading";
                checkSessionComplete();
                emitStats();
            }
            return { ok: true, sessionId: session.id, stats: { ...stats } };
        }

        if (cmd === "md:reportSkipped") {
            const items = Array.isArray(message.items) ? message.items : [message];
            for (const entry of items) {
                if (!entry) continue;
                const task = {
                    id: `md-${session.id}-${++taskSeq}`,
                    index: ++itemIndex,
                    fileKey: "",
                    candidates: [typeof entry.url === "string" ? entry.url : ""],
                    candidateIdx: 0,
                    url: typeof entry.url === "string" ? entry.url : "",
                    filename: typeof entry.filename === "string" ? entry.filename : "",
                    targetFilename: "",
                    mime: "",
                    size: null,
                    ext: "",
                    album: "",
                    title: "",
                    linkHost: "",
                    pageUrl: "",
                    referer: "",
                    tabId: sender?.tab?.id ?? null,
                    incognito: false,
                    cookieStoreId: undefined,
                    blob: null,
                    status: "skipped",
                    error: null,
                    reason: typeof entry.reason === "string" ? entry.reason : "skipped",
                    downloadId: null,
                    _objectUrl: null,
                    attempts: 0,
                    transientRetries: 0,
                    createdAt: nowFn(),
                    startedAt: 0,
                    finishedAt: nowFn(),
                };
                rowsById.set(task.id, task);
                rowOrder.push(task.id);
                stats.total += 1;
                stats.skipped += 1;
                const evictedIds = evictOverflowRows();
                emitProgress("md:progressRow", {
                    sessionId: session.id,
                    row: serializeRow(task),
                    ...(evictedIds.length > 0 ? { evictedIds } : {}),
                });
            }
            emitStats();
            return { ok: true };
        }

        if (cmd === "md:getStatus") {
            return getStatus(Boolean(message.compact));
        }

        if (cmd === "md:getLog") {
            return getLog();
        }

        if (cmd === "md:cancelItem") {
            return cancelItem(message.id);
        }

        if (session.picker && (cmd === "md:retryItem" || cmd === "md:retryFailed")) {
            return { error: "selection_pending" };
        }

        if (cmd === "md:retryItem") {
            return retryItem(message.id, mdPrefs);
        }

        if (cmd === "md:retryFailed") {
            return retryFailed(mdPrefs);
        }

        if (cmd === "md:clearCompleted") {
            return clearRows(false);
        }

        if (cmd === "md:clearAll") {
            return clearRows(true);
        }

        if (cmd === "md:registerProgressTab") {
            progressTabId = sender?.tab?.id ?? message.tabId ?? null;
            return getStatus(false);
        }

        if (cmd === "md:openProgress") {
            await openProgressTabIfConfigured(mdPrefs, { focus: true });
            return { ok: true };
        }

        return { error: "unknown_md_command", message: `Unsupported Mass Download command: ${cmd}` };
    }

    function onTabNavigated(tabId) {
        injectedTabs.delete(tabId);
    }

    function onTabRemoved(tabId) {
        injectedTabs.delete(tabId);
        if (progressTabId === tabId) {
            progressTabId = null;
            if (session.picker && session.active) return stopAll("picker_closed");
        }
    }

    // A settings change need not send an engine command. Honor opt-out even
    // for queued items, in-flight storage checks, and downloads still finishing.
    function disableHistory() {
        for (const task of rowsById.values()) {
            task.checkHistory = false;
            task.historyKey = null;
        }
    }

    async function onDisabled() {
        disableHistory();
        injectedTabs.clear();
        await stopAll("md_disabled");
        breaker.reset();
        breather.reset();
    }

    return Object.freeze({
        handleMessage,
        onDownloadChange,
        onTabNavigated,
        onTabRemoved,
        onDisabled,
        disableHistory,
        ensureInjected,
        getStatus,
        getLog,
        stopAll,
        breaker,
        breather,
    });
}

const defaultEngine = createEngine();
globalThis.browser?.storage?.local?.onChanged?.addListener(changes => {
    if (changes.md && !changes.md.newValue?.crossSessionDedup) defaultEngine.disableHistory();
});

export function handleMessage(message, sender, prefs) {
    return defaultEngine.handleMessage(message, sender, prefs);
}

export function onDownloadChange(delta) {
    return defaultEngine.onDownloadChange(delta);
}

export function onTabNavigated(tabId) {
    return defaultEngine.onTabNavigated(tabId);
}

export function onTabRemoved(tabId) {
    return defaultEngine.onTabRemoved(tabId);
}

export function onDisabled() {
    return defaultEngine.onDisabled();
}
