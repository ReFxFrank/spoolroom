// Run-out warning mid-print: the math and wording (pure), the plan lookup schedule against the mocked
// Bambu Cloud from src/lib/printer-sync/__tests__ (at most 3 tries in the first 2 minutes, once per
// print, cap / cooldown / no token skip, never a retry loop), the fallback to the newest finished
// print of the same model, the once-only warning per print slot, no spool / no plan = no warning,
// the AMS backup line, and delivery (the per-person print push switch, Discord off by default).
// Never touches Bambu, a push service or Discord.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { appSettings } from "@/db/schema/inventory";
import { printerSyncPrintJobs, printerSyncPrintUsage } from "@/db/schema/printer-sync";
import { deliverRunoutNotice } from "@/lib/alerts/deliver";
import type { PushSender } from "@/lib/alerts/push";
import { saveDiscordWebhook, savePushSubscription } from "@/lib/alerts/service";
import { createBrand } from "@/lib/inventory/brands";
import { findSlotLocation } from "@/lib/inventory/locations";
import { createProduct } from "@/lib/inventory/products";
import { getAlertRoutes, setAlertRoutes } from "@/lib/inventory/settings";
import { createSpools, setRemainingManually } from "@/lib/inventory/spools";
import { assignSpoolToSlot, confirmClaim, confirmPrinterSetup, listOpenPrompts } from "@/lib/printer-sync/claims";
import { BambuHttpClient, HTTP_HOURLY_CAP, memoryLedger } from "@/lib/printer-sync/cloud-http";
import { encryptSecret, loadSecretsKey, TOKEN_AAD } from "@/lib/printer-sync/crypto";
import { PrinterSyncDomain } from "@/lib/printer-sync/domain";
import { PLAN_LOOKUP_AT_MS, RUNOUT_SINCE_KEY } from "@/lib/printer-sync/runout-plan";
import { listSyncLog, saveAccount } from "@/lib/printer-sync/store";
import { listPrintJobs } from "@/lib/printer-sync/usage";
import { listPrinterCards } from "@/lib/printer-sync/view";
import { P1S_SERIAL, p1sFull, printFinish, printPrepare, printRunning, remainDrop } from "@/lib/printer-sync/__fixtures__/p1s-scenario";
import { fakeCloud, FAKE_TOKEN, FAKE_UID, type FakeRoute } from "@/lib/printer-sync/__tests__/fake-cloud";
import { setPrintPushFor } from "../service";
import { assessRunout, buildRunoutNotice, parseRunoutPlan, runoutCardText, sameSlotSet } from "../runout";
import { collectRunoutNotices } from "../runout-service";

// ---------------------------------------------------------------------------
// The math and the message (pure)
// ---------------------------------------------------------------------------

describe("run-out math", () => {
  it("needed from now = plan x (1 - progress); what this print took so far comes off the shown remaining", () => {
    // 95 g planned, 64 g on the spool at the start, 0 %: runs out around 65 % (64 / 95 = 67 %).
    expect(assessRunout({ planG: 95, percent: 0, remainingG: 64, remainingIsCurrent: false })).toMatchObject({ neededG: 95, leftG: 64, atRisk: true, runoutPercent: 65 });
    // At 30 %: 66.5 g still to print, 64 - 28.5 = 35.5 g left.
    const mid = assessRunout({ planG: 95, percent: 30, remainingG: 64, remainingIsCurrent: false })!;
    expect(mid.neededG).toBeCloseTo(66.5, 5);
    expect(mid.leftG).toBeCloseTo(35.5, 5);
    expect(mid.runoutPercent).toBe(65);
    // A weigh-in during the print is already "now": nothing is subtracted.
    expect(assessRunout({ planG: 95, percent: 30, remainingG: 64, remainingIsCurrent: true })).toMatchObject({ leftG: 64, atRisk: true, runoutPercent: 95 });
  });

  it("margin: 5 % of what is needed, at least 5 g; inside the margin it reads 'near the end'", () => {
    expect(assessRunout({ planG: 50, percent: 0, remainingG: 56, remainingIsCurrent: false })).toMatchObject({ marginG: 5, atRisk: false });
    const close = assessRunout({ planG: 50, percent: 0, remainingG: 54, remainingIsCurrent: false })!;
    expect(close).toMatchObject({ atRisk: true, runoutPercent: 110 });
    expect(runoutCardText("S-0066", close.runoutPercent)).toBe("S-0066 may run out near the end");
    expect(assessRunout({ planG: 400, percent: 0, remainingG: 415, remainingIsCurrent: false })).toMatchObject({ marginG: 20, atRisk: true });
    expect(assessRunout({ planG: 400, percent: 0, remainingG: 421, remainingIsCurrent: false })!.atRisk).toBe(false);
  });

  it("never earlier than where the print is; nothing to judge without planned grams or at 100 %", () => {
    expect(assessRunout({ planG: 100, percent: 42, remainingG: 0, remainingIsCurrent: true })).toMatchObject({ runoutPercent: 45, atRisk: true });
    expect(assessRunout({ planG: 0, percent: 0, remainingG: 10, remainingIsCurrent: false })).toBeNull();
    expect(assessRunout({ planG: 50, percent: 100, remainingG: 0, remainingIsCurrent: false })!.atRisk).toBe(false);
  });

  it("the message: title, body, backup line, opens /printers, one tag per print slot", () => {
    expect(buildRunoutNotice({ jobId: 9, printerName: "P1S", slot: { unit: 0, tray: 3 }, spoolCode: "S-0066", neededG: 95, leftG: 64, runoutPercent: 70, backup: null })).toEqual({
      jobId: 9,
      slotKey: "0:3",
      title: "P1S: S-0066 may run out around 70 %",
      body: "Needs about 95 g, about 64 g left (SPOOLROOM's estimate). Load a fuller spool or keep an eye on it.",
      href: "/printers",
      tag: "runout-9-0:3",
    });
    const b = buildRunoutNotice({ jobId: 9, printerName: "P1S", slot: { unit: 0, tray: 3 }, spoolCode: "S-0066", neededG: 95.4, leftG: 63.6, runoutPercent: 70, backup: { code: "S-0071", slotLabel: "AMS 1 slot 3" } });
    expect(b.body.split("\n")).toEqual([
      "Needs about 95 g, about 64 g left (SPOOLROOM's estimate). Load a fuller spool or keep an eye on it.",
      "S-0071 in AMS 1 slot 3 may take over if AMS backup is on.",
    ]);
  });

  it("the stored plan is read leniently; slot sets compare without order", () => {
    expect(parseRunoutPlan(null)).toBeNull();
    expect(parseRunoutPlan("not json")).toBeNull();
    expect(parseRunoutPlan({ state: "weird" })).toBeNull();
    expect(parseRunoutPlan({ state: "known", slots: [{ unit: 0, tray: 1, grams: 12 }] })).toMatchObject({ state: "known", tries: 0, warned: [], noted: [], slots: [{ unit: 0, tray: 1, grams: 12 }] });
    expect(sameSlotSet([{ unit: 0, tray: 1 }, { unit: 0, tray: 3 }], [{ unit: 0, tray: 3 }, { unit: 0, tray: 1 }])).toBe(true);
    expect(sameSlotSet([{ unit: 0, tray: 1 }], [{ unit: 0, tray: 1 }, { unit: 0, tray: 3 }])).toBe(false);
    expect(sameSlotSet([], [])).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The real printer sync domain with a mocked Bambu Cloud
// ---------------------------------------------------------------------------

const ENV = { SPOOLROOM_SECRETS_KEY: "4d".repeat(32) };
const T0 = 1_800_000_000_000;
const TASKS = "GET /v1/user-service/my/tasks";

let t: TestDb;
let clock: number;
let timers: { fn: () => void; ms: number; cancelled: boolean }[];
let routes: Record<string, FakeRoute>;
let cloud: ReturnType<typeof fakeCloud>;
let ledger: ReturnType<typeof memoryLedger>;
let domain: PrinterSyncDomain;

function makeDomain() {
  const http = new BambuHttpClient({ baseUrl: "https://api.example.test", fetchImpl: cloud.fetchImpl, ledger, now: () => clock });
  return new PrinterSyncDomain({
    getDb: () => t.db,
    now: () => clock,
    lookupDeps: { http, env: ENV, now: () => clock },
    setTimer: (fn, ms) => {
      const timer = { fn, ms, cancelled: false };
      timers.push(timer);
      return timer;
    },
    clearTimer: (x) => {
      (x as { cancelled: boolean }).cancelled = true;
    },
  });
}

function saveToken() {
  saveAccount(t.db, {
    email: "owner@example.test",
    uid: FAKE_UID,
    tokenCiphertext: encryptSecret(FAKE_TOKEN, loadSecretsKey(ENV)!, TOKEN_AAD),
    tokenObtainedAt: T0 - 1000,
    tokenExpiresAt: T0 + 80 * 86_400_000,
    devicesFetchedAt: T0,
  });
}

beforeEach(() => {
  t = openTestDb();
  clock = T0;
  timers = [];
  routes = { [TASKS]: { json: { hits: [] } } };
  saveToken();
  cloud = fakeCloud(routes);
  ledger = memoryLedger();
  domain = makeDomain();
});
afterEach(() => {
  domain.stop();
  t.close();
});

function feed(payload: unknown) {
  const out = domain.handleReport(P1S_SERIAL, payload, clock);
  clock += 1000;
  return out;
}

/** Runs every armed timer once (in order), advancing the clock to it, awaiting the lookups. */
async function runTimers() {
  const due = timers.filter((x) => !x.cancelled);
  timers = [];
  for (const x of due) {
    clock += x.ms;
    x.fn();
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  }
}

const taskCalls = () => cloud.calls.filter((c) => c.path === "/v1/user-service/my/tasks");
const job = () => listPrintJobs(t.db)[0];
const plan = () => parseRunoutPlan(job().planGramsJson);
const setBaseline = (at: number) => t.db.insert(appSettings).values({ key: RUNOUT_SINCE_KEY, value: at }).run();

/**
 * A P1S with an RFID Jade White spool in slot 1 and a third-party Lilac (Polymaker, no RFID) in
 * slot 4 holding `lilacG` grams (set before the print).
 */
function loadedPrinter(lilacG = 60) {
  const brand = createBrand(t.db, { name: "Bambu Lab", defaultEmptySpoolWeightG: 250 });
  const jade = createProduct(t.db, { brandId: brand.id, line: "PLA Basic", material: "PLA", colorName: "Jade White", storeHex: "#FFFFFF", bambuColorCode: "10100", bambuFilamentId: "GFA00", netWeightG: 1000, emptySpoolWeightG: 250 });
  const poly = createBrand(t.db, { name: "Polymaker", defaultEmptySpoolWeightG: 140 });
  const lilacProduct = createProduct(t.db, { brandId: poly.id, material: "PLA", colorName: "Lilac", storeHex: "#D357FE", netWeightG: 1000 });
  const [rfid] = createSpools(t.db, { productId: jade.id, status: "sealed" });
  const [lilac] = createSpools(t.db, { productId: lilacProduct.id, status: "open" });
  feed(p1sFull());
  const [setup] = listOpenPrompts(t.db, { kind: "printer_setup" });
  const printer = confirmPrinterSetup(t.db, { promptId: setup.id, printerId: null, name: "P1S" }, clock);
  feed(remainDrop(100));
  confirmClaim(t.db, { promptId: listOpenPrompts(t.db, { kind: "claim" })[0].id, spoolId: rfid.id }, clock);
  assignSpoolToSlot(t.db, { locationId: findSlotLocation(t.db, printer.id, 0, 3)!.id, spoolId: lilac.id }, clock);
  setRemainingManually(t.db, { spoolId: lilac.id, remainingG: lilacG }, new Date(clock));
  clock += 1000;
  return { rfid, lilac, printer, lilacProduct };
}

const runningTask = (over: Record<string, unknown> = {}) => ({
  id: 700001,
  deviceId: P1S_SERIAL,
  status: 4,
  title: "Cable clip",
  weight: 125,
  amsDetailMapping: [
    { ams: 0, weight: 30, filamentId: "GFA00", filamentType: "PLA" },
    { ams: 3, weight: 95, filamentId: "GFL99", filamentType: "PLA" },
  ],
  ...over,
});

describe("the plan lookup after a print starts", () => {
  it("one lookup 20 s after the start finds the running task's grams per slot; the low slot is warned once", async () => {
    setBaseline(T0 - 1);
    const { lilac } = loadedPrinter(60);
    routes[TASKS] = { json: { total: 1, hits: [runningTask()] } };
    feed(printPrepare());
    const started = job().startedAt;
    expect(plan()).toMatchObject({ state: "pending", tries: 0 });
    expect(timers).toHaveLength(1);
    expect(clock - 1000 + timers[0].ms).toBe(started + PLAN_LOOKUP_AT_MS[0]);
    await runTimers();
    expect(clock).toBeGreaterThanOrEqual(started + 20_000);
    expect(taskCalls()).toHaveLength(1);
    expect(taskCalls()[0]).toMatchObject({ query: { deviceId: P1S_SERIAL, limit: "10" }, headers: expect.objectContaining({ "x-bbl-client-name": "SPOOLROOM" }) });
    expect(plan()).toMatchObject({ state: "known", source: "cloud", tries: 1, slots: [{ unit: 0, tray: 0, grams: 30 }, { unit: 0, tray: 3, grams: 95 }] });
    expect(timers).toEqual([]); // decided: no more tries

    feed(printRunning(10, 12, "3"));
    expect(job().lastPercent).toBe(10);
    const [notice, ...rest] = collectRunoutNotices(t.db, clock);
    expect(rest).toEqual([]);
    // 95 g planned, 10 %: 85.5 g still to print; 60 - 9.5 = 50.5 g left; runs out around 63 % -> 65 %.
    expect(notice).toEqual({
      jobId: job().id,
      slotKey: "0:3",
      title: `P1S: ${lilac.code} may run out around 65 %`,
      body: "Needs about 86 g, about 51 g left (SPOOLROOM's estimate). Load a fuller spool or keep an eye on it.",
      href: "/printers",
      tag: `runout-${job().id}-0:3`,
    });
    expect(job().runoutWarnedAt).toBe(clock);
    expect(plan()!.warned).toEqual(["0:3"]);
    // Once per print slot: later ticks, more progress, a "restarted" domain: nothing more.
    feed(printRunning(20, 24, "3"));
    expect(collectRunoutNotices(t.db, clock)).toEqual([]);
    domain.stop();
    domain = makeDomain();
    expect(domain.resumePlanLookups()).toBe(0);
    expect(collectRunoutNotices(t.db, clock + 60_000)).toEqual([]);

    // The Printers card shows the line while it applies (from the same check, DB only).
    const card = listPrinterCards(t.db).find((c) => c.serial === P1S_SERIAL)!;
    expect(card.print?.runout).toEqual([`${lilac.code} may run out around 65 %`]);

    // The print ends: no more checks, and the card line is gone.
    feed(printFinish());
    expect(collectRunoutNotices(t.db, clock)).toEqual([]);
    expect(listPrinterCards(t.db).find((c) => c.serial === P1S_SERIAL)!.print?.runout ?? []).toEqual([]);
    expect(taskCalls()).toHaveLength(1); // the booking lookup comes 15 s after the end, not yet run
  });

  it("at most 3 tries (20 s, 60 s, 120 s after the start) while the cloud doesn't list it; then it gives up quietly", async () => {
    setBaseline(T0 - 1);
    loadedPrinter(60);
    feed(printPrepare());
    const started = job().startedAt;
    for (let i = 0; i < 5; i++) await runTimers();
    expect(taskCalls()).toHaveLength(3);
    expect(clock - started).toBeGreaterThanOrEqual(120_000);
    expect(clock - started).toBeLessThan(125_000);
    expect(plan()).toMatchObject({ state: "none", tries: 3 });
    expect(plan()!.reason).toMatch(/Bambu Cloud doesn't list the print yet; .*wasn't printed to the end here before/);
    expect(collectRunoutNotices(t.db, clock)).toEqual([]);
    expect(listSyncLog(t.db, { serial: P1S_SERIAL }).some((l) => /Run-out check: .*no warning for this print/.test(l.detail ?? ""))).toBe(true);
    // A restart doesn't start over.
    domain.stop();
    domain = makeDomain();
    expect(domain.resumePlanLookups()).toBe(0);
  });

  it("a cloud in cooldown or past the hourly cap is skipped without a request; no token = no cloud at all", async () => {
    setBaseline(T0 - 1);
    loadedPrinter(60);
    routes[TASKS] = { status: 429, json: { message: "slow down" } }; // a 5 min cooldown follows
    feed(printPrepare());
    for (let i = 0; i < 5; i++) await runTimers();
    expect(taskCalls()).toHaveLength(1); // tries 2 and 3 were refused locally
    expect(plan()).toMatchObject({ state: "none", tries: 3 });

  });

  it("past the shared hourly cap nothing is sent at all", async () => {
    setBaseline(T0 - 1);
    loadedPrinter(60);
    for (let i = 0; i < HTTP_HOURLY_CAP; i++) ledger.record({ at: clock, method: "GET", path: "/x", status: 200, outcome: "ok" });
    routes[TASKS] = { json: { hits: [runningTask()] } };
    feed(printPrepare());
    for (let i = 0; i < 5; i++) await runTimers();
    expect(cloud.calls).toEqual([]);
    expect(plan()).toMatchObject({ state: "none", tries: 3 });
  });

  it("no Bambu token: the first try goes straight to the past-print fallback, no request", async () => {
    t.db.delete((await import("@/db/schema/printer-sync")).printerSyncAccount).run();
    setBaseline(T0 - 1);
    loadedPrinter(60);
    feed(printPrepare());
    await runTimers();
    expect(cloud.calls).toEqual([]);
    expect(plan()).toMatchObject({ state: "none", tries: 1 });
    expect(timers).toEqual([]);
  });

  it("before the feature's baseline nothing is armed; the alerts runner's first run only sets it", () => {
    loadedPrinter(60);
    feed(printPrepare());
    expect(timers).toEqual([]);
    expect(job().planGramsJson).toBeNull();
    expect(collectRunoutNotices(t.db, clock)).toEqual([]); // sets the baseline now
    expect(t.db.select().from(appSettings).where(eq(appSettings.key, RUNOUT_SINCE_KEY)).get()?.value).toBe(clock);
    // The print that was already running is never looked at, even after a restart.
    domain.stop();
    domain = makeDomain();
    expect(domain.resumePlanLookups()).toBe(0);
    expect(collectRunoutNotices(t.db, clock + 60_000)).toEqual([]);
  });

  it("a restart resumes the tries left inside the window", async () => {
    setBaseline(T0 - 1);
    loadedPrinter(60);
    feed(printPrepare());
    await runTimers(); // try 1: not listed
    expect(plan()).toMatchObject({ state: "pending", tries: 1 });
    domain.stop();
    timers = [];
    domain = makeDomain();
    routes[TASKS] = { json: { hits: [runningTask()] } };
    expect(domain.resumePlanLookups()).toBe(1);
    await runTimers();
    expect(plan()).toMatchObject({ state: "known", tries: 2, source: "cloud" });
    expect(taskCalls()).toHaveLength(2);
  });
});

describe("when the running task has no grams per slot", () => {
  function pastPrint(slots: { tray: number; grams: number; factor?: number }[], name = "Cable clip") {
    const past = t.db
      .insert(printerSyncPrintJobs)
      .values({ serial: P1S_SERIAL, taskId: `p-${Math.random()}`, subtaskName: name, status: "booked", result: "FINISH", startedAt: T0 - 7200_000, endedAt: T0 - 3600_000 })
      .returning()
      .get();
    for (const s of slots) {
      t.db.insert(printerSyncPrintUsage).values({ jobId: past.id, unitIndex: 0, trayIndex: s.tray, grams: s.grams, factor: s.factor ?? 1, status: "booked", createdAt: T0 }).run();
    }
    return past;
  }

  it("uses the newest finished print of the same model when it used the same slots", async () => {
    setBaseline(T0 - 1);
    const { lilac } = loadedPrinter(40);
    pastPrint([{ tray: 3, grams: 999 }], "Something else");
    const past = pastPrint([{ tray: 3, grams: 80 }], "cable  CLIP");
    routes[TASKS] = { json: { hits: [runningTask({ weight: 80, amsDetailMapping: [] })] } };
    feed(printPrepare());
    feed(printRunning(2, 3, "3")); // slot 4 is the one in use
    await runTimers();
    expect(plan()).toMatchObject({ state: "known", source: "past_print", pastJobId: past.id, slots: [{ unit: 0, tray: 3, grams: 80 }] });
    const [n] = collectRunoutNotices(t.db, clock);
    expect(n.title).toBe(`P1S: ${lilac.code} may run out around 50 %`);
  });

  it("gives up when the past print used other slots, or was split / scaled", async () => {
    setBaseline(T0 - 1);
    loadedPrinter(40);
    pastPrint([
      { tray: 0, grams: 10 },
      { tray: 3, grams: 80 },
    ]);
    routes[TASKS] = { json: { hits: [runningTask({ amsDetailMapping: [] })] } };
    feed(printPrepare());
    feed(printRunning(2, 3, "3"));
    await runTimers();
    expect(plan()).toMatchObject({ state: "none" });
    expect(plan()!.reason).toMatch(/no grams per slot .*used other slots/);
    expect(collectRunoutNotices(t.db, clock)).toEqual([]);
  });

  it("a total on the one slot the slicer mapped is the plan", async () => {
    setBaseline(T0 - 1);
    const { lilac } = loadedPrinter(40);
    routes[TASKS] = { json: { hits: [runningTask({ weight: 90, amsDetailMapping: [] })] } };
    feed({ print: { command: "push_status", msg: 1, gcode_state: "PREPARE", task_id: "700001", subtask_id: "700002", subtask_name: "Cable clip", mc_percent: 0, mapping: [3] } });
    await runTimers();
    // print.mapping encodes unit << 8 | tray: 3 = AMS 1 slot 4.
    expect(plan()).toMatchObject({ state: "known", source: "cloud_total", slots: [{ unit: 0, tray: 3, grams: 90 }] });
    expect(collectRunoutNotices(t.db, clock)[0].title).toBe(`P1S: ${lilac.code} may run out around 45 %`);
  });
});

describe("the warning", () => {
  it("a slot without a linked spool says nothing (one sync log line); a weigh-in showing less left still triggers it", async () => {
    setBaseline(T0 - 1);
    const { lilac } = loadedPrinter(500);
    routes[TASKS] = { json: { hits: [runningTask({ amsDetailMapping: [{ ams: 2, weight: 50, filamentType: "PLA" }, { ams: 3, weight: 95, filamentType: "PLA" }] })] } };
    feed(printPrepare());
    await runTimers();
    feed(printRunning(30, 30, "3"));
    expect(collectRunoutNotices(t.db, clock)).toEqual([]);
    expect(collectRunoutNotices(t.db, clock)).toEqual([]);
    const notes = listSyncLog(t.db, { serial: P1S_SERIAL }).filter((l) => /AMS 1 slot 3 has no spool linked/.test(l.detail ?? ""));
    expect(notes).toHaveLength(1);

    // The owner weighs the Lilac mid-print: 40 g left now (an anchor during the print: nothing subtracted).
    setRemainingManually(t.db, { spoolId: lilac.id, remainingG: 40 }, new Date(clock));
    const [n] = collectRunoutNotices(t.db, clock + 1000);
    // 95 x 0.7 = 66.5 g still to print, 40 g left: around 30 + 42 = 72 -> 70 %.
    expect(n.title).toBe(`P1S: ${lilac.code} may run out around 70 %`);
    expect(n.body).toMatch(/^Needs about 67 g, about 40 g left/);
  });

  it("names another loaded spool of the same filament as a possible AMS backup", async () => {
    setBaseline(T0 - 1);
    const { lilac, printer, lilacProduct } = loadedPrinter(30);
    const [spare] = createSpools(t.db, { productId: lilacProduct.id, status: "sealed" });
    assignSpoolToSlot(t.db, { locationId: findSlotLocation(t.db, printer.id, 0, 1)!.id, spoolId: spare.id }, clock);
    routes[TASKS] = { json: { hits: [runningTask()] } };
    feed(printPrepare());
    await runTimers();
    const [n] = collectRunoutNotices(t.db, clock);
    expect(n.title).toBe(`P1S: ${lilac.code} may run out around 30 %`);
    expect(n.body.split("\n")[1]).toBe(`${spare.code} in AMS 1 slot 2 may take over if AMS backup is on.`);
  });

  it("both channels off: nothing is claimed, so turning one on mid-print still warns", async () => {
    setBaseline(T0 - 1);
    loadedPrinter(30);
    const r = getAlertRoutes(t.db);
    setAlertRoutes(t.db, { push: { ...r.push, print_runout: false }, discord: { ...r.discord, print_runout: false } });
    routes[TASKS] = { json: { hits: [runningTask()] } };
    feed(printPrepare());
    await runTimers();
    expect(collectRunoutNotices(t.db, clock)).toEqual([]);
    expect(job().runoutWarnedAt).toBeNull();
    setAlertRoutes(t.db, { push: { ...r.push, print_runout: true }, discord: r.discord });
    expect(collectRunoutNotices(t.db, clock)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------

const VAPID_ENV = {
  SPOOLROOM_VAPID_PUBLIC_KEY: `B${"A".repeat(86)}`,
  SPOOLROOM_VAPID_PRIVATE_KEY: "C".repeat(43),
  SPOOLROOM_VAPID_SUBJECT: "mailto:owner@example.com",
  APP_URL: "https://spoolroom.example.com",
};
const WEBHOOK = "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_ABCDEFG-123";
const KEY = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
const AUTH = "tBHItJI5svbpez7KI4CCXg";

describe("delivering a run-out warning", () => {
  const notice = buildRunoutNotice({ jobId: 3, printerName: "P1S", slot: { unit: 0, tray: 3 }, spoolCode: "S-0066", neededG: 95, leftG: 64, runoutPercent: 70, backup: null });
  const subscribe = (memberId: number | null) =>
    savePushSubscription(t.db, { endpoint: `https://fcm.googleapis.com/fcm/send/${memberId ?? "owner"}`, keys: { p256dh: KEY, auth: AUTH } }, memberId, "Mozilla/5.0 (iPhone)");

  it("the per-person print push switch covers it; urgency high; Discord off by default, on when the owner says so", async () => {
    subscribe(null);
    subscribe(4);
    saveDiscordWebhook(t.db, WEBHOOK);
    setPrintPushFor(t.db, 4, false);
    const sender = vi.fn<PushSender>(async () => undefined);
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 204 }));
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    expect(await deliverRunoutNotice(t.db, notice, { env: VAPID_ENV, pushSender: sender, fetch: fetchImpl })).toEqual({ push: "sent (1 device)", discord: "skipped" });
    expect(sender.mock.calls.map((c) => c[0].endpoint)).toEqual(["https://fcm.googleapis.com/fcm/send/owner"]);
    expect(JSON.parse(sender.mock.calls[0][1])).toEqual({ title: "P1S: S-0066 may run out around 70 %", body: notice.body, url: "/printers", tag: "runout-3-0:3" });
    expect(sender.mock.calls[0][2]).toMatchObject({ urgency: "high" });
    expect(fetchImpl).not.toHaveBeenCalled();

    const r = getAlertRoutes(t.db);
    setAlertRoutes(t.db, { push: { ...r.push, print_runout: false }, discord: { ...r.discord, print_runout: true } });
    sender.mockClear();
    expect(await deliverRunoutNotice(t.db, notice, { env: VAPID_ENV, pushSender: sender, fetch: fetchImpl })).toEqual({ push: "skipped", discord: "sent" });
    expect(sender).not.toHaveBeenCalled();
    const content = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).content as string;
    expect(content).toBe(`**P1S: S-0066 may run out around 70 %**\n${notice.body}\nhttps://spoolroom.example.com/printers`);
    info.mockRestore();
  });
});
