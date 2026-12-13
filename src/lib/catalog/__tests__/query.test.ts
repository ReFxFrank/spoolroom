import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrand } from "@/lib/inventory/brands";
import { archiveProduct, createProduct } from "@/lib/inventory/products";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { materializeCatalogItem } from "../materialize";
import {
  findCatalogByGtin,
  getCatalogItem,
  guessBrandFromPrefix,
  listCatalogBrands,
  listCatalogColors,
  listCatalogLines,
  searchCatalog,
} from "../query";
import { replaceCatalog } from "../store";
import type { CatalogRecord } from "../types";
import {
  ALL_TEST_RECORDS,
  ALL_VERSIONS,
  BAMBU_TEST_TEAL,
  E2E_LIME_REBADGE,
  gtin13,
  rec,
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

describe("findCatalogByGtin", () => {
  it("returns every color a GTIN maps to (rebadged brands), source order first", () => {
    const matches = findCatalogByGtin(t.db, gtin13("400000000001"));
    expect(matches.map((m) => m.item.brandName).sort()).toEqual(["E2E Filaments", "Testbrand"]);
    expect(matches.every((m) => m.format === "spool" && m.netWeightG === 750 && m.gtinSource === "ofd")).toBe(true);
  });

  it("carries packaging per GTIN, including unknown (null) format", () => {
    const [spool] = findCatalogByGtin(t.db, gtin13("697533703901"));
    expect(spool).toMatchObject({ format: "spool", gtinSource: "ofd" });
    expect(spool.item).toMatchObject({ source: "bambustudio", makerCode: "99101", colorName: "Test Teal", productIds: [] });
    expect(findCatalogByGtin(t.db, gtin13("697533703902"))[0].format).toBe("refill");
    expect(findCatalogByGtin(t.db, gtin13("697533703903"))[0].format).toBeNull();
  });

  it("ignores unknown, malformed and stale codes", () => {
    expect(findCatalogByGtin(t.db, gtin13("123456789012"))).toEqual([]);
    expect(findCatalogByGtin(t.db, "not a code")).toEqual([]);
    replaceCatalog(t.db, ALL_TEST_RECORDS.filter((r) => r !== TESTBRAND_LIME && r !== E2E_LIME_REBADGE), {
      versions: ALL_VERSIONS,
    });
    expect(findCatalogByGtin(t.db, gtin13("400000000001"))).toEqual([]);
  });

  it("matches a UPC-A stored in 13-digit form", () => {
    const upc = gtin13("003600029145").slice(1); // 12-digit UPC-A
    replaceCatalog(
      t.db,
      [rec({ source: "ofd", sourceRef: "upc-1", brandName: "Testbrand", colorName: "Upc Testcolor", sizes: [{ gtin: upc, format: "spool", netWeightG: 1000, emptySpoolWeightG: null }] })],
      { versions: {} },
    );
    expect(findCatalogByGtin(t.db, `0${upc}`)).toHaveLength(1);
    expect(findCatalogByGtin(t.db, upc)).toHaveLength(1);
  });
});

describe("guessBrandFromPrefix", () => {
  it("prefers Robin's own brand prefixes (longest wins)", () => {
    createBrand(t.db, { name: "Testbrand", barcodePrefixes: ["4000000"] });
    createBrand(t.db, { name: "E2E Filaments", barcodePrefixes: ["40000000"] });
    expect(guessBrandFromPrefix(t.db, gtin13("400000000001"))).toBe("E2E Filaments");
  });

  it("falls back to Bambu Lab's GTIN blocks, in Robin's spelling of the brand", () => {
    expect(guessBrandFromPrefix(t.db, gtin13("697533703999"))).toBe("Bambu Lab");
    expect(guessBrandFromPrefix(t.db, gtin13("693728551000"))).toBe("Bambu Lab");
    createBrand(t.db, { name: "BAMBU LAB" });
    expect(guessBrandFromPrefix(t.db, gtin13("697725242000"))).toBe("BAMBU LAB");
  });

  it("returns null for codes nobody claims", () => {
    expect(guessBrandFromPrefix(t.db, gtin13("123456789012"))).toBeNull();
    expect(guessBrandFromPrefix(t.db, "S-0042")).toBeNull();
  });
});

describe("cascade listing", () => {
  it("lists Robin's brands first, then catalog-only brands A-Z, with counts", () => {
    const mine = createBrand(t.db, { name: "bambu lab" });
    createProduct(t.db, { brandId: mine.id, material: "PLA", colorName: "Hand Teal", netWeightG: 1000 });
    const brands = listCatalogBrands(t.db);
    expect(brands.map((b) => b.name)).toEqual(["bambu lab", "E2E Filaments", "Testbrand"]);
    expect(brands[0]).toEqual({ name: "bambu lab", brandId: mine.id, catalogCount: 2, productCount: 1 });
    expect(brands[1]).toMatchObject({ brandId: null, catalogCount: 2, productCount: 0 });
    expect(listCatalogBrands(t.db, { q: "e2e" }).map((b) => b.name)).toEqual(["E2E Filaments"]);
    expect(listCatalogBrands(t.db, { q: "bambulab" }).map((b) => b.name)).toEqual(["bambu lab"]);
  });

  it("lists lines per brand, merging Robin's products", () => {
    const brand = createBrand(t.db, { name: "E2E Filaments" });
    createProduct(t.db, { brandId: brand.id, material: "TPU", colorName: "Flexy Testcolor", netWeightG: 500 });
    expect(listCatalogLines(t.db, "e2e filaments")).toEqual([
      { line: null, material: "TPU", catalogCount: 0, productCount: 1 },
      { line: null, material: "PETG", catalogCount: 1, productCount: 0 },
      { line: "Rebadge PLA", material: "PLA", catalogCount: 1, productCount: 0 },
    ]);
  });

  it("lists colors with Robin's product in place of the catalog row it came from", () => {
    const tealId = itemId("99101");
    const before = listCatalogColors(t.db, "Bambu Lab", "PLA Basic", "PLA");
    expect(before).toEqual([
      expect.objectContaining({ kind: "catalog", catalogItemId: tealId, colorName: "Test Teal", hex: "#12A4B6", makerCode: "99101" }),
    ]);
    const product = materializeCatalogItem(t.db, { catalogItemId: tealId, format: "spool" });
    const after = listCatalogColors(t.db, "bambu lab", "pla basic", "pla");
    expect(after).toEqual([expect.objectContaining({ kind: "product", productId: product.id, colorName: "Test Teal", format: "spool" })]);
    // Archived: the catalog row shows again.
    archiveProduct(t.db, product.id);
    expect(listCatalogColors(t.db, "Bambu Lab", "PLA Basic", "PLA")[0]).toMatchObject({ kind: "catalog", catalogItemId: tealId });
  });

  it("treats a hand-made product with the same brand and Bambu code as that color", () => {
    const brand = createBrand(t.db, { name: "Bambu Lab" });
    const p = createProduct(t.db, {
      brandId: brand.id,
      line: "PLA Basic",
      material: "PLA",
      colorName: "Test Teal",
      bambuColorCode: "99101",
      netWeightG: 1000,
    });
    expect(listCatalogColors(t.db, "Bambu Lab", "PLA Basic", "PLA")).toEqual([
      expect.objectContaining({ kind: "product", productId: p.id }),
    ]);
    expect(getCatalogItem(t.db, itemId("99101"))?.productIds).toEqual([p.id]);
  });
});

describe("searchCatalog", () => {
  it("ranks the more trusted source first when a shorter brand name has the same line and color", () => {
    replaceCatalog(
      t.db,
      [
        ...ALL_TEST_RECORDS,
        rec({ source: "bambustudio", sourceRef: "99177", brandName: "Bambu Lab", line: "PLA Basic", colorName: "Test Quartz", makerCode: "99177" }),
        rec({ source: "ofd", sourceRef: "ofd-quartz", brandName: "Tb", line: "PLA Basic", colorName: "Test Quartz" }),
      ],
      { versions: ALL_VERSIONS },
    );
    const hits = searchCatalog(t.db, "pla basic quartz");
    expect(hits.map((p) => p.brandName)).toEqual(["Bambu Lab", "Tb"]);
  });

  it("finds catalog colors by name, code, line and hex", () => {
    const names = (q: string) => searchCatalog(t.db, q).map((p) => p.colorName);
    expect(names("test teal")).toEqual(["Test Teal"]);
    expect(names("99101")).toEqual(["Test Teal"]);
    expect(names("pla basic teal")).toEqual(["Test Teal"]);
    expect(names("#7FD13B")).toEqual(["Lime Testcolor", "Lime Testcolor"]);
    expect(names("testline")).toEqual(["Lime Testcolor"]);
    expect(names("TÉST pürple")).toEqual(["Test Purple"]);
    expect(names("")).toEqual([]);
    expect(names("nothing-like-this")).toEqual([]);
  });

  it("puts Robin's products first and hides the catalog rows they come from", () => {
    const product = materializeCatalogItem(t.db, { catalogItemId: itemId("99101"), format: "refill" });
    const brand = createBrand(t.db, { name: "Testbrand" });
    const mine = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: "Teal Mine", netWeightG: 1000 });
    const hits = searchCatalog(t.db, "teal");
    expect(hits.every((h) => h.kind === "product")).toBe(true);
    expect(hits.map((h) => (h.kind === "product" ? h.productId : 0)).sort()).toEqual([mine.id, product.id].sort());
    // Products first, then catalog colors.
    const mixed = searchCatalog(t.db, "test");
    const firstCatalog = mixed.findIndex((h) => h.kind === "catalog");
    expect(firstCatalog).toBeGreaterThan(0);
    expect(mixed.slice(firstCatalog).every((h) => h.kind === "catalog")).toBe(true);
    expect(mixed.some((h) => h.kind === "catalog" && h.makerCode === "99101")).toBe(false);
  });

  it("ranks an exact 5-digit code and an exact hex first", () => {
    replaceCatalog(
      t.db,
      [
        ...ALL_TEST_RECORDS,
        rec({ source: "ofd", sourceRef: "noise-1", brandName: "Testbrand", colorName: "Code 99101 Lookalike Long Name" }),
        rec({ source: "ofd", sourceRef: "noise-2", brandName: "Testbrand", colorName: "Hexy", hexes: ["#12A4B7"], makerCode: "12a4b6" }),
      ],
      { versions: ALL_VERSIONS },
    );
    expect(searchCatalog(t.db, "99101")[0]).toMatchObject({ kind: "catalog", makerCode: "99101" });
    expect(searchCatalog(t.db, "#12A4B6")[0]).toMatchObject({ colorName: "Test Teal" });
  });

  it("filters by brand and honours the limit", () => {
    expect(searchCatalog(t.db, "lime", { brandName: "testbrand" }).map((p) => p.brandName)).toEqual(["Testbrand"]);
    expect(searchCatalog(t.db, "pla", { limit: 1 })).toHaveLength(1);
  });

  it("hides stale rows", () => {
    replaceCatalog(t.db, ALL_TEST_RECORDS.filter((r) => r !== BAMBU_TEST_TEAL), { versions: ALL_VERSIONS });
    expect(searchCatalog(t.db, "test teal")).toEqual([]);
    expect(listCatalogColors(t.db, "Bambu Lab", "PLA Basic", "PLA")).toEqual([]);
  });
});

describe("search performance (Phase 3 gate: under 200 ms)", () => {
  it("answers typeahead queries over 25,000 catalog rows quickly", () => {
    const colors = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel", "India", "Juliet"];
    const lines = ["PLA Basic", "PLA Matte", "PETG HF", "ABS", "TPU 95A", "Silk PLA", "PLA Plus", "ASA"];
    const records: CatalogRecord[] = [];
    for (let i = 0; i < 25_000; i++) {
      const line = lines[i % lines.length];
      const code = String(10000 + i).padStart(5, "0");
      records.push(
        rec({
          source: i % 3 === 0 ? "bambustudio" : i % 3 === 1 ? "ofd" : "spoolmandb",
          sourceRef: `perf-${i}`,
          brandName: i % 3 === 0 ? "Bambu Lab" : `Testbrand ${i % 200}`,
          line,
          material: line.split(" ")[0],
          colorName: `${colors[i % colors.length]} Test ${Math.floor(i / colors.length)}`,
          hexes: [`#${(i * 2654435761 >>> 8).toString(16).padStart(6, "0").slice(-6).toUpperCase()}`],
          makerCode: code,
        }),
      );
    }
    const write = performance.now();
    replaceCatalog(t.db, records, { versions: ALL_VERSIONS });
    const writeMs = performance.now() - write;

    const queries = ["pla basic 10096", "pla basic alpha", "10096", "echo test 12", "#1F79E5", "testbrand 17 silk", "abs"];
    searchCatalog(t.db, "warm up");
    const times: Record<string, number> = {};
    for (const q of queries) {
      const start = performance.now();
      const hits = searchCatalog(t.db, q);
      times[q] = Math.round((performance.now() - start) * 10) / 10;
      if (q.includes("10096")) expect(hits[0]).toMatchObject({ kind: "catalog", makerCode: "10096" });
    }
    console.info(`[catalog perf] import 25k rows: ${Math.round(writeMs)} ms; search ms:`, times);
    // Target < 20 ms; the gate is 200 ms. Generous margin for slow CI machines.
    for (const ms of Object.values(times)) expect(ms).toBeLessThan(200);
  });
});
