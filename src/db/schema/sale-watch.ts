/**
 * Sale alerts for staples (src/lib/sale-watch): what the store page of each watched product said
 * when SPOOLROOM last read it.
 *
 * - sale_watches: one row per watched product (a staple, or the product an any-brand staple
 *   suggests) with an https store link. The last reading (price in integer cents + its currency,
 *   in stock yes / no / not shown), the price before the current drop (sale_from_cents), the lowest
 *   price seen, when it was checked and read, the next check, errors in a row and the last error,
 *   and the last "Check now" (10-minute limit). page_url is the link the readings belong to: a
 *   changed link starts a new baseline.
 * - sale_price_history: one row per change (price, currency or stock), at most 30 per product.
 *
 * A cache, rebuilt by reading the stores again: not in the JSON backup (BACKUP_TABLES is an
 * explicit list). Rows cascade with their product, so a wipe or restore empties them. Timestamps are
 * plain epoch-ms integers; enums come from the `as const` arrays below (TS, zod and the SQL CHECKs).
 * Migration: CREATE TABLE / CREATE INDEX only.
 */
import { sql, type SQL } from "drizzle-orm";
import { check, index, integer, sqliteTable, text, uniqueIndex, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { products } from "./inventory";

/**
 * pending = not read yet; ok = the last check read a price; unreadable = the page answered but has
 * no price SPOOLROOM can trust ("Can't watch this store"); error = the last check failed (network,
 * HTTP error; retried with backoff); blocked = the store answered 429 / 403 (left alone for a day).
 */
export const SALE_WATCH_STATUSES = ["pending", "ok", "unreadable", "error", "blocked"] as const;
export type SaleWatchStatus = (typeof SALE_WATCH_STATUSES)[number];

/** Which reader gave the last price: Shopify product JSON, or the page's schema.org JSON-LD offer. */
export const SALE_READERS = ["shopify", "jsonld"] as const;
export type SaleReader = (typeof SALE_READERS)[number];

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

function currencyCode(column: AnySQLiteColumn): SQL {
  return sql`${c(column)} is null or (length(${c(column)}) = 3 and ${c(column)} not glob '*[^A-Z]*')`;
}

export const saleWatches = sqliteTable(
  "sale_watches",
  {
    id: integer("id").primaryKey(),
    productId: integer("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    /** The store link the readings belong to (https). */
    pageUrl: text("page_url").notNull(),
    /** Its host ("us.store.bambulab.com"): a 429 / 403 leaves every watch on the host alone for a day. */
    host: text("host").notNull(),
    status: text("status", { enum: SALE_WATCH_STATUSES }).notNull().default("pending"),
    reader: text("reader", { enum: SALE_READERS }),
    /** The store's variant id the price was read for (from the link's ?variant= / ?id=, or the only one). */
    variantRef: text("variant_ref"),
    priceCents: integer("price_cents"),
    currency: text("currency"),
    /** In stock: true / false, null = the store doesn't say. */
    available: integer("available", { mode: "boolean" }),
    /** The price before the current drop; null when nothing is on sale (cleared when the price rises). */
    saleFromCents: integer("sale_from_cents"),
    saleAt: integer("sale_at"),
    lowestCents: integer("lowest_cents"),
    lowestAt: integer("lowest_at"),
    /** Last successful reading. */
    readAt: integer("read_at"),
    /** Last attempt (any outcome). */
    checkedAt: integer("checked_at"),
    nextCheckAt: integer("next_check_at").notNull(),
    /** Failed checks in a row (backoff). */
    attempts: integer("attempts").notNull().default(0),
    /** Why the last check didn't read a price (shown on the product page). */
    lastError: text("last_error"),
    /** Last "Check now" (one per product per 10 minutes). */
    manualAt: integer("manual_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (t) => [
    uniqueIndex("sale_watches_product_uq").on(t.productId),
    index("sale_watches_next_check_idx").on(t.nextCheckAt),
    check("sale_watches_status_chk", inList(t.status, SALE_WATCH_STATUSES)),
    check("sale_watches_reader_chk", sql`${c(t.reader)} is null or ${inList(t.reader, SALE_READERS)}`),
    check("sale_watches_page_url_chk", sql`${c(t.pageUrl)} like 'https://%' and length(${c(t.pageUrl)}) <= 2048`),
    check("sale_watches_price_chk", sql`${c(t.priceCents)} is null or ${c(t.priceCents)} > 0`),
    check("sale_watches_currency_chk", currencyCode(t.currency)),
  ],
);

export const salePriceHistory = sqliteTable(
  "sale_price_history",
  {
    id: integer("id").primaryKey(),
    productId: integer("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    priceCents: integer("price_cents").notNull(),
    currency: text("currency").notNull(),
    available: integer("available", { mode: "boolean" }),
    at: integer("at").notNull(),
  },
  (t) => [
    index("sale_price_history_product_idx").on(t.productId, t.at),
    check("sale_price_history_price_chk", sql`${c(t.priceCents)} > 0`),
    check("sale_price_history_currency_chk", sql`length(${c(t.currency)}) = 3 and ${c(t.currency)} not glob '*[^A-Z]*'`),
  ],
);

export type SaleWatchRow = typeof saleWatches.$inferSelect;
export type SalePriceHistoryRow = typeof salePriceHistory.$inferSelect;
