/** Scales and looks of the Stats charts (pure). */
import { normalizeHex } from "@/components/swatch";

/** Every n-th month gets a label so they never collide on a phone (~6 labels max). */
export function labelStep(n: number): number {
  if (n <= 7) return 1;
  if (n <= 13) return 2;
  return Math.ceil(n / 6);
}

/** Column heights in percent of `max` (a value above 0 is at least a 2% sliver so it stays visible). */
export function columnPercent(value: number, max: number): number {
  if (!(max > 0) || !(value > 0)) return 0;
  return Math.max(2, Math.round((value / max) * 1000) / 10);
}

/** Two or three round steps that reach over `max`: 1,480 gives 500, 1,000 and 1,500. */
export function gridlines(max: number): number[] {
  if (!(max > 0)) return [];
  const size = 10 ** Math.floor(Math.log10(max / 3));
  const step = [1, 1.5, 2, 2.5, 5, 10].map((n) => n * size).find((n) => n * 3 >= max * 0.9999) ?? 10 * size;
  return Array.from({ length: Math.ceil(max / step - 1e-6) }, (_, i) => Math.round(step * (i + 1) * 100) / 100);
}

/** Filament that would melt into a light or a dark page and needs an edge there. */
export function tone(hexes: readonly string[]): "light" | "dark" | null {
  const lums = hexes.flatMap((h) => {
    const hex = normalizeHex(h);
    return hex ? [luminance(hex)] : [];
  });
  if (lums.length === 0) return null;
  if (Math.max(...lums) > 0.55) return "light";
  return Math.min(...lums) < 0.035 ? "dark" : null;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
