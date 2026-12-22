import { afterEach, beforeEach, expect, it } from "vitest";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { createPurchase, listPurchaseSpools } from "../purchases";
import { createSpools } from "../spools";
import { bambuJadeWhite } from "./fixtures";

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

it("groups the spools that are on a purchase, in code order", () => {
  const p = bambuJadeWhite(t.db);
  const first = createPurchase(t.db, { vendor: "Bambu Lab store" });
  const empty = createPurchase(t.db, { vendor: "Amazon" });
  createSpools(t.db, { productId: p.id, quantity: 2, status: "ordered", purchaseId: first.id });
  createSpools(t.db, { productId: p.id, quantity: 1 });

  const map = listPurchaseSpools(t.db);
  expect([...map.keys()]).toEqual([first.id]);
  expect(map.has(empty.id)).toBe(false);
  const list = map.get(first.id)!;
  expect(list.map((s) => s.seq)).toEqual([...list.map((s) => s.seq)].sort((a, b) => a - b));
  expect(list).toHaveLength(2);
});
