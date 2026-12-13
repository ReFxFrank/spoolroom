/**
 * Print-done notifications (server-only, synchronous, db first): which ended prints to announce, and
 * each person's own "print pushes" choice.
 *
 * - Trigger: a print job printer sync recorded as ended (FINISH or FAILED; Bambu reports a cancel as
 *   FAILED). The alerts runner calls collectPrintNotices() every minute and ~2 s after printer sync
 *   changes something, so this never runs inside printer sync and can't break it.
 * - Wait for the grams: a job is announced once its booking settled (booked, in review or dismissed),
 *   or PRINT_NOTIFY_WAIT_MS (10 min) after its end, whichever comes first; then it says what is known
 *   ("Grams not known yet." if Bambu Cloud still hadn't answered). The cloud lookups run 15 s, 45 s,
 *   1:45, 3:45 and 8:45 after the end, so the wait covers all but the last one (18:45).
 * - Exactly once per job: notified_at is set in the same statement that claims the job
 *   (UPDATE ... WHERE notified_at IS NULL), before anything is sent. Restarts, reconnects, repeated
 *   end reports and two runners can't announce a print twice; a crash between the claim and the send
 *   loses that one notification rather than repeating it.
 * - No backlog burst: only prints that ended after this feature first ran on the database (app
 *   setting print_notify_since, set on the first run) and within the last PRINT_NOTIFY_MAX_AGE_MS
 *   (1 h). Older ends (before the deploy, during a long outage) are never announced.
 * - End not seen (result UNKNOWN: it ended while SPOOLROOM wasn't connected) is not announced.
 * - Manual printers have no print jobs and sample data writes none, so neither ever sends anything.
 */
import "server-only";
import { and, asc, eq, gte, isNotNull, isNull } from "drizzle-orm";
import { printerSyncPrintJobs } from "@/db/schema/printer-sync";
import { appSettings } from "@/db/schema/inventory";
import type { DbLike } from "@/lib/inventory/db";
import { getAlertRoutes } from "@/lib/inventory/settings";
import { printOutcome } from "@/lib/prints/models";
import { getPrintDetail } from "@/lib/prints/service";
import { buildPrintNotice, type PrintNotice } from "./message";

/** How long after a print's end SPOOLROOM waits for its grams before announcing it anyway. */
export const PRINT_NOTIFY_WAIT_MS = 10 * 60_000;
/** Prints that ended longer ago than this are never announced (no burst after an outage). */
export const PRINT_NOTIFY_MAX_AGE_MS = 60 * 60_000;
/** Most prints claimed per run (two printers rarely end more than a couple at once). */
const MAX_PER_RUN = 20;

/** App setting: epoch ms of the first run on this database (prints that ended before it are never announced). */
export const PRINT_NOTIFY_SINCE_KEY = "print_notify_since";
/** App setting: who turned print pushes off for themselves ({ owner: boolean, members: number[] }). */
export const PRINT_PUSH_OFF_KEY = "print_push_off";

/** Job statuses after which nothing more will be booked automatically. */
const SETTLED = new Set(["booked", "needs_review", "dismissed"]);

function readSetting(db: DbLike, key: string): unknown {
  return db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, key)).get()?.value;
}

function writeSetting(db: DbLike, key: string, value: unknown): void {
  db.insert(appSettings)
    .values({ key, value })
    .onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date() } })
    .run();
}

/** The first-run moment, set now when missing (returns null on that first run: nothing is announced). */
function sinceOrStart(db: DbLike, now: number): number | null {
  const v = readSetting(db, PRINT_NOTIFY_SINCE_KEY);
  if (typeof v === "number" && Number.isFinite(v)) return v;
  writeSetting(db, PRINT_NOTIFY_SINCE_KEY, now);
  return null;
}

function claim(db: DbLike, jobId: number, now: number): boolean {
  return (
    db
      .update(printerSyncPrintJobs)
      .set({ notifiedAt: now })
      .where(and(eq(printerSyncPrintJobs.id, jobId), isNull(printerSyncPrintJobs.notifiedAt)))
      .run().changes === 1
  );
}

/**
 * Claims every ended print that is due and returns the notifications to send (possibly none).
 * Prints decided without a notification (end not seen, both channels off for its kind) are claimed
 * too, so they are never looked at again.
 */
export function collectPrintNotices(db: DbLike, now: number = Date.now()): PrintNotice[] {
  const since = sinceOrStart(db, now);
  if (since === null) return [];
  const from = Math.max(since, now - PRINT_NOTIFY_MAX_AGE_MS);
  const candidates = db
    .select({
      id: printerSyncPrintJobs.id,
      status: printerSyncPrintJobs.status,
      result: printerSyncPrintJobs.result,
      cloudStatus: printerSyncPrintJobs.cloudStatus,
      endedAt: printerSyncPrintJobs.endedAt,
    })
    .from(printerSyncPrintJobs)
    .where(and(isNotNull(printerSyncPrintJobs.endedAt), gte(printerSyncPrintJobs.endedAt, from), isNull(printerSyncPrintJobs.notifiedAt)))
    .orderBy(asc(printerSyncPrintJobs.endedAt), asc(printerSyncPrintJobs.id))
    .limit(MAX_PER_RUN)
    .all();
  if (candidates.length === 0) return [];
  const routes = getAlertRoutes(db);
  const out: PrintNotice[] = [];
  for (const job of candidates) {
    if (job.status === "running") continue;
    const outcome = printOutcome(job);
    if (outcome !== "finished" && outcome !== "failed") {
      claim(db, job.id, now); // end not seen: nothing to say
      continue;
    }
    if (!SETTLED.has(job.status) && now - (job.endedAt ?? now) < PRINT_NOTIFY_WAIT_MS) continue; // grams may still come
    const group = outcome === "finished" ? "print_done" : "print_failed";
    if (!routes.push[group] && !routes.discord[group]) {
      claim(db, job.id, now);
      continue;
    }
    const detail = getPrintDetail(db, job.id);
    if (!detail || !claim(db, job.id, now)) continue;
    out.push(
      buildPrintNotice({
        id: detail.id,
        printerName: detail.printerName,
        name: detail.name,
        englishName: detail.englishName,
        outcome,
        status: detail.status,
        lastPercent: detail.lastPercent,
        durationMs: detail.durationMs,
        hasUsage: detail.hasUsage,
        gramsTotal: detail.gramsTotal,
        lines: detail.lines.map((l) => ({ slotLabel: l.slotLabel, grams: l.grams, spool: l.spool, status: l.status })),
        cost: detail.cost,
        unpricedG: detail.unpricedG,
      }),
    );
  }
  return out;
}

// ---------------------------------------------------------------------------
// Each person's own choice (push devices are per person)
// ---------------------------------------------------------------------------

export interface PrintPushOff {
  owner: boolean;
  members: number[];
}

/** Who turned print pushes off for themselves. Anything malformed reads as "nobody". */
export function getPrintPushOff(db: DbLike): PrintPushOff {
  const v = readSetting(db, PRINT_PUSH_OFF_KEY) as Partial<PrintPushOff> | null | undefined;
  const members = Array.isArray(v?.members) ? v.members.filter((n): n is number => Number.isInteger(n) && n > 0) : [];
  return { owner: v?.owner === true, members: [...new Set(members)] };
}

/** True when this person (member id, null = the owner) gets print pushes on their devices. */
export function printPushOnFor(db: DbLike, memberId: number | null): boolean {
  const off = getPrintPushOff(db);
  return memberId === null ? !off.owner : !off.members.includes(memberId);
}

/** One person's own switch (the caller passes actorMemberId of the signed-in person). */
export function setPrintPushFor(db: DbLike, memberId: number | null, on: boolean): void {
  db.transaction((tx) => {
    const off = getPrintPushOff(tx);
    if (memberId === null) off.owner = !on;
    else off.members = on ? off.members.filter((id) => id !== memberId) : [...new Set([...off.members, memberId])];
    writeSetting(tx, PRINT_PUSH_OFF_KEY, off);
  });
}
