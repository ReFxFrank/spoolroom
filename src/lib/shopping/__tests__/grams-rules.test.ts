// Low-stock rules by grams: a staple can have a sealed-count limit, a grams limit or both. Fires and
// clears, both limits at once (one alert, one item), ordered spools, archived / empty spools, AMS-
// followed grams, the auto quantity by net weight, the product-page validation, backup round trip.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { alerts } from "@/db/schema/alerts";
import { reorderRules } from "@/db/schema/inventory";
import { shoppingItems } from "@/db/schema/shopping";
import { evaluateAlerts } from "@/lib/alerts/evaluate";
import { exportBackup, restoreBackup } from "@/lib/inventory/backup";
import { createProduct, setStaple } from "@/lib/inventory/products";
import { archiveSpool, changeSpoolStatus, createSpools, recordAcceptedAmsReading, setRemainingManually } from "@/lib/inventory/spools";
import { listLowStock } from "@/lib/inventory/summary";
import { buildDashboard } from "@/lib/tv/dashboard";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { stapleAlertBody, stapleDetail, stapleRuleText, stapleShortfall, type StapleStock } from "../logic";
import { listShopping } from "../service";

const T0 = Date.UTC(2026, 11, 12, 12);
const OFF = { SPOOLROOM_PRINTER_SYNC: "0" };

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

/** PLA Matte Charcoal (third-party-friendly: any brand works), with `open` open spools at given grams. */
function charcoal(opts: { netWeightG?: number; brandName?: string } = {}) {
  return createProduct(t.db, {
    brandName: opts.brandName ?? "Bambu Lab",
    line: "PLA Matte",
    material: "PLA",
    colorName: "Charcoal",
    storeHex: "#000000",
    netWeightG: opts.netWeightG ?? 1000,
    storeUrl: "https://us.store.bambulab.com/products/pla-matte?id=1",
  });
}

function openSpoolAt(productId: number, grams: number, at = T0) {
  const [spool] = createSpools(t.db, { productId, status: "open" }, new Date(at));
  setRemainingManually(t.db, { spoolId: spool.id, remainingG: grams }, new Date(at));
  return spool;
}

const openAutoItems = () => t.db.select().from(shoppingItems).all().filter((r) => r.source !== "manual" && r.doneAt === null);
const openAlerts = () => t.db.select().from(alerts).all().filter((a) => a.clearedAt === null);

const stock = (over: Partial<StapleStock> = {}): StapleStock => ({
  sealed: 0,
  inUse: 1,
  minSealed: 0,
  remainingG: 320,
  minGrams: 500,
  ordered: 0,
  orderedG: 0,
  netWeightG: 1000,
  ...over,
});

describe("pure rule helpers", () => {
  it("suggests enough whole spools, by the product's net weight, to get back to the grams limit", () => {
    expect(stapleShortfall(stock())).toBe(1);
    expect(stapleShortfall(stock({ remainingG: 100, minGrams: 2500 }))).toBe(3); // 2400 g missing -> 3 x 1 kg
    expect(stapleShortfall(stock({ remainingG: 100, minGrams: 2100 }))).toBe(2); // exactly 2000 g missing -> 2
    expect(stapleShortfall(stock({ remainingG: 100, minGrams: 1000, netWeightG: 250 }))).toBe(4); // 250 g minis
    expect(stapleShortfall(stock({ remainingG: 500 }))).toBe(0);
    // Unknown net weight: 1, and the detail asks for the spool weight.
    expect(stapleShortfall(stock({ netWeightG: 0 }))).toBe(1);
    expect(stapleDetail(stock({ netWeightG: 0 }))).toBe("320 g of 500 g · add the spool weight");
  });

  it("takes the larger of the sealed and grams shortfalls and subtracts what is on order", () => {
    expect(stapleShortfall(stock({ minSealed: 2, sealed: 0 }))).toBe(2);
    expect(stapleShortfall(stock({ minSealed: 2, sealed: 0, ordered: 1, orderedG: 1000 }))).toBe(1);
    expect(stapleShortfall(stock({ ordered: 1, orderedG: 1000 }))).toBe(0);
    expect(stapleShortfall(stock({ minGrams: 2500, remainingG: 100, ordered: 1, orderedG: 1000 }))).toBe(2);
  });

  it("words the item, the alert and the rule", () => {
    expect(stapleDetail(stock())).toBe("320 g of 500 g");
    expect(stapleDetail(stock({ remainingG: 499.6 }))).toBe("499 g of 500 g");
    expect(stapleDetail(stock({ minSealed: 1 }))).toBe("0 sealed, 1 in use · keep 1 · 320 g of 500 g");
    expect(stapleDetail(stock({ ordered: 1, orderedG: 1000 }))).toBe("320 g of 500 g · 1 on order");
    expect(stapleAlertBody(stock())).toBe("320 g left, under your 500 g. It's on the shopping list.");
    expect(stapleAlertBody(stock({ ordered: 1, orderedG: 1000 }))).toBe("320 g left, under your 500 g. 1 on order, enough to cover it.");
    expect(stapleAlertBody(stock({ minSealed: 1, inUse: 0 }))).toBe("0 sealed · keep 1 · 320 g left, under your 500 g. It's on the shopping list.");
    expect(stapleRuleText({ minSealed: 1, minGrams: null })).toBe("Keep 1 sealed");
    expect(stapleRuleText({ minSealed: 0, minGrams: 1500 })).toBe("Remind me under 1,500 g");
    expect(stapleRuleText({ minSealed: 2, minGrams: 500 })).toBe("Keep 2 sealed · remind me under 500 g");
  });
});

describe("setStaple with grams", () => {
  it("stores a grams-only rule, keeps the other limit when one is omitted, and validates", () => {
    const p = charcoal();
    expect(setStaple(t.db, p.id, true, { minSealed: 0, minGrams: 500.04 })).toMatchObject({ minSealed: 0, minGrams: 500 });
    expect(setStaple(t.db, p.id, true, { minSealed: 1 })).toMatchObject({ minSealed: 1, minGrams: 500 });
    expect(setStaple(t.db, p.id, true, { minGrams: null })).toMatchObject({ minSealed: 1, minGrams: null });
    expect(() => setStaple(t.db, p.id, true, { minGrams: 0 })).toThrow(/Grams is a number from 1/);
    expect(() => setStaple(t.db, p.id, true, { minGrams: 100_001 })).toThrow(/Grams/);
    expect(() => setStaple(t.db, p.id, true, { minGrams: Number.NaN })).toThrow(/Grams/);
    // "Mark as staple" on a new product: keep 1 sealed, no grams limit (as before).
    const q = charcoal({ brandName: "Sunlu" });
    expect(setStaple(t.db, q.id, true)).toMatchObject({ minSealed: 1, minGrams: null });
  });
});

describe("grams rule evaluation", () => {
  it("fires when on-hand grams drop under the limit and clears when they are back", () => {
    const p = charcoal({ brandName: "Elegoo" }); // third-party: no RFID, no catalog row
    setStaple(t.db, p.id, true, { minSealed: 0, minGrams: 500 });
    const spool = openSpoolAt(p.id, 800);
    evaluateAlerts(t.db, T0, { env: OFF }); // quiet baseline, nothing low
    expect(openAutoItems()).toHaveLength(0);

    setRemainingManually(t.db, { spoolId: spool.id, remainingG: 320 }, new Date(T0 + 1000));
    const drop = evaluateAlerts(t.db, T0 + 1000, { env: OFF });
    expect(drop.opened).toEqual([
      expect.objectContaining({ kind: "low_stock", subjectKey: `product:${p.id}`, title: "Low stock: Elegoo PLA Matte Charcoal", body: "320 g left, under your 500 g. It's on the shopping list.", pushStatus: "pending" }),
    ]);
    expect(listShopping(t.db, new Map([[`product:${p.id}`, "320 g of 500 g"]]))).toEqual([
      expect.objectContaining({ source: "staple", productId: p.id, quantity: 1, detail: "320 g of 500 g" }),
    ]);
    expect(listLowStock(t.db)).toEqual([expect.objectContaining({ productId: p.id, gramsLow: true, sealedLow: false, remainingG: 320, minGrams: 500 })]);

    // A new spool arrives: 1320 g on hand, the item closes and the alert clears.
    createSpools(t.db, { productId: p.id }, new Date(T0 + 2000));
    const back = evaluateAlerts(t.db, T0 + 2000, { env: OFF });
    expect(back.cleared).toBe(1);
    expect(back.shopping.restocked).toEqual([`product:${p.id}`]);
    expect(openAutoItems()).toHaveLength(0);
    expect(openAlerts()).toHaveLength(0);
  });

  it("both limits tripping makes one alert and one item, saying both", () => {
    const p = charcoal();
    setStaple(t.db, p.id, true, { minSealed: 1, minGrams: 500 });
    const [sealed] = createSpools(t.db, { productId: p.id });
    evaluateAlerts(t.db, T0, { env: OFF });
    changeSpoolStatus(t.db, sealed.id, "open", new Date(T0 + 1000));
    setRemainingManually(t.db, { spoolId: sealed.id, remainingG: 320 }, new Date(T0 + 1000));
    const r = evaluateAlerts(t.db, T0 + 1000, { env: OFF });
    expect(r.opened).toHaveLength(1);
    expect(r.opened[0]!.body).toBe("0 sealed, 1 in use · keep 1 · 320 g left, under your 500 g. It's on the shopping list.");
    expect(openAutoItems()).toEqual([expect.objectContaining({ subjectKey: `product:${p.id}`, quantity: 1 })]);
    // Evaluating again changes nothing.
    expect(evaluateAlerts(t.db, T0 + 2000, { env: OFF })).toMatchObject({ opened: [], cleared: 0, shopping: { added: [], restocked: [] } });
    expect(openAlerts()).toHaveLength(1);
  });

  it("the sealed limit tripping first and then the grams limit keeps one alert and one item", () => {
    const p = charcoal();
    setStaple(t.db, p.id, true, { minSealed: 1, minGrams: 500 });
    const [a] = createSpools(t.db, { productId: p.id });
    evaluateAlerts(t.db, T0, { env: OFF });
    changeSpoolStatus(t.db, a.id, "open", new Date(T0 + 1000)); // 1000 g open, 0 sealed: sealed limit
    expect(evaluateAlerts(t.db, T0 + 1000, { env: OFF }).opened).toHaveLength(1);
    setRemainingManually(t.db, { spoolId: a.id, remainingG: 200 }, new Date(T0 + 2000)); // grams too
    const r = evaluateAlerts(t.db, T0 + 2000, { env: OFF });
    expect(r.opened).toHaveLength(0);
    expect(openAlerts()).toHaveLength(1);
    expect(openAutoItems()).toHaveLength(1);
  });

  it("archived and empty spools don't count; ordered spools aren't on hand but keep it off the list", () => {
    const p = charcoal();
    setStaple(t.db, p.id, true, { minSealed: 0, minGrams: 500 });
    const big = openSpoolAt(p.id, 900);
    const other = openSpoolAt(p.id, 300);
    evaluateAlerts(t.db, T0, { env: OFF });
    expect(listLowStock(t.db)).toHaveLength(0); // 1200 g on hand
    archiveSpool(t.db, big.id, new Date(T0 + 1000));
    expect(listLowStock(t.db)).toEqual([expect.objectContaining({ remainingG: 300 })]);
    changeSpoolStatus(t.db, other.id, "empty", new Date(T0 + 1000));
    expect(listLowStock(t.db)).toEqual([expect.objectContaining({ remainingG: 0 })]);
    evaluateAlerts(t.db, T0 + 1000, { env: OFF });
    expect(openAutoItems()).toEqual([expect.objectContaining({ quantity: 1 })]);

    // The owner orders one: still low on hand (alert stays), but the list item closes while it's on order.
    createSpools(t.db, { productId: p.id, status: "ordered" }, new Date(T0 + 2000));
    const ordered = evaluateAlerts(t.db, T0 + 2000, { env: OFF });
    expect(listLowStock(t.db)).toEqual([expect.objectContaining({ remainingG: 0, ordered: 1, orderedG: 1000 })]);
    expect(ordered.shopping.restocked).toEqual([`product:${p.id}`]);
    expect(openAutoItems()).toHaveLength(0);
    expect(openAlerts()).toEqual([expect.objectContaining({ subjectKey: `product:${p.id}` })]);
  });

  it("an order that doesn't cover the limit leaves the rest on the list", () => {
    const p = charcoal({ netWeightG: 500 });
    setStaple(t.db, p.id, true, { minSealed: 0, minGrams: 2000 });
    openSpoolAt(p.id, 100);
    createSpools(t.db, { productId: p.id, status: "ordered" }, new Date(T0));
    evaluateAlerts(t.db, T0, { env: OFF });
    // 2000 - 100 on hand - 500 on order = 1400 g missing -> 3 more 500 g spools.
    expect(openAutoItems()).toEqual([expect.objectContaining({ quantity: 3 })]);
    const [low] = listLowStock(t.db);
    expect(stapleDetail(low!)).toBe("100 g of 2,000 g · 1 on order");
  });

  it("counts AMS-followed spools at the grams the printer reports", () => {
    const p = charcoal();
    setStaple(t.db, p.id, true, { minSealed: 0, minGrams: 500 });
    const [spool] = createSpools(t.db, { productId: p.id, status: "loaded" }, new Date(T0));
    evaluateAlerts(t.db, T0, { env: OFF });
    expect(listLowStock(t.db)).toHaveLength(0);
    recordAcceptedAmsReading(t.db, { spoolId: spool.id, remainingG: 410, amsPercent: 41 }, new Date(T0 + 1000), "printer");
    const r = evaluateAlerts(t.db, T0 + 1000, { env: OFF });
    expect(r.opened).toEqual([expect.objectContaining({ body: "410 g left, under your 500 g. It's on the shopping list." })]);
  });

  it("the sealed-only rule works as before (Phase 6 wording)", () => {
    const p = charcoal();
    setStaple(t.db, p.id, true, { minSealed: 1 });
    const [a] = createSpools(t.db, { productId: p.id });
    evaluateAlerts(t.db, T0, { env: OFF });
    changeSpoolStatus(t.db, a.id, "open", new Date(T0 + 1000));
    const r = evaluateAlerts(t.db, T0 + 1000, { env: OFF });
    expect(r.opened[0]!.body).toBe("0 sealed, 1 in use · keep 1. It's on the shopping list.");
  });

  it("shows grams-rule low stock on the TV dashboard without new contract fields", () => {
    const p = charcoal();
    setStaple(t.db, p.id, true, { minSealed: 0, minGrams: 500 });
    openSpoolAt(p.id, 72);
    const dash = buildDashboard(t.db, T0, { env: OFF });
    expect(dash.lowStock).toEqual([
      { productName: "Bambu Lab PLA Matte Charcoal", material: "PLA", type: "PLA Matte", colorName: "Charcoal", hex: "#000000", spoolsLeft: 1, totalRemainingG: 72 },
    ]);
  });

  it("a grams rule survives the JSON backup, and a rule row from before 0010 restores with no grams limit", () => {
    const p = charcoal();
    setStaple(t.db, p.id, true, { minSealed: 0, minGrams: 750 });
    const backup = exportBackup(t.db);
    expect(backup.tables.reorder_rules).toEqual([expect.objectContaining({ product_id: p.id, min_sealed: 0, min_grams: 750 })]);
    restoreBackup(t.db, backup);
    expect(t.db.select().from(reorderRules).all()).toEqual([expect.objectContaining({ minSealed: 0, minGrams: 750 })]);
    const old = structuredClone(backup);
    for (const row of old.tables.reorder_rules as Record<string, unknown>[]) {
      delete row.min_grams;
      row.min_sealed = 1;
    }
    restoreBackup(t.db, old);
    expect(t.db.select().from(reorderRules).all()).toEqual([expect.objectContaining({ minSealed: 1, minGrams: null })]);
  });
});
