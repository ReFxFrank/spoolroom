import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { brands, products, spools, usageEvents } from "@/db/schema/inventory";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import {
  archiveBrand,
  createBrand,
  deleteBrandIfUnused,
  findOrCreateBrand,
  listBrands,
  updateBrand,
} from "../brands";
import { InventoryError } from "../errors";
import {
  addAmsUnit,
  archiveLocation,
  createLocation,
  createPrinter,
  deleteLocationIfUnused,
  listLocationTree,
  listPrinters,
  locationOptions,
  removeAmsUnit,
  updateLocation,
  updatePrinter,
} from "../locations";
import {
  archiveProduct,
  createProduct,
  deleteProductIfUnused,
  duplicateProduct,
  getProductDetail,
  listMaterials,
  listProducts,
  productPickerItems,
  setStaple,
  updateProduct,
} from "../products";
import { matchProducts } from "../product-search";
import {
  attachSpools,
  computeTotalCents,
  createPurchase,
  deletePurchaseIfEmpty,
  getPurchaseDetail,
  listPurchases,
  receivePurchase,
  updatePurchase,
} from "../purchases";
import {
  bothPackagingGtins,
  getSettings,
  getStickyDefaults,
  markBothPackagingGtin,
  MAX_BOTH_PACKAGING_GTINS,
  rememberStickyDefaults,
  unmarkBothPackagingGtins,
  updateSettings,
} from "../settings";
import {
  buyAgainDefaults,
  changeSpoolStatus,
  createSpools,
  getSpoolDetail,
  listSpools,
  markDried,
  moveSpool,
  recordWeighIn,
  setRemainingManually,
  updateSpool,
} from "../spools";
import { homeSummary } from "../summary";
import { bambuBrand, bambuJadeWhite, polymakerTeal } from "./fixtures";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

function expectInventoryError(fn: () => unknown, code: InventoryError["code"], field?: string): InventoryError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(InventoryError);
    const err = e as InventoryError;
    expect(err.code).toBe(code);
    if (field !== undefined) expect(err.field).toBe(field);
    return err;
  }
  throw new Error("expected an InventoryError");
}

function events(spoolId: number) {
  return t.db.select().from(usageEvents).where(eq(usageEvents.spoolId, spoolId)).orderBy(usageEvents.id).all();
}

// ---------------------------------------------------------------------------

describe("brands", () => {
  it("creates, rejects duplicate names case-insensitively, archives and deletes unused", () => {
    const b = createBrand(t.db, { name: "eSUN", defaultEmptySpoolWeightG: "180" });
    expect(b.defaultEmptySpoolWeightG).toBe(180);
    expectInventoryError(() => createBrand(t.db, { name: "esun" }), "conflict", "name");
    expect(findOrCreateBrand(t.db, "ESUN").id).toBe(b.id);
    expectInventoryError(() => createBrand(t.db, { name: "  " }), "invalid", "name");

    const other = createBrand(t.db, { name: "Sunlu" });
    expectInventoryError(() => updateBrand(t.db, other.id, { name: "ESun" }), "conflict", "name");
    expect(updateBrand(t.db, other.id, { website: "https://sunlu.com" }).website).toBe("https://sunlu.com");

    archiveBrand(t.db, other.id);
    expect(listBrands(t.db).map((x) => x.name)).toEqual(["eSUN"]);
    expect(listBrands(t.db, { includeArchived: true })).toHaveLength(2);
    deleteBrandIfUnused(t.db, other.id);
    expect(listBrands(t.db, { includeArchived: true })).toHaveLength(1);
  });

  it("refuses to delete a brand with products", () => {
    const { brand } = polymakerTeal(t.db);
    expectInventoryError(() => deleteBrandIfUnused(t.db, brand.id), "restricted");
  });
});

describe("products", () => {
  it("quick-adds a third-party product with only the four required fields", () => {
    const p = createProduct(t.db, { brandName: "Overture", material: "PETG", colorName: "Space Grey", netWeightG: "1000" });
    expect(p).toMatchObject({
      material: "PETG",
      colorName: "Space Grey",
      netWeightG: 1000,
      bambuColorCode: null,
      storeHex: null,
      colorHexes: [],
      format: "spool",
      diameterMm: 1.75,
      dataSource: "manual",
    });
    expect(t.db.select().from(brands).where(eq(brands.id, p.brandId)).get()?.name).toBe("Overture");
    // A second quick add reuses the brand.
    const p2 = createProduct(t.db, { brandName: "overture", material: "PLA", colorName: "Black", netWeightG: 1000 });
    expect(p2.brandId).toBe(p.brandId);
  });

  it("fills storeHex and colorHexes from each other", () => {
    const brand = bambuBrand(t.db);
    const a = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: "Red", netWeightG: 1000, storeHex: "c12e1f" });
    expect(a.colorHexes).toEqual(["#C12E1F"]);
    const b = createProduct(t.db, {
      brandId: brand.id,
      material: "PLA",
      colorName: "Dawn Radiance",
      netWeightG: 1000,
      colorHexes: ["#F4A9A8", "#B3D9F2"],
    });
    expect(b.storeHex).toBe("#F4A9A8");
  });

  it("validates brand existence and temperatures", () => {
    expectInventoryError(
      () => createProduct(t.db, { brandId: 999, material: "PLA", colorName: "X", netWeightG: 1000 }),
      "invalid",
      "brandId",
    );
    const brand = bambuBrand(t.db);
    expectInventoryError(
      () =>
        createProduct(t.db, {
          brandId: brand.id,
          material: "PLA",
          colorName: "X",
          netWeightG: 1000,
          nozzleTempMinC: 230,
          nozzleTempMaxC: 190,
        }),
      "invalid",
      "nozzleTempMaxC",
    );
  });

  it("marks imported rows locally edited on update", () => {
    const brand = bambuBrand(t.db);
    const seeded = t.db
      .insert(products)
      .values({ brandId: brand.id, material: "PLA", colorName: "Seeded", netWeightG: 1000, dataSource: "bambu_seed", sourceRef: "x" })
      .returning()
      .get();
    const now = new Date("2026-12-11T12:00:00Z");
    expect(updateProduct(t.db, seeded.id, { colorName: "Renamed" }, now).locallyEditedAt).toEqual(now);
    const manual = bambuJadeWhite(t.db, brand.id);
    expect(updateProduct(t.db, manual.id, { colorName: "Jade" }).locallyEditedAt).toBeNull();
  });

  it("duplicates and changes color without copying color-specific identifiers", () => {
    const src = bambuJadeWhite(t.db);
    const dup = duplicateProduct(t.db, src.id, { colorName: "Jade Black", storeHex: "#000000" });
    expect(dup).toMatchObject({
      brandId: src.brandId,
      line: "PLA Basic",
      material: "PLA",
      colorName: "Jade Black",
      storeHex: "#000000",
      colorHexes: ["#000000"],
      bambuColorCode: null,
      amsHex: null,
      storeUrl: null,
      netWeightG: 1000,
      emptySpoolWeightG: 250,
      dataSource: "manual",
    });
    expect(dup.id).not.toBe(src.id);
  });

  it("RESTRICTs deleting a product with spools; archives instead", () => {
    const p = bambuJadeWhite(t.db);
    createSpools(t.db, { productId: p.id });
    expectInventoryError(() => deleteProductIfUnused(t.db, p.id), "restricted");
    // The database itself refuses too.
    expect(() => t.db.delete(products).where(eq(products.id, p.id)).run()).toThrow(/FOREIGN KEY/);
    archiveProduct(t.db, p.id);
    expect(listProducts(t.db)).toHaveLength(0);
    expect(listProducts(t.db, { includeArchived: true })).toHaveLength(1);
    // New spools of an archived product are refused.
    expectInventoryError(() => createSpools(t.db, { productId: p.id }), "invalid", "productId");

    const unused = createProduct(t.db, { brandId: p.brandId, material: "PLA", colorName: "Unused", netWeightG: 1000 });
    deleteProductIfUnused(t.db, unused.id);
    expect(getProductDetail(t.db, unused.id)).toBeNull();
  });

  it("lists with stock counts, staples, materials and search", () => {
    const jade = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    createSpools(t.db, { productId: jade.id, quantity: 2 });
    createSpools(t.db, { productId: jade.id, status: "open", fill: "half" });
    createSpools(t.db, { productId: teal.id, status: "ordered" });
    setStaple(t.db, jade.id, true, { minSealed: 3 });

    const list = listProducts(t.db);
    const j = list.find((p) => p.id === jade.id)!;
    expect(j.counts.sealed).toBe(2);
    expect(j.counts.open).toBe(1);
    expect(j.inStock).toBe(3);
    expect(j.gramsOnHand).toBe(2500);
    expect(j.isStaple).toBe(true);
    expect(j.minSealed).toBe(3);
    expect(list.find((p) => p.id === teal.id)!.inStock).toBe(0);

    expect(listProducts(t.db, { q: "polymaker teal" }).map((p) => p.id)).toEqual([teal.id]);
    expect(listProducts(t.db, { material: "pla" })).toHaveLength(2);
    expect(listMaterials(t.db)).toEqual(["PLA"]);

    setStaple(t.db, jade.id, false);
    expect(getProductDetail(t.db, jade.id)!.isStaple).toBe(false);
  });

  it("product picker search: 'pla basic jade', '10100', brand only, third-party", () => {
    const jade = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    const items = productPickerItems(t.db);
    expect(matchProducts(items, "pla basic jade").map((i) => i.id)).toEqual([jade.id]);
    expect(matchProducts(items, "10100").map((i) => i.id)).toEqual([jade.id]);
    expect(matchProducts(items, "bambu").map((i) => i.id)).toEqual([jade.id]);
    expect(matchProducts(items, "polymaker").map((i) => i.id)).toEqual([teal.id]);
    expect(matchProducts(items, "teal pla").map((i) => i.id)).toEqual([teal.id]);
    expect(items.find((i) => i.id === teal.id)!.label).toBe("Polymaker PLA Teal");
  });

  it("product detail has price history and resolved empty spool weight", () => {
    const { product, brand } = polymakerTeal(t.db);
    createSpools(t.db, { productId: product.id, pricePaidCents: "21.99", orderedAt: new Date(2026, 9, 1) });
    createSpools(t.db, { productId: product.id, pricePaidCents: 2399, orderedAt: new Date(2026, 10, 1) });
    const d = getProductDetail(t.db, product.id)!;
    expect(d.brand.id).toBe(brand.id);
    expect(d.lastPricePaidCents).toBe(2399);
    expect(d.priceHistory.map((p) => p.cents)).toEqual([2399, 2199]);
    expect(d.emptySpoolWeightG).toBe(140);
    expect(d.emptySpoolWeightSource).toBe("brand");
  });
});

describe("spools", () => {
  it("allocates contiguous codes S-0001.. inside one transaction (quantity 20)", () => {
    const p = bambuJadeWhite(t.db);
    const created = createSpools(t.db, { productId: p.id, quantity: 20, fill: "three_quarters" });
    expect(created.map((s) => s.code)).toEqual(Array.from({ length: 20 }, (_, i) => `S-${String(i + 1).padStart(4, "0")}`));
    expect(created.every((s) => s.remainingG === 750 && s.remainingSource === "estimate" && s.initialNetG === 1000)).toBe(true);
    const next = createSpools(t.db, { productId: p.id });
    expect(next[0].code).toBe("S-0021");
    // One "initial" usage event per spool.
    const initial = t.db.select().from(usageEvents).where(eq(usageEvents.kind, "initial")).all();
    expect(initial).toHaveLength(21);
    expect(initial[0]).toMatchObject({ remainingG: 750, note: "Starting fill ¾" });
  });

  it("allocates after the highest seq, even with gaps", () => {
    const p = bambuJadeWhite(t.db);
    t.db.insert(spools).values({ seq: 41, code: "S-0041", productId: p.id, initialNetG: 1000, remainingG: 1000 }).run();
    expect(createSpools(t.db, { productId: p.id, quantity: 2 }).map((s) => s.code)).toEqual(["S-0042", "S-0043"]);
  });

  it("rolls back a whole batch on failure (no half-created batches, no burned codes)", () => {
    const p = bambuJadeWhite(t.db);
    expectInventoryError(() => createSpools(t.db, { productId: p.id, quantity: 5, locationId: 999 }), "invalid", "locationId");
    expect(t.db.select().from(spools).all()).toHaveLength(0);
    expect(createSpools(t.db, { productId: p.id })[0].code).toBe("S-0001");
  });

  it("supports every fill level, explicit remaining and statuses", () => {
    const p = bambuJadeWhite(t.db);
    const [full] = createSpools(t.db, { productId: p.id, fill: "full" });
    const [quarter] = createSpools(t.db, { productId: p.id, fill: "quarter", status: "open" });
    const [manual] = createSpools(t.db, { productId: p.id, remainingG: "312.46", status: "loaded" });
    const now = new Date("2026-12-11T10:00:00Z");
    const [ordered] = createSpools(t.db, { productId: p.id, status: "ordered" }, now);
    expect(full.remainingG).toBe(1000);
    expect(quarter).toMatchObject({ remainingG: 250, status: "open" });
    expect(manual).toMatchObject({ remainingG: 312.5, remainingSource: "manual", status: "loaded" });
    expect(ordered.orderedAt).toEqual(now);
    expect(full.receivedAt).toBeNull();
  });

  it("records a weigh-in: event with gross and delta, remaining/source/updatedAt on the spool", () => {
    const p = bambuJadeWhite(t.db);
    const [s] = createSpools(t.db, { productId: p.id, status: "open" });
    const at = new Date("2026-12-11T18:00:00Z");
    const r = recordWeighIn(t.db, { spoolId: s.id, grossG: "862.4", note: "after benchy" }, at);
    expect(r).toMatchObject({ remainingG: 612.4, gramsDelta: -387.6, warnings: [], emptySpoolG: 250 });
    const updated = t.db.select().from(spools).where(eq(spools.id, s.id)).get()!;
    expect(updated).toMatchObject({ remainingG: 612.4, remainingSource: "weigh_in", remainingUpdatedAt: at });
    const ev = events(s.id).at(-1)!;
    expect(ev).toMatchObject({ kind: "weigh_in", grossG: 862.4, gramsDelta: -387.6, remainingG: 612.4, note: "after benchy" });
  });

  it("weighs a third-party spool using the brand's default empty weight", () => {
    const { product } = polymakerTeal(t.db, { brandEmptyWeight: 140 });
    const [s] = createSpools(t.db, { productId: product.id, status: "open" });
    const r = recordWeighIn(t.db, { spoolId: s.id, grossG: 640 });
    expect(r.remainingG).toBe(500);
    expect(r.emptySpoolG).toBe(140);
  });

  it("asks for the empty spool weight when none is known, and can save it to the product or brand", () => {
    const { product, brand } = polymakerTeal(t.db, { brandEmptyWeight: null });
    const [s] = createSpools(t.db, { productId: product.id, status: "open" });
    const err = expectInventoryError(() => recordWeighIn(t.db, { spoolId: s.id, grossG: 900 }), "invalid", "emptySpoolG");
    expect(err.message).toContain("empty spool weight");
    expect(events(s.id)).toHaveLength(1); // only the initial event

    recordWeighIn(t.db, { spoolId: s.id, grossG: 900, emptySpoolG: 155, saveEmptySpoolWeightTo: "brand" });
    expect(t.db.select().from(brands).where(eq(brands.id, brand.id)).get()!.defaultEmptySpoolWeightG).toBe(155);
    expect(recordWeighIn(t.db, { spoolId: s.id, grossG: 855 }).remainingG).toBe(700);

    recordWeighIn(t.db, { spoolId: s.id, grossG: 800, emptySpoolG: 160, saveEmptySpoolWeightTo: "product" });
    expect(t.db.select().from(products).where(eq(products.id, product.id)).get()!.emptySpoolWeightG).toBe(160);
    expect(recordWeighIn(t.db, { spoolId: s.id, grossG: 760 }).emptySpoolG).toBe(160);
  });

  it("returns weigh-in warnings and clamps below-empty readings at 0", () => {
    const p = bambuJadeWhite(t.db);
    const [s] = createSpools(t.db, { productId: p.id, status: "open", remainingG: 300 });
    const below = recordWeighIn(t.db, { spoolId: s.id, grossG: 200 });
    expect(below.remainingG).toBe(0);
    expect(below.warnings).toHaveLength(1);
    const gained = recordWeighIn(t.db, { spoolId: s.id, grossG: 650 });
    expect(gained.warnings.join(" ")).toContain("gained");
  });

  it("refuses illegal status moves and stamps dates on legal ones", () => {
    const p = bambuJadeWhite(t.db);
    const [s] = createSpools(t.db, { productId: p.id, status: "ordered" });
    expectInventoryError(() => changeSpoolStatus(t.db, s.id, "empty"), "invalid", "status");
    expectInventoryError(() => changeSpoolStatus(t.db, s.id, "bogus" as never), "invalid");
    const d1 = new Date("2026-12-01T10:00:00Z");
    expect(changeSpoolStatus(t.db, s.id, "sealed", d1).receivedAt).toEqual(d1);
    const d2 = new Date("2026-12-02T10:00:00Z");
    const opened = changeSpoolStatus(t.db, s.id, "open", d2);
    expect(opened).toMatchObject({ status: "open", receivedAt: d1, openedAt: d2 });
    expectInventoryError(() => changeSpoolStatus(t.db, s.id, "sealed"), "invalid", "status");
  });

  it("mark empty writes a manual event; undo restores the previous grams", () => {
    const p = bambuJadeWhite(t.db);
    const [s] = createSpools(t.db, { productId: p.id, status: "open", remainingG: 42.5 });
    const emptied = changeSpoolStatus(t.db, s.id, "empty");
    expect(emptied).toMatchObject({ status: "empty", remainingG: 0, remainingSource: "manual" });
    expect(emptied.emptiedAt).not.toBeNull();
    expect(events(s.id).at(-1)).toMatchObject({ kind: "manual", gramsDelta: -42.5, remainingG: 0, note: "Marked empty" });

    const back = changeSpoolStatus(t.db, s.id, "open");
    expect(back).toMatchObject({ status: "open", remainingG: 42.5, emptiedAt: null });
    expect(events(s.id).at(-1)).toMatchObject({ kind: "manual", gramsDelta: 42.5, remainingG: 42.5 });
  });

  it("archives without deleting and restores", () => {
    const p = bambuJadeWhite(t.db);
    const [s] = createSpools(t.db, { productId: p.id, status: "open" });
    changeSpoolStatus(t.db, s.id, "empty");
    const archived = changeSpoolStatus(t.db, s.id, "archived");
    expect(archived.archivedAt).not.toBeNull();
    expect(t.db.select().from(spools).all()).toHaveLength(1);
    expect(listSpools(t.db)).toHaveLength(0);
    expect(listSpools(t.db, { status: ["archived"] })).toHaveLength(1);
    expectInventoryError(() => recordWeighIn(t.db, { spoolId: s.id, grossG: 300 }), "invalid");
    const restored = changeSpoolStatus(t.db, s.id, "empty");
    expect(restored.archivedAt).toBeNull();
  });

  it("moving into an AMS slot loads the spool; moving to a shelf unloads it", () => {
    const p = bambuJadeWhite(t.db);
    const printer = createPrinter(t.db, { name: "P1S", model: "P1S" });
    const { slots } = addAmsUnit(t.db, { printerId: printer.id, kind: "ams" });
    const shelf = createLocation(t.db, { name: "Shelf A", type: "shelf" });
    const [s] = createSpools(t.db, { productId: p.id, status: "sealed", receivedAt: new Date(2026, 10, 1) });

    const loaded = moveSpool(t.db, s.id, slots[1].id);
    expect(loaded).toMatchObject({ status: "loaded", locationId: slots[1].id, lastSlotLocationId: slots[1].id });
    expect(loaded.openedAt).not.toBeNull();
    const view = listPrinters(t.db)[0].units[0].slots[1];
    expect(view.spool?.code).toBe(s.code);
    expect(listSpools(t.db, { printerId: printer.id }).map((x) => x.id)).toEqual([s.id]);

    const unloaded = moveSpool(t.db, s.id, shelf.id);
    expect(unloaded).toMatchObject({ status: "open", locationId: shelf.id, lastSlotLocationId: slots[1].id });
    expect(listSpools(t.db, { printerId: printer.id })).toHaveLength(0);
    expectInventoryError(() => moveSpool(t.db, s.id, 999), "invalid", "locationId");
  });

  it("keeps status and printer slot consistent: leaving 'loaded' frees the slot", () => {
    const p = bambuJadeWhite(t.db);
    const printer = createPrinter(t.db, { name: "P1S", model: "P1S" });
    const { slots } = addAmsUnit(t.db, { printerId: printer.id, kind: "ams" });
    const slot = slots[0];
    for (const to of ["open", "empty", "archived"] as const) {
      const [s] = createSpools(t.db, { productId: p.id, status: "sealed" });
      expect(moveSpool(t.db, s.id, slot.id).status).toBe("loaded");
      const after = changeSpoolStatus(t.db, s.id, to);
      expect(after).toMatchObject({ status: to, locationId: null, lastSlotLocationId: slot.id });
      expect(listPrinters(t.db)[0].units[0].slots[0].spool).toBeNull();
    }
  });

  it("a printer slot holds one spool: moves, adds and wrong statuses are refused", () => {
    const p = polymakerTeal(t.db).product; // third-party works the same
    const printer = createPrinter(t.db, { name: "P1S", model: "P1S" });
    const { slots } = addAmsUnit(t.db, { printerId: printer.id, kind: "ams" });
    const [a, b] = createSpools(t.db, { productId: p.id, quantity: 2, status: "sealed" });
    moveSpool(t.db, a.id, slots[0].id);
    const err = expectInventoryError(() => moveSpool(t.db, b.id, slots[0].id), "conflict", "locationId");
    expect(err.message).toContain(a.code);
    expect(getSpoolDetail(t.db, b.code)!.spool.locationId).toBeNull();
    // Moving within the same slot is a no-op, not a conflict.
    expect(moveSpool(t.db, a.id, slots[0].id).locationId).toBe(slots[0].id);

    // Add form / count mode: quantity 1, empty slot, never "ordered"; sealed/open become loaded.
    expectInventoryError(() => createSpools(t.db, { productId: p.id, quantity: 5, locationId: slots[1].id }), "invalid", "quantity");
    expectInventoryError(() => createSpools(t.db, { productId: p.id, locationId: slots[0].id }), "conflict", "locationId");
    expectInventoryError(
      () => createSpools(t.db, { productId: p.id, status: "ordered", locationId: slots[1].id }),
      "invalid",
      "status",
    );
    const [c] = createSpools(t.db, { productId: p.id, status: "sealed", locationId: slots[1].id });
    expect(c).toMatchObject({ status: "loaded", locationId: slots[1].id, lastSlotLocationId: slots[1].id });

    // Ordered, empty and archived spools can't be moved into a slot.
    const [ordered] = createSpools(t.db, { productId: p.id, status: "ordered" });
    expectInventoryError(() => moveSpool(t.db, ordered.id, slots[2].id), "invalid", "locationId");
    const [emptied] = createSpools(t.db, { productId: p.id, status: "open" });
    changeSpoolStatus(t.db, emptied.id, "empty");
    expectInventoryError(() => moveSpool(t.db, emptied.id, slots[2].id), "invalid", "locationId");
    // A spool in another slot moves over.
    expect(moveSpool(t.db, c.id, slots[2].id)).toMatchObject({ status: "loaded", locationId: slots[2].id });
  });

  it("restoring an emptied spool from the archive clears the emptied date and brings back its grams", () => {
    const p = bambuJadeWhite(t.db);
    const [s] = createSpools(t.db, { productId: p.id, status: "open", remainingG: 120 });
    changeSpoolStatus(t.db, s.id, "empty");
    changeSpoolStatus(t.db, s.id, "archived");
    const open = changeSpoolStatus(t.db, s.id, "open");
    expect(open).toMatchObject({ status: "open", emptiedAt: null, archivedAt: null, remainingG: 120 });

    const [s2] = createSpools(t.db, { productId: p.id, status: "open", remainingG: 50 });
    changeSpoolStatus(t.db, s2.id, "empty");
    changeSpoolStatus(t.db, s2.id, "archived");
    const sealed = changeSpoolStatus(t.db, s2.id, "sealed");
    expect(sealed).toMatchObject({
      status: "sealed",
      emptiedAt: null,
      openedAt: null,
      remainingG: p.netWeightG,
      remainingSource: "estimate",
    });
    expect(events(s2.id).at(-1)).toMatchObject({ kind: "manual", remainingG: p.netWeightG, note: "Restored as sealed" });
  });

  it("a refill never inherits the brand's spool weight", () => {
    const { product, brand } = polymakerTeal(t.db, { brandEmptyWeight: 250 });
    t.db.update(products).set({ format: "refill", emptySpoolWeightG: null }).where(eq(products.id, product.id)).run();
    const [s] = createSpools(t.db, { productId: product.id, status: "open" });
    expect(getSpoolDetail(t.db, s.code)).toMatchObject({ emptySpoolWeightG: null, emptySpoolWeightSource: null });
    expectInventoryError(() => recordWeighIn(t.db, { spoolId: s.id, grossG: 1000 }), "invalid", "emptySpoolG");
    expect(recordWeighIn(t.db, { spoolId: s.id, grossG: 1000, emptySpoolG: 0 }).remainingG).toBe(1000);
    expect(brand.defaultEmptySpoolWeightG).toBe(250);
  });

  it("updates spool fields and fixes a mis-picked product", () => {
    const jade = bambuJadeWhite(t.db);
    const small = createProduct(t.db, { brandId: jade.brandId, material: "PLA", colorName: "Mini", netWeightG: 500 });
    const [s] = createSpools(t.db, { productId: jade.id, fill: "half" });
    const u = updateSpool(t.db, s.id, { productId: small.id, pricePaidCents: "12.50", notes: "  gift  ", batchNumber: "" });
    expect(u).toMatchObject({ productId: small.id, initialNetG: 500, remainingG: 250, pricePaidCents: 1250, notes: "gift", batchNumber: null });
    expect(markDried(t.db, s.id, new Date(2026, 11, 1)).driedAt).toEqual(new Date(2026, 11, 1));
    const m = setRemainingManually(t.db, { spoolId: s.id, remainingG: 100 });
    expect(m).toMatchObject({ remainingG: 100, gramsDelta: -150 });
  });

  it("lists with filters, search and sorts; detail by code is case-insensitive", () => {
    const jade = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    const garage = createLocation(t.db, { name: "Garage", type: "shelf" });
    const box = createLocation(t.db, { name: "Dry box 2", type: "dry_box", parentId: garage.id });
    createSpools(t.db, { productId: jade.id, quantity: 2, locationId: box.id });
    createSpools(t.db, { productId: teal.id, status: "open", remainingG: 100, batchNumber: "LOT-77" });

    expect(listSpools(t.db)).toHaveLength(3);
    expect(listSpools(t.db, { locationId: garage.id })).toHaveLength(2); // includes child locations
    expect(listSpools(t.db, { brandId: teal.brandId })).toHaveLength(1);
    expect(listSpools(t.db, { colorFamily: "white" })).toHaveLength(2);
    expect(listSpools(t.db, { q: "lot-77" })).toHaveLength(1);
    expect(listSpools(t.db, { q: "garage jade" })).toHaveLength(2);
    expect(listSpools(t.db, { q: "s0003" })).toHaveLength(1);
    expect(listSpools(t.db, { status: ["open"] }).map((s) => s.code)).toEqual(["S-0003"]);
    expect(listSpools(t.db, { sort: "remaining_asc" })[0].code).toBe("S-0003");
    expect(listSpools(t.db, { sort: "code" }).map((s) => s.code)).toEqual(["S-0001", "S-0002", "S-0003"]);
    expect(listSpools(t.db, { low: true }).map((s) => s.code)).toEqual(["S-0003"]);
    expect(listSpools(t.db, { low: true, status: ["sealed"] })).toHaveLength(0);

    const item = listSpools(t.db, { sort: "code" })[0];
    expect(item.locationLabel).toBe("Garage › Dry box 2");
    expect(item.productLabel).toBe("Bambu Lab PLA Basic Jade White");

    const d = getSpoolDetail(t.db, "s-1")!;
    expect(d.spool.code).toBe("S-0001");
    expect(d.location?.label).toBe("Garage › Dry box 2");
    expect(d.allowedNextStatuses).toEqual(["open", "loaded", "archived"]);
    expect(d.emptySpoolWeightSource).toBe("product");
    expect(d.usageEvents[0].kind).toBe("initial");
    expect(getSpoolDetail(t.db, "S-9999")).toBeNull();
    expect(getSpoolDetail(t.db, "nonsense")).toBeNull();
  });

  it("buy again prefills product, last price, vendor and a shelf location", () => {
    const p = bambuJadeWhite(t.db);
    const shelf = createLocation(t.db, { name: "Shelf", type: "shelf" });
    const purchase = createPurchase(t.db, { vendor: "Bambu Lab store", orderNumber: "A1" });
    const [s] = createSpools(t.db, { productId: p.id, pricePaidCents: 1899, purchaseId: purchase.id, locationId: shelf.id });
    expect(buyAgainDefaults(t.db, s.code)).toEqual({
      productId: p.id,
      quantity: 1,
      status: "ordered",
      pricePaidCents: 1899,
      vendor: "Bambu Lab store",
      locationId: shelf.id,
    });
    expect(buyAgainDefaults(t.db, "S-0404")).toBeNull();
  });
});

describe("locations and printers", () => {
  it("builds a tree with counts and full-path options", () => {
    const garage = createLocation(t.db, { name: "Garage", type: "shelf" });
    const box = createLocation(t.db, { name: "Dry box 2", type: "dry_box", parentId: garage.id });
    const p = bambuJadeWhite(t.db);
    createSpools(t.db, { productId: p.id, quantity: 3, locationId: box.id });
    const tree = listLocationTree(t.db);
    expect(tree).toHaveLength(1);
    expect(tree[0]).toMatchObject({ name: "Garage", spoolCount: 0, totalSpoolCount: 3 });
    expect(tree[0].children[0]).toMatchObject({ name: "Dry box 2", spoolCount: 3, label: "Garage › Dry box 2" });
    expect(locationOptions(t.db).map((o) => o.label)).toEqual(["Garage", "Garage › Dry box 2"]);
  });

  it("rejects parent cycles and self-parenting", () => {
    const a = createLocation(t.db, { name: "A", type: "shelf" });
    const b = createLocation(t.db, { name: "B", type: "shelf", parentId: a.id });
    const c = createLocation(t.db, { name: "C", type: "shelf", parentId: b.id });
    expectInventoryError(() => updateLocation(t.db, a.id, { parentId: c.id }), "invalid", "parentId");
    expectInventoryError(() => updateLocation(t.db, a.id, { parentId: a.id }), "invalid", "parentId");
    expect(updateLocation(t.db, c.id, { parentId: a.id }).parentId).toBe(a.id);
    expectInventoryError(() => createLocation(t.db, { name: "X", type: "ams_slot" }), "invalid", "type");
  });

  it("archives only empty locations and deletes only unused ones", () => {
    const box = createLocation(t.db, { name: "Box", type: "dry_box" });
    const p = bambuJadeWhite(t.db);
    const [s] = createSpools(t.db, { productId: p.id, locationId: box.id });
    expectInventoryError(() => archiveLocation(t.db, box.id), "restricted");
    expectInventoryError(() => deleteLocationIfUnused(t.db, box.id), "restricted");
    moveSpool(t.db, s.id, null);
    expect(archiveLocation(t.db, box.id).archivedAt).not.toBeNull();
    expect(locationOptions(t.db)).toHaveLength(0);
    expectInventoryError(() => moveSpool(t.db, s.id, box.id), "invalid", "locationId");
    // A parent with a live child can't be archived.
    const room = createLocation(t.db, { name: "Room", type: "shelf" });
    createLocation(t.db, { name: "Rack", type: "shelf", parentId: room.id });
    expectInventoryError(() => archiveLocation(t.db, room.id), "restricted");
    expectInventoryError(() => deleteLocationIfUnused(t.db, room.id), "restricted");
  });

  it("deletes a location nothing references", () => {
    const box = createLocation(t.db, { name: "Box", type: "dry_box" });
    deleteLocationIfUnused(t.db, box.id);
    expect(listLocationTree(t.db, { includeArchived: true })).toHaveLength(0);
  });

  it("adding an AMS unit creates one slot location per tray, named by printer", () => {
    const printer = createPrinter(t.db, { name: "P1S", model: "P1S", serial: "01P00A000000001" });
    const ams = addAmsUnit(t.db, { printerId: printer.id, kind: "ams" });
    expect(ams.unit).toMatchObject({ unitIndex: 0, trayCount: 4 });
    expect(ams.slots.map((s) => s.name)).toEqual(["P1S · AMS 1 · Slot 1", "P1S · AMS 1 · Slot 2", "P1S · AMS 1 · Slot 3", "P1S · AMS 1 · Slot 4"]);
    expect(ams.slots.every((s) => s.type === "ams_slot" && s.printerId === printer.id)).toBe(true);
    const second = addAmsUnit(t.db, { printerId: printer.id, kind: "ams" });
    expect(second.unit.unitIndex).toBe(1);
    const ext = addAmsUnit(t.db, { printerId: printer.id, kind: "external" });
    expect(ext.slots).toHaveLength(1);
    expect(ext.slots[0]).toMatchObject({ type: "external_holder", name: "P1S · External" });
    expectInventoryError(() => addAmsUnit(t.db, { printerId: printer.id, kind: "ams", unitIndex: 0 }), "conflict", "unitIndex");
    expectInventoryError(() => createPrinter(t.db, { name: "Other", serial: "01P00A000000001" }), "conflict", "serial");

    updatePrinter(t.db, printer.id, { name: "Workshop P1S" });
    const view = listPrinters(t.db)[0];
    expect(view.units.map((u) => u.displayName)).toEqual(["AMS 1", "AMS 2", "External"]);
    expect(view.units[0].slots[0].location.name).toBe("Workshop P1S · AMS 1 · Slot 1");
    expect(locationOptions(t.db)).toHaveLength(9);
  });

  it("removes an AMS unit only when its slots are empty", () => {
    const printer = createPrinter(t.db, { name: "A1 mini", model: "A1 mini" });
    const { unit, slots } = addAmsUnit(t.db, { printerId: printer.id, kind: "ams_lite" });
    const p = bambuJadeWhite(t.db);
    const [s] = createSpools(t.db, { productId: p.id, locationId: slots[0].id });
    expectInventoryError(() => removeAmsUnit(t.db, unit.id), "restricted");
    moveSpool(t.db, s.id, null);
    removeAmsUnit(t.db, unit.id);
    expect(listPrinters(t.db)[0].units).toHaveLength(0);
    // The spool survives; its last-slot link is cleared by the FK.
    expect(t.db.select().from(spools).where(eq(spools.id, s.id)).get()!.lastSlotLocationId).toBeNull();
  });
});

describe("purchases", () => {
  it("computes totals: entered total, then subtotal math, then spool prices", () => {
    expect(computeTotalCents({ subtotalCents: 5000, shippingCents: 500, taxCents: 400, discountCents: 1000, totalCents: 4321 })).toBe(4321);
    expect(computeTotalCents({ subtotalCents: 5000, shippingCents: 500, taxCents: 400, discountCents: 1000, totalCents: null })).toBe(4900);
    expect(computeTotalCents({ subtotalCents: null, shippingCents: 500, taxCents: 0, discountCents: 0, totalCents: null }, 3998)).toBe(4498);
    expect(computeTotalCents({ subtotalCents: null, shippingCents: 0, taxCents: 0, discountCents: 0, totalCents: null })).toBeNull();
    expect(computeTotalCents({ subtotalCents: 100, shippingCents: 0, taxCents: 0, discountCents: 500, totalCents: null })).toBe(0);
  });

  it("creates, attaches, receives and protects purchases with spools", () => {
    const p = bambuJadeWhite(t.db);
    const purchase = createPurchase(t.db, {
      vendor: "Bambu Lab store",
      orderNumber: "US-1001",
      orderedAt: "2026-12-01",
      shippingCents: "4.99",
      taxCents: "3.20",
    });
    expect(purchase.currency).toBe("USD");
    expectInventoryError(() => createPurchase(t.db, { vendor: "Bambu Lab store", orderNumber: "US-1001" }), "conflict", "orderNumber");

    const ordered = createSpools(t.db, { productId: p.id, quantity: 2, status: "ordered", pricePaidCents: 1999 });
    attachSpools(t.db, purchase.id, ordered.map((s) => s.id));
    expectInventoryError(() => attachSpools(t.db, purchase.id, [999]), "invalid", "spoolIds");

    let detail = getPurchaseDetail(t.db, purchase.id)!;
    expect(detail.totals).toMatchObject({ spoolsTotalCents: 3998, totalCents: 3998 + 499 + 320, totalSource: "spools" });
    expect(detail.orderedCount).toBe(2);
    expect(listPurchases(t.db)[0]).toMatchObject({ spoolCount: 2, spoolsTotalCents: 3998, computedTotalCents: 4817 });

    const at = new Date("2026-12-05T12:00:00Z");
    expect(receivePurchase(t.db, purchase.id, at)).toBe(2);
    detail = getPurchaseDetail(t.db, purchase.id)!;
    expect(detail.purchase.receivedAt).toEqual(at);
    expect(detail.spools.every((s) => s.status === "sealed" && s.receivedAt?.getTime() === at.getTime())).toBe(true);
    expect(receivePurchase(t.db, purchase.id)).toBe(0);

    updatePurchase(t.db, purchase.id, { totalCents: "50.00" });
    expect(getPurchaseDetail(t.db, purchase.id)!.totals).toMatchObject({ totalCents: 5000, totalSource: "entered" });

    expectInventoryError(() => deletePurchaseIfEmpty(t.db, purchase.id), "restricted");
    const empty = createPurchase(t.db, { vendor: "Micro Center" });
    deletePurchaseIfEmpty(t.db, empty.id);
    expect(listPurchases(t.db)).toHaveLength(1);
  });
});

describe("home summary", () => {
  it("counts, grams by material, low stock, recent and spend this month", () => {
    const now = new Date(2026, 11, 15, 12);
    const jade = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    const petg = createProduct(t.db, { brandId: jade.brandId, line: "PETG HF", material: "PETG", colorName: "Black", netWeightG: 1000 });
    setStaple(t.db, jade.id, true); // 1 sealed below min 2? min is 1: has 1 sealed -> fine
    setStaple(t.db, teal.id, true); // no sealed -> low
    setStaple(t.db, petg.id, true, { minSealed: 2 });

    createSpools(t.db, { productId: jade.id, pricePaidCents: 1999, orderedAt: new Date(2026, 11, 2) }, now);
    createSpools(t.db, { productId: teal.id, status: "open", remainingG: 400, pricePaidCents: 2500, orderedAt: new Date(2026, 10, 20) }, now);
    createSpools(t.db, { productId: petg.id, status: "loaded", fill: "half" }, now);
    createSpools(t.db, { productId: petg.id }, now);
    const [gone] = createSpools(t.db, { productId: petg.id, status: "open" }, now);
    changeSpoolStatus(t.db, gone.id, "empty", now);
    changeSpoolStatus(t.db, gone.id, "archived", now);
    const purchase = createPurchase(t.db, { vendor: "Bambu Lab store", orderedAt: new Date(2026, 11, 3), totalCents: 4500 });
    createPurchase(t.db, { vendor: "Old", orderedAt: new Date(2026, 10, 3), totalCents: 9999 });
    void purchase;

    const s = homeSummary(t.db, now);
    expect(s.counts).toMatchObject({ sealed: 2, open: 1, loaded: 1, empty: 0, archived: 1, ordered: 0 });
    expect(s.totalSpools).toBe(4);
    expect(s.gramsByMaterial).toEqual([
      { material: "PLA", grams: 1400, spools: 2 },
      { material: "PETG HF", grams: 1500, spools: 2 }, // the line names a PETG variant: its own type (filament-type.ts)
    ].sort((a, b) => b.grams - a.grams));
    expect(s.lowStock.map((l) => [l.label, l.sealed, l.minSealed, l.inUse])).toEqual([
      ["Polymaker PLA Teal", 0, 1, 1],
      ["Bambu Lab PETG HF Black", 1, 2, 1],
    ]);
    expect(s.recentSpools).toHaveLength(4);
    expect(s.recentSpools[0].code).toBe("S-0004");
    // 4500 purchase this month + 1999 loose spool ordered this month (teal was ordered last month).
    expect(s.spendThisMonthCents).toBe(4500 + 1999);
  });
});

describe("settings", () => {
  it("merges defaults, validates updates and remembers sticky defaults", () => {
    expect(getSettings(t.db)).toEqual({
      currency: "USD",
      default_vendor: "Bambu Lab store",
      label_template: null,
      sticky_defaults: {},
      label_nudge_mm: { x: 0, y: 0 },
      label_next_cell: null,
      catalog_both_packaging_gtins: [],
      label_photo_enabled: true,
      translate_enabled: true,
      label_photo_monthly_cap_cents: 5000,
      owner_display_name: "Owner",
      alert_routes: {
        push: { stock: true, sync: true, spend: true, drying: true, print_done: true, print_failed: true, print_runout: true, weekly: true, sale: true },
        discord: { stock: true, sync: true, spend: true, drying: true, print_done: false, print_failed: false, print_runout: false, weekly: false, sale: false },
      },
      drying_open_days: { defaultDays: 30, byType: {} },
      weekly_summary: { day: 0, hour: 18 },
    });
    expect(updateSettings(t.db, { currency: "eur", default_vendor: " Micro Center " })).toMatchObject({
      currency: "EUR",
      default_vendor: "Micro Center",
    });
    expectInventoryError(() => updateSettings(t.db, { currency: "EURO" }), "invalid", "currency");
    rememberStickyDefaults(t.db, { vendor: "Amazon", locationId: 4 });
    rememberStickyDefaults(t.db, { locationId: null });
    expect(getStickyDefaults(t.db)).toEqual({ vendor: "Amazon" });
    expect(updateSettings(t.db, { label_template: "avery-5160" }).label_template).toBe("avery-5160");
    expect(updateSettings(t.db, { label_template: null }).label_template).toBeNull();
    expect(updateSettings(t.db, { label_template: "" }).label_template).toBeNull();
  });
});

describe("catalog GTINs on both packagings (setting)", () => {
  it("marks idempotently, keeps the newest within the cap, refuses non-GTINs and unmarks", () => {
    markBothPackagingGtin(t.db, "2009876543220");
    markBothPackagingGtin(t.db, "2009876543220");
    expect(getSettings(t.db).catalog_both_packaging_gtins).toEqual(["2009876543220"]);
    expectInventoryError(() => markBothPackagingGtin(t.db, "S-0042"), "invalid", "raw");
    for (let i = 0; i < MAX_BOTH_PACKAGING_GTINS; i++) markBothPackagingGtin(t.db, String(4000000000000 + i));
    const list = getSettings(t.db).catalog_both_packaging_gtins;
    expect(list).toHaveLength(MAX_BOTH_PACKAGING_GTINS);
    expect(list).not.toContain("2009876543220");
    expect(bothPackagingGtins(t.db).has("4000000000000")).toBe(true);
    unmarkBothPackagingGtins(t.db, ["4000000000000", "nothing"]);
    expect(bothPackagingGtins(t.db).has("4000000000000")).toBe(false);
    expect(getSettings(t.db).catalog_both_packaging_gtins).toHaveLength(MAX_BOTH_PACKAGING_GTINS - 1);
  });
});
