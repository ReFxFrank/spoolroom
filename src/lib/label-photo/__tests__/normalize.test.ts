import { describe, expect, it } from "vitest";
import { normalizeLabelOutput } from "../normalize";
import { bambuOutput } from "./helpers";

const v = <T>(value: T | null, confidence: number) => ({ value, confidence });

describe("normalizeLabelOutput", () => {
  it("tidies values and never invents them", () => {
    const f = normalizeLabelOutput(
      bambuOutput({
        brand: v("  Bambu   Lab ", 1.4),
        line: v("", 0.9),
        colorName: v("N/A", 0.9),
        makerCode: v("#10100", 0.97),
        hexOnLabel: v("1f79e5", 0.8),
        netWeightG: v(1000.04, -0.2),
        diameterMm: v(17.5, 0.9),
        barcode: v("6 975337 03901 4", 0.9),
      }),
    );
    expect(f.brand).toEqual({ value: "Bambu Lab", confidence: 1 });
    expect(f.line).toEqual({ value: null, confidence: 0 });
    expect(f.colorName).toEqual({ value: null, confidence: 0 });
    expect(f.makerCode).toEqual({ value: "10100", confidence: 0.97 });
    expect(f.hexOnLabel).toEqual({ value: "#1F79E5", confidence: 0.8 });
    expect(f.netWeightG).toEqual({ value: 1000, confidence: 0 });
    expect(f.diameterMm).toEqual({ value: null, confidence: 0 });
    expect(f.barcode).toEqual({ value: "6975337039014", confidence: 0.9 });
  });

  it("drops a hex that isn't a real #RRGGBB and barcode text that isn't 8 to 14 digits", () => {
    const f = normalizeLabelOutput(bambuOutput({ hexOnLabel: v("teal-ish", 0.9), barcode: v("12345", 0.9), netWeightG: v(10, 0.9) }));
    expect(f.hexOnLabel.value).toBeNull();
    expect(f.barcode.value).toBeNull();
    expect(f.netWeightG.value).toBeNull();
  });
});
