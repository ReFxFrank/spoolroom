/**
 * A spool's story as a step line (pure): grams over time from its usage events. Everything is a
 * share of the plot (0 to 1), so the server can draw it without knowing how wide the page is.
 */
import { walkUsage } from "@/lib/stats/usage-walk";

export interface UseEvent {
  spoolId: number;
  kind: string;
  occurredAt: Date;
  gramsDelta: number | null;
  remainingG: number | null;
}

/** From `x` on, the spool held `grams`. `y` is measured from the top, as SVG and CSS do. */
export interface UseStep {
  at: number;
  grams: number;
  x: number;
  y: number;
}

export interface SpoolStory {
  steps: UseStep[];
  from: number;
  to: number;
  /** The top of the scale. */
  maxG: number;
  /** Counted like Stats: corrections taken back. */
  usedG: number;
  /** Since when: opened, or the first use when that is earlier or opening isn't known. */
  usedSince: number;
}

/** Null when nothing was used yet: a flat line says nothing. `events` in any order. */
export function spoolStory(
  events: readonly UseEvent[],
  spool: { productId: number; initialNetG: number; openedAt: Date | null; ended: boolean },
  now: number,
): SpoolStory | null {
  const sorted = [...events].reverse().sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  const known = sorted.filter((e): e is UseEvent & { remainingG: number } => e.remainingG !== null);
  const used = walkUsage(sorted.map((e) => ({ ...e, productId: spool.productId })));
  if (known.length < 2 || used.length === 0) return null;
  const from = known[0].occurredAt.getTime();
  const last = known[known.length - 1].occurredAt.getTime();
  // An empty spool's story ends when it ran out, not today.
  const to = spool.ended ? last : Math.max(last, now);
  if (to <= from) return null;
  const maxG = Math.max(spool.initialNetG, ...known.map((e) => e.remainingG));
  if (!(maxG > 0)) return null;
  const firstUse = Math.min(...used.map((u) => u.at));
  return {
    steps: known.map((e) => ({
      at: e.occurredAt.getTime(),
      grams: e.remainingG,
      x: (e.occurredAt.getTime() - from) / (to - from),
      y: 1 - Math.max(0, e.remainingG) / maxG,
    })),
    from,
    to,
    maxG,
    usedG: used.reduce((sum, u) => sum + u.grams, 0),
    usedSince: spool.openedAt && spool.openedAt.getTime() <= firstUse ? spool.openedAt.getTime() : firstUse,
  };
}

/** The corners of the step line, left to right, up to the right edge. */
export function stepCorners(steps: readonly Pick<UseStep, "x" | "y">[]): [x: number, y: number][] {
  const out: [number, number][] = [];
  steps.forEach((s, i) => {
    if (i > 0) out.push([s.x, steps[i - 1].y]);
    out.push([s.x, s.y]);
  });
  if (steps.length > 0) out.push([1, steps[steps.length - 1].y]);
  return out;
}

const share = (n: number) => Math.round(n * 1e4) / 100;

/** The line for an SVG with viewBox "0 0 100 100". */
export function linePath(corners: readonly [number, number][]): string {
  return corners.map(([x, y], i) => `${i ? "L" : "M"}${share(x)} ${share(y)}`).join("");
}

/** The area under it for `clip-path`. */
export function areaClip(corners: readonly [number, number][]): string {
  const points = [[0, 1], ...corners, [1, 1]].map(([x, y]) => `${share(x)}% ${share(y)}%`);
  return `polygon(${points.join(", ")})`;
}

/** What the spool held at a place on the plot: the last step that had begun by then. */
export function stepAt<T extends Pick<UseStep, "x">>(steps: readonly T[], x: number): T | null {
  let found: T | null = steps[0] ?? null;
  for (const s of steps) {
    if (s.x > x) break;
    found = s;
  }
  return found;
}

/**
 * The filament as a fill: one hex plain; several as hard-edged diagonal fields in the product's
 * order (upright ones would read as "first this color, then that one"); none hatched.
 */
export function filamentFill(hexes: readonly string[]): string {
  if (hexes.length === 1) return hexes[0];
  if (hexes.length === 0) return "repeating-linear-gradient(45deg, var(--swatch-unknown-a) 0 3px, var(--swatch-unknown-b) 3px 6px)";
  const part = 100 / hexes.length;
  return `linear-gradient(120deg, ${hexes.map((h, i) => `${h} ${Math.round(i * part)}% ${Math.round((i + 1) * part)}%`).join(", ")})`;
}
