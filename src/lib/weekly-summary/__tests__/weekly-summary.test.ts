// Weekly summary: the schedule (local time, once per slot, missed window, minimum gap, baseline),
// the message (pure: push short, Discord longer, quiet week), what the week held on a real database
// (Stats' grams and spend rules, print history's cost of grams, low stock, runs out soonest,
// maintenance; sample data left out), the claim (exactly once, across "restarts" and two runners)
// and delivery with a fake push sender and a fake Discord. Third-party brands only. Never touches a
// push service, Discord, a printer or Bambu Cloud.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pushSubscriptions } from "@/db/schema/alerts";
import { appSettings } from "@/db/schema/inventory";
import { printerSyncPrintJobs } from "@/db/schema/printer-sync";
import { deliverWeeklySummary } from "@/lib/alerts/deliver";
import type { PushSender } from "@/lib/alerts/push";
import { saveDiscordWebhook, savePushSubscription } from "@/lib/alerts/service";
import { createPrinter } from "@/lib/inventory/locations";
import { createProduct, setStaple } from "@/lib/inventory/products";
import { createPurchase } from "@/lib/inventory/purchases";
import { getAlertRoutes, setAlertRoutes } from "@/lib/inventory/settings";
import { createSpools, setRemainingManually } from "@/lib/inventory/spools";
import { createTask } from "@/lib/maintenance/service";
import { loadSampleData } from "@/lib/sample-data/service";
import { openTestDb, type TestDb } from "../../../../test/db/test-db";
import { buildWeeklySummary, isQuietWeek, type WeeklySummaryInput } from "../message";
import { decideWeekly, hourText, latestSlot, MIN_GAP_MS, MISSED_WINDOW_MS, nextSlot, scheduleText, slotKey, WEEK_MS } from "../schedule";
import {
  collectWeeklySummary,
  gatherWeeklySummary,
  getWeeklyState,
  saveWeeklySchedule,
  setWeeklyPushFor,
  WEEKLY_STATE_KEY,
  weeklyPushOnFor,
  weeklySummaryNow,
} from "../service";

const DAY = 86_400_000;
const HOUR = 3_600_000;
/** Local time (the server's TZ), like the app. 2026-12-13 is a Sunday. */
const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();
const SUN = { day: 0, hour: 18 };

// ---------------------------------------------------------------------------
// Schedule (pure)
// ---------------------------------------------------------------------------

describe("schedule", () => {
  it("finds the latest and next Sunday 18:00 in local time; keys are local dates", () => {
    expect(latestSlot(SUN, at(2026, 12, 13, 18, 0)).getTime()).toBe(at(2026, 12, 13, 18));
    expect(latestSlot(SUN, at(2026, 12, 13, 17, 59)).getTime()).toBe(at(2026, 12, 6, 18));
    expect(latestSlot(SUN, at(2026, 12, 16, 9)).getTime()).toBe(at(2026, 12, 13, 18));
    expect(nextSlot(SUN, at(2026, 12, 16, 9)).getTime()).toBe(at(2026, 12, 20, 18));
    expect(latestSlot({ day: 2, hour: 9 }, at(2027, 1, 1, 12)).getTime()).toBe(at(2026, 12, 29, 9)); // across the new year
    expect(slotKey(new Date(at(2027, 1, 3, 18)))).toBe("2027-01-03");
    expect(scheduleText(SUN)).toBe("Sundays at 6 pm");
    expect([0, 9, 12, 23].map(hourText)).toEqual(["midnight", "9 am", "noon", "11 pm"]);
  });

  it("baseline first, then once per slot; a missed slot only within 12 h; never two within 4 days", () => {
    const sun = at(2026, 12, 13, 18);
    expect(decideWeekly(null, SUN, sun + 60_000)).toEqual({ action: "baseline", key: "2026-12-13" });
    const state = { lastKey: "2026-12-06", lastSentAt: at(2026, 12, 6, 18) };
    expect(decideWeekly(state, SUN, sun - 60_000)).toEqual({ action: "wait" });
    expect(decideWeekly(state, SUN, sun + 60_000)).toEqual({ action: "send", key: "2026-12-13", slotAt: sun });
    expect(decideWeekly({ ...state, lastKey: "2026-12-13" }, SUN, sun + 2 * HOUR)).toEqual({ action: "wait" });
    expect(decideWeekly(state, SUN, sun + MISSED_WINDOW_MS - 1000).action).toBe("send");
    expect(decideWeekly(state, SUN, sun + MISSED_WINDOW_MS + 1000)).toEqual({ action: "skip", key: "2026-12-13", reason: "missed" });
    // Sent Sunday, then moved to Tuesday 9 am: Tuesday's slot is too soon after Sunday's.
    const sent = { lastKey: "2026-12-13", lastSentAt: sun };
    expect(decideWeekly(sent, { day: 2, hour: 9 }, at(2026, 12, 15, 9, 1))).toEqual({ action: "skip", key: "2026-12-15", reason: "too_soon" });
    expect(at(2026, 12, 18, 18, 1) - sun).toBeGreaterThan(MIN_GAP_MS);
    expect(decideWeekly(sent, { day: 5, hour: 18 }, at(2026, 12, 18, 18, 1)).action).toBe("send"); // moved to Friday: 5 days later is fine
  });
});

// ---------------------------------------------------------------------------
// The message (pure)
// ---------------------------------------------------------------------------

const week: WeeklySummaryInput = {
  from: at(2026, 12, 6, 18),
  to: at(2026, 12, 13, 18),
  prints: {
    total: 12,
    finished: 11,
    failed: 1,
    printing: 0,
    topModels: [
      { name: "Benchy", englishName: null, count: 4 },
      { name: "厨房手机支架", englishName: "Kitchen Phone Stand", count: 3 },
      { name: "Hook", englishName: null, count: 1 },
    ],
  },
  usedG: 640.4,
  filamentCost: [{ currency: "USD", cents: 840 }],
  unpricedG: 0,
  spent: [{ currency: "USD", cents: 5400 }],
  low: [
    { label: "Polymaker PETG Teal", detail: "0 sealed, 1 in use · keep 1" },
    { label: "Textured PEI", detail: "0 spares · keep 1" },
    { label: "PLA Matte Charcoal · any brand", detail: "320 g of 500 g" },
  ],
  runningOut: [{ label: "Sunlu PLA Grey", daysLeft: 9.6 }],
  maintenance: [
    { title: "Clean the nozzle wiper", target: "Workshop", state: "overdue", hours: 12.4 },
    { title: "Check belt tension", target: "Workshop", state: "due_soon", hours: 20 },
  ],
};

describe("weekly summary message", () => {
  it("push: a title with prints and grams, a few short lines, lists cut with + N more; taps open Home", () => {
    const n = buildWeeklySummary(week);
    expect(n.title).toBe("Your week: 12 prints, 640 g");
    expect(n.body.split("\n")).toEqual([
      "11 finished, 1 failed · Benchy ×4, 厨房手机支架 · Kitchen Phone Stand ×3 + 1 more",
      "$8.40 of filament · $54.00 spent on orders",
      "Low: Polymaker PETG Teal, Textured PEI + 1 more",
      "Runs out first: Sunlu PLA Grey, about 9 days left",
      "Upkeep: Clean the nozzle wiper (Workshop) overdue + 1 more",
    ]);
    expect(n).toMatchObject({ href: "/", tag: "weekly-summary", quiet: false });
  });

  it("Discord: the same parts, one line per item", () => {
    const d = buildWeeklySummary(week).discordBody.split("\n");
    expect(d[0]).toBe("Dec 6 to Dec 13");
    expect(d).toContain("Prints: 11 finished, 1 failed");
    expect(d).toContain("- Benchy ×4");
    expect(d).toContain("Filament used: 640 g, $8.40 of filament");
    expect(d).toContain("Spent on orders: $54.00");
    expect(d).toContain("- Textured PEI: 0 spares · keep 1");
    expect(d).toContain("- Sunlu PLA Grey: about 9 days left");
    expect(d).toContain("- Clean the nozzle wiper (Workshop): overdue by 12 h");
    expect(d).toContain("- Check belt tension (Workshop): due in 20 h");
  });

  it("stays short with long lists and other currencies", () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ label: `Brand ${i} PETG Color with a long name ${i}`, detail: "0 sealed · keep 2" }));
    const n = buildWeeklySummary({ ...week, low: many, filamentCost: [{ currency: "USD", cents: 840 }, { currency: "EUR", cents: 120 }], unpricedG: 55 });
    expect(n.body).toContain("Low: Brand 0 PETG Color with a long name 0, Brand 1 PETG Color with a long name 1 + 38 more");
    expect(n.body).toContain("$8.40 + €1.20 of filament (55 g without a price)");
    expect(n.body.length).toBeLessThanOrEqual(480);
    expect(n.discordBody).toContain("- + 32 more");
    expect(n.discordBody.length).toBeLessThanOrEqual(1600);
  });

  it("titles without prints or grams, and the quiet week", () => {
    const empty: WeeklySummaryInput = { ...week, prints: { total: 0, finished: 0, failed: 0, printing: 0, topModels: [] }, usedG: 0, filamentCost: [], spent: [], low: [], runningOut: [], maintenance: [] };
    expect(isQuietWeek(empty)).toBe(true);
    expect(buildWeeklySummary(empty)).toMatchObject({ title: "Your week in SPOOLROOM", body: "A quiet week: nothing printed, nothing low, nothing due.", quiet: true });
    expect(buildWeeklySummary({ ...empty, usedG: 120 }).title).toBe("Your week: 120 g used");
    expect(buildWeeklySummary({ ...empty, prints: { ...empty.prints, total: 1, printing: 1 } }).title).toBe("Your week: 1 print");
    expect(isQuietWeek({ ...empty, maintenance: week.maintenance })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// On a real database
// ---------------------------------------------------------------------------

let t: TestDb;
beforeEach(() => {
  t = openTestDb();
});
afterEach(() => t.close());

const NOW = at(2026, 12, 13, 18, 1);
const ago = (days: number) => new Date(NOW - days * DAY);

function job(name: string | null, startedAt: number, result: "FINISH" | "FAILED" | null) {
  t.db
    .insert(printerSyncPrintJobs)
    .values({ serial: "01P00A000000001", subtaskName: name, status: result ? "booked" : "running", result, startedAt, endedAt: result ? startedAt + HOUR : null })
    .run();
}

function seedWeek() {
  // Polymaker PETG Teal: one spool bought 40 days ago for $20.00 (2 cents a gram), used steadily.
  const teal = createProduct(t.db, { brandName: "Polymaker", material: "PETG", colorName: "Teal", storeHex: "#1E8C93", netWeightG: 1000 });
  const order = createPurchase(t.db, { vendor: "Polymaker store", orderedAt: ago(40), totalCents: 2000 });
  const [spool] = createSpools(t.db, { productId: teal.id, status: "open", purchaseId: order.id }, ago(40));
  for (const [days, grams] of [[30, 800], [20, 600], [2, 300]] as const) setRemainingManually(t.db, { spoolId: spool.id, remainingG: grams }, ago(days));
  // An unpriced spool: 50 g this week without a price.
  const grey = createProduct(t.db, { brandName: "Sunlu", material: "PLA", colorName: "Grey", storeHex: "#8A8D8F", netWeightG: 1000 });
  const [loose] = createSpools(t.db, { productId: grey.id, status: "open" }, ago(3));
  setRemainingManually(t.db, { spoolId: loose.id, remainingG: 950 }, ago(1));
  // An order this week, and an older one that doesn't count.
  createPurchase(t.db, { vendor: "Amazon", orderedAt: ago(2), totalCents: 2599 });
  createPurchase(t.db, { vendor: "Amazon", orderedAt: ago(9), totalCents: 999 });
  // A staple with nothing sealed.
  const black = createProduct(t.db, { brandName: "Elegoo", material: "PLA", colorName: "Black", storeHex: "#111111", netWeightG: 1000 });
  setStaple(t.db, black.id, true, { minSealed: 1 });
  // Prints this week (and one before it).
  job("Benchy", NOW - 2 * DAY, "FINISH");
  job("benchy ", NOW - 1 * DAY, "FINISH");
  job("Hook", NOW - 3 * DAY, "FAILED");
  job("Old", NOW - 8 * DAY, "FINISH");
  // A maintenance job past its interval on a printer added by hand.
  const printer = createPrinter(t.db, { name: "Workshop", model: "P1S" });
  createTask(t.db, { printerId: printer.id, title: "Clean the nozzle wiper", intervalHours: 10, hoursSinceDone: 12 }, null, NOW - DAY);
  return { teal, grey, black };
}

describe("what the week held", () => {
  it("counts prints, grams and their cost like Stats and print history, spend, low stock, runs out soonest and upkeep", () => {
    seedWeek();
    const w = gatherWeeklySummary(t.db, NOW);
    expect(w.prints).toEqual({ total: 3, finished: 2, failed: 1, printing: 0, topModels: [{ name: "Benchy", englishName: null, count: 2 }, { name: "Hook", englishName: null, count: 1 }] });
    expect(w.usedG).toBe(350);
    expect(w.filamentCost).toEqual([{ currency: "USD", cents: 600 }]);
    expect(w.unpricedG).toBe(50);
    expect(w.spent).toEqual([{ currency: "USD", cents: 2599 }]);
    expect(w.low).toEqual([{ label: "Elegoo PLA Black", detail: "0 sealed · keep 1" }]);
    // 700 g in 30 days, 300 g left: about 12 days.
    expect(w.runningOut).toHaveLength(1);
    expect(w.runningOut[0].label).toBe("Polymaker PETG Teal");
    expect(w.runningOut[0].daysLeft).toBeCloseTo(300 / (700 / 30), 5);
    expect(w.maintenance).toEqual([{ title: "Clean the nozzle wiper", target: "Workshop", state: "overdue", hours: 2 }]);
    const n = weeklySummaryNow(t.db, NOW);
    expect(n.title).toBe("Your week: 3 prints, 350 g");
    expect(n.body).toContain("$6.00 of filament (50 g without a price) · $25.99 spent on orders");
  });

  it("leaves sample data out: a database with only sample data has a quiet week", () => {
    expect(loadSampleData(t.db, NOW - 1000).status).toBe("loaded");
    const w = gatherWeeklySummary(t.db, NOW);
    expect(w).toMatchObject({ usedG: 0, filamentCost: [], spent: [], low: [], runningOut: [], maintenance: [] });
    expect(w.prints.total).toBe(0);
    expect(isQuietWeek(w)).toBe(true);
  });
});

describe("sending it once a week", () => {
  const state = () => getWeeklyState(t.db);

  it("baseline first, then exactly once per Sunday, across restarts and two runners; a late restart within 12 h still sends", () => {
    seedWeek();
    expect(collectWeeklySummary(t.db, at(2026, 12, 13, 17))).toBeNull(); // first look: baseline
    expect(state()).toEqual({ lastKey: "2026-12-06", lastSentAt: null });
    expect(collectWeeklySummary(t.db, at(2026, 12, 13, 17, 59))).toBeNull();
    const sent = collectWeeklySummary(t.db, at(2026, 12, 13, 18, 0));
    expect(sent).toMatchObject({ title: "Your week: 3 prints, 350 g", quiet: false });
    // The same tick from a second runner, a restart a minute later: nothing more.
    expect(collectWeeklySummary(t.db, at(2026, 12, 13, 18, 0))).toBeNull();
    expect(collectWeeklySummary(t.db, at(2026, 12, 13, 18, 1))).toBeNull();
    expect(state()).toEqual({ lastKey: "2026-12-13", lastSentAt: at(2026, 12, 13, 18) });
    // Server down over the next Sunday evening, back at 05:00 Monday (11 h late): still sent once.
    expect(collectWeeklySummary(t.db, at(2026, 12, 21, 5))).not.toBeNull();
    expect(collectWeeklySummary(t.db, at(2026, 12, 21, 5, 1))).toBeNull();
  });

  it("a slot missed by more than 12 h is skipped, never sent in a burst", () => {
    seedWeek();
    collectWeeklySummary(t.db, at(2026, 12, 13, 17)); // baseline
    expect(collectWeeklySummary(t.db, at(2027, 1, 4, 9))).toBeNull(); // three weeks later, Monday morning
    expect(state()).toEqual({ lastKey: "2027-01-03", lastSentAt: null });
    expect(collectWeeklySummary(t.db, at(2027, 1, 10, 18, 0))).not.toBeNull();
  });

  it("a schedule change right after a send waits for the next slot; the switches off or a quiet week claim the slot and send nothing", () => {
    seedWeek();
    collectWeeklySummary(t.db, at(2026, 12, 13, 17));
    expect(collectWeeklySummary(t.db, at(2026, 12, 13, 18))).not.toBeNull();
    saveWeeklySchedule(t.db, { day: 2, hour: 9 });
    expect(() => saveWeeklySchedule(t.db, { day: 2, hour: 24 })).toThrow(/day and an hour/);
    expect(collectWeeklySummary(t.db, at(2026, 12, 15, 9, 1))).toBeNull(); // Tuesday: too soon
    expect(state()?.lastKey).toBe("2026-12-15");
    expect(collectWeeklySummary(t.db, at(2026, 12, 22, 9, 1))).not.toBeNull();

    const r = getAlertRoutes(t.db);
    setAlertRoutes(t.db, { push: { ...r.push, weekly: false }, discord: { ...r.discord, weekly: false } });
    expect(collectWeeklySummary(t.db, at(2026, 12, 29, 9, 1))).toBeNull();
    expect(state()?.lastKey).toBe("2026-12-29");
  });

  it("a quiet week sends nothing (but counts as handled)", () => {
    collectWeeklySummary(t.db, at(2026, 12, 13, 17));
    expect(collectWeeklySummary(t.db, at(2026, 12, 13, 18, 1))).toBeNull();
    expect(state()).toEqual({ lastKey: "2026-12-13", lastSentAt: at(2026, 12, 13, 18, 1) });
  });

  it("a malformed state reads as the first look again (baseline, no send)", () => {
    t.db.insert(appSettings).values({ key: WEEKLY_STATE_KEY, value: "nonsense" }).run();
    seedWeek();
    expect(collectWeeklySummary(t.db, at(2026, 12, 13, 18, 1))).toBeNull();
    expect(state()?.lastKey).toBe("2026-12-13");
  });

  it("covers the 7 days before the send", () => {
    expect(WEEK_MS).toBe(7 * DAY);
    seedWeek();
    expect(gatherWeeklySummary(t.db, NOW)).toMatchObject({ from: NOW - WEEK_MS, to: NOW });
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

describe("delivering the weekly summary", () => {
  const notice = buildWeeklySummary(week);
  const subscribe = (memberId: number | null) =>
    savePushSubscription(t.db, { endpoint: `https://fcm.googleapis.com/fcm/send/${memberId ?? "owner"}`, keys: { p256dh: KEY, auth: AUTH } }, memberId, "Mozilla/5.0 (iPhone)");
  const info = () => vi.spyOn(console, "info").mockImplementation(() => {});

  it("pushes to everyone who didn't turn it off; Discord off by default, the longer text when on", async () => {
    const log = info();
    subscribe(null);
    subscribe(4);
    subscribe(5);
    saveDiscordWebhook(t.db, WEBHOOK);
    setWeeklyPushFor(t.db, 5, false);
    expect(weeklyPushOnFor(t.db, 5)).toBe(false);
    expect(weeklyPushOnFor(t.db, null)).toBe(true);
    const sender = vi.fn<PushSender>(async () => undefined);
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 204 }));
    expect(await deliverWeeklySummary(t.db, notice, { env: VAPID_ENV, pushSender: sender, fetch: fetchImpl })).toEqual({ push: "sent (2 devices)", discord: "skipped" });
    expect(sender.mock.calls.map((c) => c[0].endpoint).sort()).toEqual(["https://fcm.googleapis.com/fcm/send/4", "https://fcm.googleapis.com/fcm/send/owner"]);
    expect(JSON.parse(sender.mock.calls[0][1])).toEqual({ title: notice.title, body: notice.body, url: "/", tag: "weekly-summary" });
    expect(fetchImpl).not.toHaveBeenCalled();

    const r = getAlertRoutes(t.db);
    setAlertRoutes(t.db, { push: { ...r.push, weekly: false }, discord: { ...r.discord, weekly: true } });
    sender.mockClear();
    expect(await deliverWeeklySummary(t.db, notice, { env: VAPID_ENV, pushSender: sender, fetch: fetchImpl })).toEqual({ push: "skipped", discord: "sent" });
    expect(sender).not.toHaveBeenCalled();
    const content = JSON.parse((fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1].body as string).content as string;
    expect(content).toBe(`**${notice.title}**\n${notice.discordBody}\nhttps://spoolroom.example.com/`);
    expect(content.length).toBeLessThan(2000);
    log.mockRestore();
  });

  it("the owner's test goes to the owner's devices only, whatever the switches, never Discord", async () => {
    subscribe(null);
    subscribe(4);
    saveDiscordWebhook(t.db, WEBHOOK);
    setWeeklyPushFor(t.db, null, false);
    const r = getAlertRoutes(t.db);
    setAlertRoutes(t.db, { push: { ...r.push, weekly: false }, discord: { ...r.discord, weekly: true } });
    const sender = vi.fn<PushSender>(async () => undefined);
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 204 }));
    expect(await deliverWeeklySummary(t.db, notice, { env: VAPID_ENV, pushSender: sender, fetch: fetchImpl }, { ownerTest: true })).toEqual({ push: "sent (1 device)", discord: "skipped" });
    expect(sender.mock.calls.map((c) => c[0].endpoint)).toEqual(["https://fcm.googleapis.com/fcm/send/owner"]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("a gone device is removed, failures are reported, nothing throws; no keys = not configured", async () => {
    const log = info();
    subscribe(null);
    const gone = vi.fn<PushSender>(async () => {
      throw Object.assign(new Error("gone"), { statusCode: 410 });
    });
    expect(await deliverWeeklySummary(t.db, notice, { env: VAPID_ENV, pushSender: gone })).toEqual({ push: "no devices", discord: "skipped" });
    expect(t.db.select().from(pushSubscriptions).all()).toEqual([]);
    subscribe(null);
    const broken = vi.fn<PushSender>(async () => {
      throw Object.assign(new Error("nope"), { statusCode: 500 });
    });
    expect(await deliverWeeklySummary(t.db, notice, { env: VAPID_ENV, pushSender: broken })).toEqual({ push: "failed (HTTP 500)", discord: "skipped" });
    expect(await deliverWeeklySummary(t.db, notice, { env: {}, pushSender: broken })).toEqual({ push: "push not configured", discord: "skipped" });
    log.mockRestore();
  });
});
