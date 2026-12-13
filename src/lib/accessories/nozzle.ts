/**
 * The nozzle a printer reports over MQTT, and the "which hotend is on it now?" check (server-only).
 *
 * Printer sync's parser (state.ts) emits NozzleReported when a printer's reported diameter or type
 * changes; domain.ts stores it here. Nothing is installed or changed automatically: when the report
 * disagrees with the hotend SPOOLROOM has on that printer (or none is set), the Printers screen and
 * Accessories show a check asking the owner which hotend is installed. "Keep as is" remembers this
 * exact report + installed hotend, so the check comes back only when either changes.
 * Only extruder 0 is compared (one hotend per printer); others are stored for later.
 */
import "server-only";
import { and, eq } from "drizzle-orm";
import { accessories, printerNozzleReports, type PrinterNozzleReportRow } from "@/db/schema/accessories";
import { printers } from "@/db/schema/inventory";
import type { DbLike } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import { describeReportedNozzle, knownDiameter, nozzleDisagrees, nozzleSignature, parseNozzleType, specTitle } from "./spec";

export interface NozzleReportInput {
  serial: string;
  extruder: number;
  diameterMm: number | null;
  rawType: string | null;
  at: number;
}

/** Stores what the printer reports. Returns true when it differs from what was stored before. */
export function recordNozzleReport(db: DbLike, r: NozzleReportInput): boolean {
  if (!Number.isInteger(r.extruder) || r.extruder < 0 || r.extruder > 15) return false;
  const diameter = r.diameterMm !== null && r.diameterMm > 0 && r.diameterMm < 5 ? r.diameterMm : null;
  const rawType = r.rawType ? r.rawType.slice(0, 40) : null;
  const material = parseNozzleType(rawType).material;
  const prev = db
    .select()
    .from(printerNozzleReports)
    .where(and(eq(printerNozzleReports.serial, r.serial), eq(printerNozzleReports.extruder, r.extruder)))
    .get();
  const changed = !prev || prev.diameterMm !== diameter || prev.rawType !== rawType;
  db.insert(printerNozzleReports)
    .values({ serial: r.serial, extruder: r.extruder, diameterMm: diameter, material, rawType, reportedAt: r.at })
    .onConflictDoUpdate({
      target: [printerNozzleReports.serial, printerNozzleReports.extruder],
      set: { diameterMm: diameter, material, rawType, reportedAt: r.at },
    })
    .run();
  return changed;
}

export interface NozzleCheckView {
  printerId: number;
  printerName: string;
  serial: string;
  /** "0.4 mm hardened steel". */
  reported: string;
  diameterMm: number | null;
  /** The reported size if it is one SPOOLROOM tracks (0.2 / 0.4 / 0.6 / 0.8), for "Add this hotend". */
  knownDiameterMm: number | null;
  material: PrinterNozzleReportRow["material"];
  reportedAt: number;
  /** What SPOOLROOM has installed, if anything. */
  installedTitle: string | null;
  installedId: number | null;
  /** Needs the owner's answer (the report disagrees and the owner hasn't said "keep as is" to this). */
  open: boolean;
  signature: string;
}

/** The latest report for each printer linked to a serial, with the installed hotend. */
export function nozzleReports(db: DbLike): NozzleCheckView[] {
  const reports = db.select().from(printerNozzleReports).where(eq(printerNozzleReports.extruder, 0)).all();
  if (reports.length === 0) return [];
  const out: NozzleCheckView[] = [];
  for (const p of db.select().from(printers).all()) {
    if (p.archivedAt) continue;
    const serial = p.cloudDeviceId ?? p.serial;
    const rep = serial ? reports.find((r) => r.serial === serial) : undefined;
    if (!rep || !serial) continue;
    const hot = db
      .select()
      .from(accessories)
      .where(and(eq(accessories.installedPrinterId, p.id), eq(accessories.kind, "hotend")))
      .get();
    const installed = hot && hot.nozzleDiameterMm !== null && hot.nozzleMaterial !== null ? { id: hot.id, nozzleDiameterMm: hot.nozzleDiameterMm, nozzleMaterial: hot.nozzleMaterial } : null;
    const signature = nozzleSignature(rep, installed?.id ?? null);
    const disagrees = nozzleDisagrees(rep, installed);
    out.push({
      printerId: p.id,
      printerName: p.name,
      serial,
      reported: describeReportedNozzle(rep.diameterMm, rep.rawType),
      diameterMm: rep.diameterMm,
      knownDiameterMm: knownDiameter(rep.diameterMm),
      material: rep.material,
      reportedAt: rep.reportedAt,
      installedTitle: hot ? `${specTitle({ kind: "hotend", nozzleDiameterMm: hot.nozzleDiameterMm, nozzleMaterial: hot.nozzleMaterial, plateType: null })}${hot.label ? ` (${hot.label})` : ""}` : null,
      installedId: hot?.id ?? null,
      open: disagrees && rep.dismissedSignature !== signature,
      signature,
    });
  }
  return out;
}

export function openNozzleChecks(db: DbLike): NozzleCheckView[] {
  return nozzleReports(db).filter((c) => c.open);
}

/** "Keep as is": hides the check until the report or the installed hotend changes. */
export function dismissNozzleCheck(db: DbLike, printerId: number): void {
  const check = nozzleReports(db).find((c) => c.printerId === printerId);
  if (!check) throw new InventoryError("not_found", "There's no nozzle report for that printer.");
  db.update(printerNozzleReports)
    .set({ dismissedSignature: check.signature })
    .where(and(eq(printerNozzleReports.serial, check.serial), eq(printerNozzleReports.extruder, 0)))
    .run();
}
