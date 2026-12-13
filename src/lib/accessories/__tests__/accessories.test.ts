import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { accessories, accessoryInstalls } from "@/db/schema/accessories";
import { printerSyncPrintJobs } from "@/db/schema/printer-sync";
import { InventoryError } from "@/lib/inventory/errors";
import { addAmsUnit, createLocation, createPrinter } from "@/lib/inventory/locations";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { formatHours, hoursInWindows, mergeIntervals, overlapMs } from "../hours-math";
import { jobEnd, RUNNING_JOB_CAP_MS } from "../hours";
import {
  accessoryInstallHistory,
  accessoryStock,
  archiveAccessory,
  createAccessories,
  getAccessory,
  installAccessory,
  installCandidates,
  installedOnPrinters,
  removeAccessory,
  reorderAlerts,
  setPrinterStartHours,
  setStockRule,
  unarchiveAccessory,
  updateAccessory,
} from "../service";

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 1, 8);

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

function printer(name = "Garage P1S", model = "P1S", serial = "01P00A000000001") {
  return createPrinter(t.db, { name, model, serial });
}

function job(serial: string, startedAt: number, endedAt: number | null, status: "running" | "booked" = "booked") {
  t.db.insert(printerSyncPrintJobs).values({ serial, startedAt, endedAt, status }).run();
}

function hotend(extra: Record<string, unknown> = {}) {
  return createAccessories(t.db, { kind: "hotend", nozzleDiameterMm: "0.4", nozzleMaterial: "hardened_steel", fitsModels: ["P1S"], ...extra }, null, T0).created;
}

describe("hours math", () => {
  it("merges overlapping and touching intervals and clips to a window", () => {
    const merged = mergeIntervals([
      [10, 20],
      [15, 30],
      [30, 40],
      [50, 60],
      [70, 70],
    ]);
    expect(merged).toEqual([
      [10, 40],
      [50, 60],
    ]);
    expect(overlapMs(merged, 0, 100)).toBe(40);
    expect(overlapMs(merged, 35, 55)).toBe(10);
    expect(overlapMs(merged, 60, 50)).toBe(0);
    expect(hoursInWindows([[0, 2 * H]], [[0, H], [H / 2, 3 * H]])).toBe(2);
  });

  it("formats hours", () => {
    expect(formatHours(0)).toBe("0 h");
    expect(formatHours(1.25)).toBe("1.3 h");
    expect(formatHours(12)).toBe("12 h");
    expect(formatHours(1234.4)).toBe("1,234 h");
  });

  it("counts a running job up to now, capped, and an unended job that isn't running as nothing", () => {
    expect(jobEnd({ startedAt: 0, endedAt: 5, status: "booked" }, 100)).toBe(5);
    expect(jobEnd({ startedAt: 0, endedAt: null, status: "running" }, 100)).toBe(100);
    expect(jobEnd({ startedAt: 0, endedAt: null, status: "running" }, RUNNING_JOB_CAP_MS * 2)).toBe(RUNNING_JOB_CAP_MS);
    expect(jobEnd({ startedAt: 7, endedAt: null, status: "needs_review" }, 100)).toBe(7);
  });
});

describe("accessories", () => {
  it("adds several identical hotends as separate rows and a plate, with attribution", () => {
    const shelf = createLocation(t.db, { name: "Parts drawer", type: "shelf" });
    const made = createAccessories(t.db, { kind: "hotend", nozzleDiameterMm: "0.4", nozzleMaterial: "hardened_steel", quantity: "3", locationId: String(shelf.id) }, 7, T0).created;
    expect(made).toHaveLength(3);
    expect(made.every((a) => a.title === "0.4 mm hardened steel hotend" && a.locationName === "Parts drawer" && a.createdByMemberId === 7)).toBe(true);
    const plate = createAccessories(t.db, { kind: "build_plate", plateType: "textured_pei" }, null, T0).created[0];
    expect(plate.title).toBe("Textured PEI");
    expect(plate.nozzleDiameterMm).toBeNull();
  });

  it("refuses a hotend without size or material, an unknown size, and a plate without type", () => {
    expect(() => createAccessories(t.db, { kind: "hotend", nozzleMaterial: "stainless_steel" }, null)).toThrow(InventoryError);
    expect(() => createAccessories(t.db, { kind: "hotend", nozzleDiameterMm: "0.5", nozzleMaterial: "stainless_steel" }, null)).toThrow(/0.2, 0.4, 0.6 or 0.8/);
    expect(() => createAccessories(t.db, { kind: "build_plate" }, null)).toThrow(/plate type/);
  });

  it("refuses a filament slot as a stock location", () => {
    const p = printer();
    const { slots } = addAmsUnit(t.db, { printerId: p.id, kind: "ams" });
    expect(() => hotend({ locationId: slots[0].id })).toThrow(/not a filament slot/);
  });

  it("installs one hotend per printer; the one it replaces goes back to stock, nothing archived", () => {
    const p = printer();
    const drawer = createLocation(t.db, { name: "Drawer", type: "shelf" });
    const [a] = hotend();
    const [b] = hotend({ nozzleMaterial: "stainless_steel" });
    const first = installAccessory(t.db, { accessoryId: a.id, printerId: p.id }, null, T0 + 1000);
    expect(first.installed.installedPrinterName).toBe("Garage P1S");
    expect(first.replaced).toBeNull();
    const second = installAccessory(t.db, { accessoryId: b.id, printerId: p.id, previousLocationId: drawer.id }, 3, T0 + 2000);
    expect(second.replaced).toMatchObject({ id: a.id, installedPrinterId: null, locationName: "Drawer", archivedAt: null });
    expect(second.installed).toMatchObject({ id: b.id, installedPrinterId: p.id, locationId: null, installedAt: T0 + 2000 });
    expect(t.db.select().from(accessories).all().filter((r) => r.installedPrinterId === p.id)).toHaveLength(1);
    const history = accessoryInstallHistory(t.db, a.id, T0 + 3000);
    expect(history).toEqual([expect.objectContaining({ installedAt: T0 + 1000, removedAt: T0 + 2000, removedByMemberId: 3 })]);
    // A plate goes on next to the hotend.
    const plate = createAccessories(t.db, { kind: "build_plate", plateType: "cool_plate" }, null, T0).created[0];
    installAccessory(t.db, { accessoryId: plate.id, printerId: p.id }, null, T0 + 4000);
    const view = installedOnPrinters(t.db, T0 + 5000)[0];
    expect(view.hotend?.id).toBe(b.id);
    expect(view.plate?.id).toBe(plate.id);
  });

  it("the database refuses two hotends installed on one printer", () => {
    const p = printer();
    const [a] = hotend();
    const [b] = hotend();
    installAccessory(t.db, { accessoryId: a.id, printerId: p.id }, null, T0);
    expect(() => t.sqlite.prepare("update accessories set installed_printer_id = ? where id = ?").run(p.id, b.id)).toThrow(/UNIQUE/);
  });

  it("moves an item from one printer to another", () => {
    const p1 = printer();
    const p2 = printer("Office P1S", "P1S", "01P00A000000002");
    const [a] = hotend();
    installAccessory(t.db, { accessoryId: a.id, printerId: p1.id }, null, T0);
    installAccessory(t.db, { accessoryId: a.id, printerId: p2.id }, null, T0 + H);
    const rows = t.db.select().from(accessoryInstalls).all();
    expect(rows.map((r) => [r.printerId, r.removedAt])).toEqual([
      [p1.id, T0 + H],
      [p2.id, null],
    ]);
    expect(() => installAccessory(t.db, { accessoryId: a.id, printerId: p2.id }, null, T0 + 2 * H)).toThrow(/already on/);
  });

  it("refuses a printer the item isn't marked to fit, an archived item, and archiving an installed one", () => {
    const p2s = printer("Workshop P2S", "P2S", "22E00A000000001");
    const [a] = hotend();
    expect(() => installAccessory(t.db, { accessoryId: a.id, printerId: p2s.id }, null)).toThrow(/marked for P1S/);
    expect(installCandidates(t.db, p2s.id, "hotend")).toEqual([]);
    const [anyFit] = hotend({ fitsModels: [] });
    expect(installCandidates(t.db, p2s.id, "hotend").map((x) => x.id)).toEqual([anyFit.id]);
    archiveAccessory(t.db, anyFit.id);
    expect(() => installAccessory(t.db, { accessoryId: anyFit.id, printerId: p2s.id }, null)).toThrow(/archived/);
    unarchiveAccessory(t.db, anyFit.id);
    installAccessory(t.db, { accessoryId: anyFit.id, printerId: p2s.id }, null);
    expect(() => archiveAccessory(t.db, anyFit.id)).toThrow(/Take it off/);
    const off = removeAccessory(t.db, { accessoryId: anyFit.id }, null);
    expect(off.installedPrinterId).toBeNull();
    expect(archiveAccessory(t.db, anyFit.id).archivedAt).not.toBeNull();
  });

  it("edits fields but won't make an installed item stop fitting its printer", () => {
    const p = printer();
    const [a] = hotend();
    installAccessory(t.db, { accessoryId: a.id, printerId: p.id }, null);
    expect(updateAccessory(t.db, a.id, { label: "Spare 1", nozzleDiameterMm: 0.6 }).title).toBe("0.6 mm hardened steel hotend");
    expect(() => updateAccessory(t.db, a.id, { fitsModels: ["P2S"] })).toThrow(/has to fit/);
    expect(() => updateAccessory(t.db, a.id, { locationId: createLocation(t.db, { name: "Box", type: "shelf" }).id })).toThrow(/Take it off/);
  });
});

describe("hours ledger", () => {
  it("an accessory gathers the printer's recorded print time only while installed, plus its start hours", () => {
    const p = printer();
    const [a] = hotend({ startHours: "100" });
    job(p.serial!, T0, T0 + 2 * H); // before install: not counted
    installAccessory(t.db, { accessoryId: a.id, printerId: p.id }, null, T0 + 3 * H);
    job(p.serial!, T0 + 4 * H, T0 + 7 * H); // 3 h
    job(p.serial!, T0 + 6 * H, T0 + 8 * H); // overlaps: +1 h
    job("SOMEOTHERSERIAL", T0 + 4 * H, T0 + 9 * H); // another printer
    removeAccessory(t.db, { accessoryId: a.id }, null, T0 + 9 * H);
    job(p.serial!, T0 + 10 * H, T0 + 12 * H); // after removal
    job(p.serial!, T0 + 13 * H, null, "running"); // running, counts for the printer up to now
    const now = T0 + 14 * H;
    expect(getAccessory(t.db, a.id, now)!.hours).toBeCloseTo(104, 6);
    setPrinterStartHours(t.db, { printerId: p.id, startHours: "250" });
    const view = installedOnPrinters(t.db, now)[0];
    expect(view.startHours).toBe(250);
    expect(view.hours).toBeCloseTo(250 + 2 + 4 + 2 + 1, 6);
  });

  it("a hand-made printer without a Bambu serial has no recorded hours", () => {
    const p = createPrinter(t.db, { name: "Prusa", model: "MK4" });
    expect(installedOnPrinters(t.db)[0]).toMatchObject({ printerId: p.id, hours: 0, serial: null });
  });
});

describe("stock and reorder", () => {
  it("alerts when fewer spares than the minimum are in stock (installed ones don't count)", () => {
    const p = printer();
    const [a] = hotend();
    hotend();
    setStockRule(t.db, { kind: "hotend", nozzleDiameterMm: "0.4", nozzleMaterial: "hardened_steel", minInStock: "2" });
    expect(reorderAlerts(t.db)).toEqual([]);
    installAccessory(t.db, { accessoryId: a.id, printerId: p.id }, null);
    const low = reorderAlerts(t.db);
    expect(low).toHaveLength(1);
    expect(low[0]).toMatchObject({ specKey: "hotend:0.4:hardened_steel", minInStock: 2 });
    expect(low[0].inStock).toHaveLength(1);
    expect(low[0].installed).toHaveLength(1);
    // A rule for a spec with no items shows up too (0 in stock).
    setStockRule(t.db, { kind: "build_plate", plateType: "textured_pei", minInStock: 1 });
    expect(accessoryStock(t.db).map((g) => [g.specKey, g.inStock.length, g.low])).toEqual([
      ["hotend:0.4:hardened_steel", 1, true],
      ["build_plate:textured_pei", 0, true],
    ]);
    // 0 removes the rule.
    setStockRule(t.db, { kind: "build_plate", plateType: "textured_pei", minInStock: 0 });
    expect(accessoryStock(t.db).map((g) => g.specKey)).toEqual(["hotend:0.4:hardened_steel"]);
  });

  it("archived items are not stock", () => {
    const [a] = hotend();
    setStockRule(t.db, { kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "hardened_steel", minInStock: 1 });
    archiveAccessory(t.db, a.id);
    expect(reorderAlerts(t.db)).toHaveLength(1);
  });
});

describe("form payloads (strings, blanks, extra keys) as the screens send them", () => {
  it("adds, installs with a replacement place, sets a stock rule with blank plate fields, and removes", () => {
    const p = printer();
    const shelf = createLocation(t.db, { name: "Shelf", type: "shelf" });
    const created = createAccessories(
      t.db,
      { kind: "hotend", nozzleDiameterMm: "0.6", nozzleMaterial: "hardened_steel", plateType: "", label: "", locationId: String(shelf.id), startHours: "", notes: "", quantity: "2" },
      null,
      T0,
    ).created;
    expect(created).toHaveLength(2);
    expect(created[0]).toMatchObject({ nozzleDiameterMm: 0.6, plateType: null, label: null, startHours: 0, locationId: shelf.id });

    installAccessory(t.db, { accessoryId: String(created[0].id), printerId: String(p.id), previousLocationId: "" }, null, T0);
    const r = installAccessory(t.db, { accessoryId: String(created[1].id), printerId: String(p.id), previousLocationId: String(shelf.id) }, null, T0 + H);
    expect(r.replaced).toMatchObject({ id: created[0].id, locationId: shelf.id, installedPrinterId: null });

    expect(setStockRule(t.db, { kind: "hotend", nozzleDiameterMm: "0.6", nozzleMaterial: "hardened_steel", plateType: "", minInStock: "3" })).toMatchObject({ minInStock: 3 });
    expect(setStockRule(t.db, { kind: "build_plate", nozzleDiameterMm: "", nozzleMaterial: "", plateType: "smooth_pei", minInStock: "" })).toMatchObject({ minInStock: null });
    expect(reorderAlerts(t.db, T0 + H).map((g) => g.specKey)).toEqual(["hotend:0.6:hardened_steel"]);

    const off = removeAccessory(t.db, { accessoryId: String(created[1].id) }, null, T0 + 2 * H);
    expect(off).toMatchObject({ installedPrinterId: null, locationId: null });
    expect(setPrinterStartHours(t.db, { printerId: String(p.id), startHours: "120.5" })).toBe(120.5);
  });
});
