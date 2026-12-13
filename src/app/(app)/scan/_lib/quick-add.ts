// The confirm sheet's writes: add scanned boxes as new sealed spools, or mark spools that were on
// order as received. Kept apart from the Server Actions so they can be tested against a real
// database; the inventory and scan services do the validation and the writes.
import "server-only";
import type { Barcode, Product, Spool } from "@/db/schema/inventory";
import type { DbLike } from "@/lib/inventory/db";
import { InventoryError } from "@/lib/inventory/errors";
import { getLocation } from "@/lib/inventory/locations";
import { rememberStickyDefaults } from "@/lib/inventory/settings";
import { createSpools } from "@/lib/inventory/spools";
import { materializeScannedCatalogItem, releaseCatalogPin } from "@/lib/scan/catalog";
import { markOrderedSpoolsReceived } from "@/lib/scan/receive";

/** Raw confirm-sheet fields (form strings as typed). */
export interface ScanAddFields {
  productId: unknown;
  quantity?: unknown;
  /** Per spool, as typed ("24.99"); blank = no price. */
  pricePaidCents?: unknown;
  /** Blank = no location. */
  locationId?: unknown;
  batchNumber?: unknown;
}

function parseLocationId(v: unknown): number | null {
  if (typeof v === "number") return Number.isSafeInteger(v) && v > 0 ? v : null;
  if (typeof v !== "string" || !/^\d{1,9}$/.test(v.trim())) return null;
  const n = Number(v.trim());
  return n > 0 ? n : null;
}

/** A scanned box goes on a shelf. A printer slot holds one loaded spool: load it from its page. */
function checkShelf(db: DbLike, locationId: number | null): void {
  if (locationId === null) return;
  const loc = getLocation(db, locationId);
  if (!loc) throw new InventoryError("invalid", "That location doesn't exist anymore.", "locationId");
  if (loc.archivedAt) throw new InventoryError("invalid", `${loc.name} is archived.`, "locationId");
  if (loc.amsUnitId !== null) {
    throw new InventoryError("invalid", `${loc.name} is a printer slot. Put the box on a shelf, then load it from its page.`, "locationId");
  }
}

/**
 * Adds 1-100 new sealed spools of the scanned product: received today, the typed price per
 * spool, the chosen shelf. The shelf becomes the sticky default (blank clears it), like the add
 * form. Same codes, "initial" usage events and product rules as every other add (createSpools).
 */
export function addScannedSpools(
  db: DbLike,
  f: ScanAddFields,
  now: Date = new Date(),
  actorMemberId: number | null = null,
): Spool[] {
  const locationId = parseLocationId(f.locationId);
  const created = db.transaction(
    (tx) => {
      checkShelf(tx, locationId);
      return createSpools(
        tx,
        {
          productId: f.productId as string | number,
          quantity: f.quantity as string | number | undefined,
          status: "sealed",
          pricePaidCents: f.pricePaidCents as string | number | undefined,
          locationId,
          receivedAt: now,
          batchNumber: f.batchNumber as string | undefined,
        },
        now,
        actorMemberId,
      );
    },
    { behavior: "immediate" },
  );
  rememberStickyDefaults(db, { locationId });
  return created;
}

/** Raw catalog confirm-sheet fields: the scanned payload, the chosen color, then the add fields. */
export interface CatalogScanAddFields extends Omit<ScanAddFields, "productId"> {
  raw: unknown;
  format?: unknown;
  catalogItemId: unknown;
  /** "spool" | "refill": only used when the GTIN doesn't say. */
  packFormat?: unknown;
  /**
   * "Mark received": comma-separated ids of the owner's ordered spools of the product this color
   * materializes into. Given: those spools are flipped to sealed instead of adding new ones.
   */
  receiveSpoolIds?: unknown;
  /**
   * Opened from the known sheet's packaging switch: the id of the barcode saved for the other
   * packaging of this color. It is released first (see releaseCatalogPin).
   */
  repointBarcodeId?: unknown;
  /** With repointBarcodeId: "1" = the code is on both boxes, never pin it (every scan asks). */
  bothPackagings?: unknown;
}

export interface CatalogScanAddResult {
  product: Product;
  /** Null when the GTIN is listed for both a spool and a refill (the code isn't pinned to one product). */
  barcode: Barcode | null;
  spools: Spool[];
  /** True when ordered spools were marked received instead of new ones being added. */
  received: boolean;
}

function parseCatalogItemId(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,9}$/.test(v.trim()) ? Number(v.trim()) : NaN;
  if (!Number.isSafeInteger(n) || n <= 0) throw new InventoryError("invalid", "Pick the color on the box.", "catalogItemId");
  return n;
}

/**
 * The catalog confirm sheet's Add (a scanned box whose GTIN the catalog knows): in ONE IMMEDIATE
 * transaction, materialize the chosen color into the owner's product, save the barcode for it (source
 * "seeded", verified now: the owner just confirmed the match) and add 1-100 sealed spools received
 * today on the chosen shelf. Any failure rolls all of it back. The next scan of the code is a
 * plain known barcode, also when the GTIN didn't say spool or refill (the owner's choice is saved);
 * only a GTIN listed for both packagings is left unsaved and asks again. The shelf becomes the sticky default, like addScannedSpools.
 *
 * With `receiveSpoolIds` (the color is already the owner's product and has spools on order), those
 * ordered spools are marked received instead; every one must be of the materialized product.
 *
 * With `repointBarcodeId` (the known sheet's "It's a refill, not a spool"), the code saved for the
 * other packaging is released first in the same transaction: it is then saved for this packaging,
 * or with `bothPackagings` left unsaved for good (every scan asks).
 */
export function addCatalogScannedSpools(
  db: DbLike,
  f: CatalogScanAddFields,
  now: Date = new Date(),
  actorMemberId: number | null = null,
): CatalogScanAddResult {
  const locationId = parseLocationId(f.locationId);
  const catalogItemId = parseCatalogItemId(f.catalogItemId);
  if (typeof f.raw !== "string") throw new InventoryError("invalid", "Scan or type a code.", "raw");
  const format = typeof f.format === "string" && f.format.trim() ? f.format.trim() : null;
  const packFormat = f.packFormat === "refill" ? "refill" : "spool";
  const receiveIds = typeof f.receiveSpoolIds === "string" ? f.receiveSpoolIds.trim() : "";
  const repointRaw = typeof f.repointBarcodeId === "string" ? f.repointBarcodeId.trim() : f.repointBarcodeId;
  const repointBarcodeId =
    typeof repointRaw === "number" ? repointRaw : typeof repointRaw === "string" && /^\d{1,9}$/.test(repointRaw) ? Number(repointRaw) : null;
  if (repointRaw !== undefined && repointRaw !== "" && repointBarcodeId === null) {
    throw new InventoryError("invalid", "That barcode changed since the scan. Scan the box again.", "raw");
  }
  const bothPackagings = f.bothPackagings === true || f.bothPackagings === "1" || f.bothPackagings === "on";
  const result = db.transaction(
    (tx) => {
      checkShelf(tx, locationId);
      if (repointBarcodeId !== null) {
        releaseCatalogPin(tx, { raw: f.raw as string, format, catalogItemId, barcodeId: repointBarcodeId, bothPackagings });
      }
      const { product, barcode } = materializeScannedCatalogItem(tx, { raw: f.raw as string, format, catalogItemId, packFormat }, now);
      if (receiveIds) {
        const received = markOrderedSpoolsReceived(tx, { spoolIds: receiveIds, receivedAt: now, locationId }, now);
        if (received.some((s) => s.productId !== product.id)) {
          throw new InventoryError("invalid", "Those spools are for a different product. Scan the box again.", "spoolIds");
        }
        return { product, barcode, spools: received, received: true };
      }
      const spools = createSpools(
        tx,
        {
          productId: product.id,
          quantity: f.quantity as string | number | undefined,
          status: "sealed",
          pricePaidCents: f.pricePaidCents as string | number | undefined,
          locationId,
          receivedAt: now,
          batchNumber: f.batchNumber as string | undefined,
        },
        now,
        actorMemberId,
      );
      return { product, barcode, spools, received: false };
    },
    { behavior: "immediate" },
  );
  rememberStickyDefaults(db, { locationId });
  return result;
}

/** Raw "Mark received" fields. */
export interface ScanReceiveFields {
  productId: unknown;
  /** Comma-separated ids of the ordered spools to flip, oldest first. */
  spoolIds: unknown;
  locationId?: unknown;
}

/**
 * Flips spools on order to sealed (received now) and puts them on the chosen shelf. Every spool
 * must be of the scanned product, so a stale sheet can't receive something else. The shelf becomes
 * the sticky default.
 */
export function receiveScannedSpools(db: DbLike, f: ScanReceiveFields, now: Date = new Date()): Spool[] {
  const locationId = parseLocationId(f.locationId);
  const productId = typeof f.productId === "string" ? Number(f.productId) : f.productId;
  const received = db.transaction(
    (tx) => {
      checkShelf(tx, locationId);
      const spools = markOrderedSpoolsReceived(
        tx,
        { spoolIds: f.spoolIds as string | number[], receivedAt: now, locationId },
        now,
      );
      if (spools.some((s) => s.productId !== productId)) {
        throw new InventoryError("invalid", "Those spools are for a different product. Scan the box again.", "spoolIds");
      }
      return spools;
    },
    { behavior: "immediate" },
  );
  rememberStickyDefaults(db, { locationId });
  return received;
}
