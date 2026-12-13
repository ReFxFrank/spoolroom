// The scan resolution chain (build brief, "Intake: scan to add"): spool label -> the owner's own
// barcode -> catalog GTIN (Phase 3) -> unknown barcode (brand guess + suggestions) -> not a product.
import "server-only";
import { and, asc, desc, eq, isNull, max } from "drizzle-orm";
import { barcodes, brands, locations, products, spools, type Barcode, type BarcodeSymbology } from "@/db/schema/inventory";
import { findCatalogByGtin } from "@/lib/catalog/query";
import type { CatalogGtinMatch } from "@/lib/catalog/types";
import { parseInput, type DbLike } from "@/lib/inventory/db";
import type { ProductPickerItem } from "@/lib/inventory/product-search";
import { lastPricePaidCents } from "@/lib/inventory/products";
import { selectSpoolItems, type SpoolListItem } from "@/lib/inventory/queries";
import { getSettings } from "@/lib/inventory/settings";
import type { NormalizedRetailCode } from "./gtin";
import { findBarcodeRows, productWithBrand, toPickerItem } from "./lookup";
import { classifyScan, type ClassifyOptions, type ScanClassification } from "./payload";
import { guessBrandForCode, prefixCandidate, type BrandGuess } from "./prefixes";
import { scanInputSchema } from "./schemas";

/** The product a known barcode points at: picker fields plus what the confirm sheet needs. */
export interface ScanProduct extends ProductPickerItem {
  brandId: number;
  brand: { id: number; name: string };
  format: "spool" | "refill" | "bulk";
  defaultPriceCents: number | null;
  /** Archived products can't get new spools until unarchived (createSpools refuses them). */
  archived: boolean;
}

/** Prefill for the confirm sheet. */
export interface ConfirmDefaults {
  quantity: number;
  /** Last price paid for this product, else its default price. */
  pricePaidCents: number | null;
  /** Sticky vendor, else the default vendor setting. */
  vendor: string | null;
  /** Sticky location when it still exists and isn't archived. */
  locationId: number | null;
  currency: string;
}

export type ScanResolution =
  | { kind: "spool"; code: string; spool: SpoolListItem }
  | { kind: "spool_not_found"; code: string }
  | {
      kind: "known";
      /** Canonical stored code and its human form. */
      code: string;
      display: string;
      product: ScanProduct;
      barcode: Barcode;
      /** The mapping came from a seed and nobody has confirmed it yet: ask before trusting it. */
      needsConfirmation: boolean;
      /** Spools of this product still "ordered", oldest first. Non-empty: offer "Mark received" first. */
      orderedSpools: SpoolListItem[];
      lastPricePaidCents: number | null;
      defaults: ConfirmDefaults;
    }
  | {
      /**
       * Not one of the owner's barcodes, but the catalog lists it (an Open Filament Database GTIN).
       * Several candidates are normal (rebadged products share a GTIN): the owner picks one. Tapping
       * Add materializes the color, saves the barcode (verified) and adds the spools at once.
       */
      kind: "catalog";
      code: string;
      display: string;
      symbology: BarcodeSymbology;
      retail: NormalizedRetailCode;
      /** Source trust order, at least one. */
      candidates: CatalogGtinMatch[];
      defaults: ConfirmDefaults;
    }
  | {
      kind: "unknown";
      /** Canonical code to learn and its human form. */
      code: string;
      display: string;
      symbology: BarcodeSymbology;
      retail: NormalizedRetailCode;
      /** The scan looked like a GTIN but its check digit is wrong: warn before learning it. */
      invalidCheckDigit: boolean;
      /**
       * A brand whose barcode prefixes match the GTIN (longest prefix wins; any brand), else Bambu
       * Lab by its GTIN blocks (id null when the owner has no Bambu Lab brand yet).
       */
      brandGuess: BrandGuess | null;
      /** First 7 digits of a GTIN-13 the learn sheet may offer to remember for the chosen brand. */
      prefixCandidate: string | null;
      /** Up to 5 products of the guessed brand, most recently used first. */
      suggestions: ProductPickerItem[];
    }
  | { kind: "not_a_product"; type: "url" | "text"; value: string };

export interface ResolveOptions extends ClassifyOptions {
  /** Max suggestions for an unknown code (default 5). */
  suggestionLimit?: number;
}

/**
 * Resolves one scanned or typed payload. `format` is the decoder's format name (any spelling) or
 * omitted for typed / wedge input. Throws InventoryError("invalid", field "raw") for blank or
 * over-long input.
 *
 * Barcodes are looked up by every equivalent spelling in any symbology (a UPC-A saved as 12
 * digits still matches the same box read as EAN-13). A hit stamps lastSeenAt. A hit on a
 * "seeded-unverified" mapping stays unverified: only confirmBarcode (the user saying "yes, that's
 * it") verifies it, and `needsConfirmation` tells the UI to ask.
 *
 * A loosely spelled bare spool code ("S12345", "s42": typed, QR or Data Matrix) with no such
 * spool falls back to a product code, so a third-party SKU shaped like a spool code can still be
 * learned. The strict "S-0042" and label URLs stay "spool_not_found".
 */
export function resolveScan(
  db: DbLike,
  raw: string,
  format: string | null | undefined,
  opts: ResolveOptions,
  now: Date = new Date(),
): ScanResolution {
  const v = parseInput(scanInputSchema, { raw, format });
  const c = classifyScan(v.raw, v.format, opts);
  if (c.type === "spool_label") {
    const spool = selectSpoolItems(db, eq(spools.code, c.code))[0];
    if (spool) return { kind: "spool", code: c.code, spool };
    const strict = classifyScan(v.raw, v.format, { ...opts, strictSpoolCodes: true });
    if (strict.type === "spool_label") return { kind: "spool_not_found", code: c.code };
    return resolveClassified(db, strict, opts, now);
  }
  return resolveClassified(db, c, opts, now);
}

function resolveClassified(db: DbLike, c: ScanClassification, opts: ResolveOptions, now: Date): ScanResolution {
  switch (c.type) {
    case "invalid":
      // The schema already refuses these; kept for exhaustiveness.
      return { kind: "not_a_product", type: "text", value: "" };
    case "url":
      return { kind: "not_a_product", type: "url", value: c.url };
    case "text":
      return { kind: "not_a_product", type: "text", value: c.text };
    case "spool_label": {
      const spool = selectSpoolItems(db, eq(spools.code, c.code))[0];
      return spool ? { kind: "spool", code: c.code, spool } : { kind: "spool_not_found", code: c.code };
    }
    case "retail": {
      const { type: _type, ...retail } = c;
      void _type;
      return resolveRetail(db, retail, opts, now);
    }
  }
}

function resolveRetail(db: DbLike, retail: NormalizedRetailCode, opts: ResolveOptions, now: Date): ScanResolution {
  const display = retail.kind === "gtin" ? retail.display : retail.code;
  const hit = findBarcodeRows(db, retail)[0];
  const found = hit ? productWithBrand(db, hit.productId) : null;
  if (hit && found) {
    const barcode = db
      .update(barcodes)
      .set({ lastSeenAt: now })
      .where(eq(barcodes.id, hit.id))
      .returning()
      .get()!;
    const { product, brand } = found;
    const lastPrice = lastPricePaidCents(db, product.id);
    return {
      kind: "known",
      code: retail.code,
      display,
      product: {
        ...toPickerItem(product, brand.name),
        brandId: brand.id,
        brand: { id: brand.id, name: brand.name },
        format: product.format,
        defaultPriceCents: product.defaultPriceCents,
        archived: product.archivedAt !== null,
      },
      barcode,
      needsConfirmation: barcode.source === "seeded-unverified" && barcode.verifiedAt === null,
      orderedSpools: orderedSpoolsOf(db, product.id),
      lastPricePaidCents: lastPrice,
      defaults: confirmDefaults(db, lastPrice ?? product.defaultPriceCents),
    };
  }

  const candidates = retail.kind === "gtin" ? findCatalogByGtin(db, retail.code) : [];
  if (candidates.length > 0) {
    return {
      kind: "catalog",
      code: retail.code,
      display,
      symbology: retail.storedSymbology,
      retail,
      candidates,
      defaults: confirmDefaults(db, null),
    };
  }

  const brandGuess = guessBrandForCode(db, retail);
  return {
    kind: "unknown",
    code: retail.code,
    display,
    symbology: retail.storedSymbology,
    retail,
    invalidCheckDigit: retail.kind === "other" && retail.invalidCheckDigit === true,
    brandGuess,
    prefixCandidate: prefixCandidate(retail),
    suggestions: brandGuess?.id ? brandSuggestions(db, brandGuess.id, opts.suggestionLimit ?? 5) : [],
  };
}

/** Spools of a product still "ordered", oldest first ("Mark received" offers them). */
export function orderedSpoolsOf(db: DbLike, productId: number): SpoolListItem[] {
  return selectSpoolItems(db, and(eq(spools.productId, productId), eq(spools.status, "ordered"))).sort(
    (a, b) =>
      (a.orderedAt ?? a.createdAt).getTime() - (b.orderedAt ?? b.createdAt).getTime() || a.seq - b.seq,
  );
}

function confirmDefaults(db: DbLike, pricePaidCents: number | null): ConfirmDefaults {
  const settings = getSettings(db);
  const sticky = settings.sticky_defaults;
  let locationId: number | null = null;
  if (sticky.locationId) {
    const loc = db.select().from(locations).where(eq(locations.id, sticky.locationId)).get();
    if (loc && !loc.archivedAt) locationId = loc.id;
  }
  return {
    quantity: 1,
    pricePaidCents,
    vendor: sticky.vendor ?? (settings.default_vendor.trim() || null),
    locationId,
    currency: settings.currency,
  };
}

/** Brand guessing lives in ./prefixes (shared with prefix learning); re-exported for callers. */
export { guessBrand } from "./prefixes";

/** Non-archived products of a brand, most recently used (newest spool) first, then newest product. */
export function brandSuggestions(db: DbLike, brandId: number, limit = 5): ProductPickerItem[] {
  const lastUsed = db
    .select({ productId: spools.productId, last: max(spools.createdAt).as("last_used") })
    .from(spools)
    .groupBy(spools.productId)
    .as("last_used_q");
  const rows = db
    .select({ product: products, brandName: brands.name, last: lastUsed.last })
    .from(products)
    .innerJoin(brands, eq(products.brandId, brands.id))
    .leftJoin(lastUsed, eq(lastUsed.productId, products.id))
    .where(and(eq(products.brandId, brandId), isNull(products.archivedAt)))
    .orderBy(asc(isNull(lastUsed.last)), desc(lastUsed.last), desc(products.id))
    .limit(limit)
    .all();
  return rows.map(({ product, brandName }) => toPickerItem(product, brandName));
}
