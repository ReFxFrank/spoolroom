import type Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatSpoolCode } from "@/db/ids";
import * as inventory from "@/db/schema/inventory";
import { openSchemaDb } from "./apply-schema";

/**
 * Third-party (non-Bambu) filament is first-class: the owner buys it rarely, but when the owner does
 * it must go through the same lifecycle as Bambu spools with none of the Bambu-only data
 * (no 5-digit color code, no filament ID, no RFID tray UUID, no seeded barcode).
 */
const { amsUnits, barcodes, brands, locations, printers, products, spools, usageEvents } = inventory;

let sqlite: Database.Database;
let db: BetterSQLite3Database<typeof inventory>;

beforeEach(async () => {
  ({ sqlite, db } = await openSchemaDb(inventory));
});
afterEach(() => sqlite.close());

function addPolymakerProduct() {
  // Brand known only by name; its empty spool weight lets weigh-ins work without a catalog.
  const brand = db
    .insert(brands)
    .values({ name: "Polymaker", defaultEmptySpoolWeightG: 140 })
    .returning()
    .get();
  // The brief's quick custom product: only brand, material, color name, net weight.
  const product = db
    .insert(products)
    .values({ brandId: brand.id, material: "PLA", colorName: "Teal", netWeightG: 1000 })
    .returning()
    .get();
  return { brand, product };
}

function addSpool(productId: number, seq: number, extra: Partial<typeof spools.$inferInsert> = {}) {
  return db
    .insert(spools)
    .values({ seq, code: formatSpoolCode(seq), productId, initialNetG: 1000, remainingG: 1000, ...extra })
    .returning()
    .get();
}

describe("third-party filament", () => {
  it("accepts a product with only the four quick-form fields and no Bambu data", () => {
    const { product } = addPolymakerProduct();
    expect(product).toMatchObject({
      material: "PLA",
      colorName: "Teal",
      netWeightG: 1000,
      bambuColorCode: null,
      bambuFilamentId: null,
      storeHex: null,
      amsHex: null,
      format: "spool",
      diameterMm: 1.75,
      dataSource: "manual",
    });
  });

  it("learns non-EAN barcodes (UPC-A, Code 128) against a third-party product", () => {
    const { product } = addPolymakerProduct();
    db.insert(barcodes)
      .values([
        { code: "840010101234", symbology: "upca", productId: product.id, source: "learned" },
        { code: "PM70123-TEAL", symbology: "code128", productId: product.id, source: "learned" },
      ])
      .run();
    const found = db.select().from(barcodes).where(eq(barcodes.code, "840010101234")).get();
    expect(found?.productId).toBe(product.id);
  });

  it("tracks a spool through its lifecycle with weigh-ins and no RFID tray UUID", () => {
    const { product } = addPolymakerProduct();
    const shelf = db.insert(locations).values({ name: "Dry box 1", type: "dry_box" }).returning().get();
    const spool = addSpool(product.id, 1, { status: "sealed", locationId: shelf.id, pricePaidCents: 2299 });
    expect(spool.bambuTrayUuid).toBeNull();

    // Weigh-in: gross on the scale minus the brand's empty spool weight.
    const gross = 912;
    const remaining = gross - 140;
    db.insert(usageEvents).values({ spoolId: spool.id, kind: "weigh_in", grossG: gross, remainingG: remaining }).run();
    db.update(spools)
      .set({ status: "open", remainingG: remaining, remainingSource: "weigh_in" })
      .where(eq(spools.id, spool.id))
      .run();

    const after = db.query.spools.findFirst({
      where: eq(spools.id, spool.id),
      with: { product: { with: { brand: true } }, usageEvents: true },
    }).sync();
    expect(after?.remainingG).toBe(772);
    expect(after?.product.brand.name).toBe("Polymaker");
    expect(after?.usageEvents).toHaveLength(1);
  });

  it("lets several untagged third-party spools sit in AMS slots at once (manual assignment)", () => {
    const { product } = addPolymakerProduct();
    const printer = db.insert(printers).values({ name: "P1S", model: "P1S" }).returning().get();
    const ams = db.insert(amsUnits).values({ printerId: printer.id, unitIndex: 0, kind: "ams", trayCount: 4 }).returning().get();
    const slots = [0, 1].map((trayIndex) =>
      db
        .insert(locations)
        .values({ name: `AMS slot ${trayIndex + 1}`, type: "ams_slot", printerId: printer.id, amsUnitId: ams.id, trayIndex })
        .returning()
        .get(),
    );
    // Two loaded spools, both with NULL tray UUIDs: the partial unique index must allow it.
    addSpool(product.id, 1, { status: "loaded", locationId: slots[0].id });
    addSpool(product.id, 2, { status: "loaded", locationId: slots[1].id });
    const loaded = db.select().from(spools).where(eq(spools.status, "loaded")).all();
    expect(loaded).toHaveLength(2);
    expect(loaded.every((s) => s.bambuTrayUuid === null)).toBe(true);
  });

  it("supports refills and 2.85 mm filament from other brands", () => {
    const { brand } = addPolymakerProduct();
    const refill = db
      .insert(products)
      .values({ brandId: brand.id, material: "PETG", colorName: "Black", netWeightG: 750, format: "refill", diameterMm: 2.85 })
      .returning()
      .get();
    expect(refill).toMatchObject({ format: "refill", diameterMm: 2.85, netWeightG: 750 });
  });
});
