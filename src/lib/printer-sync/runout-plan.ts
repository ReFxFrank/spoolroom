/**
 * Run-out warning, printer sync side (server-only): a running print's planned grams per slot.
 *
 * The owner's decision (2026-12-13): besides the lookups after a print ends (tasks.ts), SPOOLROOM may read
 * the Bambu Cloud task list (GET /v1/user-service/my/tasks, the existing client) after a print starts:
 * at most PLAN_LOOKUP_AT_MS.length (3) tries, 20 s, 60 s and 120 s after the start, once per print,
 * through withCloudAccess as an automatic caller (honest identity, the shared 60 / hour cap, cooldowns
 * respected). A refused or blocked cloud, a cooldown, the cap or no token just skips that try; there is
 * never a retry loop. Nothing is ever sent to the printers (MQTT stays subscribe-only plus the
 * allowlisted status request in request-allowlist.ts, untouched).
 *
 * What a running task carries (ha-bambulab reads the running task right after a start for its
 * "print weight" sensors; OpenBambuAPI cloud-http.md): status 4, `weight` (the slicer's total) and
 * usually `amsDetailMapping` with the slicer's grams per flat slot (ams-model.ts decodeFlatSlot: 0..15
 * AMS slots, 16..23 AMS HT, 254/255 the external spool). Coded for both cases:
 * - per-slot weights: the plan (source "cloud");
 * - only a total: used only when the slicer mapped exactly one slot at the start (source
 *   "cloud_total"), else
 * - fallback: the newest FINISHED print of the same model (print history's modelKey) on the same
 *   printer, booked whole (factor 1) on exactly the slots this print uses now (the slicer's mapping,
 *   else the slots seen active so far) (source "past_print"); otherwise SPOOLROOM gives up quietly
 *   (a sync log line, no warning). Grams are never invented.
 * A try without a task id to match (SD card prints, firmware that sends task_id "0" until RUNNING)
 * sends nothing; the last try goes to the fallback.
 *
 * Only prints that started after the feature's baseline (app setting print_runout_since, written at
 * the first start) are looked at, so a deploy never looks up prints already running. The state lives
 * on the job (plan_grams_json): tries made, the plan, warned slots. A restart resumes the tries left
 * in the 2-minute window; past it only the DB-only fallback runs.
 */
import "server-only";
import { and, desc, eq, ne } from "drizzle-orm";
import { appSettings } from "@/db/schema/inventory";
import { printerSyncPrintJobs, type PrintRunoutPlan } from "@/db/schema/printer-sync";
import type { DbLike } from "@/lib/inventory/db";
import { describeUnexpectedError } from "@/lib/inventory/errors";
import { modelKey } from "@/lib/prints/models";
import { parseRunoutPlan, pendingPlan, sameSlotSet } from "@/lib/print-notify/runout";
import { decodeFlatSlot, slotLabel, type SlotRef } from "./ams-model";
import { isPrinterSyncError, withCloudAccess, type AuthDeps } from "./auth";
import { isBambuCloudError } from "./cloud-http";
import { jobSlots } from "./print-slots";
import { appendSyncLog } from "./store";
import { matchCloudTask, TASK_LOOKUP_LIMIT } from "./tasks";
import { getPrintJob, listPrintUsage, type PrintJob } from "./usage";

/** When each plan lookup runs, counted from the print's start. Bounded: no 4th try. */
export const PLAN_LOOKUP_AT_MS = [20_000, 60_000, 120_000] as const;
export const MAX_PLAN_LOOKUPS = PLAN_LOOKUP_AT_MS.length;
/** Past the last try plus this, a resumed plan never calls the cloud (only the DB-only fallback). */
export const PLAN_LOOKUP_GRACE_MS = 60_000;
/** App setting: epoch ms of the feature's first start on this database (earlier prints are never looked at). */
export const RUNOUT_SINCE_KEY = "print_runout_since";

export type PlanLookupOutcome =
  | { kind: "known"; plan: PrintRunoutPlan }
  | { kind: "none"; reason: string }
  /** Try again at `at` (the next scheduled try). */
  | { kind: "retry"; at: number; reason: string }
  /** Nothing to do (not running, already decided, another lookup ran). */
  | { kind: "skipped" };

// ---------------------------------------------------------------------------
// Baseline
// ---------------------------------------------------------------------------

/** The baseline, or null before the feature first started on this database. */
export function readRunoutBaseline(db: DbLike): number | null {
  const v = db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, RUNOUT_SINCE_KEY)).get()?.value;
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/**
 * The baseline; written as `now` when missing (prints that started before it are never looked at).
 * Called at the printer sync domain's start and by the alerts runner, never per print.
 */
export function runoutBaseline(db: DbLike, now: number): { since: number; created: boolean } {
  const v = readRunoutBaseline(db);
  if (v !== null) return { since: v, created: false };
  db.insert(appSettings).values({ key: RUNOUT_SINCE_KEY, value: now }).onConflictDoNothing().run();
  return { since: readRunoutBaseline(db) ?? now, created: true };
}

/** A running print that started after the baseline (no baseline yet: none is). */
export function runoutEligible(db: DbLike, job: Pick<PrintJob, "status" | "startedAt">): boolean {
  if (job.status !== "running") return false;
  const since = readRunoutBaseline(db);
  return since !== null && job.startedAt > since;
}

// ---------------------------------------------------------------------------
// Plan state on the job
// ---------------------------------------------------------------------------

function savePlan(db: DbLike, jobId: number, plan: PrintRunoutPlan): void {
  db.update(printerSyncPrintJobs).set({ planGramsJson: plan }).where(eq(printerSyncPrintJobs.id, jobId)).run();
}

/** The job's plan, a fresh pending one when it has none yet. */
export function planOf(job: Pick<PrintJob, "planGramsJson">): PrintRunoutPlan {
  return parseRunoutPlan(job.planGramsJson) ?? pendingPlan();
}

/**
 * When the next plan lookup for this job should run (epoch ms), or null when none is due: not
 * eligible, decided already, or every try made. Stores a pending plan on the job the first time.
 */
export function nextPlanLookupAt(db: DbLike, jobId: number): number | null {
  const job = getPrintJob(db, jobId);
  if (!job || !runoutEligible(db, job)) return null;
  const plan = parseRunoutPlan(job.planGramsJson);
  if (plan && plan.state !== "pending") return null;
  if (!plan) savePlan(db, jobId, pendingPlan());
  const tries = plan?.tries ?? 0;
  if (tries >= MAX_PLAN_LOOKUPS) return null;
  return job.startedAt + PLAN_LOOKUP_AT_MS[tries];
}

/** Running jobs whose plan is still pending (to resume after a restart). */
export function listPendingPlanJobs(db: DbLike): PrintJob[] {
  const since = readRunoutBaseline(db);
  if (since === null) return [];
  return db
    .select()
    .from(printerSyncPrintJobs)
    .where(eq(printerSyncPrintJobs.status, "running"))
    .all()
    .filter((j) => j.startedAt > since && (parseRunoutPlan(j.planGramsJson)?.state ?? "pending") === "pending");
}

function log(db: DbLike, serial: string, detail: string, at: number): void {
  try {
    // "tray_change", not "http": the http kind feeds the hourly cap (the client's own ledger
    // records the real call).
    appendSyncLog(db, { at, kind: "tray_change", serial, detail: `Run-out check: ${detail}`.slice(0, 300) });
  } catch {
    // never break a lookup over a log line
  }
}

function decide(db: DbLike, job: PrintJob, plan: PrintRunoutPlan, outcome: { known: true; source: NonNullable<PrintRunoutPlan["source"]>; slots: PrintRunoutPlan["slots"]; pastJobId?: number | null } | { known: false; reason: string }, at: number): PlanLookupOutcome {
  if (outcome.known) {
    const next: PrintRunoutPlan = { ...plan, state: "known", source: outcome.source, slots: outcome.slots, pastJobId: outcome.pastJobId ?? null, reason: null, decidedAt: at };
    savePlan(db, job.id, next);
    const where = outcome.slots.map((s) => `${Math.round(s.grams)} g in ${slotLabel(s)}`).join(", ");
    const from = outcome.source === "past_print" ? "the last finished print of the same model" : "Bambu Cloud";
    log(db, job.serial, `planned grams from ${from} (${where})`, at);
    return { kind: "known", plan: next };
  }
  savePlan(db, job.id, { ...plan, state: "none", source: null, slots: [], reason: outcome.reason.slice(0, 300), decidedAt: at });
  log(db, job.serial, `${outcome.reason}; no warning for this print`, at);
  return { kind: "none", reason: outcome.reason };
}

// ---------------------------------------------------------------------------
// Fallback: the newest finished print of the same model
// ---------------------------------------------------------------------------

/** Slots this print uses now: the slicer's mapping at the start, else the slots seen active so far. */
export function slotsInUse(job: Pick<PrintJob, "snapshot" | "timeline">): SlotRef[] {
  const mapped = job.snapshot.filter((s) => s.mapped === true).map((s) => ({ unit: s.unit, tray: s.tray }));
  return mapped.length ? mapped : jobSlots(job);
}

/** The plan from a past print, or why there is none (DB only). */
export function pastPrintPlan(db: DbLike, job: PrintJob): { slots: PrintRunoutPlan["slots"]; pastJobId: number } | { reason: string } {
  const key = modelKey(job.subtaskName);
  if (!key) return { reason: "the print has no name to find an earlier print of it" };
  const past = db
    .select()
    .from(printerSyncPrintJobs)
    .where(and(eq(printerSyncPrintJobs.serial, job.serial), eq(printerSyncPrintJobs.status, "booked"), eq(printerSyncPrintJobs.result, "FINISH"), ne(printerSyncPrintJobs.id, job.id)))
    .orderBy(desc(printerSyncPrintJobs.endedAt), desc(printerSyncPrintJobs.id))
    .limit(200)
    .all()
    .find((j) => modelKey(j.subtaskName) === key);
  if (!past) return { reason: "Bambu Cloud gave no grams per slot and this model wasn't printed to the end here before" };
  const lines = listPrintUsage(db, past.id).filter((l) => l.grams > 0);
  if (!lines.length || lines.some((l) => l.factor !== 1)) return { reason: "the last finished print of this model has no whole grams per slot" };
  const now = slotsInUse(job);
  const pastSlots = lines.map((l) => ({ unit: l.unitIndex, tray: l.trayIndex }));
  if (!sameSlotSet(now, pastSlots)) return { reason: "the last finished print of this model used other slots" };
  return { slots: lines.map((l) => ({ unit: l.unitIndex, tray: l.trayIndex, grams: l.grams })), pastJobId: past.id };
}

function fallback(db: DbLike, job: PrintJob, plan: PrintRunoutPlan, why: string, at: number): PlanLookupOutcome {
  const past = pastPrintPlan(db, job);
  if ("reason" in past) return decide(db, job, plan, { known: false, reason: `${why}; ${past.reason}` }, at);
  return decide(db, job, plan, { known: true, source: "past_print", slots: past.slots, pastJobId: past.pastJobId }, at);
}

// ---------------------------------------------------------------------------
// One lookup
// ---------------------------------------------------------------------------

/**
 * One plan lookup for a running print. Pass the Db itself (the HTTP call is awaited). The caller arms
 * the next try on `retry`.
 */
export async function lookupRunningPlan(db: DbLike, jobId: number, deps: AuthDeps = {}): Promise<PlanLookupOutcome> {
  const now = deps.now ?? Date.now;
  const job = getPrintJob(db, jobId);
  if (!job || !runoutEligible(db, job)) return { kind: "skipped" };
  const current = planOf(job);
  if (current.state !== "pending" || current.tries >= MAX_PLAN_LOOKUPS) return { kind: "skipped" };
  const plan: PrintRunoutPlan = { ...current, tries: current.tries + 1 };
  savePlan(db, jobId, plan);
  const last = plan.tries >= MAX_PLAN_LOOKUPS;
  const nextAt = last ? null : job.startedAt + PLAN_LOOKUP_AT_MS[plan.tries];
  const retryOr = (why: string): PlanLookupOutcome => (nextAt === null ? fallback(db, job, plan, why, now()) : { kind: "retry", at: nextAt, reason: why });

  if (now() > job.startedAt + PLAN_LOOKUP_AT_MS[MAX_PLAN_LOOKUPS - 1] + PLAN_LOOKUP_GRACE_MS) {
    // Resumed long after the start (server was down): no cloud call any more.
    return fallback(db, job, plan, "Bambu Cloud wasn't asked (too long after the start)", now());
  }
  if (!job.taskId && !job.subtaskId) return retryOr("the print has no task id to look up in Bambu Cloud");

  let hits: unknown[];
  try {
    hits = await withCloudAccess(db, (http, token) => http.getTasks(token, { deviceId: job.serial, limit: TASK_LOOKUP_LIMIT }), deps);
  } catch (e) {
    if (isPrinterSyncError(e)) return fallback(db, job, plan, "Bambu Cloud can't be asked right now", now());
    if (isBambuCloudError(e)) {
      if (e.kind === "blocked" || e.kind === "unauthorized" || e.kind === "client_error") return fallback(db, job, plan, `Bambu Cloud refused the lookup (${e.kind})`, now());
      // Cooldown, cap, outage: this try is skipped; the next scheduled one may go through.
      return retryOr(`Bambu Cloud lookup skipped (${e.kind})`);
    }
    console.error(`[printer-sync] run-out plan lookup failed: ${describeUnexpectedError(e)}`);
    return retryOr("unexpected error");
  }

  // The print may have ended, or another lookup decided, while the request was in flight.
  const fresh = getPrintJob(db, jobId);
  if (!fresh || fresh.status !== "running") return { kind: "skipped" };
  const freshPlan = planOf(fresh);
  if (freshPlan.state !== "pending") return { kind: "skipped" };
  const task = matchCloudTask(hits, fresh);
  if (!task || task.status !== 4) return retryOr(task ? "Bambu Cloud doesn't list the print as running yet" : "Bambu Cloud doesn't list the print yet");

  const perSlot: PrintRunoutPlan["slots"] = [];
  for (const m of task.amsDetailMapping) {
    if (!(m.weightG > 0)) continue;
    const slot = decodeFlatSlot(m.ams);
    if (!slot) continue;
    const same = perSlot.find((s) => s.unit === slot.unit && s.tray === slot.tray);
    if (same) same.grams += m.weightG;
    else perSlot.push({ unit: slot.unit, tray: slot.tray, grams: m.weightG });
  }
  if (perSlot.length) return decide(db, fresh, freshPlan, { known: true, source: "cloud", slots: perSlot }, now());
  const mapped = fresh.snapshot.filter((s) => s.mapped === true);
  if (task.weightG !== null && task.weightG > 0 && mapped.length === 1) {
    return decide(db, fresh, freshPlan, { known: true, source: "cloud_total", slots: [{ unit: mapped[0].unit, tray: mapped[0].tray, grams: task.weightG }] }, now());
  }
  return fallback(db, fresh, freshPlan, "Bambu Cloud gave no grams per slot for the running print", now());
}
