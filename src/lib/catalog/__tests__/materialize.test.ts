import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { brands, products } from "@/db/schema/inventory";
import { createBrand, findBrandByName } from "@/lib/inventory/brands";
import { InventoryError } from "@/lib/inventory/errors";
import { createProduct, getProductDetail } from "@/lib/inventory/products";
import { extraHexesOf, productFormToInput, productToFormValues } from "@/app/(app)/catalog/_components/catalog-helpers";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { linkProductToCatalog, materializeCatalogItem, suggestProductLinks } from "../materialize";
import { replaceCatalog } from "../store";
import { BAMBU_GTIN_PREFIXES } from "../types";
import {
  ALL_TEST_RECORDS,
  ALL_VERSIONS,
  BAMBU_TEST_TEAL,
  rec,
  SPOOLMAN_PURPLE,
  TESTBRAND_LIME,
} from "./catalog-fixtures";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
  replaceCatalog(t.db, ALL_TEST_RECORDS, { versions: ALL_VERSIONS });
});
afterEach(() => t.close());

function itemId(sourceRef: string): number {
  return (t.sqlite.prepare("select id from catalog_items where source_ref = ?").get(sourceRef) as { id: number }).id;
}

describe("materializeCatalogItem", () => {
  it("creates the product from catalog facts, once", () => {
    const a = materializeCatalogItem(t.db, { catalogItemId: itemId("99101"), format: "spool" });
    const b = materializeCatalogItem(t.db, { catalogItemId: itemId("99101"), format: "spool" });
    expect(b).toEqual(a);
    expect(t.db.select().from(products).all()).toHaveLength(1);
    expect(a).toMatchObject({
      line: "PLA Basic",
      material: "PLA",
      colorName: "Test Teal",
      storeHex: "#12A4B6",
      // A single color lives in store_hex alone (the product form's shape).
      colorHexes: [],
      amsHex: null,
      bambuColorCode: "99101",
      bambuFilamentId: "GFA00",
      diameterMm: 1.75,
      netWeightG: 1000,
      format: "spool",
      emptySpoolWeightG: 250,
      dataSource: "bambu_seed",
      sourceRef: "99101|spool|1000",
      sourceUrl: "https://example.test/bambu/99101",
      locallyEditedAt: null,
    });
  });

  it("makes separate products per packaging and weight", () => {
    const spool = materializeCatalogItem(t.db, { catalogItemId: itemId("99101"), format: "spool" });
    const refill = materializeCatalogItem(t.db, { catalogItemId: itemId("99101"), format: "refill" });
    const half = materializeCatalogItem(t.db, { catalogItemId: itemId("99101"), format: "spool", netWeightG: 500 });
    expect(new Set([spool.id, refill.id, half.id]).size).toBe(3);
    expect(refill).toMatchObject({ format: "refill", emptySpoolWeightG: null, sourceRef: "99101|refill|1000" });
    expect(half).toMatchObject({ netWeightG: 500, sourceRef: "99101|spool|500" });
  });

  it("reuses Robin's brand case-insensitively and merges Bambu Lab's GTIN blocks into it", () => {
    const mine = createBrand(t.db, { name: "bambu lab", barcodePrefixes: ["6975337"] });
    const p = materializeCatalogItem(t.db, { catalogItemId: itemId("99101"), format: "spool" });
    expect(p.brandId).toBe(mine.id);
    expect(t.db.select().from(brands).all()).toHaveLength(1);
    expect(findBrandByName(t.db, "Bambu Lab")!.barcodePrefixes).toEqual(["6975337", ...BAMBU_GTIN_PREFIXES]);
    // Twice: no duplicate prefixes.
    materializeCatalogItem(t.db, { catalogItemId: itemId("99101"), format: "refill" });
    expect(findBrandByName(t.db, "Bambu Lab")!.barcodePrefixes).toEqual(["6975337", ...BAMBU_GTIN_PREFIXES]);
  });

  it("creates a missing brand (Bambu Lab with its GTIN blocks; others without prefixes)", () => {
    materializeCatalogItem(t.db, { catalogItemId: itemId("99101"), format: "spool" });
    const lime = materializeCatalogItem(t.db, { catalogItemId: itemId(TESTBRAND_LIME.sourceRef), format: "spool", netWeightG: 750 });
    const bambu = findBrandByName(t.db, "Bambu Lab")!;
    expect(bambu).toMatchObject({ dataSource: "bambu_seed", barcodePrefixes: [...BAMBU_GTIN_PREFIXES] });
    const testbrand = findBrandByName(t.db, "testbrand")!;
    expect(testbrand).toMatchObject({ name: "Testbrand", dataSource: "open_filament_db", barcodePrefixes: [] });
    expect(lime).toMatchObject({
      brandId: testbrand.id,
      dataSource: "open_filament_db",
      // A 5-digit article number of a non-Bambu brand is not a Bambu color code.
      bambuColorCode: null,
      density: 1.24,
      nozzleTempMinC: 190,
      nozzleTempMaxC: 220,
      bedTempMinC: 50,
      bedTempMaxC: 60,
      emptySpoolWeightG: 140,
      netWeightG: 750,
    });
  });

  it("writes RGB-only hexes (alpha stays on the catalog row), none for a clear color, and never sets ams_hex", () => {
    replaceCatalog(
      t.db,
      [
        ...ALL_TEST_RECORDS,
        rec({ source: "spoolmandb", sourceRef: "clear-1", brandName: "E2E Filaments", colorName: "Test Clear", hexes: ["#FFFFFF80"], defaultNetWeightG: null }),
        rec({ source: "spoolmandb", sourceRef: "clear-2", brandName: "E2E Filaments", colorName: "Test Glassy", hexes: ["#00000000"], defaultNetWeightG: null }),
        rec({ source: "spoolmandb", sourceRef: "dual-1", brandName: "E2E Filaments", colorName: "Test Dual", hexes: ["#11223380", "#445566"], defaultNetWeightG: null }),
      ],
      { versions: ALL_VERSIONS },
    );
    const p = materializeCatalogItem(t.db, { catalogItemId: itemId("clear-1"), format: "spool" });
    expect(p).toMatchObject({ storeHex: "#FFFFFF", colorHexes: [], amsHex: null, netWeightG: 1000, dataSource: "spoolmandb" });
    // Fully transparent is no color: "No hex", never a black swatch.
    expect(materializeCatalogItem(t.db, { catalogItemId: itemId("clear-2"), format: "spool" })).toMatchObject({
      storeHex: null,
      colorHexes: [],
    });
    expect(materializeCatalogItem(t.db, { catalogItemId: itemId("dual-1"), format: "spool" })).toMatchObject({
      storeHex: "#112233",
      colorHexes: ["#112233", "#445566"],
    });

    // The product form round-trips such a product (it used to fail on "#RRGGBBAA").
    const values = productToFormValues(p);
    const { input } = productFormToInput(values);
    expect(input.colorHexes).toEqual([]);
    expect(extraHexesOf("#686865", ["#68686580"])).toEqual([]);
    expect(extraHexesOf(null, ["#00000000", "#11223380", "#445566"])).toEqual(["#112233", "#445566"]);
  });

  it("adopts Robin's hand-made product of the same Bambu color instead of duplicating it", () => {
    const brand = createBrand(t.db, { name: "Bambu Lab" });
    const mine = createProduct(t.db, {
      brandId: brand.id,
      material: "PLA",
      colorName: "My Teal",
      bambuColorCode: "99101",
      amsHex: "#12A4B6FF",
      netWeightG: 1000,
    });
    const p = materializeCatalogItem(t.db, { catalogItemId: itemId("99101"), format: "spool" });
    expect(p.id).toBe(mine.id);
    expect(p).toMatchObject({
      colorName: "My Teal", // Robin's text wins
      line: "PLA Basic", // filled
      storeHex: "#12A4B6",
      amsHex: "#12A4B6FF", // untouched
      dataSource: "bambu_seed",
      sourceRef: "99101|spool|1000",
    });
    expect(t.db.select().from(products).all()).toHaveLength(1);
    expect(materializeCatalogItem(t.db, { catalogItemId: itemId("99101"), format: "spool" }).id).toBe(mine.id);
  });

  it("validates input", () => {
    expect(() => materializeCatalogItem(t.db, { catalogItemId: 0, format: "spool" })).toThrow(InventoryError);
    expect(() => materializeCatalogItem(t.db, { catalogItemId: itemId("99101"), format: "bulk" as "spool" })).toThrow(/spool or refill/);
    expect(() => materializeCatalogItem(t.db, { catalogItemId: itemId("99101"), format: "spool", netWeightG: -5 })).toThrow(InventoryError);
    expect(() => materializeCatalogItem(t.db, { catalogItemId: 999_999, format: "spool" })).toThrow(/isn't available/);
  });

  it("can still materialize a stale row (facts kept)", () => {
    const id = itemId("99101");
    replaceCatalog(t.db, ALL_TEST_RECORDS.filter((r) => r !== BAMBU_TEST_TEAL), { versions: ALL_VERSIONS });
    expect(materializeCatalogItem(t.db, { catalogItemId: id, format: "spool" }).colorName).toBe("Test Teal");
  });

  it("works inside a caller's transaction and rolls back with it", () => {
    expect(() =>
      t.db.transaction((tx) => {
        materializeCatalogItem(tx, { catalogItemId: itemId("99101"), format: "spool" });
        throw new Error("caller failed");
      }),
    ).toThrow("caller failed");
    expect(t.db.select().from(products).all()).toHaveLength(0);
    expect(t.db.select().from(brands).all()).toHaveLength(0);
  });
});

describe("linkProductToCatalog", () => {
  it("fills only missing facts and links a manual product", () => {
    const brand = createBrand(t.db, { name: "Testbrand" });
    const p = createProduct(t.db, {
      brandId: brand.id,
      material: "PLA",
      colorName: "Lime (mine)",
      storeHex: "#00FF00",
      nozzleTempMinC: 200,
      netWeightG: 750,
      notes: "keep me",
    });
    const linked = linkProductToCatalog(t.db, p.id, itemId(TESTBRAND_LIME.sourceRef));
    expect(linked).toMatchObject({
      colorName: "Lime (mine)",
      storeHex: "#00FF00",
      colorHexes: ["#00FF00"],
      line: "Testline PLA",
      density: 1.24,
      nozzleTempMinC: 200, // pair partly set: left alone
      nozzleTempMaxC: null,
      bedTempMinC: 50,
      bedTempMaxC: 60,
      emptySpoolWeightG: 140,
      bambuColorCode: null,
      notes: "keep me",
      dataSource: "open_filament_db",
      sourceRef: `${TESTBRAND_LIME.sourceRef}|spool|750`,
      amsHex: null,
    });
    // Linking again changes nothing; materializing the same size returns the owner's product.
    expect(linkProductToCatalog(t.db, p.id, itemId(TESTBRAND_LIME.sourceRef))).toEqual(linked);
    expect(materializeCatalogItem(t.db, { catalogItemId: itemId(TESTBRAND_LIME.sourceRef), format: "spool", netWeightG: 750 }).id).toBe(p.id);
  });

  it("keeps an imported product's own source", () => {
    const a = materializeCatalogItem(t.db, { catalogItemId: itemId(SPOOLMAN_PURPLE.sourceRef), format: "spool" });
    const linked = linkProductToCatalog(t.db, a.id, itemId(TESTBRAND_LIME.sourceRef));
    expect(linked).toMatchObject({ dataSource: "spoolmandb", sourceRef: a.sourceRef });
  });

  it("refuses a link another product already holds", () => {
    const a = materializeCatalogItem(t.db, { catalogItemId: itemId(TESTBRAND_LIME.sourceRef), format: "spool", netWeightG: 750 });
    const p = createProduct(t.db, { brandId: a.brandId, material: "PLA", colorName: "Other Lime", netWeightG: 750 });
    expect(() => linkProductToCatalog(t.db, p.id, itemId(TESTBRAND_LIME.sourceRef))).toThrow(/already linked/);
    expect(getProductDetail(t.db, p.id)!.product.dataSource).toBe("manual");
  });

  it("reports missing rows", () => {
    expect(() => linkProductToCatalog(t.db, 12345, itemId("99101"))).toThrow(/doesn't exist/);
    const brand = createBrand(t.db, { name: "Testbrand" });
    const p = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: "X", netWeightG: 1000 });
    expect(() => linkProductToCatalog(t.db, p.id, 999_999)).toThrow(/isn't available/);
  });
});

describe("suggestProductLinks", () => {
  it("matches unlinked products by code, then line + color, then material + color", () => {
    const bambu = createBrand(t.db, { name: "Bambu Lab" });
    const byCode = createProduct(t.db, { brandId: bambu.id, material: "PLA", colorName: "Renamed", bambuColorCode: "99101", netWeightG: 1000 });
    const byLine = createProduct(t.db, { brandId: bambu.id, line: "petg translucent", material: "PETG", colorName: "test-glass", netWeightG: 1000 });
    const e2e = createBrand(t.db, { name: "E2E Filaments" });
    const byMaterial = createProduct(t.db, { brandId: e2e.id, material: "petg", colorName: "Test Purple", netWeightG: 1000 });
    createProduct(t.db, { brandId: e2e.id, material: "PLA", colorName: "Unknown Testcolor", netWeightG: 1000 });

    expect(suggestProductLinks(t.db)).toEqual([
      { productId: byCode.id, catalogItemId: itemId("99101"), reason: "Same color code 99101" },
      { productId: byLine.id, catalogItemId: itemId("99102"), reason: "Same line and color name" },
      { productId: byMaterial.id, catalogItemId: itemId(SPOOLMAN_PURPLE.sourceRef), reason: "Same material and color name" },
    ]);

    // Linked products are no longer suggested.
    linkProductToCatalog(t.db, byCode.id, itemId("99101"));
    expect(suggestProductLinks(t.db).map((s) => s.productId)).toEqual([byLine.id, byMaterial.id]);
  });
});
