import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrand } from "@/lib/inventory/brands";
import { isInventoryError } from "@/lib/inventory/errors";
import { addAmsUnit, createLocation, createPrinter } from "@/lib/inventory/locations";
import { createProduct } from "@/lib/inventory/products";
import { createPurchase, listPurchases } from "@/lib/inventory/purchases";
import { getStickyDefaults } from "@/lib/inventory/settings";
import { listSpools } from "@/lib/inventory/spools";
import { openTestDb, type TestDb } from "../../../../../test/db/test-db";
import { addSpoolsFromForm } from "./add-spools";

let t: TestDb;
let productId: string;

beforeEach(() => {
  t = openTestDb();
  // Third-party quick product: brand, material, color name, net weight. Nothing Bambu.
  const brand = createBrand(t.db, { name: "Polymaker" });
  productId = String(createProduct(t.db, { brandId: brand.id, material: "PETG", colorName: "Teal", netWeightG: 1000 }).id);
});

afterEach(() => t.close());

describe("addSpoolsFromForm", () => {
  it("adds several sealed spools from raw form strings", () => {
    const spools = addSpoolsFromForm(t.db, {
      productId,
      quantity: "3",
      status: "sealed",
      pricePaidCents: "24.99",
      receivedAt: "2026-12-01",
      purchaseId: "",
    });
    expect(spools.map((s) => s.code)).toEqual(["S-0001", "S-0002", "S-0003"]);
    expect(spools.every((s) => s.pricePaidCents === 2499 && s.status === "sealed" && s.purchaseId === null)).toBe(true);
    expect(spools[0].receivedAt?.getDate()).toBe(1);
    expect(spools[0].orderedAt).toBeNull();
  });

  it("stores only the ordered date for ordered spools", () => {
    const [s] = addSpoolsFromForm(t.db, { productId, status: "ordered", orderedAt: "2026-11-30", receivedAt: "2026-12-01" });
    expect(s.status).toBe("ordered");
    expect(s.orderedAt?.getDate()).toBe(30);
    expect(s.receivedAt).toBeNull();
  });

  it("creates a new purchase once and reuses it for the same vendor and order number", () => {
    addSpoolsFromForm(t.db, { productId, purchaseId: "new", vendor: "Micro Center", orderNumber: "A-1", receivedAt: "2026-12-01" });
    addSpoolsFromForm(t.db, { productId, purchaseId: "new", vendor: "micro center", orderNumber: "a-1", quantity: "2" });
    const purchases = listPurchases(t.db);
    expect(purchases).toHaveLength(1);
    expect(purchases[0].spoolCount).toBe(3);
    expect(getStickyDefaults(t.db).vendor).toBe("Micro Center");
  });

  it("links an existing purchase and remembers its vendor", () => {
    const p = createPurchase(t.db, { vendor: "Amazon" });
    const [s] = addSpoolsFromForm(t.db, { productId, purchaseId: String(p.id) });
    expect(s.purchaseId).toBe(p.id);
    expect(getStickyDefaults(t.db).vendor).toBe("Amazon");
  });

  it("asks for a vendor when a new order has none, and writes nothing", () => {
    let err: unknown;
    try {
      addSpoolsFromForm(t.db, { productId, purchaseId: "new", vendor: " " });
    } catch (e) {
      err = e;
    }
    expect(isInventoryError(err) && err.field).toBe("vendor");
    expect(listSpools(t.db)).toHaveLength(0);
  });

  it("rolls back a new purchase when the spools fail validation", () => {
    expect(() => addSpoolsFromForm(t.db, { productId: "", purchaseId: "new", vendor: "Amazon", orderNumber: "9" })).toThrow();
    expect(listPurchases(t.db)).toHaveLength(0);
  });

  it("marks spools put into an AMS slot loaded and never remembers the slot", () => {
    const shelf = createLocation(t.db, { name: "Shelf", type: "shelf" });
    addSpoolsFromForm(t.db, { productId, locationId: String(shelf.id) });
    expect(getStickyDefaults(t.db).locationId).toBe(shelf.id);

    const printer = createPrinter(t.db, { name: "P1S", model: "P1S" });
    const { slots } = addAmsUnit(t.db, { printerId: printer.id, kind: "ams" });
    const [s] = addSpoolsFromForm(t.db, { productId, status: "sealed", locationId: String(slots[1].id), openedAt: "2026-12-02" });
    expect(s.status).toBe("loaded");
    expect(s.locationId).toBe(slots[1].id);
    expect(s.openedAt?.getDate()).toBe(2);
    expect(getStickyDefaults(t.db).locationId).toBe(shelf.id);
  });

  it("clears the remembered location when no location is picked", () => {
    const shelf = createLocation(t.db, { name: "Shelf", type: "shelf" });
    addSpoolsFromForm(t.db, { productId, locationId: String(shelf.id) });
    addSpoolsFromForm(t.db, { productId, locationId: "" });
    expect(getStickyDefaults(t.db).locationId).toBeUndefined();
  });
});
