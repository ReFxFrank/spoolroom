/**
 * Alerts runner (Phase 6, server-only), started once from src/instrumentation.ts:
 * - evaluates shortly after start (that first run on a database is the quiet baseline), then once a
 *   minute (time-based conditions: a Bambu sign-in running out, sync down for 15 minutes, a new month);
 * - listens to the printer sync change bus and evaluates ~2 s after a report changed something or
 *   a print was booked (a slot load can open a sealed spool), so a printer-made drop shows within
 *   one sync. Read-only: it never touches the MQTT side;
 * - queues delivery of whatever is pending after each run;
 * - announces prints that ended (print-done notifications, src/lib/print-notify) on the same ticks:
 *   once a minute and ~2 s after a print ended or was booked;
 * - warns about a running print that may run out of filament (src/lib/print-notify/runout-service.ts)
 *   on the same ticks: once a minute and ~2 s after a progress or remain report or a plan found;
 * - sends the weekly summary (src/lib/weekly-summary) when its slot comes round (checked every tick).
 * Never throws and never crashes the server.
 */
import "server-only";
import type { DbLike } from "@/lib/inventory/db";
import { describeUnexpectedError } from "@/lib/inventory/errors";
import { subscribePrinterSync, type PrinterSyncChange } from "@/lib/printer-sync/status";
import { collectRunoutNotices } from "@/lib/print-notify/runout-service";
import { collectPrintNotices } from "@/lib/print-notify/service";
import { collectWeeklySummary } from "@/lib/weekly-summary/service";
import { configureAlertDelivery, queuePrintNotices, queueRunoutNotices, queueWeeklySummary, scheduleAlertDelivery } from "./deliver";
import { evaluateAlerts } from "./evaluate";

export const ALERTS_TICK_MS = 60_000;
export const ALERTS_FIRST_RUN_MS = 3_000;
export const SYNC_DEBOUNCE_MS = 2_000;

const globalForRunner = globalThis as unknown as { __spoolroomAlertsRunner?: { stop: () => void } };

function runOnce(getDb: () => DbLike): void {
  try {
    evaluateAlerts(getDb(), Date.now());
    scheduleAlertDelivery();
  } catch (e) {
    console.error(`[alerts] evaluation failed: ${describeUnexpectedError(e)}`);
  }
  try {
    queuePrintNotices(collectPrintNotices(getDb(), Date.now()));
  } catch (e) {
    console.error(`[alerts] print notifications failed: ${describeUnexpectedError(e)}`);
  }
  try {
    queueRunoutNotices(collectRunoutNotices(getDb(), Date.now()));
  } catch (e) {
    console.error(`[alerts] run-out warnings failed: ${describeUnexpectedError(e)}`);
  }
  try {
    queueWeeklySummary(collectWeeklySummary(getDb(), Date.now()));
  } catch (e) {
    console.error(`[alerts] weekly summary failed: ${describeUnexpectedError(e)}`);
  }
}

/** Sync changes that can move stock or the sync state. */
function matters(change: PrinterSyncChange): boolean {
  if (change.type === "status") return true;
  return change.type === "log" && (change.kind === "domain" || change.kind === "print_usage");
}

export function startAlertsRunner(config: { getDb: () => DbLike }): void {
  if (globalForRunner.__spoolroomAlertsRunner) return;
  configureAlertDelivery({ getDb: config.getDb });
  let debounce: ReturnType<typeof setTimeout> | null = null;
  const first = setTimeout(() => runOnce(config.getDb), ALERTS_FIRST_RUN_MS);
  const tick = setInterval(() => runOnce(config.getDb), ALERTS_TICK_MS);
  tick.unref?.();
  first.unref?.();
  const unsubscribe = subscribePrinterSync((change) => {
    if (!matters(change) || debounce) return;
    debounce = setTimeout(() => {
      debounce = null;
      runOnce(config.getDb);
    }, SYNC_DEBOUNCE_MS);
    debounce.unref?.();
  });
  globalForRunner.__spoolroomAlertsRunner = {
    stop: () => {
      clearTimeout(first);
      clearInterval(tick);
      if (debounce) clearTimeout(debounce);
      unsubscribe();
      globalForRunner.__spoolroomAlertsRunner = undefined;
    },
  };
}

export function stopAlertsRunner(): void {
  globalForRunner.__spoolroomAlertsRunner?.stop();
}
