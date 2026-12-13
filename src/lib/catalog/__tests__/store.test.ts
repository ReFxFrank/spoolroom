// Phase 3 gate: re-running every import creates no duplicates; every catalog row has a source.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { products } from "@/db/schema/inventory";
import { catalogGtins, catalogItems, catalogSources } from "@/db/schema/catalog";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { bambuJadeWhite } from "../../inventory/__tests__/fixtures";
import { replaceCatalog } from "../store";
import { CATALOG_SOURCES } from "../types";
import {
  ALL_TEST_RECORDS,
  ALL_VERSIONS,
  BAMBU_TEST_GLASS,
  BAMBU_TEST_TEAL,
  gtin13,
  rec,
  size,
  SPOOLMAN_PURPLE,
  TESTBRAND_LIME,
} from "./catalog-fixtures";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

const T1 = new Date("2026-12-01T10:00:00Z");
const T2 = new Date("2026-12-08T10:00:00Z");

function snapshot() {
  return {
    items: t.db.select().from(catalogItems).orderBy(catalogItems.id).all(),
    gtins: t.db.select().from(catalogGtins).orderBy(catalogGtins.id).all(),
  };
}

describe("replaceCatalog", () => {
  it("writes every record with its source and GTINs", () => {
    const r = replaceCatalog(t.db, ALL_TEST_RECORDS, { versions: ALL_VERSIONS }, T1);
    expect(r).toEqual({ items: 5, gtins: 5, stale: 0, skipped: 0 });

    const { items, gtins } = snapshot();
    expect(items).toHaveLength(5);
    for (const row of items) {
      expect(CATALOG_SOURCES).toContain(row.source);
      expect(row.sourceRef.trim()).not.toBe("");
      expect(row.searchText).toBe(row.searchText.toLowerCase());
      expect(row.staleAt).toBeNull();
    }
    for (const g of gtins) expect(CATALOG_SOURCES).toContain(g.source);

    const teal = items.find((i) => i.sourceRef === "99101")!;
    expect(teal).toMatchObject({
      brandName: "Bambu Lab",
      brandKey: "bambu lab",
      line: "PLA Basic",
      hex: "#12A4B6",
      makerCode: "99101",
      emptySpoolWeightG: 250,
    });
    expect(teal.searchText).toContain("99101");
    expect(teal.searchText).toContain("12a4b6");
    // OFD supplied the GTINs on the Bambu row.
    expect(gtins.filter((g) => g.catalogItemId === teal.id).map((g) => [g.format, g.source])).toEqual([
      ["spool", "ofd"],
      ["refill", "ofd"],
    ]);

    // Lowercase hexes are uppercased; the first is the swatch.
    const glass = items.find((i) => i.sourceRef === "99102")!;
    expect(glass.hexes).toEqual(["#A1B2C3", "#D4E5F6"]);
    expect(glass.hex).toBe("#A1B2C3");
  });

  it("is idempotent: a second run keeps the same rows, ids and counts", () => {
    replaceCatalog(t.db, ALL_TEST_RECORDS, { versions: ALL_VERSIONS }, T1);
    const first = snapshot();
    const r = replaceCatalog(t.db, ALL_TEST_RECORDS, { versions: ALL_VERSIONS }, T2);
    const second = snapshot();
    expect(r).toEqual({ items: 5, gtins: 5, stale: 0, skipped: 0 });
    expect(second.items.map((i) => [i.id, i.source, i.sourceRef])).toEqual(first.items.map((i) => [i.id, i.source, i.sourceRef]));
    expect(second.gtins.map((g) => [g.gtin, g.catalogItemId, g.format])).toEqual(
      first.gtins.map((g) => [g.gtin, g.catalogItemId, g.format]),
    );
    expect(second.items[0].createdAt.getTime()).toBe(T1.getTime());
    expect(second.items[0].updatedAt.getTime()).toBe(T2.getTime());
  });

  it("marks rows the source no longer has as stale, keeps them, and revives them when they return", () => {
    replaceCatalog(t.db, ALL_TEST_RECORDS, { versions: ALL_VERSIONS }, T1);
    const without = ALL_TEST_RECORDS.filter((r) => r !== TESTBRAND_LIME);
    const r = replaceCatalog(t.db, without, { versions: ALL_VERSIONS }, T2);
    expect(r.stale).toBe(1);
    const lime = t.db.select().from(catalogItems).where(eq(catalogItems.sourceRef, TESTBRAND_LIME.sourceRef)).get()!;
    expect(lime.staleAt?.getTime()).toBe(T2.getTime());
    expect(t.db.select().from(catalogItems).all()).toHaveLength(5);

    replaceCatalog(t.db, ALL_TEST_RECORDS, { versions: ALL_VERSIONS }, new Date("2026-12-09T10:00:00Z"));
    const back = t.db.select().from(catalogItems).where(eq(catalogItems.id, lime.id)).get()!;
    expect(back.staleAt).toBeNull();
  });

  it("only marks stale within the sources this run imported", () => {
    replaceCatalog(t.db, ALL_TEST_RECORDS, { versions: ALL_VERSIONS }, T1);
    // A run that only imports SpoolmanDB leaves the Bambu and OFD rows alone.
    const r = replaceCatalog(t.db, [SPOOLMAN_PURPLE], { versions: { spoolmandb: ALL_VERSIONS.spoolmandb } }, T2);
    expect(r.stale).toBe(0);
    expect(t.db.select().from(catalogItems).all().every((i) => i.staleAt === null)).toBe(true);
  });

  it("keeps catalog_sources bookkeeping per source", () => {
    replaceCatalog(t.db, ALL_TEST_RECORDS, { versions: ALL_VERSIONS }, T1);
    const rows = t.db.select().from(catalogSources).orderBy(catalogSources.source).all();
    expect(rows.map((r) => [r.source, r.version, r.etag, r.itemCount, r.gtinCount])).toEqual([
      // Barcodes count under the color's source (Bambu colors carry OFD GTINs).
      ["bambustudio", "test-1", '"b1"', 2, 3],
      ["ofd", "test-1", '"o1"', 2, 2],
      ["spoolmandb", "test-1", '"s1"', 1, 0],
    ]);
    for (const r of rows) {
      expect(r.importedAt?.getTime()).toBe(T1.getTime());
      expect(r.checkedAt?.getTime()).toBe(T1.getTime());
      expect(r.lastError).toBeNull();
    }
  });

  it("sanitizes records: drops blanks and bad GTINs, merges a GTIN listed twice, drops inverted temps", () => {
    const shared = gtin13("697533703910");
    const r = replaceCatalog(
      t.db,
      [
        rec({ source: "ofd", sourceRef: "  ", brandName: "Testbrand", colorName: "Nothing" }),
        rec({ source: "ofd", sourceRef: "x1", brandName: "   ", colorName: "Nothing" }),
        rec({
          source: "ofd",
          sourceRef: "x2",
          brandName: "Testbrand",
          colorName: "Odd Testcolor",
          hexes: ["12ab34", "not-a-hex", "#12AB34FF"],
          nozzleTempMinC: 230,
          nozzleTempMaxC: 200,
          sizes: [
            size({ gtin: "4000000000019", format: "spool" }), // wrong check digit
            size({ gtin: "abc", format: "spool" }),
            size({ gtin: shared, format: "spool", netWeightG: 1000 }),
            size({ gtin: shared, format: "refill", netWeightG: 1000 }),
          ],
          sourceUrl: "javascript:alert(1)",
        }),
      ],
      { versions: { ofd: ALL_VERSIONS.ofd } },
      T1,
    );
    expect(r).toMatchObject({ items: 1, gtins: 1, skipped: 2 });
    const row = t.db.select().from(catalogItems).get()!;
    expect(row.hexes).toEqual(["#12AB34", "#12AB34FF"]);
    expect(row.nozzleTempMinC).toBeNull();
    expect(row.nozzleTempMaxC).toBeNull();
    expect(row.sourceUrl).toBeNull();
    const g = t.db.select().from(catalogGtins).all();
    expect(g).toHaveLength(1);
    expect(g[0]).toMatchObject({ gtin: shared, format: null, formatConflict: true, netWeightG: 1000 });
  });

  it("flags only a spool/refill clash as a format conflict, not a GTIN that just doesn't say", () => {
    const clash = gtin13("697533703930");
    const unknown = gtin13("697533703931");
    const half = gtin13("697533703932");
    replaceCatalog(
      t.db,
      [
        {
          ...BAMBU_TEST_TEAL,
          sizes: [
            size({ gtin: clash, format: "spool" }),
            size({ gtin: clash, format: "refill" }),
            size({ gtin: unknown, format: null }),
            // Marked once, unmarked once: unknown, not a conflict.
            size({ gtin: half, format: "spool" }),
            size({ gtin: half, format: null }),
          ],
        },
      ],
      { versions: { bambustudio: ALL_VERSIONS.bambustudio } },
      T1,
    );
    const byGtin = new Map(t.db.select().from(catalogGtins).all().map((g) => [g.gtin, g]));
    expect(byGtin.get(clash)).toMatchObject({ format: null, formatConflict: true });
    expect(byGtin.get(unknown)).toMatchObject({ format: null, formatConflict: false });
    expect(byGtin.get(half)).toMatchObject({ format: null, formatConflict: false });
    // An upstream record that already carries the flag keeps it.
    replaceCatalog(
      t.db,
      [{ ...BAMBU_TEST_TEAL, sizes: [size({ gtin: unknown, format: null, formatConflict: true })] }],
      { versions: { bambustudio: ALL_VERSIONS.bambustudio } },
      T1,
    );
    expect(t.db.select().from(catalogGtins).all()).toEqual([expect.objectContaining({ gtin: unknown, format: null, formatConflict: true })]);
    // The CHECK refuses a conflict with a format.
    expect(() => t.sqlite.prepare("update catalog_gtins set format = 'spool' where gtin = ?").run(unknown)).toThrow(/CHECK/);
  });

  it("de-duplicates records on (source, source_ref) and merges their GTINs", () => {
    const a = { ...BAMBU_TEST_TEAL, sizes: [size({ gtin: gtin13("697533703920") })] };
    const b = { ...BAMBU_TEST_TEAL, colorName: "Ignored Copy", sizes: [size({ gtin: gtin13("697533703921") })] };
    const r = replaceCatalog(t.db, [a, b], { versions: { bambustudio: ALL_VERSIONS.bambustudio } }, T1);
    expect(r.items).toBe(1);
    expect(r.gtins).toBe(2);
    expect(t.db.select().from(catalogItems).get()!.colorName).toBe("Test Teal");
  });

  it("never touches Robin's products", () => {
    const p = bambuJadeWhite(t.db);
    replaceCatalog(t.db, ALL_TEST_RECORDS, { versions: ALL_VERSIONS }, T1);
    replaceCatalog(t.db, [BAMBU_TEST_GLASS], { versions: ALL_VERSIONS }, T2);
    expect(t.db.select().from(products).all()).toEqual([p]);
  });
});
