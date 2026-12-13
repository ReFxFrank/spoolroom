import type Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { formatSpoolCode } from "@/db/ids";
import * as inventory from "@/db/schema/inventory";
import {
  amsUnits,
  appSettings,
  barcodes,
  brands,
  locations,
  printers,
  products,
  purchases,
  reorderRules,
  spools,
  usageEvents,
} from "@/db/schema/inventory";
import { openSchemaDb } from "./apply-schema";

type InventoryDb = BetterSQLite3Database<typeof inventory>;

const EXPECTED_TABLES = [
  "ams_units",
  "app_settings",
  "barcodes",
  "brands",
  "locations",
  "printers",
  "products",
  "purchases",
  "reorder_rules",
  "spools",
  "staple_groups",
  "usage_events",
];

let sqlite: Database.Database;
let db: InventoryDb;

beforeEach(async () => {
  ({ sqlite, db } = await openSchemaDb(inventory));
});

afterEach(() => {
  sqlite.close();
});

/** Inserts a brand + product and returns the product id. */
function seedProduct(overrides: Partial<inventory.NewProduct> = {}): number {
  const brand =
    db.select().from(brands).where(eq(brands.name, "Bambu Lab")).get() ??
    db.insert(brands).values({ name: "Bambu Lab", barcodePrefixes: ["6975337"] }).returning().get();
  return db
    .insert(products)
    .values({
      brandId: brand.id,
      line: "PLA Basic",
      material: "PLA",
      colorName: "Jade White",
      colorHexes: ["#FFFFFF"],
      storeHex: "#FFFFFF",
      amsHex: "#FFFFFFFF",
      bambuColorCode: "10100",
      bambuFilamentId: "GFA00",
      netWeightG: 1000,
      format: "refill",
      ...overrides,
    })
    .returning({ id: products.id })
    .get().id;
}

function seedSpool(productId: number, seq: number, overrides: Partial<inventory.NewSpool> = {}) {
  return db
    .insert(spools)
    .values({ seq, code: formatSpoolCode(seq), productId, initialNetG: 1000, remainingG: 1000, ...overrides })
    .returning()
    .get();
}

describe("inventory schema DDL", () => {
  it("creates every table", () => {
    const rows = sqlite
      .prepare("select name from sqlite_master where type = 'table' and name not like 'sqlite_%' order by name")
      .all() as { name: string }[];
    expect(rows.map((r) => r.name)).toEqual(EXPECTED_TABLES);
  });

  it("is internally consistent (FK targets have matching unique keys)", () => {
    seedProduct();
    expect(sqlite.pragma("foreign_key_check")).toEqual([]);
    expect(sqlite.pragma("integrity_check", { simple: true })).toBe("ok");
  });
});

describe("defaults and type mapping", () => {
  it("fills SQL defaults and maps timestamps / JSON", () => {
    const productId = seedProduct();
    const spool = seedSpool(productId, 42);
    expect(spool.code).toBe("S-0042");
    expect(spool.status).toBe("sealed");
    expect(spool.remainingSource).toBe("estimate");
    expect(spool.createdAt).toBeInstanceOf(Date);
    expect(Math.abs(spool.createdAt.getTime() - Date.now())).toBeLessThan(60_000);

    const product = db.select().from(products).where(eq(products.id, productId)).get();
    expect(product?.modifiers).toEqual([]);
    expect(product?.colorHexes).toEqual(["#FFFFFF"]);
    expect(product?.diameterMm).toBe(1.75);
    expect(product?.dataSource).toBe("manual");
  });

  it("bumps updatedAt on update", () => {
    const productId = seedProduct();
    seedSpool(productId, 1);
    sqlite.prepare("update spools set updated_at = 0").run();
    db.update(spools).set({ status: "open" }).where(eq(spools.seq, 1)).run();
    const row = db.select().from(spools).where(eq(spools.seq, 1)).get();
    expect(row?.updatedAt.getTime()).toBeGreaterThan(0);
  });

  it("stores grams as REAL", () => {
    const spool = seedSpool(seedProduct(), 1, { remainingG: 812.4 });
    expect(spool.remainingG).toBe(812.4);
  });

  it("round-trips JSON settings and rejects invalid JSON", () => {
    db.insert(appSettings).values({ key: "sticky_defaults", value: { locationId: 3, vendor: "Bambu Lab store" } }).run();
    const row = db.select().from(appSettings).where(eq(appSettings.key, "sticky_defaults")).get();
    expect(row?.value).toEqual({ locationId: 3, vendor: "Bambu Lab store" });
    expect(() => sqlite.prepare("insert into app_settings (key, value) values ('currency', 'USD')").run()).toThrow(
      /CHECK constraint failed: app_settings_value_json/,
    );
  });
});

describe("foreign keys", () => {
  it("rejects a spool for a missing product", () => {
    expect(() => seedSpool(9999, 1)).toThrow(/FOREIGN KEY constraint failed/);
  });

  it("never cascades product deletes into spools", () => {
    const productId = seedProduct();
    seedSpool(productId, 1);
    expect(() => db.delete(products).where(eq(products.id, productId)).run()).toThrow(/FOREIGN KEY constraint failed/);
  });

  it("restricts deleting a brand that has products", () => {
    seedProduct();
    expect(() => db.delete(brands).run()).toThrow(/FOREIGN KEY constraint failed/);
  });

  it("detaches spools when their location or purchase is deleted", () => {
    const productId = seedProduct();
    const shelf = db.insert(locations).values({ name: "Shelf A", type: "shelf" }).returning().get();
    const purchase = db.insert(purchases).values({ vendor: "Bambu Lab store", orderNumber: "BL-1" }).returning().get();
    seedSpool(productId, 1, { locationId: shelf.id, lastSlotLocationId: shelf.id, purchaseId: purchase.id });
    db.delete(locations).where(eq(locations.id, shelf.id)).run();
    db.delete(purchases).where(eq(purchases.id, purchase.id)).run();
    const spool = db.select().from(spools).get();
    expect(spool?.locationId).toBeNull();
    expect(spool?.lastSlotLocationId).toBeNull();
    expect(spool?.purchaseId).toBeNull();
  });

  it("keeps a slot's printer consistent with its AMS unit", () => {
    const p1 = db.insert(printers).values({ name: "P1S", model: "P1S", serial: "01P00A000000001" }).returning().get();
    const p2 = db.insert(printers).values({ name: "A1 mini", model: "A1 mini" }).returning().get();
    const ams = db.insert(amsUnits).values({ printerId: p1.id, unitIndex: 0, kind: "ams", trayCount: 4 }).returning().get();

    db.insert(locations)
      .values({ name: "P1S AMS 1 slot 1", type: "ams_slot", printerId: p1.id, amsUnitId: ams.id, trayIndex: 0 })
      .run();
    expect(() =>
      db
        .insert(locations)
        .values({ name: "wrong printer", type: "ams_slot", printerId: p2.id, amsUnitId: ams.id, trayIndex: 1 })
        .run(),
    ).toThrow(/FOREIGN KEY constraint failed/);
  });

  it("removes slots with their printer and leaves spools unlocated", () => {
    const productId = seedProduct();
    const printer = db.insert(printers).values({ name: "P2S", model: "P2S" }).returning().get();
    const ams = db
      .insert(amsUnits)
      .values({ printerId: printer.id, unitIndex: 0, kind: "ams2_pro", trayCount: 4 })
      .returning()
      .get();
    const slot = db
      .insert(locations)
      .values({ name: "slot", type: "ams_slot", printerId: printer.id, amsUnitId: ams.id, trayIndex: 2 })
      .returning()
      .get();
    seedSpool(productId, 1, { locationId: slot.id, status: "loaded" });
    db.delete(printers).where(eq(printers.id, printer.id)).run();
    expect(db.select().from(amsUnits).all()).toEqual([]);
    expect(db.select().from(locations).all()).toEqual([]);
    expect(db.select().from(spools).get()?.locationId).toBeNull();
  });
});

describe("check constraints", () => {
  it("rejects an unknown spool status", () => {
    const productId = seedProduct();
    expect(() =>
      sqlite
        .prepare(
          "insert into spools (seq, code, product_id, status, initial_net_g, remaining_g) values (1, 'S-0001', ?, 'lost', 1000, 1000)",
        )
        .run(productId),
    ).toThrow(/CHECK constraint failed: spools_status_chk/);
  });

  it("requires code to match seq", () => {
    const productId = seedProduct();
    expect(() => seedSpool(productId, 42, { code: "S-42" })).toThrow(/spools_code_matches_seq/);
    expect(() => seedSpool(productId, 42, { code: "S-0043" })).toThrow(/spools_code_matches_seq/);
    expect(seedSpool(productId, 12345).code).toBe("S-12345");
  });

  it("requires archived spools to carry archived_at", () => {
    const productId = seedProduct();
    expect(() => seedSpool(productId, 1, { status: "archived" })).toThrow(/spools_archived_has_date/);
    expect(seedSpool(productId, 2, { status: "archived", archivedAt: new Date() }).status).toBe("archived");
  });

  it("rejects negative remaining weight", () => {
    expect(() => seedSpool(seedProduct(), 1, { remainingG: -1 })).toThrow(/spools_remaining_chk/);
  });

  it("validates product enums, hexes and color codes", () => {
    expect(() => seedProduct({ storeHex: "#fff" })).toThrow(/products_store_hex_chk/);
    expect(() => seedProduct({ storeHex: "#00ae42" })).toThrow(/products_store_hex_chk/);
    expect(() => seedProduct({ amsHex: "#00AE42" })).not.toThrow();
    expect(() => seedProduct({ bambuColorCode: "1040" })).toThrow(/products_bambu_color_code_chk/);
    expect(() => seedProduct({ netWeightG: 0 })).toThrow(/products_net_weight_chk/);
    expect(() => seedProduct({ nozzleTempMinC: 230, nozzleTempMaxC: 190 })).toThrow(/products_nozzle_temp_chk/);
    const brandId = db.select().from(brands).get()!.id;
    expect(() =>
      sqlite
        .prepare(
          "insert into products (brand_id, material, color_name, net_weight_g, format) values (?, 'PLA', 'Red', 1000, 'cardboard')",
        )
        .run(brandId),
    ).toThrow(/products_format_chk/);
    expect(() =>
      sqlite
        .prepare("insert into products (brand_id, material, color_name, net_weight_g, modifiers) values (?, 'PLA', 'Red', 1000, '\"matte\"')")
        .run(brandId),
    ).toThrow(/products_modifiers_json/);
  });

  it("validates usage events by kind", () => {
    const spool = seedSpool(seedProduct(), 1);
    expect(() => db.insert(usageEvents).values({ spoolId: spool.id, kind: "weigh_in", remainingG: 800 }).run()).toThrow(
      /usage_events_weigh_in_gross/,
    );
    expect(() => db.insert(usageEvents).values({ spoolId: spool.id, kind: "ams_sync", remainingG: 800 }).run()).toThrow(
      /usage_events_ams_percent_present/,
    );
    expect(() =>
      db.insert(usageEvents).values({ spoolId: spool.id, kind: "ams_sync", amsPercent: 101, remainingG: 800 }).run(),
    ).toThrow(/usage_events_ams_percent_range/);
    expect(() => db.insert(usageEvents).values({ spoolId: spool.id, kind: "manual" }).run()).toThrow(
      /usage_events_has_amount/,
    );
    const ok = db
      .insert(usageEvents)
      .values({ spoolId: spool.id, kind: "weigh_in", grossG: 1050, remainingG: 800, gramsDelta: -200 })
      .returning()
      .get();
    expect(ok.occurredAt).toBeInstanceOf(Date);
  });

  it("validates location slot shape", () => {
    expect(() => db.insert(locations).values({ name: "slot", type: "ams_slot" }).run()).toThrow(
      /locations_ams_slot_requires_unit/,
    );
    expect(() => db.insert(locations).values({ name: "box", type: "dry_box", trayIndex: 1 }).run()).toThrow(
      /locations_slot_pair_chk/,
    );
  });
});

describe("uniqueness", () => {
  it("enforces unique spool seq and code", () => {
    const productId = seedProduct();
    seedSpool(productId, 7);
    // code is a function of seq (CHECK), so a duplicate trips whichever unique index SQLite checks first.
    expect(() => seedSpool(productId, 7)).toThrow(/UNIQUE constraint failed: spools\.(seq|code)/);
    // A different seq can never smuggle in an existing code.
    expect(() =>
      sqlite
        .prepare(
          "insert into spools (seq, code, product_id, initial_net_g, remaining_g) values (8, 'S-0007', ?, 1000, 1000)",
        )
        .run(productId),
    ).toThrow(/spools_code_matches_seq|UNIQUE constraint failed: spools\.code/);
    // Both columns carry their own unique index (code is the lookup key for scanned labels).
    const uniqueIndexes = sqlite
      .prepare("select name from pragma_index_list('spools') where \"unique\" = 1 order by name")
      .all() as { name: string }[];
    expect(uniqueIndexes.map((i) => i.name)).toEqual(
      expect.arrayContaining(["spools_seq_uq", "spools_code_uq", "spools_bambu_tray_uuid_uq"]),
    );
  });

  it("enforces unique bambu_tray_uuid but allows many untagged spools", () => {
    const productId = seedProduct();
    const uuid = "A1B2C3D4E5F60718293A4B5C6D7E8F90";
    seedSpool(productId, 1, { bambuTrayUuid: uuid });
    expect(() => seedSpool(productId, 2, { bambuTrayUuid: uuid })).toThrow(
      /UNIQUE constraint failed: spools\.bambu_tray_uuid/,
    );
    seedSpool(productId, 3);
    seedSpool(productId, 4);
    expect(db.select().from(spools).all()).toHaveLength(3);
  });

  it("rejects the all-zero tray_uuid (means no RFID tag)", () => {
    expect(() => seedSpool(seedProduct(), 1, { bambuTrayUuid: "0".repeat(32) })).toThrow(/spools_tray_uuid_chk/);
  });

  it("scopes barcode uniqueness to symbology", () => {
    const productId = seedProduct();
    db.insert(barcodes).values({ code: "6975337012345", symbology: "ean13", productId, source: "seeded-unverified" }).run();
    expect(() => db.insert(barcodes).values({ code: "6975337012345", symbology: "ean13", productId }).run()).toThrow(
      /UNIQUE constraint failed: barcodes\.symbology, barcodes\.code/,
    );
    db.insert(barcodes).values({ code: "6975337012345", symbology: "code128", productId }).run();
    expect(() =>
      sqlite.prepare("insert into barcodes (code, symbology, product_id, source) values ('x', 'ean13', ?, 'guessed')").run(productId),
    ).toThrow(/barcodes_source_chk/);
  });

  it("enforces unique (ams_unit, tray_index)", () => {
    const printer = db.insert(printers).values({ name: "P1S", model: "P1S" }).returning().get();
    const ams = db.insert(amsUnits).values({ printerId: printer.id, unitIndex: 0, kind: "ams", trayCount: 4 }).returning().get();
    const slot = { type: "ams_slot" as const, printerId: printer.id, amsUnitId: ams.id, trayIndex: 0 };
    db.insert(locations).values({ name: "a", ...slot }).run();
    expect(() => db.insert(locations).values({ name: "b", ...slot }).run()).toThrow(
      /UNIQUE constraint failed: locations\.ams_unit_id, locations\.tray_index/,
    );
    expect(() =>
      db.insert(amsUnits).values({ printerId: printer.id, unitIndex: 0, kind: "ams_lite", trayCount: 4 }).run(),
    ).toThrow(/UNIQUE constraint failed: ams_units\.printer_id, ams_units\.unit_index/);
  });

  it("treats brand names case-insensitively", () => {
    db.insert(brands).values({ name: "Polymaker" }).run();
    expect(() => db.insert(brands).values({ name: "polymaker" }).run()).toThrow(/UNIQUE constraint failed/);
  });

  it("allows one reorder rule per product", () => {
    const productId = seedProduct();
    const rule = db.insert(reorderRules).values({ productId }).returning().get();
    expect(rule.staple).toBe(true);
    expect(rule.minSealed).toBe(1);
    expect(() => db.insert(reorderRules).values({ productId }).run()).toThrow(/UNIQUE constraint failed/);
  });

  it("keeps catalog imports idempotent per (data_source, source_ref)", () => {
    seedProduct({ dataSource: "bambu_seed", sourceRef: "pla-basic/10100/refill" });
    expect(() => seedProduct({ dataSource: "bambu_seed", sourceRef: "pla-basic/10100/refill" })).toThrow(
      /UNIQUE constraint failed/,
    );
    seedProduct({ dataSource: "manual" });
    seedProduct({ dataSource: "manual" });
  });
});

describe("relations", () => {
  it("loads a spool with product, brand, location and events", () => {
    const productId = seedProduct();
    const dryBox = db.insert(locations).values({ name: "Dry box 1", type: "dry_box" }).returning().get();
    const spool = seedSpool(productId, 42, { locationId: dryBox.id, status: "open" });
    db.insert(usageEvents).values({ spoolId: spool.id, kind: "initial", remainingG: 1000 }).run();
    db.insert(barcodes).values({ code: "6975337012345", symbology: "ean13", productId }).run();

    const loaded = db.query.spools.findFirst({
      where: eq(spools.code, "S-0042"),
      with: {
        product: { with: { brand: true, barcodes: true } },
        location: true,
        lastSlotLocation: true,
        usageEvents: true,
      },
    }).sync();

    expect(loaded?.product.brand.name).toBe("Bambu Lab");
    expect(loaded?.product.barcodes.map((b) => b.code)).toEqual(["6975337012345"]);
    expect(loaded?.location?.name).toBe("Dry box 1");
    expect(loaded?.lastSlotLocation).toBeNull();
    expect(loaded?.usageEvents).toHaveLength(1);
  });

  it("walks the location tree and printer slots", () => {
    const printer = db.insert(printers).values({ name: "P1S", model: "P1S" }).returning().get();
    const ams = db.insert(amsUnits).values({ printerId: printer.id, unitIndex: 0, kind: "ams", trayCount: 4 }).returning().get();
    for (let i = 0; i < 4; i++) {
      db.insert(locations)
        .values({ name: `AMS 1 slot ${i + 1}`, type: "ams_slot", printerId: printer.id, amsUnitId: ams.id, trayIndex: i })
        .run();
    }
    const room = db.insert(locations).values({ name: "Garage", type: "other" }).returning().get();
    db.insert(locations).values({ name: "Shelf A", type: "shelf", parentId: room.id }).run();

    const p = db.query.printers.findFirst({ with: { amsUnits: { with: { slots: true } } } }).sync();
    expect(p?.amsUnits[0].slots.map((s) => s.trayIndex).sort()).toEqual([0, 1, 2, 3]);

    const garage = db.query.locations.findFirst({ where: eq(locations.id, room.id), with: { children: true } }).sync();
    expect(garage?.children.map((l) => l.name)).toEqual(["Shelf A"]);
  });
});
