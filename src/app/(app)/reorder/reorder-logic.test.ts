import { describe, expect, it } from "vitest";
import { brandLine, pricesTotal } from "./reorder-logic";

describe("brandLine", () => {
  it("is the label without the color", () => {
    expect(brandLine({ label: "Bambu Lab PLA Matte Charcoal", colorName: "Charcoal", brandName: "Bambu Lab" })).toBe("Bambu Lab PLA Matte");
  });
  it("falls back to the brand when the label is worded differently", () => {
    expect(brandLine({ label: "Something else", colorName: "Charcoal", brandName: "Bambu Lab" })).toBe("Bambu Lab");
  });
});

describe("pricesTotal", () => {
  it("adds up what has a price and says for how many", () => {
    expect(pricesTotal([{ quantity: 2, cents: 1999 }, { quantity: 1, cents: null }, { quantity: 3, cents: 0 }])).toEqual({ cents: 3998, priced: 5 });
    expect(pricesTotal([])).toEqual({ cents: 0, priced: 0 });
  });
});
