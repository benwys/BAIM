"use strict";
(() => {
    const runtime = BAIM.content;
    const PVI = BAIM.pvi;
    const { win, doc } = runtime.state;

    const MAX_COPY_BYTES = 50 * 1024 * 1024;
    const MAX_COPY_PIXELS = 100_000_000;
    const VIDEO_SEEK_TIMEOUT_MS = 3_000;
    const FRAME_CAPTURE_TIMEOUT_MS = 5_000;
    const MAX_HEADER_STEPS = 4096;
    const SVG_SNIFF_BYTES = 65_536;
    const SVG_UNIT_PX = Object.freeze({
        px: 1,
        in: 96,
        cm: 96 / 2.54,
        mm: 96 / 25.4,
        q: 96 / 101.6,
        pt: 96 / 72,
        pc: 16,
        em: 16,
        rem: 16,
    });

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

    async function readSlice(blob, start, length) {
        if (!blob || typeof blob.slice !== "function" || start < 0 || start >= blob.size || length <= 0) {
            return null;
        }
        const end = Math.min(blob.size, start + length);
        const buf = await blob.slice(start, end).arrayBuffer();
        return new Uint8Array(buf);
    }

    function readPngDimensionsFromView(bytes, view) {
        if (bytes.length < 24) return null;
        if (view.getUint32(0, false) !== 0x89504E47 ||
            view.getUint32(4, false) !== 0x0D0A1A0A ||
            view.getUint32(12, false) !== 0x49484452) {
            return null;
        }
        return {
            format: "png",
            width: view.getUint32(16, false),
            height: view.getUint32(20, false),
        };
    }

    async function readPngDimensions(blob, offset = 0) {
        try {
            const bytes = await readSlice(blob, offset, 24);
            if (!bytes || bytes.length < 24) return null;
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            return readPngDimensionsFromView(bytes, view);
        } catch {
            return null;
        }
    }

    function readWebpDimensions(bytes, view) {
        if (bytes.length < 20) return null;
        if (view.getUint32(0, false) !== 0x52494646 || view.getUint32(8, false) !== 0x57454250) return null;
        const chunk = view.getUint32(12, false);
        if (chunk === 0x56503858 && bytes.length >= 30) {
            return {
                format: "webp",
                width: (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)) + 1,
                height: (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) + 1,
            };
        }
        if (chunk === 0x5650384C && bytes.length >= 25 && bytes[20] === 0x2F) {
            const bits = view.getUint32(21, true);
            return {
                format: "webp",
                width: (bits & 0x3FFF) + 1,
                height: ((bits >>> 14) & 0x3FFF) + 1,
            };
        }
        if (chunk === 0x56503820 && bytes.length >= 30 &&
            bytes[23] === 0x9D && bytes[24] === 0x01 && bytes[25] === 0x2A) {
            return {
                format: "webp",
                width: view.getUint16(26, true) & 0x3FFF,
                height: view.getUint16(28, true) & 0x3FFF,
            };
        }
        return null;
    }

    async function readJpegDimensions(blob) {
        let pos = 2;
        let inFill = false;
        for (let step = 0; step < MAX_HEADER_STEPS && pos + 2 <= blob.size; step++) {
            const head = await readSlice(blob, pos, 16);
            if (!head || head.length < 2) return null;
            if (!inFill && head[0] !== 0xFF) return null;
            let off = 0;
            while (off < head.length && head[off] === 0xFF) off++;
            if (off >= head.length) {
                pos += head.length;
                inFill = true;
                continue;
            }
            inFill = false;
            const marker = head[off];
            pos += off + 1;
            if (marker === 0xD9 || marker === 0xDA || marker === 0x00) return null;
            if ((marker >= 0xD0 && marker <= 0xD8) || marker === 0x01) continue;
            const seg = await readSlice(blob, pos, 8);
            if (!seg || seg.length < 2) return null;
            const view = new DataView(seg.buffer, seg.byteOffset, seg.byteLength);
            const segLen = view.getUint16(0, false);
            if (segLen < 2 || pos + segLen > blob.size) return null;
            const isSof = marker >= 0xC0 && marker <= 0xCF &&
                marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC;
            if (isSof) {
                if (seg.length < 7) return null;
                const height = view.getUint16(3, false);
                const width = view.getUint16(5, false);
                return width > 0 && height > 0 ? { format: "jpeg", width, height } : null;
            }
            pos += segLen;
        }
        return null;
    }

    async function readIsoBoxHeader(blob, pos, limit) {
        if (pos + 8 > limit) return null;
        const head = await readSlice(blob, pos, Math.min(16, limit - pos));
        if (!head || head.length < 8) return null;
        const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
        let size = view.getUint32(0, false);
        const type = view.getUint32(4, false);
        let headerSize = 8;
        if (size === 1) {
            if (head.length < 16) return null;
            size = view.getUint32(8, false) * 0x100000000 + view.getUint32(12, false);
            headerSize = 16;
        } else if (size === 0) {
            size = limit - pos;
        }
        if (!Number.isFinite(size) || size < headerSize || pos + size > limit) return null;
        return { type, payloadStart: pos + headerSize, end: pos + size };
    }

    async function findIsoBox(blob, start, limit, targetType) {
        let pos = start;
        for (let step = 0; step < MAX_HEADER_STEPS && pos + 8 <= limit; step++) {
            const box = await readIsoBoxHeader(blob, pos, limit);
            if (!box) return null;
            if (box.type === targetType) return box;
            pos = box.end;
        }
        return null;
    }

    async function readIsoBmffDimensions(blob) {
        const meta = await findIsoBox(blob, 0, blob.size, 0x6D657461); // meta
        if (!meta || meta.payloadStart + 4 > meta.end) return null;
        const iprp = await findIsoBox(blob, meta.payloadStart + 4, meta.end, 0x69707270); // iprp
        if (!iprp) return null;
        const ipco = await findIsoBox(blob, iprp.payloadStart, iprp.end, 0x6970636F); // ipco
        if (!ipco) return null;
        let best = null;
        let pos = ipco.payloadStart;
        for (let step = 0; step < MAX_HEADER_STEPS && pos + 8 <= ipco.end; step++) {
            const box = await readIsoBoxHeader(blob, pos, ipco.end);
            if (!box) break;
            if (box.type === 0x69737065 && box.payloadStart + 12 <= box.end) { // ispe
                const data = await readSlice(blob, box.payloadStart, 12);
                if (data && data.length >= 12) {
                    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
                    const width = view.getUint32(4, false);
                    const height = view.getUint32(8, false);
                    if (width > 0 && height > 0 && (!best || width * height > best.width * best.height)) {
                        best = { format: "avif", width, height };
                    }
                }
            }
            pos = box.end;
        }
        return best;
    }

    async function readIcoDimensions(blob, count) {
        if (!count || 6 + count * 16 > blob.size) return null;
        const scan = Math.min(count, 256);
        const dir = await readSlice(blob, 6, scan * 16);
        if (!dir || dir.length < scan * 16) return null;
        const view = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
        let best = null;
        for (let i = 0; i < scan; i++) {
            const off = i * 16;
            let width = dir[off] || 256;
            let height = dir[off + 1] || 256;
            const imgOffset = view.getUint32(off + 12, true);
            if (imgOffset >= 6 + count * 16 && imgOffset + 24 <= blob.size) {
                const embeddedPng = await readPngDimensions(blob, imgOffset);
                if (embeddedPng) {
                    width = embeddedPng.width;
                    height = embeddedPng.height;
                }
            }
            if (!best || width * height > best.width * best.height) {
                best = { format: "ico", width, height };
            }
        }
        return best;
    }

    function parseSvgLength(raw) {
        const match = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(px|in|cm|mm|q|pt|pc|em|rem)?\s*$/i.exec(raw || "");
        if (!match) return null;
        const value = Number(match[1]);
        if (!Number.isFinite(value) || value <= 0) return null;
        const scale = SVG_UNIT_PX[(match[2] || "px").toLowerCase()];
        return scale ? value * scale : null;
    }

    function parseSvgAttr(attrs, name) {
        const re = new RegExp(`(?:^|[\\s])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i");
        const match = re.exec(attrs);
        return match ? (match[1] ?? match[2] ?? "") : null;
    }

    async function readSvgDimensions(blob, mime) {
        const bytes = await readSlice(blob, 0, SVG_SNIFF_BYTES);
        if (!bytes || !bytes.length) return null;
        let text = "";
        if (typeof TextDecoder === "function") {
            text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
        } else {
            for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
        }
        const stripped = text.replace(/^\uFEFF/, "").replace(/<!--[\s\S]*?-->/g, "");
        const isSvgText = mime === "image/svg+xml" || /^\s*(?:<\?xml[\s\S]*?\?>\s*)?(?:<!doctype\s+svg[^>]*>\s*)?<svg\b/i.test(stripped);
        if (!isSvgText) return null;
        const tagMatch = /<svg\b([^>]{0,8192})>/i.exec(stripped);
        if (!tagMatch) return null;
        const attrs = tagMatch[1];
        const w = parseSvgLength(parseSvgAttr(attrs, "width"));
        const h = parseSvgLength(parseSvgAttr(attrs, "height"));
        const vbRaw = parseSvgAttr(attrs, "viewBox");
        let vb = null;
        if (vbRaw) {
            const parts = vbRaw.trim().split(/[\s,]+/).map(Number);
            if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
                vb = { width: parts[2], height: parts[3] };
            }
        }
        if (w && h) return { format: "svg", svg: true, width: w, height: h };
        if (w && vb) return { format: "svg", svg: true, width: w, height: (w * vb.height) / vb.width };
        if (h && vb) return { format: "svg", svg: true, width: (h * vb.width) / vb.height, height: h };
        if (vb) return { format: "svg", svg: true, width: vb.width, height: vb.height };
        return { format: "svg", svg: true, width: null, height: null };
    }

    async function readImageDimensions(blob, mime = "") {
        try {
            const head = await readSlice(blob, 0, 32);
            if (!head || head.length < 2) return null;
            const view = new DataView(head.buffer, head.byteOffset, head.byteLength);

            const png = readPngDimensionsFromView(head, view);
            if (png) return png;

            if (head[0] === 0xFF && head[1] === 0xD8) {
                return await readJpegDimensions(blob);
            }

            const webp = readWebpDimensions(head, view);
            if (webp) return webp;

            if (head.length >= 10 &&
                head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x38 &&
                (head[4] === 0x37 || head[4] === 0x39) && head[5] === 0x61) {
                return { format: "gif", width: view.getUint16(6, true), height: view.getUint16(8, true) };
            }

            if (head.length >= 22 && head[0] === 0x42 && head[1] === 0x4D) {
                const dibSize = view.getUint32(14, true);
                if (dibSize === 12) {
                    return { format: "bmp", width: view.getUint16(18, true), height: view.getUint16(20, true) };
                }
                if (dibSize >= 40 && head.length >= 26) {
                    return {
                        format: "bmp",
                        width: Math.abs(view.getInt32(18, true)),
                        height: Math.abs(view.getInt32(22, true)),
                    };
                }
            }

            if (head.length >= 12 && view.getUint32(4, false) === 0x66747970) {
                return await readIsoBmffDimensions(blob);
            }

            if (head.length >= 6 && view.getUint16(0, true) === 0 &&
                (view.getUint16(2, true) === 1 || view.getUint16(2, true) === 2)) {
                return await readIcoDimensions(blob, view.getUint16(4, true));
            }

            return await readSvgDimensions(blob, mime);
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
        const header = await readImageDimensions(blob, mime);
        if (!header) {
            throw new Error("Could not verify image dimensions before decode");
        }
        if (header.width !== null && header.height !== null) {
            assertPixelBudget(header.width, header.height);
        }
        const isPng = header.format === "png";
        if (!header.svg && typeof createImageBitmap === "function") {
            let bitmap;
            try {
                bitmap = await createImageBitmap(blob);
                assertPixelBudget(bitmap.width, bitmap.height);
                if (mime === "image/png" && isPng) return blob;
                return await runtime.clipboard.canvasToPng(bitmap, bitmap.width, bitmap.height);
            } catch (error) {
                if (error?.baimBudget) throw error;
                if (mime === "image/png" && isPng) return blob;
                console.warn("[BAIM clipboard] createImageBitmap failed, trying object URL decode", error);
            } finally {
                bitmap?.close?.();
            }
        }
        if (mime === "image/png" && isPng) return blob;

        const objectUrl = URL.createObjectURL(blob);
        try {
            const img = await new Promise((resolve, reject) => {
                const el = new Image();
                el.onload = () => resolve(el);
                el.onerror = () => reject(new Error("Failed to decode fetched image"));
                el.src = objectUrl;
            });
            assertPixelBudget(img.naturalWidth, img.naturalHeight);
            if (mime === "image/png" && isPng) return blob;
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
                    if (timer !== null) {
                        clearTimeout(timer);
                        timer = null;
                    }
                    offscreenVid.onloadedmetadata = null;
                    offscreenVid.onloadeddata = null;
                    offscreenVid.onseeked = null;
                    offscreenVid.onerror = null;
                    fn(arg);
                };
                // Keep the cleanup deadline independent of runtime.lifecycle timers so
                // content reinit/deinit cannot cancel the timeout and strand offscreenVid.
                timer = setTimeout(() => {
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
            if (timer !== null) {
                clearTimeout(timer);
                timer = null;
            }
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
                if (timer !== null) {
                    clearTimeout(timer);
                    timer = null;
                }
                fn(arg);
            };
            timer = setTimeout(() => {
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
            if (pngDims) {
                assertPixelBudget(pngDims.width, pngDims.height);
                return blob;
            }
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
        readImageDimensions,
        canvasToPng,
        imgToPngBlob,
        vidToPngBlob,
        captureFrameToPng,
        copyImg,
        copyToClipboard,
        copyUrls,
    });
})();
