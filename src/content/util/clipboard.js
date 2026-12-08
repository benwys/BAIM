"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;

    const MAX_COPY_BYTES = 50 * 1024 * 1024;
    const MAX_COPY_PIXELS = 100_000_000;
    const VIDEO_SEEK_TIMEOUT_MS = 3_000;
    const FRAME_CAPTURE_TIMEOUT_MS = 5_000;

    let copySeq = 0;

    function budgetError(message) {
        const error = new Error(message);
        error.baimBudget = true;
        return error;
    }

    function assertPixelBudget(width, height) {
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
            throw new Error("Image has empty dimensions");
        }
        if (width * height > MAX_COPY_PIXELS) {
            throw budgetError(`Image dimensions (${width}x${height}) exceed ${MAX_COPY_PIXELS} pixel limit`);
        }
    }

    async function readPngDimensions(blob) {
        if (!blob || blob.size < 24 || typeof blob.slice !== "function") return null;
        try {
            const buf = await blob.slice(0, 24).arrayBuffer();
            if (buf.byteLength < 24) return null;
            const view = new DataView(buf);
            if (view.getUint32(0, false) !== 0x89504E47 ||
                view.getUint32(4, false) !== 0x0D0A1A0A ||
                view.getUint32(12, false) !== 0x49484452) {
                return null;
            }
            return {
                width: view.getUint32(16, false),
                height: view.getUint32(20, false),
            };
        } catch {
            return null;
        }
    }

    async function readCappedBlob(response, mime) {
        const rawLen = response.headers.get("Content-Length");
        const declared = rawLen === null || rawLen.trim() === "" ? NaN : Number(rawLen.trim());
        if (Number.isFinite(declared) && declared > MAX_COPY_BYTES) {
            await response.body?.cancel?.().catch(() => {});
            throw budgetError(`Image exceeds ${MAX_COPY_BYTES} byte limit`);
        }
        if (!response.body?.getReader) {
            const blob = await response.blob();
            if (blob.size > MAX_COPY_BYTES) {
                throw budgetError(`Image exceeds ${MAX_COPY_BYTES} byte limit`);
            }
            return blob;
        }
        const reader = response.body.getReader();
        const chunks = [];
        let total = 0;
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value || !value.byteLength) continue;
                total += value.byteLength;
                if (total > MAX_COPY_BYTES) {
                    await reader.cancel().catch(() => {});
                    throw budgetError(`Image exceeds ${MAX_COPY_BYTES} byte limit`);
                }
                chunks.push(value);
            }
        } finally {
            try {
                reader.releaseLock();
            } catch {
                // Reader lock may already be released after cancel/abort.
            }
        }
        return new Blob(chunks, { type: mime || "" });
    }

    async function canvasToPng(el, width, height) {
        if (el?.localName === "video" && el.readyState < 2) {
            throw new Error("Video frame not ready");
        }
        const targetW = width || el?.videoWidth || el?.naturalWidth || el?.width || el?.clientWidth || 0;
        const targetH = height || el?.videoHeight || el?.naturalHeight || el?.height || el?.clientHeight || 0;
        assertPixelBudget(targetW, targetH);

        const canvas = doc.createElement("canvas");
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Canvas 2D context unavailable");
        ctx.drawImage(el, 0, 0, targetW, targetH);
        const blob = await new Promise((resolve, reject) => {
            try {
                canvas.toBlob(b => (b ? resolve(b) : reject(new Error("Image export failed"))), "image/png");
            } catch (error) {
                reject(error);
            }
        });
        if (blob.size > MAX_COPY_BYTES) {
            throw budgetError(`Encoded image exceeds ${MAX_COPY_BYTES} byte limit`);
        }
        return blob;
    }

    async function fetchImageBlob(src) {
        if (!src) throw new Error("No image URL");
        const controller = typeof AbortController === "function" ? new AbortController() : null;
        const signal = controller?.signal;
        let response;
        try {
            response = await fetch(src, { credentials: "include", signal });
        } catch (error) {
            if (signal?.aborted) throw error;
            response = await fetch(src, { signal });
        }
        if (!response.ok) {
            await response.body?.cancel?.().catch(() => {});
            controller?.abort();
            throw new Error(`HTTP ${response.status}`);
        }
        const contentType = response.headers.get("Content-Type") || "";
        if (/^text\/html\b/i.test(contentType)) {
            await response.body?.cancel?.().catch(() => {});
            controller?.abort();
            throw new Error("Server returned HTML instead of an image");
        }
        const mime = contentType.split(";")[0].trim().toLowerCase();
        try {
            return await readCappedBlob(response, mime);
        } catch (error) {
            controller?.abort();
            throw error;
        }
    }

    async function blobToPng(blob) {
        if (!blob || !blob.size) throw new Error("Empty image response");
        if (blob.size > MAX_COPY_BYTES) {
            throw budgetError(`Image exceeds ${MAX_COPY_BYTES} byte limit`);
        }
        const mime = (blob.type || "").split(";")[0].trim().toLowerCase();
        if (/^text\/html\b/i.test(mime)) {
            throw new Error("Server returned HTML instead of an image");
        }
        const pngDims = await readPngDimensions(blob);
        if (pngDims) {
            assertPixelBudget(pngDims.width, pngDims.height);
        }
        if (typeof createImageBitmap === "function") {
            let bitmap;
            try {
                bitmap = await createImageBitmap(blob);
                assertPixelBudget(bitmap.width, bitmap.height);
                if (mime === "image/png") return blob;
                return await runtime.clipboard.canvasToPng(bitmap, bitmap.width, bitmap.height);
            } catch (error) {
                if (error?.baimBudget) throw error;
                if (mime === "image/png" && pngDims) return blob;
                console.warn("[BAIM clipboard] createImageBitmap failed, trying object URL decode", error);
            } finally {
                bitmap?.close?.();
            }
        }
        if (mime === "image/png" && pngDims) return blob;

        const objectUrl = URL.createObjectURL(blob);
        try {
            const img = await new Promise((resolve, reject) => {
                const el = new Image();
                el.onload = () => resolve(el);
                el.onerror = () => reject(new Error("Failed to decode fetched image"));
                el.src = objectUrl;
            });
            assertPixelBudget(img.naturalWidth, img.naturalHeight);
            if (mime === "image/png") return blob;
            return await runtime.clipboard.canvasToPng(img, img.naturalWidth, img.naturalHeight);
        } finally {
            URL.revokeObjectURL(objectUrl);
        }
    }

    async function imgToPngBlob(src) {
        const url = src || PVI.IMG?.src;
        if (PVI.IMG && (!src || src === PVI.IMG.src)) {
            try {
                return await runtime.clipboard.canvasToPng(PVI.IMG);
            } catch (error) {
                if (error?.baimBudget) throw error;
                // Tainted cross-origin canvas; fall through to MV2 content-script fetch (D30).
            }
        }
        const blob = await fetchImageBlob(url);
        return blobToPng(blob);
    }

    async function vidToPngBlob(vid) {
        if (!vid) throw new Error("No active video element");
        try {
            return await runtime.clipboard.canvasToPng(vid);
        } catch (error) {
            if (error?.baimBudget) throw error;
            // Tainted cross-origin video; retry with anonymous CORS.
        }

        const src = vid.currentSrc || vid.src;
        if (!src) throw new Error("Video has no source URL");
        const targetTime = Number.isFinite(vid.currentTime) ? vid.currentTime : 0;

        const offscreenVid = doc.createElement("video");
        offscreenVid.crossOrigin = "anonymous";
        offscreenVid.muted = true;
        offscreenVid.preload = "auto";
        let timer = null;
        try {
            await new Promise((resolve, reject) => {
                let settled = false;
                const finish = (fn, arg) => {
                    if (settled) return;
                    settled = true;
                    runtime.lifecycle.cancelTimer(timer);
                    timer = null;
                    offscreenVid.onloadedmetadata = null;
                    offscreenVid.onloadeddata = null;
                    offscreenVid.onseeked = null;
                    offscreenVid.onerror = null;
                    fn(arg);
                };
                timer = runtime.lifecycle.timeout(() => {
                    finish(reject, budgetError(`Video frame seek timed out after ${VIDEO_SEEK_TIMEOUT_MS} ms`));
                }, VIDEO_SEEK_TIMEOUT_MS);

                offscreenVid.onerror = () => finish(reject, new Error("CORS or load failure"));
                offscreenVid.onseeked = () => finish(resolve);
                offscreenVid.onloadeddata = () => {
                    if (targetTime <= 0 && offscreenVid.readyState >= 2) {
                        finish(resolve);
                    }
                };
                offscreenVid.onloadedmetadata = () => {
                    try {
                        if (targetTime > 0) {
                            offscreenVid.currentTime = targetTime;
                        } else if (offscreenVid.readyState >= 2) {
                            finish(resolve);
                        }
                    } catch (err) {
                        finish(reject, err);
                    }
                };
                offscreenVid.src = src;
                if (targetTime > 0) {
                    try {
                        offscreenVid.currentTime = targetTime;
                    } catch {
                        // Wait for loadedmetadata before seeking.
                    }
                }
            });
            return await runtime.clipboard.canvasToPng(offscreenVid);
        } finally {
            runtime.lifecycle.cancelTimer(timer);
            offscreenVid.onloadedmetadata = null;
            offscreenVid.onloadeddata = null;
            offscreenVid.onseeked = null;
            offscreenVid.onerror = null;
            offscreenVid.removeAttribute("src");
            offscreenVid.load();
        }
    }

    async function captureFrameToPng(capturePromise) {
        let timer = null;
        const result = await new Promise((resolve, reject) => {
            let settled = false;
            const finish = (fn, arg) => {
                if (settled) return;
                settled = true;
                runtime.lifecycle.cancelTimer(timer);
                timer = null;
                fn(arg);
            };
            timer = runtime.lifecycle.timeout(() => {
                finish(reject, budgetError(`Player frame capture timed out after ${FRAME_CAPTURE_TIMEOUT_MS} ms`));
            }, FRAME_CAPTURE_TIMEOUT_MS);

            Promise.resolve(capturePromise).then(
                value => finish(resolve, value),
                error => finish(reject, error)
            );
        });

        const blob = result && typeof result.size === "number" && typeof result.slice === "function"
            ? result
            : result?.blob;
        if (!blob || typeof blob.size !== "number" || blob.size <= 0) {
            throw new Error("Player frame capture returned an empty frame");
        }
        if (blob.size > MAX_COPY_BYTES) {
            throw budgetError(`Captured frame exceeds ${MAX_COPY_BYTES} byte limit`);
        }
        const width = Number(result?.width);
        const height = Number(result?.height);
        if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
            assertPixelBudget(width, height);
        }
        const mime = (blob.type || "").split(";")[0].trim().toLowerCase();
        if (mime === "image/png") {
            const pngDims = await readPngDimensions(blob);
            if (pngDims) assertPixelBudget(pngDims.width, pngDims.height);
            return blob;
        }
        return blobToPng(blob);
    }

    function createClipboardItem(blob) {
        const mime = blob.type || "image/png";
        const data = typeof cloneInto === "function"
            ? cloneInto({ [mime]: blob }, win, { cloneFunctions: false })
            : { [mime]: blob };
        return new ClipboardItem(data);
    }

    var copyImg = async function () {
        try {
            if (!navigator.clipboard?.write || typeof ClipboardItem !== "function") {
                throw new Error("Clipboard image write is unavailable on this page");
            }
            PVI.showMsg(runtime.i18n._("COPY_IMG_START"));
            let blob;
            const frameCapture = runtime.video?.captureFrame?.();
            if (frameCapture) {
                blob = await captureFrameToPng(frameCapture);
            } else if (PVI.isVideo()) {
                const vid = PVI.PLAYER?.el?.()?.querySelector("video") || PVI.VID;
                blob = await runtime.clipboard.vidToPngBlob(vid);
            } else {
                blob = await runtime.clipboard.imgToPngBlob(PVI.IMG?.src);
            }

            await navigator.clipboard.write([createClipboardItem(blob)]);
            PVI.showMsg(runtime.i18n._("COPY_IMG_DONE"));
        } catch (err) {
            console.warn("[BAIM clipboard] Failed to copy image", err);
            PVI.showMsg(runtime.i18n._("COPY_IMG_FAIL"));
        }
    };

    function execCommandCopy(text) {
        let copied = false;
        const oncopy = event => {
            event.clipboardData.setData("text/plain", text);
            event.preventDefault();
            copied = true;
        };
        runtime.lifecycle.listen(doc, "copy", oncopy);
        try {
            const ok = doc.execCommand("copy");
            return !!(ok && copied);
        } catch (error) {
            console.warn("[BAIM clipboard] execCommand copy failed", error);
            return false;
        } finally {
            runtime.lifecycle.unlisten(doc, "copy", oncopy);
        }
    }

    async function writeText(text) {
        if (!text) return false;
        if (navigator.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(text);
                return true;
            } catch (error) {
                console.warn("[BAIM clipboard] navigator.clipboard.writeText failed", error);
                return false;
            }
        }
        return execCommandCopy(text);
    }

    var copyToClipboard = async function (text, msg) {
        PVI.timers.copy = undefined;
        if (!text) return false;
        const ok = await writeText(text);
        if (ok && msg) PVI.showMsg(runtime.i18n._(msg));
        return ok;
    };

    var copyUrls = function (e, caption) {
        const hadPending = !!PVI.timers.copy;
        if (hadPending) {
            runtime.lifecycle.cancelTimer(PVI.timers.copy);
            PVI.timers.copy = undefined;
        }
        const seq = ++copySeq;
        const isKeydown = e?.type === "keydown";
        const isDouble = hadPending;
        let text = "";
        let msg = "COPY_URL_DONE";

        if (caption) {
            text = PVI.TRG?.IMGS_caption || "";
            msg = "COPY_CAPTION_DONE";
        } else if (isDouble && isKeydown) {
            text = PVI.TRG?.IMGS_caption || "";
            msg = "COPY_CAPTION_DONE";
        } else if (PVI.TRG?.IMGS_album && (PVI.galleryState === 2 || isDouble)) {
            text = runtime.open.getAlbumClean().join("\n");
            msg = "COPY_URLS_DONE";
        }

        if (!text && !caption) {
            text = runtime.open.getSrc() || "";
            msg = "COPY_URL_DONE";
        }
        if (!text) return;

        const canDouble = !caption && !isDouble && (
            (isKeydown && !!PVI.TRG?.IMGS_caption) ||
            (!isKeydown && !!PVI.TRG?.IMGS_album && PVI.galleryState !== 2)
        );

        const copyPromise = writeText(text);
        if (canDouble) {
            PVI.timers.copy = runtime.lifecycle.timeout(() => {
                PVI.timers.copy = undefined;
                copyPromise.then(ok => {
                    if (ok && seq === copySeq) PVI.showMsg(runtime.i18n._(msg));
                });
            }, 400);
        } else {
            copyPromise.then(ok => {
                if (ok && seq === copySeq) PVI.showMsg(runtime.i18n._(msg));
            });
        }
    };

    const LIMITS = Object.freeze({
        MAX_COPY_BYTES,
        MAX_COPY_PIXELS,
        VIDEO_SEEK_TIMEOUT_MS,
        FRAME_CAPTURE_TIMEOUT_MS,
    });

    Object.assign(runtime.clipboard, {
        LIMITS,
        canvasToPng,
        imgToPngBlob,
        vidToPngBlob,
        captureFrameToPng,
        copyImg,
        copyToClipboard,
        copyUrls,
    });
})();
