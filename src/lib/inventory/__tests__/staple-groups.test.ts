// Any-brand staples (staple groups): a rule per filament type + color across brands. Matching by
// type + folded color name (never hex), PLA vs PLA Matte, archived products and spools left out,
// ordered spools, the suggested product (bought last) and its net weight, both rule kinds on one
// product, alerts and shopping items (subject group:<id>), removal, backup and restore.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { alerts } from "@/db/schema/alerts";
import { stapleGroups } from "@/db/schema/inventory";
import { shoppingItems } from "@/db/schema/shopping";
import { currentNeeds, evaluateAlerts } from "@/lib/alerts/evaluate";
import { listShopping } from "@/lib/shopping/service";
import { parseStapleLimits } from "@/lib/shopping/logic";
import { exportBackup, parseBackup, restoreBackup } from "../backup";
import { archiveProduct, createProduct, setStaple } from "../products";
import { archiveSpool, changeSpoolStatus, createSpools } from "../spools";
import {
  createStapleGroup,
  deleteStapleGroup,
  getStapleGroupItem,
  groupKeysOf,
  listStapleGroups,
  stapleGroupChoices,
  stapleGroupForProduct,
  updateStapleGroup,
} from "../staple-groups";
import { homeSummary, listLowStock } from "../summary";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";

const T0 = Date.UTC(2026, 11, 12, 12);
const OFF = { SPOOLROOM_PRINTER_SYNC: "0" };

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

function product(brandName: string, material: string, line: string | null, colorName: string, extra: { storeHex?: string; netWeightG?: number; storeUrl?: string } = {}) {
  return createProduct(t.db, { brandName, material, line, colorName, netWeightG: extra.netWeightG ?? 1000, storeHex: extra.storeHex, storeUrl: extra.storeUrl });
}

/** Bambu PLA Matte Charcoal (#000000), Elegoo "PLA Matte" material in lower case with another hex, and three that must not match. */
function seed() {
  const bambu = product("Bambu Lab", "PLA", "PLA Matte", "Charcoal", { storeHex: "#000000", storeUrl: "https://us.store.bambulab.com/products/pla-matte?id=1" });
  const elegoo = product("Elegoo", "PLA Matte", null, "  charcoal ", { storeHex: "#2B2B2D", netWeightG: 750, storeUrl: "https://example.com/elegoo-matte-charcoal" });
  const basic = product("Bambu Lab", "PLA", "PLA Basic", "Charcoal", { storeHex: "#000000" }); // type PLA
  const plain = product("Polymaker", "PLA", null, "Charcoal"); // type PLA
  const petg = product("Sunlu", "PETG", "PETG Matte", "Charcoal"); // type PETG Matte
  return { bambu, elegoo, basic, plain, petg };
}

const openItems = () => t.db.select().from(shoppingItems).all().filter((r) => r.doneAt === null);
const openAlerts = () => t.db.select().from(alerts).all().filter((a) => a.clearedAt === null);

describe("matching by filament type + color name", () => {
  it("joins the same type and color across brands, case and spaces ignored, hex ignored", () => {
    const s = seed();
    expect(groupKeysOf({ material: "PLA", line: "PLA Matte", colorName: "Charcoal" })).toEqual({
      typeKey: "pla matte",
      colorKey: "charcoal",
      typeLabel: "PLA Matte",
      colorLabel: "Charcoal",
    });
    const g = createStapleGroup(t.db, { productId: s.bambu.id }, { minSealed: 2, minGrams: null });
    expect(g).toMatchObject({ typeLabel: "PLA Matte", colorLabel: "Charcoal", typeKey: "pla matte", colorKey: "charcoal" });
    const item = getStapleGroupItem(t.db, g.id)!;
    expect(item.products.map((p) => p.productId).sort()).toEqual([s.bambu.id, s.elegoo.id].sort());
    expect(item.label).toBe("PLA Matte Charcoal · any brand");
  });

  it("keeps PLA and PLA Matte apart (PLA Basic is plain PLA)", () => {
    const s = seed();
    const pla = createStapleGroup(t.db, { productId: s.basic.id }, { minSealed: 1, minGrams: null });
    expect(getStapleGroupItem(t.db, pla.id)!.products.map((p) => p.productId).sort()).toEqual([s.basic.id, s.plain.id].sort());
    expect(stapleGroupForProduct(t.db, s.bambu.id)!.item).toBeNull();
    expect(stapleGroupForProduct(t.db, s.plain.id)!.item!.groupId).toBe(pla.id);
  });

  it("leaves archived products and archived spools out", () => {
    const s = seed();
    createSpools(t.db, { productId: s.bambu.id, status: "sealed", quantity: 1 }, new Date(T0));
    const [gone] = createSpools(t.db, { productId: s.elegoo.id, status: "sealed", quantity: 2 }, new Date(T0));
    archiveSpool(t.db, gone.id, new Date(T0 + 1));
    const g = createStapleGroup(t.db, { productId: s.bambu.id }, { minSealed: 3, minGrams: null });
    expect(getStapleGroupItem(t.db, g.id)).toMatchObject({ sealed: 2, remainingG: 1750 });
    archiveProduct(t.db, s.elegoo.id);
    const after = getStapleGroupItem(t.db, g.id)!;
    expect(after.products.map((p) => p.productId)).toEqual([s.bambu.id]);
    expect(after).toMatchObject({ sealed: 1, remainingG: 1000 });
  });

  it("offers each type + color in use once, with its brands, for a new rule", () => {
    seed();
    const choices = stapleGroupChoices(t.db);
    expect(choices.find((c) => c.typeKey === "pla matte" && c.colorKey === "charcoal")).toMatchObject({ productCount: 2, brands: ["Bambu Lab", "Elegoo"], groupId: null });
    const g = createStapleGroup(t.db, { typeKey: "pla matte", colorKey: "charcoal" }, { minSealed: 1, minGrams: null });
    expect(stapleGroupChoices(t.db).find((c) => c.typeKey === "pla matte")!.groupId).toBe(g.id);
    expect(() => createStapleGroup(t.db, { typeKey: "pla matte", colorKey: "charcoal" }, { minSealed: 1, minGrams: null })).toThrow(/already/);
    expect(() => createStapleGroup(t.db, { typeKey: "pla", colorKey: "made up" }, { minSealed: 1, minGrams: null })).toThrow(/Pick a filament type/);
  });
});

describe("stock, suggestion and the shopping list", () => {
  it("sums sealed, in use, grams and ordered over the matching products (same rules as product staples)", () => {
    const s = seed();
    createSpools(t.db, { productId: s.bambu.id, status: "sealed" }, new Date(T0));
    createSpools(t.db, { productId: s.elegoo.id, status: "open", remainingG: 200 }, new Date(T0));
    createSpools(t.db, { productId: s.elegoo.id, status: "ordered" }, new Date(T0));
    createSpools(t.db, { productId: s.basic.id, status: "sealed", quantity: 3 }, new Date(T0)); // other type
    const g = createStapleGroup(t.db, { productId: s.bambu.id }, { minSealed: 2, minGrams: 500 });
    expect(getStapleGroupItem(t.db, g.id)).toMatchObject({
      sealed: 1,
      inUse: 1,
      remainingG: 1200,
      ordered: 1,
      orderedG: 750,
      low: true,
      sealedLow: true,
      gramsLow: false,
    });
  });

  it("suggests the product bought most recently, with its store link, and sizes the order by its net weight", () => {
    const s = seed();
    createSpools(t.db, { productId: s.bambu.id, status: "open", remainingG: 100 }, new Date(T0));
    createSpools(t.db, { productId: s.elegoo.id, status: "open", remainingG: 200 }, new Date(T0 + 60_000)); // bought later
    const g = createStapleGroup(t.db, { productId: s.bambu.id }, { minSealed: 0, minGrams: 2000 });
    evaluateAlerts(t.db, T0 + 120_000, { env: OFF });
    const [item] = openItems();
    // 1700 g missing / 750 g Elegoo spools -> 3 (never an assumed 1000 g).
    expect(item).toMatchObject({ source: "staple", subjectKey: `group:${g.id}`, productId: s.elegoo.id, title: "PLA Matte Charcoal · any brand", quantity: 3 });
    expect(openAlerts()).toEqual([expect.objectContaining({ subjectKey: `group:${g.id}`, title: "Low stock: PLA Matte Charcoal · any brand" })]);

    const needs = currentNeeds(t.db, T0);
    const need = needs.find((n) => n.subjectKey === `group:${g.id}`)!;
    expect(need.detail).toBe("300 g of 2,000 g");
    expect(need.suggestion).toEqual({
      groupId: g.id,
      buyLabel: "Elegoo PLA Matte charcoal",
      others: [{ productId: s.bambu.id, label: "Bambu Lab PLA Matte Charcoal", storeUrl: "https://us.store.bambulab.com/products/pla-matte?id=1" }],
    });
    const listed = listShopping(t.db, new Map([[need.subjectKey, need.detail]]), new Map([[need.subjectKey, need.suggestion!]]));
    expect(listed).toEqual([
      expect.objectContaining({
        storeUrl: "https://example.com/elegoo-matte-charcoal",
        swatch: { colorName: "charcoal", hex: "#2B2B2D" },
        suggestion: need.suggestion,
      }),
    ]);

    // A newer Bambu purchase: the item follows it (product, link, quantity by 1000 g).
    createSpools(t.db, { productId: s.bambu.id, status: "ordered" }, new Date(T0 + 300_000));
    evaluateAlerts(t.db, T0 + 300_000, { env: OFF });
    expect(openItems()).toEqual([expect.objectContaining({ productId: s.bambu.id, quantity: 1 })]);
  });

  it("keeps the alert but leaves the list while what is on order covers it", () => {
    const s = seed();
    createSpools(t.db, { productId: s.bambu.id, status: "sealed" }, new Date(T0));
    const g = createStapleGroup(t.db, { productId: s.bambu.id }, { minSealed: 2, minGrams: null });
    evaluateAlerts(t.db, T0, { env: OFF });
    expect(openItems().map((i) => i.subjectKey)).toEqual([`group:${g.id}`]);
    createSpools(t.db, { productId: s.elegoo.id, status: "ordered" }, new Date(T0 + 1000));
    evaluateAlerts(t.db, T0 + 1000, { env: OFF });
    expect(openItems()).toEqual([]);
    expect(openAlerts().map((a) => a.subjectKey)).toEqual([`group:${g.id}`]);
    expect(t.db.select().from(shoppingItems).all()).toEqual([expect.objectContaining({ doneReason: "restocked" })]);
  });

  it("applies a product's own rule and its any-brand rule both, each its own subject", () => {
    const s = seed();
    const [spool] = createSpools(t.db, { productId: s.bambu.id, status: "sealed" }, new Date(T0));
    setStaple(t.db, s.bambu.id, true, { minSealed: 1 });
    const g = createStapleGroup(t.db, { productId: s.bambu.id }, { minSealed: 2, minGrams: null });
    evaluateAlerts(t.db, T0, { env: OFF }); // quiet baseline
    // 1 sealed: the product rule (keep 1) is fine, the group (keep 2) is low.
    expect(openItems().map((i) => i.subjectKey)).toEqual([`group:${g.id}`]);
    changeSpoolStatus(t.db, spool.id, "open", new Date(T0 + 1000));
    const r = evaluateAlerts(t.db, T0 + 1000, { env: OFF });
    expect(r.opened.map((a) => a.subjectKey)).toEqual([`product:${s.bambu.id}`]);
    expect(openItems().map((i) => i.subjectKey).sort()).toEqual([`group:${g.id}`, `product:${s.bambu.id}`].sort());
    expect(openAlerts()).toHaveLength(2);
    // Product staples alone still feed listLowStock (the TV) unchanged.
    expect(listLowStock(t.db).map((l) => l.productId)).toEqual([s.bambu.id]);
    // Home lists both.
    const home = homeSummary(t.db, new Date(T0));
    expect(home.staples.map((x) => x.productId)).toEqual([s.bambu.id]);
    expect(home.stapleGroups.map((x) => x.groupId)).toEqual([g.id]);
  });

  it("a rule with no matching product left is low, buys nothing in particular, and removing it clears everything", () => {
    const s = seed();
    const g = createStapleGroup(t.db, { productId: s.petg.id }, { minSealed: 1, minGrams: null });
    archiveProduct(t.db, s.petg.id);
    evaluateAlerts(t.db, T0, { env: OFF });
    expect(openItems()).toEqual([expect.objectContaining({ subjectKey: `group:${g.id}`, productId: null, quantity: 1 })]);
    expect(currentNeeds(t.db, T0).find((n) => n.subjectKey === `group:${g.id}`)!.detail).toBe("0 sealed · keep 1 · no matching product in the catalog");
    deleteStapleGroup(t.db, g.id);
    evaluateAlerts(t.db, T0 + 1000, { env: OFF });
    expect(openItems()).toEqual([]);
    expect(openAlerts()).toEqual([]);
    expect(() => deleteStapleGroup(t.db, g.id)).toThrow(/doesn't exist/);
  });
});

describe("limits", () => {
  it("validates in the service and in the form parser", () => {
    const s = seed();
    expect(() => createStapleGroup(t.db, { productId: s.bambu.id }, { minSealed: 0, minGrams: null })).toThrow(/at least one limit/);
    expect(() => createStapleGroup(t.db, { productId: s.bambu.id }, { minSealed: 101, minGrams: null })).toThrow(/0 to 100/);
    expect(() => createStapleGroup(t.db, { productId: s.bambu.id }, { minSealed: 0, minGrams: 0.5 })).toThrow(/1 to 100,000/);
    const g = createStapleGroup(t.db, { productId: s.bambu.id }, { minSealed: 0, minGrams: 499.96 });
    expect(g.minGrams).toBe(500);
    expect(updateStapleGroup(t.db, g.id, { minSealed: 2, minGrams: null })).toMatchObject({ minSealed: 2, minGrams: null });
    expect(() => updateStapleGroup(t.db, 999, { minSealed: 2, minGrams: null })).toThrow(/doesn't exist/);

    expect(parseStapleLimits("2", "")).toEqual({ ok: true, minSealed: 2, minGrams: null, minDays: null });
    expect(parseStapleLimits("", "1,500 g")).toEqual({ ok: true, minSealed: 0, minGrams: 1500, minDays: null });
    expect(parseStapleLimits("0", "")).toMatchObject({ ok: false, field: "both" });
    expect(parseStapleLimits("1.5", "")).toMatchObject({ ok: false, field: "minSealed" });
    expect(parseStapleLimits("1", "abc")).toMatchObject({ ok: false, field: "minGrams" });
  });

  it("lists low rules first", () => {
    const s = seed();
    createSpools(t.db, { productId: s.basic.id, status: "sealed", quantity: 2 }, new Date(T0));
    const fine = createStapleGroup(t.db, { productId: s.basic.id }, { minSealed: 1, minGrams: null });
    const low = createStapleGroup(t.db, { productId: s.bambu.id }, { minSealed: 1, minGrams: null });
    expect(listStapleGroups(t.db).map((g) => [g.groupId, g.low])).toEqual([
      [low.id, true],
      [fine.id, false],
    ]);
  });
});

describe("backup", () => {
  it("round-trips the rules, and a backup from before 0011 restores with none", () => {
    const s = seed();
    const g = createStapleGroup(t.db, { productId: s.bambu.id }, { minSealed: 2, minGrams: 750 });
    const backup = exportBackup(t.db);
    expect(backup.tables.staple_groups).toEqual([
      expect.objectContaining({ id: g.id, type_key: "pla matte", color_key: "charcoal", type_label: "PLA Matte", color_label: "Charcoal", min_sealed: 2, min_grams: 750 }),
    ]);
    deleteStapleGroup(t.db, g.id);
    const counts = restoreBackup(t.db, parseBackup(JSON.parse(JSON.stringify(backup))));
    expect(counts.staple_groups).toBe(1);
    expect(getStapleGroupItem(t.db, g.id)).toMatchObject({ minSealed: 2, minGrams: 750, products: expect.any(Array) });

    const old = JSON.parse(JSON.stringify(backup));
    delete old.tables.staple_groups;
    expect(restoreBackup(t.db, parseBackup(old)).staple_groups).toBe(0);
    expect(t.db.select().from(stapleGroups).all()).toEqual([]);
  });
});
