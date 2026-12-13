/**
 * Which slots a print used or may use, read from its job row (pure, no I/O). Shared by the AMS
 * follow (ams-follow.ts: which RFID spools wait for the print) and the per-print booking (usage.ts:
 * from when an anchor already includes a slot's share).
 *
 * The owner's decision (2026-12-12): slots a print isn't using follow the AMS right away; only the slots
 * the print has used or may use wait until it is booked. A job knows its slots from:
 * - its timeline (every active tray seen while it ran, with the time and progress),
 * - its start snapshot: `activeFrom` (when the slot first became the active tray during this print;
 *   not capped like the 200-entry timeline) and `mapped` (the slicer's slot mapping at the start
 *   listed it).
 * The external spool holder is a slot of its own (unit EXTERNAL_UNIT_INDEX).
 */
import type { PrintSnapshotSlot, PrinterSyncPrintJobRow } from "@/db/schema/printer-sync";
import { flatSlotIndex, sameSlot, type SlotRef } from "./ams-model";

type JobSlotsInput = Pick<PrinterSyncPrintJobRow, "snapshot" | "timeline">;

function addSlot(out: SlotRef[], s: SlotRef): void {
  if (!out.some((o) => sameSlot(o, s))) out.push({ unit: s.unit, tray: s.tray });
}

/**
 * Every slot the job has used or may use: active trays from its timeline, slots marked active in its
 * snapshot, and the slots the slicer mapped at the start. Empty = the job has no tray information.
 */
export function jobSlots(job: JobSlotsInput): SlotRef[] {
  const out: SlotRef[] = [];
  for (const s of job.snapshot) if (s.mapped === true || typeof s.activeFrom === "number") addSlot(out, s);
  for (const t of job.timeline) if (t.unit !== null && t.tray !== null) addSlot(out, { unit: t.unit, tray: t.tray });
  return out;
}

/** When the slot first became the active tray during the job, or null when it never was (as far as SPOOLROOM saw). */
export function firstActiveAt(job: JobSlotsInput, slot: SlotRef): number | null {
  const snap = job.snapshot.find((s) => sameSlot(s, slot));
  let first: number | null = snap && typeof snap.activeFrom === "number" ? snap.activeFrom : null;
  const t = job.timeline.find((e) => e.unit === slot.unit && e.tray === slot.tray);
  if (t && (first === null || t.at < first)) first = t.at;
  return first;
}

/**
 * From when an anchor of the spool in this slot (weigh-in, remaining set by hand, AMS value) already
 * includes the slot's share of the print, so the share is skipped instead of subtracted twice.
 * - The slot's first time as the active tray, for a print SPOOLROOM saw from its start without
 *   losing track of it (observedFromStart; usage.ts markTrackingGap clears it): an anchor
 *   recorded after the print started but before the slot joined (the AMS follow of a slot the print
 *   wasn't using yet, a multi-color print switching to it later) holds none of the print's grams
 *   from that slot, so the share is booked, and the re-check after the booking compares the AMS
 *   with the booked figure.
 * - The print's start otherwise: a slot the slicer mapped at the start (held from then on), a slot
 *   never seen active, a print SPOOLROOM joined mid-way or lost track of for a while (the slot may
 *   have been used while it wasn't listening), so a later anchor wins as before: never counted twice.
 */
export function shareAnchorSince(job: JobSlotsInput & Pick<PrinterSyncPrintJobRow, "startedAt" | "observedFromStart">, slot: SlotRef): number {
  if (!job.observedFromStart) return job.startedAt;
  const snap = job.snapshot.find((s) => sameSlot(s, slot));
  if (snap?.mapped === true) return job.startedAt;
  const first = firstActiveAt(job, slot);
  return first === null ? job.startedAt : Math.max(job.startedAt, first);
}

function blankSnapshotSlot(slot: SlotRef): PrintSnapshotSlot {
  return { unit: slot.unit, tray: slot.tray, flat: flatSlotIndex(slot), locationId: null, spoolId: null, trayUuid: null, filamentId: null, type: null, color: null };
}

/**
 * Marks slots as active from `at` in a snapshot (a copy; a slot already marked keeps its first time).
 * A slot the snapshot doesn't list gets an entry without a spool (booked like a slot that had none).
 */
export function markSlotsActive(snapshot: readonly PrintSnapshotSlot[], slots: readonly (SlotRef | null)[], at: number): PrintSnapshotSlot[] {
  const out = snapshot.map((s) => ({ ...s }));
  for (const slot of slots) {
    if (!slot) continue;
    const entry = out.find((s) => sameSlot(s, slot));
    if (!entry) out.push({ ...blankSnapshotSlot(slot), activeFrom: at });
    else if (typeof entry.activeFrom !== "number") entry.activeFrom = at;
  }
  return out;
}

/** Marks the slots the slicer mapped at the start (a copy). */
export function markSlotsMapped(snapshot: readonly PrintSnapshotSlot[], mapping: readonly (SlotRef | null)[] | null | undefined): PrintSnapshotSlot[] {
  const out = snapshot.map((s) => ({ ...s }));
  for (const slot of mapping ?? []) {
    if (!slot) continue;
    const entry = out.find((s) => sameSlot(s, slot));
    if (!entry) out.push({ ...blankSnapshotSlot(slot), mapped: true });
    else entry.mapped = true;
  }
  return out;
}
