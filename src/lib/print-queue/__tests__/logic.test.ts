import { describe, expect, it } from "vitest";
import type { FitFilament, FitRefLine } from "@/lib/prints/fit";
import {
  countedPrints,
  countForLeft,
  leftText,
  leftToPrint,
  queueTotals,
  shoppingResultText,
  toBuyText,
  type QueueJob,
  type QueueStockSpool,
} from "../logic";

const WHITE: FitFilament = { productId: 1, brandName: "Bambu Lab", line: "PLA Basic", material: "PLA", colorName: "Jade White", hex: "#FFFFFF" };
const TEAL: FitFilament = { productId: 2, brandName: "Overture", line: null, material: "PETG", colorName: "Teal", hex: "#11AA99" };
const SUNLU_WHITE: FitFilament = { productId: 3, brandName: "Sunlu", line: null, material: "PLA", colorName: "jade  white", hex: "#F4F4F4" };
const OTHER_WHITE_HEX: FitFilament = { productId: 4, brandName: "Elegoo", line: null, material: "PLA", colorName: "Snow", hex: "#FFFFFF" };

function line(spool: FitFilament | null, grams: number, slot = "AMS 1 slot 1"): FitRefLine {
  return { spool: spool ? { ...spool, code: `S-000${spool.productId}` } : null, trayType: spool ? null : "PLA", trayHex: spool ? null : "00FF00FF", slotLabel: slot, grams };
}

function spool(f: FitFilament, id: number, remainingG: number, loaded = false): QueueStockSpool {
  return { ...f, id, remainingG, loaded };
}

describe("left to print", () => {
  const item = { modelKey: "benchy", count: 3, printedByHand: 1, autoCount: true, createdAt: 1000 };
  const jobs: QueueJob[] = [
    { id: 1, serial: "A", modelKey: "benchy", outcome: "finished", endedAt: 900 }, // before it was added
    { id: 2, serial: "A", modelKey: "benchy", outcome: "finished", endedAt: 2000 },
    { id: 3, serial: "A", modelKey: "benchy", outcome: "failed", endedAt: 2100 },
    { id: 4, serial: "A", modelKey: "other", outcome: "finished", endedAt: 2200 },
    { id: 5, serial: "A", modelKey: "benchy", outcome: "printing", endedAt: null },
  ];

  it("counts finished prints of the model that ended after the item was added", () => {
    expect(countedPrints(item, jobs).map((j) => j.id)).toEqual([2]);
    expect(leftToPrint(item, 1)).toBe(1);
    expect(leftToPrint(item, 5)).toBe(0);
  });

  it("counts nothing while automatic counting is off", () => {
    expect(countedPrints({ ...item, autoCount: false }, jobs)).toEqual([]);
  });

  it("sets the count that leaves the wanted number to print", () => {
    expect(countForLeft(item, 1, 4)).toBe(6);
    expect(leftToPrint({ ...item, count: 6 }, 1)).toBe(4);
  });

  it("says how many are left", () => {
    expect(leftText(2)).toBe("2 to print");
    expect(leftText(0)).toBe("Printed");
  });
});

describe("queueTotals", () => {
  const info = new Map([
    [1, { netWeightG: 1000, orderedSpools: 0 }],
    [2, { netWeightG: 1000, orderedSpools: 1 }],
  ]);

  it("adds times x grams per product, then the margin on the total", () => {
    const totals = queueTotals(
      [
        { id: 10, name: "Benchy", left: 2, ref: { kind: "ok", lines: [line(WHITE, 100), line(TEAL, 20, "AMS 1 slot 2")] } },
        { id: 11, name: "Bracket", left: 1, ref: { kind: "ok", lines: [line(WHITE, 50)] } },
      ],
      [],
      info,
    );
    expect(totals.needs.map((n) => [n.key, n.grams, n.neededG])).toEqual([
      ["p1", 250, 262.5],
      ["p2", 40, 42],
    ]);
    expect(totals.needs[0].shares).toEqual([
      { itemId: 10, name: "Benchy", times: 2, grams: 200 },
      { itemId: 11, name: "Bracket", times: 1, grams: 50 },
    ]);
    expect(totals.neededG).toBe(304.5);
  });

  it("counts stock across usable spools, loaded ones apart, and the shortfall", () => {
    const totals = queueTotals(
      [{ id: 10, name: "Benchy", left: 10, ref: { kind: "ok", lines: [line(WHITE, 100), line(TEAL, 100)] } }],
      [spool(WHITE, 1, 600, true), spool(WHITE, 2, 1000), spool(TEAL, 3, 200, true)],
      info,
    );
    const [white, teal] = totals.needs;
    expect(white).toMatchObject({ spools: 2, stockG: 1600, loadedG: 600, neededG: 1050, shortG: 0, toBuy: 0 });
    // 1,050 g needed, 200 g in stock: 850 g short, one spool to buy, but one is on order.
    expect(teal).toMatchObject({ spools: 1, stockG: 200, loadedG: 200, shortG: 850, toBuy: 0, orderedSpools: 1 });
    expect(toBuyText(teal)).toBe("1 spool on order covers it");
    expect(totals.shortCount).toBe(1);
  });

  it("lets the same type and color name from another product cover what is missing, never a hex alone", () => {
    const totals = queueTotals(
      [{ id: 10, name: "Benchy", left: 1, ref: { kind: "ok", lines: [line(WHITE, 900)] } }],
      [spool(WHITE, 1, 300), spool(SUNLU_WHITE, 2, 400), spool(OTHER_WHITE_HEX, 3, 1000)],
      info,
    );
    const [white] = totals.needs;
    expect(white).toMatchObject({ stockG: 300, otherG: 400, otherBrands: ["Sunlu"] });
    // 945 - 300 - 400 = 245 g short: one 1 kg spool to buy.
    expect(white.shortG).toBe(245);
    expect(white.toBuy).toBe(1);
    expect(toBuyText(white)).toBe("1 spool to buy");
  });

  it("lists lines without a spool to check by hand and models without grams apart", () => {
    const totals = queueTotals(
      [
        { id: 10, name: "Benchy", left: 2, ref: { kind: "ok", lines: [line(null, 30, "AMS 1 slot 4")] } },
        { id: 11, name: "Never finished", left: 1, ref: { kind: "not_finished" } },
        { id: 12, name: "Waiting", left: 1, ref: { kind: "waiting" } },
        { id: 13, name: "Done", left: 0, ref: { kind: "ok", lines: [line(WHITE, 100)] } },
      ],
      [],
      info,
    );
    expect(totals.needs).toEqual([]);
    expect(totals.checkByHand).toEqual([{ itemId: 10, name: "Benchy", typeLabel: "PLA", swatchName: "PLA, no spool", swatchHex: "00FF00FF", grams: 60, slotLabels: ["AMS 1 slot 4"] }]);
    expect(totals.gramsUnknown).toEqual([
      { itemId: 11, name: "Never finished", reason: "not_finished" },
      { itemId: 12, name: "Waiting", reason: "waiting" },
    ]);
  });
});

describe("wording", () => {
  it("says what Add missing did", () => {
    expect(shoppingResultText({ added: [{ title: "Bambu Lab PLA Basic Jade White", quantity: 2 }], onList: ["Overture PETG Teal"], onOrder: [] })).toBe(
      "Added to the Shopping list: Bambu Lab PLA Basic Jade White × 2. Already on the list: Overture PETG Teal.",
    );
    expect(shoppingResultText({ added: [], onList: [], onOrder: [] })).toBe("Nothing is missing.");
  });
});
