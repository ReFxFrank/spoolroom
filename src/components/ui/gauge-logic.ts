/** Pure helpers for RemainingGauge. */

export type GaugeTone = "ok" | "low" | "critical";

/** Neutral above 25 %, amber under 25 %, red under 10 %. Never the filament color. */
export function gaugeTone(percent: number): GaugeTone {
  if (percent < 10) return "critical";
  if (percent < 25) return "low";
  return "ok";
}
