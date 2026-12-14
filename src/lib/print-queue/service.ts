/**
 * Print queue (server-only, synchronous): models planned to print next, the filament they need and
 * "Add missing to Shopping list". The pure rules are in ./logic.ts; the reference print per model
 * is "Will it fit?"'s (src/lib/prints/fit-service.ts loadModelReferences). Open to every household
 * member; writers record who added an item (created_by_member_id).
 *
 * Finished synced prints are counted when the queue is read (never stored): see the schema comment
 * in src/db/schema/print-queue.ts. Every read is a fixed number of queries (test/perf/query-count).
 */
import "server-only";
import { and, asc, eq, gt, inArray, isNotNull, isNull, max, sql } from "drizzle-orm";
import { z } from "zod";
import { brands, products, spools } from "@/db/schema/inventory";
import { printerSyncPrintJobs } from "@/db/schema/printer-sync";
import { PRINT_QUEUE_LIMITS, printQueueItems, type PrintQueueItemRow } from "@/db/schema/print-queue";
import { shoppingItems } from "@/db/schema/shopping";
import { parseInput, type DbLike } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import { pickerSwatchHex, productLabel } from "@/lib/inventory/product-search";
import { selectSpoolItems } from "@/lib/inventory/queries";
import { buildNeeds } from "@/lib/prints/fit";
import { loadModelReferences, loadPrintJobRows, type ModelJobRow, type ModelReference } from "@/lib/prints/fit-service";
import { modelKey, printDisplayName, printOutcome, UNTITLED_PRINT } from "@/lib/prints/models";
import { printerNames, spoolProductTitle } from "@/lib/prints/service";
import { addManualItem } from "@/lib/shopping/service";
import { englishFor } from "@/lib/translate/detect";
import { loadEnglishNames } from "@/lib/translate/service";
import {
  countedPrints,
  countForLeft,
  leftToPrint,
  queueTotals,
  type QueueJob,
  type QueueProductInfo,
  type QueueStockSpool,
  type QueueTotals,
  type QueueTotalsItem,
} from "./logic";

export const QUEUE_NOTE = "For the print queue";

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

function itemRows(db: DbLike): PrintQueueItemRow[] {
  return db.select().from(printQueueItems).orderBy(asc(printQueueItems.position), asc(printQueueItems.id)).all();
}

function toQueueJobs(rows: readonly ModelJobRow[]): (QueueJob & { serial: string })[] {
  return rows.map((j) => ({ id: j.id, serial: j.serial, modelKey: modelKey(j.subtaskName), outcome: printOutcome(j), endedAt: j.endedAt }));
}

/** Prints that ended after `since`, as the counting needs them: one query. */
function jobsEndedAfter(db: DbLike, since: number): QueueJob[] {
  return db
    .select({
      id: printerSyncPrintJobs.id,
      serial: printerSyncPrintJobs.serial,
      subtaskName: printerSyncPrintJobs.subtaskName,
      status: printerSyncPrintJobs.status,
      result: printerSyncPrintJobs.result,
      cloudStatus: printerSyncPrintJobs.cloudStatus,
      endedAt: printerSyncPrintJobs.endedAt,
    })
    .from(printerSyncPrintJobs)
    .where(and(isNotNull(printerSyncPrintJobs.endedAt), gt(printerSyncPrintJobs.endedAt, since)))
    .all()
    .map((j) => ({ id: j.id, serial: j.serial, modelKey: modelKey(j.subtaskName), outcome: printOutcome(j), endedAt: j.endedAt }));
}

export interface QueueCountedPrint {
  jobId: number;
  printerName: string;
  endedAt: number;
}

export interface QueueItemFilament {
  key: string;
  swatchName: string;
  swatchHex: string | readonly string[] | null;
  /** "Bambu Lab PLA Matte"; null for a line without a spool. */
  title: string | null;
  /** Per print. */
  grams: number;
}

export interface QueueItemView {
  id: number;
  key: string;
  name: string;
  englishName: string | null;
  note: string | null;
  count: number;
  printedByHand: number;
  autoCount: boolean;
  left: number;
  counted: QueueCountedPrint[];
  ref: ModelReference["kind"];
  referenceJobId: number | null;
  /** Grams of one print (the reference print); null when not known. */
  gramsPerPrint: number | null;
  filaments: QueueItemFilament[];
  createdByMemberId: number | null;
  createdAt: number;
}

export interface QueueScreen {
  open: QueueItemView[];
  done: QueueItemView[];
  totals: QueueTotals;
}

/** /queue: every item, what each still needs and the totals. A fixed number of queries. */
export function loadQueueScreen(db: DbLike): QueueScreen {
  const rows = itemRows(db);
  if (rows.length === 0) return { open: [], done: [], totals: { needs: [], checkByHand: [], gramsUnknown: [], neededG: 0, shortCount: 0 } };
  const jobRows = loadPrintJobRows(db);
  const jobs = toQueueJobs(jobRows);
  const english = loadEnglishNames(db);
  const refs = loadModelReferences(db, [...new Set(rows.map((r) => r.modelKey))], { jobs: jobRows, english });
  const names = rows.some((r) => r.autoCount) ? printerNames(db) : new Map<string, string>();

  const views: QueueItemView[] = rows.map((r) => {
    const counted = countedPrints(r, jobs);
    const ref = refs.get(r.modelKey) ?? { kind: "no_prints" as const, key: r.modelKey };
    const okLines = ref.kind === "ok" ? ref.lines : [];
    const filaments: QueueItemFilament[] = buildNeeds(okLines, { margin: false }).map((n) => ({
      key: n.key,
      swatchName: n.swatchName,
      swatchHex: n.swatchHex,
      title: n.filament ? spoolProductTitle(n.filament) : null,
      grams: n.grams,
    }));
    return {
      id: r.id,
      key: r.modelKey,
      name: ref.kind === "no_prints" ? r.name : ref.name,
      englishName: ref.kind === "no_prints" ? englishFor(english, r.name) : ref.englishName,
      note: r.note,
      count: r.count,
      printedByHand: r.printedByHand,
      autoCount: r.autoCount,
      left: leftToPrint(r, counted.length),
      counted: counted.map((j) => ({ jobId: j.id, printerName: names.get(j.serial) ?? j.serial, endedAt: j.endedAt! })),
      ref: ref.kind,
      referenceJobId: ref.kind === "ok" ? (ref.reference?.jobId ?? null) : null,
      gramsPerPrint: ref.kind === "ok" ? (ref.reference?.gramsTotal ?? null) : null,
      filaments,
      createdByMemberId: r.createdByMemberId,
      createdAt: r.createdAt,
    };
  });
  const open = views.filter((v) => v.left > 0);
  const done = views.filter((v) => v.left <= 0);

  const totalsItems: QueueTotalsItem[] = open.map((v): QueueTotalsItem => {
    const ref = refs.get(v.key);
    if (!ref || ref.kind === "no_prints") return { id: v.id, name: v.name, left: v.left, ref: { kind: "no_prints" } };
    if (ref.kind === "ok") return { id: v.id, name: v.name, left: v.left, ref: { kind: "ok", lines: ref.lines } };
    return { id: v.id, name: v.name, left: v.left, ref: { kind: ref.kind } };
  });
  const productIds = [
    ...new Set(totalsItems.flatMap((i) => (i.ref.kind === "ok" ? i.ref.lines.flatMap((l) => (l.spool && l.grams > 0 ? [l.spool.productId] : [])) : []))),
  ];
  const totals = productIds.length ? queueTotals(totalsItems, loadStock(db), productInfo(db, productIds)) : queueTotals(totalsItems, [], new Map());
  return { open, done, totals };
}

/** Usable spools: sealed, open or loaded, not archived. Two queries (locations, spools). */
function loadStock(db: DbLike): QueueStockSpool[] {
  return selectSpoolItems(db, and(inArray(spools.status, ["sealed", "open", "loaded"]), isNull(spools.archivedAt))).map((s) => ({
    id: s.id,
    productId: s.productId,
    brandName: s.brandName,
    line: s.line,
    material: s.material,
    colorName: s.colorName,
    hex: pickerSwatchHex(s),
    remainingG: s.remainingG,
    loaded: s.printerId !== null,
  }));
}

/** Net grams and spools on order for the needs' products: one query. */
function productInfo(db: DbLike, ids: readonly number[]): Map<number, QueueProductInfo> {
  const rows = db
    .select({
      id: products.id,
      netWeightG: products.netWeightG,
      ordered: sql<number>`(select count(*) from ${spools} where ${spools.productId} = ${products.id} and ${spools.status} = 'ordered' and ${spools.archivedAt} is null)`,
    })
    .from(products)
    .where(inArray(products.id, [...ids]))
    .all();
  return new Map(rows.map((r) => [r.id, { netWeightG: r.netWeightG, orderedSpools: Number(r.ordered) || 0 }]));
}

export interface UpNext {
  open: number;
  items: { id: number; name: string; englishName: string | null; left: number }[];
}

/**
 * Home's "Up next" card: the first open items, or null when nothing is queued. One query when the
 * queue is empty; otherwise three (items, the prints that ended since the oldest item, English titles).
 */
export function loadUpNext(db: DbLike, limit = 3): UpNext | null {
  const rows = itemRows(db);
  if (rows.length === 0) return null;
  const auto = rows.filter((r) => r.autoCount);
  const since = auto.length ? Math.min(...auto.map((r) => r.createdAt)) : null;
  const jobs = since === null ? [] : jobsEndedAfter(db, since);
  const open = rows.map((r) => ({ r, left: leftToPrint(r, countedPrints(r, jobs).length) })).filter((x) => x.left > 0);
  if (open.length === 0) return null;
  const english = loadEnglishNames(db);
  return {
    open: open.length,
    items: open.slice(0, limit).map(({ r, left }) => ({ id: r.id, name: r.name, englishName: englishFor(english, r.name), left })),
  };
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

const keySchema = z.preprocess(
  (v) => (typeof v === "string" ? modelKey(v) : v),
  z.string({ error: "Pick a model." }).min(1, "Pick a model.").max(PRINT_QUEUE_LIMITS.key, "That model name is too long."),
);

const leftSchema = z.preprocess(
  (v) => (typeof v === "string" && /^\s*\d{1,4}\s*$/.test(v) ? Number(v) : v),
  z
    .number({ error: `Enter a number from 1 to ${PRINT_QUEUE_LIMITS.remaining}.` })
    .int(`Enter a whole number from 1 to ${PRINT_QUEUE_LIMITS.remaining}.`)
    .min(1, "At least 1.")
    .max(PRINT_QUEUE_LIMITS.remaining, `At most ${PRINT_QUEUE_LIMITS.remaining}.`),
);

const noteSchema = z.preprocess(
  (v) => (typeof v === "string" && v.trim() === "" ? null : v),
  z.string().trim().max(PRINT_QUEUE_LIMITS.note, "Keep the note shorter.").nullable(),
);

export const addToQueueSchema = z.object({ key: keySchema, times: leftSchema.optional(), note: noteSchema.optional() });
export type AddToQueueInput = z.input<typeof addToQueueSchema>;

export interface AddToQueueResult {
  item: PrintQueueItemRow;
  /** The model was already queued: its count went up instead of a second item. */
  merged: boolean;
  left: number;
}

function itemId(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,9}$/.test(v) ? Number(v) : NaN;
  if (!Number.isSafeInteger(n) || n <= 0) throw new InventoryError("not_found", "That item isn't in the queue any more. Reload the page.");
  return n;
}

function requireItem(db: DbLike, id: unknown): PrintQueueItemRow {
  const row = db.select().from(printQueueItems).where(eq(printQueueItems.id, itemId(id))).get();
  if (!row) throw new InventoryError("not_found", "That item isn't in the queue any more. Reload the page.");
  return row;
}

/** Finished prints counted for one item (one query over the prints that ended since it was added). */
function countedFor(db: DbLike, row: PrintQueueItemRow): number {
  if (!row.autoCount) return 0;
  return countedPrints(row, jobsEndedAfter(db, row.createdAt)).length;
}

/**
 * "Add to queue": a model by its print-history key (any print of it with a name). When it is already
 * queued and not printed yet, its count goes up instead of a second item.
 */
export function addToQueue(db: DbLike, input: AddToQueueInput, memberId: number | null, now = Date.now()): AddToQueueResult {
  const v = parseInput(addToQueueSchema, input);
  const times = v.times ?? 1;
  return db.transaction((tx) => {
    const named = tx
      .select({ subtaskName: printerSyncPrintJobs.subtaskName, startedAt: printerSyncPrintJobs.startedAt })
      .from(printerSyncPrintJobs)
      .where(isNotNull(printerSyncPrintJobs.subtaskName))
      .all()
      .filter((j) => modelKey(j.subtaskName) === v.key)
      .sort((a, b) => b.startedAt - a.startedAt);
    const name = named.length ? printDisplayName(named[0].subtaskName) : null;
    if (!name || name === UNTITLED_PRINT) throw new InventoryError("not_found", "SPOOLROOM has no print with that name. Pick one from Prints.", "key");

    for (const row of tx.select().from(printQueueItems).where(eq(printQueueItems.modelKey, v.key)).orderBy(asc(printQueueItems.position)).all()) {
      const counted = countedFor(tx, row);
      const left = leftToPrint(row, counted);
      if (left <= 0) continue;
      const nextLeft = Math.min(PRINT_QUEUE_LIMITS.remaining, left + times);
      const set: Partial<typeof printQueueItems.$inferInsert> = { count: countForLeft(row, counted, nextLeft), updatedAt: now };
      if (v.note !== undefined && v.note !== null) set.note = v.note;
      const item = tx.update(printQueueItems).set(set).where(eq(printQueueItems.id, row.id)).returning().get();
      return { item, merged: true, left: nextLeft };
    }

    const last = tx.select({ p: max(printQueueItems.position) }).from(printQueueItems).get()?.p ?? 0;
    const item = tx
      .insert(printQueueItems)
      .values({ modelKey: v.key, name, count: times, note: v.note ?? null, position: last + 1, createdByMemberId: memberId, createdAt: now, updatedAt: now })
      .returning()
      .get();
    return { item, merged: false, left: times };
  });
}

export const updateQueueItemSchema = z.object({ left: leftSchema.optional(), note: noteSchema.optional(), autoCount: z.boolean().optional() });
export type UpdateQueueItemInput = z.input<typeof updateQueueItemSchema>;

/** Changes how many times are left to print, the note or the automatic counting. */
export function updateQueueItem(db: DbLike, id: unknown, input: UpdateQueueItemInput, now = Date.now()): PrintQueueItemRow {
  const v = parseInput(updateQueueItemSchema, input);
  return db.transaction((tx) => {
    const row = requireItem(tx, id);
    const set: Partial<typeof printQueueItems.$inferInsert> = { updatedAt: now };
    if (v.note !== undefined) set.note = v.note;
    if (v.autoCount !== undefined) set.autoCount = v.autoCount;
    if (v.left !== undefined) {
      const counted = countedFor(tx, { ...row, autoCount: v.autoCount ?? row.autoCount });
      set.count = Math.min(PRINT_QUEUE_LIMITS.count, countForLeft(row, counted, v.left));
    }
    return tx.update(printQueueItems).set(set).where(eq(printQueueItems.id, row.id)).returning().get();
  });
}

/** "Printed": one print done by hand. Returns how many are left. */
export function markQueueItemPrinted(db: DbLike, id: unknown, now = Date.now()): { item: PrintQueueItemRow; left: number } {
  return db.transaction((tx) => {
    const row = requireItem(tx, id);
    const counted = countedFor(tx, row);
    if (leftToPrint(row, counted) <= 0) return { item: row, left: 0 };
    const item = tx
      .update(printQueueItems)
      .set({ printedByHand: Math.min(PRINT_QUEUE_LIMITS.count, row.printedByHand + 1), updatedAt: now })
      .where(eq(printQueueItems.id, row.id))
      .returning()
      .get();
    return { item, left: leftToPrint(item, counted) };
  });
}

/** "Print again" on a printed item: one more to print. */
export function printQueueItemAgain(db: DbLike, id: unknown, now = Date.now()): PrintQueueItemRow {
  return db.transaction((tx) => {
    const row = requireItem(tx, id);
    const counted = countedFor(tx, row);
    const left = leftToPrint(row, counted);
    return tx
      .update(printQueueItems)
      .set({ count: Math.min(PRINT_QUEUE_LIMITS.count, countForLeft(row, counted, Math.max(1, left))), updatedAt: now })
      .where(eq(printQueueItems.id, row.id))
      .returning()
      .get();
  });
}

/** Move up / down among the items still to print (swaps two positions). False when already at that end. */
export function moveQueueItem(db: DbLike, id: unknown, direction: "up" | "down", now = Date.now()): boolean {
  return db.transaction((tx) => {
    const row = requireItem(tx, id);
    const rows = itemRows(tx);
    const since = Math.min(...rows.map((r) => r.createdAt));
    const jobs = jobsEndedAfter(tx, since);
    const open = rows.filter((r) => r.id === row.id || leftToPrint(r, countedPrints(r, jobs).length) > 0);
    const i = open.findIndex((r) => r.id === row.id);
    const j = direction === "up" ? i - 1 : i + 1;
    if (j < 0 || j >= open.length) return false;
    // Swap the two in the full order, then renumber every item 1..n (positions may tie in old rows).
    const order = rows.map((r) => r.id);
    const ia = order.indexOf(row.id);
    const ib = order.indexOf(open[j].id);
    [order[ia], order[ib]] = [order[ib], order[ia]];
    order.forEach((itemId, index) => {
      tx.update(printQueueItems).set({ position: index + 1, ...(itemId === row.id || itemId === open[j].id ? { updatedAt: now } : {}) }).where(eq(printQueueItems.id, itemId)).run();
    });
    return true;
  });
}

/** Removes an item from the queue (printed or not). */
export function removeQueueItem(db: DbLike, id: unknown): PrintQueueItemRow {
  return db.transaction((tx) => {
    const row = requireItem(tx, id);
    tx.delete(printQueueItems).where(eq(printQueueItems.id, row.id)).run();
    return row;
  });
}

/** "Clear printed": removes every item with nothing left to print. Returns how many. */
export function clearPrintedItems(db: DbLike): number {
  return db.transaction((tx) => {
    const ids = loadQueueScreen(tx).done.map((v) => v.id);
    if (ids.length) tx.delete(printQueueItems).where(inArray(printQueueItems.id, ids)).run();
    return ids.length;
  });
}

export interface MissingToShoppingResult {
  added: { productId: number; title: string; quantity: number }[];
  /** Products already on the Shopping list (an open item for the product). */
  onList: string[];
  /** Short products whose ordered spools cover what is missing. */
  onOrder: string[];
}

/**
 * "Add missing to Shopping list": one manual item per short product (spools to buy = ceil(short /
 * the product's net grams) minus spools on order), skipped when an open item for that product is
 * already on the list (manual or a staple). One transaction.
 */
export function addMissingToShopping(db: DbLike, memberId: number | null, now = Date.now()): MissingToShoppingResult {
  return db.transaction((tx) => {
    const { totals } = loadQueueScreen(tx);
    const short = totals.needs.filter((n) => n.shortG > 0);
    const result: MissingToShoppingResult = { added: [], onList: [], onOrder: [] };
    if (short.length === 0) return result;
    const ids = short.map((n) => n.filament.productId);
    const listed = new Set(
      tx
        .select({ productId: shoppingItems.productId })
        .from(shoppingItems)
        .where(and(isNull(shoppingItems.doneAt), isNull(shoppingItems.dismissedAt), inArray(shoppingItems.productId, ids)))
        .all()
        .map((r) => r.productId),
    );
    const brandOf = new Map(
      tx
        .select({ id: products.id, brandName: brands.name })
        .from(products)
        .innerJoin(brands, eq(products.brandId, brands.id))
        .where(inArray(products.id, ids))
        .all()
        .map((r) => [r.id, r.brandName]),
    );
    for (const n of short) {
      const f = n.filament;
      const title = productLabel({ brandName: brandOf.get(f.productId) ?? f.brandName, line: f.line, material: f.material, colorName: f.colorName });
      if (listed.has(f.productId)) {
        result.onList.push(title);
        continue;
      }
      if (n.toBuy <= 0) {
        result.onOrder.push(title);
        continue;
      }
      const item = addManualItem(tx, { productId: f.productId, quantity: Math.min(999, n.toBuy), note: QUEUE_NOTE }, memberId, now);
      listed.add(f.productId);
      result.added.push({ productId: f.productId, title: item.title, quantity: item.quantity });
    }
    return result;
  });
}
