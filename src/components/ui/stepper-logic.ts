/** Pure helpers for QuantityStepper. */

export function clampInt(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, Math.round(n)));
}

/** Whole non-negative number typed by the user, or null ("", "1.5", "abc", "-2"). */
export function parseQuantity(raw: string): number | null {
  const s = raw.trim();
  if (!/^\d{1,6}$/.test(s)) return null;
  return Number.parseInt(s, 10);
}
