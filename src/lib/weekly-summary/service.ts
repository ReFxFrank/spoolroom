/**
 * Weekly summary (server-only, synchronous, db first): what the week held, and whether it is time
 * to send it. Rules in docs/how-it-works.md "Weekly summary".
 *
 * - Driven by the alerts runner's minute tick (src/lib/alerts/runner.ts); never inside a request.
 * - Exactly once per scheduled slot: the slot key is claimed in an IMMEDIATE transaction on the app
 *   setting weekly_summary_state before anything is sent (two runners or a restart can't send twice;
 *   a crash between the claim and the send loses that week's summary rather than repeating it).
 * - First look on a database is a quiet baseline; a missed slot is sent only within 12 h; never two
 *   within 4 days (src/lib/weekly-summary/schedule.ts).
 * - A quiet week (nothing printed, used, spent, low, running out or due) sends nothing.
 * - Sample data never shows up: sample spools, purchases, products, hotend / plate specs and
 *   maintenance jobs are left out (sample data writes no print jobs), so a database holding only
 *   sample data has a quiet week.
 * - Reads only what SPOOLROOM already stores: no printer or Bambu Cloud request.
 */
import "server-only";
import { and, eq, gte, inArray, isNull, lt, sql } from "drizzle-orm";
import { brands, products, spools } from "@/db/schema/inventory";
import { printerSyncPrintJobs } from "@/db/schema/printer-sync";
import { reorderAlerts } from "@/lib/accessories/service";
import { getPushOff, pushOnFor, readSettingValue, setPushFor, writeSettingValue, type PushOff } from "@/lib/alerts/push-choice";
import { daysLeftAt, usageRate } from "@/lib/forecast/logic";
import { loadUseSamples } from "@/lib/forecast/service";
import type { DbLike } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import { productLabel } from "@/lib/inventory/product-search";
import { IN_STOCK_STATUSES } from "@/lib/inventory/queries";
import { getAlertRoutes, getSettings, setWeeklySummarySchedule } from "@/lib/inventory/settings";
import { listLowStapleGroups } from "@/lib/inventory/staple-groups";
import { listLowStock } from "@/lib/inventory/summary";
import { dueSummary } from "@/lib/maintenance/service";
import { addMoney, gramsCostCents, moneyList, type MoneySum } from "@/lib/prints/cost";
import { modelKey, printDisplayName, printOutcome } from "@/lib/prints/models";
import { loadPrintSpools } from "@/lib/prints/service";
import { getSampleManifest } from "@/lib/sample-data/service";
import { stapleDetail, stapleGroupDetail } from "@/lib/shopping/logic";
import { spendInWindow, usesAt } from "@/lib/stats/service";
import { englishFor } from "@/lib/translate/detect";
import { loadEnglishNames } from "@/lib/translate/service";
import { buildWeeklySummary, type WeeklySummaryInput, type WeeklySummaryNotice } from "./message";
import { decideWeekly, isValidSchedule, WEEK_MS, type WeeklyDecision, type WeeklySchedule, type WeeklyState } from "./schedule";

/** App setting: the latest slot handled and when a summary last went out. */
export const WEEKLY_STATE_KEY = "weekly_summary_state";
/** App setting: who turned the weekly summary off for themselves ({ owner: boolean, members: number[] }). */
export const WEEKLY_PUSH_OFF_KEY = "weekly_push_off";

/** "Runs out soonest" lists only what lasts fewer days than this at the recent pace (SPOOLROOM's own choice). */
export const RUNS_OUT_SOON_DAYS = 30;
/** At most this many in "Runs out soonest". */
export const RUNS_OUT_MAX = 3;
/** Most printed models named. */
export const TOP_MODELS = 3;

// ---------------------------------------------------------------------------
// What the week held
// ---------------------------------------------------------------------------

interface SampleIds {
  spools: Set<number>;
  purchases: Set<number>;
  products: Set<number>;
  specKeys: Set<string>;
  tasks: Set<number>;
}

function sampleIds(db: DbLike): SampleIds {
  const m = getSampleManifest(db);
  return {
    spools: new Set(m?.ids.spools ?? []),
    purchases: new Set(m?.ids.purchases ?? []),
    products: new Set(m?.ids.products ?? []),
    specKeys: new Set(m?.ids.accessorySpecKeys ?? []),
    tasks: new Set(m?.ids.maintenanceTasks ?? []),
  };
}

function capitalize(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

function printsOfWeek(db: DbLike, from: number, to: number): WeeklySummaryInput["prints"] {
  const jobs = db
    .select({
      subtaskName: printerSyncPrintJobs.subtaskName,
      status: printerSyncPrintJobs.status,
      result: printerSyncPrintJobs.result,
      cloudStatus: printerSyncPrintJobs.cloudStatus,
    })
    .from(printerSyncPrintJobs)
    .where(and(gte(printerSyncPrintJobs.startedAt, from), lt(printerSyncPrintJobs.startedAt, to)))
    .all();
  let finished = 0;
  let failed = 0;
  let printing = 0;
  const models = new Map<string, { raw: string | null; name: string; count: number }>();
  for (const j of jobs) {
    const o = printOutcome(j);
    if (o === "finished") finished++;
    else if (o === "failed") failed++;
    else if (o === "printing") printing++;
    const key = modelKey(j.subtaskName);
    const m = models.get(key) ?? { raw: j.subtaskName, name: printDisplayName(j.subtaskName), count: 0 };
    m.count++;
    models.set(key, m);
  }
  const english = jobs.length ? loadEnglishNames(db) : new Map<string, string>();
  const topModels = [...models.values()]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, TOP_MODELS)
    .map((m) => ({ name: m.name, englishName: englishFor(english, m.raw), count: m.count }));
  return { total: jobs.length, finished, failed, printing, topModels };
}

/** Products on hand (sealed, open, loaded) that run out soonest at the recent pace. */
function runningOut(db: DbLike, now: number, skip: ReadonlySet<number>): WeeklySummaryInput["runningOut"] {
  const rows = db
    .select({
      productId: products.id,
      brandName: brands.name,
      line: products.line,
      material: products.material,
      colorName: products.colorName,
      grams: sql<number>`coalesce(sum(${spools.remainingG}), 0)`,
    })
    .from(spools)
    .innerJoin(products, eq(spools.productId, products.id))
    .innerJoin(brands, eq(products.brandId, brands.id))
    .where(and(inArray(spools.status, IN_STOCK_STATUSES), isNull(products.archivedAt)))
    .groupBy(products.id)
    .all()
    .filter((r) => !skip.has(r.productId) && Number(r.grams) > 0);
  if (rows.length === 0) return [];
  const samples = loadUseSamples(db, rows.map((r) => r.productId));
  const out: { label: string; daysLeft: number }[] = [];
  for (const r of rows) {
    const days = daysLeftAt(Number(r.grams), usageRate(samples.get(r.productId) ?? [], now));
    if (days === null || days >= RUNS_OUT_SOON_DAYS) continue;
    out.push({ label: productLabel(r), daysLeft: days });
  }
  return out.sort((a, b) => a.daysLeft - b.daysLeft || a.label.localeCompare(b.label)).slice(0, RUNS_OUT_MAX);
}

/** Everything the summary says about the 7 days before `now`. Read-only. */
export function gatherWeeklySummary(db: DbLike, now: number = Date.now()): WeeklySummaryInput {
  const from = now - WEEK_MS;
  const sample = sampleIds(db);
  const appCurrency = getSettings(db).currency;

  // Grams used (Stats' walk) and what they cost (print history's cost of grams, rounded once).
  const uses = usesAt(db).filter((u) => u.at >= from && u.at < now && !sample.spools.has(u.spoolId));
  const spoolsById = loadPrintSpools(db, uses.map((u) => u.spoolId), appCurrency);
  const cost: MoneySum = new Map();
  let usedG = 0;
  let unpricedG = 0;
  for (const u of uses) {
    usedG += u.grams;
    const spoolCost = spoolsById.get(u.spoolId)?.cost ?? null;
    const cents = gramsCostCents(u.grams, spoolCost);
    if (cents === null || !spoolCost) unpricedG += u.grams;
    else addMoney(cost, spoolCost.currency, cents);
  }

  // What is low (the same lists as Home, Shopping and the alerts).
  const lowProducts = listLowStock(db, now).filter((p) => !sample.products.has(p.productId));
  const lowGroups = listLowStapleGroups(db, now);
  const low = [
    ...lowProducts.map((p) => ({ label: p.label, detail: stapleDetail(p) })),
    ...lowGroups.map((g) => ({ label: g.label, detail: stapleGroupDetail(g) })),
    ...reorderAlerts(db, now)
      .filter((g) => !sample.specKeys.has(g.specKey))
      .map((g) => {
        const have = g.inStock.length;
        return { label: capitalize(g.title), detail: `${have} spare${have === 1 ? "" : "s"} · keep ${g.minInStock ?? 1}` };
      }),
  ];
  const listed = new Set<number>([...sample.products, ...lowProducts.map((p) => p.productId), ...lowGroups.flatMap((g) => g.products.map((p) => p.productId))]);

  const maintenance = dueSummary(db, now)
    .items.filter((t) => !sample.tasks.has(t.id) && (t.state === "overdue" || t.state === "due_soon"))
    .map((t) => ({
      title: t.title,
      target: t.targetName,
      state: t.state as "overdue" | "due_soon",
      hours: t.state === "overdue" ? Math.max(0, t.usedHours - t.intervalHours) : Math.max(0, t.intervalHours - t.usedHours),
    }));

  return {
    from,
    to: now,
    prints: printsOfWeek(db, from, now),
    usedG: Math.round(usedG * 10) / 10,
    filamentCost: moneyList(cost, appCurrency).filter((m) => m.cents !== 0),
    unpricedG: Math.round(unpricedG * 10) / 10,
    spent: spendInWindow(db, { start: new Date(from), end: new Date(now) }, { skipPurchaseIds: sample.purchases, skipSpoolIds: sample.spools }),
    low,
    runningOut: runningOut(db, now, listed),
    maintenance,
  };
}

/** The summary as it would go out now (the test button and the scheduled send). */
export function weeklySummaryNow(db: DbLike, now: number = Date.now()): WeeklySummaryNotice {
  return buildWeeklySummary(gatherWeeklySummary(db, now));
}

// ---------------------------------------------------------------------------
// When to send
// ---------------------------------------------------------------------------

/** What was handled so far; null before the first look on this database (or anything malformed). */
export function getWeeklyState(db: DbLike): WeeklyState | null {
  const v = readSettingValue(db, WEEKLY_STATE_KEY) as Partial<WeeklyState> | null | undefined;
  if (!v || typeof v.lastKey !== "string") return null;
  return { lastKey: v.lastKey, lastSentAt: typeof v.lastSentAt === "number" && Number.isFinite(v.lastSentAt) ? v.lastSentAt : null };
}

export function getWeeklySchedule(db: DbLike): WeeklySchedule {
  return getSettings(db).weekly_summary;
}

/**
 * Claims the current slot when it is due and returns the summary to send (null: not time yet,
 * baseline, missed, both channels off for the summary, or a quiet week). The claim is stored before
 * the summary is built, so it is never sent twice.
 */
export function collectWeeklySummary(db: DbLike, now: number = Date.now()): WeeklySummaryNotice | null {
  const schedule = getWeeklySchedule(db);
  // Most ticks: nothing to do, decided without taking the write lock.
  if (decideWeekly(getWeeklyState(db), schedule, now).action === "wait") return null;
  const decision = db.transaction(
    (tx): WeeklyDecision => {
      const state = getWeeklyState(tx);
      const d = decideWeekly(state, schedule, now);
      if (d.action === "wait") return d;
      writeSettingValue(tx, WEEKLY_STATE_KEY, { lastKey: d.key, lastSentAt: d.action === "send" ? now : (state?.lastSentAt ?? null) } satisfies WeeklyState);
      return d;
    },
    { behavior: "immediate" },
  );
  if (decision.action !== "send") return null;
  const routes = getAlertRoutes(db);
  if (!routes.push.weekly && !routes.discord.weekly) return null;
  const notice = weeklySummaryNow(db, now);
  return notice.quiet ? null : notice;
}

/**
 * The owner moved the day or hour: saved, and if the new schedule's latest slot is still in its
 * window it will go out on the next tick unless one went out in the last 4 days.
 */
export function saveWeeklySchedule(db: DbLike, schedule: unknown): WeeklySchedule {
  if (!isValidSchedule(schedule)) throw new InventoryError("invalid", "Pick a day and an hour.");
  return setWeeklySummarySchedule(db, { day: schedule.day, hour: schedule.hour });
}

// ---------------------------------------------------------------------------
// Each person's own choice (push devices are per person)
// ---------------------------------------------------------------------------

export function getWeeklyPushOff(db: DbLike): PushOff {
  return getPushOff(db, WEEKLY_PUSH_OFF_KEY);
}

/** True when this person (member id, null = the owner) gets the weekly summary on their devices. */
export function weeklyPushOnFor(db: DbLike, memberId: number | null): boolean {
  return pushOnFor(db, WEEKLY_PUSH_OFF_KEY, memberId);
}

export function setWeeklyPushFor(db: DbLike, memberId: number | null, on: boolean): void {
  setPushFor(db, WEEKLY_PUSH_OFF_KEY, memberId, on);
}
