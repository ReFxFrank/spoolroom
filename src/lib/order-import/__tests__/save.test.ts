// Matching order lines, the duplicate check, and saving a confirmed import: one purchase plus the
// ordered spools, which the Phase 2 receive flows then flip to sealed. Real migrated SQLite.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { catalogItems } from "@/db/schema/catalog";
import { products, spools } from "@/db/schema/inventory";
import { replaceCatalog } from "@/lib/catalog/store";
import * as fx from "@/lib/catalog/__tests__/catalog-fixtures";
import { createBrand } from "@/lib/inventory/brands";
import { archiveProduct, createProduct } from "@/lib/inventory/products";
import { createPurchase, getPurchaseDetail } from "@/lib/inventory/purchases";
import { getSettings } from "@/lib/inventory/settings";
import { markOrderedSpoolsReceived } from "@/lib/scan/receive";
import { orderedSpoolsOf } from "@/lib/scan/resolve";
import { saveReceivingSession } from "@/lib/receiving/session";
import { findDuplicateOrder, matchOrderLine } from "../match";
import { normalizeOrderLine } from "../normalize";
import { saveOrderImport, type OrderImportSaveInput } from "../save";
import { line } from "./helpers";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
  replaceCatalog(t.db, fx.ALL_TEST_RECORDS, { versions: fx.ALL_VERSIONS });
});
afterEach(() => t.close());

const NOW = new Date("2026-12-12T15:00:00Z");

/** The catalog row id of a fixture color. */
function catalogId(makerCode: string): number {
  const row = t.db.select({ id: catalogItems.id }).from(catalogItems).where(eq(catalogItems.makerCode, makerCode)).get();
  if (!row) throw new Error(`no catalog row for ${makerCode}`);
  return row.id;
}

function input(over: Partial<OrderImportSaveInput> = {}): OrderImportSaveInput {
  return {
    vendor: "Bambu Lab US Store",
    orderNumber: "US-TEST-1001",
    orderedAt: "2026-12-03",
    currency: "USD",
    subtotalCents: 5597,
    shippingCents: 599,
    taxCents: 462,
    discountCents: null,
    totalCents: 6658,
    lines: [
      { catalog: { catalogItemId: catalogId("99101"), format: "spool", netWeightG: 1000 }, quantity: 2, unitPriceCents: 1999 },
      { catalog: { catalogItemId: catalogId("99101"), format: "refill", netWeightG: 1000 }, quantity: 1, unitPriceCents: 1599 },
    ],
    ...over,
  };
}

describe("matchOrderLine", () => {
  it("Bambu: the color code is a high match even with a misread name", () => {
    const m = matchOrderLine(t.db, normalizeOrderLine(line({ colorName: "Teel" })));
    expect(m.level).toBe("high");
    expect(m.candidates[0]).toMatchObject({ kind: "catalog", makerCode: "99101", colorName: "Test Teal" });
  });

  it("third party: brand + line + color is high; brand + color only is check", () => {
    const tp = { brand: "Testbrand", line: "Testline PLA", colorName: "Lime Testcolor", colorCode: null, variant: null, netWeightG: 750 };
    expect(matchOrderLine(t.db, normalizeOrderLine(line(tp)))).toMatchObject({ level: "high", candidates: [expect.objectContaining({ brandName: "Testbrand" })] });
    const loose = matchOrderLine(t.db, normalizeOrderLine(line({ ...tp, line: null })));
    expect(loose.level).toBe("check");
  });

  it("never matches a line without a color, a non-filament line, or an unknown color", () => {
    expect(matchOrderLine(t.db, normalizeOrderLine(line({ title: "PLA Basic mystery pack", colorName: null, colorCode: null }))).level).toBe("none");
    expect(matchOrderLine(t.db, normalizeOrderLine(line({ isFilament: false })))).toEqual({ level: "none", candidates: [], note: null });
    expect(matchOrderLine(t.db, normalizeOrderLine(line({ colorName: "Test Fog", colorCode: "99909", line: "PLA Matte" }))).level).toBe("none");
  });

  it("Robin's spool product on a refill line is flagged", () => {
    const brand = createBrand(t.db, { name: "Bambu Lab" });
    createProduct(t.db, { brandId: brand.id, line: "PLA Basic", material: "PLA", colorName: "Test Teal", bambuColorCode: "99101", netWeightG: 1000, format: "spool" });
    const m = matchOrderLine(t.db, normalizeOrderLine(line({ variant: "refill" })));
    expect(m.level).toBe("check");
    expect(m.note).toMatch(/spool; this line is a refill/);
  });
});

describe("findDuplicateOrder", () => {
  it("same vendor (any case) first, else the same number under another vendor", () => {
    expect(findDuplicateOrder(t.db, "Bambu Lab US Store", "X-1")).toBeNull();
    const other = createPurchase(t.db, { vendor: "Bambu Lab", orderNumber: "X-1" });
    expect(findDuplicateOrder(t.db, "bambu lab us store", "x-1")).toMatchObject({ purchaseId: other.id, sameVendor: false });
    const same = createPurchase(t.db, { vendor: "Bambu Lab US Store", orderNumber: "X-1" });
    expect(findDuplicateOrder(t.db, "bambu lab us store", "X-1")).toMatchObject({ purchaseId: same.id, sameVendor: true });
    expect(findDuplicateOrder(t.db, "Bambu Lab US Store", "  ")).toBeNull();
  });
});

describe("saveOrderImport", () => {
  it("creates one purchase with the totals and the spools as ordered, priced per spool", () => {
    const r = saveOrderImport(t.db, input(), NOW);
    expect(r.purchase).toMatchObject({
      vendor: "Bambu Lab US Store",
      orderNumber: "US-TEST-1001",
      receivedAt: null,
      subtotalCents: 5597,
      shippingCents: 599,
      taxCents: 462,
      discountCents: 0,
      totalCents: 6658,
      currency: "USD",
      createdByMemberId: null,
    });
    expect(r.purchase.orderedAt?.getFullYear()).toBe(2026);
    expect(r.spools.map((s) => [s.status, s.pricePaidCents, s.purchaseId])).toEqual([
      ["ordered", 1999, r.purchase.id],
      ["ordered", 1999, r.purchase.id],
      ["ordered", 1599, r.purchase.id],
    ]);
    // Catalog colors became two products (spool and refill), not one.
    const [spoolLine, refillLine] = r.lines;
    expect(spoolLine.productId).not.toBe(refillLine.productId);
    const formats = t.db.select({ id: products.id, format: products.format }).from(products).all();
    expect(formats).toEqual(expect.arrayContaining([{ id: spoolLine.productId, format: "spool" }, { id: refillLine.productId, format: "refill" }]));
    const detail = getPurchaseDetail(t.db, r.purchase.id)!;
    expect(detail.orderedCount).toBe(3);
    expect(getSettings(t.db).sticky_defaults.vendor).toBe("Bambu Lab US Store");
  });

  it("attributes a member's import", () => {
    const r = saveOrderImport(t.db, input(), NOW, 7);
    expect(r.purchase.createdByMemberId).toBe(7);
    expect(r.spools.every((s) => s.createdByMemberId === 7)).toBe(true);
  });

  it("materializing is idempotent: the same color twice is one product", () => {
    const r = saveOrderImport(t.db, input({ lines: [input().lines[0], input().lines[0]] }), NOW);
    expect(r.lines[0].productId).toBe(r.lines[1].productId);
  });

  it("a product line uses Robin's product; an archived one is refused and nothing is saved", () => {
    const brand = createBrand(t.db, { name: "Testbrand" });
    const p = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: "Lime Testcolor", netWeightG: 750 });
    const r = saveOrderImport(t.db, input({ orderNumber: "A", lines: [{ productId: p.id, quantity: 1, unitPriceCents: 2150 }] }), NOW);
    expect(r.lines[0].productId).toBe(p.id);
    archiveProduct(t.db, p.id);
    expect(() => saveOrderImport(t.db, input({ orderNumber: "B", lines: [{ productId: p.id, quantity: 1, unitPriceCents: null }] }), NOW)).toThrow(/archived/);
    expect(findDuplicateOrder(t.db, "Bambu Lab US Store", "B")).toBeNull();
  });

  it("refuses an empty or unmatched line set", () => {
    expect(() => saveOrderImport(t.db, input({ lines: [] }), NOW)).toThrow(/at least one line/);
    expect(() => saveOrderImport(t.db, input({ lines: [{ quantity: 1, unitPriceCents: 100 }] }), NOW)).toThrow(/Pick the filament/);
    expect(() => saveOrderImport(t.db, input({ lines: [{ ...input().lines[0], quantity: 0 }] }), NOW)).toThrow(/At least 1/);
  });

  it("a duplicate order number is refused until confirmed, then added to that purchase", () => {
    const first = saveOrderImport(t.db, input(), NOW);
    expect(() => saveOrderImport(t.db, input(), NOW)).toThrow(/already in Purchases \(3 spools\)/);
    const again = saveOrderImport(t.db, input({ confirmDuplicate: true, lines: [input().lines[1]] }), NOW);
    expect(again.addedToExisting).toBe(true);
    expect(again.purchase.id).toBe(first.purchase.id);
    expect(getPurchaseDetail(t.db, first.purchase.id)!.orderedCount).toBe(4);
  });

  it("a confirmed duplicate under another vendor is a separate purchase", () => {
    saveOrderImport(t.db, input(), NOW);
    const r = saveOrderImport(t.db, input({ vendor: "Bambu Lab", confirmDuplicate: true }), NOW);
    expect(r.addedToExisting).toBe(false);
    expect(r.purchase.vendor).toBe("Bambu Lab");
  });

  it("works for a third-party order with no order number", () => {
    const lime = matchOrderLine(t.db, normalizeOrderLine(line({ brand: "Testbrand", line: "Testline PLA", colorName: "Lime Testcolor", colorCode: null, netWeightG: 750 }))).candidates[0];
    if (lime.kind !== "catalog") throw new Error("expected a catalog color");
    const r = saveOrderImport(
      t.db,
      input({ vendor: "Testbrand Shop", orderNumber: "", currency: "", lines: [{ catalog: { catalogItemId: lime.catalogItemId, format: "spool", netWeightG: 750 }, quantity: 3, unitPriceCents: 2150 }] }),
      NOW,
    );
    expect(r.purchase).toMatchObject({ vendor: "Testbrand Shop", orderNumber: null, currency: getSettings(t.db).currency });
    expect(r.spools).toHaveLength(3);
  });

  it("the ordered spools are what scanning the box offers, and receiving flips them to sealed", () => {
    const r = saveOrderImport(t.db, input(), NOW);
    const productId = r.lines[0].productId;
    const offered = orderedSpoolsOf(t.db, productId).map((s) => s.id);
    expect(offered).toEqual(r.lines[0].spoolIds);
    const [received] = markOrderedSpoolsReceived(t.db, { spoolIds: [offered[0]] }, NOW);
    expect(received.status).toBe("sealed");
    expect(getPurchaseDetail(t.db, r.purchase.id)!.orderedCount).toBe(2);

    // Receive (the delivery screen) can take the rest against the same order.
    const res = saveReceivingSession(
      t.db,
      {
        vendor: "Bambu Lab US Store",
        orderNumber: "US-TEST-1001",
        items: [
          { productId, quantity: 1, markOrderedSpoolIds: [offered[1]] },
          { productId: r.lines[1].productId, quantity: 1, markOrderedSpoolIds: r.lines[1].spoolIds },
        ],
      },
      NOW,
    );
    expect(res.purchaseReused).toBe(true);
    expect(res.purchase.receivedAt).not.toBeNull();
    expect(t.db.select().from(spools).where(eq(spools.purchaseId, r.purchase.id)).all().every((s) => s.status === "sealed")).toBe(true);
  });
});
