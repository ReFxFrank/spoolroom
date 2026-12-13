/**
 * Turning catalog rows into the owner's products ("materialize") and linking their existing products to
 * catalog rows. Server-only, synchronous, db first, throws InventoryError.
 *
 * - A catalog row becomes a product only on use. The product's identity is
 *   (data_source, source_ref = "<catalog source_ref>|<format>|<net grams>") on products_source_uq,
 *   so materializing twice returns the same product. Re-imports never touch products: once a
 *   product exists, the owner's edits win by construction.
 * - The brand is found case-insensitively by name (the owner's "Bambu Lab") or created. The Bambu Lab
 *   brand gets BAMBU_GTIN_PREFIXES merged into its barcode prefixes.
 * - ams_hex is never set from catalog data (the catalog hex is a marketing hex, not what the AMS
 *   reports). A Bambu color code is only written for Bambu rows with an exact 5-digit code.
 */
import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { brands, products, type Brand, type Product } from "@/db/schema/inventory";
import { brandMatchKey } from "./sources/normalize";
import { catalogItems, type CatalogItemRow } from "@/db/schema/catalog";
import { findBrandByName, mergeBrandPrefixes } from "@/lib/inventory/brands";
import { assertId, parseInput, type DbLike } from "@/lib/inventory/db";
import { InventoryError, isUniqueViolation } from "@/lib/inventory/errors";
import { MAX_WEIGHT_G } from "@/lib/inventory/weights";
import {
  BAMBU_BRAND_KEY,
  BAMBU_BRAND_NAME,
  isBambuColorCode,
  looseKey,
  productColorHexes,
  productSourceRef,
  rgbOnly,
  sourceRank,
  swatchableHex,
} from "./normalize";
import { fillStoreLinkOnCreate } from "./store-links";
import { BAMBU_GTIN_PREFIXES, CATALOG_SOURCE_TO_DATA_SOURCE, type CatalogFormat } from "./types";

/** Net grams assumed when neither the scan nor the catalog knows the size. */
export const DEFAULT_NET_WEIGHT_G = 1000;

export const materializeInputSchema = z.object({
  catalogItemId: z.number({ error: "Pick a color." }).int().positive("Pick a color."),
  format: z.enum(["spool", "refill"], { error: "Pick spool or refill." }),
  netWeightG: z
    .number({ error: "Enter the net weight in grams." })
    .positive("Net weight must be more than 0 g.")
    .max(MAX_WEIGHT_G, `That's more than ${MAX_WEIGHT_G / 1000} kg. Check the number.`)
    .nullable()
    .optional(),
});
export type MaterializeInput = z.input<typeof materializeInputSchema>;

function isBambuItem(item: CatalogItemRow): boolean {
  return item.source === "bambustudio" || item.brandKey === BAMBU_BRAND_KEY;
}

function requireItem(db: DbLike, id: number): CatalogItemRow {
  const item = db.select().from(catalogItems).where(eq(catalogItems.id, id)).get();
  if (!item) throw new InventoryError("not_found", "That catalog color isn't available any more. Search again.");
  return item;
}

/**
 * The owner's brand for a catalog brand name: the same name case-insensitively, else one whose loose
 * key matches (alphanumerics plus the importers' alias table: "eSUN" == "eSUN 3D", "Rosa3D" ==
 * "ROSA3D Filaments", "Bambu" == "Bambu Lab"). Archived brands count (re-using beats a duplicate).
 */
export function findOwnBrand(db: DbLike, catalogBrandName: string): Brand | null {
  const exact = findBrandByName(db, catalogBrandName);
  if (exact) return exact;
  const key = brandMatchKey(catalogBrandName);
  if (!key) return null;
  const all = db.select().from(brands).all();
  return all.find((b) => !b.archivedAt && brandMatchKey(b.name) === key) ?? all.find((b) => brandMatchKey(b.name) === key) ?? null;
}

/** The owner's brand for the catalog row (see findOwnBrand), created when missing. Bambu gets its GTIN blocks. */
function ensureBrand(db: DbLike, item: CatalogItemRow): Brand {
  const bambu = isBambuItem(item);
  let brand = findOwnBrand(db, item.brandName) ?? (bambu ? findOwnBrand(db, BAMBU_BRAND_NAME) : null);
  if (!brand) {
    try {
      brand = db
        .insert(brands)
        .values({
          name: (bambu ? BAMBU_BRAND_NAME : item.brandName).slice(0, 120),
          barcodePrefixes: bambu ? [...BAMBU_GTIN_PREFIXES] : [],
          dataSource: CATALOG_SOURCE_TO_DATA_SOURCE[item.source],
        })
        .returning()
        .get();
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      brand = findBrandByName(db, item.brandName);
      if (!brand) throw e;
    }
  }
  return bambu ? mergeBrandPrefixes(db, brand.id, BAMBU_GTIN_PREFIXES) : brand;
}

/** Catalog facts as product columns. Never ams_hex. */
function productFacts(item: CatalogItemRow, format: CatalogFormat | "bulk") {
  const bambu = isBambuItem(item);
  return {
    line: item.line,
    // RGB only: the product form, swatches and labels work in "#RRGGBB". A fully transparent hex
    // ("#00000000" for clear filaments) is no color at all, so the product gets no hex.
    storeHex: rgbOnly(swatchableHex(item.hex)),
    colorHexes: productColorHexes(item.hexes),
    bambuColorCode: bambu && isBambuColorCode(item.makerCode) ? item.makerCode : null,
    bambuFilamentId: item.bambuFilamentId ? item.bambuFilamentId.slice(0, 20) : null,
    // A refill has no spool of its own: its empty weight is the reusable spool's, weighed separately.
    emptySpoolWeightG: format === "spool" ? item.emptySpoolWeightG : null,
    density: item.density,
    nozzleTempMinC: item.nozzleTempMinC,
    nozzleTempMaxC: item.nozzleTempMaxC,
    bedTempMinC: item.bedTempMinC,
    bedTempMaxC: item.bedTempMaxC,
    sourceUrl: item.sourceUrl,
  };
}

function findBySourceRef(db: DbLike, dataSource: Product["dataSource"], sourceRef: string): Product | null {
  return (
    db
      .select()
      .from(products)
      .where(and(eq(products.dataSource, dataSource), eq(products.sourceRef, sourceRef)))
      .get() ?? null
  );
}

/**
 * True when the owner's hand-made product is the same color as the catalog row: the same 5-digit
 * Bambu color code (Bambu rows), else the same color name plus the same line (both have one) or,
 * with no line on either side, the same material. A product whose Bambu code differs never matches.
 */
function sameColor(p: Product, item: CatalogItemRow): boolean {
  const bambuCode = isBambuItem(item) && isBambuColorCode(item.makerCode) ? item.makerCode : null;
  if (bambuCode && isBambuColorCode(p.bambuColorCode)) return p.bambuColorCode === bambuCode;
  if (looseKey(p.colorName) !== looseKey(item.colorName)) return false;
  const pLine = looseKey(p.line);
  const iLine = looseKey(item.line);
  if (pLine && iLine) return pLine === iLine;
  if (!pLine && !iLine) return looseKey(p.material) === looseKey(item.material);
  // One side has a line: accept when the product's line or material names the catalog line.
  return pLine ? pLine === iLine : looseKey(p.material) === iLine;
}

/**
 * The owner's hand-made product of the same color (see sameColor): same brand, same packaging and
 * weight, not archived, not linked to anything. Used only when exactly one matches, so scanning a
 * box of a color the owner entered by hand in Phase 1 adopts that product instead of duplicating it.
 */
function findManualTwin(db: DbLike, brandId: number, item: CatalogItemRow, format: CatalogFormat, net: number): Product | null {
  const rows = db
    .select()
    .from(products)
    .where(
      and(
        eq(products.brandId, brandId),
        eq(products.format, format),
        eq(products.dataSource, "manual"),
        isNull(products.sourceRef),
        isNull(products.archivedAt),
      ),
    )
    .all()
    .filter((p) => Math.abs(p.netWeightG - net) < 1 && sameColor(p, item));
  return rows.length === 1 ? rows[0] : null;
}

/**
 * The product a catalog color would materialize into, without creating anything: the product
 * already made from it (same source_ref), else the single hand-made twin. Null when there is none
 * (Add would create one). May be archived. Used by the scan and receive sheets to show "In your
 * catalog" per packaging and offer the product's ordered spools.
 */
export function findCatalogProduct(
  db: DbLike,
  catalogItemId: number,
  format: CatalogFormat,
  netWeightG: number | null,
): Product | null {
  const item = db.select().from(catalogItems).where(eq(catalogItems.id, catalogItemId)).get();
  if (!item) return null;
  const net = netWeightG ?? item.defaultNetWeightG ?? DEFAULT_NET_WEIGHT_G;
  const existing = findBySourceRef(db, CATALOG_SOURCE_TO_DATA_SOURCE[item.source], productSourceRef(item.sourceRef, format, net));
  if (existing) return existing;
  const brand = findOwnBrand(db, item.brandName) ?? (isBambuItem(item) ? findOwnBrand(db, BAMBU_BRAND_NAME) : null);
  return brand ? findManualTwin(db, brand.id, item, format, net) : null;
}

/** Fills only the facts the owner's product lacks, and links it when it's a manual product without a source. */
function linkInTx(db: DbLike, product: Product, item: CatalogItemRow): Product {
  const facts = productFacts(item, product.format);
  const patch: Partial<typeof products.$inferInsert> = {};
  if (!product.line || !product.line.trim()) {
    if (facts.line) patch.line = facts.line;
  }
  if (!product.storeHex && facts.storeHex) patch.storeHex = facts.storeHex;
  // Multi-color hexes only when they agree with the product's own swatch hex (or it has none).
  if (
    !(product.colorHexes ?? []).length &&
    facts.colorHexes.length &&
    (!product.storeHex || product.storeHex.toUpperCase() === facts.colorHexes[0])
  ) {
    patch.colorHexes = facts.colorHexes;
  }
  if (!product.bambuColorCode && facts.bambuColorCode) patch.bambuColorCode = facts.bambuColorCode;
  if (!product.bambuFilamentId && facts.bambuFilamentId) patch.bambuFilamentId = facts.bambuFilamentId;
  if (product.emptySpoolWeightG === null && facts.emptySpoolWeightG !== null) patch.emptySpoolWeightG = facts.emptySpoolWeightG;
  if (product.density === null && facts.density !== null) patch.density = facts.density;
  // Temperature pairs only as a pair, so the min <= max CHECK always holds.
  if (product.nozzleTempMinC === null && product.nozzleTempMaxC === null) {
    if (facts.nozzleTempMinC !== null) patch.nozzleTempMinC = facts.nozzleTempMinC;
    if (facts.nozzleTempMaxC !== null) patch.nozzleTempMaxC = facts.nozzleTempMaxC;
  }
  if (product.bedTempMinC === null && product.bedTempMaxC === null) {
    if (facts.bedTempMinC !== null) patch.bedTempMinC = facts.bedTempMinC;
    if (facts.bedTempMaxC !== null) patch.bedTempMaxC = facts.bedTempMaxC;
  }
  if (!product.sourceUrl && facts.sourceUrl) patch.sourceUrl = facts.sourceUrl;

  if (product.dataSource === "manual" && product.sourceRef === null) {
    const dataSource = CATALOG_SOURCE_TO_DATA_SOURCE[item.source];
    const sourceRef = productSourceRef(item.sourceRef, product.format, product.netWeightG);
    const other = findBySourceRef(db, dataSource, sourceRef);
    if (other && other.id !== product.id) {
      throw new InventoryError(
        "conflict",
        "Another product is already linked to this catalog color in the same size. Open that one instead.",
      );
    }
    patch.dataSource = dataSource;
    patch.sourceRef = sourceRef;
  }
  const linked = Object.keys(patch).length === 0 ? product : db.update(products).set(patch).where(eq(products.id, product.id)).returning().get()!;
  return fillStoreLinkOnCreate(db, linked, { fresh: false });
}

/**
 * The product for a catalog color in one packaging, created on first use. Idempotent: the same
 * input returns the same product. Runs in an IMMEDIATE transaction (a savepoint inside a caller's
 * transaction, so the scan flow can materialize, save the barcode and add spools atomically).
 * Stale catalog rows can still be materialized (their facts are kept). The product returned may be
 * archived (the owner archived it earlier): callers check archivedAt.
 */
export function materializeCatalogItem(db: DbLike, input: MaterializeInput, now: Date = new Date()): Product {
  void now; // timestamps come from SQL defaults; kept for a uniform service signature
  const v = parseInput(materializeInputSchema, input);
  return db.transaction(
    (tx) => {
      const item = requireItem(tx, v.catalogItemId);
      const net = v.netWeightG ?? item.defaultNetWeightG ?? DEFAULT_NET_WEIGHT_G;
      const dataSource = CATALOG_SOURCE_TO_DATA_SOURCE[item.source];
      const sourceRef = productSourceRef(item.sourceRef, v.format, net);
      const existing = findBySourceRef(tx, dataSource, sourceRef);
      if (existing) return existing;

      const brand = ensureBrand(tx, item);
      const twin = findManualTwin(tx, brand.id, item, v.format, net);
      if (twin) return linkInTx(tx, twin, item);

      const created = tx
        .insert(products)
        .values({
          brandId: brand.id,
          material: item.material,
          colorName: item.colorName,
          ...productFacts(item, v.format),
          amsHex: null,
          diameterMm: item.diameterMm ?? 1.75,
          netWeightG: net,
          format: v.format,
          dataSource,
          sourceRef,
        })
        .returning()
        .get();
      return fillStoreLinkOnCreate(tx, created, { fresh: true });
    },
    { behavior: "immediate" },
  );
}

/**
 * Links one of the owner's products to a catalog color: fills only the facts the product lacks (never
 * overwrites, never ams_hex) and sets data_source / source_ref only when the product is manual
 * with no source_ref. Throws conflict when another product already holds that link.
 */
export function linkProductToCatalog(db: DbLike, productId: number, catalogItemId: number, now: Date = new Date()): Product {
  void now;
  assertId(productId, "Product");
  assertId(catalogItemId, "Catalog color");
  return db.transaction(
    (tx) => {
      const product = tx.select().from(products).where(eq(products.id, productId)).get();
      if (!product) throw new InventoryError("not_found", "That product doesn't exist.");
      const item = requireItem(tx, catalogItemId);
      return linkInTx(tx, product, item);
    },
    { behavior: "immediate" },
  );
}

export interface ProductLinkSuggestion {
  productId: number;
  catalogItemId: number;
  reason: string;
}

/**
 * The owner's unlinked products (manual, no source_ref, not archived) that match exactly one catalog
 * color of the same brand: by Bambu color code, else by line + color name, else (no line) by
 * material + color name. Ambiguous matches are left out; the owner links those by hand.
 */
export function suggestProductLinks(db: DbLike): ProductLinkSuggestion[] {
  const mine = db
    .select({ product: products, brandName: brands.name })
    .from(products)
    .innerJoin(brands, eq(products.brandId, brands.id))
    .where(and(eq(products.dataSource, "manual"), isNull(products.sourceRef), isNull(products.archivedAt)))
    .all();
  if (!mine.length) return [];
  // Brands match loosely ("eSUN" == "eSUN 3D"): catalog brand keys grouped by their match key.
  const wanted = new Set(mine.map((m) => brandMatchKey(m.brandName)));
  const catalogBrandKeys = db
    .selectDistinct({ key: catalogItems.brandKey, name: catalogItems.brandName })
    .from(catalogItems)
    .where(isNull(catalogItems.staleAt))
    .all()
    .filter((r) => wanted.has(brandMatchKey(r.name)));
  const keys = [...new Set(catalogBrandKeys.map((r) => r.key))];
  const items = keys.length
    ? db
        .select()
        .from(catalogItems)
        .where(and(inArray(catalogItems.brandKey, keys), isNull(catalogItems.staleAt)))
        .all()
    : [];
  const byBrand = new Map<string, CatalogItemRow[]>();
  for (const it of items) {
    const k = brandMatchKey(it.brandName);
    const list = byBrand.get(k);
    if (list) list.push(it);
    else byBrand.set(k, [it]);
  }
  const taken = new Set(
    db
      .select({ dataSource: products.dataSource, sourceRef: products.sourceRef })
      .from(products)
      .all()
      .filter((r) => r.sourceRef)
      .map((r) => `${r.dataSource}\u0000${r.sourceRef}`),
  );

  const out: ProductLinkSuggestion[] = [];
  for (const { product: p, brandName } of mine) {
    const candidates = byBrand.get(brandMatchKey(brandName)) ?? [];
    const color = looseKey(p.colorName);
    const line = looseKey(p.line);
    const material = looseKey(p.material);
    const tiers: { tier: number; item: CatalogItemRow; reason: string }[] = [];
    for (const it of candidates) {
      if (isBambuColorCode(p.bambuColorCode) && it.makerCode === p.bambuColorCode) {
        tiers.push({ tier: 3, item: it, reason: `Same color code ${p.bambuColorCode}` });
      } else if (looseKey(it.colorName) === color) {
        if (line && looseKey(it.line) === line) tiers.push({ tier: 2, item: it, reason: "Same line and color name" });
        else if (!line && looseKey(it.material) === material) {
          tiers.push({ tier: 1, item: it, reason: "Same material and color name" });
        }
      }
    }
    if (!tiers.length) continue;
    tiers.sort((a, b) => b.tier - a.tier || sourceRank(a.item.source) - sourceRank(b.item.source) || a.item.id - b.item.id);
    const best = tiers[0];
    const rivals = tiers.filter((t) => t.tier === best.tier && t.item.source === best.item.source);
    if (rivals.length > 1) continue;
    const ref = `${CATALOG_SOURCE_TO_DATA_SOURCE[best.item.source]}\u0000${productSourceRef(best.item.sourceRef, p.format, p.netWeightG)}`;
    if (taken.has(ref)) continue;
    out.push({ productId: p.id, catalogItemId: best.item.id, reason: best.reason });
  }
  return out.sort((a, b) => a.productId - b.productId);
}
