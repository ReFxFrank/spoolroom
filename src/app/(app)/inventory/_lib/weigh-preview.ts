/**
 * Live preview for the weigh-in sheet: what the server will compute, before saving. Pure
 * (client-safe, unit tested). The math itself lives in src/lib/inventory/weights.ts; this only
 * parses what was typed and calls it, so the preview and the saved value can't disagree.
 */
import { parseGramsText } from "@/lib/format";
import { MAX_WEIGHT_G, remainingFromGross, roundGrams, weighInWarnings } from "@/lib/inventory/weights";

/**
 * "1,234.5", "1234 g", " 812 " -> grams; blank, negative, too large, junk or a decimal comma -> null.
 * Uses parseGramsText, the same parse as the server's gram fields.
 */
export function parseGramsInput(text: string | null | undefined): number | null {
  const n = parseGramsText(text);
  if (n === null || n < 0 || n > MAX_WEIGHT_G) return null;
  return n;
}

export interface WeighInPreview {
  grossG: number;
  emptySpoolG: number;
  remainingG: number;
  /** Change from the current remaining weight (negative = used). */
  deltaG: number;
  warnings: string[];
}

export function weighInPreview(input: {
  grossText: string;
  emptyText: string;
  initialNetG: number;
  previousRemainingG: number | null;
}): WeighInPreview | null {
  const grossG = parseGramsInput(input.grossText);
  const emptySpoolG = parseGramsInput(input.emptyText);
  if (grossG === null || grossG <= 0 || emptySpoolG === null) return null;
  const remainingG = remainingFromGross(grossG, emptySpoolG);
  const previous = input.previousRemainingG;
  return {
    grossG,
    emptySpoolG,
    remainingG,
    deltaG: previous === null ? 0 : roundGrams(remainingG - previous),
    warnings: weighInWarnings({ grossG, emptySpoolG, initialNetG: input.initialNetG, previousRemainingG: previous }),
  };
}

/** "+12 g", "−188 g", "0 g" (true minus sign) for usage history and previews. */
export function formatDelta(g: number | null | undefined, format: (g: number) => string): string {
  if (g === null || g === undefined || !Number.isFinite(g)) return "";
  if (g === 0) return format(0);
  return g > 0 ? `+${format(g)}` : `−${format(Math.abs(g))}`;
}
