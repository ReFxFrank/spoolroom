// Phase 3: the scan resolver's catalog step (a GTIN the catalog knows), the catalog brand guess for
// unknown codes, materializing a scanned catalog color with its barcode, and brand prefix learning.
// Catalog data is fictional (catalog-fixtures.ts).
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { barcodes, brands, products } from "@/db/schema/inventory";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import {
  ALL_TEST_RECORDS,
  ALL_VERSIONS,
  BAMBU_TEST_GLASS,
  BAMBU_TEST_TEAL,
  E2E_LIME_REBADGE,
  gtin13,
  TESTBRAND_LIME,
} from "@/lib/catalog/__tests__/catalog-fixtures";
import { replaceCatalog } from "@/lib/catalog/store";
import { BAMBU_GTIN_PREFIXES } from "@/lib/catalog/types";
import { archiveBrand, createBrand, findBrandByName, MAX_BRAND_PREFIXES } from "@/lib/inventory/brands";
import { InventoryError } from "@/lib/inventory/errors";
import { archiveProduct, createProduct } from "@/lib/inventory/products";
import { bambuBrand } from "@/lib/inventory/__tests__/fixtures";
import { learnBarcode } from "../barcodes";
import { materializeScannedCatalogItem } from "../catalog";
import { normalizeRetailCode } from "../gtin";
import { guessBrandForCode, learnBrandPrefix, prefixCandidate } from "../prefixes";
import { resolveScan, type ScanResolution } from "../resolve";

const opts = { appOrigin: "https://spoolroom.my.test" };
const NOW = new Date("2026-12-12T15:00:00Z");

const TEAL_SPOOL = BAMBU_TEST_TEAL.sizes[0].gtin!;
const TEAL_REFILL = BAMBU_TEST_TEAL.sizes[1].gtin!;
const GLASS_NULL_FORMAT = BAMBU_TEST_GLASS.sizes[0].gtin!;
const LIME_SHARED = TESTBRAND_LIME.sizes[0].gtin!;

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
  replaceCatalog(t.db, ALL_TEST_RECORDS, { versions: ALL_VERSIONS });
});
afterEach(() => t.close());

function expectKind<K extends ScanResolution["kind"]>(r: ScanResolution, kind: K): Extract<ScanResolution, { kind: K }> {
  expect(r.kind).toBe(kind);
  return r as Extract<ScanResolution, { kind: K }>;
}

function itemId(sourceRef: string): number {
  return (t.sqlite.prepare("select id from catalog_items where source_ref = ?").get(sourceRef) as { id: number }).id;
}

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

describe("resolveScan: catalog GTINs", () => {
  it("a single catalog match with a known packaging is kind catalog (no learn step)", () => {
    const r = expectKind(resolveScan(t.db, TEAL_SPOOL, "ean_13", opts), "catalog");
    expect(r).toMatchObject({ code: TEAL_SPOOL, display: TEAL_SPOOL, symbology: "ean13" });
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0]).toMatchObject({
      gtin: TEAL_SPOOL,
      format: "spool",
      gtinSource: "ofd",
      item: { source: "bambustudio", brandName: "Bambu Lab", line: "PLA Basic", colorName: "Test Teal", makerCode: "99101" },
    });
    expect(r.defaults).toMatchObject({ quantity: 1, pricePaidCents: null });
    // Typed and wedge input (no decoder format) take the same path.
    expect(resolveScan(t.db, TEAL_SPOOL, null, { ...opts, strictSpoolCodes: true }).kind).toBe("catalog");
  });

  it("returns every color sharing a GTIN (rebadged products), best source first", () => {
    const r = expectKind(resolveScan(t.db, LIME_SHARED, "ean_13", opts), "catalog");
    expect(r.candidates.map((c) => c.item.brandName).sort()).toEqual(["E2E Filaments", "Testbrand"]);
    expect(r.candidates.map((c) => c.item.sourceRef).sort()).toEqual([E2E_LIME_REBADGE.sourceRef, TESTBRAND_LIME.sourceRef].sort());
    expect(r.candidates.every((c) => c.format === "spool" && c.netWeightG === 750)).toBe(true);
  });

  it("passes on an unknown packaging as format null", () => {
    const r = expectKind(resolveScan(t.db, GLASS_NULL_FORMAT, "ean_13", opts), "catalog");
    expect(r.candidates).toHaveLength(1);
    expect(r.candidates[0]).toMatchObject({ format: null, item: { colorName: "Test Glass" } });
  });

  it("Robin's own barcode wins over the catalog", () => {
    const brand = createBrand(t.db, { name: "Bambu Lab" });
    const mine = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: "Mine", netWeightG: 1000 });
    learnBarcode(t.db, { raw: TEAL_SPOOL, productId: mine.id });
    const r = expectKind(resolveScan(t.db, TEAL_SPOOL, "ean_13", opts), "known");
    expect(r.product.id).toBe(mine.id);
  });

  it("stale catalog rows are not matched; a code with a bad check digit never hits the catalog", () => {
    replaceCatalog(
      t.db,
      ALL_TEST_RECORDS.filter((r) => r.sourceRef !== BAMBU_TEST_TEAL.sourceRef),
      { versions: ALL_VERSIONS },
    );
    expect(resolveScan(t.db, TEAL_SPOOL, "ean_13", opts).kind).toBe("unknown");
    const bad = TEAL_SPOOL.slice(0, 12) + String((Number(TEAL_SPOOL[12]) + 1) % 10);
    expect(resolveScan(t.db, bad, "ean_13", opts).kind).toBe("unknown");
  });
});

describe("unknown codes: brand guess", () => {
  const unknownBambu = gtin13("697533703999");
  const unknownOther = gtin13("400999900001");

  it("guesses Bambu Lab from its GTIN blocks even without a Bambu brand (id null, no suggestions)", () => {
    const r = expectKind(resolveScan(t.db, unknownBambu, "ean_13", opts), "unknown");
    expect(r.brandGuess).toEqual({ id: null, name: "Bambu Lab" });
    expect(r.suggestions).toEqual([]);
    // Bambu's own blocks are never offered as a learned prefix.
    expect(r.prefixCandidate).toBeNull();
  });

  it("uses Robin's spelling and products of their Bambu Lab brand", () => {
    const mine = createBrand(t.db, { name: "bambu lab" });
    const p = createProduct(t.db, { brandId: mine.id, material: "PLA", colorName: "Mine", netWeightG: 1000 });
    const r = expectKind(resolveScan(t.db, unknownBambu, "ean_13", opts), "unknown");
    expect(r.brandGuess).toEqual({ id: mine.id, name: "bambu lab" });
    expect(r.suggestions.map((s) => s.id)).toEqual([p.id]);
  });

  it("Robin's own prefixes beat the Bambu blocks; other codes offer their 7-digit prefix", () => {
    const other = createBrand(t.db, { name: "Rebrander", barcodePrefixes: ["69753370399"] });
    expect(expectKind(resolveScan(t.db, unknownBambu, "ean_13", opts), "unknown").brandGuess).toEqual({
      id: other.id,
      name: "Rebrander",
    });
    const r = expectKind(resolveScan(t.db, unknownOther, "ean_13", opts), "unknown");
    expect(r).toMatchObject({ brandGuess: null, prefixCandidate: "4009999" });
    // UPC-A: the prefix of its 13-digit form; raw codes have none.
    expect(prefixCandidate(normalizeRetailCode("036000291452", "upc_a"))).toBe("0036000");
    expect(prefixCandidate(normalizeRetailCode("SKU-1", "code_128"))).toBeNull();
    expect(guessBrandForCode(t.db, normalizeRetailCode("SKU-1", "code_128"))).toBeNull();
  });
});

describe("materializeScannedCatalogItem", () => {
  it("creates the product and saves the barcode as a verified catalog barcode, atomically", () => {
    const r = materializeScannedCatalogItem(t.db, { raw: TEAL_SPOOL, format: "ean_13", catalogItemId: itemId("99101") }, NOW);
    expect(r.product).toMatchObject({
      colorName: "Test Teal",
      format: "spool",
      netWeightG: 1000,
      bambuColorCode: "99101",
      amsHex: null,
      dataSource: "bambu_seed",
      sourceRef: "99101|spool|1000",
    });
    expect(r.barcode).toMatchObject({ code: TEAL_SPOOL, productId: r.product.id, source: "seeded", verifiedAt: NOW });
    // The Bambu Lab brand was created with its GTIN blocks.
    expect(findBrandByName(t.db, "Bambu Lab")!.barcodePrefixes).toEqual([...BAMBU_GTIN_PREFIXES]);

    // Next scan: the owner's own (verified) barcode, nothing to confirm.
    const again = expectKind(resolveScan(t.db, TEAL_SPOOL, "ean_13", opts), "known");
    expect(again).toMatchObject({ needsConfirmation: false, product: { id: r.product.id } });
  });

  it("the refill GTIN of the same color becomes its own refill product; known packaging beats packFormat", () => {
    const spool = materializeScannedCatalogItem(t.db, { raw: TEAL_SPOOL, catalogItemId: itemId("99101"), packFormat: "refill" }, NOW);
    const refill = materializeScannedCatalogItem(t.db, { raw: TEAL_REFILL, catalogItemId: itemId("99101") }, NOW);
    expect(spool.product.format).toBe("spool");
    expect(refill.product).toMatchObject({ format: "refill", emptySpoolWeightG: null });
    expect(refill.product.id).not.toBe(spool.product.id);
    expect(refill.product.brandId).toBe(spool.product.brandId);
  });

  it("an unknown packaging takes packFormat (default spool)", () => {
    const a = materializeScannedCatalogItem(t.db, { raw: GLASS_NULL_FORMAT, catalogItemId: itemId("99102") }, NOW);
    expect(a.product.format).toBe("spool");
    t.db.delete(barcodes).run();
    const b = materializeScannedCatalogItem(
      t.db,
      { raw: GLASS_NULL_FORMAT, catalogItemId: itemId("99102"), packFormat: "refill" },
      NOW,
    );
    expect(b.product.format).toBe("refill");
    expect(b.product.colorHexes).toEqual(["#A1B2C3", "#D4E5F6"]);
  });

  it("refuses a color that isn't a match for the code, and rolls back on a conflict or an archived product", () => {
    const before = t.db.select().from(products).all().length;
    expectInventoryError(
      () => materializeScannedCatalogItem(t.db, { raw: TEAL_SPOOL, catalogItemId: itemId(TESTBRAND_LIME.sourceRef) }),
      "invalid",
      "catalogItemId",
    );

    // Saved for another product meanwhile: conflict, and the catalog product isn't left behind.
    const b = createBrand(t.db, { name: "Elsewhere" });
    const other = createProduct(t.db, { brandId: b.id, material: "PLA", colorName: "Other", netWeightG: 1000 });
    t.db.insert(barcodes).values({ code: TEAL_SPOOL, symbology: "ean13", productId: other.id, source: "manual" }).run();
    expectInventoryError(() => materializeScannedCatalogItem(t.db, { raw: TEAL_SPOOL, catalogItemId: itemId("99101") }), "conflict", "raw");
    expect(t.db.select().from(products).all().length).toBe(before + 1); // only "Other"
    t.db.delete(barcodes).run();

    const made = materializeScannedCatalogItem(t.db, { raw: TEAL_SPOOL, catalogItemId: itemId("99101") }, NOW);
    archiveProduct(t.db, made.product.id);
    t.db.delete(barcodes).run();
    const err = expectInventoryError(
      () => materializeScannedCatalogItem(t.db, { raw: TEAL_SPOOL, catalogItemId: itemId("99101") }),
      "invalid",
      "productId",
    );
    expect(err.message).toMatch(/archived/);
    expect(t.db.select().from(barcodes).all()).toHaveLength(0);
  });
});

describe("learnBrandPrefix", () => {
  const code = normalizeRetailCode(gtin13("401234500001"), "ean_13");

  it("adds the 7-digit prefix once to a brand without a covering prefix", () => {
    const b = createBrand(t.db, { name: "Testbrand", barcodePrefixes: ["999"] });
    expect(learnBrandPrefix(t.db, b.id, code)?.barcodePrefixes).toEqual(["999", "4012345"]);
    expect(learnBrandPrefix(t.db, b.id, code)).toBeNull();
    expect(findBrandByName(t.db, "Testbrand")!.barcodePrefixes).toEqual(["999", "4012345"]);
    // The next unknown code of that block guesses the brand.
    const next = gtin13("401234599991");
    expect(expectKind(resolveScan(t.db, next, "ean_13", opts), "unknown").brandGuess).toEqual({ id: b.id, name: "Testbrand" });
  });

  it("skips Bambu Lab, archived brands, covered codes, codes without a candidate and full prefix lists", () => {
    const bambu = bambuBrand(t.db);
    expect(learnBrandPrefix(t.db, bambu.id, code)).toBeNull();
    const covered = createBrand(t.db, { name: "Covered", barcodePrefixes: ["40123"] });
    expect(learnBrandPrefix(t.db, covered.id, code)).toBeNull();
    const gone = createBrand(t.db, { name: "Gone" });
    archiveBrand(t.db, gone.id);
    expect(learnBrandPrefix(t.db, gone.id, code)).toBeNull();
    const raw = createBrand(t.db, { name: "Raw" });
    expect(learnBrandPrefix(t.db, raw.id, normalizeRetailCode("SKU-9", "code_128"))).toBeNull();
    const full = createBrand(t.db, {
      name: "Full",
      barcodePrefixes: Array.from({ length: MAX_BRAND_PREFIXES }, (_, i) => String(100 + i)),
    });
    expect(learnBrandPrefix(t.db, full.id, code)).toBeNull();
    expect(t.db.select().from(brands).where(eq(brands.id, full.id)).get()!.barcodePrefixes).toHaveLength(MAX_BRAND_PREFIXES);
  });
});
