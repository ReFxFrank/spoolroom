/**
 * Pure frame math for the camera scanner: which part of the video to decode, how hard to try,
 * and which repeat reads to drop. No DOM access, so it is unit-tested directly.
 */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 1D region of interest, as fractions of the visible view (research: ~80% width x 40% height). */
export const BAND_WIDTH_FRACTION = 0.8;
export const BAND_HEIGHT_FRACTION = 0.4;
/** Caps the band height at this multiple of its width, so a tall phone screen gets a band, not a box. */
export const BAND_MAX_ASPECT = 0.6;

const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);

/**
 * The part of a videoW x videoH frame that is actually on screen when it is drawn with
 * object-fit: cover into a viewW x viewH box. Returned in video pixels.
 */
export function visibleRegion(videoW: number, videoH: number, viewW: number, viewH: number): Rect {
  if (videoW <= 0 || videoH <= 0) return { x: 0, y: 0, width: 0, height: 0 };
  if (viewW <= 0 || viewH <= 0) return { x: 0, y: 0, width: videoW, height: videoH };
  const videoAspect = videoW / videoH;
  const viewAspect = viewW / viewH;
  if (videoAspect > viewAspect) {
    // Video is wider than the view: left and right are cropped.
    const width = videoH * viewAspect;
    return { x: (videoW - width) / 2, y: 0, width, height: videoH };
  }
  const height = videoW / viewAspect;
  return { x: 0, y: (videoH - height) / 2, width: videoW, height };
}

/**
 * The centered 1D band inside a region. Scale-invariant, so applying it to the view box gives the
 * on-screen guide and applying it to visibleRegion() gives the matching pixels to decode.
 */
export function centerBand(region: Rect): Rect {
  const width = region.width * BAND_WIDTH_FRACTION;
  const height = Math.min(region.height * BAND_HEIGHT_FRACTION, width * BAND_MAX_ASPECT);
  return {
    x: region.x + (region.width - width) / 2,
    y: region.y + (region.height - height) / 2,
    width,
    height,
  };
}

/** Integer, even-sized, clamped crop rectangle for drawImage / getImageData. */
export function toPixelRect(r: Rect, videoW: number, videoH: number): Rect {
  const x = Math.max(0, Math.floor(r.x));
  const y = Math.max(0, Math.floor(r.y));
  const width = even(Math.min(videoW - x, Math.round(r.width)));
  const height = even(Math.min(videoH - y, Math.round(r.height)));
  return { x, y, width, height };
}

export type RoiMode = "band" | "full";

/** Crop for one frame: the center band for 1D, the whole visible view for QR / Data Matrix. */
export function computeRoi(mode: RoiMode, videoW: number, videoH: number, viewW: number, viewH: number): Rect {
  const visible = visibleRegion(videoW, videoH, viewW, viewH);
  return toPixelRect(mode === "band" ? centerBand(visible) : visible, videoW, videoH);
}

/**
 * Output size for a crop: full-view crops are scaled so the long side is at most maxLongSide
 * (zxing would downscale anyway; copying fewer pixels is the cheaper half). Band crops for 1D keep
 * native resolution because thin bars are what limits EAN-13 reads.
 */
export function decodeSize(roi: Rect, maxLongSide: number): { width: number; height: number } {
  const long = Math.max(roi.width, roi.height);
  if (long <= maxLongSide || long === 0) return { width: roi.width, height: roi.height };
  const s = maxLongSide / long;
  return { width: even(roi.width * s), height: even(roi.height * s) };
}

// ---------------------------------------------------------------------------
// Frame planner
// ---------------------------------------------------------------------------

export type Effort = "full" | "cheap";
export type DecoderKind = "zxing" | "native";

export interface FramePlan {
  index: number;
  roi: RoiMode;
  effort: Effort;
  decoder: DecoderKind;
}

export interface FramePlannerOptions {
  /** Formats include 1D codes (band crops). */
  linear: boolean;
  /** Formats include 2D codes (full-view crops on some frames). */
  matrix: boolean;
  /** Native BarcodeDetector with ean_13 support is available. */
  native?: boolean;
  /** Decode time above which full-effort frames alternate with cheap ones. */
  budgetMs?: number;
  /** When scanning both 1D and 2D, every Nth frame decodes the full view. */
  fullViewEvery?: number;
  /** With a native detector, every Nth frame still goes through zxing as a backup. */
  zxingEvery?: number;
}

export interface FramePlanner {
  next(): FramePlan;
  /** Feed back how long a frame took to decode. */
  report(plan: FramePlan, decodeMs: number): void;
  /** Smoothed decode time of full-effort zxing frames, or null before the first one. */
  readonly averageFullMs: number | null;
}

/** Default frame budget: above this, alternate cheap and full-effort frames (research 2). */
export const DEFAULT_FRAME_BUDGET_MS = 120;

export function createFramePlanner(opts: FramePlannerOptions): FramePlanner {
  const budget = opts.budgetMs ?? DEFAULT_FRAME_BUDGET_MS;
  const fullEvery = Math.max(2, opts.fullViewEvery ?? 3);
  const zxingEvery = Math.max(2, opts.zxingEvery ?? 4);
  let index = 0;
  let ema: number | null = null;
  let cheapToggle = false;

  return {
    next() {
      const i = index++;
      let roi: RoiMode;
      if (!opts.linear) roi = "full";
      else if (!opts.matrix) roi = "band";
      else roi = i % fullEvery === fullEvery - 1 ? "full" : "band";

      const decoder: DecoderKind = opts.native && i % zxingEvery !== zxingEvery - 1 ? "native" : "zxing";

      let effort: Effort = "full";
      if (decoder === "zxing" && ema !== null && ema > budget) {
        cheapToggle = !cheapToggle;
        effort = cheapToggle ? "cheap" : "full";
      }
      return { index: i, roi, effort, decoder };
    },
    report(plan, decodeMs) {
      if (plan.decoder !== "zxing" || plan.effort !== "full" || !Number.isFinite(decodeMs)) return;
      ema = ema === null ? decodeMs : ema * 0.7 + decodeMs * 0.3;
    },
    get averageFullMs() {
      return ema;
    },
  };
}

// ---------------------------------------------------------------------------
// Repeat suppression
// ---------------------------------------------------------------------------

export const DEFAULT_DEBOUNCE_MS = 1500;

export interface Debouncer {
  /** True if this text should be reported now. Every sighting refreshes the window. */
  accept(text: string, now: number): boolean;
  /**
   * Counts `text` as seen at `now` without reporting it. Called when decoding resumes after a
   * pause (a result sheet was open): the code that opened the sheet is probably still in view,
   * and it has to leave the frame for windowMs before it counts again.
   */
  touch(text: string, now: number): void;
  reset(): void;
}

/**
 * Reports a given text at most once while it keeps being seen: a code is reported again only
 * after it has been out of sight for windowMs. A box held under the camera counts once; moving
 * away and scanning it again (receiving session: "scan again adds 1") counts again.
 */
export function createDebouncer(windowMs = DEFAULT_DEBOUNCE_MS): Debouncer {
  const lastSeen = new Map<string, number>();
  return {
    accept(text, now) {
      const prev = lastSeen.get(text);
      lastSeen.set(text, now);
      // Keep the map small: forget codes not seen for a while.
      if (lastSeen.size > 32) {
        for (const [k, t] of lastSeen) if (now - t > windowMs) lastSeen.delete(k);
      }
      return prev === undefined || now - prev > windowMs;
    },
    touch(text, now) {
      lastSeen.set(text, now);
    },
    reset() {
      lastSeen.clear();
    },
  };
}
