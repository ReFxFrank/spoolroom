// Products (buyable SKUs): CRUD, duplicate-and-change-color, staples, picker data.
import "server-only";
import { and, asc, count, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import {
  barcodes,
  brands,
  products,
  purchases,
  reorderRules,
  spools,
  type Barcode,
  type Brand,
  type Product,
  type ReorderRule,
} from "@/db/schema/inventory";
import { fillStoreLinkOnCreate } from "@/lib/catalog/store-links";
import { findOrCreateBrand, getBrand } from "./brands";
import { filamentType, filamentTypeKey } from "./filament-type";
import { colorFamilyOf, type ColorFamily } from "./color-family";
import { definedOnly, parseInput, type DbLike } from "./db";
import { InventoryError } from "./errors";
import { MAX_STAPLE_RULE_DAYS, STAPLE_DAYS_MESSAGE } from "@/lib/shopping/logic";
import {
  buildProductSearchText,
  foldText,
  matchProducts,
  productLabel,
  type ProductPickerItem,
} from "./product-search";
import { emptyCounts, selectSpoolItems, stockByProduct, type SpoolListItem, type StockSummary } from "./queries";
import {
  productInputSchema,
  productUpdateSchema,
  type ProductInput,
  type ProductUpdateInput,
} from "./schemas";
import { emptySpoolWeightSource, resolveEmptySpoolWeight } from "./weights";

export interface ProductListItem extends Product, StockSummary {
  brandName: string;
  label: string;
  colorFamily: ColorFamily;
  isStaple: boolean;
  minSealed: number | null;
}

export interface ProductListFilters {
  q?: string;
  brandId?: number;
  material?: string;
  includeArchived?: boolean;
}

export function listProducts(db: DbLike, filters: ProductListFilters = {}): ProductListItem[] {
  const conds = [];
  if (!filters.includeArchived) conds.push(isNull(products.archivedAt));
  if (filters.brandId) conds.push(eq(products.brandId, filters.brandId));
  const rows = db
    .select({ product: products, brandName: brands.name })
    .from(products)
    .innerJoin(brands, eq(products.brandId, brands.id))
    .where(conds.length ? and(...conds) : undefined)
    .all();
  const stock = stockByProduct(db);
  const rules = new Map(db.select().from(reorderRules).all().map((r) => [r.productId, r]));
  let items: ProductListItem[] = rows.map(({ product, brandName }) => {
    const rule = rules.get(product.id);
    return {
      ...product,
      ...(stock.get(product.id) ?? { counts: emptyCounts(), inStock: 0, gramsOnHand: 0 }),
      brandName,
      label: productLabel({ brandName, line: product.line, material: product.material, colorName: product.colorName }),
      colorFamily: colorFamilyOf(product.storeHex, product.colorHexes),
      isStaple: Boolean(rule?.staple),
      minSealed: rule ? rule.minSealed : null,
    };
  });
  items.sort((a, b) => a.label.localeCompare(b.label) || a.id - b.id);
  if (filters.q && filters.q.trim()) {
    const keyed = items.map((item) => ({
      item,
      label: item.label,
      bambuColorCode: item.bambuColorCode,
      searchText: buildProductSearchText(item),
    }));
    items = matchProducts(keyed, filters.q).map((k) => k.item);
  }
  // Filament type, not the raw material: PLA Matte is its own group (filament-type.ts).
  if (filters.material) {
    const want = filamentTypeKey(filters.material);
    items = items.filter((p) => filamentTypeKey(filamentType(p.material, p.line)) === want);
  }
  return items;
}

export interface PricePoint {
  spoolId: number;
  spoolCode: string;
  cents: number;
  currency: string | null;
  vendor: string | null;
  date: Date;
}

export interface ProductDetail {
  product: Product;
  brand: Brand;
  label: string;
  colorFamily: ColorFamily;
  barcodes: Barcode[];
  /** All spools of the product, archived included, newest first. */
  spools: SpoolListItem[];
  stock: StockSummary;
  isStaple: boolean;
  reorderRule: ReorderRule | null;
  lastPricePaidCents: number | null;
  /** Prices paid, newest first. */
  priceHistory: PricePoint[];
  emptySpoolWeightG: number | null;
  emptySpoolWeightSource: "product" | "brand" | null;
}

export function getProductDetail(db: DbLike, id: number): ProductDetail | null {
  const product = db.select().from(products).where(eq(products.id, id)).get();
  if (!product) return null;
  const brand = getBrand(db, product.brandId)!;
  const productSpools = selectSpoolItems(db, eq(spools.productId, id)).sort(
    (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.seq - a.seq,
  );
  const rule = db.select().from(reorderRules).where(eq(reorderRules.productId, id)).get() ?? null;
  const priceHistory = pricePoints(db, id);
  const emptySpoolWeightG = resolveEmptySpoolWeight(product, brand);
  return {
    product,
    brand,
    label: productLabel({ brandName: brand.name, line: product.line, material: product.material, colorName: product.colorName }),
    colorFamily: colorFamilyOf(product.storeHex, product.colorHexes),
    barcodes: db.select().from(barcodes).where(eq(barcodes.productId, id)).orderBy(asc(barcodes.id)).all(),
    spools: productSpools,
    stock: stockByProduct(db, [id]).get(id) ?? { counts: emptyCounts(), inStock: 0, gramsOnHand: 0 },
    isStaple: Boolean(rule?.staple),
    reorderRule: rule,
    lastPricePaidCents: priceHistory[0]?.cents ?? null,
    priceHistory,
    emptySpoolWeightG,
    emptySpoolWeightSource: emptySpoolWeightSource(product, brand),
  };
}

function pricePoints(db: DbLike, productId: number): PricePoint[] {
  const rows = db
    .select({
      spoolId: spools.id,
      spoolCode: spools.code,
      cents: spools.pricePaidCents,
      orderedAt: spools.orderedAt,
      receivedAt: spools.receivedAt,
      createdAt: spools.createdAt,
      purchaseOrderedAt: purchases.orderedAt,
      vendor: purchases.vendor,
      currency: purchases.currency,
    })
    .from(spools)
    .leftJoin(purchases, eq(spools.purchaseId, purchases.id))
    .where(and(eq(spools.productId, productId), isNotNull(spools.pricePaidCents)))
    .all();
  return rows
    .map((r) => ({
      spoolId: r.spoolId,
      spoolCode: r.spoolCode,
      cents: r.cents!,
      currency: r.currency,
      vendor: r.vendor,
      date: r.purchaseOrderedAt ?? r.orderedAt ?? r.receivedAt ?? r.createdAt,
    }))
    .sort((a, b) => b.date.getTime() - a.date.getTime() || b.spoolId - a.spoolId);
}

/** Last price paid for a product (newest by purchase/order date), or null. */
export function lastPricePaidCents(db: DbLike, productId: number): number | null {
  return pricePoints(db, productId)[0]?.cents ?? null;
}

function requireProduct(db: DbLike, id: number): Product {
  const p = db.select().from(products).where(eq(products.id, id)).get();
  if (!p) throw new InventoryError("not_found", "That product doesn't exist.");
  return p;
}

/** storeHex and colorHexes fill each other in when only one is given (same color, two fields). */
function colorFields(storeHex: string | null | undefined, colorHexes: string[] | undefined) {
  const hexes = colorHexes ?? [];
  return {
    storeHex: storeHex ?? hexes[0] ?? null,
    colorHexes: hexes.length ? hexes : storeHex ? [storeHex] : [],
  };
}

function resolveBrandId(db: DbLike, brandId: number | null | undefined, brandName: string | null | undefined): number {
  if (brandId !== null && brandId !== undefined) {
    if (!getBrand(db, brandId)) throw new InventoryError("invalid", "That brand doesn't exist.", "brandId");
    return brandId;
  }
  if (brandName) return findOrCreateBrand(db, brandName).id;
  throw new InventoryError("invalid", "Pick a brand or type a new one.", "brandId");
}

/** Creates a product. Only brand, material, color name and net weight are required. */
export function createProduct(db: DbLike, input: ProductInput): Product {
  const v = parseInput(productInputSchema, input);
  return db.transaction((tx) => {
    const brandId = resolveBrandId(tx, v.brandId, v.brandName);
    const created = tx
      .insert(products)
      .values({
        brandId,
        line: v.line ?? null,
        material: v.material,
        modifiers: v.modifiers ?? [],
        colorName: v.colorName,
        ...colorFields(v.storeHex, v.colorHexes),
        amsHex: v.amsHex ?? null,
        bambuColorCode: v.bambuColorCode ?? null,
        bambuFilamentId: v.bambuFilamentId ?? null,
        diameterMm: v.diameterMm ?? 1.75,
        netWeightG: v.netWeightG,
        format: v.format ?? "spool",
        emptySpoolWeightG: v.emptySpoolWeightG ?? null,
        density: v.density ?? null,
        nozzleTempMinC: v.nozzleTempMinC ?? null,
        nozzleTempMaxC: v.nozzleTempMaxC ?? null,
        bedTempMinC: v.bedTempMinC ?? null,
        bedTempMaxC: v.bedTempMaxC ?? null,
        storeUrl: v.storeUrl ?? null,
        defaultPriceCents: v.defaultPriceCents ?? null,
        notes: v.notes ?? null,
        dataSource: "manual",
      })
      .returning()
      .get();
    // Bambu filament gets its US store link when the store map knows the line (never over a pasted one).
    return fillStoreLinkOnCreate(tx, created, { fresh: true });
  });
}

/**
 * Updates a product. Imported rows (dataSource != "manual") get locallyEditedAt so re-imports
 * leave the owner's edits alone. Existing spools keep their own initialNetG.
 */
export function updateProduct(db: DbLike, id: number, input: ProductUpdateInput, now = new Date()): Product {
  const current = requireProduct(db, id);
  const v = parseInput(productUpdateSchema, input);
  return db.transaction((tx) => {
    let brandId: number | undefined;
    if (v.brandId !== undefined || v.brandName !== undefined) {
      if (v.brandId != null || v.brandName) brandId = resolveBrandId(tx, v.brandId, v.brandName);
    }
    const colors =
      v.storeHex !== undefined || v.colorHexes !== undefined
        ? colorFields(
            v.storeHex !== undefined ? v.storeHex : current.storeHex,
            v.colorHexes !== undefined ? v.colorHexes : v.storeHex !== undefined ? [] : current.colorHexes,
          )
        : {};
    const patch = definedOnly({
      brandId,
      line: v.line,
      material: v.material,
      modifiers: v.modifiers,
      colorName: v.colorName,
      ...colors,
      amsHex: v.amsHex,
      bambuColorCode: v.bambuColorCode,
      bambuFilamentId: v.bambuFilamentId,
      diameterMm: v.diameterMm === null ? 1.75 : v.diameterMm,
      netWeightG: v.netWeightG,
      format: v.format,
      emptySpoolWeightG: v.emptySpoolWeightG,
      density: v.density,
      nozzleTempMinC: v.nozzleTempMinC,
      nozzleTempMaxC: v.nozzleTempMaxC,
      bedTempMinC: v.bedTempMinC,
      bedTempMaxC: v.bedTempMaxC,
      storeUrl: v.storeUrl,
      defaultPriceCents: v.defaultPriceCents,
      notes: v.notes,
    });
    if (Object.keys(patch).length === 0) return current;
    const merged = { ...current, ...patch };
    if (
      merged.nozzleTempMinC != null && merged.nozzleTempMaxC != null && merged.nozzleTempMinC > merged.nozzleTempMaxC
    ) {
      throw new InventoryError("invalid", "Max nozzle temp is below the min.", "nozzleTempMaxC");
    }
    if (merged.bedTempMinC != null && merged.bedTempMaxC != null && merged.bedTempMinC > merged.bedTempMaxC) {
      throw new InventoryError("invalid", "Max bed temp is below the min.", "bedTempMaxC");
    }
    return tx
      .update(products)
      .set({ ...patch, ...(current.dataSource !== "manual" ? { locallyEditedAt: now } : {}) })
      .where(eq(products.id, id))
      .returning()
      .get()!;
  });
}

/**
 * "Duplicate and change color": copies the catalog fields into a new manual product. Color-specific
 * identifiers (Bambu color code, AMS hex, store URL, source refs) are not copied unless overridden.
 */
export function duplicateProduct(db: DbLike, id: number, overrides: ProductUpdateInput = {}): Product {
  const src = requireProduct(db, id);
  const v = parseInput(productUpdateSchema, overrides);
  const base: ProductInput = {
    brandId: src.brandId,
    line: src.line,
    material: src.material,
    modifiers: src.modifiers,
    colorName: src.colorName,
    colorHexes: src.colorHexes,
    storeHex: src.storeHex,
    amsHex: null,
    bambuColorCode: null,
    bambuFilamentId: src.bambuFilamentId,
    diameterMm: src.diameterMm,
    netWeightG: src.netWeightG,
    format: src.format,
    emptySpoolWeightG: src.emptySpoolWeightG,
    density: src.density,
    nozzleTempMinC: src.nozzleTempMinC,
    nozzleTempMaxC: src.nozzleTempMaxC,
    bedTempMinC: src.bedTempMinC,
    bedTempMaxC: src.bedTempMaxC,
    storeUrl: null,
    defaultPriceCents: src.defaultPriceCents,
    notes: src.notes,
  };
  // A new color without new hexes must not inherit the old color's hexes.
  if (v.storeHex !== undefined && v.colorHexes === undefined) base.colorHexes = [];
  if (v.colorHexes !== undefined && v.storeHex === undefined) base.storeHex = null;
  const merged: Record<string, unknown> = { ...base };
  for (const [k, val] of Object.entries(v)) if (val !== undefined) merged[k] = val;
  if (v.brandName && v.brandId === undefined) delete merged.brandId;
  return createProduct(db, merged as ProductInput);
}

export function archiveProduct(db: DbLike, id: number, now = new Date()): Product {
  const current = requireProduct(db, id);
  if (current.archivedAt) return current;
  return db.update(products).set({ archivedAt: now }).where(eq(products.id, id)).returning().get()!;
}

export function unarchiveProduct(db: DbLike, id: number): Product {
  requireProduct(db, id);
  return db.update(products).set({ archivedAt: null }).where(eq(products.id, id)).returning().get()!;
}

/** True delete only when no spool references the product (product -> spool is RESTRICT). */
export function deleteProductIfUnused(db: DbLike, id: number): void {
  requireProduct(db, id);
  const n = db.select({ n: count() }).from(spools).where(eq(spools.productId, id)).get()?.n ?? 0;
  if (n > 0) {
    throw new InventoryError(
      "restricted",
      `This product has ${n} spool${n === 1 ? "" : "s"} on record. Archive it instead.`,
    );
  }
  // Barcodes and the reorder rule cascade.
  db.delete(products).where(eq(products.id, id)).run();
}

/** Largest grams limit a staple rule takes (100 kg). */
export const MAX_STAPLE_GRAMS = 100_000;

/**
 * Marks a product as a staple (creates or updates its reorder rule) or not (removes the rule).
 * A staple has a sealed-count limit (`minSealed`, 0 = off), a grams limit (`minGrams`, null = off)
 * and/or a days-left limit (`minDays`, null = off, 1 to 365: fewer days left at the recent pace,
 * src/lib/forecast). Omitted options keep the stored value (a new rule: keep 1 sealed, no grams limit). Grams
 * are rounded to 0.1 g. A rule with both off is never low (allowed here as before 0010; the rule
 * editor refuses it, see setStapleAction).
 */
export function setStaple(
  db: DbLike,
  productId: number,
  staple: boolean,
  opts: { minSealed?: number; minGrams?: number | null; minDays?: number | null } = {},
): ReorderRule | null {
  requireProduct(db, productId);
  if (!staple) {
    db.delete(reorderRules).where(eq(reorderRules.productId, productId)).run();
    return null;
  }
  const { minSealed } = opts;
  if (minSealed !== undefined && (!Number.isInteger(minSealed) || minSealed < 0 || minSealed > 100)) {
    throw new InventoryError("invalid", "Minimum sealed spools is a whole number from 0 to 100.", "minSealed");
  }
  let minGrams = opts.minGrams;
  if (minGrams !== undefined && minGrams !== null) {
    if (!Number.isFinite(minGrams) || minGrams < 1 || minGrams > MAX_STAPLE_GRAMS) {
      throw new InventoryError("invalid", `Grams is a number from 1 to ${MAX_STAPLE_GRAMS.toLocaleString("en-US")}.`, "minGrams");
    }
    minGrams = Math.round(minGrams * 10) / 10;
  }
  const { minDays } = opts;
  if (minDays !== undefined && minDays !== null && (!Number.isInteger(minDays) || minDays < 1 || minDays > MAX_STAPLE_RULE_DAYS)) {
    throw new InventoryError("invalid", STAPLE_DAYS_MESSAGE, "minDays");
  }
  const existing = db
    .select({ minSealed: reorderRules.minSealed, minGrams: reorderRules.minGrams, minDays: reorderRules.minDays })
    .from(reorderRules)
    .where(eq(reorderRules.productId, productId))
    .get();
  const nextSealed = minSealed ?? existing?.minSealed ?? 1;
  const nextGrams = minGrams === undefined ? (existing?.minGrams ?? null) : minGrams;
  const nextDays = minDays === undefined ? (existing?.minDays ?? null) : minDays;
  return db
    .insert(reorderRules)
    .values({ productId, staple: true, minSealed: nextSealed, minGrams: nextGrams, minDays: nextDays })
    .onConflictDoUpdate({
      target: reorderRules.productId,
      set: { staple: true, minSealed: nextSealed, minGrams: nextGrams, minDays: nextDays, updatedAt: new Date() },
    })
    .returning()
    .get();
}

/** Distinct materials in use (case-insensitive, first spelling wins), sorted. */
export function listMaterials(db: DbLike): string[] {
  const rows = db
    .select({ material: products.material })
    .from(products)
    .where(isNull(products.archivedAt))
    .orderBy(asc(products.id))
    .all();
  const seen = new Map<string, string>();
  for (const r of rows) {
    const key = foldText(r.material.trim());
    if (!seen.has(key)) seen.set(key, r.material.trim());
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

/** Filament types in use (non-archived products), for the filter chips: "PLA", "PLA Matte", "PETG HF"... */
export function listFilamentTypes(db: DbLike): string[] {
  const rows = db
    .select({ material: products.material, line: products.line })
    .from(products)
    .where(isNull(products.archivedAt))
    .orderBy(asc(products.id))
    .all();
  const seen = new Map<string, string>();
  for (const r of rows) {
    const type = filamentType(r.material, r.line);
    const key = filamentTypeKey(type);
    if (type && !seen.has(key)) seen.set(key, type);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

/** Lightweight rows for the client-side product picker (non-archived products of non-archived brands). */
export function productPickerItems(db: DbLike): ProductPickerItem[] {
  const rows = db
    .select({ product: products, brandName: brands.name })
    .from(products)
    .innerJoin(brands, eq(products.brandId, brands.id))
    .where(and(isNull(products.archivedAt), isNull(brands.archivedAt)))
    .orderBy(asc(sql`${brands.name} collate nocase`), asc(products.line), asc(products.colorName), desc(products.id))
    .all();
  return rows.map(({ product: p, brandName }) => ({
    id: p.id,
    label: productLabel({ brandName, line: p.line, material: p.material, colorName: p.colorName }),
    brandName,
    line: p.line,
    material: p.material,
    colorName: p.colorName,
    storeHex: p.storeHex,
    colorHexes: p.colorHexes,
    bambuColorCode: p.bambuColorCode,
    netWeightG: p.netWeightG,
    searchText: buildProductSearchText({
      brandName,
      line: p.line,
      material: p.material,
      modifiers: p.modifiers,
      colorName: p.colorName,
      bambuColorCode: p.bambuColorCode,
      bambuFilamentId: p.bambuFilamentId,
      storeHex: p.storeHex,
      netWeightG: p.netWeightG,
      format: p.format,
    }),
  }));
}
