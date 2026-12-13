/**
 * Shopping list (Phase 6).
 *
 * One table for both kinds of item:
 * - automatic items ("staple" for a product below its reorder rule, "accessory" for a hotend / plate
 *   spec below its stock rule) are written by the alert evaluator (src/lib/alerts/evaluate.ts) right
 *   after the write that caused the drop, keyed by subject_key ("product:12",
 *   "accessory:hotend:0.4:hardened_steel"); at most one open item per subject (partial unique index).
 *   When the subject is back at its minimum the evaluator closes the item (done_reason "restocked").
 *   Removing an automatic item only hides it (dismissed_at) until it is restocked, so it can't
 *   come straight back while the stock is still low.
 * - manual items (free text, optional product, quantity, store link) are closed by "Clear checked",
 *   "Remove" or a received delivery of their product (done_reason "cleared" / "received").
 *
 * In the JSON backup (src/lib/inventory/backup.ts). Timestamps are plain epoch-ms integers. Enums come
 * from the `as const` arrays below (TS types, zod and the SQL CHECKs). Migration: CREATE only.
 */
import { sql, type SQL } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { products } from "./inventory";

export const SHOPPING_ITEM_SOURCES = ["staple", "accessory", "manual"] as const;
export type ShoppingItemSource = (typeof SHOPPING_ITEM_SOURCES)[number];

export const SHOPPING_DONE_REASONS = ["restocked", "received", "cleared"] as const;
export type ShoppingDoneReason = (typeof SHOPPING_DONE_REASONS)[number];

/** Upper bounds (also in the zod schemas). */
export const SHOPPING_LIMITS = { title: 200, note: 500, url: 2000, quantity: 999 } as const;

const nowMs = sql`(cast(unixepoch('subsec') * 1000 as integer))`;

function c(column: AnySQLiteColumn): SQL {
  return sql`${sql.identifier(column.name)}`;
}

function inList(column: AnySQLiteColumn, values: readonly string[]): SQL {
  const literals = values.map((v) => {
    if (!/^[a-z_]+$/.test(v)) throw new Error(`Unsafe enum literal: ${v}`);
    return `'${v}'`;
  });
  return sql`${c(column)} in (${sql.raw(literals.join(", "))})`;
}

export const shoppingItems = sqliteTable(
  "shopping_items",
  {
    id: integer("id").primaryKey(),
    source: text("source", { enum: SHOPPING_ITEM_SOURCES }).notNull(),
    /** Automatic items only: "product:<id>" or "accessory:<spec key>". */
    subjectKey: text("subject_key"),
    /** The product (staple items, or a manual item linked to a product). */
    productId: integer("product_id").references(() => products.id, { onDelete: "set null" }),
    /** Accessory items: the spec key ("hotend:0.4:hardened_steel"). */
    accessorySpecKey: text("accessory_spec_key"),
    /** What to buy, as shown and copied. Automatic items keep the label from when they were added. */
    title: text("title").notNull(),
    quantity: integer("quantity").notNull().default(1),
    /** Someone changed the quantity: the evaluator stops adjusting it. */
    quantitySetByUser: integer("quantity_set_by_user", { mode: "boolean" }).notNull().default(false),
    /** Manual items: a store link typed by hand (product items use the product's store_url). */
    storeUrl: text("store_url"),
    note: text("note"),
    /** Ticked off (in the cart / ordered). */
    checkedAt: integer("checked_at"),
    checkedByMemberId: integer("checked_by_member_id"),
    /** Automatic items removed by hand: hidden until restocked. */
    dismissedAt: integer("dismissed_at"),
    doneAt: integer("done_at"),
    doneReason: text("done_reason", { enum: SHOPPING_DONE_REASONS }),
    /** Household member who added it; null = the owner (or SPOOLROOM itself for automatic items). */
    createdByMemberId: integer("created_by_member_id"),
    createdAt: integer("created_at").notNull().default(nowMs),
    updatedAt: integer("updated_at").notNull().default(nowMs),
  },
  (t) => [
    uniqueIndex("shopping_items_open_subject_uq").on(t.subjectKey).where(sql`${c(t.doneAt)} is null and ${c(t.subjectKey)} is not null`),
    index("shopping_items_done_idx").on(t.doneAt),
    index("shopping_items_product_idx").on(t.productId),
    check("shopping_items_source_chk", inList(t.source, SHOPPING_ITEM_SOURCES)),
    check("shopping_items_done_reason_chk", sql`${c(t.doneReason)} is null or ${inList(t.doneReason, SHOPPING_DONE_REASONS)}`),
    check("shopping_items_done_pair_chk", sql`(${c(t.doneAt)} is null) = (${c(t.doneReason)} is null)`),
    check("shopping_items_subject_chk", sql`(${c(t.source)} = 'manual') = (${c(t.subjectKey)} is null)`),
    check("shopping_items_title_chk", sql`length(trim(${c(t.title)})) between 1 and ${sql.raw(String(SHOPPING_LIMITS.title))}`),
    check("shopping_items_quantity_chk", sql`${c(t.quantity)} between 1 and ${sql.raw(String(SHOPPING_LIMITS.quantity))}`),
    check("shopping_items_url_chk", sql`${c(t.storeUrl)} is null or length(${c(t.storeUrl)}) <= ${sql.raw(String(SHOPPING_LIMITS.url))}`),
    check("shopping_items_note_chk", sql`${c(t.note)} is null or length(${c(t.note)}) <= ${sql.raw(String(SHOPPING_LIMITS.note))}`),
  ],
);

export type ShoppingItem = typeof shoppingItems.$inferSelect;
