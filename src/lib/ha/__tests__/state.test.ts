// The Home Assistant feed (src/lib/ha/state.ts) on a real migrated database, validated against the
// strict zod mirror of docs/home-assistant.md: an empty database, the seeded Bambu printers (sync
// connected, a live picture, a print at 42 %, an unclaimed tray, upkeep and accessory stock), a
// household with no Bambu account and only third-party spools (a printer set up by hand, a staple
// with a runs-out forecast, an any-brand rule), the last ended print, and the same numbers as the TV.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { nameTranslations } from "@/db/schema";
import { printerSyncPrintJobs, printerSyncPrintUsage } from "@/db/schema/printer-sync";
import { createBrand } from "@/lib/inventory/brands";
import { addAmsUnit, createPrinter, findSlotLocation } from "@/lib/inventory/locations";
import { createProduct, setStaple } from "@/lib/inventory/products";
import { createStapleGroup } from "@/lib/inventory/staple-groups";
import { createSpools, moveSpool, setRemainingManually } from "@/lib/inventory/spools";
import { resetPrinterSyncDomainForTests } from "@/lib/printer-sync/domain";
import { resetSyncRuntime, setSyncPhase } from "@/lib/printer-sync/status";
import { buildDashboard } from "@/lib/tv/dashboard";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { SEED_DUE_SOON_JOB, SEED_OVERDUE_JOB, SEED_P1S_SERIAL, SEED_P2S_SERIAL, SEED_SYNC_ENV, seedRunoutPlan, seedTvDashboard, type DashboardSeed } from "../../../../test/tv/dashboard-seed";
import { buildHaState, haSlug, type HaState } from "../state";
import { haStateSchema } from "../state-schema";

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
const NO_SYNC = { SPOOLROOM_PRINTER_SYNC: "0" };

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
  resetSyncRuntime();
  resetPrinterSyncDomainForTests();
});
afterEach(() => {
  resetPrinterSyncDomainForTests();
  resetSyncRuntime();
  t.close();
});

function state(env: Record<string, string | undefined> = SEED_SYNC_ENV, now = NOW): HaState {
  const s = buildHaState(t.db, now, { env });
  // Strict: an extra, missing or misspelled field fails, as do counts that disagree with the lists.
  expect(haStateSchema.parse(s)).toEqual(s);
  // What Home Assistant receives: plain JSON.
  expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  return s;
}

describe("haSlug", () => {
  it("lower case, anything else becomes _, letters of any script kept", () => {
    expect(haSlug("Workshop P2S")).toBe("workshop_p2s");
    expect(haSlug("  Garage / P1S #2 ")).toBe("garage_p1s_2");
    expect(haSlug("Ünter Drücker")).toBe("ünter_drücker");
    expect(haSlug("厨房")).toBe("厨房");
    expect(haSlug("!!!")).toBe("printer");
  });
});

describe("an empty database", () => {
  it("answers the contract with zeros, no printers and no last print", () => {
    const s = state(NO_SYNC);
    expect(s).toEqual({
      app: "spoolroom",
      apiVersion: 1,
      generatedAt: new Date(NOW).toISOString(),
      summary: {
        spoolsOnHand: 0,
        spoolsSealed: 0,
        spoolsOpen: 0,
        spoolsLoaded: 0,
        spoolsOrdered: 0,
        gramsOnHand: 0,
        lowStockCount: 0,
        accessoryLowStockCount: 0,
        maintenanceDueCount: 0,
        maintenanceOverdueCount: 0,
        printsRunning: 0,
        printerCount: 0,
        printersOnline: 0,
        runoutWarningCount: 0,
        soonestRunOut: null,
      },
      printers: [],
      lowStock: [],
      staples: [],
      accessoryLowStock: [],
      maintenance: [],
      lastPrint: null,
      alerts: [],
    });
  });
});

describe("seeded Bambu printers, sync connected, a live picture", () => {
  let seed: DashboardSeed;
  beforeEach(() => {
    seed = seedTvDashboard(t.db, { now: NOW, live: true, withP2S: true, upkeep: true });
    setSyncPhase("connected");
  });

  it("the printing P1S: online, 42 %, time left, finishes at, layers, flat slots with the active one", () => {
    const s = state();
    const p1s = s.printers.find((p) => p.name === "Garage P1S")!;
    expect(p1s).toMatchObject({
      slug: "garage_p1s",
      model: "Bambu Lab P1S",
      source: "bambu",
      online: true,
      state: "printing",
      printing: true,
      jobName: "Cable clip",
      jobNameEnglish: null,
      progressPct: 42,
      remainingMin: 74,
      finishesAt: new Date(NOW + 74 * 60_000).toISOString(),
      layer: 50,
      totalLayers: 120,
    });
    expect(p1s.id).toMatch(/^prn_[0-9a-f]{10}$/);
    expect(p1s.amsUnits).toEqual([expect.objectContaining({ label: "AMS A", model: "ams", tempC: 24.1 })]);
    expect(p1s.slots.map((x) => [x.unit, x.label, x.state, x.active, x.inSpoolroom])).toEqual([
      ["AMS A", "A1", "spool", true, true],
      ["AMS A", "A2", "unknown", false, false],
      ["AMS A", "A3", "empty", false, false],
      ["AMS A", "A4", "spool", false, true],
      ["External", "Ext", "empty", false, false],
    ]);
    expect(p1s.slots[0]).toEqual({
      unit: "AMS A",
      label: "A1",
      state: "spool",
      active: true,
      inSpoolroom: true,
      spoolCode: seed.bambuSpoolCode,
      brand: "Bambu Lab",
      material: "PLA",
      type: "PLA",
      colorName: "Test Jade White",
      hex: "#F5F5F0",
      remainingG: 812,
      remainingPct: 81,
      remainingSource: "weighed",
    });
    // The third-party spool without a hex: null, never invented.
    expect(p1s.slots[3]).toMatchObject({ spoolCode: seed.thirdPartySpoolCode, brand: "Sunlu Test", colorName: "Mystery Green", hex: null });
  });

  it("the finished P2S: not printing, no finish time; serials never appear", () => {
    const s = state();
    const p2s = s.printers.find((p) => p.name === "Workshop P2S")!;
    expect(p2s).toMatchObject({ slug: "workshop_p2s", state: "finished", printing: false, progressPct: 100, remainingMin: null, finishesAt: null });
    expect(p2s.slots.some((x) => x.spoolCode === seed.multiColorSpoolCode)).toBe(true);
    const json = JSON.stringify(s);
    expect(json).not.toContain(SEED_P1S_SERIAL);
    expect(json).not.toContain(SEED_P2S_SERIAL);
    expect(json).not.toContain("owner@example.com");
  });

  it("summary, low stock, accessories and maintenance agree with the TV dashboard", () => {
    const s = state();
    const tv = buildDashboard(t.db, NOW, { env: SEED_SYNC_ENV });
    expect(s.printers.map((p) => [p.name, p.online, p.state])).toEqual(tv.printers.map((p) => [p.name, p.online, p.state]));
    expect(s.lowStock.map((l) => l.name)).toEqual(tv.lowStock.map((l) => l.productName));
    expect(s.lowStock.find((l) => l.name === seed.lowStockProduct)).toMatchObject({
      kind: "product",
      brand: "Bambu Lab",
      type: "PLA Matte",
      colorName: "Test Charcoal",
      hex: "#000000",
      sealed: 0,
      spoolsLeft: 1,
      gramsLeft: 72,
      onOrder: 0,
      reasons: ["sealed"],
      daysLeft: null,
      daysLeftText: null,
    });
    expect(s.accessoryLowStock).toEqual(tv.accessoryLowStock);
    expect(s.maintenance.map((m) => [m.title, m.state])).toEqual([
      [SEED_OVERDUE_JOB, "overdue"],
      [SEED_DUE_SOON_JOB, "due_soon"],
    ]);
    expect(s.summary).toMatchObject({
      lowStockCount: tv.lowStock.length,
      accessoryLowStockCount: tv.accessoryLowStock.length,
      maintenanceDueCount: 2,
      maintenanceOverdueCount: 1,
      printsRunning: 1,
      printerCount: 2,
      printersOnline: 2,
      spoolsOnHand: 4,
    });
    expect(s.alerts).toEqual(tv.alerts);
  });

  it("run-out warning: none without a plan, the Printers card's warning once the plan says the spool falls short", () => {
    let s = state();
    expect(s.printers.every((p) => p.runout === null)).toBe(true);
    expect(s.summary.runoutWarningCount).toBe(0);
    seedRunoutPlan(t.db, 100); // fits
    s = state();
    expect(s.printers.every((p) => p.runout === null)).toBe(true);
    seedRunoutPlan(t.db, 2000);
    s = state();
    const p1s = s.printers.find((p) => p.name === "Garage P1S")!;
    expect(p1s.runout).toEqual({ spoolCode: seed.bambuSpoolCode, slotLabel: expect.any(String), atPercent: expect.any(Number), text: expect.stringMatching(new RegExp(`^${seed.bambuSpoolCode} may run out (around \\d+ %|near the end)$`)) });
    expect(s.printers.filter((p) => p !== p1s).every((p) => p.runout === null)).toBe(true);
    expect(s.summary.runoutWarningCount).toBe(1);
  });

  it("sync not connected: printers read offline, nothing running, the TV's alert", () => {
    setSyncPhase("waiting");
    const s = state();
    expect(s.printers.every((p) => p.online === false && p.state === "offline" && !p.printing && p.finishesAt === null)).toBe(true);
    expect(s.summary).toMatchObject({ printsRunning: 0, printersOnline: 0 });
    expect(s.alerts).toEqual([{ kind: "warning", message: expect.stringMatching(/^Lost the connection to Bambu Cloud/) }]);
  });

  it("the English title of a print name in another language, none for an English one", () => {
    t.db.insert(nameTranslations).values({ source: "Cable clip", english: "Cable clip", model: "claude-haiku-5-5", createdAt: NOW, updatedAt: NOW }).run();
    expect(state().printers[0].jobNameEnglish).toBeNull();
    t.db.update(nameTranslations).set({ english: "Cord Holder" }).run();
    expect(state().printers[0].jobNameEnglish).toBe("Cord Holder");
  });
});

describe("no Bambu account, only third-party filament, a printer set up by hand", () => {
  beforeEach(() => {
    const brand = createBrand(t.db, { name: "Polymaker Test" });
    const teal = createProduct(t.db, { brandId: brand.id, material: "PETG", colorName: "Teal", netWeightG: 1000 });
    const grey = createProduct(t.db, { brandId: brand.id, material: "PLA", colorName: "Grey", storeHex: "#808080", netWeightG: 1000 });
    // Teal: 800 g used over 30 days (26.7 g a day), 200 g left -> about 7 days.
    const [tealSpool] = createSpools(t.db, { productId: teal.id, status: "open" }, new Date(NOW - 40 * DAY));
    setRemainingManually(t.db, { spoolId: tealSpool.id, remainingG: 700 }, new Date(NOW - 30 * DAY));
    setRemainingManually(t.db, { spoolId: tealSpool.id, remainingG: 200 }, new Date(NOW - 2 * DAY));
    setStaple(t.db, teal.id, true, { minSealed: 0, minDays: 14 });
    createSpools(t.db, { productId: grey.id, status: "sealed", quantity: 2 }, new Date(NOW - DAY));
    createSpools(t.db, { productId: grey.id, status: "ordered" }, new Date(NOW - DAY));
    createStapleGroup(t.db, { productId: grey.id }, { minSealed: 3, minGrams: null, minDays: null });
    // A printer set up by hand with one AMS: the teal spool in slot 2.
    const printer = createPrinter(t.db, { name: "Workshop", model: "Voron 2.4" });
    addAmsUnit(t.db, { printerId: printer.id, kind: "ams" });
    moveSpool(t.db, tealSpool.id, findSlotLocation(t.db, printer.id, 0, 1)!.id, new Date(NOW - DAY));
  });

  it("the hand-made printer: online and state null, its slots from the spools put there", () => {
    const s = state(NO_SYNC);
    expect(s.printers).toHaveLength(1);
    const p = s.printers[0];
    expect(p).toMatchObject({ name: "Workshop", slug: "workshop", model: "Voron 2.4", source: "manual", online: null, state: null, printing: false, jobName: null });
    expect(p.amsUnits).toEqual([{ label: "AMS 1", model: "ams", humidityPct: null, tempC: null }]);
    expect(p.slots.map((x) => [x.label, x.state, x.spoolCode !== null])).toEqual([
      ["A1", "empty", false],
      ["A2", "spool", true],
      ["A3", "empty", false],
      ["A4", "empty", false],
    ]);
    expect(p.slots[1]).toMatchObject({ brand: "Polymaker Test", material: "PETG", type: "PETG", colorName: "Teal", hex: null, remainingG: 200, remainingSource: "estimate" });
    expect(s.summary).toMatchObject({ printerCount: 1, printersOnline: 0, printsRunning: 0 });
    expect(s.alerts).toEqual([]);
  });

  it("the runs-out forecast: days left, the wording, and the days rule as a low-stock reason", () => {
    const s = state(NO_SYNC);
    const teal = s.staples.find((x) => x.name === "Polymaker Test PETG Teal")!;
    expect(teal).toMatchObject({ kind: "product", low: true, gramsLeft: 200, gramsPerDay: 26.7, daysLeftText: "about 7 days left", minDays: 14 });
    expect(teal.daysLeft).toBeCloseTo(7.5, 1);
    expect(s.lowStock.find((x) => x.name === "Polymaker Test PETG Teal")).toMatchObject({ reasons: ["days"], daysLeftText: "about 7 days left" });
    expect(s.summary.soonestRunOut).toEqual({ name: "Polymaker Test PETG Teal", daysLeft: teal.daysLeft, daysLeftText: "about 7 days left" });
  });

  it("the any-brand rule: no brand, the sealed reason, spools on order apart, no history yet", () => {
    const s = state(NO_SYNC);
    const group = s.lowStock.find((x) => x.kind === "any_brand")!;
    expect(group).toMatchObject({ name: "PLA Grey · any brand", brand: null, type: "PLA", colorName: "Grey", hex: "#808080", sealed: 2, spoolsLeft: 2, gramsLeft: 2000, onOrder: 1, reasons: ["sealed"], daysLeft: null });
    expect(s.staples.find((x) => x.kind === "any_brand")).toMatchObject({ gramsPerDay: null, daysLeft: null, daysLeftText: "not enough history yet" });
    expect(s.summary).toMatchObject({ spoolsOnHand: 3, spoolsSealed: 2, spoolsOpen: 0, spoolsLoaded: 1, spoolsOrdered: 1, gramsOnHand: 2200, lowStockCount: 2 });
  });
});

describe("lastPrint", () => {
  beforeEach(() => {
    seedTvDashboard(t.db, { now: NOW, withP2S: true });
    // The seed's own finished P2S print is replaced by the prints below.
    t.db.delete(printerSyncPrintJobs).run();
  });

  function addJob(values: Partial<typeof printerSyncPrintJobs.$inferInsert>) {
    return t.db
      .insert(printerSyncPrintJobs)
      .values({ serial: SEED_P2S_SERIAL, status: "booked", startedAt: NOW - 3 * 3_600_000, createdAt: new Date(NOW), updatedAt: new Date(NOW), ...values })
      .returning()
      .get();
  }

  it("the print that ended last, with its printer, result, duration, grams and English title", () => {
    addJob({ subtaskName: "Older bracket", result: "FINISH", startedAt: NOW - 9 * 3_600_000, endedAt: NOW - 8 * 3_600_000 });
    const job = addJob({ subtaskName: "厨房手机支架", result: "FAILED", startedAt: NOW - 2 * 3_600_000, endedAt: NOW - 3_600_000 + 30 * 60_000 });
    t.db.insert(printerSyncPrintUsage).values([
      { jobId: job.id, unitIndex: 0, trayIndex: 0, grams: 12.34, factor: 0.5, status: "unbooked", createdAt: NOW },
      { jobId: job.id, unitIndex: 0, trayIndex: 1, grams: 3, factor: 0.5, status: "unbooked", createdAt: NOW },
    ]).run();
    t.db.insert(nameTranslations).values({ source: "厨房手机支架", english: "Kitchen Phone Stand", model: "claude-haiku-5-5", createdAt: NOW, updatedAt: NOW }).run();
    expect(state(NO_SYNC).lastPrint).toEqual({
      name: "厨房手机支架",
      nameEnglish: "Kitchen Phone Stand",
      printer: "Workshop P2S",
      result: "failed",
      startedAt: new Date(NOW - 2 * 3_600_000).toISOString(),
      endedAt: new Date(NOW - 3_600_000 + 30 * 60_000).toISOString(),
      durationMin: 90,
      grams: 15.3,
    });
  });

  it("a running print is never the last print", () => {
    addJob({ subtaskName: "Still going", status: "running", endedAt: null });
    const s = state(NO_SYNC);
    expect(s.lastPrint?.name ?? null).not.toBe("Still going");
  });
});
