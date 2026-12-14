// Print-done notifications: the message (pure), when a print is announced (waits for the booking or
// 10 minutes, exactly once per job, no backlog burst, end not seen is quiet, the owner's switches)
// and delivery (each person's own choice, Discord off by default, 404/410 cleanup). Printer sync runs
// through its real domain with the mocked Bambu Cloud from src/lib/printer-sync/__tests__; web push
// and Discord are fakes. Never touches Bambu, a push service or Discord.
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { appSettings } from "@/db/schema/inventory";
import { pushSubscriptions } from "@/db/schema/alerts";
import { printerSyncPrintJobs } from "@/db/schema/printer-sync";
import { deliverPrintNotice } from "@/lib/alerts/deliver";
import type { PushSender } from "@/lib/alerts/push";
import { saveDiscordWebhook, savePushSubscription } from "@/lib/alerts/service";
import { createBrand } from "@/lib/inventory/brands";
import { findSlotLocation } from "@/lib/inventory/locations";
import { createProduct } from "@/lib/inventory/products";
import { getAlertRoutes, setAlertRoutes } from "@/lib/inventory/settings";
import { createSpools } from "@/lib/inventory/spools";
import { assignSpoolToSlot, confirmClaim, confirmPrinterSetup, listOpenPrompts } from "@/lib/printer-sync/claims";
import { BambuHttpClient, memoryLedger } from "@/lib/printer-sync/cloud-http";
import { encryptSecret, loadSecretsKey, TOKEN_AAD } from "@/lib/printer-sync/crypto";
import { PrinterSyncDomain } from "@/lib/printer-sync/domain";
import { saveAccount } from "@/lib/printer-sync/store";
import { listPrintJobs } from "@/lib/printer-sync/usage";
import { P1S_SERIAL, p1sFull, printFailedResetPercent, printFinish, printPrepare, printRunning, remainDrop } from "@/lib/printer-sync/__fixtures__/p1s-scenario";
import { fakeCloud, FAKE_TOKEN, FAKE_UID, type FakeRoute } from "@/lib/printer-sync/__tests__/fake-cloud";
import { buildPrintNotice, type PrintNoticeInput } from "../message";
import {
  collectPrintNotices,
  getPrintPushOff,
  PRINT_NOTIFY_MAX_AGE_MS,
  PRINT_NOTIFY_SINCE_KEY,
  PRINT_NOTIFY_WAIT_MS,
  printPushOnFor,
  setPrintPushFor,
} from "../service";

// ---------------------------------------------------------------------------
// The message (pure)
// ---------------------------------------------------------------------------

const base: PrintNoticeInput = {
  id: 7,
  printerName: "P1S",
  name: "Benchy",
  englishName: null,
  outcome: "finished",
  status: "booked",
  lastPercent: 100,
  durationMs: 2 * 3600_000 + 5 * 60_000,
  hasUsage: true,
  gramsTotal: 54,
  lines: [
    { slotLabel: "AMS 1 slot 2", grams: 12, spool: { code: "S-0043", line: null, material: "PLA", colorName: "Lilac" }, status: "booked" },
    { slotLabel: "AMS 1 slot 1", grams: 42, spool: { code: "S-0042", line: "PLA Basic", material: "PLA", colorName: "Jade White" }, status: "booked" },
  ],
  cost: [{ currency: "USD", cents: 84 }],
  unpricedG: 0,
};

describe("print notice message", () => {
  it("finished: printer, name, duration, grams, cost, then grams per spool (largest first); taps open the print", () => {
    expect(buildPrintNotice(base)).toEqual({
      jobId: 7,
      outcome: "finished",
      title: "P1S finished: Benchy",
      body: "2 h 05 min · 54 g · $0.84 of filament\n42 g S-0042 PLA Basic Jade White\n12 g S-0043 PLA Lilac",
      href: "/prints/7",
      tag: "print-7",
    });
  });

  it("failed: says where it stopped; the English title follows a name in another script", () => {
    const n = buildPrintNotice({ ...base, printerName: "P2S", outcome: "failed", lastPercent: 63, name: "厨房手机支架", englishName: "Kitchen Phone Stand" });
    expect(n.title).toBe("P2S failed at 63 %: 厨房手机支架 · Kitchen Phone Stand");
    expect(buildPrintNotice({ ...base, outcome: "failed", lastPercent: null }).title).toBe("P1S failed: Benchy");
  });

  it("grams not known yet (still waiting for Bambu Cloud) or not known at all; cost left out; review noted", () => {
    const waiting = buildPrintNotice({ ...base, status: "awaiting_task", hasUsage: false, gramsTotal: null, lines: [], cost: [] });
    expect(waiting.body).toBe("2 h 05 min\nGrams not known yet.");
    const sd = buildPrintNotice({ ...base, status: "needs_review", hasUsage: false, gramsTotal: null, lines: [], cost: [], durationMs: null });
    expect(sd.body).toBe("Grams not known.\nNeeds a check in SPOOLROOM.");
  });

  it("unbooked slots, partial prices, mixed currencies and many spools stay short", () => {
    const n = buildPrintNotice({
      ...base,
      status: "needs_review",
      cost: [
        { currency: "USD", cents: 360 },
        { currency: "EUR", cents: 20 },
      ],
      unpricedG: 12,
      lines: [
        ...base.lines,
        { slotLabel: "AMS 1 slot 4", grams: 5, spool: null, status: "unbooked" },
        ...Array.from({ length: 6 }, (_, i) => ({ slotLabel: `AMS 2 slot ${i}`, grams: 1, spool: { code: `S-01${i}0`, line: null, material: "PETG", colorName: "Blue" }, status: "booked" as const })),
      ],
    });
    const lines = n.body.split("\n");
    expect(lines[0]).toBe("2 h 05 min · 54 g · $3.60 + €0.20 of filament (12 g without a price)");
    expect(lines).toContain("5 g AMS 1 slot 4, no spool");
    expect(lines).toContain("+ 3 more");
    expect(lines.at(-1)).toBe("Needs a check in SPOOLROOM.");
  });
});

// ---------------------------------------------------------------------------
// When a print is announced (real printer sync domain, mocked Bambu Cloud)
// ---------------------------------------------------------------------------

const ENV = { SPOOLROOM_SECRETS_KEY: "4d".repeat(32) };
const T0 = 1_800_000_000_000;
const VAPID_ENV = {
  SPOOLROOM_VAPID_PUBLIC_KEY: `B${"A".repeat(86)}`,
  SPOOLROOM_VAPID_PRIVATE_KEY: "C".repeat(43),
  SPOOLROOM_VAPID_SUBJECT: "mailto:owner@example.com",
  APP_URL: "https://spoolroom.example.com",
};
const WEBHOOK = "https://discord.com/api/webhooks/123456789012345678/abcdefghijklmnopqrstuvwxyz_ABCDEFG-123";
const KEY = "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM";
const AUTH = "tBHItJI5svbpez7KI4CCXg";

let t: TestDb;
let clock: number;
let timers: { fn: () => void; ms: number; cancelled: boolean }[];
let routes: Record<string, FakeRoute>;
let cloud: ReturnType<typeof fakeCloud>;
let domain: PrinterSyncDomain;

beforeEach(() => {
  t = openTestDb();
  clock = T0;
  timers = [];
  routes = { "GET /v1/user-service/my/tasks": { json: { hits: [] } } };
  saveAccount(t.db, {
    email: "owner@example.test",
    uid: FAKE_UID,
    tokenCiphertext: encryptSecret(FAKE_TOKEN, loadSecretsKey(ENV)!, TOKEN_AAD),
    tokenObtainedAt: T0 - 1000,
    tokenExpiresAt: T0 + 80 * 86_400_000,
    devicesFetchedAt: T0,
  });
  cloud = fakeCloud(routes);
  const http = new BambuHttpClient({ baseUrl: "https://api.example.test", fetchImpl: cloud.fetchImpl, ledger: memoryLedger(), now: () => clock });
  domain = new PrinterSyncDomain({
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

/** Runs every armed timer once (the cloud task lookups), awaiting them. */
async function runTimers() {
  const due = timers.filter((x) => !x.cancelled);
  timers = [];
  for (const x of due) {
    clock += x.ms;
    x.fn();
  }
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

/** A P1S with an RFID Jade White spool (priced $20 / 1000 g) in slot 1 and a third-party Lilac in slot 4. */
function loadedPrinter() {
  const brand = createBrand(t.db, { name: "Bambu Lab", defaultEmptySpoolWeightG: 250 });
  const jade = createProduct(t.db, {
    brandId: brand.id,
    line: "PLA Basic",
    material: "PLA",
    colorName: "Jade White",
    storeHex: "#FFFFFF",
    bambuColorCode: "10100",
    bambuFilamentId: "GFA00",
    netWeightG: 1000,
    emptySpoolWeightG: 250,
  });
  const poly = createBrand(t.db, { name: "Polymaker", defaultEmptySpoolWeightG: 140 });
  const lilacProduct = createProduct(t.db, { brandId: poly.id, material: "PLA", colorName: "Lilac", storeHex: "#D357FE", netWeightG: 1000 });
  const [rfid] = createSpools(t.db, { productId: jade.id, status: "sealed", pricePaidCents: 2000 });
  const [lilac] = createSpools(t.db, { productId: lilacProduct.id, status: "open" });
  feed(p1sFull());
  const [setup] = listOpenPrompts(t.db, { kind: "printer_setup" });
  const printer = confirmPrinterSetup(t.db, { promptId: setup.id, printerId: null, name: "P1S" }, clock);
  feed(remainDrop(100));
  confirmClaim(t.db, { promptId: listOpenPrompts(t.db, { kind: "claim" })[0].id, spoolId: rfid.id }, clock);
  assignSpoolToSlot(t.db, { locationId: findSlotLocation(t.db, printer.id, 0, 3)!.id, spoolId: lilac.id }, clock);
  return { rfid, lilac };
}

const task = (over: Record<string, unknown> = {}) => ({
  id: 700001,
  deviceId: P1S_SERIAL,
  status: 2,
  title: "Cable clip",
  weight: 16.5,
  amsDetailMapping: [
    { ams: 0, weight: 12.5, filamentId: "GFA00", filamentType: "PLA" },
    { ams: 3, weight: 4, filamentId: "GFL99", filamentType: "PLA" },
  ],
  ...over,
});

const notified = () => t.db.select({ id: printerSyncPrintJobs.id, notifiedAt: printerSyncPrintJobs.notifiedAt }).from(printerSyncPrintJobs).all();

describe("when a print is announced", () => {
  it("waits for the booking, then sends once with grams per spool and the cost; never again after restarts or repeated ends", async () => {
    expect(collectPrintNotices(t.db, clock)).toEqual([]); // first run: the baseline
    const { rfid, lilac } = loadedPrinter();
    feed(printPrepare());
    feed(printRunning(30, 40, "0"));
    expect(collectPrintNotices(t.db, clock)).toEqual([]); // still printing
    feed(printRunning(60, 70, "3"));
    feed(printFinish());
    expect(collectPrintNotices(t.db, clock)).toEqual([]); // waiting for Bambu Cloud's grams

    routes["GET /v1/user-service/my/tasks"] = { json: { total: 1, hits: [task()] } };
    await runTimers();
    expect(listPrintJobs(t.db)[0].status).toBe("booked");

    const [notice] = collectPrintNotices(t.db, clock);
    const job = listPrintJobs(t.db)[0];
    expect(notice).toMatchObject({ jobId: job.id, outcome: "finished", title: "P1S finished: Cable clip", href: `/prints/${job.id}` });
    expect(notice.body.split("\n")).toEqual([
      "under a minute · 17 g · $0.25 of filament (4 g without a price)",
      `13 g ${rfid.code} PLA Basic Jade White`,
      `4 g ${lilac.code} PLA Lilac`,
    ]);
    expect(notified()).toEqual([{ id: job.id, notifiedAt: clock }]);

    // Again on the next tick, a repeated end report, a "restarted" domain: nothing more.
    expect(collectPrintNotices(t.db, clock + 60_000)).toEqual([]);
    feed(printFinish());
    expect(collectPrintNotices(t.db, clock + 120_000)).toEqual([]);
    // Read-only: the notification asked nothing of Bambu Cloud beyond the booking's one lookup.
    expect(cloud.calls.filter((c) => c.path === "/v1/user-service/my/tasks")).toHaveLength(1);
  });

  it("after 10 minutes without grams it sends what it knows: 'Grams not known yet.'", async () => {
    collectPrintNotices(t.db, clock);
    loadedPrinter();
    feed(printPrepare());
    feed(printRunning(40, 50, "0"));
    feed(printFailedResetPercent());
    const endedAt = listPrintJobs(t.db)[0].endedAt!;
    await runTimers(); // the cloud has no task yet: the job keeps waiting for the next lookup
    expect(listPrintJobs(t.db)[0].status).toBe("awaiting_task");
    expect(collectPrintNotices(t.db, endedAt + PRINT_NOTIFY_WAIT_MS - 1)).toEqual([]);
    const [notice] = collectPrintNotices(t.db, endedAt + PRINT_NOTIFY_WAIT_MS);
    expect(notice.title).toBe("P1S failed at 40 %: Cable clip");
    expect(notice.body).toMatch(/Grams not known yet\.$/);
    // The booking that comes later doesn't announce it a second time.
    routes["GET /v1/user-service/my/tasks"] = { json: { total: 1, hits: [task({ status: 3 })] } };
    await runTimers();
    expect(collectPrintNotices(t.db, clock + PRINT_NOTIFY_WAIT_MS)).toEqual([]);
  });

  it("no backlog: prints that ended before the first run or more than an hour ago are never announced", () => {
    const old = (endedAt: number, name: string) =>
      t.db
        .insert(printerSyncPrintJobs)
        .values({ serial: P1S_SERIAL, taskId: name, subtaskName: name, status: "booked", result: "FINISH", startedAt: endedAt - 3600_000, endedAt })
        .returning()
        .get();
    old(T0 - 5 * 60_000, "before the deploy");
    expect(collectPrintNotices(t.db, T0)).toEqual([]); // first run sets the baseline
    expect(t.db.select().from(appSettings).where(eq(appSettings.key, PRINT_NOTIFY_SINCE_KEY)).get()?.value).toBe(T0);
    expect(collectPrintNotices(t.db, T0 + 1000)).toEqual([]);

    // An end seen after the baseline but only looked at hours later (server down): skipped.
    old(T0 + 60_000, "during an outage");
    expect(collectPrintNotices(t.db, T0 + 60_000 + PRINT_NOTIFY_MAX_AGE_MS + 1)).toEqual([]);
    const fresh = old(T0 + 3 * 3600_000, "fresh");
    expect(collectPrintNotices(t.db, T0 + 3 * 3600_000 + 5000).map((n) => n.jobId)).toEqual([fresh.id]);
    expect(notified().filter((r) => r.notifiedAt !== null).map((r) => r.id)).toEqual([fresh.id]);
  });

  it("an end SPOOLROOM didn't see, or both channels off for that kind, sends nothing (and is settled for good)", () => {
    collectPrintNotices(t.db, T0);
    const unknown = t.db
      .insert(printerSyncPrintJobs)
      .values({ serial: P1S_SERIAL, taskId: "1", status: "needs_review", result: "UNKNOWN", startedAt: T0, endedAt: T0 + 1000 })
      .returning()
      .get();
    const finished = t.db
      .insert(printerSyncPrintJobs)
      .values({ serial: P1S_SERIAL, taskId: "2", status: "booked", result: "FINISH", startedAt: T0, endedAt: T0 + 2000 })
      .returning()
      .get();
    const failed = t.db
      .insert(printerSyncPrintJobs)
      .values({ serial: P1S_SERIAL, taskId: "3", status: "booked", result: "FAILED", lastPercent: 10, startedAt: T0, endedAt: T0 + 3000 })
      .returning()
      .get();
    const r = getAlertRoutes(t.db);
    setAlertRoutes(t.db, { push: { ...r.push, print_done: false }, discord: { ...r.discord, print_done: false } });
    expect(collectPrintNotices(t.db, T0 + 5000).map((n) => n.jobId)).toEqual([failed.id]);
    expect(notified().map((x) => [x.id, x.notifiedAt !== null])).toEqual([
      [unknown.id, true],
      [finished.id, true],
      [failed.id, true],
    ]);
  });

  it("routes saved before this feature read as push on, Discord off for prints", () => {
    t.db.insert(appSettings).values({ key: "alert_routes", value: { push: { stock: false, sync: true, spend: true, drying: true }, discord: { stock: true, sync: false, spend: true, drying: true } } }).run();
    expect(getAlertRoutes(t.db)).toEqual({
      push: { stock: false, sync: true, spend: true, drying: true, print_done: true, print_failed: true, print_runout: true, weekly: true, sale: true },
      discord: { stock: true, sync: false, spend: true, drying: true, print_done: false, print_failed: false, print_runout: false, weekly: false, sale: false },
    });
  });
});

// ---------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------

describe("delivering a print notice", () => {
  const notice = buildPrintNotice(base);
  const subscribe = (memberId: number | null, n = 1) =>
    savePushSubscription(t.db, { endpoint: `https://fcm.googleapis.com/fcm/send/${memberId ?? "owner"}-${n}`, keys: { p256dh: KEY, auth: AUTH } }, memberId, "Mozilla/5.0 (iPhone)");

  it("pushes to everyone's devices except people who turned print pushes off; Discord stays off by default", async () => {
    subscribe(null);
    subscribe(4);
    subscribe(5);
    saveDiscordWebhook(t.db, WEBHOOK);
    setPrintPushFor(t.db, 5, false);
    expect(printPushOnFor(t.db, 5)).toBe(false);
    expect(printPushOnFor(t.db, null)).toBe(true);
    const sender = vi.fn<PushSender>(async () => undefined);
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 204 }));
    const out = await deliverPrintNotice(t.db, notice, { env: VAPID_ENV, pushSender: sender, fetch: fetchImpl });
    expect(out).toEqual({ push: "sent (2 devices)", discord: "skipped" });
    expect(sender.mock.calls.map((c) => c[0].endpoint).sort()).toEqual(["https://fcm.googleapis.com/fcm/send/4-1", "https://fcm.googleapis.com/fcm/send/owner-1"]);
    expect(JSON.parse(sender.mock.calls[0][1])).toEqual({ title: "P1S finished: Benchy", body: notice.body, url: "/prints/7", tag: "print-7" });
    expect(fetchImpl).not.toHaveBeenCalled();

    // The owner turns themselves off, Discord on for finished prints.
    setPrintPushFor(t.db, null, false);
    setPrintPushFor(t.db, 5, true);
    expect(getPrintPushOff(t.db)).toEqual({ owner: true, members: [] });
    const r = getAlertRoutes(t.db);
    setAlertRoutes(t.db, { push: r.push, discord: { ...r.discord, print_done: true } });
    sender.mockClear();
    const out2 = await deliverPrintNotice(t.db, notice, { env: VAPID_ENV, pushSender: sender, fetch: fetchImpl });
    expect(out2).toEqual({ push: "sent (2 devices)", discord: "sent" });
    expect(sender.mock.calls.map((c) => c[0].endpoint).sort()).toEqual(["https://fcm.googleapis.com/fcm/send/4-1", "https://fcm.googleapis.com/fcm/send/5-1"]);
    const content = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).content as string;
    expect(content).toBe(`**P1S finished: Benchy**\n${notice.body}\nhttps://spoolroom.example.com/prints/7`);
  });

  it("a gone device (410) is removed, a failure is only reported, nothing throws; no keys = not configured", async () => {
    subscribe(null);
    const gone = vi.fn<PushSender>(async () => {
      throw Object.assign(new Error("gone"), { statusCode: 410 });
    });
    expect(await deliverPrintNotice(t.db, notice, { env: VAPID_ENV, pushSender: gone })).toEqual({ push: "no devices", discord: "skipped" });
    expect(t.db.select().from(pushSubscriptions).all()).toEqual([]);
    subscribe(null, 2);
    const broken = vi.fn<PushSender>(async () => {
      throw Object.assign(new Error("nope"), { statusCode: 500 });
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await deliverPrintNotice(t.db, notice, { env: VAPID_ENV, pushSender: broken })).toEqual({ push: "failed (HTTP 500)", discord: "skipped" });
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(await deliverPrintNotice(t.db, notice, { env: {}, pushSender: broken })).toEqual({ push: "push not configured", discord: "skipped" });
  });
});
