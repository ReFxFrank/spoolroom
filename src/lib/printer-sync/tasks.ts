/**
 * Bambu Cloud task lookup for per-print grams (server-only). The owner's decision: GET
 * /v1/user-service/my/tasks once per FINISH / FAILED transition, matched by task id, with bounded
 * retries (15 s, 30 s, 1, 2, 5 and 10 min; ha-bambulab's schedule, because the cloud can still list
 * the previous job or have no weight yet). The owner's decision 2026-12-13 adds one more bounded use: at
 * most 3 lookups in the first ~2 minutes after a print starts, once per print, for the run-out
 * warning's planned grams (runout-plan.ts). Never on a timer otherwise. Every call goes through
 * withCloudAccess (honest identity, shared 60 / hour cap, Cloudflare and 401/403 handling in
 * cloud-http.ts / auth.ts). A blocked or refused cloud, no token, or the last try without a match
 * turns the print into a "needs review" item; it is never retried in a loop.
 */
import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { printerSyncPrintJobs } from "@/db/schema/printer-sync";
import type { DbLike } from "@/lib/inventory/db";
import { describeUnexpectedError } from "@/lib/inventory/errors";
import { isPrinterSyncError, withCloudAccess, type AuthDeps } from "./auth";
import { isBambuCloudError } from "./cloud-http";
import { appendSyncLog } from "./store";
import { bookPrintJob, getPrintJob, markNeedsReview, type BookingResult, type CloudTask, type PrintJob } from "./usage";

/** Delay before lookup n (1-based) after the print ended / the previous try. Bounded: no 7th try. */
export const TASK_LOOKUP_DELAYS_MS = [15_000, 30_000, 60_000, 120_000, 300_000, 600_000] as const;
export const MAX_TASK_LOOKUPS = TASK_LOOKUP_DELAYS_MS.length;
/** Hits asked for per lookup (newest first). */
export const TASK_LOOKUP_LIMIT = 10;

// ---------------------------------------------------------------------------
// Parsing (lenient: unknown keys ignored, numbers may arrive as strings)
// ---------------------------------------------------------------------------

const num = z.preprocess((v) => (typeof v === "string" && v.trim() !== "" ? Number(v) : v), z.number().finite()).optional().catch(undefined);
const str = z.preprocess((v) => (typeof v === "number" ? String(v) : v), z.string()).optional().catch(undefined);

const mappingSchema = z.object({ ams: num, weight: num, filamentId: str, filamentType: str }).loose();

const taskSchema = z
  .object({
    id: str,
    status: num,
    weight: num,
    title: str,
    designTitle: str,
    amsDetailMapping: z.array(z.unknown()).optional().catch(undefined),
  })
  .loose();

/** One my/tasks hit as booking needs it, or null when it has no id. */
export function parseCloudTask(raw: unknown): CloudTask | null {
  const r = taskSchema.safeParse(raw);
  if (!r.success || !r.data.id || !/^\d{1,20}$/.test(r.data.id.trim())) return null;
  const mapping: CloudTask["amsDetailMapping"] = [];
  for (const m of r.data.amsDetailMapping ?? []) {
    const e = mappingSchema.safeParse(m);
    if (!e.success || e.data.ams === undefined || e.data.weight === undefined) continue;
    if (!Number.isInteger(e.data.ams) || e.data.ams < 0 || !(e.data.weight >= 0) || e.data.weight > 100_000) continue;
    mapping.push({ ams: e.data.ams, weightG: e.data.weight, filamentId: e.data.filamentId ?? null, filamentType: e.data.filamentType ?? null });
  }
  const weight = r.data.weight !== undefined && r.data.weight >= 0 && r.data.weight <= 100_000 ? r.data.weight : null;
  return {
    id: r.data.id.trim(),
    status: r.data.status ?? null,
    weightG: weight,
    title: (r.data.title ?? r.data.designTitle ?? null)?.slice(0, 120) ?? null,
    amsDetailMapping: mapping,
  };
}

/** The hit for a job: same id as the MQTT task_id (newer firmware) or subtask_id. */
export function matchCloudTask(hits: readonly unknown[], job: Pick<PrintJob, "taskId" | "subtaskId">): CloudTask | null {
  const ids = [job.taskId, job.subtaskId].filter((v): v is string => Boolean(v));
  if (!ids.length) return null;
  for (const raw of hits) {
    const t = parseCloudTask(raw);
    if (t && ids.includes(t.id)) return t;
  }
  return null;
}

/** A task that can be booked: finished or failed, with some grams. Status 4 (running) waits. */
function bookable(t: CloudTask): boolean {
  if (t.status === 4) return false;
  return t.amsDetailMapping.some((m) => m.weightG > 0) || (t.weightG !== null && t.weightG > 0);
}

// ---------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------

export type LookupOutcome =
  | { kind: "booked"; result: BookingResult }
  | { kind: "needs_review"; reason: string }
  | { kind: "retry"; at: number; reason: string }
  /** Nothing to do (not awaiting a lookup any more, or another lookup is running). */
  | { kind: "skipped" };

export type LookupDeps = AuthDeps;

function log(db: DbLike, serial: string, detail: string, at: number): void {
  try {
    appendSyncLog(db, { at, kind: "http", serial, detail: detail.slice(0, 300) });
  } catch {
    // logging must never break booking
  }
}

/**
 * One lookup for a print awaiting its cloud task. Books it when the task is there; otherwise
 * schedules the next try (returned as `retry.at`, the caller arms the timer) or, after the last one,
 * puts the print in review. Pass the Db itself (not a transaction): the HTTP call is awaited.
 */
export async function lookupPrintTask(db: DbLike, jobId: number, deps: LookupDeps = {}): Promise<LookupOutcome> {
  const now = deps.now ?? Date.now;
  const job = getPrintJob(db, jobId);
  if (!job || job.status !== "awaiting_task") return { kind: "skipped" };
  const attempt = job.fetchAttempts + 1;
  db.update(printerSyncPrintJobs).set({ fetchAttempts: attempt }).where(eq(printerSyncPrintJobs.id, jobId)).run();

  const retryOrReview = (why: string, retryAt?: number | null): LookupOutcome => {
    const at = now();
    if (attempt >= MAX_TASK_LOOKUPS) {
      const reason = `Bambu Cloud didn't give the grams for this print after ${attempt} tries (${why}). Weigh the spools it used, or dismiss.`;
      markNeedsReview(db, jobId, reason, at, { lastFetchError: why.slice(0, 300) });
      return { kind: "needs_review", reason };
    }
    const next = Math.max(at + TASK_LOOKUP_DELAYS_MS[attempt], retryAt ?? 0);
    db.update(printerSyncPrintJobs).set({ nextFetchAt: next, lastFetchError: why.slice(0, 300) }).where(eq(printerSyncPrintJobs.id, jobId)).run();
    return { kind: "retry", at: next, reason: why };
  };

  let hits: unknown[];
  try {
    hits = await withCloudAccess(db, (http, token) => http.getTasks(token, { deviceId: job.serial, limit: TASK_LOOKUP_LIMIT }), deps);
  } catch (e) {
    const at = now();
    if (isPrinterSyncError(e)) {
      const reason = `SPOOLROOM couldn't ask Bambu Cloud for this print's grams: ${e.message}`;
      markNeedsReview(db, jobId, reason, at, { lastFetchError: e.reason });
      return { kind: "needs_review", reason };
    }
    if (isBambuCloudError(e)) {
      log(db, job.serial, `Print task lookup failed (${e.kind}${e.status ? ` ${e.status}` : ""})`, at);
      if (e.kind === "blocked" || e.kind === "unauthorized" || e.kind === "client_error") {
        const reason = `Bambu Cloud refused the print task lookup (${e.message}). Weigh the spools this print used, or dismiss.`;
        markNeedsReview(db, jobId, reason, at, { lastFetchError: e.kind });
        return { kind: "needs_review", reason };
      }
      return retryOrReview(e.kind, e.retryAt);
    }
    console.error(`[printer-sync] print task lookup failed: ${describeUnexpectedError(e)}`);
    return retryOrReview("unexpected error");
  }

  // The job may have been dismissed while the request was in flight.
  const fresh = getPrintJob(db, jobId);
  if (!fresh || fresh.status !== "awaiting_task") return { kind: "skipped" };
  const task = matchCloudTask(hits, fresh);
  if (!task) return retryOrReview("task not listed yet");
  if (!bookable(task)) return retryOrReview(task.status === 4 ? "task still running in the cloud" : "no grams yet");
  const result = bookPrintJob(db, jobId, task, now());
  return { kind: "booked", result };
}
