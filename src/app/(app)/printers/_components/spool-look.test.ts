import { describe, expect, it } from "vitest";
import type { PrintJobView } from "@/lib/printer-sync/view";
import { printColor, trayDrawing, withoutColor } from "./spool-look";

describe("trayDrawing", () => {
  it("is as full as the AMS says, within a spool", () => {
    expect(trayDrawing("#8A8D8F", 62)).toMatchObject({ hexes: ["#8A8D8F"], fill: 0.62 });
    expect(trayDrawing("#8A8D8F", 140).fill).toBe(1);
  });

  it("makes up neither a color nor an amount", () => {
    expect(trayDrawing(null)).toEqual({ kind: "filament", hexes: [], format: "spool" });
  });
});

it("leaves out the color where it stands beside the product", () => {
  expect(withoutColor("Bambu Lab PLA Basic Jade White", "Jade White")).toBe("Bambu Lab PLA Basic");
  expect(withoutColor("Bambu Lab PLA Basic", "Jade White")).toBe("Bambu Lab PLA Basic");
});

describe("printColor", () => {
  const spool = (colorName: string) => ({ id: 1, code: "S-0001", colorName, swatchHex: "#FFFFFF" });
  const job = (x: object) => ({ usage: [], slotsUsed: [], slotsUsedFrom: "timeline", ...x }) as unknown as PrintJobView;

  it("is the spool that gave the most", () => {
    expect(printColor(job({ usage: [{ grams: 3, spool: spool("White") }, { grams: 9, spool: spool("Black") }, { grams: 20, spool: null }] }))?.colorName).toBe("Black");
  });

  it("falls back on what it fed from, not on everything that was loaded", () => {
    const slotsUsed = [{ spool: spool("White") }, { spool: spool("Black") }];
    expect(printColor(job({ slotsUsed }))?.colorName).toBe("White");
    expect(printColor(job({ slotsUsed, slotsUsedFrom: "loaded" }))).toBeNull();
    expect(printColor(job({}))).toBeNull();
  });
});
