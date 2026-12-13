// Matching a read label to the owner's products and the catalog, on the fictional catalog fixtures.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrand } from "@/lib/inventory/brands";
import { archiveProduct, createProduct } from "@/lib/inventory/products";
import { replaceCatalog } from "@/lib/catalog/store";
import * as fx from "@/lib/catalog/__tests__/catalog-fixtures";
import { learnBarcode } from "@/lib/scan/barcodes";
import { matchLabelCandidates } from "../match";
import { normalizeLabelOutput } from "../normalize";
import type { LabelOutput } from "../prompt";
import { bambuOutput, testbrandOutput } from "./helpers";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
  replaceCatalog(t.db, fx.ALL_TEST_RECORDS, { versions: fx.ALL_VERSIONS });
});
afterEach(() => t.close());

const v = <T>(value: T | null, confidence = 0.9) => ({ value, confidence: value === null ? 0 : confidence });
const match = (o: LabelOutput) => matchLabelCandidates(t.db, normalizeLabelOutput(o));
const LIME_GTIN = fx.TESTBRAND_LIME.sizes[0].gtin!;

describe("Bambu: maker code", () => {
  it("the 5-digit code wins even when the color name is misread", () => {
    const c = match(bambuOutput({ colorName: v("Teel"), line: v(null) }));
    expect(c[0]).toMatchObject({ kind: "catalog", source: "bambustudio", makerCode: "99101", colorName: "Test Teal" });
    expect(c[0].matchReason).toBe("Color code 99101 matches");
  });

  it("a full Bambu read ranks the exact color first and every candidate has a reason", () => {
    const c = match(bambuOutput());
    expect(c[0]).toMatchObject({ makerCode: "99101", colorName: "Test Teal" });
    expect(c.length).toBeLessThanOrEqual(8);
    for (const cand of c) expect(cand.matchReason).toBeTruthy();
  });

  it("Robin's own product with that code comes back as their product, catalog row hidden", () => {
    const brand = createBrand(t.db, { name: "Bambu Lab" });
    const mine = createProduct(t.db, {
      brandId: brand.id,
      line: "PLA Basic",
      material: "PLA",
      colorName: "Test Teal",
      bambuColorCode: "99101",
      netWeightG: 1000,
      format: "spool",
    });
    const c = match(bambuOutput());
    expect(c[0]).toMatchObject({ kind: "product", productId: mine.id });
    expect(c[0].matchReason).toBe("Your product. Color code 99101 matches");
    expect(c.filter((x) => x.kind === "catalog" && x.makerCode === "99101")).toEqual([]);
  });

  it("an archived product is not offered", () => {
    const brand = createBrand(t.db, { name: "Bambu Lab" });
    const mine = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: "Test Teal", bambuColorCode: "99101", netWeightG: 1000 });
    archiveProduct(t.db, mine.id);
    expect(match(bambuOutput()).some((x) => x.kind === "product")).toBe(false);
  });
});

describe("third-party brands", () => {
  it("brand + line + color picks the right brand over a rebadge with the same color", () => {
    const c = match(testbrandOutput());
    expect(c[0]).toMatchObject({ kind: "catalog", brandName: "Testbrand", colorName: "Lime Testcolor" });
    expect(c[0].matchReason).toBe("Brand, line and color match");
    const rebadge = c.findIndex((x) => x.brandName === "E2E Filaments");
    expect(rebadge === -1 || rebadge > 0).toBe(true);
  });

  it("brand + color without a line, and a material that settles it", () => {
    const c = match(testbrandOutput({ brand: v("E2E Filaments"), line: v(null), material: v("PETG"), colorName: v("Test Purple") }));
    expect(c[0]).toMatchObject({ source: "spoolmandb", colorName: "Test Purple", material: "PETG" });
    expect(c[0].matchReason).toBe("Brand, material and color match");
  });

  it("brand spelling differences still match (case, spacing)", () => {
    const c = match(testbrandOutput({ brand: v("TESTBRAND"), line: v(null) }));
    expect(c[0]).toMatchObject({ brandName: "Testbrand", colorName: "Lime Testcolor" });
  });

  it("a brand nobody knows with an unknown color returns nothing (never invents a match)", () => {
    expect(match(testbrandOutput({ brand: v("Nobrand"), line: v("Hyper PLA"), colorName: v("Sky Blue") }))).toEqual([]);
  });

  it("a third-party product Robin typed by hand is found by brand and color", () => {
    const brand = createBrand(t.db, { name: "Handmade Filament Co" });
    const mine = createProduct(t.db, { brandId: brand.id, material: "PETG", colorName: "Ocean Mist", netWeightG: 1000 });
    const c = match(testbrandOutput({ brand: v("Handmade Filament Co"), line: v(null), material: v("PETG"), colorName: v("Ocean Mist") }));
    expect(c[0]).toMatchObject({ kind: "product", productId: mine.id });
    expect(c[0].matchReason).toBe("Your product. Brand, material and color match");
  });
});

describe("barcode digits", () => {
  it("a catalog GTIN finds both rebadges; the brand on the label decides the order", () => {
    const blank = { brand: v(null), line: v(null), material: v(null), colorName: v(null), netWeightG: v(null), diameterMm: v(null) };
    const c = match(testbrandOutput({ ...blank, barcode: v(LIME_GTIN) }));
    expect(c.map((x) => x.brandName).sort()).toEqual(["E2E Filaments", "Testbrand"]);
    expect(c[0].matchReason).toBe("Barcode matches the catalog");
    const e2e = match(testbrandOutput({ ...blank, brand: v("E2E Filaments"), barcode: v(LIME_GTIN) }));
    expect(e2e[0]).toMatchObject({ brandName: "E2E Filaments" });
  });

  it("a barcode Robin saved comes first as their product", () => {
    const brand = createBrand(t.db, { name: "Mystery Spools" });
    const mine = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: "Fog", netWeightG: 1000 });
    learnBarcode(t.db, { raw: "4006381333931", format: "ean_13", productId: mine.id });
    const c = match(testbrandOutput({ brand: v(null), line: v(null), colorName: v(null), barcode: v("4006381333931") }));
    expect(c[0]).toMatchObject({ kind: "product", productId: mine.id });
    expect(c[0].matchReason).toBe("Your product. Barcode is one you saved");
  });
});
