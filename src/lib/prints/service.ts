/**
 * Print history (server-only, synchronous, read-only): the prints SPOOLROOM recorded from the Bambu
 * printers (printer_sync_print_jobs), what each used per slot (printer_sync_print_usage, written by
 * src/lib/printer-sync/usage.ts when a print is booked) and the filament cost of those grams.
 *
 * Nothing here talks to the printers or Bambu Cloud: it only reads rows the sync already stored.
 * Every list costs a fixed number of queries whatever the history size (test/perf/query-count.test.ts).
 *
 * Grams and cost (docs/how-it-works.md, "Print history"):
 * - A print's grams are its slot lines (the slicer estimate per slot from Bambu Cloud, scaled by
 *   progress for failed or cancelled prints, split at an AMS backup switch). That is what the print
 *   used, whether the line was booked to the spool, skipped because a newer weigh-in or AMS value
 *   already counted it, or left unbooked.
 * - A line is priced only when SPOOLROOM is sure which spool it came from (booked or skipped) and that
 *   spool has a cost (src/lib/prints/cost.ts). Unbooked lines and spools with no price are "no price".
 * - Third-party spools are costed exactly like Bambu ones: nothing here reads a Bambu field.
 */
import "server-only";
import { and, asc, count, desc, eq, gte, inArray, isNotNull, lt } from "drizzle-orm";
import { brands, printers, products, purchases, spools } from "@/db/schema/inventory";
import {
  printerSyncDevices,
  printerSyncPrintJobs,
  printerSyncPrintUsage,
  type PrinterSyncPrintJobRow,
  type PrintSnapshotSlot,
  type PrintUsageStatus,
} from "@/db/schema/printer-sync";
import { projectPrints } from "@/db/schema/projects";
import type { DbLike } from "@/lib/inventory/db";
import { pickerSwatchHex } from "@/lib/inventory/product-search";
import { computeTotalCents } from "@/lib/inventory/purchases";
import { getSettings } from "@/lib/inventory/settings";
import { slotLabel, type SlotRef } from "@/lib/printer-sync/ams-model";
import { englishFor, type EnglishMap } from "@/lib/translate/detect";
import { loadEnglishNames } from "@/lib/translate/service";
import { jobSlots } from "@/lib/printer-sync/print-slots";
import { moneyList, printCost, splitPurchaseTotal, spoolCost, type Money, type MoneySum, type PrintCostState, type SpoolCost } from "./cost";
import {
  groupPrintModels,
  nameMatches,
  printDisplayName,
  printDurationMs,
  printOutcome,
  PRINT_OUTCOMES,
  type ModelSort,
  type PrintModelStats,
  type PrintOutcome,
} from "./models";

const round1 = (g: number) => Math.round(g * 10) / 10;

// ---------------------------------------------------------------------------
// Spools, their products and their cost
// ---------------------------------------------------------------------------

export interface PrintSpool {
  id: number;
  code: string;
  status: string;
  productId: number;
  brandName: string;
  line: string | null;
  material: string;
  colorName: string;
  hex: string | readonly string[] | null;
  cost: SpoolCost | null;
}

/** Spools by id with product, brand and cost. Four queries, whatever the number of spools. */
export function loadPrintSpools(db: DbLike, ids: readonly number[], appCurrency: string): Map<number, PrintSpool> {
  const out = new Map<number, PrintSpool>();
  const unique = [...new Set(ids)];
  if (unique.length === 0) return out;
  const rows = db
    .select({
      id: spools.id,
      code: spools.code,
      status: spools.status,
      purchaseId: spools.purchaseId,
      pricePaidCents: spools.pricePaidCents,
      initialNetG: spools.initialNetG,
      productId: products.id,
      line: products.line,
      material: products.material,
      colorName: products.colorName,
      storeHex: products.storeHex,
      colorHexes: products.colorHexes,
      brandName: brands.name,
    })
    .from(spools)
    .innerJoin(products, eq(spools.productId, products.id))
    .innerJoin(brands, eq(products.brandId, brands.id))
    .where(inArray(spools.id, unique))
    .all();
  const purchaseIds = [...new Set(rows.map((r) => r.purchaseId).filter((v): v is number => v !== null))];
  const shares = new Map<number, { cents: number; currency: string }>();
  if (purchaseIds.length) {
    const orders = db.select().from(purchases).where(inArray(purchases.id, purchaseIds)).all();
    const siblings = db
      .select({ id: spools.id, purchaseId: spools.purchaseId, pricePaidCents: spools.pricePaidCents, initialNetG: spools.initialNetG })
      .from(spools)
      .where(inArray(spools.purchaseId, purchaseIds))
      .all();
    for (const p of orders) {
      const list = siblings.filter((s) => s.purchaseId === p.id);
      const priced = list.filter((s) => s.pricePaidCents !== null);
      const total = computeTotalCents(p, priced.length ? priced.reduce((sum, s) => sum + s.pricePaidCents!, 0) : null);
      if (total === null) continue;
      for (const [id, cents] of splitPurchaseTotal(total, list)) shares.set(id, { cents, currency: p.currency });
    }
  }
  for (const r of rows) {
    const share = r.purchaseId !== null ? shares.get(r.id) : null;
    const cost = r.purchaseId !== null ? (share ? spoolCost(share.cents, r.initialNetG, share.currency) : null) : spoolCost(r.pricePaidCents, r.initialNetG, appCurrency);
    out.set(r.id, {
      id: r.id,
      code: r.code,
      status: r.status,
      productId: r.productId,
      brandName: r.brandName,
      line: r.line,
      material: r.material,
      colorName: r.colorName,
      hex: pickerSwatchHex(r),
      cost,
    });
  }
  return out;
}

/** "Bambu Lab PLA Basic", "eSUN PETG": brand plus line (or material). */
export function spoolProductTitle(s: Pick<PrintSpool, "brandName" | "line" | "material">): string {
  const middle = s.line && s.line.trim() ? s.line.trim() : s.material;
  return `${s.brandName} ${middle}`.replace(/\s+/g, " ").trim();
}

// ---------------------------------------------------------------------------
// Printer names
// ---------------------------------------------------------------------------

/** serial -> name: the SPOOLROOM printer linked to it, else the Bambu name, else the serial (like Printers). */
export function printerNames(db: DbLike): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of db.select({ serial: printerSyncDevices.serial, name: printerSyncDevices.name }).from(printerSyncDevices).all()) out.set(d.serial, d.name);
  for (const p of db.select({ serial: printers.cloudDeviceId, name: printers.name }).from(printers).where(isNotNull(printers.cloudDeviceId)).all()) {
    if (p.serial) out.set(p.serial, p.name);
  }
  return out;
}

// ---------------------------------------------------------------------------
// One print: lines, chips, cost
// ---------------------------------------------------------------------------

const jobColumns = {
  id: printerSyncPrintJobs.id,
  serial: printerSyncPrintJobs.serial,
  taskId: printerSyncPrintJobs.taskId,
  subtaskName: printerSyncPrintJobs.subtaskName,
  status: printerSyncPrintJobs.status,
  result: printerSyncPrintJobs.result,
  cloudStatus: printerSyncPrintJobs.cloudStatus,
  cloudWeightG: printerSyncPrintJobs.cloudWeightG,
  startedAt: printerSyncPrintJobs.startedAt,
  endedAt: printerSyncPrintJobs.endedAt,
  lastPercent: printerSyncPrintJobs.lastPercent,
  snapshot: printerSyncPrintJobs.snapshot,
  reviewReason: printerSyncPrintJobs.reviewReason,
};

type JobRow = Pick<
  PrinterSyncPrintJobRow,
  "id" | "serial" | "taskId" | "subtaskName" | "status" | "result" | "cloudStatus" | "cloudWeightG" | "startedAt" | "endedAt" | "lastPercent" | "snapshot" | "reviewReason"
>;

export const usageColumns = {
  id: printerSyncPrintUsage.id,
  jobId: printerSyncPrintUsage.jobId,
  unitIndex: printerSyncPrintUsage.unitIndex,
  trayIndex: printerSyncPrintUsage.trayIndex,
  spoolId: printerSyncPrintUsage.spoolId,
  grams: printerSyncPrintUsage.grams,
  factor: printerSyncPrintUsage.factor,
  status: printerSyncPrintUsage.status,
  reason: printerSyncPrintUsage.reason,
  filamentType: printerSyncPrintUsage.filamentType,
};

export type UsageRow = {
  id: number;
  jobId: number;
  unitIndex: number;
  trayIndex: number;
  spoolId: number | null;
  grams: number;
  factor: number;
  status: PrintUsageStatus;
  reason: string | null;
  filamentType: string | null;
};

/** What a print used from one slot (a printer_sync_print_usage row), or a slot it printed from (no row yet). */
export interface PrintLine {
  key: string;
  slot: SlotRef;
  slotLabel: string;
  spool: PrintSpool | null;
  /** When no spool is known: what the tray reported at the start (type and AMS color). */
  trayType: string | null;
  trayHex: string | null;
  /** Null = no grams yet (the print is running, or Bambu Cloud hasn't given them). */
  grams: number | null;
  /** 1 = the whole slicer estimate; less = scaled by progress or split at a backup switch. */
  factor: number | null;
  /** Booking state of the line; null when there is no line yet. */
  status: PrintUsageStatus | null;
  /** Why, as the booking stored it (usage.ts): scale note, anchor rule, not linked, mismatch... */
  reason: string | null;
  filamentType: string | null;
  /** Fractional cents of this line, null when it isn't priced. */
  costCents: number | null;
  currency: string | null;
  /** Why it has no cost: "no_price" (the spool has none) or "no_spool" (not booked to a spool). */
  uncosted: "no_price" | "no_spool" | null;
}

export interface PrintListItem {
  id: number;
  serial: string;
  printerName: string;
  name: string;
  /** The name as the printer reported it (null when none). */
  rawName: string | null;
  /** English title of a name in another script (src/lib/translate), null when not needed or not translated yet. */
  englishName: string | null;
  startedAt: number;
  endedAt: number | null;
  durationMs: number | null;
  outcome: PrintOutcome;
  /** Job status: running, awaiting_task, booked, needs_review, dismissed. */
  status: string;
  lastPercent: number | null;
  lines: PrintLine[];
  /** True when the lines are booking rows (grams known); false = only the slots it printed from. */
  hasUsage: boolean;
  /** Sum of the lines' grams; null when none are known yet. */
  gramsTotal: number | null;
  cost: Money[];
  costSum: MoneySum;
  costState: PrintCostState;
  unpricedG: number;
}

function snapshotSlot(snapshot: readonly PrintSnapshotSlot[], slot: SlotRef): PrintSnapshotSlot | null {
  return snapshot.find((s) => s.unit === slot.unit && s.tray === slot.tray) ?? null;
}

function lineFromUsage(u: UsageRow, snapshot: readonly PrintSnapshotSlot[], spoolsById: Map<number, PrintSpool>): PrintLine {
  const slot = { unit: u.unitIndex, tray: u.trayIndex };
  const snap = snapshotSlot(snapshot, slot);
  const spool = u.spoolId !== null ? (spoolsById.get(u.spoolId) ?? null) : null;
  // Only lines SPOOLROOM tied to a spool are costed: booked, or skipped because a newer figure counts it.
  const sure = spool !== null && (u.status === "booked" || u.status === "skipped");
  const cents = sure && spool.cost ? u.grams * spool.cost.centsPerGram : null;
  return {
    key: `u${u.id}`,
    slot,
    slotLabel: slotLabel(slot),
    spool,
    trayType: snap?.type ?? null,
    trayHex: snap?.color ?? null,
    grams: u.grams,
    factor: u.factor,
    status: u.status,
    reason: u.reason,
    filamentType: u.filamentType,
    costCents: cents,
    currency: cents !== null ? spool!.cost!.currency : null,
    uncosted: cents !== null || !(u.grams > 0) ? null : sure ? "no_price" : "no_spool",
  };
}

function lineFromSlot(slot: SlotRef, snapshot: readonly PrintSnapshotSlot[], spoolsById: Map<number, PrintSpool>): PrintLine {
  const snap = snapshotSlot(snapshot, slot);
  const spool = snap?.spoolId != null ? (spoolsById.get(snap.spoolId) ?? null) : null;
  return {
    key: `s${slot.unit}:${slot.tray}`,
    slot,
    slotLabel: slotLabel(slot),
    spool,
    trayType: snap?.type ?? null,
    trayHex: snap?.color ?? null,
    grams: null,
    factor: null,
    status: null,
    reason: null,
    filamentType: null,
    costCents: null,
    currency: null,
    uncosted: null,
  };
}

/** Slots a print printed from when it has no booking rows: its tray information, else the loaded slots. */
function slotsWithoutUsage(job: Pick<JobRow, "snapshot">, timeline: JobTimeline = []): SlotRef[] {
  const used = jobSlots({ snapshot: job.snapshot, timeline });
  if (used.length) return used;
  return job.snapshot.filter((s) => s.spoolId !== null).map((s) => ({ unit: s.unit, tray: s.tray }));
}

type JobTimeline = PrinterSyncPrintJobRow["timeline"];

function buildItem(job: JobRow, usage: readonly UsageRow[], spoolsById: Map<number, PrintSpool>, names: Map<string, string>, appCurrency: string, english: EnglishMap, timeline?: JobTimeline): PrintListItem {
  const hasUsage = usage.length > 0;
  const lines = hasUsage
    ? usage.map((u) => lineFromUsage(u, job.snapshot, spoolsById))
    : slotsWithoutUsage(job, timeline).map((s) => lineFromSlot(s, job.snapshot, spoolsById));
  const cost = printCost(
    hasUsage
      ? usage.map((u, i) => ({ grams: u.grams, cost: lines[i].costCents !== null ? lines[i].spool!.cost : null }))
      : [],
  );
  return {
    id: job.id,
    serial: job.serial,
    printerName: names.get(job.serial) ?? job.serial,
    name: printDisplayName(job.subtaskName),
    rawName: job.subtaskName,
    englishName: englishFor(english, job.subtaskName),
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    durationMs: printDurationMs(job.startedAt, job.endedAt),
    outcome: printOutcome(job),
    status: job.status,
    lastPercent: job.lastPercent,
    lines,
    hasUsage,
    gramsTotal: hasUsage ? round1(usage.reduce((s, u) => s + u.grams, 0)) : null,
    cost: moneyList(cost.sum, appCurrency),
    costSum: cost.sum,
    costState: cost.state,
    unpricedG: round1(cost.unpricedG),
  };
}

function spoolIdsOf(jobs: readonly Pick<JobRow, "snapshot">[], usage: readonly UsageRow[]): number[] {
  const ids: number[] = [];
  for (const u of usage) if (u.spoolId !== null) ids.push(u.spoolId);
  for (const j of jobs) for (const s of j.snapshot) if (s.spoolId !== null) ids.push(s.spoolId);
  return ids;
}

export function usageByJob(usage: readonly UsageRow[]): Map<number, UsageRow[]> {
  const out = new Map<number, UsageRow[]>();
  for (const u of usage) {
    const list = out.get(u.jobId) ?? [];
    list.push(u);
    out.set(u.jobId, list);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

export const PRINTS_PAGE_SIZE = 50;
export const PRINTS_MAX_SHOWN = 1000;

export interface PrintFilters {
  /** Printer serial. */
  printer?: string | null;
  /** Only the prints of this project (src/lib/projects). */
  project?: number | null;
  outcome?: PrintOutcome | null;
  q?: string | null;
  /** How many to show (newest first); PRINTS_PAGE_SIZE by default. */
  limit?: number;
  /** Every matching print, past PRINTS_MAX_SHOWN (the spreadsheet export). */
  all?: boolean;
}

export interface PrintsList {
  items: PrintListItem[];
  /** Matching prints (all, not just the ones shown). */
  total: number;
  /** Per outcome, for the filter chips (printer and search applied, not the outcome). */
  counts: Record<PrintOutcome, number>;
  /** Printers that have prints, for the printer filter. */
  printers: { serial: string; name: string; prints: number }[];
  /** App currency (money lists put it first). */
  currency: string;
  /** Matching prints with grams but a line without a price. */
  unpricedPrints: number;
}

export function parseOutcome(v: unknown): PrintOutcome | null {
  return typeof v === "string" && (PRINT_OUTCOMES as readonly string[]).includes(v) ? (v as PrintOutcome) : null;
}

/** /prints: newest first, filtered by printer, outcome and name. A fixed number of queries. */
export function listPrints(db: DbLike, filters: PrintFilters = {}): PrintsList {
  const appCurrency = getSettings(db).currency;
  const names = printerNames(db);
  const english = loadEnglishNames(db);
  const light = db
    .select({
      id: printerSyncPrintJobs.id,
      serial: printerSyncPrintJobs.serial,
      subtaskName: printerSyncPrintJobs.subtaskName,
      status: printerSyncPrintJobs.status,
      result: printerSyncPrintJobs.result,
      cloudStatus: printerSyncPrintJobs.cloudStatus,
    })
    .from(printerSyncPrintJobs)
    .orderBy(desc(printerSyncPrintJobs.startedAt), desc(printerSyncPrintJobs.id))
    .all();
  const perPrinter = new Map<string, number>();
  for (const j of light) perPrinter.set(j.serial, (perPrinter.get(j.serial) ?? 0) + 1);
  const inProject = filters.project
    ? new Set(db.select({ id: projectPrints.printJobId }).from(projectPrints).where(eq(projectPrints.projectId, filters.project)).all().map((r) => r.id))
    : null;
  const counts: Record<PrintOutcome, number> = { printing: 0, finished: 0, failed: 0, unknown: 0 };
  const matching: number[] = [];
  for (const j of light) {
    if (filters.printer && j.serial !== filters.printer) continue;
    if (inProject && !inProject.has(j.id)) continue;
    // The search matches the printed name and its English title.
    if (!nameMatches(j.subtaskName, filters.q) && !nameMatches(englishFor(english, j.subtaskName), filters.q)) continue;
    const outcome = printOutcome(j);
    counts[outcome]++;
    if (filters.outcome && outcome !== filters.outcome) continue;
    matching.push(j.id);
  }
  const limit = filters.all ? Math.max(1, matching.length) : Math.max(1, Math.min(filters.limit ?? PRINTS_PAGE_SIZE, PRINTS_MAX_SHOWN));
  const shownIds = matching.slice(0, limit);

  const jobs = shownIds.length
    ? db.select(jobColumns).from(printerSyncPrintJobs).where(inArray(printerSyncPrintJobs.id, shownIds)).orderBy(desc(printerSyncPrintJobs.startedAt), desc(printerSyncPrintJobs.id)).all()
    : [];
  const usage: UsageRow[] = shownIds.length
    ? db.select(usageColumns).from(printerSyncPrintUsage).where(inArray(printerSyncPrintUsage.jobId, shownIds)).orderBy(asc(printerSyncPrintUsage.id)).all()
    : [];
  const spoolsById = loadPrintSpools(db, spoolIdsOf(jobs, usage), appCurrency);
  const byJob = usageByJob(usage);
  const items = jobs.map((j) => buildItem(j, byJob.get(j.id) ?? [], spoolsById, names, appCurrency, english));

  // "Without a price" over every matching print, not just the shown ones: one more query on the usage table.
  const unpricedPrints = countUnpricedPrints(db, new Set(matching), appCurrency);

  return {
    items,
    total: matching.length,
    counts,
    printers: [...perPrinter.entries()]
      .map(([serial, prints]) => ({ serial, name: names.get(serial) ?? serial, prints }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    currency: appCurrency,
    unpricedPrints,
  };
}

/** Prints among `jobIds` whose grams include a line without a price. */
function countUnpricedPrints(db: DbLike, jobIds: ReadonlySet<number>, appCurrency: string): number {
  if (jobIds.size === 0) return 0;
  const usage = db.select(usageColumns).from(printerSyncPrintUsage).all().filter((u) => jobIds.has(u.jobId));
  const spoolsById = loadPrintSpools(db, usage.map((u) => u.spoolId).filter((v): v is number => v !== null), appCurrency);
  let n = 0;
  for (const rows of usageByJob(usage).values()) {
    const c = printCost(rows.map((u) => ({ grams: u.grams, cost: costOfUsage(u, spoolsById) })));
    if (c.state === "none" || c.state === "partial") n++;
  }
  return n;
}

/** A booking line's spool cost: only when SPOOLROOM is sure of the spool (booked or skipped) and it has a price. */
export function costOfUsage(u: Pick<UsageRow, "spoolId" | "status">, spoolsById: Map<number, PrintSpool>): SpoolCost | null {
  if (u.spoolId === null || (u.status !== "booked" && u.status !== "skipped")) return null;
  return spoolsById.get(u.spoolId)?.cost ?? null;
}

// ---------------------------------------------------------------------------
// One print
// ---------------------------------------------------------------------------

export interface PrintDetail extends PrintListItem {
  taskId: string | null;
  reviewReason: string | null;
  /** Bambu Cloud's slicer weight for the whole job, when the task was matched. */
  cloudWeightG: number | null;
}

export function getPrintDetail(db: DbLike, id: number): PrintDetail | null {
  if (!Number.isInteger(id) || id <= 0) return null;
  const job = db
    .select({ ...jobColumns, timeline: printerSyncPrintJobs.timeline })
    .from(printerSyncPrintJobs)
    .where(eq(printerSyncPrintJobs.id, id))
    .get();
  if (!job) return null;
  const appCurrency = getSettings(db).currency;
  const usage: UsageRow[] = db.select(usageColumns).from(printerSyncPrintUsage).where(eq(printerSyncPrintUsage.jobId, id)).orderBy(asc(printerSyncPrintUsage.id)).all();
  const spoolsById = loadPrintSpools(db, spoolIdsOf([job], usage), appCurrency);
  const item = buildItem(job, usage, spoolsById, printerNames(db), appCurrency, loadEnglishNames(db), job.timeline);
  return { ...item, taskId: job.taskId, reviewReason: job.reviewReason, cloudWeightG: job.cloudWeightG };
}

/** The print that ended last (any outcome), lightly: no lines or cost (the Home Assistant feed). */
export interface LatestEndedPrint {
  name: string;
  englishName: string | null;
  /** The printer's name; null when SPOOLROOM no longer knows it (never the serial). */
  printerName: string | null;
  outcome: PrintOutcome;
  startedAt: number;
  endedAt: number;
  durationMs: number | null;
  /** Sum of its slot lines' grams; null while none are known (Bambu Cloud hasn't given them yet). */
  grams: number | null;
}

/** The newest print with an end time, or null. A fixed number of queries (uses ended_at's index). */
export function latestEndedPrint(db: DbLike): LatestEndedPrint | null {
  const job = db
    .select({
      id: printerSyncPrintJobs.id,
      serial: printerSyncPrintJobs.serial,
      subtaskName: printerSyncPrintJobs.subtaskName,
      status: printerSyncPrintJobs.status,
      result: printerSyncPrintJobs.result,
      cloudStatus: printerSyncPrintJobs.cloudStatus,
      startedAt: printerSyncPrintJobs.startedAt,
      endedAt: printerSyncPrintJobs.endedAt,
    })
    .from(printerSyncPrintJobs)
    .where(isNotNull(printerSyncPrintJobs.endedAt))
    .orderBy(desc(printerSyncPrintJobs.endedAt), desc(printerSyncPrintJobs.id))
    .limit(1)
    .get();
  if (!job || job.endedAt === null) return null;
  const usage = db.select({ grams: printerSyncPrintUsage.grams }).from(printerSyncPrintUsage).where(eq(printerSyncPrintUsage.jobId, job.id)).all();
  return {
    name: printDisplayName(job.subtaskName),
    englishName: englishFor(loadEnglishNames(db), job.subtaskName),
    printerName: printerNames(db).get(job.serial) ?? null,
    // An ended job that still reads "running" (end seen, booking pending) has ended all the same.
    outcome: job.status === "running" ? (job.result === "FINISH" ? "finished" : job.result === "FAILED" ? "failed" : "unknown") : printOutcome(job),
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    durationMs: printDurationMs(job.startedAt, job.endedAt),
    grams: usage.length ? round1(usage.reduce((s, u) => s + u.grams, 0)) : null,
  };
}

// ---------------------------------------------------------------------------
// Per model
// ---------------------------------------------------------------------------

/** A model with the English title of its name (null when not needed or not translated yet). */
export type PrintModelView = PrintModelStats & { englishName: string | null };

export interface PrintModels {
  models: PrintModelView[];
  currency: string;
  prints: number;
}

/** Every print grouped by model name (src/lib/prints/models.ts). A fixed number of queries. */
export function listPrintModels(db: DbLike, sort: ModelSort = "count", opts: { printer?: string | null } = {}): PrintModels {
  const appCurrency = getSettings(db).currency;
  const jobs = db
    .select({
      id: printerSyncPrintJobs.id,
      serial: printerSyncPrintJobs.serial,
      subtaskName: printerSyncPrintJobs.subtaskName,
      status: printerSyncPrintJobs.status,
      result: printerSyncPrintJobs.result,
      cloudStatus: printerSyncPrintJobs.cloudStatus,
      startedAt: printerSyncPrintJobs.startedAt,
    })
    .from(printerSyncPrintJobs)
    .where(opts.printer ? eq(printerSyncPrintJobs.serial, opts.printer) : undefined)
    .all();
  const usage: UsageRow[] = db.select(usageColumns).from(printerSyncPrintUsage).all();
  const spoolsById = loadPrintSpools(db, usage.map((u) => u.spoolId).filter((v): v is number => v !== null), appCurrency);
  const byJob = usageByJob(usage);
  const inputs = jobs.map((j) => {
    const rows = byJob.get(j.id) ?? [];
    const c = printCost(rows.map((u) => ({ grams: u.grams, cost: costOfUsage(u, spoolsById) })));
    const colors: { productId: number; colorName: string; hex: string | readonly string[] | null; grams: number }[] = [];
    for (const u of rows) {
      const s = u.spoolId !== null ? spoolsById.get(u.spoolId) : undefined;
      if (s) colors.push({ productId: s.productId, colorName: s.colorName, hex: s.hex, grams: u.grams });
    }
    return {
      name: j.subtaskName,
      startedAt: j.startedAt,
      outcome: printOutcome(j),
      grams: rows.length ? rows.reduce((s, u) => s + u.grams, 0) : null,
      cost: c.sum,
      costState: c.state,
      colors,
    };
  });
  const english = loadEnglishNames(db);
  const models = groupPrintModels(inputs, appCurrency, sort).map((m) => ({ ...m, englishName: englishFor(english, m.name) }));
  return { models, currency: appCurrency, prints: jobs.length };
}

// ---------------------------------------------------------------------------
// A spool's prints (spool page)
// ---------------------------------------------------------------------------

export interface SpoolPrintItem {
  jobId: number;
  name: string;
  printerName: string;
  startedAt: number;
  outcome: PrintOutcome;
  slotLabel: string;
  grams: number;
  status: PrintUsageStatus;
  reason: string | null;
  costCents: number | null;
  currency: string | null;
  englishName: string | null;
}

export const SPOOL_PRINTS_LIMIT = 20;

/** Prints that used this spool (its booking lines), newest first, plus how many there are in all. */
export function printsForSpool(db: DbLike, spoolId: number, limit = SPOOL_PRINTS_LIMIT): { items: SpoolPrintItem[]; total: number } {
  const total = db.select({ n: count() }).from(printerSyncPrintUsage).where(eq(printerSyncPrintUsage.spoolId, spoolId)).get()?.n ?? 0;
  if (total === 0) return { items: [], total: 0 };
  const rows = db
    .select({
      jobId: printerSyncPrintJobs.id,
      serial: printerSyncPrintJobs.serial,
      subtaskName: printerSyncPrintJobs.subtaskName,
      status: printerSyncPrintJobs.status,
      result: printerSyncPrintJobs.result,
      cloudStatus: printerSyncPrintJobs.cloudStatus,
      startedAt: printerSyncPrintJobs.startedAt,
      unitIndex: printerSyncPrintUsage.unitIndex,
      trayIndex: printerSyncPrintUsage.trayIndex,
      grams: printerSyncPrintUsage.grams,
      usageStatus: printerSyncPrintUsage.status,
      reason: printerSyncPrintUsage.reason,
    })
    .from(printerSyncPrintUsage)
    .innerJoin(printerSyncPrintJobs, eq(printerSyncPrintUsage.jobId, printerSyncPrintJobs.id))
    .where(eq(printerSyncPrintUsage.spoolId, spoolId))
    .orderBy(desc(printerSyncPrintJobs.startedAt), desc(printerSyncPrintJobs.id))
    .limit(Math.max(1, limit))
    .all();
  const spool = loadPrintSpools(db, [spoolId], getSettings(db).currency).get(spoolId) ?? null;
  const names = printerNames(db);
  const english = loadEnglishNames(db);
  return {
    total,
    items: rows.map((r) => {
      const cost = costOfUsage({ spoolId, status: r.usageStatus }, new Map(spool ? [[spoolId, spool]] : []));
      const cents = cost ? r.grams * cost.centsPerGram : null;
      return {
        jobId: r.jobId,
        name: printDisplayName(r.subtaskName),
        englishName: englishFor(english, r.subtaskName),
        printerName: names.get(r.serial) ?? r.serial,
        startedAt: r.startedAt,
        outcome: printOutcome(r),
        slotLabel: slotLabel({ unit: r.unitIndex, tray: r.trayIndex }),
        grams: r.grams,
        status: r.usageStatus,
        reason: r.reason,
        costCents: cents,
        currency: cents !== null ? cost!.currency : null,
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Stats row
// ---------------------------------------------------------------------------

export interface PrintsSummary {
  prints: number;
  finished: number;
  failed: number;
  grams: number;
  cost: Money[];
  unpricedPrints: number;
}

/** Prints started in [start, end): how many, grams and filament cost (for the Stats page). */
export function printsSummary(db: DbLike, range: { start: Date; end: Date }, appCurrency = getSettings(db).currency): PrintsSummary {
  const inRange = and(gte(printerSyncPrintJobs.startedAt, range.start.getTime()), lt(printerSyncPrintJobs.startedAt, range.end.getTime()));
  const jobs = db
    .select({ id: printerSyncPrintJobs.id, status: printerSyncPrintJobs.status, result: printerSyncPrintJobs.result, cloudStatus: printerSyncPrintJobs.cloudStatus })
    .from(printerSyncPrintJobs)
    .where(inRange)
    .all();
  const usage: UsageRow[] = db
    .select(usageColumns)
    .from(printerSyncPrintUsage)
    .innerJoin(printerSyncPrintJobs, eq(printerSyncPrintUsage.jobId, printerSyncPrintJobs.id))
    .where(inRange)
    .all();
  const spoolsById = loadPrintSpools(db, usage.map((u) => u.spoolId).filter((v): v is number => v !== null), appCurrency);
  const sum: MoneySum = new Map();
  let grams = 0;
  let unpricedPrints = 0;
  for (const rows of usageByJob(usage).values()) {
    const c = printCost(rows.map((u) => ({ grams: u.grams, cost: costOfUsage(u, spoolsById) })));
    for (const [cur, cents] of c.sum) sum.set(cur, (sum.get(cur) ?? 0) + cents);
    grams += rows.reduce((s, u) => s + u.grams, 0);
    if (c.state === "none" || c.state === "partial") unpricedPrints++;
  }
  let finished = 0;
  let failed = 0;
  for (const j of jobs) {
    const o = printOutcome(j);
    if (o === "finished") finished++;
    else if (o === "failed") failed++;
  }
  return { prints: jobs.length, finished, failed, grams: round1(grams), cost: moneyList(sum, appCurrency), unpricedPrints };
}
