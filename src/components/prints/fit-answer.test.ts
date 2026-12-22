import { describe, expect, it } from "vitest";
import type { FitNeedResult, FitPrinterResult } from "@/lib/prints/fit";
import { fitAnswer } from "./fit-answer";

const need = (swatchName: string, verdict: FitNeedResult["verdict"], shortByG: number | null = null): FitNeedResult => ({
  need: { key: swatchName, filament: null, typeLabel: "PLA", swatchName, swatchHex: null, grams: 40, neededG: 42, usedCodes: [], slotLabels: ["AMS 1 slot 2"] },
  verdict,
  match: null,
  spool: null,
  shortByG,
  alsoLoaded: [],
  suggestions: [],
});
const printer = (name: string, verdict: FitPrinterResult["verdict"], ...needs: FitNeedResult[]): FitPrinterResult => ({ printer: { id: 1, name }, verdict, needs });

describe("will it fit, in one line", () => {
  it("names every printer it fits in", () => {
    const ok = need("White", "fits");
    expect(fitAnswer([printer("P1S", "fits", ok), printer("P2S", "no", need("White", "not_loaded"))])).toEqual({ title: "Fits in P1S", reason: "Its filament is loaded, with enough left." });
    expect(fitAnswer(["A", "B", "C"].map((n) => printer(n, "fits", ok, ok)))).toMatchObject({ title: "Fits in A, B and C", reason: expect.stringContaining("Every filament") });
  });

  it("says what is in the way in the printer that is closest", () => {
    const answer = fitAnswer([printer("P1S", "no", need("White", "not_loaded"), need("Teal", "not_loaded")), printer("P2S", "no", need("White", "fits"), need("Teal", "short", 22))]);
    expect(answer).toEqual({ title: "Doesn’t fit as loaded", reason: "Teal is short by 22 g in P2S." });
    expect(fitAnswer([printer("P1S", "no", need("White", "not_loaded"), need("Teal", "not_loaded"))])?.reason).toBe("White isn’t loaded in P1S, and one more filament to look at.");
  });

  it("doesn't guess about a filament nobody knows", () => {
    expect(fitAnswer([printer("P1S", "unsure", need("White", "fits"), need("PLA, no spool", "unknown_filament"))])).toMatchObject({ title: "Check by hand", reason: expect.stringContaining("its color isn’t known") });
  });

  it("has no answer without a printer or its slots", () => {
    expect(fitAnswer([])).toBeNull();
    expect(fitAnswer([printer("P1S", "no_slots", need("White", "not_loaded"))])?.title).toBe("No slots set up");
  });
});
