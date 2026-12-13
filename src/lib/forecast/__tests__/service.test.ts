// Runs-out forecast on a real database: uses counted like Stats (weigh-in corrections, Mark empty,
// initial never), the days limit on product staples and any-brand staples firing the existing
// low_stock alert and shopping item (one per rule), ordered spools covering the item, not enough
// history never firing, validation and the JSON backup. Third-party brands only: nothing Bambu.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { alerts } from "@/db/schema/alerts";
import { spools } from "@/db/schema/inventory";
import { shoppingItems } from "@/db/schema/shopping";
import { evaluateAlerts } from "@/lib/alerts/evaluate";
import { exportBackup, restoreBackup } from "@/lib/inventory/backup";
import { createProduct, getProductDetail, setStaple } from "@/lib/inventory/products";
import { changeSpoolStatus, createSpools, setRemainingManually } from "@/lib/inventory/spools";
import { createStapleGroup, getStapleGroupItem, updateStapleGroup } from "@/lib/inventory/staple-groups";
import { homeSummary, listLowStock, listStaples } from "@/lib/inventory/summary";
import { listShopping } from "@/lib/shopping/service";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { DAY_MS } from "../logic";
import { loadUseSamples, productForecast } from "../service";

const NOW = Date.UTC(2026, 11, 13, 12);
const ago = (days: number) => new Date(NOW - days * DAY_MS);
const OFF = { SPOOLROOM_PRINTER_SYNC: "0" };

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

function petg(brandName = "Polymaker", colorName = "Teal", netWeightG = 1000) {
  return createProduct(t.db, { brandName, material: "PETG", colorName, storeHex: "#1E8C93", netWeightG });
}

/** An open spool bought `startDaysAgo`, then set by hand to each reading (days ago, grams left). */
function usedSpool(productId: number, startDaysAgo: number, readings: [daysAgo: number, grams: number][]) {
  const [spool] = createSpools(t.db, { productId, status: "open" }, ago(startDaysAgo));
  for (const [days, grams] of readings) setRemainingManually(t.db, { spoolId: spool.id, remainingG: grams }, ago(days));
  return spool;
}

const openAlerts = () => t.db.select().from(alerts).all().filter((a) => a.clearedAt === null);
const openAutoItems = () => t.db.select().from(shoppingItems).all().filter((r) => r.source !== "manual" && r.doneAt === null);

describe("counting uses", () => {
  it("counts like Stats: drops are use, a weigh-in rise takes grams back, initial never counts", () => {
    const p = petg();
    // 1000 g new 40 days ago; 700 (30 ago), 400 (20 ago), weigh-in 450 (19 ago: +50 back), 150 (5 ago).
    usedSpool(p.id, 40, [[30, 700], [20, 400], [19, 450], [5, 150]]);
    const samples = loadUseSamples(t.db, [p.id]).get(p.id)!;
    expect(samples.reduce((s, x) => s + x.grams, 0)).toBe(850);
    // 850 g over the 30 days since the first use = 28.3 g a day; 150 g left = about 5 days.
    const f = productForecast(t.db, p.id, 150, NOW);
    expect(f.rate).toMatchObject({ known: true, usedG: 850 });
    expect(f.daysLeft).toBeCloseTo(150 / (850 / 30), 6);
  });

  it("counts archived spools' history and Mark empty, and nothing for an untouched spool", () => {
    const p = petg();
    const a = usedSpool(p.id, 50, [[45, 600]]); // 400 g
    changeSpoolStatus(t.db, a.id, "empty", ago(30)); // the last 600 g count as used
    changeSpoolStatus(t.db, a.id, "archived", ago(29));
    createSpools(t.db, { productId: p.id, status: "sealed" }, ago(10)); // never used
    expect(productForecast(t.db, p.id, 1000, NOW).rate).toMatchObject({ known: true, usedG: 1000, spanDays: 45 });
  });

  it("is not enough history for a new filament or a trickle", () => {
    const p = petg();
    usedSpool(p.id, 12, [[10, 500]]);
    expect(productForecast(t.db, p.id, 500, NOW)).toEqual({ rate: { known: false, usedG: 500, reason: "too_short" }, daysLeft: null });
    const q = petg("Sunlu", "Grey");
    usedSpool(q.id, 50, [[40, 980], [10, 960]]);
    expect(productForecast(t.db, q.id, 960, NOW).daysLeft).toBeNull();
  });
});

describe("the days-left reminder on a product staple", () => {
  it("fires the low_stock alert and one shopping item, wording why; on order covers the item; cleared when restocked", () => {
    const p = petg();
    usedSpool(p.id, 40, [[30, 700], [15, 450], [2, 150]]); // 850 g over 30 days, 150 g left: ~5 days
    setStaple(t.db, p.id, true, { minSealed: 0, minDays: 14 });
    evaluateAlerts(t.db, NOW - 1000, { env: OFF }); // baseline run
    expect(openAlerts()).toEqual([
      expect.objectContaining({
        kind: "low_stock",
        subjectKey: `product:${p.id}`,
        title: "Low stock: Polymaker PETG Teal",
        body: "about 5 days left at your pace (rule: 14 days). It's on the shopping list.",
      }),
    ]);
    const [low] = listLowStock(t.db, NOW);
    expect(low).toMatchObject({ daysLow: true, gramsLow: false, sealedLow: false, minDays: 14 });
    const items = listShopping(t.db, new Map([[`product:${p.id}`, "x"]]));
    expect(items).toEqual([expect.objectContaining({ title: "Polymaker PETG Teal", quantity: 1 })]);

    // One spool on order covers 14 days at ~28 g a day: the item closes, the alert stays (on hand is still low).
    createSpools(t.db, { productId: p.id, status: "ordered" }, new Date(NOW));
    evaluateAlerts(t.db, NOW, { env: OFF });
    expect(openAutoItems()).toHaveLength(0);
    expect(openAlerts()).toHaveLength(1);

    // Received: 1150 g on hand lasts ~40 days, the alert clears.
    const [ordered] = t.db.select().from(spools).all().filter((s) => s.status === "ordered");
    changeSpoolStatus(t.db, ordered.id, "sealed", new Date(NOW + 1000));
    evaluateAlerts(t.db, NOW + 2000, { env: OFF });
    expect(openAlerts()).toHaveLength(0);
  });

  it("never fires without enough history, and one subject when the grams limit trips too", () => {
    const p = petg();
    usedSpool(p.id, 10, [[8, 100]]); // 900 g used in 8 days: too short a history
    setStaple(t.db, p.id, true, { minSealed: 0, minDays: 60 });
    expect(listLowStock(t.db, NOW)).toEqual([]);
    setStaple(t.db, p.id, true, { minGrams: 500 });
    evaluateAlerts(t.db, NOW, { env: OFF });
    // 18 days later the forecast is known and both limits are under: still one alert, one item.
    const later = NOW + 18 * DAY_MS;
    evaluateAlerts(t.db, later, { env: OFF });
    expect(listLowStock(t.db, later)).toEqual([expect.objectContaining({ gramsLow: true, daysLow: true })]);
    expect(openAlerts().map((a) => a.subjectKey)).toEqual([`product:${p.id}`]);
    expect(openAutoItems()).toHaveLength(1);
  });

  it("shows on Home's Staples rows and the product detail keeps the rule", () => {
    const p = petg();
    usedSpool(p.id, 40, [[30, 700], [2, 300]]); // 700 g over 30 days, 300 g left: ~13 days
    setStaple(t.db, p.id, true, { minSealed: 1, minDays: 21 });
    const [row] = homeSummary(t.db, new Date(NOW)).staples;
    expect(row.forecast.daysLeft).toBeCloseTo(300 / (700 / 30), 6);
    expect(row).toMatchObject({ low: true, daysLow: true });
    expect(getProductDetail(t.db, p.id)!.reorderRule).toMatchObject({ minSealed: 1, minDays: 21 });
    // Omitted options keep the stored days; null turns it off.
    setStaple(t.db, p.id, true, { minGrams: 100 });
    expect(getProductDetail(t.db, p.id)!.reorderRule?.minDays).toBe(21);
    setStaple(t.db, p.id, true, { minDays: null });
    expect(listStaples(t.db, NOW)[0]).toMatchObject({ minDays: null, daysLow: false });
    expect(() => setStaple(t.db, p.id, true, { minDays: 0 })).toThrow(/1 to 365/);
    expect(() => setStaple(t.db, p.id, true, { minDays: 2.5 })).toThrow(/1 to 365/);
  });
});

describe("the days-left reminder on an any-brand staple", () => {
  it("sums the pace and stock of every matching brand and fires on group:<id>", () => {
    const a = petg("Polymaker", "Teal");
    const b = petg("Sunlu", "teal", 1000);
    usedSpool(a.id, 40, [[30, 600]]); // 400 g
    usedSpool(b.id, 35, [[20, 800], [3, 400]]); // 600 g; 400 g left
    const group = createStapleGroup(t.db, { productId: a.id }, { minSealed: 0, minGrams: null, minDays: 28 });
    // 1000 g over 30 days = 33.3 g/day; on hand 600 + 400 = 1000 g = 30 days: not under 28.
    let item = getStapleGroupItem(t.db, group.id, NOW)!;
    expect(item.forecast.rate).toMatchObject({ known: true, usedG: 1000, spanDays: 30 });
    expect(item.forecast.daysLeft).toBeCloseTo(30, 6);
    expect(item.daysLow).toBe(false);
    updateStapleGroup(t.db, group.id, { minSealed: 0, minGrams: null, minDays: 45 });
    item = getStapleGroupItem(t.db, group.id, NOW)!;
    expect(item).toMatchObject({ low: true, daysLow: true, minDays: 45 });
    evaluateAlerts(t.db, NOW, { env: OFF });
    expect(openAlerts()).toEqual([
      expect.objectContaining({ subjectKey: `group:${group.id}`, body: "about 4 weeks left at your pace (rule: 45 days). It's on the shopping list." }),
    ]);
    expect(openAutoItems()).toEqual([expect.objectContaining({ subjectKey: `group:${group.id}`, productId: b.id, quantity: 1 })]);
    expect(() => updateStapleGroup(t.db, group.id, { minSealed: 0, minGrams: null, minDays: 400 })).toThrow(/1 to 365/);
    expect(() => updateStapleGroup(t.db, group.id, { minSealed: 0, minGrams: null, minDays: null })).toThrow(/at least one limit/);
  });
});

describe("backup", () => {
  it("carries min_days on both rule kinds", () => {
    const p = petg();
    setStaple(t.db, p.id, true, { minSealed: 0, minDays: 10 });
    const g = createStapleGroup(t.db, { productId: p.id }, { minSealed: 1, minGrams: null, minDays: 20 });
    const backup = exportBackup(t.db);
    expect(backup.tables.reorder_rules).toEqual([expect.objectContaining({ product_id: p.id, min_days: 10 })]);
    expect(backup.tables.staple_groups).toEqual([expect.objectContaining({ id: g.id, min_days: 20 })]);
    restoreBackup(t.db, backup);
    expect(listStaples(t.db, NOW)).toEqual([expect.objectContaining({ productId: p.id, minDays: 10 })]);
    // A backup from before the column restores with the reminder off.
    const old = structuredClone(backup);
    for (const r of old.tables.reorder_rules) delete r.min_days;
    for (const r of old.tables.staple_groups) delete r.min_days;
    restoreBackup(t.db, old);
    expect(listStaples(t.db, NOW)).toEqual([expect.objectContaining({ productId: p.id, minDays: null })]);
    expect(getStapleGroupItem(t.db, g.id, NOW)).toMatchObject({ minSealed: 1, minDays: null });
  });
});
