// Barcode -> product mappings: learn from a scan, confirm a seeded one, list / fix / delete in Settings.
import "server-only";
import { and, count, desc, eq, sql } from "drizzle-orm";
import {
  BARCODE_SOURCES,
  barcodes,
  brands,
  products,
  type Barcode,
  type BarcodeSource,
} from "@/db/schema/inventory";
import { assertId, parseInput, type DbLike } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import { foldText } from "@/lib/inventory/product-search";
import { displayBarcode, type NormalizedRetailCode } from "./gtin";
import { findBarcodeRows, labelOf, productWithBrand } from "./lookup";
import { classifyScan, spoolCodeFromPath } from "./payload";
import {
  barcodeListFiltersSchema,
  barcodeUpdateSchema,
  learnBarcodeSchema,
  type BarcodeListFilters,
  type BarcodeUpdateInput,
  type LearnBarcodeInput,
} from "./schemas";

/**
 * The retail code a payload would be stored as, or an InventoryError("invalid", field "raw") for
 * payloads that never resolve as a product (URLs, spool labels, prose). Classified without an
 * app origin: no URL is a product code, whichever host it points at. Only the strict "S-0042"
 * counts as a spool code here: a vendor SKU like "S12345" that resolved as unknown (no such
 * spool) can be learned whichever way it was read.
 */
export function learnableCode(raw: string, format?: string | null): NormalizedRetailCode {
  const c = classifyScan(raw, format, { appOrigin: "", strictSpoolCodes: true });
  switch (c.type) {
    case "retail": {
      const { type: _type, ...code } = c;
      void _type;
      // Without an origin a schemeless label URL ("spoolroom.my.test/s/S-0042") would otherwise
      // pass as a raw token and get learned as a product code.
      const path = code.kind === "other" ? /^[^\s/]+(\/s\/[^?#]*)/i.exec(code.code)?.[1] : undefined;
      const labelCode = path ? spoolCodeFromPath(path) : null;
      if (labelCode) {
        throw new InventoryError("invalid", `${labelCode} is a SPOOLROOM spool label, not a product barcode.`, "raw");
      }
      return code;
    }
    case "spool_label":
      throw new InventoryError("invalid", `${c.code} is a SPOOLROOM spool label, not a product barcode.`, "raw");
    case "url":
      throw new InventoryError("invalid", "That's a web address, not a product barcode.", "raw");
    case "text":
      throw new InventoryError("invalid", "That doesn't look like a barcode.", "raw");
    case "invalid":
      throw new InventoryError(
        "invalid",
        c.reason === "empty" ? "Scan or type a code." : "That code is too long to be a barcode.",
        "raw",
      );
  }
}

function requireBarcode(db: DbLike, id: number): Barcode {
  assertId(id, "Barcode");
  const row = db.select().from(barcodes).where(eq(barcodes.id, id)).get();
  if (!row) throw new InventoryError("not_found", "That barcode isn't saved.");
  return row;
}

export function getBarcode(db: DbLike, id: number): Barcode | null {
  return db.select().from(barcodes).where(eq(barcodes.id, id)).get() ?? null;
}

/**
 * Saves a scanned or typed code against a product, in its canonical form (UPC-A as 13 digits,
 * see gtin.ts). Every equivalent spelling already saved is folded into one row.
 *
 * - Already saved for this product: kept (first-seen date intact), moved to the canonical
 *   spelling, marked seen and verified; a seeded-unverified row becomes "seeded".
 * - Saved for a different product: InventoryError("conflict", field "raw") naming that product,
 *   unless `replace` is set, which re-points the code to this product.
 * - New: inserted with source "learned" (from a scan, the default) or "manual" (typed), verified
 *   now. A code with a bad check digit is still saved, as a raw "other" code.
 */
export function learnBarcode(db: DbLike, input: LearnBarcodeInput, now: Date = new Date()): Barcode {
  const result = learnOrReport(db, input, now);
  if (result.outcome === "conflict") throw new InventoryError("conflict", result.message, "raw");
  return result.barcode;
}

export type LearnBarcodeResult =
  | { outcome: "learned" | "confirmed" | "replaced"; barcode: Barcode }
  | {
      outcome: "conflict";
      /** The row that maps the code to another product (left unchanged). */
      barcodeId: number;
      existingProductId: number;
      existingProductLabel: string;
      message: string;
    }
  | { outcome: "skipped"; message: string };

/**
 * learnBarcode for batch callers (a receiving session saving many boxes) that must not fail the
 * whole save over one code: a conflict is reported instead of thrown (and the mapping left
 * alone), and an unlearnable payload (spool label, URL, prose) comes back as "skipped".
 * "learned" = new row, "confirmed" = already saved for this product, "replaced" = re-pointed
 * with `replace`. Other invalid input (bad product id) still throws.
 */
export function tryLearnBarcode(
  db: DbLike,
  input: LearnBarcodeInput,
  now: Date = new Date(),
  opts: LearnOptions = {},
): LearnBarcodeResult {
  try {
    return learnOrReport(db, input, now, opts);
  } catch (e) {
    if (e instanceof InventoryError && e.code === "invalid" && e.field === "raw") {
      return { outcome: "skipped", message: e.message };
    }
    throw e;
  }
}

/** Learn options set by the server, never taken from a form. */
export interface LearnOptions {
  /**
   * The code came with a catalog GTIN match and the owner just confirmed it (tapped Add on the scan
   * confirm sheet, or saved a delivery that showed it): a new row is stored as "seeded" and
   * verified now, so it reads as catalog-sourced and never asks again.
   */
  seeded?: boolean;
}

/**
 * Saves a code that came from a catalog GTIN match for the product it materialized into: source
 * "seeded", verified now. Never re-points a code saved for another product: that is
 * InventoryError("conflict", field "raw").
 */
export function learnSeededBarcode(
  db: DbLike,
  input: Omit<LearnBarcodeInput, "source" | "replace">,
  now: Date = new Date(),
): Barcode {
  const result = learnOrReport(db, { ...input, replace: false }, now, { seeded: true });
  if (result.outcome === "conflict") throw new InventoryError("conflict", result.message, "raw");
  return result.barcode;
}

type LearnOrConflict = Exclude<LearnBarcodeResult, { outcome: "skipped" }>;

function learnOrReport(db: DbLike, input: LearnBarcodeInput, now: Date, opts: LearnOptions = {}): LearnOrConflict {
  const v = parseInput(learnBarcodeSchema, input);
  const newSource: BarcodeSource = opts.seeded ? "seeded" : (v.source ?? "learned");
  const code = learnableCode(v.raw, v.format);
  return db.transaction((tx): LearnOrConflict => {
    const target = productWithBrand(tx, v.productId);
    if (!target) throw new InventoryError("invalid", "That product doesn't exist.", "productId");
    const rows = findBarcodeRows(tx, code);
    const conflicting = rows.find((r) => r.productId !== v.productId);
    if (conflicting && !v.replace) {
      const other = productWithBrand(tx, conflicting.productId)!;
      const label = labelOf(other.product, other.brand.name);
      return {
        outcome: "conflict",
        barcodeId: conflicting.id,
        existingProductId: conflicting.productId,
        existingProductLabel: label,
        message: `That barcode is already saved for ${label}. Replace it to use it for this product.`,
      };
    }
    const keep = rows.find((r) => r.productId === v.productId) ?? rows[0];
    // Drop the other spellings first, so moving `keep` to the canonical spelling can't hit the
    // (symbology, code) unique index.
    for (const r of rows) if (r !== keep) tx.delete(barcodes).where(eq(barcodes.id, r.id)).run();

    if (!keep) {
      const barcode = tx
        .insert(barcodes)
        .values({
          code: code.code,
          symbology: code.storedSymbology,
          productId: v.productId,
          source: newSource,
          verifiedAt: now,
          firstSeenAt: now,
          lastSeenAt: now,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();
      return { outcome: "learned", barcode };
    }
    const sameProduct = keep.productId === v.productId;
    let source: BarcodeSource;
    if (!sameProduct) source = newSource;
    else if (keep.source === "seeded-unverified") source = "seeded";
    else source = keep.source;
    const barcode = tx
      .update(barcodes)
      .set({
        code: code.code,
        symbology: code.storedSymbology,
        productId: v.productId,
        source,
        verifiedAt: sameProduct ? (keep.verifiedAt ?? now) : now,
        lastSeenAt: now,
        updatedAt: now,
      })
      .where(eq(barcodes.id, keep.id))
      .returning()
      .get()!;
    return { outcome: sameProduct ? "confirmed" : "replaced", barcode };
  });
}

/**
 * The user confirmed a scanned mapping is right: sets verifiedAt (first confirmation wins) and
 * upgrades "seeded-unverified" to "seeded". A scan alone never does this (see resolveScan).
 */
export function confirmBarcode(db: DbLike, barcodeId: number, now: Date = new Date()): Barcode {
  const row = requireBarcode(db, barcodeId);
  return db
    .update(barcodes)
    .set({
      verifiedAt: row.verifiedAt ?? now,
      source: row.source === "seeded-unverified" ? "seeded" : row.source,
      lastSeenAt: now,
      updatedAt: now,
    })
    .where(eq(barcodes.id, row.id))
    .returning()
    .get()!;
}

export interface BarcodeListItem extends Barcode {
  /** Human form: 12 digits for a UPC-A, else the stored code. */
  display: string;
  productLabel: string;
  brandId: number;
  brandName: string;
  colorName: string;
  storeHex: string | null;
  colorHexes: string[];
  productArchived: boolean;
}

/**
 * Saved barcodes with their product, for Settings > Learned barcodes. Most recently seen first.
 * `q` matches the code (either spelling), the product label and the source.
 */
export function listBarcodes(db: DbLike, filters: BarcodeListFilters = {}): BarcodeListItem[] {
  const f = parseInput(barcodeListFiltersSchema, filters);
  const conds = [];
  if (f.productId) conds.push(eq(barcodes.productId, f.productId));
  if (f.source) conds.push(eq(barcodes.source, f.source));
  const rows = db
    .select({ barcode: barcodes, product: products, brandName: brands.name })
    .from(barcodes)
    .innerJoin(products, eq(barcodes.productId, products.id))
    .innerJoin(brands, eq(products.brandId, brands.id))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(sql`coalesce(${barcodes.lastSeenAt}, ${barcodes.firstSeenAt})`), desc(barcodes.id))
    .all();
  let items: BarcodeListItem[] = rows.map(({ barcode, product, brandName }) => ({
    ...barcode,
    display: displayBarcode(barcode.code),
    productLabel: labelOf(product, brandName),
    brandId: product.brandId,
    brandName,
    colorName: product.colorName,
    storeHex: product.storeHex,
    colorHexes: product.colorHexes,
    productArchived: product.archivedAt !== null,
  }));
  if (f.q) {
    const tokens = foldText(f.q).split(/\s+/).filter(Boolean);
    const digits = f.q.replace(/[\s-]/g, "");
    items = items.filter((b) => {
      if (/^\d+$/.test(digits) && (b.code.includes(digits) || b.display.includes(digits))) return true;
      const hay = foldText([b.code, b.display, b.productLabel, b.source].join(" "));
      return tokens.every((t) => hay.includes(t));
    });
  }
  return items;
}

/** Re-points a saved code to another product (fixing a wrong mapping). The fix is the owner's, so it becomes "manual". */
export function updateBarcode(db: DbLike, id: number, input: BarcodeUpdateInput, now: Date = new Date()): Barcode {
  const v = parseInput(barcodeUpdateSchema, input);
  return db.transaction((tx) => {
    const row = requireBarcode(tx, id);
    if (!productWithBrand(tx, v.productId)) throw new InventoryError("invalid", "That product doesn't exist.", "productId");
    if (row.productId === v.productId) return row;
    return tx
      .update(barcodes)
      .set({ productId: v.productId, source: "manual", verifiedAt: now, updatedAt: now })
      .where(eq(barcodes.id, id))
      .returning()
      .get()!;
  });
}

/** Removes a mapping (a true delete: a mapping is not history). The next scan of it is unknown again. */
export function deleteBarcode(db: DbLike, id: number): void {
  requireBarcode(db, id);
  db.delete(barcodes).where(eq(barcodes.id, id)).run();
}

export type BarcodeCounts = Record<BarcodeSource, number> & { total: number };

/** How many mappings of each source exist (Settings summary). */
export function barcodeCountsBySource(db: DbLike): BarcodeCounts {
  const out = Object.fromEntries(BARCODE_SOURCES.map((s) => [s, 0])) as BarcodeCounts;
  out.total = 0;
  const rows = db.select({ source: barcodes.source, n: count() }).from(barcodes).groupBy(barcodes.source).all();
  for (const r of rows) {
    out[r.source] = r.n;
    out.total += r.n;
  }
  return out;
}
