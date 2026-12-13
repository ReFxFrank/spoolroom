/**
 * Coarse color families for inventory filters ("show me the greens"). Pure (client-safe).
 * Classification is by HSL with hand-tuned boundaries; it only drives filtering, never display
 * (swatches always show the exact hex).
 */

export const COLOR_FAMILIES = [
  "red",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
  "brown",
  "black",
  "white",
  "grey",
  "multi",
  "unknown",
] as const;
export type ColorFamily = (typeof COLOR_FAMILIES)[number];

export const COLOR_FAMILY_LABEL: Readonly<Record<ColorFamily, string>> = {
  red: "Red",
  orange: "Orange",
  yellow: "Yellow",
  green: "Green",
  blue: "Blue",
  purple: "Purple",
  pink: "Pink",
  brown: "Brown",
  black: "Black",
  white: "White",
  grey: "Grey",
  multi: "Multi-color",
  unknown: "No color set",
};

const HEX = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i;

function hsl(hex: string): { h: number; s: number; l: number; chroma: number } | null {
  const m = HEX.exec(hex.trim());
  if (!m) return null;
  const n = Number.parseInt(m[1], 16);
  const r = ((n >> 16) & 255) / 255;
  const g = ((n >> 8) & 255) / 255;
  const b = (n & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const chroma = max - min;
  const l = (max + min) / 2;
  const s = chroma === 0 ? 0 : chroma / (1 - Math.abs(2 * l - 1));
  let h = 0;
  if (chroma !== 0) {
    if (max === r) h = 60 * (((g - b) / chroma) % 6);
    else if (max === g) h = 60 * ((b - r) / chroma + 2);
    else h = 60 * ((r - g) / chroma + 4);
  }
  if (h < 0) h += 360;
  return { h, s, l, chroma };
}

function familyOfOne(hex: string): ColorFamily {
  const c = hsl(hex);
  if (!c) return "unknown";
  const { h, l, chroma } = c;
  if (l < 0.1) return "black";
  if (l > 0.94) return "white";
  if (chroma < 0.1) return l < 0.2 ? "black" : l > 0.85 ? "white" : "grey";

  // Dark or muted oranges/yellows read as brown (chocolate, tan, olive-brown wood fills).
  if (h >= 10 && h < 50 && (l < 0.4 || (c.s < 0.45 && l < 0.65))) return "brown";
  if (h < 12 || h >= 352) return l > 0.75 ? "pink" : "red";
  if (h < 40) return "orange";
  if (h < 70) return "yellow";
  if (h < 170) return "green";
  if (h < 250) return "blue";
  if (h < 290) return "purple";
  if (h < 330) return l > 0.75 ? "pink" : "purple";
  return l > 0.55 ? "pink" : "red";
}

/**
 * Family for a product's color. `hexes` (the multi-color list) wins when it spans more than one
 * family; otherwise the main hex decides, falling back to the first listed hex.
 */
export function colorFamilyOf(hex: string | null | undefined, hexes?: readonly string[] | null): ColorFamily {
  const list = (hexes ?? []).filter((x) => typeof x === "string" && HEX.test(x));
  if (list.length > 1) {
    const families = new Set(list.map(familyOfOne));
    if (families.size > 1) return "multi";
  }
  const main = hex && HEX.test(hex) ? hex : list[0];
  return main ? familyOfOne(main) : "unknown";
}
