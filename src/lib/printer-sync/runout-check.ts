/**
 * Run-out warning: how a running print's slots stand right now (server-only, synchronous, DB only:
 * never a cloud call, so it is cheap to run on every progress or remain update).
 *
 * For each slot in the print's plan (runout-plan.ts) with planned grams: the spool loaded there now
 * (the same lookup print booking uses at the start, usage.ts snapshotSlots: the slot location's
 * newest loaded / open / sealed spool, which covers RFID claims and third-party slot assignments
 * alike), its remaining grams as SPOOLROOM shows them, and the math in print-notify/runout.ts. The
 * print's progress is the highest seen (printer_sync_print_jobs.last_percent, kept current on every
 * progress report), unless the caller passes a fresher one (the Printers card's live picture).
 *
 * A slot without a linked spool (or a printer that isn't set up) is "unknown": no warning.
 * AMS backup: another loaded spool in the same printer of the same product, or the same filament type
 * and folded color name (third-party too), is named as the one that may take over.
 */
import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import { products, spools } from "@/db/schema/inventory";
import type { DbLike } from "@/lib/inventory/db";
import { colorNameKey, filamentType, filamentTypeKey } from "@/lib/inventory/filament-type";
import { findPrinterBySerial, printerSlotLocations } from "@/lib/inventory/locations";
import { assessRunout, slotKeyOf, type RunoutAssessment } from "@/lib/print-notify/runout";
import { sameSlot, slotLabel, type SlotRef } from "./ams-model";
import { shareAnchorSince } from "./print-slots";
import { planOf } from "./runout-plan";
import { anchoredSince, type PrintJob } from "./usage";

/** Statuses of a spool that sits in a slot (as print snapshots read them). */
const IN_SLOT = ["loaded", "open", "sealed"] as const;

export interface RunoutSlotSpool {
  id: number;
  code: string;
  productId: number;
  remainingG: number;
}

export interface RunoutSlotLine extends RunoutAssessment {
  slot: SlotRef;
  slotKey: string;
  slotLabel: string;
  planG: number;
  spool: RunoutSlotSpool;
  /** Another loaded spool of the same filament in the same printer. */
  backup: { code: string; slotLabel: string } | null;
}

export interface RunoutCheck {
  /** Printer name as SPOOLROOM knows it (else the serial). */
  printerName: string;
  /** Slots with a plan and a spool: the assessment. */
  lines: RunoutSlotLine[];
  /** Slots with planned grams but no spool linked (nothing to judge). */
  unknown: SlotRef[];
}

interface Occupant {
  slot: SlotRef;
  spool: RunoutSlotSpool;
  typeKey: string;
  colorKey: string;
}

/** The spool in each slot of the printer right now, with what backup matching needs. */
function occupants(db: DbLike, serial: string): { printerName: string | null; list: Occupant[] } {
  const printer = findPrinterBySerial(db, serial);
  if (!printer || printer.cloudDeviceId !== serial) return { printerName: printer?.name ?? null, list: [] };
  const slots = printerSlotLocations(db, printer.id);
  if (!slots.length) return { printerName: printer.name, list: [] };
  const rows = db
    .select({
      id: spools.id,
      code: spools.code,
      productId: spools.productId,
      remainingG: spools.remainingG,
      locationId: spools.locationId,
      material: products.material,
      line: products.line,
      colorName: products.colorName,
    })
    .from(spools)
    .innerJoin(products, eq(spools.productId, products.id))
    .where(and(inArray(spools.locationId, slots.map((s) => s.location.id)), inArray(spools.status, [...IN_SLOT])))
    .orderBy(desc(spools.updatedAt))
    .all();
  const list: Occupant[] = [];
  for (const s of slots) {
    const r = rows.find((x) => x.locationId === s.location.id); // newest first, like snapshotSlots
    if (!r) continue;
    list.push({
      slot: { unit: s.unitIndex, tray: s.trayIndex },
      spool: { id: r.id, code: r.code, productId: r.productId, remainingG: r.remainingG },
      typeKey: filamentTypeKey(filamentType(r.material, r.line)),
      colorKey: colorNameKey(r.colorName),
    });
  }
  return { printerName: printer.name, list };
}

function backupFor(list: readonly Occupant[], self: Occupant): { code: string; slotLabel: string } | null {
  const others = list.filter((o) => !sameSlot(o.slot, self.slot) && o.spool.id !== self.spool.id);
  const sameProduct = others.find((o) => o.spool.productId === self.spool.productId);
  const sameKind = sameProduct ?? others.find((o) => o.typeKey !== "" && o.colorKey !== "" && o.typeKey === self.typeKey && o.colorKey === self.colorKey);
  return sameKind ? { code: sameKind.spool.code, slotLabel: slotLabel(sameKind.slot) } : null;
}

/**
 * Where a running print stands per planned slot. Null when the job isn't running or has no known plan.
 * `percent`: a fresher progress than the job's (null/undefined = the job's highest seen).
 */
export function checkRunout(db: DbLike, job: PrintJob, opts: { percent?: number | null } = {}): RunoutCheck | null {
  if (job.status !== "running") return null;
  const plan = planOf(job);
  if (plan.state !== "known") return null;
  const planned = plan.slots.filter((s) => s.grams > 0);
  if (!planned.length) return null;
  const { printerName, list } = occupants(db, job.serial);
  const percent = Math.max(opts.percent ?? -1, job.lastPercent ?? -1);
  const out: RunoutCheck = { printerName: printerName ?? job.serial, lines: [], unknown: [] };
  for (const p of planned) {
    const slot = { unit: p.unit, tray: p.tray };
    const occ = list.find((o) => sameSlot(o.slot, slot));
    if (!occ) {
      out.unknown.push(slot);
      continue;
    }
    // Nothing of this print came off the spool yet as far as the shown remaining goes when it was
    // set during the print (an anchor after the slot's use began), or when another spool than at the
    // start (or one put in after the start) sits in the slot now.
    const atStart = job.snapshot.find((s) => sameSlot(s, slot))?.spoolId ?? null;
    const swapped = atStart !== occ.spool.id;
    const current = swapped || anchoredSince(db, occ.spool.id, shareAnchorSince(job, slot));
    const a = assessRunout({ planG: p.grams, percent: percent >= 0 ? percent : null, remainingG: occ.spool.remainingG, remainingIsCurrent: current });
    if (!a) continue;
    out.lines.push({ ...a, slot, slotKey: slotKeyOf(slot), slotLabel: slotLabel(slot), planG: p.grams, spool: occ.spool, backup: backupFor(list, occ) });
  }
  return out;
}
