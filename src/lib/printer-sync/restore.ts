/**
 * Printer sync and an inventory restore (server-only). The JSON backup holds no printer-sync table,
 * and restoring it replaces spools and locations, reusing ids. Rows that cascade with spools
 * (slot assignments, RFID chips, AMS baselines) go by themselves; what refers to spools by id inside
 * JSON doesn't, so it is detached here, inside the restore's transaction:
 * - prints still running or waiting for their cloud grams lose their start snapshot (it named spool
 *   ids that may now be other spools) and become review items: nothing is booked to a wrong spool;
 * - open questions forget the spools they suggested (archived link, previous spool).
 * Tray readings stay: they describe the printer, not the inventory.
 */
import "server-only";
import type Database from "better-sqlite3";

export const RESTORE_REVIEW_REASON =
  "Your inventory was restored from a backup while this print was open, so SPOOLROOM can't tell which spools it used. Weigh them, or dismiss.";

export function detachPrinterSyncFromInventory(sqlite: Database.Database, now: number = Date.now()): void {
  const has = sqlite.prepare("select 1 from sqlite_master where type = 'table' and name = 'printer_sync_print_jobs'").get();
  if (!has) return;
  const open = sqlite
    .prepare("select id, serial, subtask_name, result, started_at, ended_at from printer_sync_print_jobs where status in ('running', 'awaiting_task')")
    .all() as { id: number; serial: string; subtask_name: string | null; result: string | null; started_at: number; ended_at: number | null }[];
  const update = sqlite.prepare(
    "update printer_sync_print_jobs set status = 'needs_review', review_reason = ?, snapshot = '[]', next_fetch_at = null, ended_at = coalesce(ended_at, ?), result = coalesce(result, 'UNKNOWN') where id = ?",
  );
  const prompt = sqlite.prepare(
    "insert or ignore into printer_sync_prompts (kind, status, serial, print_job_id, dedupe_key, payload) values ('print_review', 'open', ?, ?, ?, ?)",
  );
  for (const j of open) {
    update.run(RESTORE_REVIEW_REASON, now, j.id);
    prompt.run(
      j.serial,
      j.id,
      `print:${j.id}`,
      JSON.stringify({ reason: RESTORE_REVIEW_REASON, subtaskName: j.subtask_name, result: j.result ?? "UNKNOWN", startedAt: j.started_at, endedAt: j.ended_at ?? now }),
    );
  }
  sqlite
    .prepare(
      "update printer_sync_prompts set payload = json_remove(payload, '$.linkedSpoolId', '$.previousSpoolId', '$.archived') where status = 'open' and kind in ('claim', 'assign')",
    )
    .run();
}
