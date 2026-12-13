// Reorder service: the lines of a past purchase / the shopping list / a few products, and the
// "I placed the order" step (ordered spools, attribution, shopping items ticked, nothing recorded
// before it). Real migrated SQLite.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { purchases, spools } from "@/db/schema/inventory";
import { shoppingItems } from "@/db/schema/shopping";
import { createProduct, setStaple } from "@/lib/inventory/products";
import { createPurchase } from "@/lib/inventory/purchases";
import { createSpools } from "@/lib/inventory/spools";
import { isInventoryError } from "@/lib/inventory/errors";
import { addManualItem, clearReceivedItems, listShopping } from "@/lib/shopping/service";
import { markOrderedSpoolsReceived } from "@/lib/scan/receive";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { loadReorderScreen, placeReorder, tickOrderedItems } from "../service";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

const NOW = new Date("2026-12-13T12:00:00Z");
const BAMBU_URL = "https://us.store.bambulab.com/products/pla-basic-filament?id=41195746295944";

function seed() {
  const bambu = createProduct(t.db, { brandName: "Bambu Lab", line: "PLA Basic", material: "PLA", colorName: "Jade White", storeHex: "#FFFFFF", netWeightG: 1000, storeUrl: BAMBU_URL, defaultPriceCents: 1999 });
  const third = createProduct(t.db, { brandName: "Inland", line: null, material: "PETG", colorName: "Teal", storeHex: "#008080", netWeightG: 1000 });
  const order = createPurchase(t.db, { vendor: "Bambu Lab US Store", orderNumber: "US-1", orderedAt: new Date("2026-11-01T12:00:00Z"), currency: "USD" });
  createSpools(t.db, { productId: bambu.id, quantity: 3, status: "sealed", pricePaidCents: 1799, purchaseId: order.id }, NOW);
  createSpools(t.db, { productId: third.id, quantity: 1, status: "open", pricePaidCents: 1500, purchaseId: order.id }, NOW);
  return { bambu, third, order };
}

describe("loadReorderScreen", () => {
  it("a past purchase: one line per product with what was ordered, stock, the saved link and the old price", () => {
    const { bambu, third, order } = seed();
    const screen = loadReorderScreen(t.db, { kind: "purchase", purchaseId: order.id })!;
    expect(screen.vendor).toBe("Bambu Lab US Store");
    expect(screen.currency).toBe("USD");
    expect(screen.lines.map((l) => [l.productId, l.quantity, l.sealed, l.inUse, l.onOrder])).toEqual([
      [bambu.id, 3, 3, 0, 0],
      [third.id, 1, 0, 1, 0],
    ]);
    expect(screen.lines[0]).toMatchObject({ label: "Bambu Lab PLA Basic Jade White", colorName: "Jade White", storeUrl: BAMBU_URL, unitPriceCents: 1799, stapleMin: null });
    expect(screen.lines[1].storeUrl).toBeNull(); // third party: never guessed
  });

  it("an unknown purchase is null", () => {
    expect(loadReorderScreen(t.db, { kind: "purchase", purchaseId: 999 })).toBeNull();
  });

  it("products: a staple's amount is its shortfall; a plain product is 1; on-order spools show", () => {
    const { bambu, third } = seed();
    setStaple(t.db, bambu.id, true, { minSealed: 5 });
    createSpools(t.db, { productId: bambu.id, quantity: 2, status: "ordered" }, NOW);
    const screen = loadReorderScreen(t.db, { kind: "products", productIds: [bambu.id, third.id, bambu.id] })!;
    expect(screen.lines.map((l) => [l.productId, l.quantity, l.onOrder, l.stapleMin])).toEqual([
      [bambu.id, 2, 2, 5], // keep 5, 3 sealed: shortfall 2
      [third.id, 1, 0, null],
    ]);
  });

  it("shopping: open, unticked product items only, one line per product", () => {
    const { bambu, third } = seed();
    const a = addManualItem(t.db, { title: "x", productId: bambu.id, quantity: 4 }, null);
    addManualItem(t.db, { title: "free text only", quantity: 2 }, null);
    const ticked = addManualItem(t.db, { title: "y", productId: third.id, quantity: 1 }, null);
    tickOrderedItems(t.db, [third.id], null);
    expect(t.db.select().from(shoppingItems).where(eq(shoppingItems.id, ticked.id)).get()!.checkedAt).not.toBeNull();
    const screen = loadReorderScreen(t.db, { kind: "shopping" })!;
    expect(screen.lines.map((l) => [l.productId, l.quantity, l.shoppingItemId])).toEqual([[bambu.id, 4, a.id]]);
  });
});

describe("placeReorder", () => {
  it("records one purchase with ordered spools per kept line, attributed, and ticks matching items", () => {
    const { bambu, third } = seed();
    const item = addManualItem(t.db, { title: "Jade", productId: bambu.id, quantity: 2 }, null);
    const other = addManualItem(t.db, { title: "Teal", productId: third.id, quantity: 1 }, null);
    const r = placeReorder(
      t.db,
      {
        vendor: "Bambu Lab US Store",
        orderNumber: "US-2",
        totalCents: 4297,
        note: "Reordered from Bambu Lab US Store order US-1.",
        lines: [
          { productId: bambu.id, quantity: 2, unitPriceCents: 1999 },
          { productId: third.id, quantity: 0 }, // 0 leaves it out
        ],
      },
      NOW,
      7,
    );
    expect(r.spools).toHaveLength(2);
    expect(r.spools.every((s) => s.status === "ordered" && s.productId === bambu.id && s.pricePaidCents === 1999 && s.createdByMemberId === 7)).toBe(true);
    expect(r.purchase).toMatchObject({ vendor: "Bambu Lab US Store", orderNumber: "US-2", totalCents: 4297, currency: "USD", createdByMemberId: 7, notes: "Reordered from Bambu Lab US Store order US-1." });
    expect(r.tickedItems).toBe(1);
    const rows = t.db.select().from(shoppingItems).all();
    expect(rows.find((x) => x.id === item.id)).toMatchObject({ checkedAt: NOW.getTime(), checkedByMemberId: 7, doneAt: null });
    expect(rows.find((x) => x.id === other.id)!.checkedAt).toBeNull(); // not ordered: stays
    // Still on the list (ticked) until the box arrives; then receiving closes it.
    expect(listShopping(t.db).find((x) => x.id === item.id)!.checked).toBe(true);
    markOrderedSpoolsReceived(t.db, { spoolIds: r.spools.map((x) => x.id) }, NOW);
    clearReceivedItems(t.db, [bambu.id], NOW.getTime());
    expect(t.db.select().from(shoppingItems).where(eq(shoppingItems.id, item.id)).get()!.doneReason).toBe("received");
  });

  it("works for third-party products with no store link and no price", () => {
    const { third } = seed();
    const r = placeReorder(t.db, { vendor: "Local shop", lines: [{ productId: third.id, quantity: 2 }] }, NOW, null);
    expect(r.spools.map((s) => [s.status, s.pricePaidCents])).toEqual([["ordered", null], ["ordered", null]]);
    expect(r.purchase.createdByMemberId).toBeNull();
    expect(r.purchase.notes).toBe("Reordered in SPOOLROOM.");
  });

  it("refuses an empty order and records nothing", () => {
    const { bambu } = seed();
    const before = t.db.select().from(spools).all().length;
    expect(() => placeReorder(t.db, { vendor: "X", lines: [{ productId: bambu.id, quantity: 0 }] }, NOW)).toThrow(/Keep at least one/);
    expect(() => placeReorder(t.db, { vendor: "", lines: [{ productId: bambu.id, quantity: 1 }] }, NOW)).toThrow();
    expect(t.db.select().from(spools).all().length).toBe(before);
    expect(t.db.select().from(purchases).all().length).toBe(1);
  });

  it("a repeated order number needs a confirmation, then adds to that purchase", () => {
    const { bambu, order } = seed();
    try {
      placeReorder(t.db, { vendor: "Bambu Lab US Store", orderNumber: "us-1", lines: [{ productId: bambu.id, quantity: 1 }] }, NOW);
      expect.unreachable();
    } catch (e) {
      expect(isInventoryError(e) && e.code === "conflict" && e.field === "orderNumber").toBe(true);
    }
    const r = placeReorder(t.db, { vendor: "Bambu Lab US Store", orderNumber: "us-1", confirmDuplicate: true, lines: [{ productId: bambu.id, quantity: 1 }] }, NOW);
    expect(r.addedToExisting).toBe(true);
    expect(r.purchase.id).toBe(order.id);
  });

  it("refuses an archived or missing product", () => {
    expect(() => placeReorder(t.db, { vendor: "X", lines: [{ productId: 9999, quantity: 1 }] }, NOW)).toThrow(/doesn't exist/);
  });
});
