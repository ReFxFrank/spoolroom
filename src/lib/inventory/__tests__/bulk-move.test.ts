import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spools } from "@/db/schema/inventory";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { InventoryError } from "../errors";
import { addAmsUnit, archiveLocation, createLocation, createPrinter } from "../locations";
import { changeSpoolStatus, createSpools, getSpool, moveSpool, moveSpools, undoMoveSpools } from "../spools";
import { bambuJadeWhite, polymakerTeal } from "./fixtures";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

function expectInventoryError(fn: () => unknown, code: InventoryError["code"]): InventoryError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(InventoryError);
    expect((e as InventoryError).code).toBe(code);
    return e as InventoryError;
  }
  throw new Error("expected an InventoryError");
}

function locationOf(id: number): number | null {
  return getSpool(t.db, id)!.locationId;
}

function setup() {
  const product = polymakerTeal(t.db).product; // third-party first: nothing Bambu needed
  const shelf = createLocation(t.db, { name: "Shelf A", type: "shelf" });
  const storage = createLocation(t.db, { name: "Storage Room", type: "other" });
  const printer = createPrinter(t.db, { name: "P1S", model: "P1S" });
  const { slots } = addAmsUnit(t.db, { printerId: printer.id, kind: "ams" });
  return { product, shelf, storage, slots };
}

describe("moveSpools", () => {
  it("moves every spool in one go and reports each one", () => {
    const { product, shelf, storage } = setup();
    const created = createSpools(t.db, { productId: product.id, quantity: 4, status: "sealed" });
    moveSpool(t.db, created[3].id, shelf.id);
    const ids = created.map((s) => s.id);

    const { location, results } = moveSpools(t.db, ids, storage.id);
    expect(location?.id).toBe(storage.id);
    expect(results.map((r) => r.spoolId)).toEqual(ids);
    expect(results.every((r) => r.outcome === "moved")).toBe(true);
    expect(results[3]).toMatchObject({ outcome: "moved", fromLocationId: shelf.id, toLocationId: storage.id, status: "sealed" });
    expect(results[0]).toMatchObject({ fromLocationId: null, toLocationId: storage.id });
    for (const id of ids) expect(locationOf(id)).toBe(storage.id);
  });

  it("skips spools already in the target, including 'no location'", () => {
    const { product, storage } = setup();
    const [a, b, c] = createSpools(t.db, { productId: product.id, quantity: 3, status: "sealed" });
    moveSpool(t.db, a.id, storage.id);

    const { results } = moveSpools(t.db, [a.id, b.id], storage.id);
    expect(results[0]).toMatchObject({ outcome: "skipped", reason: "already_there", code: a.code });
    expect(results[1]).toMatchObject({ outcome: "moved" });

    const cleared = moveSpools(t.db, [a.id, c.id], null).results;
    expect(cleared[0]).toMatchObject({ outcome: "moved", fromLocationId: storage.id, toLocationId: null });
    expect(cleared[1]).toMatchObject({ outcome: "skipped", reason: "already_there" });
    expect(locationOf(a.id)).toBeNull();
  });

  it("takes loaded spools out of their AMS slot and marks them open (moveSpool's rule)", () => {
    const { product, storage, slots } = setup();
    const [a, b] = createSpools(t.db, { productId: product.id, quantity: 2, status: "sealed" });
    moveSpool(t.db, a.id, slots[0].id);
    expect(getSpool(t.db, a.id)!.status).toBe("loaded");

    const { results } = moveSpools(t.db, [a.id, b.id], storage.id);
    expect(results[0]).toMatchObject({ outcome: "moved", fromStatus: "loaded", status: "open", fromLocationId: slots[0].id });
    expect(getSpool(t.db, a.id)).toMatchObject({ status: "open", locationId: storage.id, lastSlotLocationId: slots[0].id });
    expect(results[1]).toMatchObject({ outcome: "moved", fromStatus: "sealed", status: "sealed" });
  });

  it("moves archived spools to a shelf without changing their status", () => {
    const { product, storage } = setup();
    const [a] = createSpools(t.db, { productId: product.id, status: "open" });
    changeSpoolStatus(t.db, a.id, "archived");
    const { results } = moveSpools(t.db, [a.id], storage.id);
    expect(results[0]).toMatchObject({ outcome: "moved", fromStatus: "archived", status: "archived" });
    expect(getSpool(t.db, a.id)).toMatchObject({ status: "archived", locationId: storage.id });
  });

  it("a printer slot takes one spool: later ones and wrong statuses are skipped, not thrown", () => {
    const { product, slots } = setup();
    const [a, b] = createSpools(t.db, { productId: product.id, quantity: 2, status: "sealed" });
    const [ordered] = createSpools(t.db, { productId: product.id, status: "ordered" });
    const [archived] = createSpools(t.db, { productId: product.id, status: "open" });
    changeSpoolStatus(t.db, archived.id, "archived");

    const { results } = moveSpools(t.db, [ordered.id, archived.id, a.id, b.id], slots[1].id);
    expect(results.map((r) => (r.outcome === "moved" ? "moved" : r.reason))).toEqual([
      "not_allowed_in_slot",
      "not_allowed_in_slot",
      "moved",
      "slot_taken",
    ]);
    expect(getSpool(t.db, a.id)).toMatchObject({ status: "loaded", locationId: slots[1].id });
    expect(getSpool(t.db, b.id)!.locationId).toBeNull();
    const taken = results[3];
    expect(taken.outcome === "skipped" && taken.message).toContain(a.code);
  });

  it("is all or nothing: an unknown spool or a bad location moves nothing", () => {
    const { product, storage } = setup();
    const [a, b] = createSpools(t.db, { productId: product.id, quantity: 2, status: "sealed" });
    expectInventoryError(() => moveSpools(t.db, [a.id, 99_999, b.id], storage.id), "not_found");
    expect(locationOf(a.id)).toBeNull();
    expect(locationOf(b.id)).toBeNull();

    expectInventoryError(() => moveSpools(t.db, [a.id], 99_999), "invalid");
    const old = createLocation(t.db, { name: "Old box", type: "dry_box" });
    archiveLocation(t.db, old.id);
    expectInventoryError(() => moveSpools(t.db, [a.id, b.id], old.id), "invalid");
    expect(locationOf(a.id)).toBeNull();
  });

  it("rolls back every spool when a write fails part-way", () => {
    const { product, storage } = setup();
    const [a, b] = createSpools(t.db, { productId: product.id, quantity: 2, status: "sealed" });
    // Make the second UPDATE fail inside the transaction (a CHECK-like abort from a trigger).
    t.sqlite.exec(`
      CREATE TRIGGER fail_second BEFORE UPDATE OF location_id ON spools
      WHEN NEW.id = ${b.id}
      BEGIN SELECT RAISE(ABORT, 'boom'); END;
    `);
    expect(() => moveSpools(t.db, [a.id, b.id], storage.id)).toThrow();
    expect(locationOf(a.id)).toBeNull();
    expect(locationOf(b.id)).toBeNull();
    t.sqlite.exec("DROP TRIGGER fail_second");
  });

  it("validates input: 1 to 1000 distinct positive ids, nullable location", () => {
    const { product, storage } = setup();
    const [a] = createSpools(t.db, { productId: product.id, status: "sealed" });
    expectInventoryError(() => moveSpools(t.db, [], storage.id), "invalid");
    expectInventoryError(() => moveSpools(t.db, [a.id, a.id], storage.id), "invalid");
    expectInventoryError(() => moveSpools(t.db, [0], storage.id), "invalid");
    expectInventoryError(() => moveSpools(t.db, [1.5], storage.id), "invalid");
    expectInventoryError(() => moveSpools(t.db, Array.from({ length: 1001 }, (_, i) => i + 1), storage.id), "invalid");
    expectInventoryError(() => moveSpools(t.db, [a.id], -1), "invalid");
  });

  it("handles more than one SQLite variable batch (600 spools)", () => {
    const p = bambuJadeWhite(t.db);
    const storage = createLocation(t.db, { name: "Storage Room", type: "other" });
    const ids: number[] = [];
    for (let i = 0; i < 6; i++) ids.push(...createSpools(t.db, { productId: p.id, quantity: 100, status: "sealed" }).map((s) => s.id));
    const { results } = moveSpools(t.db, ids, storage.id);
    expect(results.filter((r) => r.outcome === "moved")).toHaveLength(600);
    expect(t.db.select().from(spools).where(eq(spools.locationId, storage.id)).all()).toHaveLength(600);
  });
});

describe("undoMoveSpools", () => {
  it("puts every spool back where it was, slot and status included", () => {
    const { product, shelf, storage, slots } = setup();
    const [a, b, c] = createSpools(t.db, { productId: product.id, quantity: 3, status: "sealed" });
    moveSpool(t.db, a.id, shelf.id);
    moveSpool(t.db, b.id, slots[2].id); // loaded
    const { results } = moveSpools(t.db, [a.id, b.id, c.id], storage.id);
    const moves = results.flatMap((r) => (r.outcome === "moved" ? [r] : []));
    expect(moves).toHaveLength(3);

    const undone = undoMoveSpools(t.db, moves);
    expect(undone.every((r) => r.outcome === "moved")).toBe(true);
    expect(locationOf(a.id)).toBe(shelf.id);
    expect(getSpool(t.db, b.id)).toMatchObject({ locationId: slots[2].id, status: "loaded" });
    expect(locationOf(c.id)).toBeNull();
  });

  it("leaves spools that moved since, whose old place is gone, or whose slot is taken", () => {
    const { product, shelf, storage, slots } = setup();
    const [a, b, c, d, other] = createSpools(t.db, { productId: product.id, quantity: 5, status: "sealed" });
    const old = createLocation(t.db, { name: "Old box", type: "dry_box" });
    moveSpool(t.db, b.id, old.id);
    moveSpool(t.db, c.id, slots[0].id);
    const { results } = moveSpools(t.db, [a.id, b.id, c.id, d.id], storage.id);
    const moves = results.flatMap((r) => (r.outcome === "moved" ? [r] : []));

    moveSpool(t.db, a.id, shelf.id); // moved again by hand
    archiveLocation(t.db, old.id); // b's old place is archived
    moveSpool(t.db, other.id, slots[0].id); // c's slot now holds another spool

    const undone = undoMoveSpools(t.db, moves);
    expect(undone.map((r) => (r.outcome === "moved" ? "moved" : r.reason))).toEqual([
      "moved_since",
      "location_gone",
      "slot_taken",
      "moved",
    ]);
    expect(locationOf(a.id)).toBe(shelf.id);
    expect(locationOf(b.id)).toBe(storage.id);
    expect(locationOf(c.id)).toBe(storage.id);
    expect(locationOf(d.id)).toBeNull();
  });

  it("is all or nothing for unknown spools and validates input", () => {
    const { product, storage } = setup();
    const [a] = createSpools(t.db, { productId: product.id, status: "sealed" });
    moveSpools(t.db, [a.id], storage.id);
    expectInventoryError(
      () =>
        undoMoveSpools(t.db, [
          { spoolId: a.id, fromLocationId: null, toLocationId: storage.id },
          { spoolId: 99_999, fromLocationId: null, toLocationId: storage.id },
        ]),
      "not_found",
    );
    expect(locationOf(a.id)).toBe(storage.id);
    expectInventoryError(() => undoMoveSpools(t.db, []), "invalid");
    expectInventoryError(
      () =>
        undoMoveSpools(t.db, [
          { spoolId: a.id, fromLocationId: null, toLocationId: storage.id },
          { spoolId: a.id, fromLocationId: null, toLocationId: storage.id },
        ]),
      "invalid",
    );
  });
});
