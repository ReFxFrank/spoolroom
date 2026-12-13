/**
 * Reorder (server-only, synchronous, db first). Reads what a reorder screen needs (the products of
 * a past purchase, of the shopping list or of a few staples, with stock) and records the "I placed
 * the order" step. Links are built by the pure `links.ts`.
 *
 * Recording reuses the order-import save (`saveOrderImport`): one purchase plus `ordered` spools
 * per kept line, attributed to the member who tapped it. Ordered spools don't count as sealed
 * stock, so an automatic shopping item stays open until the box is received (the stock rule closes
 * it, exactly as for an imported order); what changes is that matching open items are TICKED
 * ("in the cart / ordered"), so the list and the badge stop asking for them. Receiving later
 * closes manual items (`clearReceivedItems`). Without this step nothing is recorded.
 */
import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { brands, products, purchases, reorderRules, spools } from "@/db/schema/inventory";
import { shoppingItems } from "@/db/schema/shopping";
import type { DbLike } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import { pickerSwatchHex, productLabel } from "@/lib/inventory/product-search";
import { getSettings } from "@/lib/inventory/settings";
import { saveOrderImport, type OrderImportSaveResult } from "@/lib/order-import/save";
import { autoQuantity } from "@/lib/shopping/logic";
import { safeExternalHref } from "@/lib/safe-url";
import { MAX_REORDER_QUANTITY, clampQuantity } from "./links";
import type { ReorderLineView, ReorderScreen } from "./types";

export type ReorderSource =
  | { kind: "purchase"; purchaseId: number }
  | { kind: "shopping" }
  | { kind: "products"; productIds: number[] };

interface Want {
  productId: number;
  quantity: number;
  /** Price each from the source order, else the product's default. */
  unitPriceCents: number | null;
  shoppingItemId: number | null;
}

function stockOf(db: DbLike, ids: number[]) {
  const out = new Map<number, { sealed: number; inUse: number; onOrder: number; staple: boolean; minSealed: number | null }>();
  if (ids.length === 0) return out;
  const rows = db
    .select({ productId: spools.productId, status: spools.status, n: sql<number>`count(*)` })
    .from(spools)
    .where(inArray(spools.productId, ids))
    .groupBy(spools.productId, spools.status)
    .all();
  for (const id of ids) out.set(id, { sealed: 0, inUse: 0, onOrder: 0, staple: false, minSealed: null });
  for (const r of rows) {
    const s = out.get(r.productId)!;
    const n = Number(r.n);
    if (r.status === "sealed") s.sealed += n;
    else if (r.status === "open" || r.status === "loaded") s.inUse += n;
    else if (r.status === "ordered") s.onOrder += n;
  }
  for (const r of db.select().from(reorderRules).where(inArray(reorderRules.productId, ids)).all()) {
    const s = out.get(r.productId);
    if (s && r.staple) {
      s.staple = true;
      s.minSealed = r.minSealed;
    }
  }
  return out;
}

/** The lines of a reorder screen for `source`, or null when the source doesn't exist. */
export function loadReorderScreen(db: DbLike, source: ReorderSource): ReorderScreen | null {
  const settings = getSettings(db);
  let title = "Reorder";
  let intro = "";
  let vendor = "";
  let currency = settings.currency;
  let sourceNote = "";
  const wants: Want[] = [];

  if (source.kind === "purchase") {
    const purchase = db.select().from(purchases).where(eq(purchases.id, source.purchaseId)).get();
    if (!purchase) return null;
    title = `Reorder ${purchase.vendor}${purchase.orderNumber ? ` ${purchase.orderNumber}` : ""}`;
    intro = "What this order had, ready to buy again. Change the amounts; 0 leaves a line out.";
    vendor = purchase.vendor;
    currency = purchase.currency;
    sourceNote = `Reordered from ${purchase.vendor}${purchase.orderNumber ? ` order ${purchase.orderNumber}` : ""}.`;
    const rows = db
      .select({ productId: spools.productId, n: sql<number>`count(*)`, price: sql<number | null>`min(${spools.pricePaidCents})` })
      .from(spools)
      .where(eq(spools.purchaseId, purchase.id))
      .groupBy(spools.productId)
      .orderBy(sql`min(${spools.id})`)
      .all();
    for (const r of rows) wants.push({ productId: r.productId, quantity: Number(r.n), unitPriceCents: r.price ?? null, shoppingItemId: null });
  } else if (source.kind === "shopping") {
    title = "Reorder from the shopping list";
    intro = "Everything still to buy that is a filament product. Change the amounts; 0 leaves a line out.";
    sourceNote = "Reordered from the shopping list.";
    const items = db
      .select()
      .from(shoppingItems)
      .where(and(isNull(shoppingItems.doneAt), isNull(shoppingItems.dismissedAt), isNull(shoppingItems.checkedAt)))
      .all()
      .filter((i) => i.productId !== null)
      .sort((a, b) => a.createdAt - b.createdAt || a.id - b.id);
    const seen = new Set<number>();
    for (const i of items) {
      if (seen.has(i.productId!)) continue; // one line per product (the first item's quantity)
      seen.add(i.productId!);
      wants.push({ productId: i.productId!, quantity: i.quantity, unitPriceCents: null, shoppingItemId: i.id });
    }
  } else {
    title = source.productIds.length === 1 ? "Reorder" : "Reorder these";
    intro = "Buy these again. Change the amounts; 0 leaves a line out.";
    sourceNote = "Reordered.";
    for (const id of [...new Set(source.productIds)]) wants.push({ productId: id, quantity: 0, unitPriceCents: null, shoppingItemId: null });
  }

  const ids = wants.map((w) => w.productId);
  const prows = ids.length
    ? db
        .select({ product: products, brandName: brands.name })
        .from(products)
        .innerJoin(brands, eq(products.brandId, brands.id))
        .where(inArray(products.id, ids))
        .all()
    : [];
  const byId = new Map(prows.map((r) => [r.product.id, r]));
  const stock = stockOf(db, ids);

  const lines: ReorderLineView[] = [];
  for (const w of wants) {
    const r = byId.get(w.productId);
    if (!r) continue;
    const p = r.product;
    const st = stock.get(p.id)!;
    let quantity = w.quantity;
    if (quantity <= 0) quantity = st.staple && st.minSealed !== null ? autoQuantity(st.minSealed, st.sealed) : 1;
    lines.push({
      key: `p${p.id}`,
      productId: p.id,
      shoppingItemId: w.shoppingItemId,
      label: productLabel({ brandName: r.brandName, line: p.line, material: p.material, colorName: p.colorName }),
      brandName: r.brandName,
      colorName: p.colorName,
      swatchHex: pickerSwatchHex(p),
      quantity: Math.min(MAX_REORDER_QUANTITY, clampQuantity(quantity) || 1),
      storeUrl: safeExternalHref(p.storeUrl),
      unitPriceCents: w.unitPriceCents ?? p.defaultPriceCents ?? null,
      sealed: st.sealed,
      inUse: st.inUse,
      onOrder: st.onOrder,
      stapleMin: st.minSealed,
      archived: p.archivedAt !== null,
    });
  }
  return { title, intro, vendor, currency, sourceNote, lines };
}

export interface PlaceReorderInput {
  vendor: string;
  orderNumber?: string | null;
  /** Optional order total in cents (as paid, shipping and tax included). */
  totalCents?: number | null;
  currency?: string | null;
  note?: string | null;
  confirmDuplicate?: boolean;
  lines: { productId: number; quantity: number; unitPriceCents?: number | null }[];
}

export interface PlaceReorderResult extends OrderImportSaveResult {
  /** Open shopping items ticked off because their product was ordered. */
  tickedItems: number;
}

/** Ticks the open, unticked shopping items of these products ("ordered"). */
export function tickOrderedItems(db: DbLike, productIds: readonly number[], memberId: number | null, now = Date.now()): number {
  const ids = [...new Set(productIds)];
  if (ids.length === 0) return 0;
  return db
    .update(shoppingItems)
    .set({ checkedAt: now, checkedByMemberId: memberId, updatedAt: now })
    .where(
      and(isNull(shoppingItems.doneAt), isNull(shoppingItems.dismissedAt), isNull(shoppingItems.checkedAt), inArray(shoppingItems.productId, ids)),
    )
    .run().changes;
}

/**
 * "I placed the order": one purchase with `ordered` spools for the kept lines (quantity 0 lines are
 * dropped here too), then the matching shopping items are ticked. Throws InventoryError like the
 * order import does (a duplicate order number is a "conflict" on `orderNumber` until confirmed).
 */
export function placeReorder(db: DbLike, input: PlaceReorderInput, now: Date = new Date(), actorMemberId: number | null = null): PlaceReorderResult {
  const kept = input.lines.filter((l) => clampQuantity(l.quantity) > 0);
  if (kept.length === 0) throw new InventoryError("invalid", "Every line is at 0. Keep at least one.", "lines");
  const result = saveOrderImport(
    db,
    {
      vendor: input.vendor,
      orderNumber: input.orderNumber ?? null,
      orderedAt: now,
      currency: input.currency ?? undefined,
      totalCents: input.totalCents ?? null,
      notes: input.note ?? "Reordered in SPOOLROOM.",
      confirmDuplicate: input.confirmDuplicate,
      lines: kept.map((l) => ({ productId: l.productId, quantity: clampQuantity(l.quantity), unitPriceCents: l.unitPriceCents ?? null })),
    },
    now,
    actorMemberId,
  );
  const tickedItems = tickOrderedItems(db, kept.map((l) => l.productId), actorMemberId, now.getTime());
  return { ...result, tickedItems };
}
