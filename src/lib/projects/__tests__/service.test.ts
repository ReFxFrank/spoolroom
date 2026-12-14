import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { printerSyncDevices, printerSyncPrintJobs, printerSyncPrintUsage, type PrintSnapshotSlot } from "@/db/schema/printer-sync";
import { projectPrints, projects } from "@/db/schema/projects";
import { spools, usageEvents } from "@/db/schema/inventory";
import { createBrand } from "@/lib/inventory/brands";
import { exportBackup } from "@/lib/inventory/backup";
import { createProduct } from "@/lib/inventory/products";
import { createPurchase } from "@/lib/inventory/purchases";
import { createSpools } from "@/lib/inventory/spools";
import { bookPrintJob } from "@/lib/printer-sync/usage";
import { listPrints } from "@/lib/prints/service";
import {
  createProject,
  deleteProject,
  getProject,
  listProjectOptions,
  listProjects,
  projectOfPrint,
  setPrintsProject,
  setProjectStatus,
  updateProject,
} from "../service";

const P1S = "01P00A000000001";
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
  return t.db.insert(printerSyncPrintJobs).values({ serial: P1S, status: "awaiting_task", ...values }).returning().get();
}

function book(jobId: number, mapping: [number, number, string][], status = 2) {
  return bookPrintJob(
    t.db,
    jobId,
    { id: String(9000 + jobId), status, weightG: null, title: null, amsDetailMapping: mapping.map(([ams, weightG, filamentType]) => ({ ams, weightG, filamentId: null, filamentType })) },
    T0 + 100 * H,
  );
}

function seed() {
  const { db } = t;
  const bambu = createBrand(db, { name: "Bambu Lab" });
  const third = createBrand(db, { name: "Sunlu" });
  const white = createProduct(db, { brandId: bambu.id, line: "PLA Basic", material: "PLA", colorName: "Jade White", storeHex: "#FFFFFF", netWeightG: 1000 });
  const teal = createProduct(db, { brandId: third.id, material: "PETG", colorName: "Teal", storeHex: "#11AA99", netWeightG: 1000 });
  const grey = createProduct(db, { brandId: third.id, material: "PLA", colorName: "Grey", storeHex: "#808080", netWeightG: 1000 });
  const black = createProduct(db, { brandId: third.id, material: "PLA", colorName: "Black", storeHex: "#000000", netWeightG: 1000 });
  const before = new Date(T0 - 30 * 24 * H);
  // $45.00 order split by price: the white spool's share is $30.00 for 1000 g (3 cents a gram).
  const order = createPurchase(db, { vendor: "Bambu Store", orderNumber: "A1", orderedAt: before, totalCents: 4500 });
  const [a] = createSpools(db, { productId: white.id, quantity: 1, status: "open", pricePaidCents: 2000, purchaseId: order.id }, before);
  createSpools(db, { productId: white.id, quantity: 1, status: "sealed", pricePaidCents: 1000, purchaseId: order.id }, before);
  // Third-party, no purchase, $15.00 for 1000 g (1.5 cents a gram).
  const [b] = createSpools(db, { productId: teal.id, quantity: 1, status: "open", pricePaidCents: 1500 }, before);
  // Third-party, no price at all.
  const [c] = createSpools(db, { productId: grey.id, quantity: 1, status: "open", pricePaidCents: null }, before);
  // €20.00 for 1000 g.
  const eu = createPurchase(db, { vendor: "EU shop", orderNumber: "E1", orderedAt: before, totalCents: 2000, currency: "EUR" });
  const [d] = createSpools(db, { productId: black.id, quantity: 1, status: "open", pricePaidCents: null, purchaseId: eu.id }, before);
  db.insert(printerSyncDevices).values({ serial: P1S, name: "P1S", productName: "P1S" }).run();

  // 1. Finished, 2 h: 100 g white ($3.00) + 40 g teal ($0.60).
  const j1 = job({ taskId: "1", subtaskName: "Shelf bracket", startedAt: T0, endedAt: T0 + 2 * H, result: "FINISH", snapshot: [slot(0, 0, a.id), slot(0, 1, b.id, "PETG")] });
  book(j1.id, [[0, 100, "PLA"], [1, 40, "PETG"]]);
  // 2. Failed at 50 %, 1 h: 30 g planned from the grey (no price) -> 15 g.
  const j2 = job({ taskId: "2", subtaskName: "Shelf bracket", startedAt: T0 + 3 * H, endedAt: T0 + 4 * H, result: "FAILED", lastPercent: 50, snapshot: [slot(0, 0, c.id)] });
  book(j2.id, [[0, 30, "PLA"]], 3);
  // 3. Finished, 1 h, euro spool 10 g (€0.20) + white 10 g ($0.30).
  const j3 = job({ taskId: "3", subtaskName: "Shelf end cap", startedAt: T0 + 5 * H, endedAt: T0 + 6 * H, result: "FINISH", snapshot: [slot(0, 0, d.id), slot(0, 1, a.id)] });
  book(j3.id, [[0, 10, "PLA"], [1, 10, "PLA"]]);
  // 4. Finished, 1 h: slot 2 had no spool (7 g, no spool), slot 1 white 5 g ($0.15).
  const j4 = job({ taskId: "4", subtaskName: "Cable clip", startedAt: T0 + 7 * H, endedAt: T0 + 8 * H, result: "FINISH", snapshot: [slot(0, 0, a.id), slot(0, 1, null)] });
  book(j4.id, [[0, 5, "PLA"], [1, 7, "PLA"]]);
  // 5. Printing now.
  const j5 = job({ taskId: "5", subtaskName: "Shelf peg", startedAt: T0 + 9 * H, status: "running", snapshot: [{ ...slot(0, 1, a.id), activeFrom: T0 + 9 * H }] });
  // 6. Not in any project.
  const j6 = job({ taskId: "6", subtaskName: "Benchy", startedAt: T0 + 10 * H, endedAt: T0 + 11 * H, result: "FINISH", snapshot: [slot(0, 0, a.id)] });
  book(j6.id, [[0, 12, "PLA"]]);
  return { a, b, c, d, white, teal, grey, black, j1, j2, j3, j4, j5, j6 };
}

describe("projects: totals", () => {
  it("adds up prints, success rate, grams, cost per currency, unpriced prints, time and colors", () => {
    const s = seed();
    const p = createProject(t.db, { name: "Garage shelves", note: "Left wall" }, null, T0);
    expect(setPrintsProject(t.db, [s.j1.id, s.j2.id, s.j3.id, s.j4.id, s.j5.id], p.id, null, T0)).toBe(5);

    const got = getProject(t.db, p.id)!;
    expect(got).toMatchObject({ name: "Garage shelves", note: "Left wall", status: "active" });
    const tot = got.totals;
    expect(tot).toMatchObject({ prints: 5, finished: 3, failed: 1, printing: 1, unknown: 0, printsWithGrams: 4 });
    // finished / (finished + failed): the running print is left out.
    expect(tot.successRate).toBeCloseTo(3 / 4);
    expect(tot.gramsTotal).toBe(140 + 15 + 20 + 12);
    // $3.00 + $0.60 + $0.30 + $0.15 = $4.05, €0.20 apart; app currency first.
    expect(tot.cost).toEqual([
      { currency: "USD", cents: 405 },
      { currency: "EUR", cents: 20 },
    ]);
    // The failed one (grey, no price) and the cable clip (a line with no spool).
    expect(tot.unpricedPrints).toBe(2);
    // 2 h + 1 h + 1 h + 1 h, the running print not counted.
    expect(tot.timeMs).toBe(5 * H);
    expect(tot.colors.map((c) => [c.colorName, c.grams])).toEqual([
      ["Jade White", 115],
      ["Teal", 40],
      ["Grey", 15],
      ["Black", 10],
    ]);
    expect(tot.unassignedG).toBe(7);
    expect(tot.lastPrintAt).toBe(T0 + 9 * H);
  });

  it("rounds fractional cents once per currency, not per print", () => {
    const s = seed();
    const p = createProject(t.db, { name: "Tiny parts" }, null, T0);
    // Three prints of 0.1 g white each = 3 x 0.3 cents = 0.9 cents -> 1 cent.
    const tiny = [0, 1, 2].map((i) => {
      const j = job({ taskId: `t${i}`, subtaskName: "Tiny", startedAt: T0 + (20 + i) * H, endedAt: T0 + (20 + i) * H + 60_000, result: "FINISH", snapshot: [slot(0, 0, s.a.id)] });
      book(j.id, [[0, 0.1, "PLA"]]);
      return j.id;
    });
    setPrintsProject(t.db, tiny, p.id, null, T0);
    expect(getProject(t.db, p.id)!.totals.cost).toEqual([{ currency: "USD", cents: 1 }]);
  });

  it("an empty project has no figures", () => {
    const p = createProject(t.db, { name: "Empty" }, null, T0);
    expect(getProject(t.db, p.id)!.totals).toMatchObject({ prints: 0, successRate: null, gramsTotal: 0, cost: [], unpricedPrints: 0, timeMs: 0, colors: [], lastPrintAt: null });
  });
});

describe("projects: grouping", () => {
  it("puts a print in one project at a time and moves it on reassignment", () => {
    const s = seed();
    const shelves = createProject(t.db, { name: "Garage shelves" }, null, T0);
    const desk = createProject(t.db, { name: "Desk" }, 4, T0 + 1);
    setPrintsProject(t.db, [s.j1.id, s.j2.id], shelves.id, null, T0 + 2);
    expect(setPrintsProject(t.db, [s.j2.id, s.j3.id], desk.id, 4, T0 + 3)).toBe(2);
    expect(projectOfPrint(t.db, s.j1.id)).toMatchObject({ id: shelves.id, name: "Garage shelves" });
    expect(projectOfPrint(t.db, s.j2.id)).toMatchObject({ id: desk.id });
    expect(projectOfPrint(t.db, s.j6.id)).toBeNull();
    // Already there: nothing changes.
    expect(setPrintsProject(t.db, [s.j3.id], desk.id, null, T0 + 4)).toBe(0);
    expect(t.db.select().from(projectPrints).all()).toHaveLength(3);
    expect(t.db.select().from(projectPrints).all().find((r) => r.printJobId === s.j2.id)).toMatchObject({ addedByMemberId: 4 });
    // Out of its project.
    expect(setPrintsProject(t.db, [s.j1.id, s.j6.id], null, null, T0 + 5)).toBe(1);
    expect(projectOfPrint(t.db, s.j1.id)).toBeNull();
  });

  it("refuses unknown prints and projects, saving nothing", () => {
    const s = seed();
    const p = createProject(t.db, { name: "Garage shelves" }, null, T0);
    expect(() => setPrintsProject(t.db, [s.j1.id, 99_999], p.id, null)).toThrow(/doesn't exist/);
    expect(() => setPrintsProject(t.db, [s.j1.id], 12345, null)).toThrow(/doesn't exist/);
    expect(() => setPrintsProject(t.db, [], p.id, null)).toThrow(/at least one/);
    expect(t.db.select().from(projectPrints).all()).toEqual([]);
  });

  it("the Prints list filters by project", () => {
    const s = seed();
    const p = createProject(t.db, { name: "Garage shelves" }, null, T0);
    setPrintsProject(t.db, [s.j1.id, s.j5.id], p.id, null);
    const list = listPrints(t.db, { project: p.id });
    expect(list.items.map((i) => i.id)).toEqual([s.j5.id, s.j1.id]);
    expect(list.total).toBe(2);
    expect(list.counts).toMatchObject({ printing: 1, finished: 1, failed: 0 });
    expect(listPrints(t.db).total).toBe(6);
  });

  it("deleting a project keeps every print, booking and spool", () => {
    const s = seed();
    const p = createProject(t.db, { name: "Garage shelves" }, null, T0);
    setPrintsProject(t.db, [s.j1.id, s.j2.id, s.j3.id], p.id, null);
    const before = {
      jobs: t.db.select().from(printerSyncPrintJobs).all(),
      usage: t.db.select().from(printerSyncPrintUsage).all(),
      spools: t.db.select().from(spools).all(),
      events: t.db.select().from(usageEvents).all(),
    };
    deleteProject(t.db, p.id);
    expect(t.db.select().from(projects).all()).toEqual([]);
    expect(t.db.select().from(projectPrints).all()).toEqual([]);
    expect({
      jobs: t.db.select().from(printerSyncPrintJobs).all(),
      usage: t.db.select().from(printerSyncPrintUsage).all(),
      spools: t.db.select().from(spools).all(),
      events: t.db.select().from(usageEvents).all(),
    }).toEqual(before);
    expect(() => deleteProject(t.db, p.id)).toThrow(/doesn't exist/);
  });
});

describe("projects: names, status, list order", () => {
  it("cleans names, refuses blanks and duplicates (case and width folded), keeps notes optional", () => {
    const p = createProject(t.db, { name: "  Garage   shelves ", note: "  " }, null, T0);
    expect(p).toMatchObject({ name: "Garage shelves", note: null, status: "active", doneAt: null });
    expect(() => createProject(t.db, { name: "   " }, null)).toThrow(/name/);
    expect(() => createProject(t.db, { name: "GARAGE SHELVES" }, null)).toThrow(/already a project/);
    expect(() => createProject(t.db, { name: "ＧＡＲＡＧＥ shelves" }, null)).toThrow(/already a project/);
    expect(() => createProject(t.db, { name: "x".repeat(81) }, null)).toThrow(/under 81/);
    const other = createProject(t.db, { name: "Desk" }, null, T0);
    expect(() => updateProject(t.db, other.id, { name: "garage shelves" })).toThrow(/already a project/);
    // Renaming itself (case change) is fine.
    expect(updateProject(t.db, p.id, { name: "Garage Shelves", note: "Left wall" }, T0 + 1)).toMatchObject({ name: "Garage Shelves", note: "Left wall" });
  });

  it("lists active projects first, done ones after, and pickers follow", () => {
    const s = seed();
    const old = createProject(t.db, { name: "Old" }, null, T0 - 10 * H);
    const recent = createProject(t.db, { name: "Recent" }, null, T0 - 5 * H);
    const finished = createProject(t.db, { name: "Finished thing" }, null, T0 - 20 * H);
    setPrintsProject(t.db, [s.j4.id], old.id, null);
    setProjectStatus(t.db, finished.id, "done", T0 + 50 * H);
    expect(getProject(t.db, finished.id)).toMatchObject({ status: "done", doneAt: T0 + 50 * H });
    const { projects: list } = listProjects(t.db);
    // Old has a print at T0 + 7 h, newer than Recent's creation.
    expect(list.map((p) => p.name)).toEqual(["Old", "Recent", "Finished thing"]);
    expect(list[0]!.totals.prints).toBe(1);
    expect(listProjectOptions(t.db).map((o) => o.name)).toEqual(["Recent", "Old", "Finished thing"]);
    setProjectStatus(t.db, finished.id, "active", T0 + 60 * H);
    expect(getProject(t.db, finished.id)).toMatchObject({ status: "active", doneAt: null });
    expect(recent.createdByMemberId).toBeNull();
  });

  it("is not in the JSON backup", () => {
    const s = seed();
    const p = createProject(t.db, { name: "Garage shelves" }, null, T0);
    setPrintsProject(t.db, [s.j1.id], p.id, null);
    const json = JSON.stringify(exportBackup(t.db));
    expect(json).not.toContain("Garage shelves");
    expect(json).not.toContain("project_prints");
  });
});
