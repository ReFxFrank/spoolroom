/**
 * What the camera shows on a read: where the four corners go, how far the bars reach, and how the
 * digits are written. Pure (no DOM), so it is unit tested directly (lock.test.ts).
 */
import type { ScanCorners, ScanHit, ScanPoint } from "@/lib/scanner/formats";
import { visibleRegion, type Rect } from "@/lib/scanner/frame";

/** A rectangle by its middle, turned by `deg` (between -45 and 45). Pixels of the view. */
export interface Frame {
  cx: number;
  cy: number;
  w: number;
  h: number;
  deg: number;
}

interface Size {
  w: number;
  h: number;
}

/** Space between a code and the corners around it, and between the frame and the screen's edge. */
const AIR = 11;
const EDGE = 10;

/**
 * The frame before a read. Centered like the band that is decoded most often (centerBand), a little
 * wider than high, so it also suits a QR label.
 */
export function guideFrame(view: Size): Frame {
  const h = Math.min(view.h * 0.5, view.w * 0.81);
  return { cx: view.w / 2, cy: view.h / 2, w: Math.min(view.w * 0.825, h * 1.25), h, deg: 0 };
}

/** The same frame closed a little: a code that was typed or came from a USB scanner has no place in the picture. */
export function closedFrame(guide: Frame): Frame {
  return { ...guide, w: guide.w * 0.9, h: guide.h * 0.9 };
}

/** Points of the decoded picture (a crop of the video, scaled) to points on the screen, where the video covers the view. */
export function pointsInView(points: ScanCorners, crop: Rect, decoded: { width: number; height: number }, video: Size, view: Size): ScanCorners {
  const seen = visibleRegion(video.w, video.h, view.w, view.h);
  const at = (p: ScanPoint): ScanPoint => ({
    x: ((crop.x + (p.x * crop.width) / decoded.width - seen.x) * view.w) / seen.width,
    y: ((crop.y + (p.y * crop.height) / decoded.height - seen.y) * view.h) / seen.height,
  });
  return [at(points[0]), at(points[1]), at(points[2]), at(points[3])];
}

const between = (a: ScanPoint, b: ScanPoint): ScanPoint => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const length = (a: ScanPoint, b: ScanPoint) => Math.hypot(b.x - a.x, b.y - a.y);

/** The frame around a code: its outline with some air, turned as it is, and never off the screen. */
export function frameAround(points: ScanCorners, view: Size): Frame | null {
  const [a, b, c, d] = points;
  let w = (length(a, b) + length(d, c)) / 2;
  let h = (length(a, d) + length(b, c)) / 2;
  if (!(w > 0) || !Number.isFinite(w + h)) return null;
  const left = between(a, d);
  const right = between(b, c);
  let deg = (Math.atan2(right.y - left.y, right.x - left.x) * 180) / Math.PI;
  // A quarter turn gives the same rectangle with its sides swapped: the corners take the short way.
  while (deg > 45) {
    deg -= 90;
    [w, h] = [h, w];
  }
  while (deg < -45) {
    deg += 90;
    [w, h] = [h, w];
  }
  const middle = between(between(a, c), between(b, d));
  w = Math.min(w + 2 * AIR, view.w - 2 * EDGE);
  h = Math.min(h + 2 * AIR, view.h - 2 * EDGE);
  const inside = (at: number, half: number, size: number) => Math.min(size - EDGE - half, Math.max(EDGE + half, at));
  return { cx: inside(middle.x, w / 2, view.w), cy: inside(middle.y, h / 2, view.h), w, h, deg };
}

/** Its corners, clockwise from the top left. `inset` moves them towards the middle. */
export function cornersOf(f: Frame, inset = 0): ScanPoint[] {
  const turn = (f.deg * Math.PI) / 180;
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  const x = f.w / 2 - inset;
  const y = f.h / 2 - inset;
  return [
    [-x, -y],
    [x, -y],
    [x, y],
    [-x, y],
  ].map(([px, py]) => ({ x: f.cx + px * cos - py * sin, y: f.cy + px * sin + py * cos }));
}

/** Everything around the frame, as a path with a hole (fill-rule evenodd). */
export function aroundPath(f: Frame, view: Size): string {
  const hole = cornersOf(f, AIR - 3).map((p) => `${p.x.toFixed(1)} ${p.y.toFixed(1)}`);
  return `M0 0H${view.w}V${view.h}H0ZM${hole.join("L")}Z`;
}

/** Where the digits stand: always in the same place, unless the code is there. */
export function digitsTop(guide: Frame, code: Frame, view: Size): number {
  const row = guide.cy + guide.h / 2 + 28;
  const end = Math.max(...cornersOf(code).map((p) => p.y)) + 20;
  return end > row && end < view.h - 200 ? end : row;
}

/* ------------------------------------------------------------ bar height */

type Picture = { width: number; height: number; data: ArrayLike<number> };

const SAMPLES = 96;
/** How alike two lines through the code have to be to both cross the bars. */
const ALIKE = 0.6;
/** Bar height over width when it can't be measured: a usual box label. */
const USUAL = 0.42;

/** Brightness along a line, as deviations of length 1. Null: off the picture, or no bars. */
function lineAcross(image: Picture, from: ScanPoint, to: ScanPoint): number[] | null {
  const line: number[] = [];
  for (let i = 0; i < SAMPLES; i++) {
    const k = (i + 0.5) / SAMPLES;
    const x = Math.round(from.x + (to.x - from.x) * k);
    const y = Math.round(from.y + (to.y - from.y) * k);
    if (x < 0 || y < 0 || x >= image.width || y >= image.height) return null;
    line.push(image.data[(y * image.width + x) * 4 + 1]);
  }
  const mean = line.reduce((sum, v) => sum + v, 0) / SAMPLES;
  const spread = Math.sqrt(line.reduce((sum, v) => sum + (v - mean) ** 2, 0));
  return spread < 40 ? null : line.map((v) => (v - mean) / spread);
}

/**
 * A 1D decoder reports the one line it read, so its outline is flat. This follows the bars up and
 * down from that line as long as the picture stays the same, and gives the outline of all of them.
 */
export function wholeCode(points: ScanCorners, image: Picture): ScanCorners {
  const left = between(points[0], points[3]);
  const right = between(points[1], points[2]);
  const width = length(left, right);
  if (!(width > 0) || (length(points[0], points[3]) + length(points[1], points[2])) / 2 > width * 0.15) return points;
  const down = { x: -(right.y - left.y) / width, y: (right.x - left.x) / width };
  const off = (p: ScanPoint, by: number) => ({ x: p.x + down.x * by, y: p.y + down.y * by });
  const step = Math.max(1, width / 160);
  const reach = (way: 1 | -1): number => {
    let last = lineAcross(image, left, right);
    let good = 0;
    let missed = 0;
    for (let at = step; last && at < width && missed < 4; at += step) {
      const line = lineAcross(image, off(left, at * way), off(right, at * way));
      const alike = line ? line.reduce((sum, v, i) => sum + v * last![i], 0) : 0;
      if (line && alike >= ALIKE) {
        good = at;
        missed = 0;
        last = line;
      } else missed++;
    }
    return good;
  };
  let up = reach(-1);
  let below = reach(1);
  if (up + below < width * 0.12) up = below = (width * USUAL) / 2;
  return [off(left, -up), off(right, -up), off(right, below), off(left, below)];
}

/* ---------------------------------------------------------------- digits */

/**
 * A read as it is printed under the bars, in groups: "2 012345 678903". A spool label shows its
 * spool code. Null for what is too long to stand there (a web address, a data matrix).
 */
export function codeGroups(hit: Pick<ScanHit, "text">): string[] | null {
  const text = hit.text.trim();
  if (/^0\d{12}$/.test(text)) return [text.slice(1, 2), text.slice(2, 7), text.slice(7, 12), text.slice(12)]; // UPC-A reads as an EAN-13 with a 0 in front
  if (/^\d{13}$/.test(text)) return [text.slice(0, 1), text.slice(1, 7), text.slice(7)];
  if (/^\d{12}$/.test(text)) return [text.slice(0, 1), text.slice(1, 6), text.slice(6, 11), text.slice(11)];
  if (/^\d{8}$/.test(text)) return [text.slice(0, 4), text.slice(4)];
  const label = /^https?:\/\/[^/\s]+\/s\/(S-\d+)$/i.exec(text);
  if (label) return [label[1].toUpperCase()];
  return text.length > 0 && text.length <= 14 && !/\s/.test(text) ? [text] : null;
}
