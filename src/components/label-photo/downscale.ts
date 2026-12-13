/**
 * Client-side downscale of a label photo before it is uploaded (Phase 4). Pure module, no
 * directive: the size math is plain functions (unit tested) and the browser work (decode, canvas,
 * JPEG encode) is injected, so tests never need a DOM.
 *
 * - EXIF orientation is applied: createImageBitmap(file, { imageOrientation: "from-image" }), with
 *   an <img> fallback (browsers apply EXIF orientation to images by default).
 * - Long edge at most LABEL_PHOTO_MAX_EDGE_PX (1568 px), JPEG at LABEL_PHOTO_JPEG_QUALITY (0.85).
 * - The upload goes to POST /api/label-photo (a route handler, not a Server Action, so Next's 1 MB
 *   action body limit doesn't apply). A 1568 px JPEG at 0.85 is normally 200-900 KB and is sent as
 *   is. Only an unusually large one is stepped down, quality (0.75, 0.65) then size (1280,
 *   1024 px), until it is under LABEL_UPLOAD_TARGET_BYTES; if nothing gets under it, the smallest
 *   result up to the server's 4 MB limit is still sent.
 *
 * The photo never leaves the browser except as this one upload; nothing is stored.
 */
import { LABEL_PHOTO_JPEG_QUALITY, LABEL_PHOTO_MAX_BYTES, LABEL_PHOTO_MAX_EDGE_PX } from "@/lib/label-photo/types";

/** Comfortably under the server's 4 MB limit (LABEL_PHOTO_MAX_BYTES), so small print stays sharp. */
export const LABEL_UPLOAD_TARGET_BYTES = 3.5 * 1024 * 1024;

export interface PixelSize {
  width: number;
  height: number;
}

export interface EncodeAttempt {
  maxEdge: number;
  quality: number;
}

/** The encodes tried in order until one fits LABEL_UPLOAD_TARGET_BYTES. */
export const ENCODE_ATTEMPTS: readonly EncodeAttempt[] = [
  { maxEdge: LABEL_PHOTO_MAX_EDGE_PX, quality: LABEL_PHOTO_JPEG_QUALITY },
  { maxEdge: LABEL_PHOTO_MAX_EDGE_PX, quality: 0.75 },
  { maxEdge: LABEL_PHOTO_MAX_EDGE_PX, quality: 0.65 },
  { maxEdge: 1280, quality: 0.75 },
  { maxEdge: 1280, quality: 0.65 },
  { maxEdge: 1024, quality: 0.65 },
];

/** Scales width x height so the long edge is at most maxEdge (never upscales). Whole pixels, at least 1. */
export function fitWithin(width: number, height: number, maxEdge: number = LABEL_PHOTO_MAX_EDGE_PX): PixelSize {
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return { width: 0, height: 0 };
  }
  const long = Math.max(width, height);
  const scale = long > maxEdge ? maxEdge / long : 1;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/** A decoded photo, already upright (EXIF orientation applied). */
export interface DecodedImage {
  width: number;
  height: number;
  source: CanvasImageSource;
  /** Frees the bitmap / object URL. */
  close?: () => void;
}

export interface DownscaleDeps {
  decode(file: Blob): Promise<DecodedImage>;
  encode(image: DecodedImage, size: PixelSize, quality: number): Promise<Blob>;
}

export type DownscaleResult =
  | { ok: true; blob: Blob; width: number; height: number; quality: number }
  | {
      ok: false;
      /** decode: the browser can't open the file (e.g. not an image); too_large: still over 4 MB. */
      reason: "decode" | "too_large";
    };

/**
 * Downscales `file` to an upright JPEG for the label read. Tries ENCODE_ATTEMPTS in order and
 * returns the first under `targetBytes`, else the smallest one if it is within the server's limit.
 */
export async function downscaleLabelPhoto(
  file: Blob,
  deps: DownscaleDeps = browserDownscaleDeps,
  targetBytes: number = LABEL_UPLOAD_TARGET_BYTES,
): Promise<DownscaleResult> {
  let image: DecodedImage;
  try {
    image = await deps.decode(file);
  } catch {
    return { ok: false, reason: "decode" };
  }
  try {
    if (!(image.width > 0) || !(image.height > 0)) return { ok: false, reason: "decode" };
    let best: { blob: Blob; size: PixelSize; quality: number } | null = null;
    const tried = new Set<string>();
    for (const attempt of ENCODE_ATTEMPTS) {
      const size = fitWithin(image.width, image.height, attempt.maxEdge);
      // A small photo gives the same size for every edge step: only the quality steps matter.
      const key = `${size.width}x${size.height}@${attempt.quality}`;
      if (tried.has(key)) continue;
      tried.add(key);
      let blob: Blob;
      try {
        blob = await deps.encode(image, size, attempt.quality);
      } catch {
        return { ok: false, reason: "decode" };
      }
      if (!best || blob.size < best.blob.size) best = { blob, size, quality: attempt.quality };
      if (blob.size > 0 && blob.size <= targetBytes) {
        return { ok: true, blob, width: size.width, height: size.height, quality: attempt.quality };
      }
    }
    if (best && best.blob.size > 0 && best.blob.size <= LABEL_PHOTO_MAX_BYTES) {
      return { ok: true, blob: best.blob, width: best.size.width, height: best.size.height, quality: best.quality };
    }
    return { ok: false, reason: best && best.blob.size > 0 ? "too_large" : "decode" };
  } finally {
    image.close?.();
  }
}

// ---------------------------------------------------------------------------
// Browser implementation (not unit tested: needs a real canvas)
// ---------------------------------------------------------------------------

async function decodeInBrowser(file: Blob): Promise<DecodedImage> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { width: bitmap.width, height: bitmap.height, source: bitmap, close: () => bitmap.close() };
    } catch {
      // Older Safari rejects some options or formats: fall back to an <img>.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return { width: img.naturalWidth, height: img.naturalHeight, source: img, close: () => URL.revokeObjectURL(url) };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

async function encodeInBrowser(image: DecodedImage, size: PixelSize, quality: number): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No 2D canvas");
    // JPEG has no alpha: paint white first so a transparent PNG doesn't turn black.
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image.source, 0, 0, size.width, size.height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("JPEG encode failed"))), "image/jpeg", quality);
    });
  } finally {
    // iOS keeps canvas memory until the element is collected; release it now.
    canvas.width = 0;
    canvas.height = 0;
  }
}

export const browserDownscaleDeps: DownscaleDeps = { decode: decodeInBrowser, encode: encodeInBrowser };
