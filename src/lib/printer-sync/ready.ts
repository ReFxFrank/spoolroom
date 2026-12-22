/**
 * When a running print will be ready (pure). Printers count down in whole minutes and say so only
 * now and then, so the clock time worked out from it wobbles by a minute. More than a quarter of an
 * hour ahead it is rounded to five minutes: the time on the screen stays put, and the slicer's
 * estimate isn't better than that anyway.
 */
export function readyAt(remainingMin: number | null | undefined, now: number): number | null {
  if (typeof remainingMin !== "number" || !Number.isFinite(remainingMin) || remainingMin <= 0) return null;
  const step = (remainingMin > 15 ? 5 : 1) * 60_000;
  return Math.round((now + remainingMin * 60_000) / step) * step;
}
