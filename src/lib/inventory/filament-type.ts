/**
 * A filament's type for grouping and filtering (pure, client-safe).
 *
 * The owner (2026-12-12): "PLA and PLA Matte are two different materials, they should list separately."
 * Products keep the catalog convention (material "PLA", line "PLA Matte"; the AMS reports "PLA"),
 * so the stored material is never changed. The type is the line whenever the line names a variant
 * of the material ("PLA Matte", "PLA Silk+", "PETG HF", "PLA+"); a plain line ("PLA Basic") or a
 * line that doesn't start with the material ("Overture Easy") leaves the material. Products entered
 * by hand with material "PLA Matte" land in the same group as material "PLA" + line "PLA Matte".
 */
import { foldText } from "./product-search";

/** Line suffixes that mean "the plain material" (Bambu's PLA Basic is plain PLA). */
const PLAIN_LINE_SUFFIXES = new Set(["basic"]);

function tidy(s: string): string {
  return s.trim().replace(/\s+/g, " ");
}

export function filamentType(material: string, line: string | null | undefined): string {
  const m = tidy(material);
  const l = tidy(line ?? "");
  if (!l || !m) return m || l;
  const fm = foldText(m);
  const fl = foldText(l);
  // "PLA MATTE" + "PLA Matte": the same type, written like the line.
  if (fl === fm) return l;
  if (!fl.startsWith(fm)) return m;
  const rest = fl.slice(fm.length);
  // "PLA" vs "PLAN-X": only a space, "+" or "-" after the material starts a variant.
  if (!/^[\s+-]/.test(rest)) return m;
  if (PLAIN_LINE_SUFFIXES.has(rest.trim())) return m;
  return l;
}

/** Key for comparing types (case and accents ignored). */
export function filamentTypeKey(type: string): string {
  return foldText(tidy(type));
}

/**
 * Key for matching colors across brands (staple groups): the color name, folded (case, accents and
 * extra spaces ignored). Never the hex: brands' hexes for the same color differ ("Charcoal" is
 * #000000 at one brand and #2B2B2D at another), while the name is what the owner shops by.
 */
export function colorNameKey(colorName: string): string {
  return foldText(tidy(colorName));
}

/** "PLA Matte Charcoal · any brand": how a staple group (type + color rule) reads everywhere. */
export function stapleGroupLabel(typeLabel: string, colorLabel: string): string {
  return `${tidy(typeLabel)} ${tidy(colorLabel)} · any brand`;
}
