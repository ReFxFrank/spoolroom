// Undo for starting inventory mode: a true delete of spools that were added by mistake moments ago.
// Spools are otherwise never deleted (archive them). This is the one narrow exception, so a typo in
// a counting session doesn't leave an archived ghost spool and a burned code behind.
import "server-only";
import { inArray } from "drizzle-orm";
import { spools, usageEvents } from "@/db/schema/inventory";
import type { DbLike } from "./db";
import { InventoryError } from "./errors";

/** How long after creation a spool can still be removed by Undo. */
export const UNDO_WINDOW_MS = 10 * 60 * 1000;

/** Maximum spools one Undo can remove (one Add creates at most 100). */
const MAX_UNDO = 100;

/**
 * Hard-deletes spools created moments ago, all or nothing. Every spool must:
 * - exist,
 * - have been created less than UNDO_WINDOW_MS ago (and not in the future),
 * - be untouched since it was added: updated_at still equals created_at (every spool write, from
 *   a move or status change to an edit of notes or dates, bumps updated_at), and no usage events
 *   other than its single 'initial' event,
 * - look like a counted spool: no purchase, no price and no received date (starting inventory
 *   mode stores none of them), so this can't remove spools added through the regular form.
 * Anything else throws InventoryError("restricted") and deletes nothing: archive the spool instead.
 * Returns the codes removed.
 */
export function removeJustCreatedSpools(db: DbLike, spoolIds: readonly number[], now: Date = new Date()): string[] {
  const ids = [...new Set(spoolIds)];
  if (ids.length === 0) return [];
  if (ids.length > MAX_UNDO || !ids.every((id) => Number.isSafeInteger(id) && id > 0)) {
    throw new InventoryError("invalid", "Those spools can't be undone.");
  }
  return db.transaction(
    (tx) => {
      const rows = tx
        .select({
          id: spools.id,
          code: spools.code,
          createdAt: spools.createdAt,
          updatedAt: spools.updatedAt,
          purchaseId: spools.purchaseId,
          pricePaidCents: spools.pricePaidCents,
          receivedAt: spools.receivedAt,
        })
        .from(spools)
        .where(inArray(spools.id, ids))
        .all();
      if (rows.length !== ids.length) throw new InventoryError("not_found", "That spool no longer exists.");

      const nowMs = now.getTime();
      for (const row of rows) {
        const age = nowMs - row.createdAt.getTime();
        if (age < 0 || age > UNDO_WINDOW_MS) {
          throw new InventoryError(
            "restricted",
            `${row.code} was added more than 10 minutes ago, so it can't be undone. Archive it instead.`,
          );
        }
        if (row.purchaseId !== null) {
          throw new InventoryError("restricted", `${row.code} is part of a purchase now. Archive it instead.`);
        }
        if (row.pricePaidCents !== null || row.receivedAt !== null) {
          throw new InventoryError("restricted", `${row.code} wasn't added by counting. Archive it instead.`);
        }
        if (row.updatedAt.getTime() !== row.createdAt.getTime()) {
          throw new InventoryError("restricted", `${row.code} has been changed since it was added. Archive it instead.`);
        }
      }

      const events = tx
        .select({ spoolId: usageEvents.spoolId, kind: usageEvents.kind })
        .from(usageEvents)
        .where(inArray(usageEvents.spoolId, ids))
        .all();
      const perSpool = new Map<number, number>();
      for (const e of events) {
        const code = rows.find((r) => r.id === e.spoolId)?.code ?? "That spool";
        if (e.kind !== "initial") {
          throw new InventoryError("restricted", `${code} has been changed since it was added. Archive it instead.`);
        }
        const n = (perSpool.get(e.spoolId) ?? 0) + 1;
        if (n > 1) {
          throw new InventoryError("restricted", `${code} has been changed since it was added. Archive it instead.`);
        }
        perSpool.set(e.spoolId, n);
      }

      // usage_events cascade with the spool; delete them explicitly anyway so this doesn't depend on it.
      tx.delete(usageEvents).where(inArray(usageEvents.spoolId, ids)).run();
      tx.delete(spools).where(inArray(spools.id, ids)).run();
      return rows.sort((a, b) => a.id - b.id).map((r) => r.code);
    },
    { behavior: "immediate" },
  );
}

/** Single-spool form of removeJustCreatedSpools. */
export function removeJustCreatedSpool(db: DbLike, spoolId: number, now: Date = new Date()): string {
  return removeJustCreatedSpools(db, [spoolId], now)[0];
}
