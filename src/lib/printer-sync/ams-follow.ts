/**
 * Printer sync, remaining grams of RFID spools from the AMS (server-only, synchronous, db first).
 *
 * The owner's rule (2026-12-12, "track it like Bambu does"): for a spool with a Bambu RFID tag the AMS
 * reading is a trusted estimate, and a weigh-in or a figure set by hand is an optional correction
 * that wins.
 *
 * - AMS grams: remain_g when the tray reports it, else remain % of the spool's net weight (the tag's
 *   weight only when the spool has none). A tray that reports no remain (-1: third-party spools, or
 *   the AMS's remain estimate turned off) gives nothing, so those spools keep print bookings and
 *   weigh-ins only.
 * - First link (claim -> existing spool, assigning a slot that reads an RFID tag): the AMS grams
 *   become the spool's remaining (an ams_sync event by the printer), unless the spool already has a
 *   person's weigh-in or remaining edit. A spool created from a claim starts at the AMS grams instead
 *   of the full net weight (claims.ts).
 * - Mode. "follow": the spool's newest figure is not a person's weigh-in / edit (only its starting
 *   weight, print bookings, ams_sync events). When a settled AMS reading differs from SPOOLROOM's
 *   remaining by more than the drift tolerance, SPOOLROOM follows it (ams_sync by the printer).
 *   "anchored": a person's weigh-in or edit is newer than any ams_sync. Nothing is overwritten; the
 *   drift badge and "Use AMS value" show instead (the old cross-check, with the baseline below).
 * - Never for a slot a print on that printer is using or may use while the print is running or
 *   waiting for its grams (printHold; per slot since the owner's decision 2026-12-12, so the other slots
 *   follow right away): per-print booking from Bambu Cloud runs first (precise grams), and the
 *   reading is checked again after it is booked. Booked grams and AMS movement then agree within the
 *   tolerance, so the two don't fight.
 * - Baseline (anchored spools): when the AMS remain first moves after a person's weigh-in / edit,
 *   the AMS value at that figure is stored (printer_sync_ams_baselines) and later readings are
 *   compared as AMS movement since then, so a weigh-in that disagrees with the AMS estimate doesn't
 *   keep the badge up. The offset stays with that figure, also after "Use AMS value".
 * - Tolerance: ±5 % of the spool's net weight (Bambu Studio's remain tolerance), at least 10 g.
 */
import "server-only";
import { and, desc, eq, gte, inArray, isNull, or, type SQL } from "drizzle-orm";
import { spools, usageEvents, type Spool, type UsageEvent } from "@/db/schema/inventory";
import { printerSyncAmsBaselines, printerSyncPrintJobs, printerSyncTrays, type PrinterSyncTrayRow } from "@/db/schema/printer-sync";
import { assertId, type DbLike } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import { getSpool, recordAcceptedAmsReading } from "@/lib/inventory/spools";
import { roundGrams } from "@/lib/inventory/weights";
import { sameSlot, type SlotRef } from "./ams-model";
import { jobSlots } from "./print-slots";

/** ±5 % of the spool's net weight (Bambu Studio's remain tolerance), at least 10 g. */
export const DRIFT_FRACTION = 0.05;
export const DRIFT_MIN_G = 10;
/** A print older than this that never ended doesn't hold the AMS follow back any more. */
export const PENDING_PRINT_MAX_AGE_MS = 48 * 60 * 60 * 1000;

type TrayReading = PrinterSyncTrayRow;

/** The newest reading of an RFID spool anywhere. */
function latestReading(db: DbLike, trayUuid: string): TrayReading | null {
  return db.select().from(printerSyncTrays).where(eq(printerSyncTrays.trayUuid, trayUuid)).orderBy(desc(printerSyncTrays.observedAt)).get() ?? null;
}

// ---------------------------------------------------------------------------
// AMS grams
// ---------------------------------------------------------------------------

export interface AmsGrams {
  amsG: number;
  /** remain % as reported, else the grams as a percent of the net weight. */
  amsPercent: number;
  basis: "remain_g" | "remain";
}

/** What the AMS says is left on a spool, or null when the tray reports no remain. */
export function amsGramsOf(r: { remainPct: number | null; remainG: number | null; weightG: number | null }, spool: Pick<Spool, "initialNetG">): AmsGrams | null {
  const net = spool.initialNetG > 0 ? spool.initialNetG : r.weightG !== null && r.weightG > 0 ? r.weightG : null;
  const pctValid = r.remainPct !== null && r.remainPct >= 0 && r.remainPct <= 100;
  if (r.remainG !== null && r.remainG >= 0) {
    const amsG = roundGrams(r.remainG);
    const amsPercent = pctValid ? r.remainPct! : net ? clampPct((amsG / net) * 100) : 0;
    return { amsG, amsPercent, basis: "remain_g" };
  }
  if (pctValid && net) return { amsG: roundGrams((r.remainPct! / 100) * net), amsPercent: r.remainPct!, basis: "remain" };
  return null;
}

function clampPct(v: number): number {
  return Math.max(0, Math.min(100, Math.round(v)));
}

/** The drift tolerance for a spool: 5 % of its net weight, at least 10 g. */
export function driftThresholdG(spool: Pick<Spool, "initialNetG">): number {
  return Math.max(DRIFT_MIN_G, roundGrams(spool.initialNetG * DRIFT_FRACTION));
}

function amsText(g: AmsGrams): string {
  return g.basis === "remain_g" ? `${Math.round(g.amsG)} g` : `${Math.round(g.amsPercent)}%`;
}

// ---------------------------------------------------------------------------
// Figures: a person's weigh-in / edit vs the AMS
// ---------------------------------------------------------------------------

/**
 * A person's own figure: a weigh-in, or a remaining set by hand (manual events that are not print
 * bookings and not written by the printer). The starting weight is not one: for an RFID spool it
 * was only the product's net weight, so the AMS reading replaces it.
 */
const personalCondition = or(
  eq(usageEvents.kind, "weigh_in"),
  and(eq(usageEvents.kind, "manual"), isNull(usageEvents.printTaskId), or(isNull(usageEvents.byPrinter), eq(usageEvents.byPrinter, false))),
);

export interface Figure {
  id: number;
  at: number;
  remainingG: number | null;
}

function newestEvent(db: DbLike, spoolId: number, cond: SQL | undefined): Figure | null {
  const row = db
    .select({ id: usageEvents.id, occurredAt: usageEvents.occurredAt, remainingG: usageEvents.remainingG })
    .from(usageEvents)
    .where(and(eq(usageEvents.spoolId, spoolId), cond))
    .orderBy(desc(usageEvents.occurredAt), desc(usageEvents.id))
    .get();
  return row ? { id: row.id, at: row.occurredAt.getTime(), remainingG: row.remainingG } : null;
}

/** The spool's newest weigh-in or remaining set by a person, or null. */
export function newestPersonalFigure(db: DbLike, spoolId: number): Figure | null {
  return newestEvent(db, spoolId, personalCondition);
}

function newestAmsSync(db: DbLike, spoolId: number): Figure | null {
  return newestEvent(db, spoolId, eq(usageEvents.kind, "ams_sync"));
}

export type AmsMode = "follow" | "anchored";

/** "anchored" when a person's weigh-in / edit is newer than every ams_sync event, else "follow". */
export function amsModeOf(db: DbLike, spoolId: number): { mode: AmsMode; personal: Figure | null } {
  const personal = newestPersonalFigure(db, spoolId);
  if (!personal) return { mode: "follow", personal: null };
  const sync = newestAmsSync(db, spoolId);
  const syncNewer = sync !== null && (sync.at > personal.at || (sync.at === personal.at && sync.id > personal.id));
  return { mode: syncNewer ? "follow" : "anchored", personal };
}

/**
 * What the printer reports right now (the domain passes it from the parser state): the active tray
 * and the tray it is switching to. Only used for the printer it came from, and only while a print
 * there is running.
 */
export interface LiveTrays {
  serial: string;
  activeTray: SlotRef | null;
  targetTray: SlotRef | null;
}

/** Slots a printer's pending prints hold back from the AMS follow: every slot, or the listed ones. */
export type PrintHold = { all: true } | { all: false; slots: SlotRef[] };

/**
 * The slots held back on a printer because a print there is running or waiting for its grams
 * (`running` / `awaiting_task`, started less than PENDING_PRINT_MAX_AGE_MS ago): the AMS already
 * dropped for them and SPOOLROOM hasn't booked the print yet. Null when nothing is pending.
 *
 * Per slot (the owner's decision 2026-12-12): every slot the job used or may use (print-slots.ts
 * jobSlots: its timeline, the slots marked active in its snapshot, the slicer's mapping at the start)
 * plus, while it runs, the tray the printer reports as active and the one it is switching to. A job
 * with no tray information at all (it started before SPOOLROOM saw it and no active tray has been
 * reported yet, or a print rebuilt from its end alone) holds the whole printer as before: SPOOLROOM
 * can't tell which spool it is printing from, and following that spool's AMS drop would count the
 * print twice once it is booked.
 */
export function printHold(db: DbLike, serial: string, now: number, live?: LiveTrays | null): PrintHold | null {
  const jobs = db
    .select({ status: printerSyncPrintJobs.status, snapshot: printerSyncPrintJobs.snapshot, timeline: printerSyncPrintJobs.timeline })
    .from(printerSyncPrintJobs)
    .where(
      and(
        eq(printerSyncPrintJobs.serial, serial),
        inArray(printerSyncPrintJobs.status, ["running", "awaiting_task"]),
        gte(printerSyncPrintJobs.startedAt, now - PENDING_PRINT_MAX_AGE_MS),
      ),
    )
    .all();
  if (!jobs.length) return null;
  const slots: SlotRef[] = [];
  const add = (s: SlotRef | null) => {
    if (s && !slots.some((o) => sameSlot(o, s))) slots.push({ unit: s.unit, tray: s.tray });
  };
  for (const job of jobs) {
    const used = jobSlots(job);
    if (!used.length) return { all: true };
    used.forEach(add);
    if (job.status === "running" && live && live.serial === serial) {
      add(live.activeTray);
      add(live.targetTray);
    }
  }
  return { all: false, slots };
}

/** A print on the printer is running or waiting for its grams and uses (or may use) this slot. */
export function slotHeldByPrint(db: DbLike, serial: string, slot: SlotRef, now: number, live?: LiveTrays | null): boolean {
  const hold = printHold(db, serial, now, live);
  if (!hold) return false;
  return hold.all || hold.slots.some((s) => sameSlot(s, slot));
}

// ---------------------------------------------------------------------------
// The cross-check
// ---------------------------------------------------------------------------

export interface AmsCrossCheck {
  spoolId: number;
  /** "follow": SPOOLROOM follows the AMS; "anchored": a person's weigh-in / edit wins (badge only). */
  mode: AmsMode;
  /**
   * The AMS grams SPOOLROOM compares with: the AMS reading, shifted by the offset a person's newest
   * weigh-in / edit had to the AMS when there is a baseline for it.
   */
  amsG: number;
  /** The AMS reading itself (no baseline offset). */
  rawAmsG: number;
  amsPercent: number;
  basis: AmsGrams["basis"];
  observedAt: number;
  remainingG: number;
  /** amsG - remainingG. */
  driftG: number;
  thresholdG: number;
  /** Beyond the tolerance and not suppressed. Follow-mode spools are brought in line on the next settled reading. */
  drifting: boolean;
  /**
   * Why nothing happens even if the numbers differ: "print_pending" (a print on the printer that is
   * running or waiting for its grams uses or may use this slot), "anchored" (a person weighed or set
   * the spool after the AMS last changed). Null otherwise.
   */
  suppressed: "print_pending" | "anchored" | null;
}

function crossCheckFor(db: DbLike, spool: Spool, r: TrayReading | null, now: number, live?: LiveTrays | null): AmsCrossCheck | null {
  if (!r || !spool.bambuTrayUuid || r.trayUuid !== spool.bambuTrayUuid) return null;
  const g = amsGramsOf(r, spool);
  if (!g) return null;
  const { mode, personal } = amsModeOf(db, spool.id);
  let amsG = g.amsG;
  if (personal) {
    const base = db.select().from(printerSyncAmsBaselines).where(eq(printerSyncAmsBaselines.spoolId, spool.id)).get();
    if (base && base.anchorEventId === personal.id) amsG = roundGrams(g.amsG + (base.remainingG - base.amsG));
  }
  amsG = Math.max(0, amsG);
  let suppressed: AmsCrossCheck["suppressed"] = null;
  if (slotHeldByPrint(db, r.serial, { unit: r.unitIndex, tray: r.trayIndex }, now, live)) suppressed = "print_pending";
  else if (mode === "anchored" && personal && (r.remainChangedAt ?? r.observedAt) <= personal.at) suppressed = "anchored";
  const thresholdG = driftThresholdG(spool);
  const driftG = roundGrams(amsG - spool.remainingG);
  return {
    spoolId: spool.id,
    mode,
    amsG,
    rawAmsG: g.amsG,
    amsPercent: g.amsPercent,
    basis: g.basis,
    observedAt: r.observedAt,
    remainingG: spool.remainingG,
    driftG,
    thresholdG,
    drifting: suppressed === null && Math.abs(driftG) > thresholdG,
    suppressed,
  };
}

/** The AMS cross-check of an RFID spool, or null (no tag, never seen, or no remain reported). */
export function getAmsCrossCheck(db: DbLike, spoolId: number, now: number = Date.now()): AmsCrossCheck | null {
  const spool = getSpool(db, spoolId);
  if (!spool || !spool.bambuTrayUuid || spool.status === "archived") return null;
  return crossCheckFor(db, spool, latestReading(db, spool.bambuTrayUuid), now);
}

/** Every RFID spool whose AMS reading is beyond the drift tolerance (for the badge / the card). */
export function listAmsDrift(db: DbLike, now: number = Date.now()): AmsCrossCheck[] {
  const rows = db.select().from(spools).where(isNull(spools.archivedAt)).all().filter((s) => s.bambuTrayUuid && s.status !== "archived");
  const out: AmsCrossCheck[] = [];
  for (const s of rows) {
    const c = crossCheckFor(db, s, latestReading(db, s.bambuTrayUuid!), now);
    if (c?.drifting) out.push(c);
  }
  return out;
}

/**
 * Called by the domain when a slot's reading changed. When the AMS remain of a linked RFID spool
 * moves for the first time since a person's newest weigh-in / edit, the value it had at that figure
 * (the previous reading) becomes the baseline the cross-check compares from.
 */
export function captureAmsBaseline(db: DbLike, prev: TrayReading | null, next: TrayReading, now: number): void {
  if (!prev || !prev.trayUuid || prev.trayUuid !== next.trayUuid) return;
  if (prev.remainPct === next.remainPct && prev.remainG === next.remainG) return;
  const spool = db.select().from(spools).where(eq(spools.bambuTrayUuid, prev.trayUuid)).get();
  if (!spool || spool.status === "archived") return;
  const figure = newestPersonalFigure(db, spool.id);
  if (!figure) return;
  // The AMS already moved after this figure: the baseline captured then (if any) stands.
  if (figure.at < (prev.remainChangedAt ?? prev.observedAt)) return;
  const existing = db.select().from(printerSyncAmsBaselines).where(eq(printerSyncAmsBaselines.spoolId, spool.id)).get();
  if (existing?.anchorEventId === figure.id) return;
  const g = amsGramsOf(prev, spool);
  if (!g) return;
  const values = { anchorEventId: figure.id, amsG: g.amsG, remainingG: figure.remainingG ?? spool.remainingG, setAt: now };
  db.insert(printerSyncAmsBaselines)
    .values({ spoolId: spool.id, ...values })
    .onConflictDoUpdate({ target: printerSyncAmsBaselines.spoolId, set: values })
    .run();
}

// ---------------------------------------------------------------------------
// Writers
// ---------------------------------------------------------------------------

/**
 * First link of an RFID tag to an existing spool: the AMS grams become its remaining (ams_sync by
 * the printer), unless the spool has a person's weigh-in or edit (that wins; the drift badge flow
 * applies). Returns the event, or null when nothing was written.
 */
export function applyAmsAtLink(db: DbLike, spoolId: number, now: number): UsageEvent | null {
  const spool = getSpool(db, spoolId);
  if (!spool || !spool.bambuTrayUuid || spool.status === "archived") return null;
  const r = latestReading(db, spool.bambuTrayUuid);
  if (!r || r.occupied !== true) return null;
  if (newestPersonalFigure(db, spool.id)) return null;
  const g = amsGramsOf(r, spool);
  if (!g || roundGrams(g.amsG) === roundGrams(spool.remainingG)) return null;
  return recordAcceptedAmsReading(
    db,
    { spoolId: spool.id, remainingG: g.amsG, amsPercent: g.amsPercent, note: `AMS reading when the RFID tag was linked (${amsText(g)})` },
    new Date(now),
    "printer",
  ).event;
}

/**
 * Follows the AMS for one linked RFID spool: when its newest settled reading differs from SPOOLROOM's
 * remaining by more than the tolerance, the spool is in follow mode and no print on that printer that
 * is running or waiting for its grams uses (or may use) its slot, remaining becomes the AMS grams
 * (ams_sync by the printer). `live` is what the printer reports right now (the domain's parser
 * state). Returns the event, or null when nothing was written.
 */
export function followAmsReading(db: DbLike, spoolId: number, now: number, live?: LiveTrays | null): UsageEvent | null {
  const spool = getSpool(db, spoolId);
  if (!spool || !spool.bambuTrayUuid || spool.status === "archived") return null;
  const r = latestReading(db, spool.bambuTrayUuid);
  if (!r || r.occupied !== true || !r.settled) return null;
  const check = crossCheckFor(db, spool, r, now, live);
  if (!check || check.mode !== "follow" || !check.drifting) return null;
  const text = check.basis === "remain_g" ? `${Math.round(check.rawAmsG)} g` : `${Math.round(check.amsPercent)}%`;
  return recordAcceptedAmsReading(
    db,
    { spoolId: spool.id, remainingG: check.amsG, amsPercent: check.amsPercent, note: `Followed the AMS reading (${text})` },
    new Date(now),
    "printer",
  ).event;
}

/** followAmsReading for the spool linked to a reading's RFID tag (a settled, occupied RFID tray). */
export function followAmsForReading(db: DbLike, reading: TrayReading, now: number, live?: LiveTrays | null): UsageEvent | null {
  if (!reading.trayUuid || reading.occupied !== true || !reading.settled) return null;
  const spool = db.select({ id: spools.id }).from(spools).where(eq(spools.bambuTrayUuid, reading.trayUuid)).get();
  return spool ? followAmsReading(db, spool.id, now, live) : null;
}

/** followAmsReading for every settled RFID tray a printer reported. Returns the spools that followed. */
export function followAmsForPrinter(db: DbLike, serial: string, now: number, live?: LiveTrays | null): number[] {
  const out: number[] = [];
  const rows = db.select().from(printerSyncTrays).where(eq(printerSyncTrays.serial, serial)).all();
  for (const r of rows) {
    const ev = followAmsForReading(db, r, now, live);
    if (ev) out.push(ev.spoolId);
  }
  return out;
}

/**
 * "Use the AMS value": remaining becomes the AMS grams SPOOLROOM compares with (ams_sync event,
 * source "ams"), and the spool follows the AMS from then on. Not while a print that uses the spool's
 * slot is running or waiting for its grams (it would be counted twice). Attributed to
 * `actorMemberId` (null = the owner).
 */
export function acceptAmsValue(db: DbLike, spoolId: number, now: number = Date.now(), actorMemberId: number | null = null): AmsCrossCheck {
  assertId(spoolId, "Spool");
  const check = getAmsCrossCheck(db, spoolId, now);
  if (!check) throw new InventoryError("invalid", "The AMS hasn't reported a remaining amount for this spool.");
  if (check.suppressed === "print_pending") {
    throw new InventoryError("conflict", "A print using this slot is still running or waiting for its grams. Try again once it's booked.");
  }
  recordAcceptedAmsReading(db, { spoolId, remainingG: check.amsG, amsPercent: check.amsPercent, note: "Used the AMS value" }, new Date(now), actorMemberId);
  return getAmsCrossCheck(db, spoolId, now)!;
}
