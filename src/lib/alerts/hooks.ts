/**
 * The hook every stock-changing write calls (Server Actions: spools opened / used / emptied /
 * archived, products and staple rules, receiving, counting, accessories, printer screen answers).
 *
 * Runs the evaluator in the same request, right after the write, so the shopping list and the alert
 * are there when the page re-renders; delivery to push / Discord is queued and never awaited.
 * Never throws: a failing evaluator must not turn a saved write into an error.
 */
import "server-only";
import { getDb } from "@/db/client";
import type { DbLike } from "@/lib/inventory/db";
import { describeUnexpectedError } from "@/lib/inventory/errors";
import { clearReceivedItems } from "@/lib/shopping/service";
import { scheduleAlertDelivery } from "./deliver";
import { evaluateAlerts } from "./evaluate";

export function afterStockChange(options: { receivedProductIds?: readonly number[]; db?: DbLike; now?: number } = {}): void {
  try {
    const db = options.db ?? getDb();
    const now = options.now ?? Date.now();
    if (options.receivedProductIds?.length) clearReceivedItems(db, options.receivedProductIds, now);
    const result = evaluateAlerts(db, now);
    if (result.opened.length > 0) scheduleAlertDelivery();
  } catch (e) {
    console.error(`[alerts] evaluation after a write failed: ${describeUnexpectedError(e)}`);
  }
}
