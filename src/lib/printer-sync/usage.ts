/**
 * Printer sync, usage side (server-only, synchronous, db first, throws InventoryError): per-print
 * grams and the AMS cross-check.
 *
 * Per print (the owner's decision): on PrintStarted SPOOLROOM snapshots which spool sits in each slot of
 * the printer (the owner's data, so third-party spools the owner assigned count too). On PrintEnded the job
 * waits for ONE Bambu Cloud task lookup (tasks.ts, bounded retries, never on a timer otherwise) and
 * then books the slicer's per-slot grams (amsDetailMapping, flat slot index) to the spool that was in
 * that slot at the start: a "manual" usage event with negative grams, the task id, remaining source
 * "estimate".
 * - FAILED / cancelled prints: the slicer weight is for the whole job, so it is scaled by the last
 *   progress seen (and said so in the note).
 * - No cloud task (SD card / touchscreen prints, or the print vanished): a "needs review" item.
 * - AMS backup switch mid-print (the active tray moved to a slot the slicer didn't map): the slot's
 *   grams are split by progress at the switch, and the print is flagged for review.
 * - A newer anchor wins: when the spool was weighed, set by hand or set to the AMS value after the
 *   print started using its slot, its share is skipped, never subtracted twice. For a print SPOOLROOM
 *   saw from its start that is the slot's first time as the active tray (print-slots.ts
 *   shareAnchorSince): an AMS follow of a slot the print wasn't using yet holds none of its grams.
 * - A share is booked only when the spool is sure: it must be linked to the RFID tray the slot
 *   reported at the start (when it reported one) and its material must match the slicer's.
 * - printer_sync_print_jobs is unique per (serial, task id) and printer_sync_print_usage per
 *   (job, slot): a print is never booked twice, however often its end is delivered.
 *
 * AMS cross-check and follow (RFID spools take the AMS reading and follow it unless a person's
 * weigh-in / edit is newer): ams-follow.ts. After a print is booked its spools are checked against
 * the AMS again (the follow waits for the slots a running or unbooked print uses).
 */
import "server-only";
import { and, desc, eq, gte, inArray, isNull, or } from "drizzle-orm";
import { products, spools, usageEvents } from "@/db/schema/inventory";
import {
  printerSyncPrintJobs,
  printerSyncPrintUsage,
  printerSyncPrompts,
  type PrintResult,
  type PrintSnapshotSlot,
  type PrintTimelineEntry,
  type PrinterSyncPrintJobRow,
  type PrinterSyncPrintUsageRow,
} from "@/db/schema/printer-sync";
import { assertId, type DbLike } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import { findPrinterBySerial, printerSlotLocations } from "@/lib/inventory/locations";
import { getSpool, recordPrintUsage } from "@/lib/inventory/spools";
import { roundGrams } from "@/lib/inventory/weights";
import { followAmsReading } from "./ams-follow";
import { decodeFlatSlot, flatSlotIndex, sameSlot, type SlotRef } from "./ams-model";
import { closePrompt, getTrayReading, materialsDiffer, openPrompt, slotLabel } from "./claims";
import { markSlotsActive, markSlotsMapped, shareAnchorSince } from "./print-slots";
import type { PrinterEvent, TraySnapshot } from "./state";

type PrintStartedEvent = Extract<PrinterEvent, { type: "PrintStarted" }>;
type PrintEndedEvent = Extract<PrinterEvent, { type: "PrintEnded" }>;

export type PrintJob = PrinterSyncPrintJobRow;
export type PrintUsage = PrinterSyncPrintUsageRow;

/** Cloud task as tasks.ts parses it (only what booking needs). */
export interface CloudTask {
  id: string;
  /** 2 finished, 3 failed / cancelled, 4 running. */
  status: number | null;
  /** Slicer weight for the whole job (grams). */
  weightG: number | null;
  title: string | null;
  /** Per-slot slicer grams; `ams` is the flat slot index. */
  amsDetailMapping: { ams: number; weightG: number; filamentId: string | null; filamentType: string | null }[];
}

// ---------------------------------------------------------------------------
// Job lookups
// ---------------------------------------------------------------------------

export function getPrintJob(db: DbLike, id: number): PrintJob | null {
  return db.select().from(printerSyncPrintJobs).where(eq(printerSyncPrintJobs.id, id)).get() ?? null;
}

function jobByTask(db: DbLike, serial: string, taskId: string): PrintJob | null {
  return (
    db
      .select()
      .from(printerSyncPrintJobs)
      .where(and(eq(printerSyncPrintJobs.serial, serial), eq(printerSyncPrintJobs.taskId, taskId)))
      .get() ?? null
  );
}

/** The print currently running on a printer (newest), if SPOOLROOM is tracking one. */
export function runningJob(db: DbLike, serial: string): PrintJob | null {
  return (
    db
      .select()
      .from(printerSyncPrintJobs)
      .where(and(eq(printerSyncPrintJobs.serial, serial), eq(printerSyncPrintJobs.status, "running")))
      .orderBy(desc(printerSyncPrintJobs.startedAt), desc(printerSyncPrintJobs.id))
      .get() ?? null
  );
}

export function listPrintJobs(db: DbLike, opts: { serial?: string; statuses?: PrintJob["status"][]; limit?: number } = {}): PrintJob[] {
  const conds = [];
  if (opts.serial) conds.push(eq(printerSyncPrintJobs.serial, opts.serial));
  if (opts.statuses?.length) conds.push(inArray(printerSyncPrintJobs.status, opts.statuses));
  return db
    .select()
    .from(printerSyncPrintJobs)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(printerSyncPrintJobs.startedAt), desc(printerSyncPrintJobs.id))
    .limit(Math.max(1, Math.min(opts.limit ?? 50, 500)))
    .all();
}

export function listPrintUsage(db: DbLike, jobId: number): PrintUsage[] {
  return db.select().from(printerSyncPrintUsage).where(eq(printerSyncPrintUsage.jobId, jobId)).orderBy(printerSyncPrintUsage.id).all();
}

/** Jobs waiting for their cloud task lookup (to resume retries after a restart). */
export function listJobsAwaitingTask(db: DbLike): PrintJob[] {
  return db.select().from(printerSyncPrintJobs).where(eq(printerSyncPrintJobs.status, "awaiting_task")).all();
}

// ---------------------------------------------------------------------------
// Start / active tray / end
// ---------------------------------------------------------------------------

/** Which spool sits in each slot of the printer right now (the owner's data), plus what the tray said. */
export function snapshotSlots(db: DbLike, serial: string, trays: readonly TraySnapshot[] = []): PrintSnapshotSlot[] {
  const printer = findPrinterBySerial(db, serial);
  const out: PrintSnapshotSlot[] = [];
  const seen = new Set<string>();
  if (printer && printer.cloudDeviceId === serial) {
    for (const s of printerSlotLocations(db, printer.id)) {
      const slot = { unit: s.unitIndex, tray: s.trayIndex };
      const occupant = db
        .select({ id: spools.id })
        .from(spools)
        .where(and(eq(spools.locationId, s.location.id), inArray(spools.status, ["loaded", "open", "sealed"])))
        .orderBy(desc(spools.updatedAt))
        .get();
      const t = trays.find((x) => sameSlot(x.slot, slot));
      const reading = t ? null : getTrayReading(db, serial, slot);
      out.push({
        unit: slot.unit,
        tray: slot.tray,
        flat: flatSlotIndex(slot),
        locationId: s.location.id,
        spoolId: occupant?.id ?? null,
        trayUuid: t?.trayUuid ?? reading?.trayUuid ?? null,
        filamentId: t?.filamentId ?? reading?.filamentId ?? null,
        type: t?.type ?? reading?.trayType ?? null,
        color: t?.color ?? reading?.color ?? null,
      });
      seen.add(`${slot.unit}/${slot.tray}`);
    }
  }
  for (const t of trays) {
    if (seen.has(`${t.slot.unit}/${t.slot.tray}`)) continue;
    out.push({ unit: t.slot.unit, tray: t.slot.tray, flat: flatSlotIndex(t.slot), locationId: null, spoolId: null, trayUuid: t.trayUuid, filamentId: t.filamentId, type: t.type, color: t.color });
  }
  return out;
}

/**
 * A print started (or SPOOLROOM joined one already running). Idempotent per (serial, task id).
 * A stale "running" row of the same printer (its end never reached us) goes to review first.
 */
export function recordPrintStarted(db: DbLike, ev: PrintStartedEvent): PrintJob {
  return db.transaction((tx) => {
    if (ev.taskId) {
      const existing = jobByTask(tx, ev.serial, ev.taskId);
      if (existing) return existing;
    }
    const stale = runningJob(tx, ev.serial);
    if (stale) {
      markNeedsReview(tx, stale.id, "SPOOLROOM lost track of this print (a new one started before its end was seen). Weigh the spools it used, or dismiss.", ev.at, { status: "needs_review", endedAt: stale.endedAt ?? ev.at, result: stale.result ?? "UNKNOWN" });
    }
    const timeline: PrintTimelineEntry[] = ev.activeTray ? [{ at: ev.at, percent: ev.percent, unit: ev.activeTray.unit, tray: ev.activeTray.tray }] : [];
    // The active tray and the slicer's mapping at the start: the slots this print uses or may use.
    const snapshot = markSlotsMapped(markSlotsActive(snapshotSlots(tx, ev.serial, ev.snapshot), [ev.activeTray], ev.at), ev.mapping);
    return tx
      .insert(printerSyncPrintJobs)
      .values({
        serial: ev.serial,
        taskId: ev.taskId,
        subtaskId: ev.subtaskId,
        subtaskName: ev.subtaskName,
        status: "running",
        startedAt: ev.at,
        observedFromStart: ev.observedFromStart,
        lastPercent: ev.percent,
        snapshot,
        timeline,
      })
      .returning()
      .get();
  });
}

/**
 * A task id showed up for a print SPOOLROOM is tracking without one (firmware sends task_id "0" in
 * PREPARE and the real id once RUNNING): the running job of that printer adopts it, so its end is
 * matched to it and nothing is recorded twice. Returns the job (or null when nothing to adopt).
 */
export function adoptTaskId(db: DbLike, serial: string, taskId: string | null, subtaskId: string | null): PrintJob | null {
  if (!taskId) return null;
  const known = jobByTask(db, serial, taskId);
  if (known) return known;
  const running = runningJob(db, serial);
  if (!running || running.taskId !== null) return null;
  return (
    db
      .update(printerSyncPrintJobs)
      .set({ taskId, subtaskId: running.subtaskId ?? subtaskId })
      .where(eq(printerSyncPrintJobs.id, running.id))
      .returning()
      .get() ?? null
  );
}

/**
 * Records the active tray of a running print with the progress at that moment (backup-slot
 * detection), and marks the slot as used from now in the snapshot (the AMS follow holds it back
 * until the print is booked).
 */
export function recordActiveTray(db: DbLike, serial: string, to: SlotRef | null, percent: number | null, at: number): void {
  const job = runningJob(db, serial);
  if (!job) return;
  const timeline = [...job.timeline, { at, percent, unit: to?.unit ?? null, tray: to?.tray ?? null }].slice(-200);
  const lastPercent = percent !== null && (job.lastPercent === null || percent > job.lastPercent) ? percent : job.lastPercent;
  const snapshot = to ? markSlotsActive(job.snapshot, [to], at) : job.snapshot;
  db.update(printerSyncPrintJobs).set({ timeline, lastPercent, snapshot }).where(eq(printerSyncPrintJobs.id, job.id)).run();
}

/**
 * Keeps a running print's highest progress current (last_percent) on every progress report, so the
 * run-out check (runout-check.ts) reads where the print is. Only ever raises it, like the parser's
 * own last active percent, so a FAILED frame resetting to 0 can't lower it. Returns the job id when
 * it changed.
 */
export function recordProgress(db: DbLike, serial: string, percent: number | null): number | null {
  if (percent === null || !Number.isFinite(percent)) return null;
  const job = runningJob(db, serial);
  if (!job || (job.lastPercent !== null && percent <= job.lastPercent)) return null;
  db.update(printerSyncPrintJobs).set({ lastPercent: Math.min(100, Math.max(0, Math.round(percent))) }).where(eq(printerSyncPrintJobs.id, job.id)).run();
  return job.id;
}

/**
 * SPOOLROOM may have missed part of a running print (server restart, MQTT reconnect, the printer
 * back online, a long silence): the running job no longer counts as seen from its start, so its
 * booking falls back to "an anchor after the start wins" for every slot (print-slots.ts
 * shareAnchorSince). A tray used only while SPOOLROOM wasn't listening isn't in the job and may be
 * followed meanwhile; its share is then skipped, never counted twice. Returns the jobs marked.
 */
export function markTrackingGap(db: DbLike, serial: string): number {
  return db
    .update(printerSyncPrintJobs)
    .set({ observedFromStart: false })
    .where(and(eq(printerSyncPrintJobs.serial, serial), eq(printerSyncPrintJobs.status, "running"), eq(printerSyncPrintJobs.observedFromStart, true)))
    .run().changes;
}

export const PRINT_REVIEW_REASONS = {
  unknown:
    "This print ended while SPOOLROOM wasn't connected (no finish or failure was seen). Look it up in Bambu Cloud, weigh the spools it used, or dismiss.",
  noTask: "This print was started from the printer (SD card or touchscreen), so Bambu Cloud has no slicer grams for it. Weigh the spools it used, or dismiss.",
} as const;

export interface PrintEndOutcome {
  job: PrintJob;
  /** True when the cloud task lookup should be scheduled now (first try after 15 s). */
  lookup: boolean;
}

/**
 * A print ended. Idempotent: a second delivery of the same end (same task id, or a job that is no
 * longer running) changes nothing. FINISH / FAILED with a task id waits for the cloud lookup;
 * UNKNOWN or no task id becomes a review item.
 */
export function recordPrintEnded(db: DbLike, ev: PrintEndedEvent): PrintEndOutcome {
  return db.transaction((tx) => {
    let job = ev.taskId ? (jobByTask(tx, ev.serial, ev.taskId) ?? adoptTaskId(tx, ev.serial, ev.taskId, ev.subtaskId)) : runningJob(tx, ev.serial);
    if (!job && !ev.taskId && ev.startedAt !== null) {
      // A print without a task id whose end was delivered again: same printer, same start.
      job =
        tx
          .select()
          .from(printerSyncPrintJobs)
          .where(and(eq(printerSyncPrintJobs.serial, ev.serial), isNull(printerSyncPrintJobs.taskId), eq(printerSyncPrintJobs.startedAt, ev.startedAt)))
          .get() ?? null;
    }
    if (job && job.status !== "running") return { job, lookup: false };
    if (!job) {
      // The start was never recorded (e.g. state restored without the row): rebuild it from the event.
      job = tx
        .insert(printerSyncPrintJobs)
        .values({
          serial: ev.serial,
          taskId: ev.taskId,
          subtaskId: ev.subtaskId,
          subtaskName: ev.subtaskName,
          status: "running",
          startedAt: ev.startedAt ?? ev.at,
          observedFromStart: false,
          lastPercent: ev.lastPercent,
          snapshot: markSlotsMapped(markSlotsActive(snapshotSlots(tx, ev.serial, ev.startSnapshot ?? []), ev.traysUsed, ev.startedAt ?? ev.at), ev.mapping),
        })
        .returning()
        .get();
    }
    const lastPercent = maxOf(job.lastPercent, ev.lastPercent);
    // Slots the parser saw active that the job hasn't marked (normally none): used since the start as
    // far as anyone can tell, so they stay held until the booking and a later anchor wins.
    const snapshot = markSlotsActive(job.snapshot, ev.traysUsed, job.startedAt);
    const base = { endedAt: ev.at, result: ev.result as PrintResult, lastPercent, subtaskName: job.subtaskName ?? ev.subtaskName, snapshot };
    if (ev.result === "UNKNOWN") {
      return { job: markNeedsReview(tx, job.id, PRINT_REVIEW_REASONS.unknown, ev.at, base), lookup: false };
    }
    if (!job.taskId) {
      return { job: markNeedsReview(tx, job.id, PRINT_REVIEW_REASONS.noTask, ev.at, base), lookup: false };
    }
    const updated = tx
      .update(printerSyncPrintJobs)
      .set({ ...base, status: "awaiting_task", fetchAttempts: 0, nextFetchAt: ev.at + FIRST_LOOKUP_DELAY_MS, lastFetchError: null })
      .where(eq(printerSyncPrintJobs.id, job.id))
      .returning()
      .get()!;
    return { job: updated, lookup: true };
  });
}

/** ha-bambulab waits 15 s before the first lookup: the cloud may still list the previous job. */
export const FIRST_LOOKUP_DELAY_MS = 15_000;

function maxOf(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return Math.max(a, b);
}

/** Puts a job in review with a reason and opens (or refreshes) its review prompt. */
export function markNeedsReview(
  db: DbLike,
  jobId: number,
  reason: string,
  at: number,
  extra: Partial<typeof printerSyncPrintJobs.$inferInsert> = {},
): PrintJob {
  const job = db
    .update(printerSyncPrintJobs)
    .set({ ...extra, status: "needs_review", reviewReason: reason.slice(0, 500), nextFetchAt: null })
    .where(eq(printerSyncPrintJobs.id, jobId))
    .returning()
    .get()!;
  openPrompt(db, {
    kind: "print_review",
    dedupeKey: `print:${jobId}`,
    serial: job.serial,
    printJobId: jobId,
    payload: { reason: job.reviewReason, subtaskName: job.subtaskName, result: job.result, startedAt: job.startedAt, endedAt: job.endedAt },
  });
  return job;
}

// ---------------------------------------------------------------------------
// Booking a cloud task
// ---------------------------------------------------------------------------

interface Share {
  slot: SlotRef;
  grams: number;
  factor: number;
  filamentType: string | null;
  note: string | null;
  split: boolean;
}

/**
 * Slots the active tray moved to that the slicer didn't map, after the given mapped slot was active:
 * an AMS backup / runout switch. Returns the progress at the switch and the backup slot.
 */
function backupSwitch(timeline: readonly PrintTimelineEntry[], slot: SlotRef, mapped: readonly SlotRef[]): { percent: number; to: SlotRef } | null {
  for (let i = 1; i < timeline.length; i++) {
    const prev = timeline[i - 1];
    const cur = timeline[i];
    if (prev.unit === null || prev.tray === null || cur.unit === null || cur.tray === null) continue;
    const from = { unit: prev.unit, tray: prev.tray };
    const to = { unit: cur.unit, tray: cur.tray };
    if (!sameSlot(from, slot) || mapped.some((m) => sameSlot(m, to))) continue;
    if (cur.percent === null) continue;
    return { percent: cur.percent, to };
  }
  return null;
}

const typesDiffer = materialsDiffer;

/**
 * Usage events that set a spool's remaining grams absolutely (anchors): weigh-ins, the starting
 * weight, AMS values (taken at the RFID link, followed, or "Use the AMS value"), and manual changes
 * (remaining set by hand, marked empty). Booked print grams (manual events with a print task id) are
 * deltas, not anchors. An anchor set after a print started using the slot already includes that
 * print, so the print's share is skipped (from when: print-slots.ts shareAnchorSince). The AMS follow
 * never writes for a slot a running or unbooked print uses, so it can't swallow a share.
 */
const anchorCondition = or(
  inArray(usageEvents.kind, ["weigh_in", "ams_sync", "initial"]),
  and(eq(usageEvents.kind, "manual"), isNull(usageEvents.printTaskId)),
);

/** True when an anchor (weigh-in, manual remaining, AMS value) was set at or after `since`. */
export function anchoredSince(db: DbLike, spoolId: number, since: number): boolean {
  return Boolean(
    db
      .select({ id: usageEvents.id })
      .from(usageEvents)
      .where(and(eq(usageEvents.spoolId, spoolId), anchorCondition, gte(usageEvents.occurredAt, new Date(since))))
      .get(),
  );
}

function anchoredReason(code: string): string {
  return `${code} was weighed, set by hand or set to the AMS value after the print started using it; that wins.`;
}

function productMaterial(db: DbLike, productId: number): string | null {
  return db.select({ material: products.material }).from(products).where(eq(products.id, productId)).get()?.material ?? null;
}


function printName(job: PrintJob, task: CloudTask | null): string {
  const name = job.subtaskName ?? task?.title ?? null;
  return name ? `“${name.slice(0, 80)}”` : "a print";
}

export interface BookingResult {
  job: PrintJob;
  usage: PrintUsage[];
  /** True when something needs the owner (unbooked slots, split, unknown progress). */
  needsReview: boolean;
}

/**
 * Books a matched cloud task for a job. Idempotent: a job that is already booked, in review with
 * booked rows, or dismissed is returned unchanged. Each slot gets one printer_sync_print_usage row.
 */
export function bookPrintJob(db: DbLike, jobId: number, task: CloudTask, now: number = Date.now()): BookingResult {
  return db.transaction((tx) => {
    const job = getPrintJob(tx, jobId);
    if (!job) throw new InventoryError("not_found", "That print doesn't exist.");
    const existing = listPrintUsage(tx, jobId);
    if (job.status === "booked" || job.status === "dismissed" || existing.length > 0) {
      return { job, usage: existing, needsReview: job.status === "needs_review" };
    }
    const cloud = { cloudTaskId: task.id, cloudStatus: task.status, cloudWeightG: task.weightG, lastFetchError: null, nextFetchAt: null };
    const failed = job.result === "FAILED" || task.status === 3;
    const factor = failed ? (job.lastPercent === null ? null : Math.max(0, Math.min(1, job.lastPercent / 100))) : 1;
    const endedAt = job.endedAt ?? now;
    if (factor === null) {
      const j = markNeedsReview(tx, jobId, "This print failed or was cancelled at an unknown point, so its grams can't be estimated. Weigh the spools it used, or dismiss.", now, cloud);
      return { job: j, usage: [], needsReview: true };
    }

    let entries = task.amsDetailMapping.filter((e) => e.weightG > 0);
    if (!entries.length && task.weightG && task.weightG > 0) {
      // No per-slot split: book the whole weight only when exactly one slot was used.
      const used = uniqueSlots(job.timeline);
      if (used.length === 1) {
        const flat = flatSlotIndex(used[0]);
        if (flat !== null) entries = [{ ams: flat, weightG: task.weightG, filamentId: null, filamentType: null }];
      }
    }
    if (!entries.length) {
      const j = markNeedsReview(tx, jobId, "Bambu Cloud gave no grams per slot for this print. Weigh the spools it used, or dismiss.", now, cloud);
      return { job: j, usage: [], needsReview: true };
    }

    const mapped = entries.map((e) => decodeFlatSlot(e.ams)).filter((s): s is SlotRef => s !== null);
    const shares: Share[] = [];
    let unmappable = 0;
    for (const e of entries) {
      const slot = decodeFlatSlot(e.ams);
      if (!slot) {
        unmappable++;
        continue;
      }
      const total = e.weightG * factor;
      const sw = backupSwitch(job.timeline, slot, mapped);
      const scaleNote = failed ? `${job.lastPercent}% of ${roundGrams(e.weightG)} g, print ${job.result === "FAILED" ? "failed" : "cancelled"}` : null;
      const end = failed ? (job.lastPercent ?? 100) : 100;
      if (sw && sw.percent > 0 && sw.percent < end) {
        const first = sw.percent / end;
        shares.push({ slot, grams: total * first, factor: factor * first, filamentType: e.filamentType, note: `split at ${sw.percent}% (AMS switched to ${slotLabel(sw.to)})`, split: true });
        shares.push({ slot: sw.to, grams: total * (1 - first), factor: factor * (1 - first), filamentType: e.filamentType, note: `backup slot from ${sw.percent}%`, split: true });
      } else {
        shares.push({ slot, grams: total, factor, filamentType: e.filamentType, note: scaleNote, split: false });
      }
    }

    const usage: PrintUsage[] = [];
    let unbooked = unmappable;
    const name = printName(job, task);
    for (const sh of mergeShares(shares)) {
      const snap = job.snapshot.find((s) => s.unit === sh.slot.unit && s.tray === sh.slot.tray) ?? null;
      const grams = roundGrams(sh.grams);
      const row = {
        jobId,
        unitIndex: sh.slot.unit,
        trayIndex: sh.slot.tray,
        spoolId: snap?.spoolId ?? null,
        grams,
        factor: Math.max(0, Math.min(1, sh.factor)),
        filamentType: sh.filamentType,
        createdAt: now,
      };
      let status: PrintUsage["status"];
      let reason: string | null = sh.note;
      let usageEventId: number | null = null;
      const spool = snap?.spoolId ? getSpool(tx, snap.spoolId) : null;
      const material = spool ? productMaterial(tx, spool.productId) : null;
      if (!snap || !spool) {
        status = "unbooked";
        reason = `No spool was in ${slotLabel(sh.slot)} when the print started.`;
      } else if (typesDiffer(sh.filamentType, snap.type)) {
        status = "unbooked";
        reason = `The slicer used ${sh.filamentType} but ${slotLabel(sh.slot)} reported ${snap.type}.`;
      } else if (snap.trayUuid && spool.bambuTrayUuid !== snap.trayUuid) {
        // An RFID spool SPOOLROOM hadn't matched was read there (its question was still open).
        status = "unbooked";
        reason = `${slotLabel(sh.slot)} held an RFID spool that wasn't linked to ${spool.code} yet.`;
      } else if (typesDiffer(sh.filamentType, material)) {
        status = "unbooked";
        reason = `The slicer used ${sh.filamentType} but ${spool.code} is ${material}.`;
      } else if (spool.status === "archived") {
        status = "unbooked";
        reason = `${spool.code} is archived.`;
      } else if (anchoredSince(tx, spool.id, shareAnchorSince(job, sh.slot))) {
        status = "skipped";
        reason = anchoredReason(spool.code);
      } else {
        status = "booked";
        const kind = sh.split ? `, ${sh.note}` : sh.note ? ` (${sh.note})` : "";
        const note = `Print ${name}: ${grams} g, slicer estimate${kind}`;
        // Automatic booking: nobody pressed anything, so it is the printer's (not the owner's).
        const r = recordPrintUsage(tx, { spoolId: spool.id, grams, printTaskId: job.taskId, note, occurredAt: new Date(endedAt) }, new Date(now), "printer");
        usageEventId = r.event.id;
      }
      if (status === "unbooked") unbooked++;
      usage.push(tx.insert(printerSyncPrintUsage).values({ ...row, status, reason, usageEventId }).returning().get());
    }

    const split = shares.some((s) => s.split);
    if (unbooked > 0 || split) {
      const reason =
        unbooked > 0
          ? `${unbooked} slot${unbooked === 1 ? "" : "s"} of ${name} couldn't be booked to a spool. Pick the spool, weigh it, or dismiss.`
          : `The AMS switched to a backup slot during ${name}. Its grams were split by progress; check them.`;
      const j = markNeedsReview(tx, jobId, reason, now, { ...cloud, bookedAt: usage.some((u) => u.status === "booked") ? now : null });
      recheckAmsAfterBooking(tx, usage, now);
      return { job: j, usage, needsReview: true };
    }
    const j = tx
      .update(printerSyncPrintJobs)
      .set({ ...cloud, status: "booked", bookedAt: now, reviewReason: null })
      .where(eq(printerSyncPrintJobs.id, jobId))
      .returning()
      .get()!;
    recheckAmsAfterBooking(tx, usage, now);
    return { job: j, usage, needsReview: false };
  });
}

/**
 * The AMS follow waited for the slots this print used while it ran and waited for its grams; now that
 * they are booked, each booked RFID spool is compared with the AMS again. Booked grams and the AMS
 * drop agree within the tolerance, so this only corrects real drift (and nothing for a slot another
 * pending print uses).
 */
function recheckAmsAfterBooking(db: DbLike, usage: readonly PrintUsage[], now: number): void {
  const ids = new Set(usage.filter((u) => u.status === "booked" && u.spoolId !== null).map((u) => u.spoolId!));
  for (const id of ids) followAmsReading(db, id, now);
}

/** Two shares for the same slot (a slot that is both mapped and another's backup) become one. */
function mergeShares(shares: Share[]): Share[] {
  const out: Share[] = [];
  for (const s of shares) {
    const same = out.find((o) => sameSlot(o.slot, s.slot));
    if (!same) out.push({ ...s });
    else {
      same.grams += s.grams;
      same.factor = Math.min(1, same.factor + s.factor);
      same.split = same.split || s.split;
      same.note = [same.note, s.note].filter(Boolean).join("; ") || null;
    }
  }
  return out;
}

function uniqueSlots(timeline: readonly PrintTimelineEntry[]): SlotRef[] {
  const out: SlotRef[] = [];
  for (const t of timeline) {
    if (t.unit === null || t.tray === null) continue;
    const s = { unit: t.unit, tray: t.tray };
    if (!out.some((o) => sameSlot(o, s))) out.push(s);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Review actions
// ---------------------------------------------------------------------------

function refreshReviewState(db: DbLike, jobId: number, now: number): PrintJob {
  const job = getPrintJob(db, jobId)!;
  const usage = listPrintUsage(db, jobId);
  if (usage.length && usage.every((u) => u.status !== "unbooked")) {
    const j = db
      .update(printerSyncPrintJobs)
      .set({ status: "booked", bookedAt: job.bookedAt ?? now, reviewReason: null })
      .where(eq(printerSyncPrintJobs.id, jobId))
      .returning()
      .get()!;
    closeReviewPrompt(db, jobId, "Booked", now);
    return j;
  }
  return job;
}

function closeReviewPrompt(db: DbLike, jobId: number, resolution: string, now: number): void {
  const open = db
    .select({ id: printerSyncPrompts.id })
    .from(printerSyncPrompts)
    .where(and(eq(printerSyncPrompts.dedupeKey, `print:${jobId}`), eq(printerSyncPrompts.status, "open")))
    .all();
  for (const p of open) closePrompt(db, p.id, "resolved", resolution, now);
}

/**
 * Review: books an unbooked slot of a print to the spool the owner picks (same rules: a weigh-in after
 * the print started wins). When nothing is left unbooked the print is booked and its prompt closes.
 * The usage event is attributed to `actorMemberId` (the person booking it; null = the owner).
 */
export function bookUnbookedSlot(
  db: DbLike,
  input: { jobId: number; unit: number; tray: number; spoolId: number },
  now: number = Date.now(),
  actorMemberId: number | null = null,
): PrintUsage {
  assertId(input.jobId, "Print");
  assertId(input.spoolId, "Spool");
  return db.transaction((tx) => {
    const job = getPrintJob(tx, input.jobId);
    if (!job) throw new InventoryError("not_found", "That print doesn't exist.");
    const row = tx
      .select()
      .from(printerSyncPrintUsage)
      .where(and(eq(printerSyncPrintUsage.jobId, job.id), eq(printerSyncPrintUsage.unitIndex, input.unit), eq(printerSyncPrintUsage.trayIndex, input.tray)))
      .get();
    if (!row) throw new InventoryError("not_found", "That slot isn't part of this print.");
    if (row.status !== "unbooked") throw new InventoryError("conflict", "That slot is already booked.");
    const spool = getSpool(tx, input.spoolId);
    if (!spool) throw new InventoryError("not_found", "That spool doesn't exist.", "spoolId");
    if (spool.status === "archived") throw new InventoryError("invalid", `${spool.code} is archived.`, "spoolId");
    let updated: PrintUsage;
    if (anchoredSince(tx, spool.id, shareAnchorSince(job, { unit: row.unitIndex, tray: row.trayIndex }))) {
      updated = tx
        .update(printerSyncPrintUsage)
        .set({ status: "skipped", spoolId: spool.id, reason: anchoredReason(spool.code) })
        .where(eq(printerSyncPrintUsage.id, row.id))
        .returning()
        .get()!;
    } else {
      const note = `Print ${printName(job, null)}: ${row.grams} g, slicer estimate (booked by hand from ${slotLabel({ unit: row.unitIndex, tray: row.trayIndex })})`;
      const r = recordPrintUsage(
        tx,
        { spoolId: spool.id, grams: row.grams, printTaskId: job.taskId, note, occurredAt: new Date(job.endedAt ?? now) },
        new Date(now),
        actorMemberId,
      );
      updated = tx
        .update(printerSyncPrintUsage)
        .set({ status: "booked", spoolId: spool.id, usageEventId: r.event.id, reason: "Booked by hand" })
        .where(eq(printerSyncPrintUsage.id, row.id))
        .returning()
        .get()!;
    }
    refreshReviewState(tx, job.id, now);
    return updated;
  });
}

/** Review: "Dismiss" (nothing more to book; weigh the spools instead). Booked slots stay booked. */
export function dismissPrintJob(db: DbLike, jobId: number, now: number = Date.now()): PrintJob {
  assertId(jobId, "Print");
  return db.transaction((tx) => {
    const job = getPrintJob(tx, jobId);
    if (!job) throw new InventoryError("not_found", "That print doesn't exist.");
    if (job.status === "running") throw new InventoryError("conflict", "That print is still running.");
    const j = tx.update(printerSyncPrintJobs).set({ status: "dismissed", nextFetchAt: null }).where(eq(printerSyncPrintJobs.id, jobId)).returning().get()!;
    const open = tx
      .select({ id: printerSyncPrompts.id })
      .from(printerSyncPrompts)
      .where(and(eq(printerSyncPrompts.dedupeKey, `print:${jobId}`), eq(printerSyncPrompts.status, "open")))
      .all();
    for (const p of open) closePrompt(tx, p.id, "dismissed", "Dismissed", now);
    return j;
  });
}

/**
 * Review: "Look it up in Bambu Cloud" for a print in review that has a task id and nothing booked
 * yet. Puts it back to awaiting_task (one more bounded round of lookups); the caller runs the lookup.
 */
export function requeuePrintLookup(db: DbLike, jobId: number, now: number = Date.now()): PrintJob {
  assertId(jobId, "Print");
  const job = getPrintJob(db, jobId);
  if (!job) throw new InventoryError("not_found", "That print doesn't exist.");
  if (!job.taskId) throw new InventoryError("invalid", "This print has no Bambu Cloud task to look up.");
  if (job.status !== "needs_review" || listPrintUsage(db, jobId).length > 0) {
    throw new InventoryError("conflict", "This print can't be looked up again.");
  }
  return db
    .update(printerSyncPrintJobs)
    .set({ status: "awaiting_task", fetchAttempts: 0, nextFetchAt: now, lastFetchError: null })
    .where(eq(printerSyncPrintJobs.id, jobId))
    .returning()
    .get()!;
}


// ---------------------------------------------------------------------------
// AMS cross-check and follow (ams-follow.ts), re-exported for the screens and actions
// ---------------------------------------------------------------------------

export {
  acceptAmsValue,
  captureAmsBaseline,
  DRIFT_FRACTION,
  DRIFT_MIN_G,
  getAmsCrossCheck,
  listAmsDrift,
  PENDING_PRINT_MAX_AGE_MS,
  type AmsCrossCheck,
} from "./ams-follow";
