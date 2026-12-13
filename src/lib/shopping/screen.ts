// What the Shopping screen shows (server-only): brings the list and alerts up to date first (a
// safety net in case a write path missed the hook; cheap, idempotent, never throws), then reads.
import "server-only";
import { currentNeeds } from "@/lib/alerts/evaluate";
import { afterStockChange } from "@/lib/alerts/hooks";
import type { AlertView } from "@/lib/alerts/logic";
import { listOpenAlerts } from "@/lib/alerts/service";
import type { DbLike } from "@/lib/inventory/db";
import type { ShoppingListItem } from "./logic";
import { listShopping } from "./service";

/** `reader`: whose alert read state to show (null = the owner, else household_members.id). */
export function loadShoppingScreen(
  db: DbLike,
  reader: number | null,
  now: number = Date.now(),
): { items: ShoppingListItem[]; alerts: AlertView[] } {
  afterStockChange({ db, now });
  const needs = currentNeeds(db, now);
  const details = new Map(needs.map((n) => [n.subjectKey, n.detail]));
  const suggestions = new Map(needs.flatMap((n) => (n.suggestion ? [[n.subjectKey, n.suggestion] as const] : [])));
  return { items: listShopping(db, details, suggestions), alerts: listOpenAlerts(db, reader) };
}
