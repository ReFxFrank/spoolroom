import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrand } from "@/lib/inventory/brands";
import { createProduct, getProductDetail, updateProduct } from "@/lib/inventory/products";
import type { ProductInput, ProductUpdateInput } from "@/lib/inventory/schemas";
import { openTestDb, type TestDb } from "../../../../../test/db/test-db";
import {
  extraHexesOf,
  formatTempRange,
  hasDetailErrors,
  hasDetailValues,
  hasTag,
  materialOptions,
  newProductFormValues,
  parsePositiveId,
  productFormFieldErrors,
  productFormToInput,
  productSubtitle,
  productToFormValues,
  returnToWithProduct,
  safeReturnTo,
  splitHexList,
  splitTags,
  stockLine,
  swatchHexes,
  toggleTag,
} from "./catalog-helpers";

describe("parsing helpers", () => {
  it("parses positive ids only", () => {
    expect(parsePositiveId("42")).toBe(42);
    expect(parsePositiveId(" 7 ")).toBe(7);
    expect(parsePositiveId(["3", "4"])).toBe(3);
    expect(parsePositiveId(5)).toBe(5);
    for (const bad of ["0", "-1", "1.5", "abc", "", null, undefined, 0, 1.2, "99999999999999"]) {
      expect(parsePositiveId(bad)).toBeNull();
    }
  });

  it("splits hex lists and adds #", () => {
    expect(splitHexList("#aabbcc, ddeeff  #112233;445566")).toEqual(["#AABBCC", "#DDEEFF", "#112233", "#445566"]);
    expect(splitHexList("")).toEqual([]);
    expect(splitHexList(null)).toEqual([]);
  });

  it("splits, dedupes and toggles tags", () => {
    expect(splitTags(" matte, Silk ,, matte, SILK ")).toEqual(["matte", "Silk"]);
    expect(toggleTag("matte", "silk")).toBe("matte, silk");
    expect(toggleTag("matte, Silk", "silk")).toBe("matte");
    expect(toggleTag("", "cf")).toBe("cf");
    expect(hasTag("matte, CF", "cf")).toBe(true);
    expect(hasTag("matte", "silk")).toBe(false);
  });

  it("lists materials in use first, then common ones, without duplicates", () => {
    const list = materialOptions(["pla", "Nylon-X"]);
    expect(list.slice(0, 2)).toEqual(["pla", "Nylon-X"]);
    expect(list.filter((m) => m.toLowerCase() === "pla")).toHaveLength(1);
    expect(list).toContain("PETG-CF");
  });
});

describe("returnTo", () => {
  it("allows same-site inventory, purchases and catalog paths and sets product", () => {
    expect(returnToWithProduct("/inventory/new", 12)).toBe("/inventory/new?product=12");
    expect(returnToWithProduct("/inventory/count", 3)).toBe("/inventory/count?product=3");
    expect(returnToWithProduct("/purchases/new?vendor=x", 3)).toBe("/purchases/new?vendor=x&product=3");
    expect(returnToWithProduct("/inventory/new?product=1", 9)).toBe("/inventory/new?product=9");
  });

  it("refuses anything that could leave the site or reach other areas", () => {
    for (const bad of [
      "https://evil.example/inventory/new",
      "//evil.example/inventory",
      "/\\evil.example",
      "/login",
      "/api/backup",
      "/settings",
      "inventory/new",
      "/inventory/../api/backup",
      "/inventory/new\n",
      "",
      42,
      null,
    ]) {
      expect(returnToWithProduct(bad, 1)).toBeNull();
      expect(safeReturnTo(bad)).toBeNull();
    }
    expect(safeReturnTo("/inventory/new")).toBe("/inventory/new");
  });
});

describe("product form values", () => {
  it("defaults a new product to 1000 g, 1.75 mm spool", () => {
    expect(newProductFormValues()).toMatchObject({ netWeightG: "1000", diameterMm: "1.75", format: "spool", brandId: "" });
    expect(newProductFormValues({ brandId: 4 }).brandId).toBe("4");
  });

  it("takes a label photo's color, printed hex, weight, diameter, format and Bambu code, validated", () => {
    expect(
      newProductFormValues({
        brandName: "Testbrand",
        colorName: "  Lime   Testcolor ",
        storeHex: "#9aa5b1",
        netWeightG: "750",
        diameterMm: "2.85",
        format: "refill",
        bambuColorCode: "10100",
      }),
    ).toMatchObject({
      brandName: "Testbrand",
      colorName: "Lime Testcolor",
      storeHex: "#9AA5B1",
      netWeightG: "750",
      diameterMm: "2.85",
      format: "refill",
      bambuColorCode: "10100",
    });
    const junk = newProductFormValues({ storeHex: "red", netWeightG: "7", diameterMm: "3", format: "box", bambuColorCode: "12ab5" });
    expect(junk).toMatchObject({ storeHex: "", netWeightG: "1000", diameterMm: "1.75", format: "spool" });
    expect(junk).not.toHaveProperty("bambuColorCode");
    expect(hasDetailValues(newProductFormValues({ format: "refill" }))).toBe(true);
  });

  it("maps the brand from brandId or a typed name, and requires one", () => {
    expect(productFormToInput({ brandId: "3", brandName: "Ignored" }).input).toMatchObject({ brandId: 3 });
    expect(productFormToInput({ brandId: "3" }).input).not.toHaveProperty("brandName");
    const typed = productFormToInput({ brandId: "", brandName: "  Some Brand " });
    expect(typed.input).toMatchObject({ brandName: "Some Brand" });
    expect(typed.input).not.toHaveProperty("brandId");
    expect(typed.brandError).toBeNull();
    expect(productFormToInput({ brandId: "", brandName: "" }).brandError).toMatch(/brand/i);
  });

  it("puts the swatch hex first when extra colors are given", () => {
    expect(productFormToInput({ storeHex: "#112233", extraHexes: "aabbcc, #DDEEFF" }).input.colorHexes).toEqual([
      "#112233",
      "#AABBCC",
      "#DDEEFF",
    ]);
    expect(productFormToInput({ storeHex: "#112233", extraHexes: "" }).input.colorHexes).toEqual([]);
    expect(productFormToInput({ storeHex: "", extraHexes: "aabbcc" }).input.colorHexes).toEqual(["#AABBCC"]);
  });

  it("maps service field errors onto form fields", () => {
    expect(productFormFieldErrors({ colorHexes: "bad", brandName: "x", material: "m" })).toEqual({
      extraHexes: "bad",
      brandId: "x",
      material: "m",
    });
    expect(productFormFieldErrors(undefined)).toBeUndefined();
  });

  it("knows which values and errors belong to More details", () => {
    expect(hasDetailValues(newProductFormValues())).toBe(false);
    expect(hasDetailValues({ ...newProductFormValues(), diameterMm: "2.85" })).toBe(true);
    expect(hasDetailValues({ ...newProductFormValues(), notes: "dry first" })).toBe(true);
    expect(hasDetailErrors({ material: "x" })).toBe(false);
    expect(hasDetailErrors({ nozzleTempMaxC: "x" })).toBe(true);
    expect(hasDetailErrors(undefined)).toBe(false);
  });

  it("computes extra hexes of multi-color products", () => {
    expect(extraHexesOf("#111111", ["#111111", "#222222"])).toEqual(["#222222"]);
    expect(extraHexesOf("#111111", ["#111111"])).toEqual([]);
    expect(extraHexesOf("#111111", ["#222222", "#111111", "#333333"])).toEqual(["#222222", "#333333"]);
    expect(extraHexesOf(null, [])).toEqual([]);
  });
});

describe("display helpers", () => {
  it("formats temperature ranges", () => {
    expect(formatTempRange(190, 230)).toBe("190–230 °C");
    expect(formatTempRange(220, 220)).toBe("220 °C");
    expect(formatTempRange(190, null)).toBe("190 °C or more");
    expect(formatTempRange(null, 230)).toBe("Up to 230 °C");
    expect(formatTempRange(null, null)).toBeNull();
  });

  it("builds a subtitle without repeating the material", () => {
    expect(productSubtitle({ line: "PLA Basic", material: "PLA", modifiers: [] })).toBe("PLA Basic");
    expect(productSubtitle({ line: "Silk+", material: "PLA", modifiers: ["silk"] })).toBe("Silk+ · PLA · silk");
    expect(productSubtitle({ line: null, material: "PETG", modifiers: ["matte", "cf"] })).toBe("PETG · matte, cf");
  });

  it("summarises stock", () => {
    expect(stockLine({ sealed: 2, open: 1, loaded: 0, ordered: 3 })).toBe("2 sealed · 1 open · 3 ordered");
    expect(stockLine({ sealed: 0, open: 0, loaded: 0, ordered: 0 })).toBe("None in stock");
  });

  it("picks swatch hexes", () => {
    expect(swatchHexes({ storeHex: "#111111", colorHexes: ["#111111"] })).toEqual(["#111111"]);
    expect(swatchHexes({ storeHex: "#111111", colorHexes: ["#111111", "#222222"] })).toEqual(["#111111", "#222222"]);
    expect(swatchHexes({ storeHex: null, colorHexes: [] })).toEqual([]);
  });
});

describe("product form through the real services", () => {
  let t: TestDb;
  beforeEach(() => {
    t = openTestDb();
  });
  afterEach(() => t.close());

  it("quick-adds a third-party product with only the four required fields and a new brand", () => {
    const { input, brandError } = productFormToInput({
      ...newProductFormValues(),
      brandName: "Generic Filament Co",
      material: "PETG",
      colorName: "Ocean",
      netWeightG: "750",
    });
    expect(brandError).toBeNull();
    const product = createProduct(t.db, input as ProductInput);
    const detail = getProductDetail(t.db, product.id)!;
    expect(detail.brand.name).toBe("Generic Filament Co");
    expect(product).toMatchObject({
      material: "PETG",
      colorName: "Ocean",
      netWeightG: 750,
      storeHex: null,
      colorHexes: [],
      bambuColorCode: null,
      bambuFilamentId: null,
      diameterMm: 1.75,
      format: "spool",
      dataSource: "manual",
    });
  });

  it("matches a typed brand name to the existing brand", () => {
    const brand = createBrand(t.db, { name: "Some Brand" });
    const { input } = productFormToInput({ brandName: "some brand", material: "PLA", colorName: "Red", netWeightG: "1000" });
    expect(createProduct(t.db, input as ProductInput).brandId).toBe(brand.id);
  });

  it("round-trips every field through productToFormValues and an edit save", () => {
    const brand = createBrand(t.db, { name: "Brand A", defaultEmptySpoolWeightG: 200 });
    const product = createProduct(t.db, {
      brandId: brand.id,
      line: "Line X",
      material: "PLA",
      modifiers: ["matte"],
      colorName: "Dual",
      storeHex: "#112233",
      colorHexes: ["#112233", "#AABBCC"],
      bambuColorCode: "12345",
      bambuFilamentId: "GFX99",
      diameterMm: 2.85,
      netWeightG: 500,
      format: "refill",
      emptySpoolWeightG: 180.5,
      density: 1.24,
      nozzleTempMinC: 190,
      nozzleTempMaxC: 220,
      bedTempMinC: 50,
      bedTempMaxC: 60,
      storeUrl: "https://example.com/p",
      defaultPriceCents: 2499,
      notes: "Dry first",
    });
    const values = productToFormValues(product);
    expect(values).toMatchObject({
      extraHexes: "#AABBCC",
      defaultPriceCents: "24.99",
      emptySpoolWeightG: "180.5",
      diameterMm: "2.85",
      modifiers: "matte",
    });
    const { input } = productFormToInput(values);
    const saved = updateProduct(t.db, product.id, input as ProductUpdateInput);
    expect({ ...saved, updatedAt: null }).toEqual({ ...product, updatedAt: null });
  });

  it("clears optional fields that are emptied on edit", () => {
    const brand = createBrand(t.db, { name: "Brand B" });
    const product = createProduct(t.db, {
      brandId: brand.id,
      material: "PLA",
      colorName: "Red",
      storeHex: "#FF0000",
      netWeightG: 1000,
      notes: "x",
      nozzleTempMinC: 200,
    });
    const values = { ...productToFormValues(product), storeHex: "", notes: "", nozzleTempMinC: "" };
    const saved = updateProduct(t.db, product.id, productFormToInput(values).input as ProductUpdateInput);
    expect(saved).toMatchObject({ storeHex: null, colorHexes: [], notes: null, nozzleTempMinC: null });
  });
});
