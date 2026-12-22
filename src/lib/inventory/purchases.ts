// Purchases (orders / receipts) and receiving against an order.
import "server-only";
import { and, asc, count, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { purchases, spools, type Purchase } from "@/db/schema/inventory";
import { definedOnly, parseInput, type DbLike } from "./db";
import { InventoryError, isUniqueViolation } from "./errors";
import { selectSpoolItems, type SpoolListItem } from "./queries";
import { purchaseInputSchema, purchaseUpdateSchema, type PurchaseInput, type PurchaseUpdateInput } from "./schemas";
import { getSettings } from "./settings";
import { transitionPatch } from "./status";

type MoneyFields = Pick<Purchase, "subtotalCents" | "shippingCents" | "taxCents" | "discountCents" | "totalCents">;

/**
 * The order total: the stored total when set; else subtotal + shipping + tax - discount; else the
 * sum of the spool prices standing in for the subtotal (plus shipping and tax, minus discount).
 * Null when nothing is known. Never negative.
 */
export function computeTotalCents(p: MoneyFields, spoolPricesSumCents: number | null = null): number | null {
  if (p.totalCents !== null && p.totalCents !== undefined) return p.totalCents;
  const extras = (p.shippingCents ?? 0) + (p.taxCents ?? 0) - (p.discountCents ?? 0);
  if (p.subtotalCents !== null && p.subtotalCents !== undefined) return Math.max(0, p.subtotalCents + extras);
  if (spoolPricesSumCents !== null) return Math.max(0, spoolPricesSumCents + extras);
  return null;
}

export interface PurchaseListItem extends Purchase {
  spoolCount: number;
  /** Sum of the linked spools' prices, null when none is priced. */
  spoolsTotalCents: number | null;
  computedTotalCents: number | null;
}

function spoolTotals(db: DbLike, purchaseIds?: number[]): Map<number, { n: number; sum: number | null }> {
  const rows = db
    .select({
      purchaseId: spools.purchaseId,
      n: count(),
      sum: sql<number | null>`sum(${spools.pricePaidCents})`,
    })
    .from(spools)
    .where(purchaseIds ? inArray(spools.purchaseId, purchaseIds) : sql`${spools.purchaseId} is not null`)
    .groupBy(spools.purchaseId)
    .all();
  return new Map(rows.map((r) => [r.purchaseId!, { n: r.n, sum: r.sum === null ? null : Number(r.sum) }]));
}

/** Purchases newest first (by order date, then received date, then creation). */
export function listPurchases(db: DbLike): PurchaseListItem[] {
  const rows = db
    .select()
    .from(purchases)
    .orderBy(
      desc(sql`coalesce(${purchases.orderedAt}, ${purchases.receivedAt}, ${purchases.createdAt})`),
      desc(purchases.id),
    )
    .all();
  const totals = spoolTotals(db);
  return rows.map((p) => {
    const t = totals.get(p.id);
    const sum = t?.sum ?? null;
    return { ...p, spoolCount: t?.n ?? 0, spoolsTotalCents: sum, computedTotalCents: computeTotalCents(p, sum) };
  });
}

/** Every spool that is on a purchase, grouped by purchase and in code order: one query for the list screen. */
export function listPurchaseSpools(db: DbLike): Map<number, SpoolListItem[]> {
  const byPurchase = new Map<number, SpoolListItem[]>();
  for (const s of selectSpoolItems(db, isNotNull(spools.purchaseId)).sort((a, b) => a.seq - b.seq)) {
    const list = byPurchase.get(s.purchaseId!);
    if (list) list.push(s);
    else byPurchase.set(s.purchaseId!, [s]);
  }
  return byPurchase;
}

export interface PurchaseTotals {
  subtotalCents: number | null;
  shippingCents: number;
  taxCents: number;
  discountCents: number;
  /** As entered (null when not entered). */
  storedTotalCents: number | null;
  spoolsTotalCents: number | null;
  totalCents: number | null;
  /** Where totalCents came from. */
  totalSource: "entered" | "subtotal" | "spools" | null;
}

export interface PurchaseDetail {
  purchase: Purchase;
  spools: SpoolListItem[];
  totals: PurchaseTotals;
  /** Spools still in "ordered" (receivePurchase moves them to sealed). */
  orderedCount: number;
}

export function getPurchase(db: DbLike, id: number): Purchase | null {
  return db.select().from(purchases).where(eq(purchases.id, id)).get() ?? null;
}

export function getPurchaseDetail(db: DbLike, id: number): PurchaseDetail | null {
  const purchase = getPurchase(db, id);
  if (!purchase) return null;
  const items = selectSpoolItems(db, eq(spools.purchaseId, id)).sort((a, b) => a.seq - b.seq);
  const priced = items.filter((s) => s.pricePaidCents !== null);
  const spoolsTotalCents = priced.length ? priced.reduce((sum, s) => sum + s.pricePaidCents!, 0) : null;
  const totalCents = computeTotalCents(purchase, spoolsTotalCents);
  return {
    purchase,
    spools: items,
    orderedCount: items.filter((s) => s.status === "ordered").length,
    totals: {
      subtotalCents: purchase.subtotalCents,
      shippingCents: purchase.shippingCents,
      taxCents: purchase.taxCents,
      discountCents: purchase.discountCents,
      storedTotalCents: purchase.totalCents,
      spoolsTotalCents,
      totalCents,
      totalSource:
        purchase.totalCents !== null
          ? "entered"
          : purchase.subtotalCents !== null
            ? "subtotal"
            : spoolsTotalCents !== null
              ? "spools"
              : null,
    },
  };
}

function requirePurchase(db: DbLike, id: number): Purchase {
  const p = getPurchase(db, id);
  if (!p) throw new InventoryError("not_found", "That purchase doesn't exist.");
  return p;
}

function duplicateOrder(): InventoryError {
  return new InventoryError("conflict", "There's already a purchase with that order number from this vendor.", "orderNumber");
}

/** Creates a purchase; `actorMemberId` (null = the owner) is stored as who added it. */
export function createPurchase(db: DbLike, input: PurchaseInput, actorMemberId: number | null = null): Purchase {
  const v = parseInput(purchaseInputSchema, input);
  try {
    return db.transaction((tx) => {
      const purchase = tx
        .insert(purchases)
        .values({
          vendor: v.vendor,
          orderNumber: v.orderNumber ?? null,
          orderedAt: v.orderedAt ?? null,
          receivedAt: v.receivedAt ?? null,
          subtotalCents: v.subtotalCents ?? null,
          shippingCents: v.shippingCents ?? 0,
          taxCents: v.taxCents ?? 0,
          discountCents: v.discountCents ?? 0,
          totalCents: v.totalCents ?? null,
          currency: v.currency ?? getSettings(tx).currency,
          notes: v.notes ?? null,
          createdByMemberId: actorMemberId,
        })
        .returning()
        .get();
      if (v.spoolIds?.length) attachSpools(tx, purchase.id, v.spoolIds);
      return purchase;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw duplicateOrder();
    throw e;
  }
}

export function updatePurchase(db: DbLike, id: number, input: PurchaseUpdateInput): Purchase {
  const current = requirePurchase(db, id);
  const v = parseInput(purchaseUpdateSchema, input);
  const patch = definedOnly({
    vendor: v.vendor,
    orderNumber: v.orderNumber,
    orderedAt: v.orderedAt,
    receivedAt: v.receivedAt,
    subtotalCents: v.subtotalCents,
    shippingCents: v.shippingCents === null ? 0 : v.shippingCents,
    taxCents: v.taxCents === null ? 0 : v.taxCents,
    discountCents: v.discountCents === null ? 0 : v.discountCents,
    totalCents: v.totalCents,
    currency: v.currency,
    notes: v.notes,
  });
  if (Object.keys(patch).length === 0) return current;
  try {
    return db.update(purchases).set(patch).where(eq(purchases.id, id)).returning().get()!;
  } catch (e) {
    if (isUniqueViolation(e)) throw duplicateOrder();
    throw e;
  }
}

/** Links spools to a purchase (moving them off any other purchase). Returns how many were linked. */
export function attachSpools(db: DbLike, purchaseId: number, spoolIds: number[]): number {
  const ids = [...new Set(spoolIds)];
  if (ids.length === 0) return 0;
  return db.transaction((tx) => {
    requirePurchase(tx, purchaseId);
    const found = tx.select({ id: spools.id }).from(spools).where(inArray(spools.id, ids)).all();
    if (found.length !== ids.length) throw new InventoryError("invalid", "Some of those spools don't exist.", "spoolIds");
    tx.update(spools).set({ purchaseId }).where(inArray(spools.id, ids)).run();
    return ids.length;
  });
}

export function detachSpool(db: DbLike, spoolId: number): void {
  db.update(spools).set({ purchaseId: null }).where(eq(spools.id, spoolId)).run();
}

/**
 * Receives an order: sets the purchase's receivedAt (if unset) and moves its "ordered" spools to
 * "sealed" with receivedAt stamped. Returns the number of spools received.
 */
export function receivePurchase(db: DbLike, purchaseId: number, at: Date = new Date()): number {
  return db.transaction((tx) => {
    const purchase = requirePurchase(tx, purchaseId);
    if (!purchase.receivedAt) tx.update(purchases).set({ receivedAt: at }).where(eq(purchases.id, purchaseId)).run();
    const ordered = tx
      .select()
      .from(spools)
      .where(and(eq(spools.purchaseId, purchaseId), eq(spools.status, "ordered")))
      .orderBy(asc(spools.seq))
      .all();
    for (const s of ordered) {
      tx.update(spools).set(transitionPatch("ordered", "sealed", at, s)).where(eq(spools.id, s.id)).run();
    }
    return ordered.length;
  });
}

/** True delete for a purchase with no spools; otherwise refused (spend history depends on it). */
export function deletePurchaseIfEmpty(db: DbLike, id: number): void {
  requirePurchase(db, id);
  const n = db.select({ n: count() }).from(spools).where(eq(spools.purchaseId, id)).get()?.n ?? 0;
  if (n > 0) {
    throw new InventoryError("restricted", `This purchase has ${n} spool${n === 1 ? "" : "s"}. Remove them from it first.`);
  }
  db.delete(purchases).where(eq(purchases.id, id)).run();
}
