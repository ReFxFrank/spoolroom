/**
 * Weigh-in and fill math. Pure (client-safe). Grams are REAL; results are rounded to 0.1 g so
 * float noise (1000.1 - 250.05) never leaks into the database or the UI.
 */

export const FILL_LEVELS = ["full", "three_quarters", "half", "quarter"] as const;
export type FillLevel = (typeof FILL_LEVELS)[number];

export const FILL_FRACTION: Readonly<Record<FillLevel, number>> = {
  full: 1,
  three_quarters: 0.75,
  half: 0.5,
  quarter: 0.25,
};

export const FILL_LABEL: Readonly<Record<FillLevel, string>> = {
  full: "Full",
  three_quarters: "¾",
  half: "½",
  quarter: "¼",
};

/** Tolerance before "more than the spool held new" fires (scales and label weights vary). */
export const OVERFULL_TOLERANCE = 0.05;
/** A weigh-in may read this many grams above the last one before it counts as "gained weight". */
export const GAIN_TOLERANCE_G = 5;
/** Upper bound for any single weight we accept (a 10 kg bulk spool plus its core is ~12 kg). */
export const MAX_WEIGHT_G = 100_000;

function assertGrams(name: string, value: number): void {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new RangeError(`${name} must be a finite number of grams, got ${String(value)}`);
  }
}

/** Rounds to 0.1 g, first snapping away binary float noise (7500.499999999 -> 7500.5). */
export function roundGrams(g: number): number {
  const tenths = Number((g * 10).toFixed(6));
  const r = Math.round(tenths) / 10;
  return Object.is(r, -0) ? 0 : r;
}

type EmptyWeightProduct = { emptySpoolWeightG: number | null; format?: string | null };
type EmptyWeightBrand = { defaultEmptySpoolWeightG: number | null };

/**
 * Where the empty spool weight for weigh-ins comes from: the product's own value wins, then the
 * brand default. A refill (format "refill") never inherits the brand's spool weight: it is sold
 * without a spool and goes on whatever reusable spool the owner owns (or bare). Without its own value
 * the weigh-in form asks for the weight instead of silently subtracting the wrong one.
 */
export function emptySpoolWeightSource(
  product: EmptyWeightProduct,
  brand: EmptyWeightBrand,
): "product" | "brand" | null {
  if (product.emptySpoolWeightG !== null && Number.isFinite(product.emptySpoolWeightG)) return "product";
  if (product.format === "refill") return null;
  if (brand.defaultEmptySpoolWeightG !== null && Number.isFinite(brand.defaultEmptySpoolWeightG)) return "brand";
  return null;
}

/** Empty spool weight for weigh-ins (rule in emptySpoolWeightSource), or null when unknown. */
export function resolveEmptySpoolWeight(product: EmptyWeightProduct, brand: EmptyWeightBrand): number | null {
  const source = emptySpoolWeightSource(product, brand);
  if (source === "product") return product.emptySpoolWeightG;
  if (source === "brand") return brand.defaultEmptySpoolWeightG;
  return null;
}

/** remaining = gross - empty spool, never below 0, rounded to 0.1 g. */
export function remainingFromGross(grossG: number, emptySpoolG: number): number {
  assertGrams("grossG", grossG);
  assertGrams("emptySpoolG", emptySpoolG);
  return Math.max(0, roundGrams(grossG - emptySpoolG));
}

/** Estimated grams for an approximate fill (starting inventory mode). */
export function remainingFromFill(initialNetG: number, fill: FillLevel): number {
  assertGrams("initialNetG", initialNetG);
  const fraction = FILL_FRACTION[fill];
  if (fraction === undefined) throw new RangeError(`Unknown fill level: ${String(fill)}`);
  return Math.max(0, roundGrams(initialNetG * fraction));
}

/**
 * Whole percent of the spool left, clamped to 0..100. A spool with any filament left never shows
 * 0% (0% means empty), so 3 g of 1000 g reads 1%.
 */
export function percentRemaining(remainingG: number, initialNetG: number): number {
  if (!Number.isFinite(remainingG) || !Number.isFinite(initialNetG) || initialNetG <= 0) return 0;
  if (remainingG <= 0) return 0;
  const pct = Math.round((remainingG / initialNetG) * 100);
  return Math.min(100, Math.max(1, pct));
}

/** Price per gram in (fractional) cents, e.g. 2499 / 1000 g = 2.499. Null when unknown. */
export function costPerGramCents(pricePaidCents: number | null, initialNetG: number): number | null {
  if (pricePaidCents === null || pricePaidCents === undefined || !Number.isFinite(pricePaidCents)) return null;
  if (!Number.isFinite(initialNetG) || initialNetG <= 0) return null;
  return pricePaidCents / initialNetG;
}

export type WeighInWarningCode = "below_empty_spool" | "more_than_new" | "gained_weight";

export interface WeighInWarning {
  code: WeighInWarningCode;
  message: string;
}

export interface WeighInCheckInput {
  grossG: number;
  emptySpoolG: number;
  initialNetG: number;
  previousRemainingG: number | null;
}

/** Sanity checks on a weigh-in, with codes (for tests and UI logic) and plain-language messages. */
export function weighInChecks(input: WeighInCheckInput): WeighInWarning[] {
  const { grossG, emptySpoolG, initialNetG, previousRemainingG } = input;
  const out: WeighInWarning[] = [];
  if (![grossG, emptySpoolG, initialNetG].every(Number.isFinite)) return out;
  const remaining = Math.max(0, roundGrams(grossG - emptySpoolG));

  if (grossG < emptySpoolG) {
    out.push({
      code: "below_empty_spool",
      message: `The scale reads less than the empty spool weight (${roundGrams(emptySpoolG)} g). Check the empty spool weight or weigh it again.`,
    });
  }
  if (initialNetG > 0 && remaining > initialNetG * (1 + OVERFULL_TOLERANCE)) {
    out.push({
      code: "more_than_new",
      message: `That's more filament than the spool held new (${roundGrams(initialNetG)} g). Check the empty spool weight or the scale.`,
    });
  }
  if (
    previousRemainingG !== null &&
    previousRemainingG !== undefined &&
    Number.isFinite(previousRemainingG) &&
    remaining > previousRemainingG + GAIN_TOLERANCE_G
  ) {
    out.push({
      code: "gained_weight",
      message: `This spool gained ${roundGrams(remaining - previousRemainingG)} g since the last reading. Was the right spool on the scale?`,
    });
  }
  return out;
}

/** Messages only (contract shape). */
export function weighInWarnings(input: WeighInCheckInput): string[] {
  return weighInChecks(input).map((w) => w.message);
}
