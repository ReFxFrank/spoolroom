/**
 * The app's motion in numbers, the same as the --dur-* and --ease-out tokens in globals.css.
 * CSS does nearly everything; these are for what JS draws itself (the 3D spools, a pulled sheet).
 */

/** Milliseconds: a press, something small, a layout or a sheet, the big number and the 3D. */
export const DURATION = { press: 120, small: 240, layout: 420, hero: 700 } as const;

const X1 = 0.2;
const Y1 = 0.8;
const X2 = 0.2;
const Y2 = 1;

/** One axis of a cubic Bézier from 0 to 1 with control points a and b. */
function bezier(a: number, b: number, t: number): number {
  const u = 1 - t;
  return 3 * u * u * t * a + 3 * u * t * t * b + t * t * t;
}

/** cubic-bezier(.2, .8, .2, 1): quick to start, soft to land. `progress` and the answer run 0 to 1. */
export function easeOut(progress: number): number {
  if (progress <= 0) return 0;
  if (progress >= 1) return 1;
  // x(t) only ever grows, so halving the interval finds t for this x.
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (bezier(X1, X2, mid) < progress) lo = mid;
    else hi = mid;
  }
  return bezier(Y1, Y2, (lo + hi) / 2);
}

/** True when the person asked their device for less motion (false on the server). */
export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
