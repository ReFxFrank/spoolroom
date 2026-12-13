// Phase 3: the catalog cache is rebuildable, so it stays out of the JSON backup, and backup format
// v1 (written before the catalog existed) still round-trips.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { catalogGtins, catalogItems, catalogSources } from "@/db/schema/catalog";
import { products } from "@/db/schema/inventory";
import { materializeCatalogItem } from "@/lib/catalog/materialize";
import { replaceCatalog } from "@/lib/catalog/store";
import { ALL_TEST_RECORDS, ALL_VERSIONS } from "@/lib/catalog/__tests__/catalog-fixtures";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { BACKUP_TABLES, BACKUP_VERSION, exportBackup, parseBackup, restoreBackup, wipeInventory } from "../backup";
import { bambuJadeWhite } from "./fixtures";

let t: TestDb;
beforeEach(() => {
  t = openTestDb({ file: true });
});
afterEach(() => t.close());

function catalogDump() {
  return {
    items: t.db.select().from(catalogItems).orderBy(catalogItems.id).all(),
    gtins: t.db.select().from(catalogGtins).orderBy(catalogGtins.id).all(),
    sources: t.db.select().from(catalogSources).orderBy(catalogSources.source).all(),
  };
}

describe("backup and the catalog cache", () => {
  it("keeps catalog tables out of BACKUP_TABLES and out of exports", () => {
    expect(BACKUP_TABLES.some((name) => name.startsWith("catalog_"))).toBe(false);
    replaceCatalog(t.db, ALL_TEST_RECORDS, { versions: ALL_VERSIONS });
    const backup = exportBackup(t.db);
    expect(backup.version).toBe(1);
    expect(Object.keys(backup.tables).sort()).toEqual([...BACKUP_TABLES].sort());
    expect(JSON.stringify(backup)).not.toContain("Test Purple"); // a catalog-only color
  });

  it("round-trips a v1 backup with materialized products while the catalog stays as it is", () => {
    expect(BACKUP_VERSION).toBe(1);
    bambuJadeWhite(t.db);
    replaceCatalog(t.db, ALL_TEST_RECORDS, { versions: ALL_VERSIONS });
    const tealId = (t.sqlite.prepare("select id from catalog_items where source_ref = '99101'").get() as { id: number }).id;
    materializeCatalogItem(t.db, { catalogItemId: tealId, format: "spool" });
    const productsBefore = t.db.select().from(products).orderBy(products.id).all();
    const catalogBefore = catalogDump();

    // Through JSON, as a downloaded file would be.
    const file = JSON.parse(JSON.stringify(exportBackup(t.db)));
    wipeInventory(t.db);
    expect(t.db.select().from(products).all()).toEqual([]);
    expect(catalogDump()).toEqual(catalogBefore);

    restoreBackup(t.db, parseBackup(file));
    expect(t.db.select().from(products).orderBy(products.id).all()).toEqual(productsBefore);
    expect(catalogDump()).toEqual(catalogBefore);
    expect(t.sqlite.pragma("foreign_key_check")).toEqual([]);

    // The restored product is still recognised as that catalog color (idempotent materialize).
    const again = materializeCatalogItem(t.db, { catalogItemId: tealId, format: "spool" });
    expect(again.id).toBe(productsBefore.find((p) => p.sourceRef === "99101|spool|1000")!.id);
  });

  it("rejects a backup that smuggles in catalog tables (format v1 is a closed set)", () => {
    const file = JSON.parse(JSON.stringify(exportBackup(t.db)));
    file.tables.catalog_items = [];
    expect(() => parseBackup(file)).toThrow(/damaged or incomplete/);
  });
});
