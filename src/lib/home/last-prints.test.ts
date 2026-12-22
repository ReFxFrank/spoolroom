import { afterEach, beforeEach, expect, it } from "vitest";
import { openTestDb, type TestDb } from "../../../test/db/test-db";
import { printerSyncDevices, printerSyncPrintJobs, type PrintSnapshotSlot } from "@/db/schema/printer-sync";
import { createBrand } from "@/lib/inventory/brands";
import { createProduct } from "@/lib/inventory/products";
import { createSpools } from "@/lib/inventory/spools";
import { bookPrintJob } from "@/lib/printer-sync/usage";
import { lastPrints } from "./last-prints";

const A = "01P00A000000001";
const B = "22E00A000000002";
const C = "22E00A000000003";
const T0 = new Date(2026, 5, 1, 9).getTime();
const H = 3_600_000;

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
  t.db.insert(printerSyncDevices).values([A, B, C].map((serial) => ({ serial, name: serial }))).run();
});
afterEach(() => t.close());

const slot = (tray: number, spoolId: number | null, mapped = false): PrintSnapshotSlot =>
  ({ unit: 0, tray, flat: tray, locationId: null, spoolId, trayUuid: null, filamentId: null, type: "PLA", color: null, mapped }) as PrintSnapshotSlot;

const job = (serial: string, startedAt: number, o: Partial<typeof printerSyncPrintJobs.$inferInsert> = {}) =>
  t.db.insert(printerSyncPrintJobs).values({ status: "awaiting_task", serial, startedAt, endedAt: startedAt + H, result: "FINISH", ...o }).returning().get();

it("the newest ended print of each printer, with its grams and the spool most of it came from", () => {
  const brand = createBrand(t.db, { name: "Sunlu" });
  const add = (colorName: string, storeHex: string) => {
    const product = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName, storeHex, netWeightG: 1000 });
    return createSpools(t.db, { productId: product.id, quantity: 1, status: "open" }, new Date(T0 - 240 * H))[0];
  };
  const red = add("Red", "#AA0000");
  const blue = add("Blue", "#0000AA");

  job(A, T0, { subtaskName: "Old one" });
  const newest = job(A, T0 + 5 * H, { subtaskName: "Vase", snapshot: [slot(0, red.id), slot(1, blue.id)] });
  bookPrintJob(
    t.db,
    newest.id,
    { id: "1", status: 2, weightG: null, title: null, amsDetailMapping: [[0, 10], [1, 90]].map(([ams, weightG]) => ({ ams, weightG, filamentId: null, filamentType: "PLA" })) },
    T0 + 8 * H,
  );
  job(A, T0 + 20 * H, { subtaskName: "Still running", endedAt: null, result: null, status: "running" });
  // Not booked yet: no grams, the spool in the slot the slicer picked.
  job(B, T0, { subtaskName: "Hook", result: "FAILED", lastPercent: 47, snapshot: [slot(0, blue.id), slot(1, red.id, true)] });

  const found = lastPrints(t.db, [A, B, C]);
  expect([...found.keys()].sort()).toEqual([A, B]);
  expect(found.get(A)).toMatchObject({ jobId: newest.id, name: "Vase", outcome: "finished", durationMs: H, grams: 100, spool: { code: blue.code, colorName: "Blue", hexes: ["#0000AA"] } });
  expect(found.get(B)).toMatchObject({ name: "Hook", outcome: "failed", lastPercent: 47, grams: null, spool: { code: red.code } });
  expect(lastPrints(t.db, []).size).toBe(0);
});
