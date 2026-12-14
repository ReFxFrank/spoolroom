/**
 * The Home Assistant feed (server-only, synchronous, read-only): exactly the JSON of
 * GET /api/ha/v1/state in docs/home-assistant.md, built from the same services the web app and the
 * TV use, so the numbers always match what SPOOLROOM shows:
 *
 * - printers: the synced Bambu printers as the TV sees them (tvPrintersAndAlerts: the online rule,
 *   job fields only while not idle/offline, AMS slots with the spool SPOOLROOM has there or what the
 *   AMS reports for a tray it doesn't know), then printers set up by hand without a Bambu link
 *   (listPrinters: the spools put in their slots; `online` and `state` null, nothing live is known).
 *   Slots are flat (one list per printer, `unit` names the AMS) because flat lists are easy in Home
 *   Assistant templates. No slot pictures (they need the TV token's picture route).
 * - lowStock: the staples below their rule (Home's "Low stock" card, the alerts and the shopping
 *   list: listStaples / listStapleGroups, any-brand rules included), with the limits that tripped.
 * - staples: every staple with its runs-out forecast (src/lib/forecast: days left at the recent
 *   pace, the same wording as the web app; null when there isn't enough history yet).
 * - accessoryLowStock, maintenance: reorderAlerts() and dueSummary(), as the TV.
 * - lastPrint: the print that ended last (printer sync's history; null without one).
 * - alerts: the printer-sync health alerts the TV shows.
 *
 * Nothing here talks to a printer or Bambu Cloud, and nothing writes. Privacy as on the TV: no
 * member or owner names, emails, prices, serials, tokens or URLs; printer ids are short hashes.
 * A fixed number of queries whatever the household's size.
 */
import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Db } from "@/db/client";
import { spools, type SpoolStatus } from "@/db/schema/inventory";
import { reorderAlerts } from "@/lib/accessories/service";
import { daysLeftText, type Forecast } from "@/lib/forecast/logic";
import { filamentType } from "@/lib/inventory/filament-type";
import { listPrinters, type AmsUnitView } from "@/lib/inventory/locations";
import { listStapleGroups } from "@/lib/inventory/staple-groups";
import { listStaples } from "@/lib/inventory/summary";
import { dueSummary } from "@/lib/maintenance/service";
import { latestEndedPrint } from "@/lib/prints/service";
import { tvHex, tvPrintersAndAlerts, tvSpool, type TvPrinter, type TvSlot, type TvSpool } from "@/lib/tv/dashboard";
import { HA_API_VERSION } from "./format";

// ---------------------------------------------------------------------------
// Contract types (docs/home-assistant.md)
// ---------------------------------------------------------------------------

export const HA_PRINTER_STATES = ["idle", "printing", "paused", "finished", "failed", "offline"] as const;
export const HA_PRINTER_SOURCES = ["bambu", "manual"] as const;
export const HA_SLOT_STATES = ["spool", "empty", "unknown"] as const;
export const HA_REMAINING_SOURCES = ["weighed", "estimate", "ams"] as const;
export const HA_STAPLE_KINDS = ["product", "any_brand"] as const;
export const HA_LOW_REASONS = ["sealed", "grams", "days"] as const;
export const HA_PRINT_RESULTS = ["finished", "failed", "unknown"] as const;
export const HA_ALERT_KINDS = ["info", "warning", "error"] as const;

export interface HaSlot {
  /** The AMS or holder: "AMS A", "AMS HT A", "External" (by hand: the unit's name). */
  unit: string;
  /** "A1".."D4", "HT-A", "Ext". */
  label: string;
  state: (typeof HA_SLOT_STATES)[number];
  /** The printer is printing from this slot right now. */
  active: boolean;
  /** SPOOLROOM has a spool for what is in the slot. */
  inSpoolroom: boolean;
  spoolCode: string | null;
  brand: string | null;
  material: string | null;
  /** "PLA Matte" (filament type: material + line). */
  type: string | null;
  colorName: string | null;
  /** "#RRGGBB" or null (never invented). */
  hex: string | null;
  remainingG: number | null;
  remainingPct: number | null;
  remainingSource: (typeof HA_REMAINING_SOURCES)[number] | null;
}

export interface HaAmsUnit {
  label: string;
  model: string;
  humidityPct: number | null;
  tempC: number | null;
}

export interface HaPrinter {
  /** Stable, opaque ("prn_" + 10 hex). */
  id: string;
  /** The name in lower case with "_" for anything else ("Workshop P2S" -> "workshop_p2s"); unique. */
  slug: string;
  name: string;
  model: string | null;
  source: (typeof HA_PRINTER_SOURCES)[number];
  /** null for a printer set up by hand (SPOOLROOM can't see it). */
  online: boolean | null;
  state: (typeof HA_PRINTER_STATES)[number] | null;
  /** printing or paused. */
  printing: boolean;
  jobName: string | null;
  jobNameEnglish: string | null;
  progressPct: number | null;
  remainingMin: number | null;
  /** ISO 8601 (UTC): now + remainingMin while printing; null otherwise. */
  finishesAt: string | null;
  layer: number | null;
  totalLayers: number | null;
  amsUnits: HaAmsUnit[];
  slots: HaSlot[];
  /** Run-out warning while a print runs (added 2026-12-13); null otherwise. */
  runout: { spoolCode: string; slotLabel: string; atPercent: number; text: string } | null;
}

export interface HaLowStockItem {
  kind: (typeof HA_STAPLE_KINDS)[number];
  /** "Bambu Lab PLA Matte Charcoal", or "PLA Matte Charcoal · any brand". */
  name: string;
  /** null for an any-brand rule. */
  brand: string | null;
  type: string;
  colorName: string;
  hex: string | null;
  sealed: number;
  /** Sealed + open + loaded. */
  spoolsLeft: number;
  gramsLeft: number;
  /** Spools on order (not on hand). */
  onOrder: number;
  /** The limits that tripped. */
  reasons: (typeof HA_LOW_REASONS)[number][];
  daysLeft: number | null;
  daysLeftText: string | null;
}

export interface HaStaple {
  kind: (typeof HA_STAPLE_KINDS)[number];
  name: string;
  brand: string | null;
  type: string;
  colorName: string;
  hex: string | null;
  low: boolean;
  spoolsLeft: number;
  gramsLeft: number;
  onOrder: number;
  /** Grams a day at the recent pace (last 60 days); null = not enough history yet. */
  gramsPerDay: number | null;
  /** Days what is on hand lasts at that pace (1 decimal); null = not enough history yet. */
  daysLeft: number | null;
  /** "about 3 weeks left", "not enough history yet", "none left". */
  daysLeftText: string;
  /** The rule's "days left under" limit; null = off. */
  minDays: number | null;
}

export interface HaAccessoryLowStockItem {
  kind: "hotend" | "build_plate";
  title: string;
  inStock: number;
  minInStock: number;
}

export interface HaMaintenanceItem {
  title: string;
  target: string;
  state: "due_soon" | "overdue";
  hoursLeft: number | null;
  hoursOver: number | null;
}

export interface HaLastPrint {
  name: string;
  nameEnglish: string | null;
  printer: string | null;
  result: (typeof HA_PRINT_RESULTS)[number];
  startedAt: string;
  endedAt: string;
  durationMin: number | null;
  grams: number | null;
}

export interface HaSummary {
  /** Sealed + open + loaded spools. */
  spoolsOnHand: number;
  spoolsSealed: number;
  spoolsOpen: number;
  spoolsLoaded: number;
  spoolsOrdered: number;
  /** Grams left on the spools on hand. */
  gramsOnHand: number;
  /** Filament staples below their rule (product and any-brand). */
  lowStockCount: number;
  /** Hotend and build plate specs below their minimum. */
  accessoryLowStockCount: number;
  /** Maintenance jobs due soon or overdue. */
  maintenanceDueCount: number;
  maintenanceOverdueCount: number;
  /** Printers printing or paused. */
  printsRunning: number;
  printerCount: number;
  printersOnline: number;
  /** Printers with a run-out warning right now (added 2026-12-13). */
  runoutWarningCount: number;
  /** The staple that runs out first at the recent pace (null: no staple has enough history). */
  soonestRunOut: { name: string; daysLeft: number; daysLeftText: string } | null;
}

export interface HaState {
  app: "spoolroom";
  apiVersion: number;
  /** ISO 8601 (UTC). */
  generatedAt: string;
  summary: HaSummary;
  printers: HaPrinter[];
  lowStock: HaLowStockItem[];
  staples: HaStaple[];
  accessoryLowStock: HaAccessoryLowStockItem[];
  maintenance: HaMaintenanceItem[];
  lastPrint: HaLastPrint | null;
  alerts: { kind: (typeof HA_ALERT_KINDS)[number]; message: string }[];
}

/** At most this many maintenance jobs are listed (the count covers all of them). */
export const HA_MAINTENANCE_MAX = 50;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const round1 = (n: number) => Math.round(n * 10) / 10;
const iso = (ms: number) => new Date(ms).toISOString();

/** "Workshop P2S" -> "workshop_p2s"; letters of any script are kept, everything else becomes "_". */
export function haSlug(name: string): string {
  const s = name
    .normalize("NFKC")
    .toLocaleLowerCase("en-US")
    .replace(/[^\p{L}\p{N}]+/gu, "_")
    .replace(/^_+|_+$/g, "");
  return s || "printer";
}

/** Slugs made unique in order: "workshop", "workshop_2", ... */
function uniqueSlugs(names: readonly string[]): string[] {
  const seen = new Set<string>();
  return names.map((n) => {
    const base = haSlug(n);
    let slug = base;
    for (let i = 2; seen.has(slug); i++) slug = `${base}_${i}`;
    seen.add(slug);
    return slug;
  });
}

function spoolFields(s: TvSpool): Pick<HaSlot, "spoolCode" | "brand" | "material" | "type" | "colorName" | "hex" | "remainingG" | "remainingPct" | "remainingSource"> {
  return {
    spoolCode: s.code,
    brand: s.brand || null,
    material: s.material || null,
    type: s.type || null,
    colorName: s.colorName || null,
    hex: s.hex,
    remainingG: s.remainingG ?? null,
    remainingPct: s.remainingPct ?? null,
    remainingSource: s.source,
  };
}

const NO_SPOOL = {
  spoolCode: null,
  brand: null,
  material: null,
  type: null,
  colorName: null,
  hex: null,
  remainingG: null,
  remainingPct: null,
  remainingSource: null,
} as const;

function haSlot(unit: string, s: TvSlot): HaSlot {
  if (s.spool) return { unit, label: s.label, state: "spool", active: s.active, inSpoolroom: true, ...spoolFields(s.spool) };
  const u = s.unclaimed;
  return {
    unit,
    label: s.label,
    state: s.state,
    active: s.active,
    inSpoolroom: false,
    ...NO_SPOOL,
    ...(u ? { material: u.material || null, type: u.type || null, colorName: u.colorName || null, hex: u.hex } : {}),
  };
}

function bambuPrinter(p: TvPrinter, slug: string, now: number): HaPrinter {
  const printing = p.state === "printing" || p.state === "paused";
  const slots: HaSlot[] = p.amsUnits.flatMap((u) => u.slots.map((s) => haSlot(u.label, s)));
  if (p.externalSpool) slots.push(haSlot("External", p.externalSpool));
  return {
    id: p.id,
    slug,
    name: p.name,
    model: p.model,
    source: "bambu",
    online: p.online,
    state: p.state,
    printing,
    jobName: p.jobName ?? null,
    jobNameEnglish: p.jobNameEnglish ?? null,
    progressPct: p.progressPct ?? null,
    remainingMin: p.remainingMin ?? null,
    finishesAt: printing && p.remainingMin !== undefined ? iso(now + p.remainingMin * 60_000) : null,
    layer: p.layer ?? null,
    totalLayers: p.totalLayers ?? null,
    amsUnits: p.amsUnits.map((u) => ({ label: u.label, model: u.model, humidityPct: u.humidityPct ?? null, tempC: u.tempC ?? null })),
    slots,
    runout: p.runout ?? null,
  };
}

/** AMS 0..3 -> A..D, AMS HT 128.. -> A.. (as the TV and Bambu Studio letter them). */
function unitLetter(unit: number): string {
  const i = unit >= 128 ? unit - 128 : unit;
  return i >= 0 && i < 26 ? String.fromCharCode(65 + i) : String(i + 1);
}

function manualSlotLabel(u: AmsUnitView, tray: number): string {
  if (u.kind === "external") return "Ext";
  if (u.kind === "ams_ht") return `HT-${unitLetter(u.unitIndex)}`;
  return u.trayCount > 1 ? `${unitLetter(u.unitIndex)}${tray + 1}` : unitLetter(u.unitIndex);
}

/** A printer set up by hand: the spools put in its slots; nothing live. */
function manualPrinter(p: ReturnType<typeof listPrinters>[number], slug: string): HaPrinter {
  const slots: HaSlot[] = p.units.flatMap((u) =>
    u.slots.map((s): HaSlot => {
      const label = manualSlotLabel(u, s.trayIndex);
      if (!s.spool) return { unit: u.displayName, label, state: "empty", active: false, inSpoolroom: false, ...NO_SPOOL };
      return { unit: u.displayName, label, state: "spool", active: false, inSpoolroom: true, ...spoolFields(tvSpool(s.spool)) };
    }),
  );
  const model = p.model.trim();
  return {
    id: `prn_${createHash("sha256").update(`manual:${p.id}`, "utf8").digest("hex").slice(0, 10)}`,
    slug,
    name: p.name,
    model: model && model !== "other" ? model : null,
    source: "manual",
    online: null,
    state: null,
    printing: false,
    jobName: null,
    jobNameEnglish: null,
    progressPct: null,
    remainingMin: null,
    finishesAt: null,
    layer: null,
    totalLayers: null,
    amsUnits: p.units.filter((u) => u.kind !== "external").map((u) => ({ label: u.displayName, model: u.kind, humidityPct: null, tempC: null })),
    slots,
    runout: null,
  };
}

function reasons(s: { sealedLow: boolean; gramsLow: boolean; daysLow: boolean }): HaLowStockItem["reasons"] {
  const out: HaLowStockItem["reasons"] = [];
  if (s.sealedLow) out.push("sealed");
  if (s.gramsLow) out.push("grams");
  if (s.daysLow) out.push("days");
  return out;
}

function productHex(p: { storeHex: string | null; colorHexes: readonly string[] | null }): string | null {
  return tvHex(p.storeHex) ?? tvHex(p.colorHexes?.[0] ?? null);
}

// ---------------------------------------------------------------------------
// The snapshot
// ---------------------------------------------------------------------------

export function buildHaState(db: Db, now: number = Date.now(), opts: { env?: Record<string, string | undefined> } = {}): HaState {
  // Printers: synced ones (as the TV), then those set up by hand.
  const synced = tvPrintersAndAlerts(db, now, { env: opts.env, pictures: false });
  const manual = listPrinters(db).filter((p) => p.cloudDeviceId === null);
  const slugs = uniqueSlugs([...synced.printers.map((p) => p.name), ...manual.map((p) => p.name)]);
  const printers = [
    ...synced.printers.map((p, i) => bambuPrinter(p, slugs[i], now)),
    ...manual.map((p, i) => manualPrinter(p, slugs[synced.printers.length + i])),
  ];

  // Staples (product and any-brand) with their forecast; the low ones are lowStock. Product staples
  // come first in their own order (low first), then the any-brand ones (as on Home).
  const stapleList: HaStaple[] = [];
  const lowStock: HaLowStockItem[] = [];
  const addStaple = (
    common: Pick<HaStaple, "kind" | "name" | "brand" | "type" | "colorName" | "hex" | "spoolsLeft" | "gramsLeft" | "onOrder">,
    s: { low: boolean; sealed: number; sealedLow: boolean; gramsLow: boolean; daysLow: boolean; minDays?: number | null; forecast: Forecast },
  ) => {
    const days = s.forecast.daysLeft === null ? null : round1(s.forecast.daysLeft);
    stapleList.push({
      ...common,
      low: s.low,
      gramsPerDay: s.forecast.rate.known ? round1(s.forecast.rate.dailyG) : null,
      daysLeft: days,
      daysLeftText: daysLeftText(s.forecast.daysLeft),
      minDays: s.minDays ?? null,
    });
    if (s.low) lowStock.push({ ...common, sealed: s.sealed, reasons: reasons(s), daysLeft: days, daysLeftText: days === null ? null : daysLeftText(s.forecast.daysLeft) });
  };
  for (const s of listStaples(db, now)) {
    addStaple(
      {
        kind: "product",
        name: s.label,
        brand: s.brandName,
        type: filamentType(s.material, s.line),
        colorName: s.colorName,
        hex: productHex(s),
        spoolsLeft: s.sealed + s.inUse,
        gramsLeft: round1(Math.max(0, s.remainingG)),
        onOrder: s.ordered,
      },
      s,
    );
  }
  for (const g of listStapleGroups(db, now)) {
    const sw = g.suggested?.swatchHex ?? null;
    addStaple(
      {
        kind: "any_brand",
        name: g.label,
        brand: null,
        type: g.typeLabel,
        colorName: g.colorLabel,
        hex: tvHex(typeof sw === "string" ? sw : (sw?.[0] ?? null)),
        spoolsLeft: g.sealed + g.inUse,
        gramsLeft: round1(Math.max(0, g.remainingG)),
        onOrder: g.ordered,
      },
      g,
    );
  }
  const soonest = stapleList.filter((s) => s.daysLeft !== null).sort((a, b) => a.daysLeft! - b.daysLeft!)[0] ?? null;

  const accessoryLowStock: HaAccessoryLowStockItem[] = reorderAlerts(db, now).map((g) => ({
    kind: g.kind,
    title: g.title.charAt(0).toUpperCase() + g.title.slice(1),
    inStock: g.inStock.length,
    minInStock: g.minInStock ?? 0,
  }));

  const due = dueSummary(db, now);
  const maintenance: HaMaintenanceItem[] = due.items
    .filter((t) => t.state === "overdue" || t.state === "due_soon")
    .slice(0, HA_MAINTENANCE_MAX)
    .map((t) =>
      t.state === "overdue"
        ? { title: t.title, target: t.targetName, state: "overdue", hoursLeft: null, hoursOver: round1(Math.max(0, t.usedHours - t.intervalHours)) }
        : { title: t.title, target: t.targetName, state: "due_soon", hoursLeft: round1(Math.max(0, t.intervalHours - t.usedHours)), hoursOver: null },
    );

  const last = latestEndedPrint(db);
  const lastPrint: HaLastPrint | null = last
    ? {
        name: last.name,
        nameEnglish: last.englishName,
        printer: last.printerName,
        result: last.outcome === "printing" ? "unknown" : last.outcome,
        startedAt: iso(last.startedAt),
        endedAt: iso(last.endedAt),
        durationMin: last.durationMs === null ? null : Math.round(last.durationMs / 60_000),
        grams: last.grams,
      }
    : null;

  // Spool counts and grams on hand, one query.
  const byStatus = new Map<SpoolStatus, { n: number; grams: number }>();
  for (const r of db
    .select({ status: spools.status, n: sql<number>`count(*)`, grams: sql<number>`coalesce(sum(${spools.remainingG}), 0)` })
    .from(spools)
    .groupBy(spools.status)
    .all()) {
    byStatus.set(r.status, { n: Number(r.n), grams: Number(r.grams) });
  }
  const n = (s: SpoolStatus) => byStatus.get(s)?.n ?? 0;
  const g = (s: SpoolStatus) => byStatus.get(s)?.grams ?? 0;

  return {
    app: "spoolroom",
    apiVersion: HA_API_VERSION,
    generatedAt: iso(now),
    summary: {
      spoolsOnHand: n("sealed") + n("open") + n("loaded"),
      spoolsSealed: n("sealed"),
      spoolsOpen: n("open"),
      spoolsLoaded: n("loaded"),
      spoolsOrdered: n("ordered"),
      gramsOnHand: round1(Math.max(0, g("sealed") + g("open") + g("loaded"))),
      lowStockCount: lowStock.length,
      accessoryLowStockCount: accessoryLowStock.length,
      maintenanceDueCount: due.overdue + due.dueSoon,
      maintenanceOverdueCount: due.overdue,
      printsRunning: printers.filter((p) => p.printing).length,
      printerCount: printers.length,
      printersOnline: printers.filter((p) => p.online === true).length,
      runoutWarningCount: printers.filter((p) => p.runout !== null).length,
      soonestRunOut: soonest ? { name: soonest.name, daysLeft: soonest.daysLeft!, daysLeftText: soonest.daysLeftText } : null,
    },
    printers,
    lowStock,
    staples: stapleList,
    accessoryLowStock,
    maintenance,
    lastPrint,
    alerts: synced.alerts,
  };
}
