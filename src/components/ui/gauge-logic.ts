/** Pure helpers for RemainingGauge. */

export type GaugeTone = "ok" | "low" | "critical";

/** Low under 25 % (the number turns bold), critical under 10 % (it turns orange-red). */
export function gaugeTone(percent: number): GaugeTone {
  if (percent < 10) return "critical";
  if (percent < 25) return "low";
  return "ok";
}
