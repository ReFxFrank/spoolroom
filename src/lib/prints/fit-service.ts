/**
 * "Will it fit?" data (server-only, synchronous, read-only): the reference print of a model, the
 * spools loaded in every printer (synced and hand-made alike: both are SPOOLROOM printers with slot
 * locations) and the spools on the shelf, handed to the pure checks in ./fit.ts.
 *
 * The reference loading (loadModelReferences) is shared with the print queue (src/lib/print-queue),
 * which needs the same rule for many models at once.
 *
 * Nothing here talks to the printers or Bambu Cloud. A fixed number of queries whatever the history
 * or household size (test/perf/query-count.test.ts, "will it fit", "print queue").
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
import { englishFor, type EnglishMap } from "@/lib/translate/detect";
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
export function fitSpool(s: SpoolListItem): FitSpool {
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

// ---------------------------------------------------------------------------
// Reference prints, for one model or many
// ---------------------------------------------------------------------------

/** A print job row as the model checks need it (see loadPrintJobRows). */
export interface ModelJobRow {
  id: number;
  serial: string;
  subtaskName: string | null;
  status: string;
  result: string | null;
  cloudStatus: number | null;
  startedAt: number;
  endedAt: number | null;
}

const JOB_COLUMNS = {
  id: printerSyncPrintJobs.id,
  serial: printerSyncPrintJobs.serial,
  subtaskName: printerSyncPrintJobs.subtaskName,
  status: printerSyncPrintJobs.status,
  result: printerSyncPrintJobs.result,
  cloudStatus: printerSyncPrintJobs.cloudStatus,
  startedAt: printerSyncPrintJobs.startedAt,
  endedAt: printerSyncPrintJobs.endedAt,
} as const;

/** Every print job, as the model checks need it: one query. */
export function loadPrintJobRows(db: DbLike): ModelJobRow[] {
  return db.select(JOB_COLUMNS).from(printerSyncPrintJobs).all();
}

/**
 * One model's reference print (the rule in ./fit.ts pickReference) and its slot lines, without the
 * margin or any printer check. Shared by "Will it fit?" and the print queue.
 */
export type ModelReference =
  | { kind: "no_prints"; key: string }
  | {
      kind: "not_finished" | "waiting" | "ok";
      key: string;
      name: string;
      /** The newest print's name as the printer reported it. */
      rawName: string | null;
      englishName: string | null;
      prints: number;
      /** The finished print used (or, for "waiting", the newest finished one, still without grams). */
      reference: FitReferenceView | null;
      /** The reference print's slot lines ("ok" only). */
      lines: FitRefLine[];
    };

type JobInput = ModelJobRow & { outcome: PrintOutcome; gramsTotal: number | null };

/**
 * The reference print of each model key in a fixed number of queries, whatever the number of keys
 * or prints: the print jobs and English titles (unless given), the usage lines of those models'
 * prints, the reference lines' spools, the reference prints' snapshots and the printer names.
 */
export function loadModelReferences(
  db: DbLike,
  keys: readonly string[],
  given: { jobs?: readonly ModelJobRow[]; english?: EnglishMap } = {},
): Map<string, ModelReference> {
  const out = new Map<string, ModelReference>();
  const wanted = new Set(keys.filter(Boolean));
  if (wanted.size === 0) return out;
  const english = given.english ?? loadEnglishNames(db);
  const all = given.jobs ?? loadPrintJobRows(db);
  const jobsByKey = new Map<string, ModelJobRow[]>();
  for (const j of all) {
    const k = modelKey(j.subtaskName);
    if (!wanted.has(k)) continue;
    const list = jobsByKey.get(k);
    if (list) list.push(j);
    else jobsByKey.set(k, [j]);
  }
  if (jobsByKey.size === 0) {
    for (const k of wanted) out.set(k, { kind: "no_prints", key: k });
    return out;
  }

  // Grams per print of these models: one query over their usage lines.
  const ids = [...jobsByKey.values()].flatMap((list) => list.map((j) => j.id));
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

  const picked = [...jobsByKey].map(([key, jobs]) => {
    const inputs: JobInput[] = jobs.map((j) => ({
      ...j,
      outcome: printOutcome(j),
      gramsTotal: gramsByJob.has(j.id) ? round1(gramsByJob.get(j.id)!) : null,
    }));
    const newest = [...inputs].sort((a, b) => b.startedAt - a.startedAt || b.id - a.id)[0];
    const common = {
      key,
      name: printDisplayName(newest.subtaskName),
      rawName: newest.subtaskName,
      englishName: englishFor(english, newest.subtaskName),
      prints: jobs.length,
    };
    return { key, common, ref: pickReference(inputs) };
  });

  const names = picked.some((p) => p.ref.kind === "ok" || p.ref.kind === "waiting") ? printerNames(db) : new Map<string, string>();
  const okJobIds = picked.flatMap((p) => (p.ref.kind === "ok" ? [p.ref.job.id] : []));
  const okSet = new Set(okJobIds);
  const refUsage = usage.filter((u) => okSet.has(u.jobId));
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
  const snapshots = new Map(
    (okJobIds.length
      ? db.select({ id: printerSyncPrintJobs.id, snapshot: printerSyncPrintJobs.snapshot }).from(printerSyncPrintJobs).where(inArray(printerSyncPrintJobs.id, okJobIds)).all()
      : []
    ).map((r) => [r.id, r.snapshot ?? []]),
  );

  for (const k of wanted) if (!jobsByKey.has(k)) out.set(k, { kind: "no_prints", key: k });
  for (const { key, common, ref } of picked) {
    if (ref.kind === "no_prints") {
      out.set(key, { kind: "no_prints", key });
      continue;
    }
    if (ref.kind === "not_finished") {
      out.set(key, { ...common, kind: "not_finished", reference: null, lines: [] });
      continue;
    }
    const reference: FitReferenceView = {
      jobId: ref.job.id,
      startedAt: ref.job.startedAt,
      printerName: names.get(ref.job.serial) ?? ref.job.serial,
      gramsTotal: ref.job.gramsTotal ?? 0,
    };
    if (ref.kind === "waiting") {
      out.set(key, { ...common, kind: "waiting", reference, lines: [] });
      continue;
    }
    const snapshot = snapshots.get(ref.job.id) ?? [];
    const lines: FitRefLine[] = refUsage
      .filter((u) => u.jobId === ref.job.id)
      .map((u) => {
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
    out.set(key, { ...common, kind: "ok", reference, lines });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The "Will it fit?" screen
// ---------------------------------------------------------------------------

/** /prints/fit?model=<key>: everything the screen shows for one model. */
export function loadFitScreen(db: DbLike, key: string, opts: { margin: boolean }): FitScreen {
  const model = loadModelReferences(db, [key]).get(key);
  if (!model || model.kind === "no_prints") return { kind: "no_prints", key };
  const common = { key, name: model.name, englishName: model.englishName, prints: model.prints, margin: opts.margin };
  if (model.kind === "not_finished") return { ...common, kind: "not_finished", reference: null, needs: [], printers: [] };
  if (model.kind === "waiting") return { ...common, kind: "waiting", reference: model.reference, needs: [], printers: [] };
  const needs = buildNeeds(model.lines, { margin: opts.margin });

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

  return { ...common, kind: "ok", reference: model.reference, needs, printers: checkFit(needs, fitPrinters, stock) };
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
