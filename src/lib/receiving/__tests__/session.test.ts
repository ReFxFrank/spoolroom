import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { barcodes, purchases, spools, usageEvents } from "@/db/schema/inventory";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { InventoryError } from "@/lib/inventory/errors";
import { addAmsUnit, archiveLocation, createLocation, createPrinter } from "@/lib/inventory/locations";
import { createPurchase } from "@/lib/inventory/purchases";
import { getStickyDefaults, rememberStickyDefaults } from "@/lib/inventory/settings";
import { archiveProduct } from "@/lib/inventory/products";
import { createSpools } from "@/lib/inventory/spools";
import { bambuJadeWhite, polymakerTeal } from "@/lib/inventory/__tests__/fixtures";
import { MAX_RECEIVING_ITEMS, saveReceivingSession } from "../session";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

const NOW = new Date("2026-12-12T15:00:00Z");

function counts() {
  return {
    purchases: t.db.select().from(purchases).all().length,
    spools: t.db.select().from(spools).all().length,
    barcodes: t.db.select().from(barcodes).all().length,
    events: t.db.select().from(usageEvents).all().length,
  };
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

describe("saveReceivingSession: new order", () => {
  it("creates one purchase and sealed spools for every line, linked and priced", () => {
    const jade = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    const shelf = createLocation(t.db, { name: "Shelf A", type: "shelf" });

    const r = saveReceivingSession(
      t.db,
      {
        vendor: "Bambu Lab store",
        orderNumber: "US-1001",
        orderedAt: "2026-12-01",
        shippingCents: "4.99",
        taxCents: 312,
        locationId: shelf.id,
        items: [
          { productId: jade.id, quantity: 3, pricePaidCents: 1999, batchNumber: "A12-B3" },
          { productId: teal.id, quantity: 1, pricePaidCents: "24.99" },
        ],
      },
      NOW,
    );

    expect(r.purchaseReused).toBe(false);
    expect(r.purchase).toMatchObject({
      vendor: "Bambu Lab store",
      orderNumber: "US-1001",
      shippingCents: 499,
      taxCents: 312,
      discountCents: 0,
      totalCents: null,
      subtotalCents: null,
      currency: "USD",
    });
    expect(r.purchase.receivedAt?.getTime()).toBe(NOW.getTime());
    expect(r.counts).toEqual({
      items: 2,
      spools: 4,
      received: 0,
      created: 4,
      barcodesLearned: 0,
      barcodesConfirmed: 0,
      barcodeConflicts: 0,
    });
    expect(r.spools.map((s) => s.code)).toEqual(["S-0001", "S-0002", "S-0003", "S-0004"]);
    for (const s of r.spools) {
      expect(s.status).toBe("sealed");
      expect(s.purchaseId).toBe(r.purchase.id);
      expect(s.locationId).toBe(shelf.id);
      expect(s.receivedAt?.getTime()).toBe(NOW.getTime());
      expect(s.orderedAt?.getTime()).toBe(new Date(2026, 11, 1).getTime());
    }
    expect(r.spools.slice(0, 3).every((s) => s.pricePaidCents === 1999 && s.batchNumber === "A12-B3")).toBe(true);
    expect(r.spools[3]).toMatchObject({ pricePaidCents: 2499, batchNumber: null, productId: teal.id });
    // Each new spool gets its "initial" usage event, like the add form.
    expect(counts().events).toBe(4);
    // Totals: 3 x 19.99 + 24.99 + 4.99 + 3.12
    expect(r.totals).toMatchObject({ subtotalCents: 8496, computedTotalCents: 9307, totalSource: "spools", spoolCount: 4 });
  });

  it("a session without an order number always makes a new purchase", () => {
    const { product } = polymakerTeal(t.db);
    const a = saveReceivingSession(t.db, { vendor: "Micro Center", items: [{ productId: product.id }] }, NOW);
    const b = saveReceivingSession(t.db, { vendor: "Micro Center", items: [{ productId: product.id }] }, NOW);
    expect(a.purchase.id).not.toBe(b.purchase.id);
    expect(a.spools).toHaveLength(1); // quantity defaults to 1
    expect(counts().purchases).toBe(2);
  });

  it("works for third-party filament with nothing Bambu: no price, no barcode, no location", () => {
    const { product } = polymakerTeal(t.db);
    const r = saveReceivingSession(t.db, { vendor: "Amazon", items: [{ productId: product.id, quantity: 2 }] }, NOW);
    expect(r.spools).toHaveLength(2);
    expect(r.spools.every((s) => s.pricePaidCents === null && s.locationId === null)).toBe(true);
    expect(r.totals.totalCents).toBeNull();
  });

  it("stores an entered total and fees, and the receivedAt given", () => {
    const { product } = polymakerTeal(t.db);
    const r = saveReceivingSession(
      t.db,
      {
        vendor: "Polymaker",
        receivedAt: "2026-12-10",
        discountCents: 500,
        totalCents: "41.00",
        currency: "cad",
        items: [{ productId: product.id, quantity: 2, pricePaidCents: 2300 }],
      },
      NOW,
    );
    expect(r.purchase).toMatchObject({ discountCents: 500, totalCents: 4100, currency: "CAD" });
    expect(r.purchase.receivedAt?.getTime()).toBe(new Date(2026, 11, 10).getTime());
    expect(r.spools[0].receivedAt?.getTime()).toBe(new Date(2026, 11, 10).getTime());
    expect(r.totals).toMatchObject({ totalCents: 4100, totalSource: "entered", computedTotalCents: 4100 });
  });
});

describe("saveReceivingSession: reuse by vendor + order number", () => {
  it("receives against the existing order instead of creating a duplicate", () => {
    const jade = bambuJadeWhite(t.db);
    const existing = createPurchase(t.db, {
      vendor: "Bambu Lab store",
      orderNumber: "US-2002",
      orderedAt: "2026-12-02",
      shippingCents: 0,
      notes: "Black Friday",
    });
    const r = saveReceivingSession(
      t.db,
      {
        vendor: "bambu lab store",
        orderNumber: "US-2002",
        shippingCents: 699,
        notes: "should not replace",
        items: [{ productId: jade.id, quantity: 2 }],
      },
      NOW,
    );
    expect(r.purchaseReused).toBe(true);
    expect(r.purchase.id).toBe(existing.id);
    expect(r.purchase.vendor).toBe("Bambu Lab store");
    expect(r.purchase.shippingCents).toBe(699);
    expect(r.purchase.notes).toBe("Black Friday");
    expect(r.purchase.receivedAt?.getTime()).toBe(NOW.getTime());
    expect(r.purchase.orderedAt?.getTime()).toBe(new Date(2026, 11, 2).getTime());
    expect(counts().purchases).toBe(1);
    // New spools inherit the order date.
    expect(r.spools[0].orderedAt?.getTime()).toBe(new Date(2026, 11, 2).getTime());
  });

  it("keeps an earlier receivedAt on the reused order", () => {
    const { product } = polymakerTeal(t.db);
    createPurchase(t.db, { vendor: "Amazon", orderNumber: "111-222", receivedAt: "2026-12-05" });
    const r = saveReceivingSession(t.db, { vendor: "Amazon", orderNumber: "111-222", items: [{ productId: product.id }] }, NOW);
    expect(r.purchase.receivedAt?.getTime()).toBe(new Date(2026, 11, 5).getTime());
  });

  it("refuses a different currency on an order that already has spools", () => {
    const { product } = polymakerTeal(t.db);
    const p = createPurchase(t.db, { vendor: "Amazon", orderNumber: "X1", currency: "USD" });
    createSpools(t.db, { productId: product.id, purchaseId: p.id }, NOW);
    expectInventoryError(
      () => saveReceivingSession(t.db, { vendor: "Amazon", orderNumber: "X1", currency: "EUR", items: [{ productId: product.id }] }, NOW),
      "invalid",
      "currency",
    );
  });
});

describe("saveReceivingSession: receive against ordered spools", () => {
  it("flips the listed ordered spools to sealed first, then creates the rest", () => {
    const jade = bambuJadeWhite(t.db);
    const shelf = createLocation(t.db, { name: "Shelf B", type: "shelf" });
    const order = createPurchase(t.db, { vendor: "Bambu Lab store", orderNumber: "US-3003", orderedAt: "2026-12-03" });
    const ordered = createSpools(
      t.db,
      { productId: jade.id, quantity: 2, status: "ordered", purchaseId: order.id, pricePaidCents: 1799 },
      new Date("2026-12-03T12:00:00Z"),
    );

    const r = saveReceivingSession(
      t.db,
      {
        vendor: "Bambu Lab store",
        orderNumber: "US-3003",
        locationId: shelf.id,
        items: [
          { productId: jade.id, quantity: 3, batchNumber: "LOT9", markOrderedSpoolIds: ordered.map((s) => s.id) },
        ],
      },
      NOW,
    );

    expect(r.purchase.id).toBe(order.id);
    expect(r.counts).toMatchObject({ received: 2, created: 1, spools: 3 });
    expect(r.items[0].receivedSpoolIds).toEqual(ordered.map((s) => s.id));
    expect(r.spools.map((s) => s.code)).toEqual(["S-0001", "S-0002", "S-0003"]);
    for (const s of r.spools) {
      expect(s.status).toBe("sealed");
      expect(s.purchaseId).toBe(order.id);
      expect(s.locationId).toBe(shelf.id);
      expect(s.batchNumber).toBe("LOT9");
      expect(s.receivedAt?.getTime()).toBe(NOW.getTime());
    }
    // No price on the line: flipped spools keep theirs, the new one has none.
    expect(r.spools.map((s) => s.pricePaidCents)).toEqual([1799, 1799, null]);
    // Flipping adds no usage events; only the new spool gets its initial event.
    expect(counts().events).toBe(3);
  });

  it("a line can be fully covered by ordered spools (creates nothing new)", () => {
    const { product } = polymakerTeal(t.db);
    const ordered = createSpools(t.db, { productId: product.id, quantity: 2, status: "ordered" }, NOW);
    const r = saveReceivingSession(
      t.db,
      { vendor: "Polymaker", items: [{ productId: product.id, quantity: 2, pricePaidCents: 2100, markOrderedSpoolIds: ordered.map((s) => s.id) }] },
      NOW,
    );
    expect(r.counts).toMatchObject({ received: 2, created: 0 });
    expect(r.spools.every((s) => s.pricePaidCents === 2100 && s.purchaseId === r.purchase.id)).toBe(true);
    expect(counts().spools).toBe(2);
  });

  it("refuses more ordered spools than the quantity", () => {
    const { product } = polymakerTeal(t.db);
    const ordered = createSpools(t.db, { productId: product.id, quantity: 2, status: "ordered" }, NOW);
    expectInventoryError(
      () =>
        saveReceivingSession(
          t.db,
          { vendor: "X", items: [{ productId: product.id, quantity: 1, markOrderedSpoolIds: ordered.map((s) => s.id) }] },
          NOW,
        ),
      "invalid",
      "items.0.quantity",
    );
  });

  it("refuses a spool that isn't ordered, is another product, belongs to another order or is listed twice", () => {
    const jade = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    const sealed = createSpools(t.db, { productId: teal.id }, NOW)[0];
    const orderedTeal = createSpools(t.db, { productId: teal.id, status: "ordered" }, NOW)[0];
    const other = createPurchase(t.db, { vendor: "Elsewhere", orderNumber: "E1" });
    const onOther = createSpools(t.db, { productId: teal.id, status: "ordered", purchaseId: other.id }, NOW)[0];
    const before = counts();

    const err = expectInventoryError(
      () => saveReceivingSession(t.db, { vendor: "X", items: [{ productId: teal.id, markOrderedSpoolIds: [sealed.id] }] }, NOW),
      "invalid",
      "items.0.markOrderedSpoolIds",
    );
    expect(err.message).toContain("isn't waiting");
    expectInventoryError(
      () => saveReceivingSession(t.db, { vendor: "X", items: [{ productId: jade.id, markOrderedSpoolIds: [orderedTeal.id] }] }, NOW),
      "invalid",
      "items.0.markOrderedSpoolIds",
    );
    expectInventoryError(
      () => saveReceivingSession(t.db, { vendor: "X", items: [{ productId: teal.id, markOrderedSpoolIds: [onOther.id] }] }, NOW),
      "invalid",
      "items.0.markOrderedSpoolIds",
    );
    expectInventoryError(
      () =>
        saveReceivingSession(
          t.db,
          {
            vendor: "X",
            items: [
              { productId: teal.id, markOrderedSpoolIds: [orderedTeal.id] },
              { productId: teal.id, markOrderedSpoolIds: [orderedTeal.id] },
            ],
          },
          NOW,
        ),
      "invalid",
      "items.1.markOrderedSpoolIds",
    );
    expectInventoryError(
      () => saveReceivingSession(t.db, { vendor: "X", items: [{ productId: teal.id, markOrderedSpoolIds: [99999] }] }, NOW),
      "invalid",
      "items.0.markOrderedSpoolIds",
    );
    expect(counts()).toEqual(before);
    expect(t.db.select().from(spools).where(eq(spools.id, orderedTeal.id)).get()!.status).toBe("ordered");
  });

  it("receiving on the ordered spool's own order works", () => {
    const { product } = polymakerTeal(t.db);
    const order = createPurchase(t.db, { vendor: "Polymaker", orderNumber: "PM-1" });
    const s = createSpools(t.db, { productId: product.id, status: "ordered", purchaseId: order.id }, NOW)[0];
    const r = saveReceivingSession(
      t.db,
      { vendor: "Polymaker", orderNumber: "PM-1", items: [{ productId: product.id, markOrderedSpoolIds: [s.id] }] },
      NOW,
    );
    expect(r.spools[0]).toMatchObject({ id: s.id, status: "sealed", purchaseId: order.id });
  });
});

describe("saveReceivingSession: validation and rollback", () => {
  it("rolls back everything on a bad product id later in the list", () => {
    const jade = bambuJadeWhite(t.db);
    const before = counts();
    const err = expectInventoryError(
      () =>
        saveReceivingSession(
          t.db,
          {
            vendor: "Bambu Lab store",
            orderNumber: "US-4004",
            items: [
              { productId: jade.id, quantity: 2, barcode: { raw: "6975337031234", format: "ean_13" } },
              { productId: 424242, quantity: 1 },
            ],
          },
          NOW,
        ),
      "invalid",
      "items.1.productId",
    );
    expect(err.message).toMatch(/^Line 2:/);
    expect(counts()).toEqual(before);
    expect(getStickyDefaults(t.db)).toEqual({});
  });

  it("rolls back when a later write fails inside the transaction (archived product)", () => {
    const jade = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    archiveProduct(t.db, teal.id);
    const before = counts();
    expectInventoryError(
      () => saveReceivingSession(t.db, { vendor: "V", items: [{ productId: jade.id }, { productId: teal.id }] }, NOW),
      "invalid",
      "items.1.productId",
    );
    expect(counts()).toEqual(before);
  });

  it("validates the vendor, quantities, money and item count with full paths", () => {
    const { product } = polymakerTeal(t.db);
    expectInventoryError(() => saveReceivingSession(t.db, { vendor: " ", items: [{ productId: product.id }] }, NOW), "invalid", "vendor");
    expectInventoryError(() => saveReceivingSession(t.db, { vendor: "V", items: [] }, NOW), "invalid", "items");
    expectInventoryError(
      () => saveReceivingSession(t.db, { vendor: "V", items: [{ productId: product.id, quantity: 0 }] }, NOW),
      "invalid",
      "items.0.quantity",
    );
    expectInventoryError(
      () => saveReceivingSession(t.db, { vendor: "V", items: [{ productId: product.id, quantity: 101 }] }, NOW),
      "invalid",
      "items.0.quantity",
    );
    expectInventoryError(
      () => saveReceivingSession(t.db, { vendor: "V", items: [{ productId: product.id, pricePaidCents: -1 }] }, NOW),
      "invalid",
      "items.0.pricePaidCents",
    );
    expectInventoryError(
      () => saveReceivingSession(t.db, { vendor: "V", shippingCents: -5, items: [{ productId: product.id }] }, NOW),
      "invalid",
      "shippingCents",
    );
    expectInventoryError(
      () => saveReceivingSession(t.db, { vendor: "V", totalCents: "24,99", items: [{ productId: product.id }] }, NOW),
      "invalid",
      "totalCents",
    );
    const tooMany = Array.from({ length: MAX_RECEIVING_ITEMS + 1 }, () => ({ productId: product.id }));
    expectInventoryError(() => saveReceivingSession(t.db, { vendor: "V", items: tooMany }, NOW), "invalid", "items");
    const tooManySpools = Array.from({ length: 6 }, () => ({ productId: product.id, quantity: 100 }));
    expectInventoryError(() => saveReceivingSession(t.db, { vendor: "V", items: tooManySpools }, NOW), "invalid", "items");
    expect(counts().spools).toBe(0);
  });

  it("refuses a printer slot or archived location", () => {
    const { product } = polymakerTeal(t.db);
    const printer = createPrinter(t.db, { name: "P1S", model: "P1S" });
    const { slots } = addAmsUnit(t.db, { printerId: printer.id, kind: "ams" });
    expectInventoryError(
      () => saveReceivingSession(t.db, { vendor: "V", locationId: slots[0].id, items: [{ productId: product.id }] }, NOW),
      "invalid",
      "locationId",
    );
    const old = createLocation(t.db, { name: "Old shelf", type: "shelf" });
    archiveLocation(t.db, old.id);
    expectInventoryError(
      () => saveReceivingSession(t.db, { vendor: "V", locationId: old.id, items: [{ productId: product.id }] }, NOW),
      "invalid",
      "locationId",
    );
    expectInventoryError(
      () => saveReceivingSession(t.db, { vendor: "V", locationId: 9999, items: [{ productId: product.id }] }, NOW),
      "invalid",
      "locationId",
    );
  });
});

describe("saveReceivingSession: sticky defaults", () => {
  it("remembers vendor and location", () => {
    const { product } = polymakerTeal(t.db);
    const shelf = createLocation(t.db, { name: "Shelf", type: "shelf" });
    saveReceivingSession(t.db, { vendor: "  Micro Center ", locationId: shelf.id, items: [{ productId: product.id }] }, NOW);
    expect(getStickyDefaults(t.db)).toEqual({ vendor: "Micro Center", locationId: shelf.id });
  });

  it("a missing location keeps the last one; an explicit blank clears it", () => {
    const { product } = polymakerTeal(t.db);
    const shelf = createLocation(t.db, { name: "Shelf", type: "shelf" });
    rememberStickyDefaults(t.db, { vendor: "Old", locationId: shelf.id });
    saveReceivingSession(t.db, { vendor: "New", items: [{ productId: product.id }] }, NOW);
    expect(getStickyDefaults(t.db)).toEqual({ vendor: "New", locationId: shelf.id });
    saveReceivingSession(t.db, { vendor: "New", locationId: "", items: [{ productId: product.id }] }, NOW);
    expect(getStickyDefaults(t.db)).toEqual({ vendor: "New" });
  });
});

describe("saveReceivingSession: barcodes (via the scan domain)", () => {
  it("learns new codes, confirms known ones and reports conflicts without changing them", () => {
    const jade = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    // A valid EAN-13, seeded but unverified, and a Code 128 already learned for another product.
    t.db.insert(barcodes).values({ code: "4006381333931", symbology: "ean13", productId: jade.id, source: "seeded-unverified" }).run();
    t.db.insert(barcodes).values({ code: "TEAL-128", symbology: "code128", productId: jade.id, source: "learned" }).run();

    const r = saveReceivingSession(
      t.db,
      {
        vendor: "Mixed",
        items: [
          { productId: jade.id, barcode: { raw: "4006381333931", format: "ean_13" } },
          { productId: teal.id, barcode: { raw: "012345678905", format: "upc_a" } },
          { productId: teal.id, barcode: { raw: "TEAL-128", format: "code_128" } },
        ],
      },
      NOW,
    );
    expect(r.learnedBarcodes.map((b) => b.outcome)).toEqual(["confirmed", "learned", "conflict"]);
    expect(r.counts).toMatchObject({ barcodesLearned: 1, barcodesConfirmed: 1, barcodeConflicts: 1 });
    expect(r.items[1].learnedBarcode).toMatchObject({ outcome: "learned", productId: teal.id });
    expect(r.learnedBarcodes[2]).toMatchObject({ existingProductId: jade.id });

    const seeded = t.db.select().from(barcodes).where(eq(barcodes.code, "4006381333931")).get()!;
    expect(seeded.source).toBe("seeded");
    expect(seeded.verifiedAt?.getTime()).toBe(NOW.getTime());
    const teals = t.db.select().from(barcodes).where(eq(barcodes.productId, teal.id)).all();
    expect(teals).toHaveLength(1);
    expect(teals[0]).toMatchObject({ symbology: "upca", source: "learned" });
    const conflict = t.db.select().from(barcodes).where(eq(barcodes.code, "TEAL-128")).get()!;
    expect(conflict.productId).toBe(jade.id);
  });

  it("an EAN-13 spelling of a learned UPC-A is the same code, and a spool label is never learned", () => {
    const { product } = polymakerTeal(t.db);
    saveReceivingSession(t.db, { vendor: "V", items: [{ productId: product.id, barcode: { raw: "012345678905" } }] }, NOW);
    const r = saveReceivingSession(
      t.db,
      {
        vendor: "V",
        items: [
          { productId: product.id, barcode: { raw: "0012345678905", format: "ean_13" } },
          { productId: product.id, barcode: { raw: "https://spoolroom.my.test/s/S-0001", format: "qr_code" } },
        ],
      },
      NOW,
    );
    expect(r.learnedBarcodes.map((b) => b.outcome)).toEqual(["confirmed", "skipped"]);
    expect(r.learnedBarcodes[1].message).toBeTruthy();
    expect(t.db.select().from(barcodes).all()).toHaveLength(1);
  });
});
