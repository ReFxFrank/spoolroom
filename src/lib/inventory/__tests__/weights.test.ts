// Phase 1 gate: weigh-in math.
import { describe, expect, it } from "vitest";
import {
  costPerGramCents,
  FILL_FRACTION,
  FILL_LABEL,
  FILL_LEVELS,
  GAIN_TOLERANCE_G,
  OVERFULL_TOLERANCE,
  percentRemaining,
  remainingFromFill,
  remainingFromGross,
  resolveEmptySpoolWeight,
  roundGrams,
  weighInChecks,
  weighInWarnings,
} from "../weights";

describe("roundGrams", () => {
  it("rounds to 0.1 g", () => {
    expect(roundGrams(812.34)).toBe(812.3);
    expect(roundGrams(812.35)).toBe(812.4);
    expect(roundGrams(812.36)).toBe(812.4);
    expect(roundGrams(0.04)).toBe(0);
    expect(roundGrams(0.05)).toBe(0.1);
  });
  it("snaps away binary float noise before rounding", () => {
    // The trap is real: 8.1 - 0.05 is 8.049999999999999 in binary floating point.
    expect(8.1 - 0.05).not.toBe(8.05);
    expect(Math.round((8.1 - 0.05) * 10) / 10).toBe(8);
    expect(roundGrams(8.1 - 0.05)).toBe(8.1);
    expect(roundGrams(10.1 - 0.05)).toBe(10.1);
    expect(roundGrams(1.15)).toBe(1.2);
    expect(roundGrams(4.35)).toBe(4.4);
    expect(roundGrams(1000.1 - 250.05)).toBe(750.1);
    expect(roundGrams(0.1 + 0.2)).toBe(0.3);
    expect(roundGrams(1.005 * 1000)).toBe(1005);
    expect(roundGrams(250.15)).toBe(250.2);
  });
  it("never returns negative zero", () => {
    expect(Object.is(roundGrams(-0.01), 0)).toBe(true);
    expect(Object.is(roundGrams(-0), 0)).toBe(true);
  });
});

describe("remainingFromGross", () => {
  it("subtracts the empty spool weight", () => {
    expect(remainingFromGross(1250, 250)).toBe(1000);
    expect(remainingFromGross(862, 250)).toBe(612);
    expect(remainingFromGross(400.7, 156.2)).toBe(244.5);
  });
  it("returns 0 when gross equals the empty spool", () => {
    expect(remainingFromGross(250, 250)).toBe(0);
  });
  it("clamps at 0 when gross is below the empty spool", () => {
    expect(remainingFromGross(240, 250)).toBe(0);
    expect(remainingFromGross(0, 250)).toBe(0);
    expect(Object.is(remainingFromGross(249.99, 250), 0)).toBe(true);
  });
  it("handles float noise in the inputs", () => {
    expect(remainingFromGross(1000.1, 250.05)).toBe(750.1);
    expect(remainingFromGross(1000.3, 0.1)).toBe(1000.2);
    expect(remainingFromGross(0.3, 0.1)).toBe(0.2);
  });
  it("accepts a zero empty weight (filament weighed off its spool)", () => {
    expect(remainingFromGross(523.45, 0)).toBe(523.5);
  });
  it("handles huge values without precision loss at 0.1 g", () => {
    expect(remainingFromGross(12_345.6, 2_345.6)).toBe(10_000);
    expect(remainingFromGross(99_999.9, 0.1)).toBe(99_999.8);
    expect(remainingFromGross(1e9 + 0.3, 0.1)).toBe(1e9 + 0.2);
  });
  it("throws on non-finite input", () => {
    expect(() => remainingFromGross(Number.NaN, 250)).toThrow(RangeError);
    expect(() => remainingFromGross(1000, Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => remainingFromGross(undefined as unknown as number, 250)).toThrow(RangeError);
  });
});

describe("fill levels", () => {
  it("defines four levels in order with fractions and labels", () => {
    expect(FILL_LEVELS).toEqual(["full", "three_quarters", "half", "quarter"]);
    expect(FILL_FRACTION).toEqual({ full: 1, three_quarters: 0.75, half: 0.5, quarter: 0.25 });
    expect(FILL_LABEL).toEqual({ full: "Full", three_quarters: "¾", half: "½", quarter: "¼" });
  });
  it("estimates remaining from a fill level", () => {
    expect(remainingFromFill(1000, "full")).toBe(1000);
    expect(remainingFromFill(1000, "three_quarters")).toBe(750);
    expect(remainingFromFill(1000, "half")).toBe(500);
    expect(remainingFromFill(1000, "quarter")).toBe(250);
    expect(remainingFromFill(750, "three_quarters")).toBe(562.5);
    expect(remainingFromFill(500, "quarter")).toBe(125);
    expect(remainingFromFill(333.3, "quarter")).toBe(83.3);
    expect(remainingFromFill(2000, "half")).toBe(1000);
  });
  it("rejects unknown levels and non-finite weights", () => {
    expect(() => remainingFromFill(1000, "eighth" as never)).toThrow(RangeError);
    expect(() => remainingFromFill(Number.NaN, "full")).toThrow(RangeError);
  });
});

describe("percentRemaining", () => {
  it("gives whole percents", () => {
    expect(percentRemaining(812, 1000)).toBe(81);
    expect(percentRemaining(815, 1000)).toBe(82);
    expect(percentRemaining(500, 1000)).toBe(50);
    expect(percentRemaining(375, 750)).toBe(50);
  });
  it("clamps to 0..100", () => {
    expect(percentRemaining(1100, 1000)).toBe(100);
    expect(percentRemaining(-5, 1000)).toBe(0);
    expect(percentRemaining(0, 1000)).toBe(0);
  });
  it("never shows 0% while filament is left", () => {
    expect(percentRemaining(3, 1000)).toBe(1);
    expect(percentRemaining(0.1, 1000)).toBe(1);
  });
  it("is 0 for a missing or invalid initial weight", () => {
    expect(percentRemaining(500, 0)).toBe(0);
    expect(percentRemaining(500, -1)).toBe(0);
    expect(percentRemaining(Number.NaN, 1000)).toBe(0);
  });
});

describe("costPerGramCents", () => {
  it("divides price by net grams", () => {
    expect(costPerGramCents(2499, 1000)).toBeCloseTo(2.499, 10);
    expect(costPerGramCents(1999, 500)).toBeCloseTo(3.998, 10);
    expect(costPerGramCents(0, 1000)).toBe(0);
  });
  it("is null when the price or weight is unknown", () => {
    expect(costPerGramCents(null, 1000)).toBeNull();
    expect(costPerGramCents(2499, 0)).toBeNull();
    expect(costPerGramCents(2499, Number.NaN)).toBeNull();
  });
});

describe("resolveEmptySpoolWeight", () => {
  it("prefers the product, then the brand", () => {
    expect(resolveEmptySpoolWeight({ emptySpoolWeightG: 250 }, { defaultEmptySpoolWeightG: 140 })).toBe(250);
    expect(resolveEmptySpoolWeight({ emptySpoolWeightG: null }, { defaultEmptySpoolWeightG: 140 })).toBe(140);
    expect(resolveEmptySpoolWeight({ emptySpoolWeightG: null }, { defaultEmptySpoolWeightG: null })).toBeNull();
  });
  it("keeps an explicit zero (refill weighed without a spool)", () => {
    expect(resolveEmptySpoolWeight({ emptySpoolWeightG: 0 }, { defaultEmptySpoolWeightG: 140 })).toBe(0);
    expect(resolveEmptySpoolWeight({ emptySpoolWeightG: null }, { defaultEmptySpoolWeightG: 0 })).toBe(0);
  });
  it("falls back to the brand for refills with no product empty weight", () => {
    // Bambu refills have no spool of their own; the reusable spool's weight lives on the brand.
    expect(resolveEmptySpoolWeight({ emptySpoolWeightG: null }, { defaultEmptySpoolWeightG: 250 })).toBe(250);
  });
});

describe("weigh-in warnings", () => {
  const base = { emptySpoolG: 250, initialNetG: 1000, previousRemainingG: 1000 };
  const codes = (input: Parameters<typeof weighInChecks>[0]) => weighInChecks(input).map((w) => w.code);

  it("has no warnings for a normal reading", () => {
    expect(weighInWarnings({ ...base, grossG: 862 })).toEqual([]);
    expect(weighInWarnings({ ...base, grossG: 1250 })).toEqual([]);
  });
  it("gross equal to the empty spool reads as empty without a warning", () => {
    expect(codes({ ...base, grossG: 250 })).toEqual([]);
  });
  it("warns when the scale reads below the empty spool weight", () => {
    expect(codes({ ...base, grossG: 249.9 })).toEqual(["below_empty_spool"]);
    const [msg] = weighInWarnings({ ...base, grossG: 100 });
    expect(msg).toContain("less than the empty spool weight (250 g)");
  });
  it("warns at more than 5% over the spool's new net weight", () => {
    const limit = 1000 * (1 + OVERFULL_TOLERANCE); // 1050 g remaining
    expect(codes({ ...base, previousRemainingG: null, grossG: 250 + limit })).toEqual([]);
    expect(codes({ ...base, previousRemainingG: null, grossG: 250 + limit + 0.1 })).toEqual(["more_than_new"]);
    expect(weighInWarnings({ ...base, previousRemainingG: null, grossG: 1400 })[0]).toContain("held new (1000 g)");
  });
  it("warns when the spool gained weight since the last reading", () => {
    expect(codes({ ...base, previousRemainingG: 500, grossG: 750 + GAIN_TOLERANCE_G })).toEqual([]);
    expect(codes({ ...base, previousRemainingG: 500, grossG: 750 + GAIN_TOLERANCE_G + 0.1 })).toEqual(["gained_weight"]);
    expect(weighInWarnings({ ...base, previousRemainingG: 500, grossG: 850 })[0]).toContain("gained 100 g");
  });
  it("skips the gain check without a previous reading", () => {
    expect(codes({ ...base, previousRemainingG: null, grossG: 1000 })).toEqual([]);
  });
  it("can raise several warnings at once", () => {
    expect(codes({ ...base, previousRemainingG: 200, grossG: 2000 })).toEqual(["more_than_new", "gained_weight"]);
  });
  it("uses rounded remaining for comparisons (float noise does not trigger warnings)", () => {
    // 1050.04 g remaining rounds to 1050.0: exactly at the tolerance, so no warning.
    expect(codes({ grossG: 1300.09, emptySpoolG: 250.05, initialNetG: 1000, previousRemainingG: null })).toEqual([]);
  });
  it("returns nothing for non-finite input instead of throwing", () => {
    expect(weighInWarnings({ ...base, grossG: Number.NaN })).toEqual([]);
  });
});
