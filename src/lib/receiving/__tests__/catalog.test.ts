// Phase 3: receiving-session lines that are catalog colors (a scanned GTIN the catalog knows) are
// materialized into products inside the save's transaction, and their barcodes are saved as
// verified catalog barcodes. Catalog data is fictional (catalog-fixtures.ts).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { barcodes, brands, products, purchases, spools } from "@/db/schema/inventory";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import {
  ALL_TEST_RECORDS,
  ALL_VERSIONS,
  BAMBU_TEST_GLASS,
  BAMBU_TEST_TEAL,
  BAMBU_TEST_TWIN,
  TESTBRAND_LIME,
} from "@/lib/catalog/__tests__/catalog-fixtures";
import { materializeCatalogItem } from "@/lib/catalog/materialize";
import { replaceCatalog } from "@/lib/catalog/store";
import { InventoryError } from "@/lib/inventory/errors";
import { archiveProduct } from "@/lib/inventory/products";
import { markBothPackagingGtin } from "@/lib/inventory/settings";
import { polymakerTeal } from "@/lib/inventory/__tests__/fixtures";
import { resolveScan } from "@/lib/scan/resolve";
import { saveReceivingSession } from "../session";

const NOW = new Date("2026-12-12T15:00:00Z");
const TEAL_SPOOL = BAMBU_TEST_TEAL.sizes[0].gtin!;
const GLASS = BAMBU_TEST_GLASS.sizes[0].gtin!;
const TWIN = BAMBU_TEST_TWIN.sizes[0].gtin!;

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
  replaceCatalog(t.db, ALL_TEST_RECORDS, { versions: ALL_VERSIONS });
});
afterEach(() => t.close());

function itemId(sourceRef: string): number {
  return (t.sqlite.prepare("select id from catalog_items where source_ref = ?").get(sourceRef) as { id: number }).id;
}

function counts() {
  return {
    products: t.db.select().from(products).all().length,
    brands: t.db.select().from(brands).all().length,
    barcodes: t.db.select().from(barcodes).all().length,
    spools: t.db.select().from(spools).all().length,
    purchases: t.db.select().from(purchases).all().length,
  };
}

describe("saveReceivingSession: catalog lines", () => {
  it("materializes catalog lines, saves their barcodes verified and links the spools to the purchase", () => {
    const { product: teal } = polymakerTeal(t.db);
    const r = saveReceivingSession(
      t.db,
      {
        vendor: "Test store",
        items: [
          {
            catalog: { catalogItemId: itemId("99101"), format: "spool", netWeightG: 1000 },
            quantity: 2,
            pricePaidCents: "19.99",
            barcode: { raw: TEAL_SPOOL, format: "ean_13" },
          },
          {
            catalog: { catalogItemId: itemId("99102"), format: "refill", netWeightG: null },
            barcode: { raw: GLASS, format: "ean_13" },
          },
          { productId: teal.id, quantity: 1 },
        ],
      },
      NOW,
    );
    // GLASS doesn't say spool or refill: the packaging chosen on the line (refill) is saved with it.
    expect(r.counts).toMatchObject({ items: 3, spools: 4, created: 4, barcodesLearned: 2 });
    const tealCat = t.db.select().from(products).all().find((p) => p.sourceRef === "99101|spool|1000")!;
    const glass = t.db.select().from(products).all().find((p) => p.sourceRef === "99102|refill|1000")!;
    expect(tealCat).toMatchObject({ colorName: "Test Teal", format: "spool", amsHex: null, dataSource: "bambu_seed" });
    expect(glass).toMatchObject({ format: "refill", emptySpoolWeightG: null });
    expect(r.items.map((i) => [i.productId, i.catalogItemId])).toEqual([
      [tealCat.id, itemId("99101")],
      [glass.id, itemId("99102")],
      [teal.id, null],
    ]);
    expect(r.spools.map((s) => s.purchaseId)).toEqual(Array(4).fill(r.purchase.id));
    expect(r.spools.filter((s) => s.productId === tealCat.id).map((s) => s.pricePaidCents)).toEqual([1999, 1999]);
    const saved = t.db.select().from(barcodes).all();
    expect(saved.map((b) => b.productId).sort()).toEqual([tealCat.id, glass.id].sort());
    for (const b of saved) {
      expect(b.source).toBe("seeded");
      expect(b.verifiedAt).toEqual(NOW);
    }

    // The same box in the next delivery: the owner's own barcode now, not a catalog match.
    expect(resolveScan(t.db, TEAL_SPOOL, "ean_13", { appOrigin: "" })).toMatchObject({
      kind: "known",
      needsConfirmation: false,
      product: { id: tealCat.id },
    });
    expect(resolveScan(t.db, GLASS, "ean_13", { appOrigin: "" })).toMatchObject({ kind: "known", product: { id: glass.id } });

    // Saving the same catalog color again reuses the product (idempotent).
    saveReceivingSession(
      t.db,
      { vendor: "Test store", items: [{ catalog: { catalogItemId: itemId("99101"), format: "spool", netWeightG: 1000 } }] },
      NOW,
    );
    expect(t.db.select().from(products).all().filter((p) => p.sourceRef === "99101|spool|1000")).toHaveLength(1);
  });

  it("doesn't save a GTIN the catalog lists as both spool and refill (asked again next time)", () => {
    replaceCatalog(t.db, [...ALL_TEST_RECORDS, BAMBU_TEST_TWIN], { versions: ALL_VERSIONS });
    const r = saveReceivingSession(
      t.db,
      {
        vendor: "Test store",
        items: [{ catalog: { catalogItemId: itemId("99103"), format: "refill", netWeightG: 1000 }, barcode: { raw: TWIN, format: "ean_13" } }],
      },
      NOW,
    );
    expect(r.counts).toMatchObject({ items: 1, created: 1, barcodesLearned: 0 });
    expect(t.db.select().from(products).all().find((p) => p.sourceRef === "99103|refill|1000")).toBeTruthy();
    expect(t.db.select().from(barcodes).all()).toHaveLength(0);
    expect(resolveScan(t.db, TWIN, "ean_13", { appOrigin: "" })).toMatchObject({ kind: "catalog" });
  });

  it("doesn't save a GTIN Robin marked as on both spool and refill boxes", () => {
    const canonical = resolveScan(t.db, GLASS, "ean_13", { appOrigin: "" });
    if (canonical.kind !== "catalog") throw new Error("expected catalog");
    markBothPackagingGtin(t.db, canonical.candidates[0].gtin);
    markBothPackagingGtin(t.db, canonical.candidates[0].gtin); // idempotent
    const again = resolveScan(t.db, GLASS, "ean_13", { appOrigin: "" });
    expect(again).toMatchObject({ kind: "catalog", candidates: [{ format: null, formatConflict: true, markedBoth: true }] });
    const r = saveReceivingSession(
      t.db,
      {
        vendor: "Test store",
        items: [
          { catalog: { catalogItemId: itemId("99102"), format: "spool", netWeightG: 1000 }, barcode: { raw: GLASS, format: "ean_13" } },
          { catalog: { catalogItemId: itemId("99102"), format: "refill", netWeightG: 1000 }, barcode: { raw: GLASS, format: "ean_13" } },
        ],
      },
      NOW,
    );
    expect(r.counts).toMatchObject({ items: 2, created: 2, barcodesLearned: 0 });
    expect(t.db.select().from(barcodes).all()).toHaveLength(0);
    expect(t.db.select().from(products).all().map((p) => p.format).sort()).toEqual(["refill", "spool"]);
  });

  it("rolls everything back when any line fails, including materialized products and brands", () => {
    const before = counts();
    expect(() =>
      saveReceivingSession(
        t.db,
        {
          vendor: "Test store",
          items: [
            { catalog: { catalogItemId: itemId(TESTBRAND_LIME.sourceRef), format: "spool", netWeightG: 750 }, quantity: 1 },
            { productId: 999_999, quantity: 1 },
          ],
        },
        NOW,
      ),
    ).toThrow(InventoryError);
    expect(counts()).toEqual(before);
  });

  it("reports a missing catalog color or an archived product on its line", () => {
    try {
      saveReceivingSession(t.db, { vendor: "S", items: [{ productId: null, catalog: { catalogItemId: 999_999, format: "spool" } }] }, NOW);
      throw new Error("expected a failure");
    } catch (e) {
      expect(e).toBeInstanceOf(InventoryError);
      expect((e as InventoryError).field).toBe("items.0.productId");
      expect((e as InventoryError).message).toMatch(/^Line 1: /);
    }

    const p = materializeCatalogItem(t.db, { catalogItemId: itemId("99101"), format: "spool" });
    archiveProduct(t.db, p.id);
    expect(() =>
      saveReceivingSession(t.db, { vendor: "S", items: [{ catalog: { catalogItemId: itemId("99101"), format: "spool" } }] }, NOW),
    ).toThrow(/archived/);
  });

  it("a line must be a product or a catalog color, not neither or both", () => {
    const { product: teal } = polymakerTeal(t.db);
    expect(() => saveReceivingSession(t.db, { vendor: "S", items: [{ quantity: 1 }] }, NOW)).toThrow(/Pick the product/);
    expect(() =>
      saveReceivingSession(
        t.db,
        { vendor: "S", items: [{ productId: teal.id, catalog: { catalogItemId: itemId("99101"), format: "spool" } }] },
        NOW,
      ),
    ).toThrow(/not both/);
  });
});
