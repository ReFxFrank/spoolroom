/**
 * Fills blank `products.store_url` for Bambu Lab filament from the US store map (bambu-store.ts).
 * Server-only, synchronous, db first.
 *
 * - Only products of a brand named "Bambu" or "Bambu Lab" (any case) whose line (or 5-digit code)
 *   the map knows. Third-party brands are never guessed: the owner or a member pastes their link.
 * - Never overwrites a link someone set. What SPOOLROOM filled is remembered per product in the
 *   app setting `bambu_store_links_filled` ({ "<product id>": "<url>" }, kept in the JSON backup
 *   with the other settings). That record is how a filled link is told apart from a pasted one:
 *   - a blank link that SPOOLROOM never filled is filled;
 *   - a blank link that SPOOLROOM filled before was cleared by someone and stays blank;
 *   - a link equal to what SPOOLROOM filled follows the map (a corrected line, color code or a
 *     re-checked store page); any other link is someone's and is left alone.
 * - Runs at every start (src/instrumentation.ts) and when a product is created, materialized from
 *   the catalog or linked to it. A product filled outside start has its official picture queued
 *   at once; at start the picture worker's first backfill (15 s later) queues them.
 */
import "server-only";
import { eq, inArray } from "drizzle-orm";
import { appSettings, brands, products, type Product } from "@/db/schema/inventory";
import type { DbLike } from "@/lib/inventory/db";
import { queueOfficial } from "@/lib/pictures/service";
import { bambuStoreLinkFor, isBambuBrandName } from "./bambu-store";

export const STORE_LINKS_FILLED_KEY = "bambu_store_links_filled";

type FilledMap = Record<string, string>;

function readFilled(db: DbLike): FilledMap {
  const row = db.select({ value: appSettings.value }).from(appSettings).where(eq(appSettings.key, STORE_LINKS_FILLED_KEY)).get();
  const v = row?.value;
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out: FilledMap = {};
  for (const [k, url] of Object.entries(v as Record<string, unknown>)) {
    if (/^\d+$/.test(k) && typeof url === "string") out[k] = url;
  }
  return out;
}

function writeFilled(db: DbLike, map: FilledMap): void {
  db.insert(appSettings)
    .values({ key: STORE_LINKS_FILLED_KEY, value: map })
    .onConflictDoUpdate({ target: appSettings.key, set: { value: map, updatedAt: new Date() } })
    .run();
}

/** The store link SPOOLROOM filled for a product, or null (a pasted link, or none). */
export function filledStoreLink(db: DbLike, productId: number): string | null {
  return readFilled(db)[String(productId)] ?? null;
}

export interface FillResult {
  /** Product ids whose store_url was written (filled or moved with the map). */
  changed: number[];
}

/**
 * Fills (or keeps in step) the Bambu store links of `productIds`, or of every product (then the
 * record also forgets products that no longer exist, whose ids SQLite may hand out again). One
 * transaction. `fresh` marks just-created products: a record left under their id belongs to a
 * deleted product. `queuePictures` queues each changed product's official picture right away.
 */
export function fillBambuStoreLinks(
  db: DbLike,
  opts: { productIds?: readonly number[]; fresh?: boolean; queuePictures?: boolean; now?: number } = {},
): FillResult {
  if (opts.productIds && opts.productIds.length === 0) return { changed: [] };
  const now = opts.now ?? Date.now();
  return db.transaction((tx) => {
    const query = tx
      .select({
        id: products.id,
        storeUrl: products.storeUrl,
        line: products.line,
        bambuColorCode: products.bambuColorCode,
        colorName: products.colorName,
        format: products.format,
        netWeightG: products.netWeightG,
        brandName: brands.name,
      })
      .from(products)
      .innerJoin(brands, eq(products.brandId, brands.id));
    const rows = (opts.productIds ? query.where(inArray(products.id, [...opts.productIds])) : query).all();
    const filled = readFilled(tx);
    let recordChanged = false;
    if (!opts.productIds) {
      const live = new Set(tx.select({ id: products.id }).from(products).all().map((p) => String(p.id)));
      for (const k of Object.keys(filled)) {
        if (!live.has(k)) {
          delete filled[k];
          recordChanged = true;
        }
      }
    } else if (opts.fresh) {
      for (const id of opts.productIds) {
        if (filled[String(id)] !== undefined) {
          delete filled[String(id)];
          recordChanged = true;
        }
      }
    }
    const changed: number[] = [];
    for (const r of rows) {
      if (!isBambuBrandName(r.brandName)) continue;
      const key = String(r.id);
      const current = r.storeUrl?.trim() ? r.storeUrl.trim() : null;
      const ours = filled[key];
      if (current === null && ours !== undefined) continue; // filled once, then cleared by someone
      if (current !== null && current !== ours) continue; // someone's own link
      const link = bambuStoreLinkFor(r);
      if (!link || link.url === current) continue;
      tx.update(products).set({ storeUrl: link.url }).where(eq(products.id, r.id)).run();
      filled[key] = link.url;
      recordChanged = true;
      changed.push(r.id);
      if (opts.queuePictures) queuePicture(tx, r.id, now);
    }
    if (recordChanged) writeFilled(tx, filled);
    return { changed };
  });
}

/**
 * Queues the product's official picture now (best effort: the worker's backfill queues it within
 * 10 minutes anyway). A database from before the picture tables (an upgrade replaying old steps)
 * simply has nothing to queue.
 */
function queuePicture(db: DbLike, productId: number, now: number): void {
  try {
    queueOfficial(db, { kind: "product", id: productId }, now);
  } catch (e) {
    if (!(e instanceof Error && /no such table/i.test(e.message))) throw e;
  }
}

/**
 * After a product is created or materialized (`fresh`) or linked to a catalog color: fills its
 * Bambu store link (blank only) and queues its official picture. Returns the product as it is
 * now. Runs inside the caller's transaction.
 */
export function fillStoreLinkOnCreate(db: DbLike, product: Product, opts: { fresh: boolean }): Product {
  if (product.storeUrl?.trim()) return product;
  const { changed } = fillBambuStoreLinks(db, { productIds: [product.id], fresh: opts.fresh, queuePictures: true });
  if (changed.length === 0) return product;
  return db.select().from(products).where(eq(products.id, product.id)).get() ?? product;
}
