import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spools, usageEvents } from "@/db/schema/inventory";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { InventoryError } from "../errors";
import { createPurchase } from "../purchases";
import { addAmsUnit, createLocation, createPrinter } from "../locations";
import { changeSpoolStatus, createSpools, markDried, moveSpool, recordWeighIn, updateSpool } from "../spools";
import { removeJustCreatedSpool, removeJustCreatedSpools, UNDO_WINDOW_MS } from "../undo";
import { bambuJadeWhite, polymakerTeal } from "./fixtures";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

const T0 = new Date(2026, 11, 11, 10, 0, 0);
const later = (ms: number) => new Date(T0.getTime() + ms);

function expectRestricted(fn: () => unknown, code: InventoryError["code"] = "restricted") {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(InventoryError);
    expect((e as InventoryError).code).toBe(code);
    return;
  }
  throw new Error("expected an InventoryError");
}

const spoolCount = () => t.db.select().from(spools).all().length;

describe("removeJustCreatedSpools (starting inventory undo)", () => {
  it("deletes a spool created moments ago, with its initial event, and frees its code", () => {
    const { product } = polymakerTeal(t.db); // third-party, no Bambu fields
    const [s] = createSpools(t.db, { productId: product.id, fill: "half", status: "open" }, T0);
    expect(removeJustCreatedSpool(t.db, s.id, later(60_000))).toBe("S-0001");
    expect(spoolCount()).toBe(0);
    expect(t.db.select().from(usageEvents).where(eq(usageEvents.spoolId, s.id)).all()).toHaveLength(0);
    // The next spool reuses the code, so a counting session stays contiguous.
    const [next] = createSpools(t.db, { productId: product.id }, later(70_000));
    expect(next.code).toBe("S-0001");
  });

  it("removes every spool of a multi-quantity add, all or nothing", () => {
    const jade = bambuJadeWhite(t.db);
    const added = createSpools(t.db, { productId: jade.id, quantity: 3 }, T0);
    expect(removeJustCreatedSpools(t.db, added.map((s) => s.id), later(1000))).toEqual(["S-0001", "S-0002", "S-0003"]);
    expect(spoolCount()).toBe(0);
  });

  it("refuses after the 10-minute window", () => {
    const jade = bambuJadeWhite(t.db);
    const [s] = createSpools(t.db, { productId: jade.id }, T0);
    expect(() => removeJustCreatedSpool(t.db, s.id, later(UNDO_WINDOW_MS))).not.toThrow();
    const [s2] = createSpools(t.db, { productId: jade.id }, T0);
    expectRestricted(() => removeJustCreatedSpool(t.db, s2.id, later(UNDO_WINDOW_MS + 1)));
    expect(spoolCount()).toBe(1);
  });

  it("refuses a spool stamped in the future (clock skew is not a free pass)", () => {
    const jade = bambuJadeWhite(t.db);
    const [s] = createSpools(t.db, { productId: jade.id }, later(60_000));
    expectRestricted(() => removeJustCreatedSpool(t.db, s.id, T0));
  });

  it("refuses a spool that has any event beyond 'initial'", () => {
    const jade = bambuJadeWhite(t.db);
    const [s] = createSpools(t.db, { productId: jade.id, status: "open" }, T0);
    recordWeighIn(t.db, { spoolId: s.id, grossG: 900 }, later(1000));
    expectRestricted(() => removeJustCreatedSpool(t.db, s.id, later(2000)));
    expect(spoolCount()).toBe(1);
  });

  it("refuses a spool linked to a purchase", () => {
    const jade = bambuJadeWhite(t.db);
    const purchase = createPurchase(t.db, { vendor: "Bambu Lab store" });
    const [s] = createSpools(t.db, { productId: jade.id, purchaseId: purchase.id }, T0);
    expectRestricted(() => removeJustCreatedSpool(t.db, s.id, later(1000)));
  });

  it("deletes nothing when one spool of the batch is not allowed", () => {
    const jade = bambuJadeWhite(t.db);
    const [a, b] = createSpools(t.db, { productId: jade.id, quantity: 2, status: "open" }, T0);
    recordWeighIn(t.db, { spoolId: b.id, grossG: 900 }, later(1000));
    expectRestricted(() => removeJustCreatedSpools(t.db, [a.id, b.id], later(2000)));
    expect(spoolCount()).toBe(2);
  });

  it("refuses a spool that was moved, edited or changed status without a usage event", () => {
    const jade = bambuJadeWhite(t.db);
    const shelf = createLocation(t.db, { name: "Shelf", type: "shelf" });
    const printer = createPrinter(t.db, { name: "P1S", model: "P1S" });
    const { slots } = addAmsUnit(t.db, { printerId: printer.id, kind: "ams" });
    const edits: ((id: number) => unknown)[] = [
      (id) => moveSpool(t.db, id, shelf.id, later(1000)),
      (id) => moveSpool(t.db, id, slots[0].id, later(1000)),
      (id) => updateSpool(t.db, id, { notes: "Edited" }),
      (id) => changeSpoolStatus(t.db, id, "open", later(1000)),
      (id) => markDried(t.db, id, later(1000)),
    ];
    for (const edit of edits) {
      const [s] = createSpools(t.db, { productId: jade.id, fill: "full", status: "sealed" }, T0);
      edit(s.id);
      expectRestricted(() => removeJustCreatedSpool(t.db, s.id, later(2000)));
      expect(t.db.select().from(spools).where(eq(spools.id, s.id)).get()).toBeDefined();
      // Free the slot for the next round.
      moveSpool(t.db, s.id, null, later(1500));
    }
  });

  it("refuses spools that weren't added by counting (price or received date set)", () => {
    const jade = bambuJadeWhite(t.db);
    const [priced] = createSpools(t.db, { productId: jade.id, pricePaidCents: 2499 }, T0);
    const [received] = createSpools(t.db, { productId: jade.id, receivedAt: T0 }, T0);
    expectRestricted(() => removeJustCreatedSpool(t.db, priced.id, later(1000)));
    expectRestricted(() => removeJustCreatedSpool(t.db, received.id, later(1000)));
    expect(spoolCount()).toBe(2);
  });

  it("reports unknown and malformed ids", () => {
    expectRestricted(() => removeJustCreatedSpool(t.db, 999), "not_found");
    expectRestricted(() => removeJustCreatedSpools(t.db, [0]), "invalid");
    expectRestricted(() => removeJustCreatedSpools(t.db, [1.5]), "invalid");
    expect(removeJustCreatedSpools(t.db, [])).toEqual([]);
  });
});
