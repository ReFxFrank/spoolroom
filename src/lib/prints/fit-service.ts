/**
 * "Will it fit?" data (server-only, synchronous, read-only): the reference print of a model, the
 * spools loaded in every printer (synced and hand-made alike: both are SPOOLROOM printers with slot
 * locations) and the spools on the shelf, handed to the pure checks in ./fit.ts.
 *
 * Nothing here talks to the printers or Bambu Cloud. A fixed number of queries whatever the history
 * or household size (test/perf/query-count.test.ts, "will it fit").
 */
import "server-only";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { brands, products, spools } from "@/db/schema/inventory";
import { printerSyncPrintJobs, printerSyncPrintUsage } from "@/db/schema/printer-sync";
import type { DbLike } from "@/lib/inventory/db";
import { listPrinters } from "@/lib/inventory/locations";
import { pickerSwatchHex } from "@/lib/inventory/product-search";
import { locationPathMap, selectSpoolItems, type SpoolListItem } from "@/lib/inventory/queries";
import { slotLabel } from "@/lib/printer-sync/ams-model";
import { englishFor } from "@/lib/translate/detect";
import { loadEnglishNames } from "@/lib/translate/service";
import {
  buildNeeds,
  checkFit,
  pickReference,
  type FitNeed,
  type FitPrinterResult,
  type FitRefLine,
  type FitSpool,
} from "./fit";
import { modelKey, nameMatches, printDisplayName, printOutcome, UNTITLED_PRINT, type PrintOutcome } from "./models";
import { printerNames } from "./service";

const round1 = (g: number) => Math.round(g * 10) / 10;

export interface FitReferenceView {
  jobId: number;
  startedAt: number;
  printerName: string;
  gramsTotal: number;
}

export type FitScreen =
  | { kind: "no_prints"; key: string }
  | {
      kind: "not_finished" | "waiting" | "ok";
      key: string;
      name: string;
      englishName: string | null;
      prints: number;
      /** The finished print used (or, for "waiting", the newest finished one, still without grams). */
      reference: FitReferenceView | null;
      margin: boolean;
      needs: FitNeed[];
      printers: FitPrinterResult[];
    };

/** A spool row as the checks see it. Remaining grams are always stored, so never null here. */
function fitSpool(s: SpoolListItem): FitSpool {
  return {
    id: s.id,
    code: s.code,
    status: s.status,
    productId: s.productId,
    brandName: s.brandName,
    line: s.line,
    material: s.material,
    colorName: s.colorName,
    hex: pickerSwatchHex(s),
    remainingG: s.remainingG,
    remainingSource: s.remainingSource,
    locationLabel: s.locationLabel,
  };
}

/** /prints/fit?model=<key>: everything the screen shows for one model. */
export function loadFitScreen(db: DbLike, key: string, opts: { margin: boolean }): FitScreen {
  const english = loadEnglishNames(db);
  const all = db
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
    .all();
  const jobs = all.filter((j) => modelKey(j.subtaskName) === key);
  if (jobs.length === 0) return { kind: "no_prints", key };

  // Grams per print of this model: one query over their usage lines.
  const ids = jobs.map((j) => j.id);
  const usage = db
    .select({
      jobId: printerSyncPrintUsage.jobId,
      unitIndex: printerSyncPrintUsage.unitIndex,
      trayIndex: printerSyncPrintUsage.trayIndex,
      spoolId: printerSyncPrintUsage.spoolId,
      grams: printerSyncPrintUsage.grams,
      filamentType: printerSyncPrintUsage.filamentType,
    })
    .from(printerSyncPrintUsage)
    .where(inArray(printerSyncPrintUsage.jobId, ids))
    .orderBy(asc(printerSyncPrintUsage.id))
    .all();
  const gramsByJob = new Map<number, number>();
  for (const u of usage) gramsByJob.set(u.jobId, (gramsByJob.get(u.jobId) ?? 0) + u.grams);
  const inputs = jobs.map((j) => ({
    ...j,
    outcome: printOutcome(j) as PrintOutcome,
    gramsTotal: gramsByJob.has(j.id) ? round1(gramsByJob.get(j.id)!) : null,
  }));
  const newest = [...inputs].sort((a, b) => b.startedAt - a.startedAt || b.id - a.id)[0];
  const name = printDisplayName(newest.subtaskName);
  const common = { key, name, englishName: englishFor(english, newest.subtaskName), prints: jobs.length, margin: opts.margin };

  const ref = pickReference(inputs);
  if (ref.kind === "no_prints") return { kind: "no_prints", key };
  if (ref.kind === "not_finished") return { ...common, kind: "not_finished", reference: null, needs: [], printers: [] };
  const names = printerNames(db);
  const reference: FitReferenceView = {
    jobId: ref.job.id,
    startedAt: ref.job.startedAt,
    printerName: names.get(ref.job.serial) ?? ref.job.serial,
    gramsTotal: ref.job.gramsTotal ?? 0,
  };
  if (ref.kind === "waiting") return { ...common, kind: "waiting", reference, needs: [], printers: [] };

  // The reference print's lines, with each line's spool and product.
  const refUsage = usage.filter((u) => u.jobId === ref.job.id);
  const spoolIds = [...new Set(refUsage.map((u) => u.spoolId).filter((v): v is number => v !== null))];
  const refSpools = new Map(
    (spoolIds.length
      ? db
          .select({
            id: spools.id,
            code: spools.code,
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
          .where(inArray(spools.id, spoolIds))
          .all()
      : []
    ).map((r) => [r.id, r]),
  );
  const snapshot = db.select({ snapshot: printerSyncPrintJobs.snapshot }).from(printerSyncPrintJobs).where(eq(printerSyncPrintJobs.id, ref.job.id)).get()?.snapshot ?? [];
  const lines: FitRefLine[] = refUsage.map((u) => {
    const s = u.spoolId !== null ? refSpools.get(u.spoolId) : undefined;
    const snap = snapshot.find((x) => x.unit === u.unitIndex && x.tray === u.trayIndex);
    return {
      spool: s
        ? { code: s.code, productId: s.productId, brandName: s.brandName, line: s.line, material: s.material, colorName: s.colorName, hex: pickerSwatchHex(s) }
        : null,
      trayType: u.filamentType ?? snap?.type ?? null,
      trayHex: snap?.color ?? null,
      slotLabel: slotLabel({ unit: u.unitIndex, tray: u.trayIndex }),
      grams: u.grams,
    };
  });
  const needs = buildNeeds(lines, { margin: opts.margin });

  // Every printer (synced or set up by hand) with the spools in its slots, and the shelf.
  const paths = locationPathMap(db);
  const printerRows = listPrinters(db);
  const fitPrinters = printerRows.map((p) => {
    const slots = p.units.flatMap((u) => u.slots);
    return { id: p.id, name: p.name, slotCount: slots.length, loaded: slots.flatMap((s) => s.spools).map(fitSpool) };
  });
  const stock = selectSpoolItems(db, and(inArray(spools.status, ["sealed", "open"]), isNull(spools.archivedAt)), paths)
    .filter((s) => s.printerId === null)
    .map(fitSpool);

  return { ...common, kind: "ok", reference, needs, printers: checkFit(needs, fitPrinters, stock) };
}

export interface FitModelChoice {
  key: string;
  name: string;
  englishName: string | null;
  prints: number;
  finished: number;
  lastPrintedAt: number;
}

/** The model picker: every named model, most recently printed first, filtered by the search. */
export function listFitModels(db: DbLike, q: string | null = null): FitModelChoice[] {
  const english = loadEnglishNames(db);
  const jobs = db
    .select({
      subtaskName: printerSyncPrintJobs.subtaskName,
      status: printerSyncPrintJobs.status,
      result: printerSyncPrintJobs.result,
      cloudStatus: printerSyncPrintJobs.cloudStatus,
      startedAt: printerSyncPrintJobs.startedAt,
    })
    .from(printerSyncPrintJobs)
    .all();
  const map = new Map<string, FitModelChoice & { nameAt: number; raw: string | null }>();
  for (const j of jobs) {
    const key = modelKey(j.subtaskName);
    if (!key) continue;
    let m = map.get(key);
    if (!m) {
      m = { key, name: printDisplayName(j.subtaskName), englishName: null, prints: 0, finished: 0, lastPrintedAt: j.startedAt, nameAt: j.startedAt, raw: j.subtaskName };
      map.set(key, m);
    }
    m.prints++;
    if (printOutcome(j) === "finished") m.finished++;
    if (j.startedAt > m.nameAt) {
      m.name = printDisplayName(j.subtaskName);
      m.raw = j.subtaskName;
      m.nameAt = j.startedAt;
    }
    m.lastPrintedAt = Math.max(m.lastPrintedAt, j.startedAt);
  }
  return [...map.values()]
    .map((m): FitModelChoice => ({
      key: m.key,
      name: m.name,
      englishName: englishFor(english, m.raw),
      prints: m.prints,
      finished: m.finished,
      lastPrintedAt: m.lastPrintedAt,
    }))
    .filter((m) => m.name !== UNTITLED_PRINT && (nameMatches(m.name, q) || nameMatches(m.englishName, q)))
    .sort((a, b) => b.lastPrintedAt - a.lastPrintedAt || a.name.localeCompare(b.name));
}
