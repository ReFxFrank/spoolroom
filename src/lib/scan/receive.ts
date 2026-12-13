// "Mark received": a scanned box matches spools that are still on order.
import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { locations, purchases, spools, type Spool } from "@/db/schema/inventory";
import { parseInput, type DbLike } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import { moveSpool } from "@/lib/inventory/spools";
import { transitionPatch } from "@/lib/inventory/status";
import { receiveSpoolsSchema, type ReceiveSpoolsInput } from "./schemas";

/**
 * Moves ordered spools to sealed (the same status step as everywhere else: receivedAt stamped
 * when still empty), all or nothing. `receivedAt` defaults to now. With `locationId` they are
 * put there; a printer slot (AMS tray / holder) takes one spool and loads it, via moveSpool's
 * one-spool-per-slot rule. A purchase whose spools are now all received gets its receivedAt.
 * Returns the updated spools in the order given.
 */
export function markOrderedSpoolsReceived(db: DbLike, input: ReceiveSpoolsInput, now: Date = new Date()): Spool[] {
  const v = parseInput(receiveSpoolsSchema, input);
  const ids = [...new Set(v.spoolIds)];
  const at = v.receivedAt ?? now;
  return db.transaction((tx) => {
    const rows = tx.select().from(spools).where(inArray(spools.id, ids)).all();
    if (rows.length !== ids.length) throw new InventoryError("invalid", "Some of those spools don't exist.", "spoolIds");
    const notOrdered = rows.find((s) => s.status !== "ordered");
    if (notOrdered) {
      throw new InventoryError("invalid", `${notOrdered.code} isn't on order (it's ${notOrdered.status}).`, "spoolIds");
    }

    let slot = false;
    if (v.locationId !== null && v.locationId !== undefined) {
      const loc = tx.select().from(locations).where(eq(locations.id, v.locationId)).get();
      if (!loc) throw new InventoryError("invalid", "That location doesn't exist.", "locationId");
      if (loc.archivedAt) throw new InventoryError("invalid", `${loc.name} is archived.`, "locationId");
      slot = loc.amsUnitId !== null;
      if (slot && ids.length > 1) {
        throw new InventoryError("invalid", `${loc.name} holds one spool. Receive them onto a shelf first.`, "locationId");
      }
    }

    for (const s of rows) {
      const patch: Partial<Spool> = { ...transitionPatch("ordered", "sealed", at, s) };
      if (v.locationId != null && !slot) patch.locationId = v.locationId;
      tx.update(spools).set(patch).where(eq(spools.id, s.id)).run();
      if (slot) moveSpool(tx, s.id, v.locationId!, at);
    }

    const purchaseIds = [...new Set(rows.map((s) => s.purchaseId).filter((id): id is number => id !== null))];
    for (const purchaseId of purchaseIds) {
      const stillOrdered = tx
        .select({ id: spools.id })
        .from(spools)
        .where(and(eq(spools.purchaseId, purchaseId), eq(spools.status, "ordered")))
        .get();
      if (stillOrdered) continue;
      tx.update(purchases)
        .set({ receivedAt: at })
        .where(and(eq(purchases.id, purchaseId), isNull(purchases.receivedAt)))
        .run();
    }

    const updated = new Map(
      tx.select().from(spools).where(inArray(spools.id, ids)).all().map((s) => [s.id, s]),
    );
    return ids.map((id) => updated.get(id)!);
  });
}
