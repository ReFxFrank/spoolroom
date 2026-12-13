import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { printerSyncPrintJobs, type PrintSnapshotSlot } from "@/db/schema/printer-sync";
import { createBrand } from "@/lib/inventory/brands";
import { addAmsUnit, createLocation, createPrinter } from "@/lib/inventory/locations";
import { createProduct } from "@/lib/inventory/products";
import { createSpools, moveSpool, setRemainingManually } from "@/lib/inventory/spools";
import { bookPrintJob } from "@/lib/printer-sync/usage";
import { listFitModels, loadFitScreen } from "../fit-service";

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
  const sunlu = createBrand(db, { name: "Sunlu" });
  const overture = createBrand(db, { name: "Overture" });
  const white = createProduct(db, { brandId: bambu.id, line: "PLA Basic", material: "PLA", colorName: "Jade White", storeHex: "#FFFFFF", netWeightG: 1000 });
  const sunluWhite = createProduct(db, { brandId: sunlu.id, material: "PLA", colorName: "Jade White", storeHex: "#F4F4F4", netWeightG: 1000 });
  const teal = createProduct(db, { brandId: overture.id, material: "PETG", colorName: "Teal", storeHex: "#11AA99", netWeightG: 1000 });
  const before = new Date(T0 - 30 * 24 * H);
  const [w] = createSpools(db, { productId: white.id, quantity: 1, status: "open" }, before);
  const [tl] = createSpools(db, { productId: teal.id, quantity: 1, status: "open" }, before);

  // A hand-made printer with an AMS: a Sunlu white and only a little teal loaded.
  const bench = createPrinter(db, { name: "Bench A1", model: "other" });
  const { slots } = addAmsUnit(db, { printerId: bench.id, kind: "ams_lite" });
  const [sw] = createSpools(db, { productId: sunluWhite.id, quantity: 1, status: "open" }, before);
  const [smallTeal] = createSpools(db, { productId: teal.id, quantity: 1, status: "open" }, before);
  setRemainingManually(db, { spoolId: smallTeal.id, remainingG: 20 }, before);
  moveSpool(db, sw.id, slots[0].id, before);
  moveSpool(db, smallTeal.id, slots[1].id, before);
  // The shelf: a sealed teal.
  const shelf = createLocation(db, { name: "Shelf A", type: "shelf" });
  const [sealedTeal] = createSpools(db, { productId: teal.id, quantity: 1, status: "sealed", locationId: shelf.id }, before);
  // A printer with no slots.
  createPrinter(db, { name: "Old Ender", model: "other" });

  // The model: an older finished print, a newer finished one (the reference), a newest failed one.
  const old = job({ subtaskName: "Fit Bracket", startedAt: T0, endedAt: T0 + H, result: "FINISH", snapshot: [slot(0, 0, w.id)] });
  book(old.id, [[0, 50, "PLA"]]);
  const ref = job({ subtaskName: "fit bracket ", startedAt: T0 + 2 * H, endedAt: T0 + 3 * H, result: "FINISH", snapshot: [slot(0, 0, w.id), slot(0, 1, tl.id, "PETG")] });
  book(ref.id, [[0, 100, "PLA"], [1, 40, "PETG"]]);
  const failed = job({ subtaskName: "Fit Bracket", startedAt: T0 + 4 * H, endedAt: T0 + 5 * H, result: "FAILED", lastPercent: 10, snapshot: [slot(0, 0, w.id)] });
  book(failed.id, [[0, 100, "PLA"]], 3);
  // A model that never finished.
  const never = job({ subtaskName: "Never Done", startedAt: T0 + 6 * H, endedAt: T0 + 7 * H, result: "FAILED", snapshot: [slot(0, 0, w.id)] });
  book(never.id, [[0, 30, "PLA"]], 3);
  return { ref, bench, sw, smallTeal, sealedTeal, tl };
}

describe("loadFitScreen", () => {
  it("checks every printer against the newest finished print", () => {
    const s = setup();
    const screen = loadFitScreen(t.db, "fit bracket", { margin: true });
    if (screen.kind !== "ok") throw new Error(screen.kind);
    expect(screen.name).toBe("Fit Bracket");
    expect(screen.prints).toBe(3);
    expect(screen.reference).toMatchObject({ jobId: s.ref.id, gramsTotal: 140 });
    expect(screen.needs.map((n) => [n.swatchName, n.grams, n.neededG])).toEqual([
      ["Jade White", 100, 105],
      ["Teal", 40, 42],
    ]);
    expect(screen.printers.map((p) => [p.printer.name, p.verdict])).toEqual([
      ["Bench A1", "no"],
      ["Old Ender", "no_slots"],
    ]);
    const bench = screen.printers[0];
    // Third-party Sunlu white stands in for the Bambu white (same type and color name).
    expect(bench.needs[0]).toMatchObject({ verdict: "fits", match: "type_color", spool: { code: s.sw.code } });
    expect(bench.needs[1]).toMatchObject({ verdict: "short", match: "product", shortByG: 22, spool: { code: s.smallTeal.code } });
    // Opened before sealed: the open teal with no location, then the sealed one on the shelf.
    expect(bench.needs[1].suggestions.map((x) => [x.spool.code, x.spool.locationLabel])).toEqual([
      [s.tl.code, null],
      [s.sealedTeal.code, "Shelf A"],
    ]);
  });

  it("uses no margin when asked", () => {
    setup();
    const screen = loadFitScreen(t.db, "fit bracket", { margin: false });
    if (screen.kind !== "ok") throw new Error(screen.kind);
    expect(screen.needs.map((n) => n.neededG)).toEqual([100, 40]);
    expect(screen.printers[0].needs[1].shortByG).toBe(20);
  });

  it("says when a model was never printed to the end, and when there is no such model", () => {
    setup();
    expect(loadFitScreen(t.db, "never done", { margin: true })).toMatchObject({ kind: "not_finished", name: "Never Done", printers: [] });
    expect(loadFitScreen(t.db, "nothing like it", { margin: true })).toEqual({ kind: "no_prints", key: "nothing like it" });
  });
});

describe("listFitModels", () => {
  it("lists named models, newest first, with a search", () => {
    setup();
    expect(listFitModels(t.db).map((m) => [m.key, m.prints, m.finished])).toEqual([
      ["never done", 1, 0],
      ["fit bracket", 3, 2],
    ]);
    expect(listFitModels(t.db, "bracket").map((m) => m.name)).toEqual(["Fit Bracket"]);
  });
});
