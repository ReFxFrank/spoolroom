// A scanned box whose barcode the catalog knows (an Open Filament Database GTIN): turn the chosen
// catalog color into the owner's product and save the barcode for it, in one transaction.
import "server-only";
import { eq, inArray } from "drizzle-orm";
import { barcodes, type Barcode, type Product } from "@/db/schema/inventory";
import { findCatalogProduct, materializeCatalogItem } from "@/lib/catalog/materialize";
import { findCatalogByGtin } from "@/lib/catalog/query";
import type { CatalogFormat, CatalogGtinMatch } from "@/lib/catalog/types";
import { assertId, type DbLike } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import { markBothPackagingGtin } from "@/lib/inventory/settings";
import { learnableCode, learnSeededBarcode } from "./barcodes";
import type { NormalizedRetailCode } from "./gtin";
import { findBarcodeRows, labelOf, productWithBrand } from "./lookup";

export interface CatalogScanInput {
  /** The payload as scanned or typed. */
  raw: string;
  /** Decoder format, null for typed / wedge input. */
  format?: string | null;
  /** The catalog color the owner picked among the GTIN's matches. */
  catalogItemId: number;
  /**
   * Spool or refill, used only when the GTIN doesn't say (format null in the catalog). A GTIN that
   * does say always wins. Default "spool". For a GTIN whose packaging is merely unknown, this
   * choice becomes the truth: the barcode is saved for the product of this packaging.
   */
  packFormat?: CatalogFormat | null;
}

export interface CatalogScanResult {
  product: Product;
  /**
   * The saved barcode, or null when the catalog lists the GTIN on both a spool and a refill
   * (formatConflict): such a code is not pinned to the packaging chosen first, so the next scan
   * asks again (with the owner's own product of each packaging marked "In your catalog"). A GTIN whose
   * packaging is only unknown is saved for the packaging the owner chose (scan once, instant after).
   */
  barcode: Barcode | null;
  match: CatalogGtinMatch;
  retail: NormalizedRetailCode;
}

/**
 * The catalog match of `catalogItemId` for this scanned code, or InventoryError("invalid") when the
 * code isn't a catalog GTIN of that color (any more: a refresh can change matches between the
 * scan and the tap).
 */
export function catalogMatchFor(db: DbLike, raw: string, format: string | null | undefined, catalogItemId: number): {
  retail: NormalizedRetailCode;
  match: CatalogGtinMatch;
} {
  assertId(catalogItemId, "Catalog color");
  const retail = learnableCode(raw, format);
  const match =
    retail.kind === "gtin" ? findCatalogByGtin(db, retail.code).find((m) => m.item.id === catalogItemId) : undefined;
  if (!match) {
    throw new InventoryError(
      "invalid",
      "The catalog no longer lists that color for this barcode. Scan it again.",
      "catalogItemId",
    );
  }
  return { retail, match };
}

/**
 * Materializes the chosen catalog color (brand found or created, product found or created: see
 * materializeCatalogItem) in the packaging the GTIN names (else `packFormat`, default spool) and
 * its net weight, then saves the barcode for it as "seeded" and verified now (the owner confirmed the
 * match, and for an unknown packaging chose it, by tapping Add) unless the GTIN is listed for both
 * packagings (formatConflict: never pinned, every scan asks). One IMMEDIATE transaction, a savepoint
 * inside a caller's transaction, so the scan flow can add the spools in the same commit.
 *
 * Refuses (and rolls back) when the product is archived, or the code is saved for another product.
 */
export function materializeScannedCatalogItem(db: DbLike, input: CatalogScanInput, now: Date = new Date()): CatalogScanResult {
  return db.transaction(
    (tx) => {
      const { retail, match } = catalogMatchFor(tx, input.raw, input.format, input.catalogItemId);
      const packFormat: CatalogFormat = match.format ?? (input.packFormat === "refill" ? "refill" : "spool");
      const product = materializeCatalogItem(
        tx,
        { catalogItemId: match.item.id, format: packFormat, netWeightG: match.netWeightG ?? null },
        now,
      );
      if (product.archivedAt) {
        const found = productWithBrand(tx, product.id);
        const label = found ? labelOf(found.product, found.brand.name) : "That product";
        throw new InventoryError("invalid", `${label} is archived. Unarchive it in the catalog to add spools.`, "productId");
      }
      const barcode = !match.formatConflict
        ? learnSeededBarcode(tx, { raw: input.raw, format: input.format ?? null, productId: product.id }, now)
        : null;
      return { product, barcode, match, retail };
    },
    { behavior: "immediate" },
  );
}

export interface ReleaseCatalogPinInput {
  raw: string;
  format?: string | null;
  /** The catalog color the code was learned for (the GTIN must still list it). */
  catalogItemId: number;
  /** The saved barcode row the known sheet showed. */
  barcodeId: number;
  /** The code is on both a spool box and a refill box: never pin it again, every scan asks. */
  bothPackagings: boolean;
}

/**
 * "It's a refill, not a spool" on the known sheet: the code was learned for one packaging of a
 * catalog color whose GTIN doesn't name its packaging, and a box of the other packaging turned up.
 * Deletes that saved barcode (a mapping, not inventory) so the caller's materializeScannedCatalogItem
 * can save it for the packaging chosen now, or, with `bothPackagings`, remembers the GTIN as on
 * both boxes (app setting) so it is never pinned again and every scan asks, like a catalog conflict.
 *
 * Refuses unless the row still holds this code and points at the owner's product of this catalog color
 * in a packaging (a stale sheet can't delete another product's barcode), and unless the catalog
 * still leaves the packaging open. Runs in a savepoint; call it inside the Add transaction.
 */
export function releaseCatalogPin(db: DbLike, input: ReleaseCatalogPinInput): void {
  assertId(input.barcodeId, "Barcode");
  db.transaction((tx) => {
    const { retail, match } = catalogMatchFor(tx, input.raw, input.format, input.catalogItemId);
    const stale = new InventoryError("invalid", "That barcode changed since the scan. Scan the box again.", "raw");
    const row = tx.select().from(barcodes).where(eq(barcodes.id, input.barcodeId)).get();
    const rows = findBarcodeRows(tx, retail);
    if (!row || !rows.some((r) => r.id === row.id)) throw stale;
    if (match.format !== null) {
      throw new InventoryError("invalid", `The catalog says this barcode is a ${match.format}. Scan the box again.`, "raw");
    }
    const ofColor = (["spool", "refill"] as const).some(
      (f) => findCatalogProduct(tx, match.item.id, f, match.netWeightG)?.id === row.productId,
    );
    if (!ofColor) throw stale;
    const ids = rows.filter((r) => r.productId === row.productId).map((r) => r.id);
    tx.delete(barcodes).where(inArray(barcodes.id, ids)).run();
    if (input.bothPackagings) markBothPackagingGtin(tx, match.gtin);
  });
}
