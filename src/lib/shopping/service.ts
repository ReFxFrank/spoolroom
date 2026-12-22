/**
 * Shopping list (Phase 6, server-only). Synchronous services that take the db first and throw
 * InventoryError for anything the person should read, like the inventory services.
 *
 * Automatic items are written only by syncAutoItems(), which the alert evaluator calls with the
 * current needs (src/lib/alerts/evaluate.ts); everything else here is what people do on /shopping.
 * Members can do all of it (no owner gate).
 */
import "server-only";
import { and, eq, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import { brands, products } from "@/db/schema/inventory";
import { SHOPPING_LIMITS, shoppingItems, type ShoppingItem, type ShoppingItemSource } from "@/db/schema/shopping";
import { parseInput, type DbLike } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import { pickerSwatchHex, productLabel } from "@/lib/inventory/product-search";
import { isHttpUrl, safeExternalHref } from "@/lib/safe-url";
import { productPictures } from "@/lib/pictures/service";
import type { ShoppingListItem, ShoppingSuggestion } from "./logic";
import { stockSpools } from "./stock";

// ---------------------------------------------------------------------------
// Automatic items
// ---------------------------------------------------------------------------

/** Something below its minimum right now (from the reorder rules / accessory stock rules). */
export interface AutoNeed {
  subjectKey: string;
  source: Exclude<ShoppingItemSource, "manual">;
  productId: number | null;
  accessorySpecKey: string | null;
  title: string;
  quantity: number;
  /** "0 sealed · keep 1", shown under the item. */
  detail: string;
  /** Any-brand staples: what to buy and what else fits (shown under the item, not stored). */
  suggestion?: ShoppingSuggestion;
}

export interface AutoSyncResult {
  /** Subject keys that got a new item. */
  added: string[];
  /** Subject keys whose item was closed as restocked. */
  restocked: string[];
}

/**
 * Makes the open automatic items match `needs`: a new item for each new need, the suggested quantity
 * kept current (unless someone changed it), and items whose subject is no longer low closed as
 * "restocked". Idempotent; cheap (one select plus the changes).
 */
export function syncAutoItems(db: DbLike, needs: readonly AutoNeed[], now: number): AutoSyncResult {
  const open = db
    .select()
    .from(shoppingItems)
    .where(and(isNull(shoppingItems.doneAt), ne(shoppingItems.source, "manual")))
    .all();
  const bySubject = new Map(open.map((r) => [r.subjectKey!, r]));
  const wanted = new Set(needs.map((n) => n.subjectKey));
  const result: AutoSyncResult = { added: [], restocked: [] };

  for (const need of needs) {
    const row = bySubject.get(need.subjectKey);
    if (!row) {
      db.insert(shoppingItems)
        .values({
          source: need.source,
          subjectKey: need.subjectKey,
          productId: need.productId,
          accessorySpecKey: need.accessorySpecKey,
          title: need.title.slice(0, SHOPPING_LIMITS.title),
          quantity: need.quantity,
          createdAt: now,
          updatedAt: now,
        })
        .run();
      result.added.push(need.subjectKey);
    } else {
      const set: Partial<typeof shoppingItems.$inferInsert> = {};
      if (!row.quantitySetByUser && row.quantity !== need.quantity) set.quantity = need.quantity;
      // An any-brand staple follows the product bought most recently (its store link and swatch).
      if (row.productId !== need.productId) set.productId = need.productId;
      if (Object.keys(set).length > 0) db.update(shoppingItems).set({ ...set, updatedAt: now }).where(eq(shoppingItems.id, row.id)).run();
    }
  }
  for (const row of open) {
    if (wanted.has(row.subjectKey!)) continue;
    db.update(shoppingItems).set({ doneAt: now, doneReason: "restocked", updatedAt: now }).where(eq(shoppingItems.id, row.id)).run();
    result.restocked.push(row.subjectKey!);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/**
 * Open items (not done, not removed), unticked first, then oldest first. `details` = "0 sealed ·
 * keep 1" per subject; `suggestions` = what an any-brand staple suggests (subject "group:<id>").
 */
export function listShopping(
  db: DbLike,
  details?: ReadonlyMap<string, string>,
  suggestions?: ReadonlyMap<string, ShoppingSuggestion>,
): ShoppingListItem[] {
  const rows = db
    .select({ item: shoppingItems, product: products, brandName: brands.name })
    .from(shoppingItems)
    .leftJoin(products, eq(shoppingItems.productId, products.id))
    .leftJoin(brands, eq(products.brandId, brands.id))
    .where(and(isNull(shoppingItems.doneAt), isNull(shoppingItems.dismissedAt)))
    .all();
  // One query for every product item's picture, two for the stock.
  const productIds = rows.flatMap(({ product }) => (product ? [product.id] : []));
  const pictures = productPictures(db, productIds);
  const stock = stockSpools(db, productIds);
  return rows
    .map(({ item, product, brandName }): ShoppingListItem => {
      const spool = product ? stock.get(product.id) : undefined;
      const label = product ? { brandName: brandName ?? "", line: product.line, material: product.material } : null;
      const own = safeExternalHref(item.storeUrl);
      return {
        id: item.id,
        source: item.source,
        title: item.title,
        quantity: item.quantity,
        storeUrl: own ?? (product ? safeExternalHref(product.storeUrl) : null),
        note: item.note,
        checked: item.checkedAt !== null,
        productId: item.productId,
        swatch: product ? { colorName: product.colorName, hex: pickerSwatchHex(product) } : null,
        product: product && label ? { label: productLabel({ ...label, colorName: product.colorName }), line: productLabel({ ...label, colorName: "" }) } : null,
        thumb: product && spool ? { ...spool, picture: pictures.get(product.id) ?? null } : null,
        part: null,
        accessorySpecKey: item.accessorySpecKey,
        price: null,
        detail: item.subjectKey ? (details?.get(item.subjectKey) ?? null) : null,
        suggestion: item.subjectKey ? (suggestions?.get(item.subjectKey) ?? null) : null,
        createdAt: item.createdAt,
      };
    })
    .sort((a, b) => Number(a.checked) - Number(b.checked) || a.createdAt - b.createdAt || a.id - b.id);
}

/** Items still to buy (open, not removed, not ticked). */
export function countToBuy(db: DbLike): number {
  return db
    .select({ id: shoppingItems.id })
    .from(shoppingItems)
    .where(and(isNull(shoppingItems.doneAt), isNull(shoppingItems.dismissedAt), isNull(shoppingItems.checkedAt)))
    .all().length;
}

export function getShoppingItem(db: DbLike, id: number): ShoppingItem | null {
  return db.select().from(shoppingItems).where(eq(shoppingItems.id, id)).get() ?? null;
}

function requireOpenItem(db: DbLike, id: unknown): ShoppingItem {
  const n = typeof id === "number" ? id : typeof id === "string" && /^\d{1,9}$/.test(id) ? Number(id) : NaN;
  const row = Number.isSafeInteger(n) && n > 0 ? getShoppingItem(db, n) : null;
  if (!row || row.doneAt !== null || row.dismissedAt !== null) {
    throw new InventoryError("not_found", "That item isn't on the list any more. Reload the page.");
  }
  return row;
}

// ---------------------------------------------------------------------------
// Manual items and changes
// ---------------------------------------------------------------------------

const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

const quantitySchema = z.preprocess(
  (v) => (typeof v === "string" && /^\s*\d{1,4}\s*$/.test(v) ? Number(v) : v),
  z
    .number({ error: `Enter a quantity from 1 to ${SHOPPING_LIMITS.quantity}.` })
    .int(`Enter a whole number from 1 to ${SHOPPING_LIMITS.quantity}.`)
    .min(1, "At least 1.")
    .max(SHOPPING_LIMITS.quantity, `At most ${SHOPPING_LIMITS.quantity}.`),
);

const storeUrlSchema = z.preprocess(
  blankToNull,
  z
    .string()
    .trim()
    .max(SHOPPING_LIMITS.url, "That link is too long.")
    .refine((v) => isHttpUrl(v), "Paste a full store link starting with https://.")
    .nullable(),
);

const noteSchema = z.preprocess(blankToNull, z.string().trim().max(SHOPPING_LIMITS.note, "Keep the note shorter.").nullable());

const productIdSchema = z.preprocess(
  (v) => (blankToNull(v) === null ? null : typeof v === "string" ? Number(v) : v),
  z.number().int().positive().nullable(),
);

export const manualItemSchema = z.object({
  title: z.preprocess(blankToNull, z.string().trim().max(SHOPPING_LIMITS.title, "Keep it shorter.").nullable()).optional(),
  productId: productIdSchema.optional(),
  quantity: quantitySchema.optional(),
  storeUrl: storeUrlSchema.optional(),
  note: noteSchema.optional(),
});
export type ManualItemInput = z.input<typeof manualItemSchema>;

/** Adds a manual item. A product without a typed name uses the product's label. */
export function addManualItem(db: DbLike, input: ManualItemInput, memberId: number | null, now = Date.now()): ShoppingItem {
  const v = parseInput(manualItemSchema, input);
  let title = v.title ?? null;
  const productId = v.productId ?? null;
  if (productId !== null) {
    const p = db
      .select({ product: products, brandName: brands.name })
      .from(products)
      .innerJoin(brands, eq(products.brandId, brands.id))
      .where(eq(products.id, productId))
      .get();
    if (!p) throw new InventoryError("not_found", "That product doesn't exist any more.", "productId");
    title ??= productLabel({ brandName: p.brandName, line: p.product.line, material: p.product.material, colorName: p.product.colorName });
  }
  if (!title) throw new InventoryError("invalid", "Type what to buy, or pick a product.", "title");
  return db
    .insert(shoppingItems)
    .values({
      source: "manual",
      productId,
      title,
      quantity: v.quantity ?? 1,
      quantitySetByUser: true,
      storeUrl: v.storeUrl ?? null,
      note: v.note ?? null,
      createdByMemberId: memberId,
      createdAt: now,
      updatedAt: now,
    })
    .returning()
    .get();
}

export const itemUpdateSchema = z.object({
  quantity: quantitySchema.optional(),
  title: z.preprocess((v) => (typeof v === "string" ? v.trim() : v), z.string().min(1, "Type what to buy.").max(SHOPPING_LIMITS.title)).optional(),
  storeUrl: storeUrlSchema.optional(),
  note: noteSchema.optional(),
});
export type ItemUpdateInput = z.input<typeof itemUpdateSchema>;

/** Changes the quantity (any item) or the name, store link and note (manual items only). */
export function updateShoppingItem(db: DbLike, id: unknown, input: ItemUpdateInput, now = Date.now()): ShoppingItem {
  const row = requireOpenItem(db, id);
  const v = parseInput(itemUpdateSchema, input);
  if (row.source !== "manual" && (v.title !== undefined || v.storeUrl !== undefined)) {
    throw new InventoryError("invalid", "Added automatically: change the product's store link in the catalog instead.");
  }
  const set: Partial<typeof shoppingItems.$inferInsert> = { updatedAt: now };
  if (v.quantity !== undefined) {
    set.quantity = v.quantity;
    set.quantitySetByUser = true;
  }
  if (v.title !== undefined) set.title = v.title;
  if (v.storeUrl !== undefined) set.storeUrl = v.storeUrl;
  if (v.note !== undefined) set.note = v.note;
  return db.update(shoppingItems).set(set).where(eq(shoppingItems.id, row.id)).returning().get();
}

/** Ticks an item off (in the cart / ordered) or back on. */
export function setShoppingItemChecked(db: DbLike, id: unknown, checked: boolean, memberId: number | null, now = Date.now()): ShoppingItem {
  const row = requireOpenItem(db, id);
  return db
    .update(shoppingItems)
    .set({ checkedAt: checked ? now : null, checkedByMemberId: checked ? memberId : null, updatedAt: now })
    .where(eq(shoppingItems.id, row.id))
    .returning()
    .get();
}

/**
 * Removes an item: a manual one is done ("cleared"); an automatic one is hidden until its stock is
 * back at the minimum (then closed as "restocked"), so it can't reappear while still low.
 */
export function removeShoppingItem(db: DbLike, id: unknown, now = Date.now()): void {
  const row = requireOpenItem(db, id);
  if (row.source === "manual") {
    db.update(shoppingItems).set({ doneAt: now, doneReason: "cleared", updatedAt: now }).where(eq(shoppingItems.id, row.id)).run();
  } else {
    db.update(shoppingItems).set({ dismissedAt: now, updatedAt: now }).where(eq(shoppingItems.id, row.id)).run();
  }
}

/** "Clear ticked items": every ticked item leaves the list (automatic ones until restocked). */
export function clearCheckedItems(db: DbLike, now = Date.now()): number {
  return db.transaction((tx) => {
    const rows = tx
      .select()
      .from(shoppingItems)
      .where(and(isNull(shoppingItems.doneAt), isNull(shoppingItems.dismissedAt), isNotNull(shoppingItems.checkedAt)))
      .all();
    for (const row of rows) removeShoppingItem(tx, row.id, now);
    return rows.length;
  });
}

/**
 * A delivery arrived (Receive, "Mark received", a purchase received): manual items for those
 * products are done ("received"). Automatic items close by themselves once the evaluator sees the
 * sealed count back at the minimum.
 */
export function clearReceivedItems(db: DbLike, productIds: readonly number[], now = Date.now()): number {
  const ids = [...new Set(productIds.filter((id) => Number.isSafeInteger(id) && id > 0))];
  if (ids.length === 0) return 0;
  return db
    .update(shoppingItems)
    .set({ doneAt: now, doneReason: "received", updatedAt: now })
    .where(and(isNull(shoppingItems.doneAt), eq(shoppingItems.source, "manual"), inArray(shoppingItems.productId, ids)))
    .run().changes;
}
