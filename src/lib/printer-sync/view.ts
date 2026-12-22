/**
 * Printer sync read model for the UI (server-only, synchronous, db first): what the Printers screen,
 * the Home AMS strip and the spool detail page render. It joins the printer's reported picture (the
 * parser state, live from the domain or the last saved copy), the stored tray readings, the owner's
 * printers / slots / spools and the open questions into plain, serializable view objects.
 *
 * Nothing here writes. No token, email or RFID id leaves this module: slots say "RFID" or not, and
 * the sync log stays timestamps and slot labels.
 */
import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { catalogItems } from "@/db/schema/catalog";
import { products, spools, type AmsUnitKind, type SpoolStatus } from "@/db/schema/inventory";
import { printerSyncState, type PrintJobStatus, type PrintResult, type PrintUsageStatus } from "@/db/schema/printer-sync";
import type { DbLike } from "@/lib/inventory/db";
import { AMS_KIND_LABEL, listPrinters, type PrinterView as InventoryPrinterView } from "@/lib/inventory/locations";
import { foldText, pickerSwatchHex } from "@/lib/inventory/product-search";
import type { SpoolOption } from "@/components/printer-sync/printer-sync-logic";
import type { DrawingSpec } from "@/components/pictures/drawn";
import { filamentDrawing, type FilamentLike } from "@/components/pictures/specs";
import { productPictures } from "@/lib/pictures/service";
import type { PictureRef } from "@/lib/pictures/types";
import type { SpoolListItem } from "@/lib/inventory/queries";
import { getSpool } from "@/lib/inventory/spools";
import { percentRemaining } from "@/lib/inventory/weights";
import { amsColorRgb, EXTERNAL_UNIT_INDEX, isAmsHtId, type SlotRef } from "./ams-model";
import {
  deriveBambuColorCode,
  getClaimOptions,
  getPrinterSetupOptions,
  listOpenPrompts,
  listTrayReadings,
  slotLabel,
  type ClaimMatch,
  type SyncPrompt,
  type TrayReading,
} from "./claims";
import { englishFor, type EnglishMap } from "@/lib/translate/detect";
import { loadEnglishNames } from "@/lib/translate/service";
import { getPrinterSyncDomain } from "./domain";
import { restorePrinterState, type PrinterState, type TrayState, type UnitState } from "./state";
import { listDevices } from "./store";
import { getAmsCrossCheck, listAmsDrift, listPrintJobs, listPrintUsage, runningJob, type AmsCrossCheck, type PrintJob } from "./usage";
import { runoutCardText } from "@/lib/print-notify/runout";
import { readyAt } from "./ready";
import { checkRunout } from "./runout-check";

// ---------------------------------------------------------------------------
// View types (serializable: handed to client components)
// ---------------------------------------------------------------------------

/** An emptied spool the AMS still reads in a slot (see SlotView.markedEmpty). */
export interface MarkedEmptySpoolView {
  id: number;
  code: string;
  colorName: string;
  swatchHex: string | readonly string[] | null;
}

export interface SpoolChipView {
  id: number;
  code: string;
  status: SpoolStatus;
  colorName: string;
  swatchHex: string | readonly string[] | null;
  productLabel: string;
  material: string;
  line: string | null;
  format: SpoolListItem["format"];
  remainingG: number;
  initialNetG: number;
  percent: number;
  /** Where remaining comes from: weighed, set by hand, the AMS or an estimate (prints, net weight). */
  remainingSource: SpoolListItem["remainingSource"];
}

export interface TrayView {
  /** true / false / null = not reported yet. */
  occupied: boolean | null;
  /** RFID read finished and the AMS is idle. */
  settled: boolean;
  /** The tray has a Bambu RFID tag (the id itself is never sent to the browser). */
  rfid: boolean;
  type: string | null;
  subBrands: string | null;
  /** "#RRGGBB" from the AMS (alpha dropped for the swatch). */
  hex: string | null;
  /** Catalog color name for an RFID tray when the 5-digit code can be derived, else null. */
  catalogColorName: string | null;
  colorCode: string | null;
  remainPct: number | null;
  remainG: number | null;
  weightG: number | null;
  observedAt: number;
}

export interface DriftView {
  amsG: number;
  amsPercent: number;
  driftG: number;
  thresholdG: number;
  drifting: boolean;
  observedAt: number;
  /** "follow": SPOOLROOM follows the AMS for this spool; "anchored": a person's weigh-in / edit wins. */
  mode: "follow" | "anchored";
  /** Why a gap doesn't count right now (a print waiting for its grams, a fresh weigh-in), or null. */
  suppressed: "print_pending" | "anchored" | null;
}

export interface SlotView {
  key: string;
  unit: number;
  tray: number;
  /** "AMS 1 slot 2", "External spool". */
  label: string;
  /** "Slot 2", or the unit name for single-slot units. */
  shortLabel: string;
  /** SPOOLROOM slot location (null while the printer isn't set up or lacks this unit). */
  locationId: number | null;
  /** A print is running and the toolhead is fed from this slot ("Printing"). */
  active: boolean;
  /** The toolhead holds this slot's filament (also when idle: the printer keeps the last one loaded). */
  loaded: boolean;
  /** What the AMS last reported for the slot (null: nothing yet). */
  reading: TrayView | null;
  spool: SpoolChipView | null;
  /**
   * No spool in the slot, but the RFID spool the AMS reads there is one SPOOLROOM has marked empty
   * (it left the slot then): named on the tile with "Put back in use" instead of "Not linked yet".
   */
  markedEmpty: MarkedEmptySpoolView | null;
  /** The slot's spool is linked to an RFID tag. */
  spoolRfidLinked: boolean;
  /** More than one spool on record in the slot (shouldn't happen). */
  extraSpools: number;
  drift: DriftView | null;
  /** Open question about this slot (claim / assign). */
  promptId: number | null;
  promptKind: "claim" | "assign" | null;
  /**
   * The spool's product picture (own photo, else the official one; Printers and Home only), loaded for every slot of the
   * page in one query. Null: show `drawing` instead.
   */
  picture: PictureRef | null;
  /**
   * The drawn fallback: the spool in its product's colors, or for a tray SPOOLROOM doesn't know the
   * spool in the AMS-reported color. Null for an empty or unreported slot (no picture at all).
   */
  drawing: DrawingSpec | null;
}

export interface UnitView {
  unit: number;
  kind: AmsUnitKind;
  label: string;
  kindLabel: string;
  /** As the AMS reports it: recorded reports show 5 for dry and 1 for wet. */
  humidityLevel: number | null;
  humidityPct: number | null;
  tempC: number | null;
  slots: SlotView[];
}

export interface PrintCardView {
  gcodeState: string | null;
  percent: number | null;
  layer: number | null;
  totalLayers: number | null;
  remainingMin: number | null;
  /** When it will be ready (ms), only while it prints and the printer is talking (ready.ts). */
  readyAt: number | null;
  /** The print's own page (/prints/<id>); null when SPOOLROOM has no job for it. */
  jobId: number | null;
  name: string | null;
  /** English title when the name is in another script and translated (src/lib/translate). */
  nameEnglish: string | null;
  active: boolean;
  /**
   * Run-out warning lines while they apply ("S-0066 may run out around 70 %"): slots of the running
   * print whose spool may not hold what is still to print (runout-check.ts). Empty otherwise.
   */
  runout: string[];
  /** The same warnings structured (the TV and Home Assistant draw their own text). */
  runoutWarnings: RunoutWarningView[];
}

/** One run-out warning: the spool, its slot, the percent of the print where it may run out. */
export interface RunoutWarningView {
  spoolCode: string;
  slotLabel: string;
  /** SlotView.key of the slot it is about. */
  slotKey: string;
  /** What is still to print from this slot, and what the spool has left for it now (whole grams, estimates). */
  neededG: number;
  leftG: number;
  /** Another loaded spool of the same filament in this printer, which AMS backup may take over with. */
  backup: { code: string; slotLabel: string } | null;
  /** 1..100; 100 = near the end. */
  atPercent: number;
  /** "S-0066 may run out around 70 %" */
  text: string;
}

export type PictureSource = "live" | "saved" | "none";

export interface PrinterCardView {
  serial: string;
  name: string;
  productName: string | null;
  online: boolean | null;
  /** SPOOLROOM printer linked to this serial (set up). */
  linkedPrinter: { id: number; name: string } | null;
  /** Bound to the connected Bambu account (false: only known from an earlier setup). */
  bound: boolean;
  /** Where the AMS picture comes from: this process's live state, the last saved copy, or nothing yet. */
  source: PictureSource;
  /** A full status frame arrived since the server started. */
  hasFullFrame: boolean;
  /** Any AMS data at all (else "waiting for printer report"). */
  hasAmsData: boolean;
  lastMessageAt: number | null;
  lastFullAt: number | null;
  savedAt: number | null;
  units: UnitView[];
  print: PrintCardView | null;
  setupPromptId: number | null;
}

export interface SetupPromptView {
  promptId: number;
  serial: string;
  deviceName: string | null;
  productName: string | null;
  units: { unit: number; label: string; trayCount: number }[];
  missingUnits: { unit: number; label: string; trayCount: number }[];
  linkedPrinterId: number | null;
  printers: { id: number; name: string; model: string; recommended: boolean; linked: boolean }[];
}

export interface ClaimCandidateView {
  spool: SpoolChipView;
  match: ClaimMatch;
  reason: string;
  locationLabel: string | null;
}

export interface CatalogSuggestionView {
  catalogItemId: number;
  label: string;
  colorName: string;
  hex: string | null;
  makerCode: string | null;
  netWeightG: number | null;
}

export interface ClaimPromptView {
  promptId: number;
  serial: string | null;
  printerName: string;
  slotLabel: string;
  locationId: number | null;
  type: string | null;
  subBrands: string | null;
  hex: string | null;
  colorName: string | null;
  colorCode: string | null;
  weightG: number | null;
  remainPct: number | null;
  candidates: ClaimCandidateView[];
  catalog: CatalogSuggestionView[];
  archivedSpool: { id: number; code: string } | null;
}

export interface AssignPromptView {
  promptId: number;
  serial: string | null;
  printerName: string;
  slotLabel: string;
  locationId: number | null;
  type: string | null;
  hex: string | null;
  previousSpool: SpoolChipView | null;
}

export interface PrintUsageView {
  unit: number;
  tray: number;
  slotLabel: string;
  grams: number;
  factor: number;
  status: PrintUsageStatus;
  reason: string | null;
  filamentType: string | null;
  spool: { id: number; code: string; colorName: string; swatchHex: string | readonly string[] | null } | null;
}

export interface PrintJobView {
  jobId: number;
  serial: string;
  printerName: string;
  name: string;
  nameEnglish: string | null;
  status: PrintJobStatus;
  result: PrintResult | null;
  startedAt: number;
  endedAt: number | null;
  lastPercent: number | null;
  reviewReason: string | null;
  cloudWeightG: number | null;
  /** "Look it up again" makes sense: a cloud task id and nothing booked yet. */
  canLookup: boolean;
  bookedG: number;
  usage: PrintUsageView[];
  /**
   * The slots the print fed from (active-tray timeline), or, when that is unknown, every slot that
   * held a spool when it started ("loaded"), each with the spool SPOOLROOM had there.
   */
  slotsUsed: { key: string; slotLabel: string; spool: SpoolChipView | null }[];
  slotsUsedFrom: "timeline" | "loaded";
}

export interface DriftListItem {
  spool: SpoolChipView;
  drift: DriftView;
}

export interface PrintersView {
  printers: PrinterCardView[];
  setup: SetupPromptView[];
  claims: ClaimPromptView[];
  assigns: AssignPromptView[];
  reviews: PrintJobView[];
  /** Prints waiting for the Bambu Cloud grams. */
  awaiting: PrintJobView[];
  recent: PrintJobView[];
  drift: DriftListItem[];
  /** Questions in total (setup + claims + assigns + reviews). */
  openCount: number;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function chip(s: SpoolListItem): SpoolChipView {
  return {
    id: s.id,
    code: s.code,
    status: s.status,
    colorName: s.colorName,
    swatchHex: pickerSwatchHex(s),
    productLabel: s.productLabel,
    material: s.material,
    line: s.line,
    format: s.format,
    remainingG: s.remainingG,
    initialNetG: s.initialNetG,
    percent: percentRemaining(s.remainingG, s.initialNetG),
    remainingSource: s.remainingSource,
  };
}

function driftView(c: AmsCrossCheck): DriftView {
  return {
    amsG: c.amsG,
    amsPercent: c.amsPercent,
    driftG: c.driftG,
    thresholdG: c.thresholdG,
    drifting: c.drifting,
    observedAt: c.observedAt,
    mode: c.mode,
    suppressed: c.suppressed,
  };
}

function rgb(color: string | null | undefined): string | null {
  const v = amsColorRgb(color ?? null);
  return v && /^#[0-9A-F]{6}$/i.test(v) ? v.toUpperCase() : null;
}

function defaultUnitLabel(kind: AmsUnitKind, unit: number): string {
  if (unit === EXTERNAL_UNIT_INDEX || kind === "external") return "External spool";
  if (isAmsHtId(unit) || kind === "ams_ht") return `AMS HT ${unit >= 128 ? unit - 127 : unit + 1}`;
  if (kind === "ams2_pro") return `AMS 2 Pro ${unit + 1}`;
  if (kind === "ams_lite") return "AMS lite";
  return `AMS ${unit + 1}`;
}

function shortSlotLabel(unitLabel: string, trayCount: number, tray: number): string {
  if (trayCount > 1) return `Slot ${tray + 1}`;
  return tray === 1 ? `${unitLabel} (left)` : unitLabel;
}

/** Catalog color name for a 5-digit code (BambuStudio rows), or null. */
function catalogColorName(db: DbLike, code: string | null): string | null {
  if (!code) return null;
  const row = db
    .select({ name: catalogItems.colorName })
    .from(catalogItems)
    .where(and(eq(catalogItems.source, "bambustudio"), eq(catalogItems.makerCode, code), isNull(catalogItems.staleAt)))
    .get();
  return row?.name ?? null;
}

function trayView(db: DbLike, r: TrayReading, cache: Map<string, { code: string | null; name: string | null }>): TrayView {
  let code: string | null = null;
  let name: string | null = null;
  if (r.occupied === true && r.trayUuid && r.trayIdName) {
    const key = `${r.filamentId ?? ""}|${r.trayIdName}`;
    let hit = cache.get(key);
    if (!hit) {
      const c = deriveBambuColorCode(db, r.filamentId, r.trayIdName);
      hit = { code: c, name: catalogColorName(db, c) };
      cache.set(key, hit);
    }
    code = hit.code;
    name = hit.name;
  }
  return {
    occupied: r.occupied,
    settled: r.settled,
    rfid: Boolean(r.trayUuid),
    type: r.trayType,
    subBrands: r.subBrands,
    hex: rgb(r.color),
    catalogColorName: name,
    colorCode: code,
    remainPct: r.remainPct,
    remainG: r.remainG,
    weightG: r.weightG,
    observedAt: r.observedAt,
  };
}

/**
 * A slot the readings table doesn't hold yet (an empty tray, or a report not settled into a reading):
 * what the printer's state knows, so an empty slot reads "Empty" rather than "Not reported".
 */
function stateTrayView(t: TrayState | null): TrayView | null {
  if (!t || t.occupied === null) return null;
  return {
    occupied: t.occupied,
    settled: false,
    rfid: Boolean(t.trayUuid),
    type: t.occupied ? t.type : null,
    subBrands: t.occupied ? t.subBrands : null,
    hex: t.occupied ? rgb(t.color) : null,
    catalogColorName: null,
    colorCode: null,
    remainPct: t.occupied ? t.remainPct : null,
    remainG: t.occupied ? t.remainG : null,
    weightG: t.occupied ? t.weightG : null,
    observedAt: t.updatedAt,
  };
}

/** The printer's parser state: live from this process, else the last saved copy. */
function printerPicture(db: DbLike, serial: string): { state: PrinterState | null; source: PictureSource; savedAt: number | null } {
  const row = db.select().from(printerSyncState).where(eq(printerSyncState.serial, serial)).get();
  const live = getPrinterSyncDomain()?.store.get(serial);
  if (live && (live.lastMessageAt !== null || live.units.length > 0)) return { state: live, source: "live", savedAt: row?.savedAt ?? null };
  if (!row) return { state: null, source: "none", savedAt: null };
  try {
    const restored = restorePrinterState(serial, JSON.parse(row.state));
    return { state: restored, source: restored.units.length || restored.lastMessageAt ? "saved" : "none", savedAt: row.savedAt };
  } catch {
    return { state: null, source: "none", savedAt: row.savedAt };
  }
}

function printCard(state: PrinterState | null, english: EnglishMap): PrintCardView | null {
  if (!state) return null;
  const p = state.print;
  if (!p.gcodeState && !p.active) return null;
  return {
    gcodeState: p.gcodeState,
    percent: p.percent,
    layer: p.layer,
    totalLayers: p.totalLayers,
    remainingMin: p.remainingMin,
    readyAt: null,
    jobId: null,
    name: p.subtaskName,
    nameEnglish: englishFor(english, p.subtaskName),
    active: p.active,
    runout: [],
    runoutWarnings: [],
  };
}

/** The running print's run-out warnings (DB only; nothing unless a plan is known and a slot is at risk). */
function runoutWarnings(db: DbLike, job: PrintJob | null, percent: number | null): RunoutWarningView[] {
  try {
    if (!job || job.planGramsJson === null) return [];
    const check = checkRunout(db, job, { percent });
    return (check?.lines ?? [])
      .filter((l) => l.atRisk)
      .map((l) => ({
        spoolCode: l.spool.code,
        slotLabel: l.slotLabel,
        slotKey: l.slotKey,
        neededG: Math.ceil(l.neededG),
        leftG: Math.floor(l.leftG),
        backup: l.backup,
        atPercent: l.runoutPercent,
        text: runoutCardText(l.spool.code, l.runoutPercent),
      }));
  } catch {
    return []; // a warning line must never break the Printers screen
  }
}

/** A running print with what only the database or the clock knows: its job, its warnings, when it is ready. */
function runningPrint(db: DbLike, serial: string, print: PrintCardView | null, talking: boolean): PrintCardView | null {
  if (!print?.active || print.gcodeState === "FINISH" || print.gcodeState === "FAILED") return print;
  const job = runningJob(db, serial);
  const warnings = runoutWarnings(db, job, print.percent);
  return {
    ...print,
    jobId: job?.id ?? null,
    readyAt: talking && print.gcodeState === "RUNNING" ? readyAt(print.remainingMin, syncClock()) : null,
    runout: warnings.map((w) => w.text),
    runoutWarnings: warnings,
  };
}

function sameSlot(a: SlotRef | null | undefined, unit: number, tray: number): boolean {
  return Boolean(a && a.unit === unit && a.tray === tray);
}

// ---------------------------------------------------------------------------
// Printers
// ---------------------------------------------------------------------------

interface PrinterSources {
  serial: string;
  name: string;
  productName: string | null;
  online: boolean | null;
  bound: boolean;
  linked: InventoryPrinterView | null;
}

function printerSources(db: DbLike): PrinterSources[] {
  const devices = listDevices(db);
  const printers = listPrinters(db);
  const out: PrinterSources[] = devices.map((d) => ({
    serial: d.serial,
    name: d.name,
    productName: d.productName,
    online: d.online,
    bound: true,
    linked: printers.find((p) => p.cloudDeviceId === d.serial) ?? null,
  }));
  // Printers set up earlier whose serial is no longer bound (account disconnected): keep their slots visible.
  for (const p of printers) {
    if (p.cloudDeviceId && !out.some((o) => o.serial === p.cloudDeviceId)) {
      out.push({ serial: p.cloudDeviceId, name: p.name, productName: p.model, online: null, bound: false, linked: p });
    }
  }
  return out;
}

/**
 * Spools marked empty whose RFID tray the AMS still reads, by tray UUID: one query per printer, and
 * none when no tray has a UUID.
 */
function markedEmptyByUuid(
  db: DbLike,
  readings: readonly { occupied: boolean | null; trayUuid: string | null }[],
): Map<string, MarkedEmptySpoolView> {
  const uuids = [...new Set(readings.flatMap((r) => (r.occupied === true && r.trayUuid ? [r.trayUuid] : [])))];
  const out = new Map<string, MarkedEmptySpoolView>();
  if (uuids.length === 0) return out;
  const rows = db
    .select({
      id: spools.id,
      code: spools.code,
      uuid: spools.bambuTrayUuid,
      colorName: products.colorName,
      storeHex: products.storeHex,
      colorHexes: products.colorHexes,
    })
    .from(spools)
    .innerJoin(products, eq(spools.productId, products.id))
    .where(and(eq(spools.status, "empty"), inArray(spools.bambuTrayUuid, uuids)))
    .all();
  for (const r of rows) if (r.uuid) out.set(r.uuid, { id: r.id, code: r.code, colorName: r.colorName, swatchHex: pickerSwatchHex(r) });
  return out;
}

/** A slot whose picture is filled in after every card is built (one picture query per page). */
type PendingPicture = { slot: SlotView; productId: number };

function buildPrinterCard(
  db: DbLike,
  src: PrinterSources,
  prompts: SyncPrompt[],
  cache: Map<string, { code: string | null; name: string | null }>,
  pictures: PendingPicture[],
  english: EnglishMap,
): PrinterCardView {
  const { state, source, savedAt } = printerPicture(db, src.serial);
  const readings = listTrayReadings(db, src.serial);
  const linked = src.linked;
  const emptied = markedEmptyByUuid(db, readings);

  // Units: what the printer reports, plus any SPOOLROOM unit of the linked printer it doesn't (yet).
  const unitMap = new Map<number, { kind: AmsUnitKind; trayCount: number; state: UnitState | null }>();
  for (const u of state?.units ?? []) unitMap.set(u.unit, { kind: u.kind, trayCount: Math.max(1, u.trayCount), state: u });
  for (const u of linked?.units ?? []) {
    if (!unitMap.has(u.unitIndex)) unitMap.set(u.unitIndex, { kind: u.kind, trayCount: u.trayCount, state: null });
  }
  // Readings for units neither knows (e.g. a reading stored before the state was saved).
  for (const r of readings) {
    if (!unitMap.has(r.unitIndex)) {
      const kind: AmsUnitKind = r.unitIndex === EXTERNAL_UNIT_INDEX ? "external" : isAmsHtId(r.unitIndex) ? "ams_ht" : "ams";
      unitMap.set(r.unitIndex, { kind, trayCount: kind === "ams" ? 4 : 1, state: null });
    }
  }

  const active = state?.activeTray ?? null;
  const printing = Boolean(state?.print.active);
  const units: UnitView[] = [...unitMap.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([unit, u]) => {
      const inv = linked?.units.find((x) => x.unitIndex === unit) ?? null;
      const label = inv?.displayName ?? defaultUnitLabel(u.kind, unit);
      const trays = new Set<number>();
      for (let t = 0; t < (unit === EXTERNAL_UNIT_INDEX ? 1 : u.trayCount); t++) trays.add(t);
      // The external deputy holder (dual-nozzle printers) shows only when the printer reports something there.
      for (const r of readings) if (r.unitIndex === unit && (unit !== EXTERNAL_UNIT_INDEX || r.occupied === true)) trays.add(r.trayIndex);
      for (const s of inv?.slots ?? []) trays.add(s.trayIndex);
      const slots: SlotView[] = [...trays]
        .sort((a, b) => a - b)
        .map((tray) => {
          const reading = readings.find((r) => r.unitIndex === unit && r.trayIndex === tray) ?? null;
          const invSlot = inv?.slots.find((s) => s.trayIndex === tray) ?? null;
          const spoolItem = invSlot?.spool ?? null;
          const full = spoolItem ? getSpool(db, spoolItem.id) : null;
          const check = spoolItem ? getAmsCrossCheck(db, spoolItem.id) : null;
          const prompt = prompts.find(
            (p) => (p.kind === "claim" || p.kind === "assign") && p.unitIndex === unit && p.trayIndex === tray,
          );
          const trayReading = reading ? trayView(db, reading, cache) : stateTrayView(u.state?.trays.find((x) => x.slot.tray === tray) ?? null);
          const view: SlotView = {
            key: `${unit}:${tray}`,
            unit,
            tray,
            label: slotLabel({ unit, tray }),
            shortLabel: shortSlotLabel(label, unit === EXTERNAL_UNIT_INDEX ? 1 : u.trayCount, tray),
            locationId: invSlot?.location.id ?? null,
            active: printing && sameSlot(active, unit, tray),
            loaded: sameSlot(active, unit, tray),
            reading: trayReading,
            spool: spoolItem ? chip(spoolItem) : null,
            markedEmpty: !spoolItem && reading?.occupied === true && reading.trayUuid ? (emptied.get(reading.trayUuid) ?? null) : null,
            spoolRfidLinked: Boolean(full?.bambuTrayUuid),
            extraSpools: Math.max(0, (invSlot?.spools.length ?? 0) - 1),
            drift: check ? driftView(check) : null,
            promptId: prompt?.id ?? null,
            promptKind: prompt ? (prompt.kind as "claim" | "assign") : null,
            picture: null,
            drawing: slotDrawing(spoolItem, trayReading),
          };
          if (spoolItem) pictures.push({ slot: view, productId: spoolItem.productId });
          return view;
        });
      return {
        unit,
        kind: u.kind,
        label,
        kindLabel: AMS_KIND_LABEL[u.kind],
        humidityLevel: u.state?.humidityLevel ?? null,
        humidityPct: u.state?.humidityPct ?? null,
        tempC: u.state?.tempC ?? null,
        slots,
      };
    });

  const setup = prompts.find((p) => p.kind === "printer_setup");
  return {
    serial: src.serial,
    name: linked?.name ?? src.name,
    productName: src.productName,
    online: state?.online ?? src.online,
    linkedPrinter: linked ? { id: linked.id, name: linked.name } : null,
    bound: src.bound,
    source,
    hasFullFrame: source === "live" && Boolean(state?.hasFullFrame),
    hasAmsData: Boolean(state?.lastAmsAt) || readings.length > 0,
    lastMessageAt: state?.lastMessageAt ?? null,
    lastFullAt: state?.lastFullAt ?? null,
    savedAt,
    units,
    print: runningPrint(db, src.serial, printCard(state, english), source === "live" && (state?.online ?? src.online) !== false),
    setupPromptId: setup?.id ?? null,
  };
}

/**
 * Every synced printer (bound or set up) with its AMS units and slots. `pictures`: also load each
 * slot's product picture (the screens that show slot tiles; the TV dashboard and the spool page don't).
 */
export function listPrinterCards(db: DbLike, opts: { pictures?: boolean } = {}): PrinterCardView[] {
  const cache = new Map<string, { code: string | null; name: string | null }>();
  const prompts = listOpenPrompts(db);
  const pending: PendingPicture[] = [];
  const english = loadEnglishNames(db);
  const cards = printerSources(db).map((src) => buildPrinterCard(db, src, prompts.filter((p) => p.serial === src.serial), cache, pending, english));
  // Every slot's picture in one query (Phase 7: nothing per slot).
  if (opts.pictures && pending.length) {
    const found = productPictures(db, pending.map((p) => p.productId));
    for (const p of pending) p.slot.picture = found.get(p.productId) ?? null;
  }
  return cards;
}

/**
 * The drawn spool for a slot: a known spool in its product's colors (third-party too); a tray
 * SPOOLROOM doesn't know in the color the AMS reports (no hex: the neutral "?" spool); nothing for
 * an empty or unreported slot.
 */
export function slotDrawing(
  spool: FilamentLike | null,
  reading: (Pick<TrayView, "occupied" | "hex"> & { remainPct?: number | null }) | null,
): DrawingSpec | null {
  if (spool) return filamentDrawing(spool);
  if (reading?.occupied !== true) return null;
  const spec: DrawingSpec = { kind: "filament", hexes: reading.hex ? [reading.hex] : [], format: "spool" };
  if (typeof reading.remainPct === "number") spec.fill = Math.min(1, Math.max(0, reading.remainPct / 100));
  return spec;
}

// ---------------------------------------------------------------------------
// Questions
// ---------------------------------------------------------------------------

function unitLabels(units: readonly { unit: number; kind: AmsUnitKind; trayCount: number }[]) {
  return units.map((u) => ({ unit: u.unit, label: defaultUnitLabel(u.kind, u.unit), trayCount: u.trayCount }));
}

function setupView(db: DbLike, p: SyncPrompt): SetupPromptView | null {
  try {
    const o = getPrinterSetupOptions(db, p.id);
    return {
      promptId: p.id,
      serial: o.payload.serial,
      deviceName: o.payload.deviceName,
      productName: o.payload.productName,
      units: unitLabels(o.payload.units ?? []),
      missingUnits: unitLabels(o.payload.missingUnits ?? []),
      linkedPrinterId: o.payload.printerId,
      printers: o.printers
        .map((x) => ({ id: x.id, name: x.name, model: x.model, recommended: x.recommended, linked: x.linkedSerial === o.payload.serial }))
        .sort((a, b) => Number(b.linked) - Number(a.linked) || Number(b.recommended) - Number(a.recommended) || a.name.localeCompare(b.name)),
    };
  } catch {
    return null;
  }
}

function payloadText(p: SyncPrompt, key: string): string | null {
  const v = (p.payload as Record<string, unknown>)[key];
  return typeof v === "string" && v.trim() ? v : null;
}

function payloadNumber(p: SyncPrompt, key: string): number | null {
  const v = (p.payload as Record<string, unknown>)[key];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function claimView(db: DbLike, p: SyncPrompt): ClaimPromptView | null {
  try {
    const o = getClaimOptions(db, p.id);
    const archived = o.linkedArchivedSpoolId ? getSpool(db, o.linkedArchivedSpoolId) : null;
    return {
      promptId: p.id,
      serial: p.serial,
      printerName: payloadText(p, "printerName") ?? "Printer",
      slotLabel: payloadText(p, "slotLabel") ?? (p.unitIndex !== null && p.trayIndex !== null ? slotLabel({ unit: p.unitIndex, tray: p.trayIndex }) : "A slot"),
      locationId: p.locationId,
      type: o.identity.type,
      subBrands: o.identity.subBrands,
      hex: rgb(o.identity.color),
      colorName: catalogColorName(db, o.colorCode),
      colorCode: o.colorCode,
      weightG: payloadNumber(p, "weightG"),
      remainPct: payloadNumber(p, "remainPct"),
      candidates: o.candidates.map((c) => ({ spool: chip(c.spool), match: c.match, reason: c.reason, locationLabel: c.spool.locationLabel })),
      catalog: o.catalog.map((c) => ({
        catalogItemId: c.catalogItemId,
        label: [c.brandName, c.line?.trim() || c.material].filter(Boolean).join(" "),
        colorName: c.colorName,
        hex: c.hex,
        makerCode: c.makerCode,
        netWeightG: c.defaultNetWeightG,
      })),
      archivedSpool: archived ? { id: archived.id, code: archived.code } : null,
    };
  } catch {
    return null;
  }
}

function assignView(p: SyncPrompt, spoolsById: Map<number, SpoolListItem>): AssignPromptView {
  const prev = payloadNumber(p, "previousSpoolId");
  const prevItem = prev !== null ? spoolsById.get(prev) : undefined;
  return {
    promptId: p.id,
    serial: p.serial,
    printerName: payloadText(p, "printerName") ?? "Printer",
    slotLabel: payloadText(p, "slotLabel") ?? (p.unitIndex !== null && p.trayIndex !== null ? slotLabel({ unit: p.unitIndex, tray: p.trayIndex }) : "A slot"),
    locationId: p.locationId,
    type: payloadText(p, "type"),
    hex: rgb(payloadText(p, "color")),
    previousSpool: prevItem && prevItem.status !== "archived" && prevItem.status !== "empty" ? chip(prevItem) : null,
  };
}

function jobView(db: DbLike, job: PrintJob, names: Map<string, string>, spoolsById: Map<number, SpoolListItem>, english: EnglishMap): PrintJobView {
  const usage = listPrintUsage(db, job.id).map((u): PrintUsageView => {
    const s = u.spoolId !== null ? spoolsById.get(u.spoolId) : undefined;
    return {
      unit: u.unitIndex,
      tray: u.trayIndex,
      slotLabel: slotLabel({ unit: u.unitIndex, tray: u.trayIndex }),
      grams: u.grams,
      factor: u.factor,
      status: u.status,
      reason: u.reason,
      filamentType: u.filamentType,
      spool: s ? { id: s.id, code: s.code, colorName: s.colorName, swatchHex: pickerSwatchHex(s) } : null,
    };
  });
  const fed: { unit: number; tray: number }[] = [];
  for (const t of job.timeline) {
    if (t.unit === null || t.tray === null) continue;
    if (!fed.some((f) => f.unit === t.unit && f.tray === t.tray)) fed.push({ unit: t.unit, tray: t.tray });
  }
  const slotsUsedFrom: PrintJobView["slotsUsedFrom"] = fed.length ? "timeline" : "loaded";
  const slotRefs = fed.length ? fed : job.snapshot.filter((s) => s.spoolId !== null).map((s) => ({ unit: s.unit, tray: s.tray }));
  const slotsUsed = slotRefs.map((ref) => {
    const snap = job.snapshot.find((s) => s.unit === ref.unit && s.tray === ref.tray);
    const s = snap?.spoolId != null ? spoolsById.get(snap.spoolId) : undefined;
    return { key: `${ref.unit}:${ref.tray}`, slotLabel: slotLabel(ref), spool: s ? chip(s) : null };
  });
  return {
    jobId: job.id,
    serial: job.serial,
    printerName: names.get(job.serial) ?? job.serial,
    name: job.subtaskName?.trim() || "Untitled print",
    nameEnglish: englishFor(english, job.subtaskName),
    status: job.status,
    result: job.result,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    lastPercent: job.lastPercent,
    reviewReason: job.reviewReason,
    cloudWeightG: job.cloudWeightG,
    canLookup: job.status === "needs_review" && Boolean(job.taskId) && usage.length === 0,
    bookedG: usage.filter((u) => u.status === "booked").reduce((sum, u) => sum + u.grams, 0),
    usage,
    slotsUsed,
    slotsUsedFrom,
  };
}

// ---------------------------------------------------------------------------
// The Printers screen
// ---------------------------------------------------------------------------

export function getPrintersView(db: DbLike, spoolItems: readonly SpoolListItem[]): PrintersView {
  const spoolsById = new Map(spoolItems.map((s) => [s.id, s]));
  const printers = listPrinterCards(db, { pictures: true });
  const names = new Map(printers.map((p) => [p.serial, p.name]));
  const english = loadEnglishNames(db);
  const prompts = listOpenPrompts(db);

  const setup = prompts.filter((p) => p.kind === "printer_setup").map((p) => setupView(db, p)).filter((v): v is SetupPromptView => v !== null);
  const claims = prompts.filter((p) => p.kind === "claim").map((p) => claimView(db, p)).filter((v): v is ClaimPromptView => v !== null);
  const assigns = prompts.filter((p) => p.kind === "assign").map((p) => assignView(p, spoolsById));
  const reviews = listPrintJobs(db, { statuses: ["needs_review"], limit: 50 }).map((j) => jobView(db, j, names, spoolsById, english));
  const awaiting = listPrintJobs(db, { statuses: ["awaiting_task"], limit: 20 }).map((j) => jobView(db, j, names, spoolsById, english));
  const recent = listPrintJobs(db, { statuses: ["booked"], limit: 8 }).map((j) => jobView(db, j, names, spoolsById, english));

  const drift: DriftListItem[] = [];
  for (const c of listAmsDrift(db)) {
    const s = spoolsById.get(c.spoolId);
    if (!s) continue;
    drift.push({
      spool: chip(s),
      drift: driftView(c),
    });
  }

  return {
    printers,
    setup,
    claims,
    assigns,
    reviews,
    awaiting,
    recent,
    drift,
    openCount: setup.length + claims.length + assigns.length + reviews.length,
  };
}

// ---------------------------------------------------------------------------
// Home strip and spool detail
// ---------------------------------------------------------------------------

export interface HomeStripView {
  printers: PrinterCardView[];
  openCount: number;
  driftCount: number;
}

/** The Home AMS strip: printers with their slots plus how many questions and drift badges wait. */
export function getHomeStripView(db: DbLike): HomeStripView {
  const printers = listPrinterCards(db, { pictures: true });
  const prompts = listOpenPrompts(db);
  return {
    printers,
    openCount: prompts.length,
    driftCount: printers.length ? listAmsDrift(db).length : 0,
  };
}

export interface SpoolPrinterSyncView {
  rfidLinked: boolean;
  /** The printer slot the spool sits in, when it's a synced printer. */
  slot: { printerName: string; label: string; active: boolean } | null;
  drift: DriftView | null;
}

/** Printer facts for one spool's detail page (null when there's nothing printer-related to say). */
export function getSpoolPrinterSyncView(db: DbLike, spoolId: number): SpoolPrinterSyncView | null {
  const spool = getSpool(db, spoolId);
  if (!spool) return null;
  const check = getAmsCrossCheck(db, spoolId);
  let slot: SpoolPrinterSyncView["slot"] = null;
  if (spool.locationId !== null) {
    for (const p of listPrinterCards(db)) {
      for (const u of p.units) {
        const s = u.slots.find((x) => x.locationId === spool.locationId);
        if (s) slot = { printerName: p.name, label: s.label, active: s.active };
      }
    }
  }
  if (!spool.bambuTrayUuid && !slot && !check) return null;
  return {
    rfidLinked: Boolean(spool.bambuTrayUuid),
    slot,
    drift: check ? driftView(check) : null,
  };
}

// ---------------------------------------------------------------------------
// Spool options for the pickers
// ---------------------------------------------------------------------------

/** Sealed, open and loaded spools as picker options (searchable, rankable on the client). */
export function spoolOptions(items: readonly SpoolListItem[]): SpoolOption[] {
  return items
    .filter((s) => s.status === "sealed" || s.status === "open" || s.status === "loaded")
    .map((s) => ({
      id: s.id,
      code: s.code,
      seq: s.seq,
      status: s.status,
      colorName: s.colorName,
      swatchHex: pickerSwatchHex(s),
      storeHex: s.storeHex,
      productLabel: s.productLabel,
      material: s.material,
      remainingG: s.remainingG,
      initialNetG: s.initialNetG,
      locationId: s.locationId,
      locationLabel: s.locationLabel,
      searchText: foldText(
        [s.code, s.code.replace("-", ""), s.productLabel, s.colorName, s.bambuColorCode ?? "", s.storeHex ?? "", s.locationLabel ?? ""].join(" "),
      ),
    }));
}

/** The request's clock for the printer screens (read once per render after `connection()`). */
export function syncClock(): number {
  return Date.now();
}
