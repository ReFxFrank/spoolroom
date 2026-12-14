// The TV dashboard (src/lib/tv/dashboard.ts) on a real migrated database with seeded Phase 5 state,
// validated against a strict zod mirror of docs/tv-api.md: an RFID spool in a slot, a third-party
// spool without a hex, an unclaimed tray, an empty slot, a printing printer at 42 %, a Bambu account
// that needs a reconnect, sync not connected (waiting / error / connecting / idle / blocked), a
// picture that went stale, and no account at all.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nameTranslations } from "@/db/schema";
import { printerSyncAccount, printerSyncSettings } from "@/db/schema/printer-sync";
import { getSyncSettings, markAuthRejected } from "@/lib/printer-sync/store";
import { printers } from "@/db/schema/inventory";
import { createBrand } from "@/lib/inventory/brands";
import { findSlotLocation } from "@/lib/inventory/locations";
import { createProduct } from "@/lib/inventory/products";
import { createStapleGroup } from "@/lib/inventory/staple-groups";
import { createSpools } from "@/lib/inventory/spools";
import { assignSpoolToSlot } from "@/lib/printer-sync/claims";
import { getPrinterSyncDomain, resetPrinterSyncDomainForTests } from "@/lib/printer-sync/domain";
import { resetSyncRuntime, setSyncPhase, syncRuntime, type SyncPhase } from "@/lib/printer-sync/status";
import type { TransportSnapshot } from "@/lib/printer-sync/transport";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { SEED_DUE_SOON_JOB, SEED_OVERDUE_JOB, SEED_P2S_SERIAL, SEED_SYNC_ENV, seedRunoutPlan, seedTvDashboard, seedTvPicture, type DashboardSeed } from "../../../../test/tv/dashboard-seed";
import { BUSY_FRESH_MS, buildDashboard, IDLE_FRESH_MS, NO_ACCOUNT_ALERT, TV_MAINTENANCE_MAX, tvHex, tvSlotPictureKeys, type TvDashboard } from "../dashboard";
import { tvDashboardSchema, tvSlotPictureSchema, tvSlotSchema } from "../dashboard-schema";
import { reorderAlerts, setStockRule } from "@/lib/accessories/service";
import { createTask, dueSummary, listTasks, markTaskDone } from "@/lib/maintenance/service";

const NOW = 1_800_000_000_000;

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

function dashboard(env: Record<string, string | undefined> = SEED_SYNC_ENV, now = NOW): TvDashboard {
  const d = buildDashboard(t.db, now, { env });
  // Strict: an extra, missing or misspelled field fails, as does a lowercase hex, an active slot on
  // a printer that isn't printing, or an online printer reading "offline".
  expect(tvDashboardSchema.parse(d)).toEqual(d);
  return d;
}

const activeSlots = (d: TvDashboard) =>
  d.printers.flatMap((p) => [...p.amsUnits.flatMap((u) => u.slots), ...(p.externalSpool ? [p.externalSpool] : [])]).filter((s) => s.active);

describe("tvHex", () => {
  it("uppercases #RRGGBB, cuts AMS RRGGBBAA, refuses anything else", () => {
    expect(tvHex("#f5f5f0")).toBe("#F5F5F0");
    expect(tvHex("D357FEFF")).toBe("#D357FE");
    expect(tvHex("#12345")).toBeNull();
    expect(tvHex("red")).toBeNull();
    expect(tvHex(null)).toBeNull();
  });
});

describe("no Bambu account at all", () => {
  it("an empty database: no printers, no low stock, no alerts", () => {
    expect(dashboard()).toEqual({ generatedAt: NOW, refreshMs: 15000, printers: [], lowStock: [], alerts: [], maintenance: [], accessoryLowStock: [] });
  });

  it("server env with sync off and nothing connected still answers the contract shape", () => {
    expect(dashboard({ SPOOLROOM_PRINTER_SYNC: "0" })).toMatchObject({ printers: [], alerts: [] });
  });
});

describe("run-out warning", () => {
  beforeEach(() => {
    seedTvDashboard(t.db, { now: NOW, live: true });
    setSyncPhase("connected");
  });

  it("is absent without a plan or while the spool covers the print", () => {
    expect(dashboard().printers[0].runout).toBeUndefined();
    seedRunoutPlan(t.db, 100);
    expect(dashboard().printers[0].runout).toBeUndefined();
  });

  it("names the spool, its slot label and the point, the same text as the Printers card", () => {
    seedRunoutPlan(t.db, 2000);
    const p = dashboard().printers[0];
    expect(p.state).toBe("printing");
    expect(p.runout).toEqual({ spoolCode: expect.stringMatching(/^S-\d{4,}$/), slotLabel: "A1", atPercent: expect.any(Number), text: expect.stringMatching(/may run out (around \d+ %|near the end)$/) });
    expect(Object.keys(p.runout!).sort()).toEqual(["atPercent", "slotLabel", "spoolCode", "text"]);
  });

  it("the schema refuses a warning on a printer that is not printing", () => {
    seedRunoutPlan(t.db, 2000);
    const p = dashboard().printers[0];
    expect(tvDashboardSchema.safeParse({ generatedAt: NOW, refreshMs: 15000, printers: [{ ...p, state: "idle" }], lowStock: [], alerts: [] }).success).toBe(false);
    expect(tvDashboardSchema.safeParse({ generatedAt: NOW, refreshMs: 15000, printers: [{ ...p, runout: { ...p.runout!, extra: 1 } }], lowStock: [], alerts: [] }).success).toBe(false);
  });
});

describe("print names in other scripts", () => {
  beforeEach(() => {
    seedTvDashboard(t.db, { now: NOW, live: true, jobName: "厨房手机支架" });
    setSyncPhase("connected");
  });

  it("adds jobNameEnglish once the name is translated, and keeps the original in jobName", () => {
    expect(dashboard().printers[0]).toMatchObject({ jobName: "厨房手机支架" });
    expect(dashboard().printers[0].jobNameEnglish).toBeUndefined();
    t.db.insert(nameTranslations).values({ source: "厨房手机支架", english: "Kitchen Phone Stand", model: "claude-haiku-5-5", createdAt: NOW, updatedAt: NOW }).run();
    expect(dashboard().printers[0]).toMatchObject({ jobName: "厨房手机支架", jobNameEnglish: "Kitchen Phone Stand" });
  });
});

describe("with seeded printer state, sync connected and a live picture", () => {
  let seed: DashboardSeed;
  beforeEach(() => {
    seed = seedTvDashboard(t.db, { now: NOW, live: true });
    setSyncPhase("connected");
  });

  it("the printing P1S: state, job, 42 %, time left, layers, one active slot", () => {
    const d = dashboard();
    expect(d.printers).toHaveLength(1);
    const p = d.printers[0];
    expect(p).toMatchObject({
      name: "Garage P1S",
      model: "Bambu Lab P1S",
      online: true,
      state: "printing",
      jobName: "Cable clip",
      progressPct: 42,
      remainingMin: 74,
      layer: 50,
      totalLayers: 120,
    });
    expect(p.id).toMatch(/^prn_[0-9a-f]{10}$/);
    expect(JSON.stringify(d)).not.toContain("01P00A391800123");
    expect(p.amsUnits).toHaveLength(1);
    const ams = p.amsUnits[0];
    expect(ams).toMatchObject({ label: "AMS A", model: "ams", tempC: 24.1 });
    expect(ams.slots.map((s) => [s.index, s.label, s.state, s.active])).toEqual([
      [0, "A1", "spool", true],
      [1, "A2", "unknown", false],
      [2, "A3", "empty", false],
      [3, "A4", "spool", false],
    ]);
    expect(d.alerts).toEqual([]);
  });

  it("the RFID Bambu spool: code, brand, line, material, color, uppercase hex, weighed grams", () => {
    const spool = dashboard().printers[0].amsUnits[0].slots[0].spool!;
    expect(spool).toEqual({
      code: seed.bambuSpoolCode,
      brand: "Bambu Lab",
      line: "PLA Basic",
      material: "PLA",
      type: "PLA",
      colorName: "Test Jade White",
      hex: "#F5F5F0",
      remainingG: 812,
      remainingPct: 81,
      source: "weighed",
    });
  });

  it("slot type labels: PLA Matte whether the product says material \"PLA Matte\" or material \"PLA\" + line \"PLA Matte\"", () => {
    const brand = createBrand(t.db, { name: "Type Test Brand" });
    const handEntered = createProduct(t.db, { brandId: brand.id, material: "PLA Matte", colorName: "Hand Grey", netWeightG: 1000 });
    const catalog = createProduct(t.db, { brandId: brand.id, line: "PLA Matte", material: "PLA", colorName: "Catalog Grey", netWeightG: 1000 });
    const [a] = createSpools(t.db, { productId: handEntered.id, status: "open" }, new Date(NOW - 1000));
    const [b] = createSpools(t.db, { productId: catalog.id, status: "open" }, new Date(NOW - 1000));
    const printer = t.db.select().from(printers).all().find((x) => x.name === "Garage P1S")!;
    assignSpoolToSlot(t.db, { locationId: findSlotLocation(t.db, printer.id, 0, 2)!.id, spoolId: a.id }, NOW - 500);
    assignSpoolToSlot(t.db, { locationId: findSlotLocation(t.db, printer.id, 0, 3)!.id, spoolId: b.id }, NOW - 500);
    const slots = dashboard().printers[0].amsUnits[0].slots;
    expect(slots[2].spool).toMatchObject({ material: "PLA Matte", line: "", type: "PLA Matte" });
    expect(slots[3].spool).toMatchObject({ material: "PLA", line: "PLA Matte", type: "PLA Matte" });
    // The plain line keeps the material; the unclaimed tray names its type too.
    expect(slots[0].spool!.type).toBe("PLA");
    expect(slots[1].unclaimed!.type).toMatch(/^PETG/);
  });

  it("the third-party spool without a hex: null, never a guess (not even the AMS tray color)", () => {
    const spool = dashboard().printers[0].amsUnits[0].slots[3].spool!;
    expect(spool).toMatchObject({ code: seed.thirdPartySpoolCode, brand: "Sunlu Test", line: "", material: "PLA", colorName: "Mystery Green", hex: null, source: "estimate" });
    expect(spool.colors).toBeUndefined();
  });

  it("a tray the AMS read but SPOOLROOM has no spool for: unknown + unclaimed (what the AMS reports), no spool", () => {
    const a2 = dashboard().printers[0].amsUnits[0].slots[1];
    expect(a2.spool).toBeUndefined();
    expect(a2.unclaimed).toMatchObject({ material: "PETG", colorName: expect.any(String) });
    expect(a2.unclaimed!.hex === null || /^#[0-9A-F]{6}$/.test(a2.unclaimed!.hex)).toBe(true);
    // An empty tray carries neither.
    const a3 = dashboard().printers[0].amsUnits[0].slots[2];
    expect(a3).toEqual({ index: 2, label: "A3", state: "empty", active: false });
  });

  it("the external holder is the slot shape (empty here); no member names, emails, prices or URLs", () => {
    const d = dashboard();
    expect(d.printers[0].externalSpool).toEqual({ index: 254, label: "Ext", state: "empty", active: false });
    const text = JSON.stringify(d);
    for (const secret of ["owner@example.com", "1234567", "http", "@", "price", "token"]) expect(text).not.toContain(secret);
  });

  it("low stock from the staple rules: spools left and grams, multi-color hex from the product", () => {
    const d = dashboard();
    expect(d.lowStock).toEqual([
      { productName: seed.lowStockProduct, material: "PLA", type: "PLA Matte", colorName: "Test Charcoal", hex: "#000000", spoolsLeft: 1, totalRemainingG: 72 },
      { productName: "Sunlu Test Silk Dual Test Galaxy Duo", material: "PLA", type: "PLA", colorName: "Test Galaxy Duo", hex: "#1B2A6B", spoolsLeft: 1, totalRemainingG: 1000 },
    ]);
  });

  it("a low any-brand staple is its own lowStock row after the product staples, with the suggested product's swatch", () => {
    const brand = createBrand(t.db, { name: "Test Anybrand" });
    const teal = createProduct(t.db, { brandId: brand.id, line: "PLA Matte", material: "PLA", colorName: "Test Teal", storeHex: "#008080", netWeightG: 1000 });
    createSpools(t.db, { productId: teal.id, status: "open" }, new Date(NOW));
    createStapleGroup(t.db, { productId: teal.id }, { minSealed: 1, minGrams: null });
    const d = dashboard();
    expect(tvDashboardSchema.safeParse(d).success).toBe(true);
    const last = d.lowStock[d.lowStock.length - 1];
    expect(last).toMatchObject({ productName: "PLA Matte Test Teal · any brand", material: "PLA", type: "PLA Matte", colorName: "Test Teal", hex: "#008080", spoolsLeft: 1, anyBrand: true });
    expect(d.lowStock.filter((i) => i.anyBrand)).toHaveLength(1);
    // The product rows stay as they were (no anyBrand key).
    expect(d.lowStock[0]).not.toHaveProperty("anyBrand");
  });

  it("a Bambu account that needs a reconnect: printers read offline with no job and no active slot, and an error alert", () => {
    markAuthRejected(t.db, "Bambu Cloud refused the token (HTTP 401)", NOW - 1000);
    const d = dashboard();
    expect(d.printers[0]).toMatchObject({ online: false, state: "offline" });
    expect(d.printers[0].jobName).toBeUndefined();
    expect(d.printers[0].progressPct).toBeUndefined();
    // The slots still show what SPOOLROOM knows is loaded, but nothing is "in use" (review fix data-2).
    expect(d.printers[0].amsUnits[0].slots[0]).toMatchObject({ spool: { code: seed.bambuSpoolCode }, active: false });
    expect(activeSlots(d)).toEqual([]);
    expect(d.alerts).toEqual([{ kind: "error", message: "Printer sync needs a reconnect in SPOOLROOM Settings › Printers." }]);
  });

  it("an expired sign-in and one expiring soon get their own alerts", () => {
    t.db.update(printerSyncAccount).set({ tokenExpiresAt: NOW - 1 }).run();
    expect(dashboard().alerts).toEqual([{ kind: "error", message: "Bambu sign-in expired. Reconnect in SPOOLROOM Settings › Printers." }]);
    t.db.update(printerSyncAccount).set({ tokenExpiresAt: NOW + 3 * 86_400_000 + 1000 }).run();
    const d = dashboard();
    expect(d.alerts).toEqual([{ kind: "warning", message: "Bambu sign-in expires in 3 days. Reconnect in Settings › Printers." }]);
    expect(d.printers[0].state).toBe("printing");
  });

  it("sync turned off on the server or no secrets key: offline printers and an alert", () => {
    expect(dashboard({ SPOOLROOM_PRINTER_SYNC: "0", SPOOLROOM_SECRETS_KEY: SEED_SYNC_ENV.SPOOLROOM_SECRETS_KEY })).toMatchObject({
      printers: [{ state: "offline" }],
      alerts: [{ kind: "info", message: "Printer sync is turned off on the server." }],
    });
    expect(dashboard({ SPOOLROOM_PRINTER_SYNC: "1" })).toMatchObject({
      printers: [{ state: "offline" }],
      alerts: [{ kind: "error", message: "Printer sync can't start on the server (secrets key)." }],
    });
  });

  it("the account disconnected later: the linked printer stays, offline, and an alert says why", () => {
    t.db.delete(printerSyncAccount).run();
    const d = dashboard();
    expect(d.printers.map((p) => [p.name, p.state])).toEqual([["Garage P1S", "offline"]]);
    expect(activeSlots(d)).toEqual([]);
    expect(d.alerts).toEqual([NO_ACCOUNT_ALERT]);
  });
});

describe("sync not connected or the picture not live (review fix data-1)", () => {
  beforeEach(() => {
    seedTvDashboard(t.db, { now: NOW, live: true });
  });

  const PHASES: [SyncPhase, "info" | "warning" | "error", RegExp][] = [
    ["waiting", "warning", /Lost the connection to Bambu Cloud/],
    ["error", "error", /stopped with an error/],
    ["connecting", "info", /Connecting to Bambu Cloud/],
    ["idle", "info", /Printer sync is starting/],
  ];
  for (const [phase, kind, message] of PHASES) {
    it(`phase "${phase}": the printer reads offline (no frozen 42 %), nothing active, and a ${kind} alert`, () => {
      setSyncPhase(phase);
      const d = dashboard();
      expect(d.printers[0]).toMatchObject({ online: false, state: "offline" });
      expect(d.printers[0].progressPct).toBeUndefined();
      expect(d.printers[0].remainingMin).toBeUndefined();
      expect(activeSlots(d)).toEqual([]);
      expect(d.alerts).toEqual([{ kind, message: expect.stringMatching(message) }]);
    });
  }

  it("the review's case: waiting, six hours later: offline, not 'printing 42 %, 74 min left', with an alert", () => {
    setSyncPhase("waiting");
    const d = dashboard(SEED_SYNC_ENV, NOW + 6 * 60 * 60_000);
    expect(d.printers[0]).toEqual(expect.objectContaining({ online: false, state: "offline" }));
    expect(d.printers[0]).not.toHaveProperty("progressPct");
    expect(d.alerts).toHaveLength(1);
  });

  it("connected, but the printing picture is older than BUSY_FRESH_MS: offline, and 'is offline' says so", () => {
    setSyncPhase("connected");
    expect(dashboard(SEED_SYNC_ENV, NOW + BUSY_FRESH_MS - 120_000).printers[0].state).toBe("printing");
    const d = dashboard(SEED_SYNC_ENV, NOW + BUSY_FRESH_MS + 1000);
    expect(d.printers[0]).toMatchObject({ online: false, state: "offline" });
    expect(activeSlots(d)).toEqual([]);
    expect(d.alerts).toEqual([{ kind: "info", message: "Garage P1S is offline." }]);
  });

  it("a Bambu Cloud block: offline and a warning, even with the worker connected", () => {
    setSyncPhase("connected");
    getSyncSettings(t.db);
    t.db
      .update(printerSyncSettings)
      .set({ cloudCooldown: { kind: "blocked", until: NOW + 60 * 60_000, failures: 1, message: "blocked" } })
      .run();
    (globalThis as { __spoolroomBambuHttp?: unknown }).__spoolroomBambuHttp = undefined;
    const d = dashboard();
    expect(d.printers[0]).toMatchObject({ online: false, state: "offline" });
    expect(d.alerts).toEqual([{ kind: "warning", message: "Bambu Cloud is blocking printer sync for now. SPOOLROOM retries by itself." }]);
  });
});

describe("a saved picture is never trusted (review fix data-1)", () => {
  it("connected, but the picture was restored from the database (no live state): offline", () => {
    // live: false = the seed's domain is not the process's; the dashboard sees only the saved copy,
    // whose online flag is true and whose print reads 42 %.
    seedTvDashboard(t.db, { now: NOW });
    setSyncPhase("connected");
    const d = dashboard();
    expect(d.printers[0]).toMatchObject({ online: false, state: "offline" });
    expect(d.printers[0].jobName).toBeUndefined();
    expect(activeSlots(d)).toEqual([]);
  });
});

describe("two printers (P1S printing, P2S + AMS 2 Pro finished)", () => {
  it("covers what the TV renders: models, a multi-color spool, one active slot, an unclaimed RFID tray", () => {
    const seed = seedTvDashboard(t.db, { now: NOW, withP2S: true, live: true });
    setSyncPhase("connected");
    const d = dashboard();
    expect(d.printers.map((p) => [p.name, p.model, p.state])).toEqual([
      ["Garage P1S", "Bambu Lab P1S", "printing"],
      ["Workshop P2S", "Bambu Lab P2S", "finished"],
    ]);
    const p2s = d.printers[1];
    expect(p2s.amsUnits.map((u) => [u.label, u.model, u.slots.length])).toEqual([["AMS A", "ams2_pro", 4]]);
    expect(p2s.amsUnits[0].humidityPct).toBe(16);
    expect(p2s.progressPct).toBe(100);
    expect(p2s.remainingMin).toBeUndefined();
    const duo = p2s.amsUnits[0].slots[2].spool!;
    expect(duo).toMatchObject({ code: seed.multiColorSpoolCode, hex: "#1B2A6B", colors: ["#1B2A6B", "#7A3FA0"] });
    // An RFID tray SPOOLROOM has no spool for: "unknown" with what the AMS read (review fix data-3).
    expect(p2s.amsUnits[0].slots[0]).toMatchObject({ state: "unknown", unclaimed: { material: expect.any(String) } });
    expect(p2s.amsUnits[0].slots[0].unclaimed!.material).not.toBe("");
    // Only the printing P1S has an active slot; the finished P2S has none (review fix data-2).
    expect(activeSlots(d)).toHaveLength(1);
    expect(p2s.amsUnits[0].slots.some((s) => s.active)).toBe(false);
  });

  it("without a running transport, an idle printer stays online only while its live picture is younger than IDLE_FRESH_MS", () => {
    seedTvDashboard(t.db, { now: NOW, withP2S: true, live: true });
    setSyncPhase("connected");
    const later = dashboard(SEED_SYNC_ENV, NOW + IDLE_FRESH_MS - 120_000);
    expect(later.printers.map((p) => [p.name, p.state])).toEqual([
      ["Garage P1S", "offline"],
      ["Workshop P2S", "finished"],
    ]);
    expect(dashboard(SEED_SYNC_ENV, NOW + IDLE_FRESH_MS + 1000).printers.map((p) => p.state)).toEqual(["offline", "offline"]);
  });
});

describe("a quiet idle printer while the subscription runs unbroken (verifier new-0)", () => {
  const HOUR = 60 * 60_000;
  /** The running transport as the worker exposes it (syncRuntime().transport). */
  function transportUp(continuousSince: number | null, state: TransportSnapshot["state"] = "connected"): void {
    const snap: TransportSnapshot = {
      state,
      connectedSince: state === "connected" ? (continuousSince ?? NOW - HOUR) : null,
      continuousSince,
      lastConnectAttemptAt: NOW - HOUR,
      nextRetryAt: null,
      attempts: 0,
      lastMessageAt: NOW - 50_000,
      lastDisconnectAt: null,
      lastError: null,
    };
    syncRuntime().transport = () => ({ ...snap });
  }

  beforeEach(() => {
    seedTvDashboard(t.db, { now: NOW, withP2S: true, live: true });
    setSyncPhase("connected");
  });

  it("the verifier's case: the finished P2S stays online overnight with no new report; only the stale printing P1S reads offline", () => {
    transportUp(NOW - HOUR);
    for (const later of [NOW + 31 * 60_000, NOW + 10 * HOUR]) {
      const d = dashboard(SEED_SYNC_ENV, later);
      expect(d.printers.map((p) => [p.name, p.online, p.state])).toEqual([
        ["Garage P1S", false, "offline"], // busy and silent past BUSY_FRESH_MS: frozen, so offline
        ["Workshop P2S", true, "finished"],
      ]);
      expect(d.alerts).toEqual([{ kind: "info", message: "Garage P1S is offline." }]);
    }
  });

  it("Bambu Cloud's client.disconnected ends it at once", () => {
    transportUp(NOW - HOUR);
    getPrinterSyncDomain()!.handleReport(SEED_P2S_SERIAL, { event: { event: "client.disconnected" } }, NOW + 60_000);
    const d = dashboard(SEED_SYNC_ENV, NOW + 2 * 60_000);
    expect(d.printers[1]).toMatchObject({ name: "Workshop P2S", online: false, state: "offline" });
    expect(d.alerts).toContainEqual({ kind: "info", message: "Workshop P2S is offline." });
  });

  it("a report from before the current subscription (a gap that may have hidden the event) only counts for IDLE_FRESH_MS", () => {
    transportUp(NOW + 5 * 60_000);
    expect(dashboard(SEED_SYNC_ENV, NOW + IDLE_FRESH_MS - 120_000).printers[1].state).toBe("finished");
    expect(dashboard(SEED_SYNC_ENV, NOW + IDLE_FRESH_MS + 1000).printers[1].state).toBe("offline");
  });

  it("a refused subscription (continuousSince null) or a transport that isn't connected: IDLE_FRESH_MS only", () => {
    transportUp(null);
    expect(dashboard(SEED_SYNC_ENV, NOW + IDLE_FRESH_MS + 1000).printers[1].state).toBe("offline");
    transportUp(NOW - HOUR, "waiting");
    expect(dashboard(SEED_SYNC_ENV, NOW + IDLE_FRESH_MS + 1000).printers[1].state).toBe("offline");
  });
});

describe("maintenance and accessory low stock (TV upkeep, 2026-12-12)", () => {
  beforeEach(() => {
    seedTvDashboard(t.db, { now: NOW, live: true, upkeep: true });
    setSyncPhase("connected");
  });

  it("due and overdue jobs, overdue first, with hours over / left; a job that is fine is left out", () => {
    const d = dashboard();
    expect(d.maintenance).toHaveLength(2);
    const [overdue, soon] = d.maintenance;
    expect(overdue).toMatchObject({ title: SEED_OVERDUE_JOB, target: "Garage P1S", state: "overdue" });
    expect(overdue.hoursOver).toBeCloseTo(12, 0);
    expect(overdue.hoursLeft).toBeUndefined();
    expect(soon).toMatchObject({ title: SEED_DUE_SOON_JOB, target: "Garage P1S", state: "due_soon" });
    expect(soon.hoursLeft).toBeCloseTo(5, 0);
    expect(soon.hoursOver).toBeUndefined();
    expect(JSON.stringify(d.maintenance)).not.toContain("Clean the build plate");
  });

  it("agrees with Home's upkeep card (dueSummary) and drops a job once it is marked done", () => {
    const home = dueSummary(t.db, NOW).items.map((i) => [i.title, i.state]);
    expect(dashboard().maintenance.map((m) => [m.title, m.state])).toEqual(home);
    const job = listTasks(t.db, { now: NOW }).find((x) => x.title === SEED_OVERDUE_JOB)!;
    markTaskDone(t.db, { taskId: job.id }, null, NOW);
    expect(dashboard().maintenance.map((m) => m.title)).toEqual([SEED_DUE_SOON_JOB]);
  });

  it("caps the list at TV_MAINTENANCE_MAX", () => {
    const printerId = t.db.select({ id: printers.id }).from(printers).get()!.id;
    for (let i = 0; i < 25; i++) createTask(t.db, { printerId, title: `Job ${i}`, intervalHours: 10, hoursSinceDone: 20 + i }, null, NOW);
    const d = dashboard();
    expect(d.maintenance).toHaveLength(TV_MAINTENANCE_MAX);
    expect(d.maintenance.every((m) => m.state === "overdue")).toBe(true);
    // Most overdue first, as on the Maintenance screen.
    expect(d.maintenance[0].title).toBe("Job 24");
  });

  it("hotend and plate specs below their reorder minimum, as Home's Reorder line; enough spares = not listed", () => {
    const d = dashboard();
    expect(d.accessoryLowStock).toEqual([
      { kind: "hotend", title: "0.4 mm hardened steel hotend", inStock: 0, minInStock: 1 },
      { kind: "build_plate", title: "Textured PEI", inStock: 1, minInStock: 2 },
    ]);
    expect(d.accessoryLowStock.map((a) => a.title.toLowerCase())).toEqual(reorderAlerts(t.db, NOW).map((g) => g.title.toLowerCase()));
    // Filament low stock keeps its meaning: no hotend in it.
    expect(JSON.stringify(d.lowStock)).not.toContain("hotend");
    setStockRule(t.db, { kind: "hotend", nozzleDiameterMm: 0.4, nozzleMaterial: "hardened_steel", minInStock: 0 }, NOW);
    expect(dashboard().accessoryLowStock.map((a) => a.kind)).toEqual(["build_plate"]);
  });
});

describe("schema: maintenance and accessoryLowStock are optional and strict", () => {
  const base = { generatedAt: NOW, refreshMs: 15000, printers: [], lowStock: [], alerts: [] };
  it("an older server's body without them still validates", () => {
    expect(tvDashboardSchema.safeParse(base).success).toBe(true);
  });
  it("hours belong to the matching state, kinds and minimums are checked", () => {
    const ok = { ...base, maintenance: [{ title: "Wipe", target: "P1S", state: "overdue", hoursOver: 3 }], accessoryLowStock: [{ kind: "hotend", title: "0.4 mm hotend", inStock: 0, minInStock: 1 }] };
    expect(tvDashboardSchema.safeParse(ok).success).toBe(true);
    expect(tvDashboardSchema.safeParse({ ...base, maintenance: [{ title: "Wipe", target: "P1S", state: "due_soon", hoursOver: 3 }] }).success).toBe(false);
    expect(tvDashboardSchema.safeParse({ ...base, maintenance: [{ title: "Wipe", target: "P1S", state: "ok" }] }).success).toBe(false);
    expect(tvDashboardSchema.safeParse({ ...base, maintenance: [{ title: "Wipe", target: "P1S", state: "overdue", notes: "x" }] }).success).toBe(false);
    expect(tvDashboardSchema.safeParse({ ...base, accessoryLowStock: [{ kind: "nozzle", title: "x", inStock: 0, minInStock: 1 }] }).success).toBe(false);
    expect(tvDashboardSchema.safeParse({ ...base, accessoryLowStock: [{ kind: "hotend", title: "x", inStock: 2, minInStock: 1 }] }).success).toBe(false);
  });
});

describe("slot pictures (2026-12-12)", () => {
  it("a slot whose product has a picture carries { key, url }; others and unclaimed trays don't", async () => {
    const root = (await import("node:fs")).mkdtempSync((await import("node:path")).join((await import("node:os")).tmpdir(), "spoolroom-tv-dash-pic-"));
    vi.stubEnv("SPOOLROOM_IMAGES_DIR", root);
    try {
      seedTvDashboard(t.db, { now: NOW, live: true });
      setSyncPhase("connected");
      expect(dashboard().printers[0].amsUnits[0].slots.every((s) => s.picture === undefined)).toBe(true);
      const pic = await seedTvPicture(t.db, NOW);
      const d = dashboard();
      const slots = d.printers[0].amsUnits[0].slots;
      expect(slots[0].picture).toEqual({ key: pic.key, url: `/api/tv/pictures/${pic.key}` });
      expect(slots.filter((s) => s.picture)).toHaveLength(1);
      expect(slots[1]).toMatchObject({ state: "unknown" });
      expect(slots[1].picture).toBeUndefined();
      expect([...tvSlotPictureKeys(t.db)]).toEqual([pic.key]);
    } finally {
      vi.unstubAllEnvs();
      (await import("node:fs")).rmSync(root, { recursive: true, force: true });
    }
  });

  it("the schema refuses a picture on a slot without a spool, or a url for another key", () => {
    const slot = { index: 0, label: "A1", state: "empty", active: false, picture: { key: "0".repeat(32), url: `/api/tv/pictures/${"0".repeat(32)}` } };
    expect(tvSlotSchema.safeParse(slot).success).toBe(false);
    expect(tvSlotPictureSchema.safeParse({ key: "0".repeat(32), url: `/api/tv/pictures/${"1".repeat(32)}` }).success).toBe(false);
  });
});
