/**
 * Print hours from Phase 5 data (server-only): a printer's print time is the union of the print jobs
 * printer sync recorded for its serial (printer_sync_print_jobs start .. end). Only prints SPOOLROOM
 * saw count; the owner's starting figures cover the time before.
 *
 * - A finished job counts from started_at to ended_at.
 * - A running job counts up to now, capped at RUNNING_JOB_CAP_MS after its start (a job whose end
 *   never reached SPOOLROOM must not grow forever).
 * - Any other job without an end time counts nothing.
 */
import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { accessoryInstalls, printerMaintenance } from "@/db/schema/accessories";
import { printers } from "@/db/schema/inventory";
import { printerSyncPrintJobs } from "@/db/schema/printer-sync";
import type { DbLike } from "@/lib/inventory/db";
import { hoursInWindows, mergeIntervals, type Interval } from "./hours-math";

export const RUNNING_JOB_CAP_MS = 72 * 3_600_000;

/** Merged print intervals per printer id, for every printer linked to a Bambu serial. */
export class PrintTime {
  private readonly cache = new Map<number, Interval[]>();
  private serials: Map<number, string> | null = null;

  constructor(
    private readonly db: DbLike,
    readonly now: number,
  ) {}

  private serialOf(printerId: number): string | null {
    if (!this.serials) {
      this.serials = new Map();
      for (const p of this.db.select({ id: printers.id, cloud: printers.cloudDeviceId, serial: printers.serial }).from(printers).all()) {
        const s = p.cloud ?? p.serial;
        if (s) this.serials.set(p.id, s);
      }
    }
    return this.serials.get(printerId) ?? null;
  }

  intervals(printerId: number): Interval[] {
    const hit = this.cache.get(printerId);
    if (hit) return hit;
    const serial = this.serialOf(printerId);
    let merged: Interval[] = [];
    if (serial) {
      const jobs = this.db
        .select({ startedAt: printerSyncPrintJobs.startedAt, endedAt: printerSyncPrintJobs.endedAt, status: printerSyncPrintJobs.status })
        .from(printerSyncPrintJobs)
        .where(eq(printerSyncPrintJobs.serial, serial))
        .all();
      merged = mergeIntervals(jobs.map((j) => [j.startedAt, jobEnd(j, this.now)] as const));
    }
    this.cache.set(printerId, merged);
    return merged;
  }

  /** Recorded print hours of a printer inside [from, to) (to defaults to now). */
  printerHours(printerId: number, from = 0, to = this.now): number {
    return hoursInWindows(this.intervals(printerId), [[from, Math.min(to, this.now)]]);
  }
}

export function jobEnd(job: { startedAt: number; endedAt: number | null; status: string }, now: number): number {
  if (job.endedAt !== null) return job.endedAt;
  if (job.status === "running") return Math.max(job.startedAt, Math.min(now, job.startedAt + RUNNING_JOB_CAP_MS));
  return job.startedAt;
}

/** Install periods of accessories, open ones end at `now`. */
export function installWindows(db: DbLike, accessoryIds: readonly number[], now: number): Map<number, { printerId: number; from: number; to: number; open: boolean }[]> {
  const out = new Map<number, { printerId: number; from: number; to: number; open: boolean }[]>();
  if (accessoryIds.length === 0) return out;
  const rows = db.select().from(accessoryInstalls).where(inArray(accessoryInstalls.accessoryId, [...accessoryIds])).all();
  for (const r of rows) {
    const list = out.get(r.accessoryId) ?? [];
    list.push({ printerId: r.printerId, from: r.installedAt, to: r.removedAt ?? now, open: r.removedAt === null });
    out.set(r.accessoryId, list);
  }
  return out;
}

/** Print hours an accessory gathered while installed, inside [from, to) (not counting its start hours). */
export function accessoryWindowHours(time: PrintTime, windows: readonly { printerId: number; from: number; to: number }[], from = 0, to = time.now): number {
  const byPrinter = new Map<number, Interval[]>();
  for (const w of windows) {
    const a = Math.max(w.from, from);
    const b = Math.min(w.to, to, time.now);
    if (b <= a) continue;
    const list = byPrinter.get(w.printerId) ?? [];
    list.push([a, b]);
    byPrinter.set(w.printerId, list);
  }
  let h = 0;
  for (const [printerId, list] of byPrinter) h += hoursInWindows(time.intervals(printerId), list);
  return h;
}

/** Hours a printer had before SPOOLROOM recorded its prints (0 when never set). */
export function printerStartHours(db: DbLike, printerIds?: readonly number[]): Map<number, number> {
  const rows = db
    .select()
    .from(printerMaintenance)
    .where(printerIds ? inArray(printerMaintenance.printerId, [...printerIds]) : undefined)
    .all();
  return new Map(rows.map((r) => [r.printerId, r.startHours]));
}

/** Open install rows (used to keep accessories.installed_printer_id honest in tests). */
export function openInstalls(db: DbLike, accessoryId: number) {
  return db
    .select()
    .from(accessoryInstalls)
    .where(and(eq(accessoryInstalls.accessoryId, accessoryId), isNull(accessoryInstalls.removedAt)))
    .all();
}

/** The request's clock for the accessory and maintenance screens (read once per render after `connection()`). */
export function upkeepClock(): number {
  return Date.now();
}
