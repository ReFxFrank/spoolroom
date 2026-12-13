/**
 * "Set up this printer" after the owner tapped "Not now" on its setup question (server-only, synchronous).
 * The domain doesn't ask again until the reported units change, so the Printers screen offers this
 * button: it reopens the newest setup question for the serial with the units the printer reported.
 */
import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { printerSyncPrompts } from "@/db/schema/printer-sync";
import type { DbLike } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import { openPrompt, type SyncPrompt } from "./claims";

export function reopenPrinterSetup(db: DbLike, serial: string): SyncPrompt {
  const key = `setup:${serial}`;
  return db.transaction((tx) => {
    const open = tx
      .select()
      .from(printerSyncPrompts)
      .where(and(eq(printerSyncPrompts.dedupeKey, key), eq(printerSyncPrompts.status, "open")))
      .get();
    if (open) return open;
    const last = tx
      .select()
      .from(printerSyncPrompts)
      .where(and(eq(printerSyncPrompts.dedupeKey, key), eq(printerSyncPrompts.kind, "printer_setup")))
      .orderBy(desc(printerSyncPrompts.id))
      .get();
    if (!last) throw new InventoryError("not_found", "The printer hasn't reported its AMS units yet. Wait for its first report.");
    return openPrompt(tx, { kind: "printer_setup", dedupeKey: key, serial, payload: last.payload });
  });
}
