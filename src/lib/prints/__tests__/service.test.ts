import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { printers } from "@/db/schema/inventory";
import { printerSyncDevices, printerSyncPrintJobs, type PrintSnapshotSlot } from "@/db/schema/printer-sync";
import { createBrand } from "@/lib/inventory/brands";
import { createProduct } from "@/lib/inventory/products";
import { createPurchase } from "@/lib/inventory/purchases";
import { createSpools, recordWeighIn } from "@/lib/inventory/spools";
import { bookPrintJob } from "@/lib/printer-sync/usage";
import { getPrintDetail, listPrintModels, listPrints, printsForSpool, printsSummary } from "../service";

const P1S = "01P00A000000001";
const P2S = "22E00A000000002";
const T0 = new Date(2026, 5, 1, 9).getTime();
const H = 3_600_000;

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

function setup() {
  const { db } = t;
  const bambu = createBrand(db, { name: "Bambu Lab" });
  const third = createBrand(db, { name: "Sunlu" });
  const white = createProduct(db, { brandId: bambu.id, line: "PLA Basic", material: "PLA", colorName: "Jade White", storeHex: "#FFFFFF", netWeightG: 1000 });
  const teal = createProduct(db, { brandId: third.id, material: "PETG", colorName: "Teal", storeHex: "#11AA99", netWeightG: 1000 });
  const grey = createProduct(db, { brandId: third.id, material: "PLA", colorName: "Grey", storeHex: "#808080", netWeightG: 1000 });
  const black = createProduct(db, { brandId: third.id, material: "PLA", colorName: "Black", storeHex: "#000000", netWeightG: 1000 });
  const before = new Date(T0 - 30 * 24 * H);
  // $45.00 order, $20 + $10 spools: the white spool's share is $30.00 for 1000 g (3 cents a gram).
  const order = createPurchase(db, { vendor: "Bambu Store", orderNumber: "A1", orderedAt: before, totalCents: 4500 });
  const [a] = createSpools(db, { productId: white.id, quantity: 1, status: "open", pricePaidCents: 2000, purchaseId: order.id }, before);
  createSpools(db, { productId: white.id, quantity: 1, status: "sealed", pricePaidCents: 1000, purchaseId: order.id }, before);
  // Third-party, no purchase, $15.00 for 1000 g (1.5 cents a gram).
  const [b] = createSpools(db, { productId: teal.id, quantity: 1, status: "open", pricePaidCents: 1500 }, before);
  // Third-party, no price at all.
  const [c] = createSpools(db, { productId: grey.id, quantity: 1, status: "open", pricePaidCents: null }, before);
  // A euro purchase: €20.00 for 1000 g.
  const eu = createPurchase(db, { vendor: "EU shop", orderNumber: "E1", orderedAt: before, totalCents: 2000, currency: "EUR" });
  const [d] = createSpools(db, { productId: black.id, quantity: 1, status: "open", pricePaidCents: null, purchaseId: eu.id }, before);

  db.insert(printerSyncDevices).values({ serial: P1S, name: "P1S", productName: "P1S" }).run();
  db.insert(printerSyncDevices).values({ serial: P2S, name: "Basement P2S", productName: "P2S" }).run();
  db.insert(printers).values({ name: "Workshop P2S", model: "P2S", cloudDeviceId: P2S }).run();
  return { a, b, c, d };
}

function slot(unit: number, tray: number, spoolId: number | null, type = "PLA"): PrintSnapshotSlot {
  return { unit, tray, flat: unit * 4 + tray, locationId: null, spoolId, trayUuid: null, filamentId: null, type, color: "FFFFFFFF", mapped: true };
}

function job(values: Partial<typeof printerSyncPrintJobs.$inferInsert> & { serial: string; startedAt: number }) {
  return t.db.insert(printerSyncPrintJobs).values({ status: "awaiting_task", ...values }).returning().get();
}

function book(jobId: number, mapping: [number, number, string][], status = 2) {
  return bookPrintJob(
    t.db,
    jobId,
    { id: String(9000 + jobId), status, weightG: null, title: null, amsDetailMapping: mapping.map(([ams, weightG, filamentType]) => ({ ams, weightG, filamentId: null, filamentType })) },
    T0 + 100 * H,
  );
}

function seedPrints() {
  const s = setup();
  // 1. Finished on the P1S: 100 g of the white (Bambu) + 40 g of the teal (third-party PETG).
  const j1 = job({ serial: P1S, taskId: "1", subtaskName: "Rear Dry Pod AMS 2 PRO ", startedAt: T0, endedAt: T0 + 2 * H, result: "FINISH", snapshot: [slot(0, 0, s.a.id), slot(0, 1, s.b.id, "PETG")] });
  book(j1.id, [[0, 100, "PLA"], [1, 40, "PETG"]]);
  // 2. Failed at 50 % on the P2S: 30 g planned from the grey (no price) -> 15 g.
  const j2 = job({ serial: P2S, taskId: "2", subtaskName: "龙猫 摆件", startedAt: T0 + 3 * H, endedAt: T0 + 4 * H, result: "FAILED", lastPercent: 50, snapshot: [slot(0, 0, s.c.id)] });
  book(j2.id, [[0, 30, "PLA"]], 3);
  // 3. Same model again, finished, from the euro spool and the white one.
  const j3 = job({ serial: P2S, taskId: "3", subtaskName: "rear dry pod ams 2 pro", startedAt: T0 + 5 * H, endedAt: T0 + 6 * H, result: "FINISH", snapshot: [slot(0, 0, s.d.id), slot(0, 1, s.a.id)] });
  book(j3.id, [[0, 10, "PLA"], [1, 10, "PLA"]]);
  // 4. Slot 2 had no spool: unbooked (no spool), slot 1 booked.
  const j4 = job({ serial: P1S, taskId: "4", subtaskName: "Cable clip", startedAt: T0 + 7 * H, endedAt: T0 + 8 * H, result: "FINISH", snapshot: [slot(0, 0, s.a.id), slot(0, 1, null)] });
  book(j4.id, [[0, 5, "PLA"], [1, 7, "PLA"]]);
  // 5. A weigh-in after the start wins: the share is skipped but the grams were still used (and cost).
  const j5 = job({ serial: P1S, taskId: "5", subtaskName: "Hook", startedAt: T0 + 9 * H, endedAt: T0 + 10 * H, result: "FINISH", snapshot: [slot(0, 1, s.b.id, "PETG")] });
  recordWeighIn(t.db, { spoolId: s.b.id, grossG: 900, emptySpoolG: 200 }, new Date(T0 + 9.5 * H));
  book(j5.id, [[1, 20, "PETG"]]);
  // 6. Printing now on the P2S from the white spool.
  const j6 = job({ serial: P2S, taskId: "6", subtaskName: "Bracket", startedAt: T0 + 11 * H, status: "running", snapshot: [{ ...slot(0, 1, s.a.id), activeFrom: T0 + 11 * H }] });
  return { ...s, j1, j2, j3, j4, j5, j6 };
}

describe("listPrints", () => {
  it("lists newest first with grams, cost and chips", () => {
    const s = seedPrints();
    const list = listPrints(t.db);
    expect(list.items.map((i) => i.id)).toEqual([s.j6.id, s.j5.id, s.j4.id, s.j3.id, s.j2.id, s.j1.id]);
    expect(list.total).toBe(6);
    expect(list.counts).toEqual({ printing: 1, finished: 4, failed: 1, unknown: 0 });

    const p1 = list.items.find((i) => i.id === s.j1.id)!;
    expect(p1).toMatchObject({ printerName: "P1S", name: "Rear Dry Pod AMS 2 PRO", outcome: "finished", gramsTotal: 140, costState: "full", durationMs: 2 * H });
    // 100 g x 3 c/g + 40 g x 1.5 c/g.
    expect(p1.cost).toEqual([{ currency: "USD", cents: 360 }]);
    expect(p1.lines.map((l) => [l.spool?.code, l.grams, l.status])).toEqual([
      [s.a.code, 100, "booked"],
      [s.b.code, 40, "booked"],
    ]);

    // Linked printer name wins over the Bambu name.
    const p2 = list.items.find((i) => i.id === s.j2.id)!;
    expect(p2).toMatchObject({ printerName: "Workshop P2S", outcome: "failed", gramsTotal: 15, costState: "none", cost: [] });

    // Two currencies stay apart.
    const p3 = list.items.find((i) => i.id === s.j3.id)!;
    expect(p3.cost).toEqual([
      { currency: "USD", cents: 30 },
      { currency: "EUR", cents: 20 },
    ]);

    const p4 = list.items.find((i) => i.id === s.j4.id)!;
    expect(p4).toMatchObject({ gramsTotal: 12, costState: "partial", unpricedG: 7, cost: [{ currency: "USD", cents: 15 }] });
    expect(p4.lines[1]).toMatchObject({ spool: null, status: "unbooked", uncosted: "no_spool" });

    const p5 = list.items.find((i) => i.id === s.j5.id)!;
    expect(p5.lines[0]).toMatchObject({ status: "skipped", costCents: 30 });

    const running = list.items[0];
    expect(running).toMatchObject({ outcome: "printing", hasUsage: false, gramsTotal: null, costState: "pending", durationMs: null });
    expect(running.lines.map((l) => l.spool?.code)).toEqual([s.a.code]);

    expect(list.unpricedPrints).toBe(2);
    expect(list.printers.map((p) => [p.name, p.prints])).toEqual([
      ["P1S", 3],
      ["Workshop P2S", 3],
    ]);
  });

  it("filters by printer, outcome and name (CJK too)", () => {
    const s = seedPrints();
    expect(listPrints(t.db, { printer: P2S }).items.map((i) => i.id)).toEqual([s.j6.id, s.j3.id, s.j2.id]);
    expect(listPrints(t.db, { outcome: "failed" }).items.map((i) => i.id)).toEqual([s.j2.id]);
    expect(listPrints(t.db, { outcome: "printing" }).items.map((i) => i.id)).toEqual([s.j6.id]);
    expect(listPrints(t.db, { q: "摆件" }).items.map((i) => i.id)).toEqual([s.j2.id]);
    const pod = listPrints(t.db, { q: "dry POD" });
    expect(pod.items.map((i) => i.id)).toEqual([s.j3.id, s.j1.id]);
    expect(pod.counts).toEqual({ printing: 0, finished: 2, failed: 0, unknown: 0 });
    expect(listPrints(t.db, { limit: 2 }).items).toHaveLength(2);
    expect(listPrints(t.db, { limit: 2 }).total).toBe(6);
  });
});

describe("getPrintDetail", () => {
  it("explains each line with the reason the booking stored", () => {
    const s = seedPrints();
    const failed = getPrintDetail(t.db, s.j2.id)!;
    expect(failed.lines[0]).toMatchObject({ grams: 15, factor: 0.5, status: "booked", uncosted: "no_price", slotLabel: "AMS 1 slot 1" });
    expect(failed.lines[0].reason).toContain("50% of 30 g, print failed");

    const skipped = getPrintDetail(t.db, s.j5.id)!;
    expect(skipped.lines[0].reason).toContain("was weighed, set by hand or set to the AMS value after the print started");

    const unbooked = getPrintDetail(t.db, s.j4.id)!;
    expect(unbooked.lines[1].reason).toBe("No spool was in AMS 1 slot 2 when the print started.");
    expect(unbooked.reviewReason).toContain("couldn't be booked");

    expect(getPrintDetail(t.db, 999)).toBeNull();
    expect(getPrintDetail(t.db, -1)).toBeNull();
  });
});

describe("listPrintModels", () => {
  it("groups by model name and sorts", () => {
    seedPrints();
    const { models, prints } = listPrintModels(t.db, "count");
    expect(prints).toBe(6);
    const pod = models[0];
    expect(pod).toMatchObject({ key: "rear dry pod ams 2 pro", prints: 2, finished: 2, successRate: 1, gramsTotal: 160, gramsAvg: 80 });
    expect(pod.cost).toEqual([
      { currency: "USD", cents: 390, prints: 2, avgCents: 195 },
      { currency: "EUR", cents: 20, prints: 1, avgCents: 20 },
    ]);
    expect(models.find((m) => m.key === "龙猫 摆件")).toMatchObject({ successRate: 0, unpricedPrints: 1 });
    expect(listPrintModels(t.db, "grams").models[0].key).toBe("rear dry pod ams 2 pro");
    expect(listPrintModels(t.db, "count", { printer: P1S }).prints).toBe(3);
  });
});

describe("printsForSpool and printsSummary", () => {
  it("lists a spool's prints with cost per line", () => {
    const s = seedPrints();
    const a = printsForSpool(t.db, s.a.id);
    expect(a.total).toBe(3);
    expect(a.items.map((i) => [i.jobId, i.grams, i.costCents])).toEqual([
      [s.j4.id, 5, 15],
      [s.j3.id, 10, 30],
      [s.j1.id, 100, 300],
    ]);
    expect(printsForSpool(t.db, s.c.id).items[0]).toMatchObject({ costCents: null, outcome: "failed" });
  });

  it("sums a range for the Stats page", () => {
    seedPrints();
    const all = printsSummary(t.db, { start: new Date(T0 - H), end: new Date(T0 + 100 * H) });
    expect(all).toMatchObject({ prints: 6, finished: 4, failed: 1, grams: 207, unpricedPrints: 2 });
    expect(all.cost).toEqual([
      { currency: "USD", cents: 435 },
      { currency: "EUR", cents: 20 },
    ]);
    expect(printsSummary(t.db, { start: new Date(T0 + 4 * H), end: new Date(T0 + 6 * H) }).prints).toBe(1);
  });
});
