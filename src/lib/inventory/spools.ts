// Spools (physical units): list, detail, add, status flow, moves, weigh-ins.
import "server-only";
import { and, asc, desc, eq, gt, inArray, isNull, lte, ne, or, sql, type SQL } from "drizzle-orm";
import { formatSpoolCode, normalizeSpoolCode } from "@/db/ids";
import {
  brands,
  locations,
  products,
  purchases,
  reorderRules,
  spools,
  SPOOL_STATUSES,
  usageEvents,
  type Brand,
  type Location,
  type Product,
  type Purchase,
  type Spool,
  type SpoolStatus,
  type UsageEvent,
} from "@/db/schema/inventory";
import { printerSyncAccount, printerSyncPrintJobs, printerSyncTrays } from "@/db/schema/printer-sync";
import { recordQuickDried } from "@/lib/drying/record";
import { COLOR_FAMILIES } from "./color-family";
import { assertId, definedOnly, parseInput, type DbLike } from "./db";
import { InventoryError } from "./errors";
import { slotAddress } from "./locations";
import { filamentType, filamentTypeKey } from "./filament-type";
import { foldText } from "./product-search";
import { lastPricePaidCents } from "./products";
import { computeTotalCents } from "./purchases";
import {
  locationPathMap,
  locationSubtreeIds,
  selectSpoolItems,
  type LocationPathInfo,
  type SpoolListItem,
} from "./queries";
import {
  bulkMoveSchema,
  bulkMoveUndoSchema,
  isLowSpool,
  manualRemainingSchema,
  spoolCreateSchema,
  spoolStatusSchema,
  spoolUpdateSchema,
  weighInSchema,
  type ManualRemainingInput,
  type NewSpoolStatus,
  type SpoolCreateInput,
  type SpoolFilters,
  type SpoolUpdateInput,
  type WeighInInput,
} from "./schemas";
import { getSettings, getStickyDefaults } from "./settings";
import { canTransition, SPOOL_TRANSITIONS, transitionPatch } from "./status";
import {
  costPerGramCents,
  emptySpoolWeightSource,
  FILL_LABEL,
  percentRemaining,
  remainingFromFill,
  remainingFromGross,
  resolveEmptySpoolWeight,
  roundGrams,
  weighInWarnings,
} from "./weights";

export type { SpoolListItem } from "./queries";
export type { SpoolFilters } from "./schemas";

/** Note on the usage event written by "Mark empty"; empty -> open looks for it to undo. */
export const MARKED_EMPTY_NOTE = "Marked empty";

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

const DEFAULT_STATUSES = SPOOL_STATUSES.filter((s) => s !== "archived");

export function listSpools(db: DbLike, filters: SpoolFilters = {}): SpoolListItem[] {
  const conds: SQL[] = [];
  const statuses = filters.status?.length ? filters.status : DEFAULT_STATUSES;
  conds.push(inArray(spools.status, statuses));
  if (filters.brandId) conds.push(eq(products.brandId, filters.brandId));
  if (filters.productId) conds.push(eq(spools.productId, filters.productId));
  if (filters.locationId) {
    const ids = locationSubtreeIds(db, filters.locationId);
    conds.push(inArray(spools.locationId, ids));
  }
  if (filters.printerId) {
    conds.push(
      inArray(
        spools.locationId,
        db.select({ id: locations.id }).from(locations).where(eq(locations.printerId, filters.printerId)),
      ),
    );
  }
  let items = selectSpoolItems(db, and(...conds));
  if (filters.low) items = items.filter(isLowSpool);
  if (filters.colorFamily) items = items.filter((s) => s.colorFamily === filters.colorFamily);
  if (filters.material) {
    const want = filamentTypeKey(filters.material);
    items = items.filter((s) => filamentTypeKey(filamentType(s.material, s.line)) === want);
  }
  if (filters.q && filters.q.trim()) {
    const tokens = foldText(filters.q).split(/\s+/).filter(Boolean);
    items = items.filter((s) => {
      const hay = foldText(
        [
          s.code,
          s.code.replace("-", ""),
          s.productLabel,
          s.material,
          s.modifiers.join(" "),
          s.bambuColorCode ?? "",
          s.batchNumber ?? "",
          s.notes ?? "",
          s.locationLabel ?? "",
          s.storeHex ?? "",
        ].join(" "),
      );
      return tokens.every((t) => hay.includes(t));
    });
  }
  return sortSpools(items, filters.sort ?? "recent");
}

function sortSpools(items: SpoolListItem[], sort: NonNullable<SpoolFilters["sort"]>): SpoolListItem[] {
  const familyIndex = (s: SpoolListItem) => COLOR_FAMILIES.indexOf(s.colorFamily);
  const cmp: Record<typeof sort, (a: SpoolListItem, b: SpoolListItem) => number> = {
    recent: (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.seq - a.seq,
    remaining_asc: (a, b) => a.remainingG - b.remainingG || a.seq - b.seq,
    remaining_desc: (a, b) => b.remainingG - a.remainingG || a.seq - b.seq,
    code: (a, b) => a.seq - b.seq,
    color: (a, b) =>
      familyIndex(a) - familyIndex(b) ||
      a.colorName.localeCompare(b.colorName) ||
      a.productLabel.localeCompare(b.productLabel) ||
      a.seq - b.seq,
  };
  return [...items].sort(cmp[sort]);
}

export function getSpool(db: DbLike, id: number): Spool | null {
  return db.select().from(spools).where(eq(spools.id, id)).get() ?? null;
}

export function getSpoolByCode(db: DbLike, code: string): Spool | null {
  const normalized = normalizeSpoolCode(code);
  if (!normalized) return null;
  return db.select().from(spools).where(eq(spools.code, normalized)).get() ?? null;
}

function requireSpool(db: DbLike, id: number): Spool {
  assertId(id, "Spool");
  const s = getSpool(db, id);
  if (!s) throw new InventoryError("not_found", "That spool doesn't exist.");
  return s;
}

export interface SpoolDetail {
  spool: Spool;
  item: SpoolListItem;
  product: Product;
  brand: Brand;
  location: LocationPathInfo | null;
  lastSlot: LocationPathInfo | null;
  purchase: (Purchase & { computedTotalCents: number | null }) | null;
  /** Newest first. */
  usageEvents: UsageEvent[];
  allowedNextStatuses: SpoolStatus[];
  emptySpoolWeightG: number | null;
  emptySpoolWeightSource: "product" | "brand" | null;
  costPerGramCents: number | null;
  percentRemaining: number;
  isStaple: boolean;
  /** Currency of the price paid: the purchase's, else the app setting. */
  currency: string;
}

/** Spool detail by code ("S-0042", "s42"); null for an unknown or malformed code. */
export function getSpoolDetail(db: DbLike, code: string): SpoolDetail | null {
  const spool = getSpoolByCode(db, code);
  if (!spool) return null;
  const paths = locationPathMap(db);
  const item = selectSpoolItems(db, eq(spools.id, spool.id), paths)[0];
  const product = db.select().from(products).where(eq(products.id, spool.productId)).get()!;
  const brand = db.select().from(brands).where(eq(brands.id, product.brandId)).get()!;
  let purchase: SpoolDetail["purchase"] = null;
  if (spool.purchaseId !== null) {
    const p = db.select().from(purchases).where(eq(purchases.id, spool.purchaseId)).get();
    if (p) {
      const sum = db
        .select({ sum: sql<number | null>`sum(${spools.pricePaidCents})` })
        .from(spools)
        .where(eq(spools.purchaseId, p.id))
        .get()?.sum;
      purchase = { ...p, computedTotalCents: computeTotalCents(p, sum === null || sum === undefined ? null : Number(sum)) };
    }
  }
  const events = db
    .select()
    .from(usageEvents)
    .where(eq(usageEvents.spoolId, spool.id))
    .orderBy(desc(usageEvents.occurredAt), desc(usageEvents.id))
    .all();
  const rule = db.select().from(reorderRules).where(eq(reorderRules.productId, product.id)).get();
  return {
    spool,
    item,
    product,
    brand,
    location: spool.locationId !== null ? (paths.get(spool.locationId) ?? null) : null,
    lastSlot: spool.lastSlotLocationId !== null ? (paths.get(spool.lastSlotLocationId) ?? null) : null,
    purchase,
    usageEvents: events,
    allowedNextStatuses: [...SPOOL_TRANSITIONS[spool.status]],
    emptySpoolWeightG: resolveEmptySpoolWeight(product, brand),
    emptySpoolWeightSource: emptySpoolWeightSource(product, brand),
    costPerGramCents: costPerGramCents(spool.pricePaidCents, spool.initialNetG),
    percentRemaining: percentRemaining(spool.remainingG, spool.initialNetG),
    isStaple: Boolean(rule?.staple),
    currency: purchase?.currency ?? getSettings(db).currency,
  };
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

function checkLocation(db: DbLike, locationId: number | null | undefined): Location | null {
  if (locationId === null || locationId === undefined) return null;
  const loc = db.select().from(locations).where(eq(locations.id, locationId)).get();
  if (!loc) throw new InventoryError("invalid", "That location doesn't exist.", "locationId");
  if (loc.archivedAt) throw new InventoryError("invalid", `${loc.name} is archived.`, "locationId");
  return loc;
}

function checkPurchase(db: DbLike, purchaseId: number | null | undefined): void {
  if (purchaseId === null || purchaseId === undefined) return;
  const p = db.select({ id: purchases.id }).from(purchases).where(eq(purchases.id, purchaseId)).get();
  if (!p) throw new InventoryError("invalid", "That purchase doesn't exist.", "purchaseId");
}

/** An AMS tray or printer spool holder: holds exactly one spool, and a spool in it is loaded. */
function isPrinterSlot(loc: Location | null | undefined): loc is Location {
  return loc?.amsUnitId != null;
}

/** Throws a conflict when a printer slot already holds a (non-archived) spool other than `exceptId`. */
function assertSlotFree(db: DbLike, slot: Location, exceptId?: number): void {
  const occupant = spoolsInLocation(db, slot.id, exceptId)[0];
  if (occupant) {
    throw new InventoryError(
      "conflict",
      `${occupant.code} is already in ${slot.name}. Unload it first.`,
      "locationId",
    );
  }
}

/** Statuses that can't sit in a printer slot (not here yet, used up, or put away). */
const NOT_IN_SLOT: readonly SpoolStatus[] = ["ordered", "empty", "archived"];

function nextSeq(db: DbLike): number {
  const row = db.select({ max: sql<number | null>`max(${spools.seq})` }).from(spools).get();
  return (row?.max ?? 0) + 1;
}

/**
 * Adds 1-100 spools of one product. Codes are allocated max(seq)+1 inside an IMMEDIATE
 * transaction, so they stay contiguous and unique. initialNetG comes from the product; remaining
 * from `remainingG` (manual), `fill` (estimate) or full (estimate). Each spool gets an "initial"
 * usage event. Dates are stored only when given, except orderedAt for status "ordered" (today).
 * A printer slot (AMS tray / holder) takes one spool, only when empty, and makes it "loaded";
 * an ordered spool can't go in one. `actorMemberId` (null = the owner) is stored as who added
 * the spools and their "initial" events.
 */
export function createSpools(
  db: DbLike,
  input: SpoolCreateInput,
  now: Date = new Date(),
  actorMemberId: number | null = null,
): Spool[] {
  const v = parseInput(spoolCreateSchema, input);
  return db.transaction(
    (tx) => {
      const product = tx.select().from(products).where(eq(products.id, v.productId)).get();
      if (!product) throw new InventoryError("invalid", "That product doesn't exist.", "productId");
      if (product.archivedAt) {
        throw new InventoryError("invalid", "That product is archived. Unarchive it first.", "productId");
      }
      checkPurchase(tx, v.purchaseId);
      const loc = checkLocation(tx, v.locationId);
      let status: NewSpoolStatus = v.status;
      const quantity = v.quantity ?? 1;
      const inSlot = isPrinterSlot(loc);
      if (inSlot) {
        // One spool per AMS tray / holder, and a spool in one is loaded (same rule as moveSpool).
        if (status === "ordered") {
          throw new InventoryError(
            "invalid",
            "An ordered spool can't be in a printer slot yet. Pick a shelf, or add it as sealed.",
            "status",
          );
        }
        if (quantity > 1) {
          throw new InventoryError("invalid", `${loc.name} holds one spool. Set the quantity to 1.`, "quantity");
        }
        assertSlotFree(tx, loc);
        status = "loaded";
      }
      const initialNetG = product.netWeightG;
      let remainingG = initialNetG;
      let remainingSource: Spool["remainingSource"] = "estimate";
      let note: string | null = null;
      if (v.remainingG !== null && v.remainingG !== undefined) {
        remainingG = roundGrams(v.remainingG);
        remainingSource = "manual";
      } else if (v.fill) {
        remainingG = remainingFromFill(initialNetG, v.fill);
        note = v.fill === "full" ? null : `Starting fill ${FILL_LABEL[v.fill]}`;
      }
      const first = nextSeq(tx);
      const created: Spool[] = [];
      for (let i = 0; i < quantity; i++) {
        const seq = first + i;
        const spool = tx
          .insert(spools)
          .values({
            seq,
            code: formatSpoolCode(seq),
            productId: product.id,
            status,
            purchaseId: v.purchaseId ?? null,
            pricePaidCents: v.pricePaidCents ?? null,
            orderedAt: v.orderedAt ?? (status === "ordered" ? now : null),
            receivedAt: v.receivedAt ?? null,
            openedAt: v.openedAt ?? null,
            initialNetG,
            remainingG,
            remainingSource,
            remainingUpdatedAt: now,
            locationId: loc?.id ?? null,
            lastSlotLocationId: inSlot ? loc!.id : null,
            batchNumber: v.batchNumber ?? null,
            notes: v.notes ?? null,
            createdByMemberId: actorMemberId,
            createdAt: now,
            updatedAt: now,
          })
          .returning()
          .get();
        tx.insert(usageEvents)
          .values({ spoolId: spool.id, kind: "initial", remainingG, occurredAt: now, note, createdAt: now, createdByMemberId: actorMemberId })
          .run();
        created.push(spool);
      }
      return created;
    },
    { behavior: "immediate" },
  );
}

/**
 * Edits price, purchase, batch, notes and dates. A location change goes through moveSpool. A
 * product change (fixing a mis-pick) copies the new net weight and rescales an estimated remaining.
 */
export function updateSpool(db: DbLike, id: number, input: SpoolUpdateInput): Spool {
  const v = parseInput(spoolUpdateSchema, input);
  return db.transaction((tx) => {
    const current = requireSpool(tx, id);
    checkPurchase(tx, v.purchaseId);
    let productPatch: Partial<Spool> = {};
    if (v.productId !== undefined && v.productId !== current.productId) {
      const product = tx.select().from(products).where(eq(products.id, v.productId)).get();
      if (!product) throw new InventoryError("invalid", "That product doesn't exist.", "productId");
      productPatch = { productId: product.id, initialNetG: product.netWeightG };
      if (current.remainingSource === "estimate" && current.initialNetG > 0) {
        productPatch.remainingG = roundGrams((current.remainingG / current.initialNetG) * product.netWeightG);
      }
    }
    const patch = definedOnly({
      ...productPatch,
      pricePaidCents: v.pricePaidCents,
      purchaseId: v.purchaseId,
      batchNumber: v.batchNumber,
      notes: v.notes,
      orderedAt: v.orderedAt,
      receivedAt: v.receivedAt,
      openedAt: v.openedAt,
      emptiedAt: v.emptiedAt,
      driedAt: v.driedAt,
    });
    if (Object.keys(patch).length) tx.update(spools).set(patch).where(eq(spools.id, id)).run();
    if (v.locationId !== undefined && v.locationId !== current.locationId) moveSpool(tx, id, v.locationId);
    return getSpool(tx, id)!;
  });
}

function insertEvent(db: DbLike, values: typeof usageEvents.$inferInsert): UsageEvent {
  return db.insert(usageEvents).values(values).returning().get();
}

/**
 * Who wrote a usage event: a person (their household member id, null = the owner), or "printer"
 * when printer sync wrote it on its own (Phase 5: a print booked from Bambu Cloud, a spool the
 * printer reported back in a slot). Printer events keep created_by_member_id null and set
 * by_printer, so history says "from the printer" instead of crediting the owner.
 */
export type EventAuthor = number | null | "printer";

/** The usage_events attribution columns for an author. */
export function eventAuthorColumns(author: EventAuthor): { createdByMemberId: number | null; byPrinter: boolean | null } {
  return author === "printer" ? { createdByMemberId: null, byPrinter: true } : { createdByMemberId: author, byPrinter: null };
}

/**
 * Moves a spool along the status flow (canTransition / transitionPatch). Marking empty writes a
 * "manual" usage event; undoing it (empty -> open, or restoring an emptied spool from the archive
 * as open) restores the grams from before. Restoring as sealed resets it to full.
 *
 * A spool that leaves "loaded" while in a printer slot (unloaded, emptied or archived) leaves the
 * slot too: it gets no location (lastSlotLocationId still says where it was), so the slot is free
 * for the next spool. A usage event it writes is attributed to `actorMemberId` (null = the owner;
 * "printer" = printer sync on its own, see EventAuthor).
 */
export function changeSpoolStatus(
  db: DbLike,
  id: number,
  to: SpoolStatus,
  now: Date = new Date(),
  actorMemberId: EventAuthor = null,
): Spool {
  const target = parseInput(spoolStatusSchema, to);
  return db.transaction((tx) => {
    const spool = requireSpool(tx, id);
    if (!canTransition(spool.status, target)) {
      throw new InventoryError("invalid", `A ${spool.status} spool can't be marked ${target}.`, "status");
    }
    const patch: Partial<Spool> = { ...transitionPatch(spool.status, target, now, spool) };
    let note: string | null = null;

    const wasEmptied = spool.status === "empty" || (spool.status === "archived" && spool.emptiedAt !== null);
    if (wasEmptied && target === "open") {
      // Undo "Mark empty": restore the grams the spool had before, if that event is the latest.
      const last = tx
        .select()
        .from(usageEvents)
        .where(eq(usageEvents.spoolId, id))
        .orderBy(desc(usageEvents.occurredAt), desc(usageEvents.id))
        .get();
      if (last && last.kind === "manual" && last.note === MARKED_EMPTY_NOTE && last.gramsDelta !== null) {
        patch.remainingG = roundGrams(Math.max(0, spool.remainingG - last.gramsDelta));
        patch.remainingSource = "manual";
        note = spool.status === "empty" ? "Not empty after all" : "Restored as open";
      }
    } else if (spool.status === "archived" && target === "sealed") {
      // A sealed spool is full by definition.
      patch.remainingG = spool.initialNetG;
      patch.remainingSource = "estimate";
      note = "Restored as sealed";
    } else if (target === "empty") {
      note = MARKED_EMPTY_NOTE;
    }

    if (target !== "loaded" && spool.locationId !== null) {
      const loc = tx.select().from(locations).where(eq(locations.id, spool.locationId)).get();
      if (isPrinterSlot(loc)) {
        patch.locationId = null;
        patch.lastSlotLocationId = loc.id;
      }
    }

    if (patch.remainingG !== undefined && patch.remainingG !== spool.remainingG) {
      patch.remainingUpdatedAt = now;
      insertEvent(tx, {
        spoolId: id,
        kind: "manual",
        occurredAt: now,
        gramsDelta: roundGrams(patch.remainingG - spool.remainingG),
        remainingG: patch.remainingG,
        note,
        createdAt: now,
        ...eventAuthorColumns(actorMemberId),
      });
    } else {
      delete patch.remainingG;
      delete patch.remainingSource;
    }
    return tx.update(spools).set(patch).where(eq(spools.id, id)).returning().get()!;
  });
}

export function archiveSpool(db: DbLike, id: number, now: Date = new Date(), actorMemberId: number | null = null): Spool {
  return changeSpoolStatus(db, id, "archived", now, actorMemberId);
}

export function unarchiveSpool(
  db: DbLike,
  id: number,
  to: "sealed" | "open" | "empty" = "open",
  now: Date = new Date(),
  actorMemberId: number | null = null,
): Spool {
  return changeSpoolStatus(db, id, to, now, actorMemberId);
}

/**
 * Moves a spool to a location (or nowhere). Entering an AMS slot / printer holder remembers it as
 * lastSlotLocationId and marks a sealed or open spool loaded; leaving a slot for a shelf marks a
 * loaded spool open. A slot holds one spool: moving into an occupied slot throws a conflict
 * ("Unload S-0020 first"), and ordered, empty or archived spools can't go in one.
 */
export function moveSpool(db: DbLike, id: number, locationId: number | null, now: Date = new Date()): Spool {
  return db.transaction((tx) => {
    const spool = requireSpool(tx, id);
    const target = checkLocation(tx, locationId);
    const plan = planMove(tx, spool, target, now);
    if (!plan.ok) throw new InventoryError(plan.reason === "slot_taken" ? "conflict" : "invalid", plan.message, "locationId");
    return tx.update(spools).set(plan.patch).where(eq(spools.id, id)).returning().get()!;
  });
}

/** Why a spool in a bulk move (or its Undo) stayed where it was. */
export type MoveSkipReason =
  /** Already in the target location (or already without one). */
  | "already_there"
  /** Ordered, empty or archived: can't go in a printer slot. */
  | "not_allowed_in_slot"
  /** The printer slot holds another spool (possibly one moved earlier in the same batch). */
  | "slot_taken"
  /** Undo only: the spool was moved again after the bulk move. */
  | "moved_since"
  /** Undo only: the spool's previous location was archived or removed since. */
  | "location_gone"
  /**
   * Undo only: the previous location is a synced AMS slot and the printer now reports it empty, or
   * reports an RFID spool there that isn't this one (Phase 5 printer sync).
   */
  | "printer_disagrees";

type MovePlan = { ok: true; patch: Partial<Spool> } | { ok: false; reason: MoveSkipReason; message: string };

/**
 * moveSpool's rules for one spool and a checked target, without writing: a printer slot holds one
 * spool and takes only sealed, open or loaded ones; entering a slot remembers it and loads a
 * sealed or open spool; leaving a slot for a shelf marks a loaded spool open. Archived spools
 * keep their status (a shelf move only changes where they are).
 */
function planMove(tx: DbLike, spool: Spool, target: Location | null, now: Date): MovePlan {
  const patch: Partial<Spool> = { locationId: target?.id ?? null };
  const toSlot = isPrinterSlot(target);
  if (toSlot && target.id !== spool.locationId) {
    if (NOT_IN_SLOT.includes(spool.status)) {
      return {
        ok: false,
        reason: "not_allowed_in_slot",
        message: `${spool.code} is ${spool.status}, so it can't go in a printer slot.`,
      };
    }
    const occupant = spoolsInLocation(tx, target.id, spool.id)[0];
    if (occupant) {
      return {
        ok: false,
        reason: "slot_taken",
        message: `${occupant.code} is already in ${target.name}. Unload it first.`,
      };
    }
  }
  if (toSlot) patch.lastSlotLocationId = target.id;
  if (toSlot && (spool.status === "sealed" || spool.status === "open")) {
    Object.assign(patch, transitionPatch(spool.status, "loaded", now, spool));
  } else if (!toSlot && spool.status === "loaded") {
    Object.assign(patch, transitionPatch("loaded", "open", now, spool));
  }
  return { ok: true, patch };
}

export type BulkMoveOutcome =
  | {
      outcome: "moved";
      spoolId: number;
      code: string;
      fromLocationId: number | null;
      toLocationId: number | null;
      fromStatus: SpoolStatus;
      status: SpoolStatus;
    }
  | { outcome: "skipped"; spoolId: number; code: string; reason: MoveSkipReason; message: string };

export interface BulkMoveResult {
  /** The target (null = no location). */
  location: Location | null;
  /** One entry per spool, in the order the ids were given. */
  results: BulkMoveOutcome[];
}

/** Locks spools for a bulk write: every id must exist, else nothing happens. */
function requireSpools(tx: DbLike, ids: readonly number[]): Map<number, Spool> {
  const rows = new Map<number, Spool>();
  for (let i = 0; i < ids.length; i += 500) {
    for (const s of tx.select().from(spools).where(inArray(spools.id, ids.slice(i, i + 500))).all()) rows.set(s.id, s);
  }
  if (rows.size !== ids.length) {
    throw new InventoryError("not_found", "Some of those spools no longer exist. Reload and try again.");
  }
  return rows;
}

/**
 * Moves several spools to one location (or none) in one IMMEDIATE transaction, with moveSpool's
 * rules for each spool in the order given. A spool already there is skipped, and so is one the
 * slot rules refuse (a printer slot takes one spool, so in a batch only the first eligible one
 * goes in). An unknown spool or an archived or missing location throws and moves nothing.
 */
export function moveSpools(
  db: DbLike,
  spoolIds: readonly number[],
  locationId: number | null,
  now: Date = new Date(),
): BulkMoveResult {
  const v = parseInput(bulkMoveSchema, { spoolIds: [...spoolIds], locationId });
  return db.transaction(
    (tx) => {
      const target = checkLocation(tx, v.locationId);
      const rows = requireSpools(tx, v.spoolIds);
      const results: BulkMoveOutcome[] = [];
      for (const id of v.spoolIds) {
        const spool = rows.get(id)!;
        if (spool.locationId === (target?.id ?? null)) {
          results.push({
            outcome: "skipped",
            spoolId: id,
            code: spool.code,
            reason: "already_there",
            message: target ? `${spool.code} is already in ${target.name}.` : `${spool.code} already has no location.`,
          });
          continue;
        }
        const plan = planMove(tx, spool, target, now);
        if (!plan.ok) {
          results.push({ outcome: "skipped", spoolId: id, code: spool.code, reason: plan.reason, message: plan.message });
          continue;
        }
        const moved = tx.update(spools).set(plan.patch).where(eq(spools.id, id)).returning().get()!;
        results.push({
          outcome: "moved",
          spoolId: id,
          code: spool.code,
          fromLocationId: spool.locationId,
          toLocationId: moved.locationId,
          fromStatus: spool.status,
          status: moved.status,
        });
      }
      return { location: target, results };
    },
    { behavior: "immediate" },
  );
}

export interface BulkMoveUndoEntry {
  spoolId: number;
  fromLocationId: number | null;
  toLocationId: number | null;
}

export type BulkUndoOutcome =
  | { outcome: "moved"; spoolId: number; code: string; locationId: number | null; status: SpoolStatus }
  | { outcome: "skipped"; spoolId: number; code: string; reason: MoveSkipReason; message: string };

/**
 * Undo of moveSpools, in one IMMEDIATE transaction: each spool goes back to `fromLocationId`,
 * through moveSpool's rules, but only while it is still at `toLocationId` (else "moved_since").
 * A previous location that was archived or removed since, or a printer slot that now holds
 * another spool, skips that spool; the rest still go back. A spool the move unloaded (loaded ->
 * open) is loaded again when it returns to its slot; one the move loaded comes back open (a seal
 * can't be restored). With printer sync, a synced AMS slot the printer now reports empty or holding
 * another RFID spool keeps the spool where it is ("printer_disagrees"). An unknown spool throws and
 * nothing moves.
 */
export function undoMoveSpools(
  db: DbLike,
  moves: readonly BulkMoveUndoEntry[],
  now: Date = new Date(),
): BulkUndoOutcome[] {
  const v = parseInput(bulkMoveUndoSchema, { moves: moves.map((m) => ({ ...m })) });
  return db.transaction(
    (tx) => {
      const rows = requireSpools(
        tx,
        v.moves.map((m) => m.spoolId),
      );
      const results: BulkUndoOutcome[] = [];
      for (const m of v.moves) {
        const spool = rows.get(m.spoolId)!;
        const skip = (reason: MoveSkipReason, message: string) =>
          results.push({ outcome: "skipped", spoolId: spool.id, code: spool.code, reason, message });
        if (spool.locationId !== m.toLocationId) {
          skip("moved_since", `${spool.code} has been moved since, so it stays where it is.`);
          continue;
        }
        let target: Location | null = null;
        if (m.fromLocationId !== null) {
          target = tx.select().from(locations).where(eq(locations.id, m.fromLocationId)).get() ?? null;
          if (!target || target.archivedAt) {
            skip("location_gone", `${spool.code}'s previous location is gone, so it stays where it is.`);
            continue;
          }
        }
        if (spool.locationId === (target?.id ?? null)) {
          skip("already_there", `${spool.code} is already back.`);
          continue;
        }
        const disagreement = printerSlotDisagreement(tx, spool, target);
        if (disagreement) {
          skip("printer_disagrees", disagreement);
          continue;
        }
        const plan = planMove(tx, spool, target, now);
        if (!plan.ok) {
          skip(plan.reason, plan.message);
          continue;
        }
        const back = tx.update(spools).set(plan.patch).where(eq(spools.id, spool.id)).returning().get()!;
        results.push({ outcome: "moved", spoolId: spool.id, code: spool.code, locationId: back.locationId, status: back.status });
      }
      return results;
    },
    { behavior: "immediate" },
  );
}

/**
 * Undo of a bulk move must not put a spool back into an AMS slot the printer now reports
 * differently (Phase 5): with a Bambu account connected and the slot's printer linked, a slot the
 * printer reports empty, or holding an RFID spool linked to another tag, keeps the spool where it is.
 * No reading (sync off, printer not set up, never reported) means no opinion: the undo goes ahead,
 * exactly as before printer sync. Returns the skip message, or null.
 */
function printerSlotDisagreement(tx: DbLike, spool: Spool, target: Location | null): string | null {
  if (!isPrinterSlot(target)) return null;
  if (!tx.select({ id: printerSyncAccount.id }).from(printerSyncAccount).get()) return null;
  const addr = slotAddress(tx, target.id);
  const serial = addr?.printer.cloudDeviceId;
  if (!addr || !serial) return null;
  const reading = tx
    .select({ occupied: printerSyncTrays.occupied, trayUuid: printerSyncTrays.trayUuid })
    .from(printerSyncTrays)
    .where(and(eq(printerSyncTrays.serial, serial), eq(printerSyncTrays.unitIndex, addr.unitIndex), eq(printerSyncTrays.trayIndex, addr.trayIndex)))
    .get();
  if (!reading || reading.occupied === null) return null;
  if (reading.occupied === false) return `${spool.code} stays where it is: the printer reports ${target.name} empty now.`;
  if (reading.trayUuid && spool.bambuTrayUuid !== reading.trayUuid) {
    return `${spool.code} stays where it is: the printer reports another RFID spool in ${target.name}.`;
  }
  return null;
}

export interface WeighInResult {
  /** The spool's remaining grams after the weigh-in (see `outcome` for a late one). */
  remainingG: number;
  gramsDelta: number;
  warnings: string[];
  emptySpoolG: number;
  event: UsageEvent;
  /** What the scale said: gross minus the empty spool. */
  measuredG: number;
  outcome: FigureOutcome;
}

/**
 * Where a person's own figure (a weigh-in, or remaining set by hand) lands:
 * - "current": it is the newest thing that happened to the spool, so it becomes the remaining.
 * - "with_later_prints": it arrived late (offline queue, Phase 7) and only print bookings came after
 *   it; it becomes the remaining minus the prints that started after it.
 * - "superseded": it arrived late and a newer figure (another weigh-in or edit, an AMS value, a
 *   marked-empty) already set the remaining; it goes into the history only. Newest timestamp wins.
 */
export type FigureOutcome = "current" | "with_later_prints" | "superseded";

interface PlacedFigure {
  outcome: FigureOutcome;
  remainingG: number;
  remainingUpdatedAt: Date;
  /** The spool's remaining just before the figure's time (for the event's delta and the warnings). */
  beforeG: number;
  gramsDelta: number;
}

/**
 * Usage events that set the remaining absolutely: weigh-ins, AMS values and manual changes (set by
 * hand, marked empty). Print bookings (manual events with a print task id) are deltas. Same rule as
 * anchorCondition in printer-sync/usage.ts, except the starting weight: it is only the product's
 * net weight, so a person's figure always replaces it (as in printer-sync/ams-follow.ts), even one
 * dated before the spool was saved.
 */
const absoluteFigure = or(
  inArray(usageEvents.kind, ["weigh_in", "ams_sync"]),
  and(eq(usageEvents.kind, "manual"), isNull(usageEvents.printTaskId)),
);

/**
 * Places a person's figure taken at `at` among the spool's history. A figure that is the newest
 * event becomes the remaining, as always. One that reaches the server after later events (an
 * offline weigh-in at 10:02 synced at 10:30) keeps its own time in the history, and:
 * - a newer absolute figure wins: the remaining stays (newest timestamp wins, as everywhere);
 * - later print bookings stay on top of it, except a print that had already started at `at`: the
 *   booking rule (anchoredSince in printer-sync/usage.ts) skips a print's share when a weigh-in or
 *   edit was set after the print started, because the scale already saw that print. A late figure
 *   gets the same treatment, so a print is never counted twice, whenever the figure arrives.
 */
function placePersonalFigure(tx: DbLike, spool: Spool, at: Date, valueG: number): PlacedFigure {
  const later = tx
    .select({ gramsDelta: usageEvents.gramsDelta, printTaskId: usageEvents.printTaskId })
    .from(usageEvents)
    .where(and(eq(usageEvents.spoolId, spool.id), gt(usageEvents.occurredAt, at), ne(usageEvents.kind, "initial")))
    .orderBy(asc(usageEvents.occurredAt), asc(usageEvents.id))
    .all();
  if (later.length === 0) {
    return {
      outcome: "current",
      remainingG: valueG,
      remainingUpdatedAt: at,
      beforeG: spool.remainingG,
      gramsDelta: roundGrams(valueG - spool.remainingG),
    };
  }
  const before = tx
    .select({ remainingG: usageEvents.remainingG })
    .from(usageEvents)
    .where(and(eq(usageEvents.spoolId, spool.id), lte(usageEvents.occurredAt, at)))
    .orderBy(desc(usageEvents.occurredAt), desc(usageEvents.id))
    .get();
  const beforeG = before?.remainingG ?? spool.remainingG;
  const gramsDelta = roundGrams(valueG - beforeG);
  const keep = spool.remainingUpdatedAt && spool.remainingUpdatedAt.getTime() > at.getTime() ? spool.remainingUpdatedAt : at;
  const newerFigure = tx
    .select({ id: usageEvents.id })
    .from(usageEvents)
    .where(and(eq(usageEvents.spoolId, spool.id), gt(usageEvents.occurredAt, at), absoluteFigure))
    .get();
  if (newerFigure) {
    return { outcome: "superseded", remainingG: spool.remainingG, remainingUpdatedAt: keep, beforeG, gramsDelta };
  }
  let remaining = valueG;
  for (const e of later) {
    if (e.gramsDelta === null) continue;
    if (e.printTaskId) {
      const job = tx
        .select({ startedAt: printerSyncPrintJobs.startedAt })
        .from(printerSyncPrintJobs)
        .where(eq(printerSyncPrintJobs.taskId, e.printTaskId))
        .orderBy(asc(printerSyncPrintJobs.startedAt))
        .get();
      if (job && job.startedAt < at.getTime()) continue;
    }
    remaining += e.gramsDelta;
  }
  return { outcome: "with_later_prints", remainingG: Math.max(0, roundGrams(remaining)), remainingUpdatedAt: keep, beforeG, gramsDelta };
}

/**
 * Records a scale reading: remaining = gross - empty spool weight. The empty weight comes from the
 * input, else the product, else the brand default; with none, throws InventoryError("invalid",
 * field "emptySpoolG") so the form can ask for it. `saveEmptySpoolWeightTo` stores the typed
 * empty weight on the product or brand for next time. The event is attributed to `actorMemberId`
 * (null = the owner).
 */
export function recordWeighIn(
  db: DbLike,
  input: WeighInInput,
  now: Date = new Date(),
  actorMemberId: number | null = null,
): WeighInResult {
  const v = parseInput(weighInSchema, input);
  return db.transaction((tx) => {
    const spool = requireSpool(tx, v.spoolId);
    if (spool.status === "archived") {
      throw new InventoryError("invalid", "This spool is archived. Restore it before weighing.", "spoolId");
    }
    const product = tx.select().from(products).where(eq(products.id, spool.productId)).get()!;
    const brand = tx.select().from(brands).where(eq(brands.id, product.brandId)).get()!;
    const emptySpoolG = v.emptySpoolG ?? resolveEmptySpoolWeight(product, brand);
    if (emptySpoolG === null || emptySpoolG === undefined) {
      throw new InventoryError(
        "invalid",
        "Enter the empty spool weight. Weigh an empty spool of this brand once and it's remembered.",
        "emptySpoolG",
      );
    }
    if (v.saveEmptySpoolWeightTo && v.emptySpoolG !== null && v.emptySpoolG !== undefined) {
      if (v.saveEmptySpoolWeightTo === "product") {
        tx.update(products)
          .set({
            emptySpoolWeightG: v.emptySpoolG,
            ...(product.dataSource !== "manual" ? { locallyEditedAt: now } : {}),
          })
          .where(eq(products.id, product.id))
          .run();
      } else {
        tx.update(brands).set({ defaultEmptySpoolWeightG: v.emptySpoolG }).where(eq(brands.id, brand.id)).run();
      }
    }
    const measuredG = remainingFromGross(v.grossG, emptySpoolG);
    const occurredAt = v.occurredAt ?? now;
    const placed = placePersonalFigure(tx, spool, occurredAt, measuredG);
    const warnings = weighInWarnings({
      grossG: v.grossG,
      emptySpoolG,
      initialNetG: spool.initialNetG,
      previousRemainingG: placed.beforeG,
    });
    const event = insertEvent(tx, {
      spoolId: spool.id,
      kind: "weigh_in",
      occurredAt,
      grossG: v.grossG,
      gramsDelta: placed.gramsDelta,
      remainingG: measuredG,
      note: v.note ?? null,
      createdAt: now,
      createdByMemberId: actorMemberId,
    });
    if (placed.outcome !== "superseded") {
      tx.update(spools)
        .set({ remainingG: placed.remainingG, remainingSource: "weigh_in", remainingUpdatedAt: placed.remainingUpdatedAt })
        .where(eq(spools.id, spool.id))
        .run();
    }
    return {
      remainingG: placed.remainingG,
      gramsDelta: placed.gramsDelta,
      warnings,
      emptySpoolG,
      event,
      measuredG,
      outcome: placed.outcome,
    };
  });
}

/** Sets remaining grams by hand (e.g. "about 200 g left"). Writes a "manual" usage event by `actorMemberId`. */
export function setRemainingManually(
  db: DbLike,
  input: ManualRemainingInput,
  now: Date = new Date(),
  actorMemberId: number | null = null,
): { remainingG: number; gramsDelta: number; event: UsageEvent; outcome: FigureOutcome } {
  const v = parseInput(manualRemainingSchema, input);
  return db.transaction((tx) => {
    const spool = requireSpool(tx, v.spoolId);
    const valueG = roundGrams(v.remainingG);
    const occurredAt = v.occurredAt ?? now;
    const placed = placePersonalFigure(tx, spool, occurredAt, valueG);
    const event = insertEvent(tx, {
      spoolId: spool.id,
      kind: "manual",
      occurredAt,
      gramsDelta: placed.gramsDelta,
      remainingG: valueG,
      note: v.note ?? null,
      createdAt: now,
      createdByMemberId: actorMemberId,
    });
    if (placed.outcome !== "superseded") {
      tx.update(spools)
        .set({ remainingG: placed.remainingG, remainingSource: "manual", remainingUpdatedAt: placed.remainingUpdatedAt })
        .where(eq(spools.id, spool.id))
        .run();
    }
    return { remainingG: placed.remainingG, gramsDelta: placed.gramsDelta, event, outcome: placed.outcome };
  });
}

/**
 * "Mark dried today": sets the dried date and records an instant session in the drying log
 * (src/lib/drying/record.ts), attributed to `actorMemberId`, so the quick tap and full drying
 * sessions share one history.
 */
export function markDried(db: DbLike, id: number, at: Date = new Date(), actorMemberId: number | null = null): Spool {
  return db.transaction((tx) => {
    requireSpool(tx, id);
    const spool = tx.update(spools).set({ driedAt: at }).where(eq(spools.id, id)).returning().get()!;
    recordQuickDried(tx, id, at.getTime(), actorMemberId);
    return spool;
  });
}

export interface BuyAgainDefaults {
  productId: number;
  quantity: number;
  status: "ordered" | "sealed";
  pricePaidCents: number | null;
  vendor: string | null;
  locationId: number | null;
}

/**
 * Prefill for "Buy again" (/inventory/new?again=S-0042): same product, the last price paid for it,
 * the vendor of this spool's purchase (else the sticky vendor), and the sticky location (else this
 * spool's location if it's a shelf, never an AMS slot).
 */
export function buyAgainDefaults(db: DbLike, spoolIdOrCode: number | string): BuyAgainDefaults | null {
  const spool = typeof spoolIdOrCode === "number" ? getSpool(db, spoolIdOrCode) : getSpoolByCode(db, spoolIdOrCode);
  if (!spool) return null;
  const sticky = getStickyDefaults(db);
  const purchase =
    spool.purchaseId !== null
      ? db.select({ vendor: purchases.vendor }).from(purchases).where(eq(purchases.id, spool.purchaseId)).get()
      : undefined;
  let locationId: number | null = null;
  if (sticky.locationId) {
    const loc = db.select().from(locations).where(eq(locations.id, sticky.locationId)).get();
    if (loc && !loc.archivedAt) locationId = loc.id;
  }
  if (locationId === null && spool.locationId !== null) {
    const loc = db.select().from(locations).where(eq(locations.id, spool.locationId)).get();
    if (loc && !loc.archivedAt && loc.amsUnitId === null) locationId = loc.id;
  }
  return {
    productId: spool.productId,
    quantity: 1,
    status: "ordered",
    pricePaidCents: lastPricePaidCents(db, spool.productId) ?? spool.pricePaidCents,
    vendor: purchase?.vendor ?? sticky.vendor ?? null,
    locationId,
  };
}

/** Non-archived spools other than `exceptId` in a location (for "slot already taken" warnings). */
export function spoolsInLocation(db: DbLike, locationId: number, exceptId?: number): SpoolListItem[] {
  const conds = [eq(spools.locationId, locationId), ne(spools.status, "archived")];
  if (exceptId) conds.push(ne(spools.id, exceptId));
  return selectSpoolItems(db, and(...conds));
}

// ---------------------------------------------------------------------------
// Printer sync (Phase 5): per-print estimates and accepted AMS readings
// ---------------------------------------------------------------------------

export interface PrintUsageInput {
  spoolId: number;
  /** Grams the print used from this spool (> 0; slicer estimate, possibly scaled by progress). */
  grams: number;
  /** Bambu task id of the print (usage_events.print_task_id). */
  printTaskId: string | null;
  note: string;
  occurredAt: Date;
}

/**
 * Books a print's estimated grams against a spool: remaining drops by `grams` (never below 0) and
 * becomes an "estimate". Written as a "manual" usage event carrying the print's task id (the
 * usage_events kind list can't grow without a table rebuild; print_task_id marks these events).
 * `author` is "printer" for the automatic booking, the person for a booking from a print review.
 */
export function recordPrintUsage(
  db: DbLike,
  input: PrintUsageInput,
  now: Date = new Date(),
  author: EventAuthor = "printer",
): { event: UsageEvent; remainingG: number } {
  if (!Number.isFinite(input.grams) || input.grams < 0) throw new InventoryError("invalid", "Print grams must be 0 or more.");
  return db.transaction((tx) => {
    const spool = requireSpool(tx, input.spoolId);
    const remainingG = Math.max(0, roundGrams(spool.remainingG - input.grams));
    const event = insertEvent(tx, {
      spoolId: spool.id,
      kind: "manual",
      occurredAt: input.occurredAt,
      gramsDelta: roundGrams(remainingG - spool.remainingG),
      remainingG,
      note: input.note.slice(0, 500),
      printTaskId: input.printTaskId,
      createdAt: now,
      ...eventAuthorColumns(author),
    });
    tx.update(spools)
      .set({ remainingG, remainingSource: "estimate", remainingUpdatedAt: input.occurredAt })
      .where(eq(spools.id, spool.id))
      .run();
    return { event, remainingG };
  });
}

/**
 * The AMS reading of an RFID spool becomes its remaining grams: an "ams_sync" usage event with the
 * tray's percent, remaining set to the AMS grams, source "ams". Written when a person taps "Use AMS
 * value" (`author` = their member id, null = the owner) and by printer sync on its own (`author`
 * "printer": the reading when an RFID tag is first linked, and following the AMS of a spool whose
 * newest figure isn't a person's weigh-in or edit; see printer-sync/usage.ts).
 */
export function recordAcceptedAmsReading(
  db: DbLike,
  input: { spoolId: number; remainingG: number; amsPercent: number; note?: string | null },
  now: Date = new Date(),
  author: EventAuthor = null,
): { event: UsageEvent; remainingG: number } {
  const pct = Math.round(input.amsPercent);
  if (!Number.isFinite(input.remainingG) || input.remainingG < 0 || !(pct >= 0 && pct <= 100)) {
    throw new InventoryError("invalid", "The AMS reading is out of range.");
  }
  return db.transaction((tx) => {
    const spool = requireSpool(tx, input.spoolId);
    if (spool.status === "archived") throw new InventoryError("invalid", "This spool is archived. Restore it first.");
    const remainingG = roundGrams(input.remainingG);
    const event = insertEvent(tx, {
      spoolId: spool.id,
      kind: "ams_sync",
      occurredAt: now,
      gramsDelta: roundGrams(remainingG - spool.remainingG),
      remainingG,
      amsPercent: pct,
      note: input.note ?? null,
      createdAt: now,
      ...eventAuthorColumns(author),
    });
    tx.update(spools).set({ remainingG, remainingSource: "ams", remainingUpdatedAt: now }).where(eq(spools.id, spool.id)).run();
    return { event, remainingG };
  });
}

/**
 * A spool printer sync just created from an RFID claim starts at what the AMS reads instead of the
 * product's full net weight: its "initial" event (still its only event) and its remaining become the
 * AMS grams, source "ams", with a note saying so. No-op when the spool already has other events.
 */
export function setInitialRemainingFromAms(
  db: DbLike,
  input: { spoolId: number; remainingG: number; amsPercent: number; note: string },
  now: Date = new Date(),
): Spool {
  if (!Number.isFinite(input.remainingG) || input.remainingG < 0) throw new InventoryError("invalid", "The AMS reading is out of range.");
  return db.transaction((tx) => {
    const spool = requireSpool(tx, input.spoolId);
    const events = tx.select().from(usageEvents).where(eq(usageEvents.spoolId, spool.id)).all();
    if (events.length !== 1 || events[0].kind !== "initial") return spool;
    const remainingG = roundGrams(input.remainingG);
    const pct = Math.max(0, Math.min(100, Math.round(input.amsPercent)));
    tx.update(usageEvents)
      .set({ remainingG, amsPercent: pct, note: input.note.slice(0, 500) })
      .where(eq(usageEvents.id, events[0].id))
      .run();
    return tx.update(spools).set({ remainingG, remainingSource: "ams", remainingUpdatedAt: now }).where(eq(spools.id, spool.id)).returning().get()!;
  });
}
