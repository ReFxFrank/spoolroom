/**
 * What there is of a product, as a drawing needs it (server-only): Shopping and Reorder show each
 * filament as one spool, as full as the household's stock of it. Two queries for any number of
 * products.
 */
import "server-only";
import { and, inArray, sql } from "drizzle-orm";
import { products, spools } from "@/db/schema/inventory";
import type { DbLike } from "@/lib/inventory/db";
import { IN_STOCK_STATUSES } from "@/lib/inventory/queries";
import type { StockSpool } from "./logic";

export function stockSpools(db: DbLike, productIds: readonly number[]): Map<number, StockSpool> {
  const ids = [...new Set(productIds)];
  if (ids.length === 0) return new Map();
  const grams = new Map(
    db
      .select({ productId: spools.productId, g: sql<number>`coalesce(sum(${spools.remainingG}), 0)` })
      .from(spools)
      .where(and(inArray(spools.productId, ids), inArray(spools.status, IN_STOCK_STATUSES)))
      .groupBy(spools.productId)
      .all()
      .map((r) => [r.productId, Number(r.g)]),
  );
  const rows = db
    .select({
      id: products.id,
      storeHex: products.storeHex,
      colorHexes: products.colorHexes,
      line: products.line,
      material: products.material,
      modifiers: products.modifiers,
      netWeightG: products.netWeightG,
    })
    .from(products)
    .where(inArray(products.id, ids))
    .all();
  // Always on a reel, a refill too: how much is left only shows on one.
  return new Map(
    rows.map(({ id, netWeightG, ...p }) => [id, { ...p, format: "spool" as const, remainingG: grams.get(id) ?? 0, initialNetG: netWeightG }]),
  );
}
