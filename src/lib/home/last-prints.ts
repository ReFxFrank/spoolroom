/**
 * The newest ended print of each printer, for Home between prints (server-only, read-only). Five
 * queries at most, whatever the number of printers, prints or spools.
 */
import "server-only";
import { and, desc, inArray, isNotNull, max } from "drizzle-orm";
import { filamentDrawing, spoolSwatchHex } from "@/components/pictures/specs";
import { cleanHexes } from "@/components/swatch";
import { spools } from "@/db/schema/inventory";
import { printerSyncPrintJobs, printerSyncPrintUsage } from "@/db/schema/printer-sync";
import type { DbLike } from "@/lib/inventory/db";
import { selectSpoolItems } from "@/lib/inventory/queries";
import { jobSlots } from "@/lib/printer-sync/print-slots";
import { printDisplayName, printDurationMs, printOutcome } from "@/lib/prints/models";
import { englishFor } from "@/lib/translate/detect";
import { loadEnglishNames } from "@/lib/translate/service";
import type { LastPrint } from "./print";

export function lastPrints(db: DbLike, serials: readonly string[]): Map<string, LastPrint> {
  const out = new Map<string, LastPrint>();
  if (serials.length === 0) return out;
  const j = printerSyncPrintJobs;
  // With max(), SQLite takes the id from the row that holds it.
  const newest = db
    .select({ id: j.id, endedAt: max(j.endedAt) })
    .from(j)
    .where(and(inArray(j.serial, [...serials]), isNotNull(j.endedAt)))
    .groupBy(j.serial)
    .all();
  if (newest.length === 0) return out;
  const jobs = db.select().from(j).where(inArray(j.id, newest.map((n) => n.id))).all();
  const usage = db
    .select({ jobId: printerSyncPrintUsage.jobId, spoolId: printerSyncPrintUsage.spoolId, grams: printerSyncPrintUsage.grams })
    .from(printerSyncPrintUsage)
    .where(inArray(printerSyncPrintUsage.jobId, jobs.map((job) => job.id)))
    .orderBy(desc(printerSyncPrintUsage.grams))
    .all();
  /** The spool most of the print came from; before it is booked, the one in a slot it printed from. */
  const spoolIdOf = (job: (typeof jobs)[number]): number | null => {
    const booked = usage.find((u) => u.jobId === job.id && u.spoolId !== null);
    if (booked) return booked.spoolId;
    const [slot] = jobSlots(job);
    return (slot && job.snapshot.find((s) => s.unit === slot.unit && s.tray === slot.tray)?.spoolId) ?? null;
  };
  const ids = jobs.map(spoolIdOf).filter((id): id is number => id !== null);
  const found = new Map((ids.length > 0 ? selectSpoolItems(db, inArray(spools.id, ids)) : []).map((s) => [s.id, s]));
  const english = loadEnglishNames(db);
  for (const job of jobs) {
    const lines = usage.filter((u) => u.jobId === job.id);
    const spool = found.get(spoolIdOf(job) ?? -1);
    const look = spool && filamentDrawing(spool);
    out.set(job.serial, {
      jobId: job.id,
      serial: job.serial,
      name: printDisplayName(job.subtaskName),
      nameEnglish: englishFor(english, job.subtaskName),
      outcome: printOutcome(job),
      endedAt: job.endedAt!,
      durationMs: printDurationMs(job.startedAt, job.endedAt),
      lastPercent: job.lastPercent,
      grams: lines.length > 0 ? lines.reduce((sum, u) => sum + u.grams, 0) : null,
      spool: spool && look ? { code: spool.code, colorName: spool.colorName, hexes: cleanHexes(spoolSwatchHex(spool)), finish: look.finish, fill: look.fill ?? 1, remainingG: spool.remainingG } : null,
    });
  }
  return out;
}
