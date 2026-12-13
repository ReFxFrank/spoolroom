/**
 * Pure interval arithmetic for print hours (client-safe, no I/O).
 *
 * A printer's print time is the union of its recorded print jobs (start .. end). Hours "while
 * installed" or "since the job was last done" are that union clipped to a window.
 */

export type Interval = readonly [start: number, end: number];

export const MS_PER_HOUR = 3_600_000;

/** Sorted, non-overlapping intervals (overlaps and touching intervals merged; empty ones dropped). */
export function mergeIntervals(intervals: readonly Interval[]): Interval[] {
  const sorted = intervals.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a).sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const [a, b] of sorted) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** Milliseconds of `merged` (from mergeIntervals) inside [from, to). */
export function overlapMs(merged: readonly Interval[], from: number, to: number): number {
  if (!(to > from)) return 0;
  let total = 0;
  for (const [a, b] of merged) {
    if (b <= from) continue;
    if (a >= to) break;
    total += Math.min(b, to) - Math.max(a, from);
  }
  return total;
}

/** Hours of `merged` inside the union of `windows` (overlapping windows count once). */
export function hoursInWindows(merged: readonly Interval[], windows: readonly Interval[]): number {
  let ms = 0;
  for (const w of mergeIntervals(windows)) ms += overlapMs(merged, w[0], w[1]);
  return ms / MS_PER_HOUR;
}

/** Hours with one decimal ("12.5 h"); whole hours from 100 h up. */
export function formatHours(h: number): string {
  if (!Number.isFinite(h) || h <= 0) return "0 h";
  if (h >= 100) return `${Math.round(h).toLocaleString("en-US")} h`;
  const r = Math.round(h * 10) / 10;
  return `${r === Math.trunc(r) ? r.toFixed(0) : r.toFixed(1)} h`;
}
