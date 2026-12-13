// Home's Staples card: every staple with its stock, low ones first; listLowStock is the low subset.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createProduct, setStaple } from "@/lib/inventory/products";
import { createSpools, setRemainingManually } from "@/lib/inventory/spools";
import { homeSummary, listLowStock, listStaples } from "@/lib/inventory/summary";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";

const T0 = new Date(Date.UTC(2026, 11, 13, 12));

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

function product(colorName: string, brandName = "Bambu Lab") {
  return createProduct(t.db, { brandName, line: "PLA Matte", material: "PLA", colorName, storeHex: "#112233", netWeightG: 1000 });
}

describe("listStaples", () => {
  it("lists every staple, low ones first, with the same figures as listLowStock", () => {
    const charcoal = product("Charcoal");
    const ivory = product("Ivory White");
    const red = product("Red", "Elegoo");
    const notStaple = product("Lemon Yellow");
    createSpools(t.db, { productId: charcoal.id, status: "sealed", quantity: 3 }, T0);
    createSpools(t.db, { productId: ivory.id, status: "sealed", quantity: 1 }, T0);
    const [open] = createSpools(t.db, { productId: red.id, status: "open" }, T0);
    setRemainingManually(t.db, { spoolId: open.id, remainingG: 320 }, T0);
    createSpools(t.db, { productId: notStaple.id, status: "sealed" }, T0);

    setStaple(t.db, charcoal.id, true, { minSealed: 1 });
    setStaple(t.db, ivory.id, true, { minSealed: 2 });
    setStaple(t.db, red.id, true, { minSealed: 0, minGrams: 500 });

    const staples = listStaples(t.db);
    expect(staples.map((s) => [s.colorName, s.low])).toEqual([
      ["Red", true], // 0 sealed, under its grams limit
      ["Ivory White", true], // 1 sealed of 2
      ["Charcoal", false],
    ]);
    const charcoalRow = staples.find((s) => s.colorName === "Charcoal")!;
    expect(charcoalRow).toMatchObject({ sealed: 3, inUse: 0, remainingG: 3000, minSealed: 1, sealedLow: false, gramsLow: false });
    expect(staples.find((s) => s.colorName === "Red")).toMatchObject({ gramsLow: true, remainingG: 320 });

    const low = listLowStock(t.db);
    expect(low.map((l) => l.colorName)).toEqual(["Red", "Ivory White"]); // fewest sealed first
    expect(low[0]).not.toHaveProperty("low");

    const summary = homeSummary(t.db, T0);
    expect(summary.staples.map((s) => s.colorName)).toEqual(["Red", "Ivory White", "Charcoal"]);
    expect(summary.lowStock.map((l) => l.colorName)).toEqual(["Red", "Ivory White"]);
  });

  it("is empty without staples", () => {
    product("Charcoal");
    expect(listStaples(t.db)).toEqual([]);
    expect(homeSummary(t.db, T0).staples).toEqual([]);
  });
});
