import { describe, expect, it } from "vitest";
import type { PrintLine } from "@/lib/prints/service";
import { firstLayer, lineColors, mainLine, outcomeText, printScene, splitUnit } from "./print-look";

const line = (over: Partial<PrintLine>): PrintLine => ({
  key: "u1",
  slot: { unit: 0, tray: 0 },
  slotLabel: "AMS 1 slot 1",
  spool: null,
  trayType: null,
  trayHex: null,
  grams: null,
  factor: null,
  status: null,
  reason: null,
  filamentType: null,
  costCents: null,
  currency: null,
  uncosted: null,
  ...over,
});
const spool = (id: number, colorName: string, hex: string) => ({ id, code: `S-000${id}`, status: "open", productId: id, brandName: "Demo", line: "Matte", material: "PLA", colorName, hex, cost: null });

describe("a print in words", () => {
  it("says how far a failed one got, and nothing it doesn't know", () => {
    expect(outcomeText("failed", 63)).toBe("Failed or cancelled at 63%");
    expect(outcomeText("failed", null)).toBe("Failed or cancelled");
    expect(outcomeText("printing", 35)).toBe("Printing 35%");
    expect(outcomeText("finished", 100)).toBe("Finished");
    expect(outcomeText("unknown", 40)).toBe("End not seen");
  });

  it("names a slot without a spool by what the tray said", () => {
    expect(lineColors([line({ trayType: "PETG", trayHex: "#112233FF", grams: 4 })])).toMatchObject([{ name: "PETG, no spool", hex: "#112233FF", grams: 4 }]);
    expect(lineColors([line({})])[0]).toMatchObject({ name: "Filament, no spool", hex: null });
  });

  it("takes a figure and its unit apart", () => {
    expect(splitUnit("1,240 g")).toEqual({ value: "1,240", unit: "g" });
    expect(splitUnit("—")).toEqual({ value: "—" });
  });
});

describe("a print as a scene", () => {
  const lines = [line({ key: "a", spool: spool(1, "White", "#FFFFFF"), grams: 10 }), line({ key: "b", spool: spool(2, "Teal", "#119988"), grams: 90 })];
  const now = () => ({ remainingG: 250, initialNetG: 1000 });

  it("is in the color most of it came from, as tall as it got", () => {
    expect(mainLine(lines)?.key).toBe("b");
    expect(printScene({ outcome: "finished", lastPercent: 98, lines }, now)).toMatchObject({ hexes: ["#119988"], fill: 0.25, finish: "matte", pct: 1, run: 0 });
    expect(printScene({ outcome: "failed", lastPercent: 40, lines }, now)).toMatchObject({ pct: 0.4, run: 0 });
    expect(printScene({ outcome: "printing", lastPercent: 35, lines }, now)).toMatchObject({ pct: 0.35, run: 1 });
  });

  it("claims nothing about a filament nobody knows", () => {
    expect(printScene({ outcome: "failed", lastPercent: null, lines: [] }, () => undefined)).toMatchObject({ hexes: [], fill: 0, pct: 0 });
    expect(printScene({ outcome: "finished", lastPercent: null, lines: [line({ trayHex: "#112233FF" })] }, () => undefined)).toMatchObject({ hexes: ["#112233"], fill: 1 });
  });

  it("opens from its first layer", () => {
    const scene = printScene({ outcome: "finished", lastPercent: null, lines }, now);
    expect(firstLayer(scene)).toMatchObject({ pct: 0.02, run: 0, send: 0, hexes: scene.hexes });
  });
});
