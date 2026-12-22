/**
 * The band of filament a print, a model or a project took (pure, client-safe): which parts it has,
 * how long each is and which ones need an edge to be seen on the page.
 */
import { cleanHexes } from "@/components/swatch";

export interface BandPart {
  key: string;
  /** The filament's colors; none when nobody knows them (then the part is hatched). */
  hexes: readonly string[];
  grams: number;
  /** What it is, in words. The band itself is decorative: the same words stand next to it. */
  label: string;
  /** Other filaments, counted together and not named one by one. */
  rest?: boolean;
}

/** What a list of colors next to a band needs. */
export interface BandColor {
  key: string;
  name: string;
  hex: string | readonly string[] | null;
  /** Null = not known yet. */
  grams: number | null;
}

const round1 = (g: number) => Math.round(g * 10) / 10;

/** The same filament from two slots is one color, in the order they first come up. */
export function mergeColors(colors: readonly BandColor[]): BandColor[] {
  const out = new Map<string, BandColor>();
  for (const c of colors) {
    const id = `${c.name}|${cleanHexes(c.hex).join("/")}`;
    const had = out.get(id);
    if (!had) out.set(id, { ...c });
    else if (c.grams !== null) had.grams = round1((had.grams ?? 0) + c.grams);
  }
  return [...out.values()];
}

/** Colors as parts of a band, most grams first; `totalG` adds what the colors don't account for. */
export function bandParts(colors: readonly BandColor[], totalG?: number): BandPart[] {
  const parts: BandPart[] = colors
    .filter((c) => c.grams !== null && c.grams > 0)
    .map((c) => ({ key: c.key, hexes: cleanHexes(c.hex), grams: c.grams!, label: c.name }))
    .sort((a, b) => b.grams - a.grams);
  const rest = totalG === undefined ? 0 : round1(totalG - parts.reduce((s, p) => s + p.grams, 0));
  if (rest >= 1) parts.push({ key: "rest", hexes: [], grams: rest, label: "Other filament", rest: true });
  return parts;
}

/** How long a band is, in percent of the longest one in its list (never so short that it can't be seen). */
export function bandLength(grams: number, longestG: number | undefined): number {
  if (longestG === undefined || !(longestG > 0)) return 100;
  return Math.min(100, Math.max(2, Math.round((grams / longestG) * 1000) / 10));
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Which page a part would get lost on: a pale one on the light page, a dark one on the dark page. */
export function bandEdge(hexes: readonly string[]): "light" | "dark" | null {
  const all = hexes.map(luminance);
  if (all.some((l) => l > 0.45)) return "light";
  return all.some((l) => l < 0.05) ? "dark" : null;
}
