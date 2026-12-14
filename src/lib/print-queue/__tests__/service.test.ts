import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { printerSyncPrintJobs, type PrintSnapshotSlot } from "@/db/schema/printer-sync";
import { printQueueItems } from "@/db/schema/print-queue";
import { shoppingItems } from "@/db/schema/shopping";
import { createBrand } from "@/lib/inventory/brands";
import { addAmsUnit, createPrinter } from "@/lib/inventory/locations";
import { createProduct } from "@/lib/inventory/products";
import { createSpools, moveSpool, setRemainingManually } from "@/lib/inventory/spools";
import { bookPrintJob } from "@/lib/printer-sync/usage";
import { addManualItem } from "@/lib/shopping/service";
import { isNull } from "drizzle-orm";
import {
  addMissingToShopping,
  addToQueue,
  clearPrintedItems,
  loadQueueScreen,
  loadUpNext,
  markQueueItemPrinted,
  moveQueueItem,
  printQueueItemAgain,
  removeQueueItem,
  updateQueueItem,
} from "../service";

const SERIAL = "01P00A000000009";
const T0 = new Date(2026, 5, 1, 9).getTime();
const H = 3_600_000;

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

function slot(unit: number, tray: number, spoolId: number | null, type = "PLA"): PrintSnapshotSlot {
  return { unit, tray, flat: unit * 4 + tray, locationId: null, spoolId, trayUuid: null, filamentId: null, type, color: "FFFFFFFF", mapped: true };
}

function job(values: Partial<typeof printerSyncPrintJobs.$inferInsert> & { startedAt: number }) {
  return t.db.insert(printerSyncPrintJobs).values({ serial: SERIAL, status: "awaiting_task", ...values }).returning().get();
}

function book(jobId: number, mapping: [number, number, string][], status = 2) {
  bookPrintJob(
    t.db,
    jobId,
    { id: String(9000 + jobId), status, weightG: null, title: null, amsDetailMapping: mapping.map(([ams, weightG, filamentType]) => ({ ams, weightG, filamentId: null, filamentType })) },
    T0 + 100 * H,
  );
}

function setup() {
  const { db } = t;
  const bambu = createBrand(db, { name: "Bambu Lab" });
  const overture = createBrand(db, { name: "Overture" });
  const white = createProduct(db, { brandId: bambu.id, line: "PLA Basic", material: "PLA", colorName: "Jade White", storeHex: "#FFFFFF", netWeightG: 1000 });
  const teal = createProduct(db, { brandId: overture.id, material: "PETG", colorName: "Teal", storeHex: "#11AA99", netWeightG: 750 });
  const before = new Date(T0 - 30 * 24 * H);
  const [w] = createSpools(db, { productId: white.id, quantity: 1, status: "open" }, before);
  const [tl] = createSpools(db, { productId: teal.id, quantity: 1, status: "open" }, before);
  setRemainingManually(db, { spoolId: tl.id, remainingG: 50 }, before);
  const printer = createPrinter(db, { name: "Bench A1", model: "other" });
  const { slots } = addAmsUnit(db, { printerId: printer.id, kind: "ams_lite" });
  moveSpool(db, w.id, slots[0].id, before);
  createSpools(db, { productId: white.id, quantity: 1, status: "sealed" }, before);

  // Bracket: finished with 100 g white + 40 g teal. Never Done: only failed.
  const ref = job({ subtaskName: "Bracket", startedAt: T0, endedAt: T0 + H, result: "FINISH", snapshot: [slot(0, 0, w.id), slot(0, 1, tl.id, "PETG")] });
  book(ref.id, [[0, 100, "PLA"], [1, 40, "PETG"]]);
  const never = job({ subtaskName: "Never Done", startedAt: T0 + 2 * H, endedAt: T0 + 3 * H, result: "FAILED", snapshot: [slot(0, 0, w.id)] });
  book(never.id, [[0, 30, "PLA"]], 3);
  job({ subtaskName: "Benchy", startedAt: T0 + 4 * H, endedAt: T0 + 5 * H, result: "FINISH", snapshot: [] });
  return { white, teal, ref };
}

describe("adding to the queue", () => {
  it("adds a model by its key with the newest print's name, and raises the count when it is queued again", () => {
    setup();
    const a = addToQueue(t.db, { key: "  BRACKET " }, 3, T0 + 10 * H);
    expect(a).toMatchObject({ merged: false, left: 1, item: { modelKey: "bracket", name: "Bracket", createdByMemberId: 3, position: 1 } });
    const b = addToQueue(t.db, { key: "bracket", times: 2 }, null, T0 + 11 * H);
    expect(b).toMatchObject({ merged: true, left: 3 });
    expect(t.db.select().from(printQueueItems).all()).toHaveLength(1);
    expect(() => addToQueue(t.db, { key: "no such model" }, null)).toThrow(/no print with that name/);
  });
});

describe("totals", () => {
  it("sums times x grams with the margin, says what is in stock, loaded and missing", () => {
    setup();
    addToQueue(t.db, { key: "bracket", times: 3 }, null, T0 + 10 * H);
    addToQueue(t.db, { key: "never done" }, null, T0 + 10 * H);
    const screen = loadQueueScreen(t.db);
    expect(screen.open.map((i) => [i.name, i.left, i.ref, i.gramsPerPrint])).toEqual([
      ["Bracket", 3, "ok", 140],
      ["Never Done", 1, "not_finished", null],
    ]);
    const [white, teal] = screen.totals.needs;
    // White: 300 g + 15 g margin; the loaded open spool (900 g after the booked print) and a sealed one (1,000 g).
    expect(white).toMatchObject({ grams: 300, neededG: 315, spools: 2, stockG: 1900, loadedG: 900, shortG: 0 });
    // Teal: 120 g + 6 g margin; 10 g on the shelf (50 g less the booked 40 g): 116 g short, one 750 g spool to buy.
    expect(teal).toMatchObject({ grams: 120, neededG: 126, stockG: 10, loadedG: 0, shortG: 116, toBuy: 1, netWeightG: 750 });
    expect(screen.totals.gramsUnknown).toEqual([{ itemId: screen.open[1].id, name: "Never Done", reason: "not_finished" }]);
  });
});

describe("counting finished prints", () => {
  it("takes one off for each finished print of the model after the item was added, and says so", () => {
    setup();
    const { item } = addToQueue(t.db, { key: "bracket", times: 2 }, null, T0 + 10 * H);
    // A failed print and a print of another model don't count.
    job({ subtaskName: "Bracket", startedAt: T0 + 11 * H, endedAt: T0 + 12 * H, result: "FAILED" });
    job({ subtaskName: "Benchy", startedAt: T0 + 11 * H, endedAt: T0 + 12 * H, result: "FINISH" });
    expect(loadQueueScreen(t.db).open[0].left).toBe(2);
    job({ subtaskName: "bracket", startedAt: T0 + 13 * H, endedAt: T0 + 14 * H, result: "FINISH" });
    let screen = loadQueueScreen(t.db);
    expect(screen.open[0]).toMatchObject({ left: 1, counted: [{ printerName: SERIAL, endedAt: T0 + 14 * H }] });
    expect(loadUpNext(t.db)).toEqual({ open: 1, items: [{ id: item.id, name: "Bracket", englishName: null, left: 1 }] });

    job({ subtaskName: "Bracket", startedAt: T0 + 15 * H, endedAt: T0 + 16 * H, result: "FINISH" });
    screen = loadQueueScreen(t.db);
    expect(screen.open).toEqual([]);
    expect(screen.done.map((d) => [d.name, d.left, d.counted.length])).toEqual([["Bracket", 0, 2]]);
    expect(loadUpNext(t.db)).toBeNull();

    // Print again: one more to go, whatever was counted.
    printQueueItemAgain(t.db, item.id, T0 + 17 * H);
    expect(loadQueueScreen(t.db).open[0].left).toBe(1);
  });

  it("ignores finished prints while automatic counting is off; Printed counts by hand", () => {
    setup();
    const { item } = addToQueue(t.db, { key: "bracket", times: 2 }, null, T0 + 10 * H);
    updateQueueItem(t.db, item.id, { autoCount: false });
    job({ subtaskName: "Bracket", startedAt: T0 + 13 * H, endedAt: T0 + 14 * H, result: "FINISH" });
    expect(loadQueueScreen(t.db).open[0].left).toBe(2);
    expect(markQueueItemPrinted(t.db, item.id).left).toBe(1);
    expect(markQueueItemPrinted(t.db, item.id).left).toBe(0);
    expect(markQueueItemPrinted(t.db, item.id).left).toBe(0);
    expect(loadQueueScreen(t.db).done[0].printedByHand).toBe(2);
    expect(clearPrintedItems(t.db)).toBe(1);
    expect(t.db.select().from(printQueueItems).all()).toEqual([]);
  });

  it("sets the times left over what is already printed", () => {
    setup();
    const { item } = addToQueue(t.db, { key: "bracket" }, null, T0 + 10 * H);
    job({ subtaskName: "Bracket", startedAt: T0 + 13 * H, endedAt: T0 + 14 * H, result: "FINISH" });
    updateQueueItem(t.db, item.id, { left: 3, note: "for the shed" });
    expect(loadQueueScreen(t.db).open[0]).toMatchObject({ left: 3, note: "for the shed", count: 4 });
  });
});

describe("order", () => {
  it("moves items up and down among the ones still to print", () => {
    setup();
    const a = addToQueue(t.db, { key: "bracket" }, null, T0 + 10 * H).item;
    const b = addToQueue(t.db, { key: "benchy" }, null, T0 + 10 * H).item;
    const c = addToQueue(t.db, { key: "never done" }, null, T0 + 10 * H).item;
    const names = () => loadQueueScreen(t.db).open.map((i) => i.name);
    expect(names()).toEqual(["Bracket", "Benchy", "Never Done"]);
    expect(moveQueueItem(t.db, c.id, "up")).toBe(true);
    expect(names()).toEqual(["Bracket", "Never Done", "Benchy"]);
    expect(moveQueueItem(t.db, a.id, "up")).toBe(false);
    // A printed item in between is skipped over.
    markQueueItemPrinted(t.db, c.id);
    expect(moveQueueItem(t.db, b.id, "up")).toBe(true);
    expect(names()).toEqual(["Benchy", "Bracket"]);
    removeQueueItem(t.db, b.id);
    expect(names()).toEqual(["Bracket"]);
  });
});

describe("add missing to Shopping list", () => {
  it("adds one item per short product, never twice, and skips products already on the list", () => {
    const { teal, white } = setup();
    addToQueue(t.db, { key: "bracket", times: 20 }, null, T0 + 10 * H);
    // White: 2,000 g + 100 g margin against 1,900 g: 200 g short, 1 spool. Teal: 840 g against 10 g: 830 g, 2 spools of 750 g.
    const totals = loadQueueScreen(t.db).totals;
    expect(totals.needs.map((n) => [n.key, n.shortG, n.toBuy])).toEqual([
      [`p${white.id}`, 200, 1],
      [`p${teal.id}`, 830, 2],
    ]);
    addManualItem(t.db, { productId: white.id }, null);
    const first = addMissingToShopping(t.db, 4, T0 + 20 * H);
    expect(first).toEqual({ added: [{ productId: teal.id, title: "Overture PETG Teal", quantity: 2 }], onList: ["Bambu Lab PLA Basic Jade White"], onOrder: [] });
    const second = addMissingToShopping(t.db, 4, T0 + 21 * H);
    expect(second.added).toEqual([]);
    expect(second.onList.sort()).toEqual(["Bambu Lab PLA Basic Jade White", "Overture PETG Teal"]);
    const open = t.db.select().from(shoppingItems).where(isNull(shoppingItems.doneAt)).all();
    expect(open.map((i) => [i.productId, i.quantity, i.note, i.createdByMemberId]).sort()).toEqual(
      [
        [white.id, 1, null, null],
        [teal.id, 2, "For the print queue", 4],
      ].sort(),
    );
  });
});
