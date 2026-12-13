// Adversarial tests for receiving sessions: partial deliveries, mid-session rollback (barcodes,
// purchase, seq numbers, sticky defaults), and seq allocation against a second connection.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { barcodes, purchases, spools } from "@/db/schema/inventory";
import { openDatabase } from "@/db/client";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { InventoryError } from "@/lib/inventory/errors";
import { createLocation } from "@/lib/inventory/locations";
import { createPurchase } from "@/lib/inventory/purchases";
import { getStickyDefaults } from "@/lib/inventory/settings";
import { createSpools } from "@/lib/inventory/spools";
import { bambuJadeWhite, polymakerTeal } from "@/lib/inventory/__tests__/fixtures";
import { gtinCheckDigit } from "@/lib/scan/gtin";
import { markOrderedSpoolsReceived } from "@/lib/scan/receive";
import { saveReceivingSession } from "../session";

const NOW = new Date("2026-12-12T15:00:00Z");
const LATER = new Date("2026-12-14T15:00:00Z");

function upc(body11: string): string {
  return body11 + gtinCheckDigit(body11);
}

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

function snapshot(db = t.db) {
  return {
    purchases: db.select().from(purchases).all(),
    spools: db.select().from(spools).all(),
    barcodes: db.select().from(barcodes).all(),
    sticky: getStickyDefaults(db),
  };
}

describe("partial deliveries against a reused order", () => {
  it("only marks the order received once none of its spools is still on order", () => {
    const jade = bambuJadeWhite(t.db);
    const order = createPurchase(t.db, { vendor: "Bambu Lab store", orderNumber: "US-9", orderedAt: "2026-12-01" });
    const ordered = createSpools(t.db, { productId: jade.id, quantity: 2, status: "ordered", purchaseId: order.id }, NOW);

    const first = saveReceivingSession(
      t.db,
      {
        vendor: "Bambu Lab store",
        orderNumber: "US-9",
        items: [{ productId: jade.id, quantity: 1, markOrderedSpoolIds: [ordered[0].id] }],
      },
      NOW,
    );
    expect(first.purchaseReused).toBe(true);
    expect(first.purchase.receivedAt).toBeNull();

    // The second box arrives later, through the scan "Mark received" path: that stamps the order.
    markOrderedSpoolsReceived(t.db, { spoolIds: [ordered[1].id] }, LATER);
    const after = t.db.select().from(purchases).where(eq(purchases.id, order.id)).get()!;
    expect(after.receivedAt?.getTime()).toBe(LATER.getTime());
  });

  it("stamps the order when the session receives the last ordered spool", () => {
    const jade = bambuJadeWhite(t.db);
    const order = createPurchase(t.db, { vendor: "Bambu Lab store", orderNumber: "US-10" });
    const ordered = createSpools(t.db, { productId: jade.id, quantity: 2, status: "ordered", purchaseId: order.id }, NOW);
    const r = saveReceivingSession(
      t.db,
      {
        vendor: "Bambu Lab store",
        orderNumber: "US-10",
        receivedAt: "2026-12-13",
        items: [{ productId: jade.id, quantity: 3, markOrderedSpoolIds: ordered.map((s) => s.id) }],
      },
      NOW,
    );
    expect(r.purchase.receivedAt?.getTime()).toBe(new Date(2026, 11, 13).getTime());
    expect(r.counts).toMatchObject({ received: 2, created: 1 });
  });

  it("a brand-new purchase is always received (it has nothing on order)", () => {
    const { product } = polymakerTeal(t.db);
    const r = saveReceivingSession(t.db, { vendor: "Amazon", orderNumber: "A-1", items: [{ productId: product.id }] }, NOW);
    expect(r.purchase.receivedAt?.getTime()).toBe(NOW.getTime());
  });
});

describe("rollback in the middle of a session", () => {
  it("a failing later line undoes the purchase, spools, learned barcode, flips and sticky defaults", () => {
    const jade = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    const shelf = createLocation(t.db, { name: "Shelf A", type: "shelf" });
    const otherOrder = createPurchase(t.db, { vendor: "Amazon", orderNumber: "OTHER" });
    const [foreign] = createSpools(t.db, { productId: teal.id, status: "ordered", purchaseId: otherOrder.id }, NOW);
    const [mine] = createSpools(t.db, { productId: jade.id, status: "ordered" }, NOW);
    const before = snapshot();

    let err: unknown;
    try {
      saveReceivingSession(
        t.db,
        {
          vendor: "Bambu Lab store",
          orderNumber: "US-77",
          locationId: shelf.id,
          items: [
            { productId: jade.id, quantity: 3, markOrderedSpoolIds: [mine.id], barcode: { raw: upc("01234567890"), format: "upc_a" } },
            { productId: teal.id, quantity: 1, markOrderedSpoolIds: [foreign.id] },
          ],
        },
        NOW,
      );
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(InventoryError);
    expect((err as InventoryError).field).toBe("items.1.markOrderedSpoolIds");
    expect(snapshot()).toEqual(before);

    // Nothing leaked into the seq counter: the next spool is the next number.
    const [next] = createSpools(t.db, { productId: teal.id }, NOW);
    expect(next.seq).toBe(Math.max(...before.spools.map((s) => s.seq)) + 1);
  });

  it("one unlearnable or conflicting code never fails the save", () => {
    const jade = bambuJadeWhite(t.db);
    const { product: teal } = polymakerTeal(t.db);
    const code = upc("08500123456");
    const r = saveReceivingSession(
      t.db,
      {
        vendor: "Micro Center",
        items: [
          { productId: jade.id, barcode: { raw: code, format: "upc_a" } },
          { productId: teal.id, barcode: { raw: `0${code}`, format: "ean_13" } },
          { productId: teal.id, barcode: { raw: "https://spoolroom.my.test/s/S-0001", format: "qr_code" } },
          { productId: teal.id, barcode: { raw: "javascript:alert(1)", format: "qr_code" } },
        ],
      },
      NOW,
    );
    expect(r.counts).toMatchObject({ spools: 4, barcodesLearned: 1, barcodeConflicts: 1 });
    expect(r.learnedBarcodes.map((b) => b.outcome)).toEqual(["learned", "conflict", "skipped", "skipped"]);
    expect(r.learnedBarcodes[1]).toMatchObject({ code: `0${code}`, existingProductId: jade.id });
    expect(t.db.select().from(barcodes).all()).toHaveLength(1);
  });

  it("accepts a long free-form Code 128 the scanner itself accepts", () => {
    const { product } = polymakerTeal(t.db);
    const raw = "LOT".repeat(100); // 300 chars: over the old 200 cap, under the scanner's 512
    const r = saveReceivingSession(
      t.db,
      { vendor: "Amazon", items: [{ productId: product.id, barcode: { raw, format: "code_128" } }] },
      NOW,
    );
    expect(r.learnedBarcodes[0]).toMatchObject({ outcome: "learned", code: raw, symbology: "code128" });
  });
});

describe("seq allocation with a second connection", () => {
  it("waits for the writer lock up front (IMMEDIATE) and continues the numbering after the other writer", () => {
    const file = openTestDb({ file: true });
    const other = openDatabase(file.file);
    try {
      const { product } = polymakerTeal(file.db);
      createSpools(file.db, { productId: product.id, quantity: 2 }, NOW); // S-0001, S-0002

      // Another process holds the write lock and adds spools.
      file.sqlite.pragma("busy_timeout = 0");
      other.sqlite.prepare("BEGIN IMMEDIATE").run();
      createSpools(other.db, { productId: product.id, quantity: 3 }, NOW); // S-0003..5, uncommitted

      const before = snapshot(file.db);
      expect(() =>
        saveReceivingSession(file.db, { vendor: "Amazon", items: [{ productId: product.id, quantity: 2 }] }, NOW),
      ).toThrow(/busy|locked/i);
      expect(snapshot(file.db)).toEqual(before);

      other.sqlite.prepare("COMMIT").run();
      const r = saveReceivingSession(
        file.db,
        { vendor: "Amazon", items: [{ productId: product.id, quantity: 2 }, { productId: product.id, quantity: 1 }] },
        NOW,
      );
      expect(r.spools.map((s) => s.code)).toEqual(["S-0006", "S-0007", "S-0008"]);
      const all = file.db.select({ seq: spools.seq }).from(spools).all().map((s) => s.seq).sort((a, b) => a - b);
      expect(all).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    } finally {
      other.sqlite.close();
      file.close();
    }
  });
});
