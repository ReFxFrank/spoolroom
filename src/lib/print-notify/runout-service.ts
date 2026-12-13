/**
 * Run-out warning mid-print: which warnings to send (server-only, synchronous, DB only).
 *
 * The alerts runner calls collectRunoutNotices() on its existing ticks (once a minute, and ~2 s after
 * printer sync changed something: a progress or remain report, a plan found), like print-done
 * notifications, so nothing here runs inside printer sync and nothing asks Bambu Cloud: the planned
 * grams come from the job (src/lib/printer-sync/runout-plan.ts) and the check is DB only
 * (src/lib/printer-sync/runout-check.ts).
 *
 * - Only running prints that started after the feature's baseline (app setting print_runout_since)
 *   with a known plan. The re-check stops when the print ends.
 * - Once per print per slot: the slot key goes into the job's plan (`warned`) and runout_warned_at is
 *   set, in one transaction, before anything is sent; a restart or another runner can't send it twice.
 * - Both channels off for print_runout: nothing is claimed (the owner may turn one on mid-print).
 * - A planned slot without a linked spool: one sync log line per print and slot, no warning.
 * Not an alert row (alerts.kind has an SQL CHECK; a new kind would be a table rebuild): no badge, no
 * list entry. Delivery: deliverRunoutNotice in src/lib/alerts/deliver.ts.
 */
import "server-only";
import { and, eq, isNotNull } from "drizzle-orm";
import { printerSyncPrintJobs } from "@/db/schema/printer-sync";
import type { DbLike } from "@/lib/inventory/db";
import { getAlertRoutes } from "@/lib/inventory/settings";
import { slotLabel } from "@/lib/printer-sync/ams-model";
import { checkRunout } from "@/lib/printer-sync/runout-check";
import { planOf, runoutBaseline } from "@/lib/printer-sync/runout-plan";
import { appendSyncLog } from "@/lib/printer-sync/store";
import { getPrintJob } from "@/lib/printer-sync/usage";
import { buildRunoutNotice, slotKeyOf, type RunoutNotice } from "./runout";

/** Most running prints looked at per run (a household has a few printers). */
const MAX_JOBS = 20;

/** Claims the warning for one slot of a print. False when it was claimed already. */
function claimSlot(db: DbLike, jobId: number, slotKey: string, now: number): boolean {
  return db.transaction((tx) => {
    const job = getPrintJob(tx, jobId);
    if (!job || job.status !== "running") return false;
    const plan = planOf(job);
    if (plan.state !== "known" || plan.warned.includes(slotKey)) return false;
    tx.update(printerSyncPrintJobs)
      .set({ planGramsJson: { ...plan, warned: [...plan.warned, slotKey] }, runoutWarnedAt: job.runoutWarnedAt ?? now })
      .where(eq(printerSyncPrintJobs.id, jobId))
      .run();
    return true;
  });
}

/** Writes "no spool linked" for a slot once per print. */
function noteUnknown(db: DbLike, jobId: number, slotKey: string, line: string, now: number): void {
  db.transaction((tx) => {
    const job = getPrintJob(tx, jobId);
    if (!job) return;
    const plan = planOf(job);
    if (plan.noted.includes(slotKey)) return;
    tx.update(printerSyncPrintJobs).set({ planGramsJson: { ...plan, noted: [...plan.noted, slotKey] } }).where(eq(printerSyncPrintJobs.id, jobId)).run();
    try {
      appendSyncLog(tx, { at: now, kind: "tray_change", serial: job.serial, detail: line });
    } catch {
      // a log line never blocks the check
    }
  });
}

/** Claims every run-out warning that is due and returns the notifications to send (possibly none). */
export function collectRunoutNotices(db: DbLike, now: number = Date.now()): RunoutNotice[] {
  const { since, created } = runoutBaseline(db, now);
  if (created) return [];
  const jobs = db
    .select()
    .from(printerSyncPrintJobs)
    .where(and(eq(printerSyncPrintJobs.status, "running"), isNotNull(printerSyncPrintJobs.planGramsJson)))
    .limit(MAX_JOBS)
    .all()
    .filter((j) => j.startedAt > since);
  if (!jobs.length) return [];
  const routes = getAlertRoutes(db);
  const on = routes.push.print_runout || routes.discord.print_runout;
  const out: RunoutNotice[] = [];
  for (const job of jobs) {
    const check = checkRunout(db, job);
    if (!check) continue;
    const plan = planOf(job);
    for (const slot of check.unknown) {
      const key = slotKeyOf(slot);
      if (!plan.noted.includes(key)) noteUnknown(db, job.id, key, `Run-out check: ${slotLabel(slot)} has no spool linked in SPOOLROOM; no warning for it`, now);
    }
    if (!on) continue;
    for (const line of check.lines) {
      if (!line.atRisk || plan.warned.includes(line.slotKey)) continue;
      if (!claimSlot(db, job.id, line.slotKey, now)) continue;
      out.push(
        buildRunoutNotice({
          jobId: job.id,
          printerName: check.printerName,
          slot: line.slot,
          spoolCode: line.spool.code,
          neededG: line.neededG,
          leftG: line.leftG,
          runoutPercent: line.runoutPercent,
          backup: line.backup,
        }),
      );
    }
  }
  return out;
}
