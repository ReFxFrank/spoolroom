// Brands: CRUD with archive-first deletes.
import "server-only";
import { asc, count, eq, isNull, sql } from "drizzle-orm";
import { brands, products, spools, type Brand } from "@/db/schema/inventory";
import { definedOnly, parseInput, type DbLike } from "./db";
import { InventoryError, isUniqueViolation } from "./errors";
import { brandInputSchema, brandUpdateSchema, type BrandInput, type BrandUpdateInput } from "./schemas";

export interface BrandListItem extends Brand {
  productCount: number;
  spoolCount: number;
}

export function listBrands(db: DbLike, opts: { includeArchived?: boolean } = {}): BrandListItem[] {
  const rows = db
    .select()
    .from(brands)
    .where(opts.includeArchived ? undefined : isNull(brands.archivedAt))
    .orderBy(asc(sql`${brands.name} collate nocase`))
    .all();
  const productCounts = new Map(
    db
      .select({ brandId: products.brandId, n: count() })
      .from(products)
      .groupBy(products.brandId)
      .all()
      .map((r) => [r.brandId, r.n]),
  );
  const spoolCounts = new Map(
    db
      .select({ brandId: products.brandId, n: count() })
      .from(spools)
      .innerJoin(products, eq(spools.productId, products.id))
      .groupBy(products.brandId)
      .all()
      .map((r) => [r.brandId, r.n]),
  );
  return rows.map((b) => ({ ...b, productCount: productCounts.get(b.id) ?? 0, spoolCount: spoolCounts.get(b.id) ?? 0 }));
}

export function getBrand(db: DbLike, id: number): Brand | null {
  return db.select().from(brands).where(eq(brands.id, id)).get() ?? null;
}

function requireBrand(db: DbLike, id: number): Brand {
  const brand = getBrand(db, id);
  if (!brand) throw new InventoryError("not_found", "That brand doesn't exist.");
  return brand;
}

/** Case-insensitive lookup by name. */
export function findBrandByName(db: DbLike, name: string): Brand | null {
  return (
    db
      .select()
      .from(brands)
      .where(sql`${brands.name} = ${name.trim()} collate nocase`)
      .get() ?? null
  );
}

function nameTaken(name: string): InventoryError {
  return new InventoryError("conflict", `There's already a brand called "${name}".`, "name");
}

export function createBrand(db: DbLike, input: BrandInput): Brand {
  const v = parseInput(brandInputSchema, input);
  if (findBrandByName(db, v.name)) throw nameTaken(v.name);
  try {
    return db
      .insert(brands)
      .values({
        name: v.name,
        website: v.website ?? null,
        logoPath: v.logoPath ?? null,
        defaultEmptySpoolWeightG: v.defaultEmptySpoolWeightG ?? null,
        barcodePrefixes: v.barcodePrefixes ?? [],
        notes: v.notes ?? null,
        dataSource: "manual",
      })
      .returning()
      .get();
  } catch (e) {
    if (isUniqueViolation(e)) throw nameTaken(v.name);
    throw e;
  }
}

/** Finds a brand by name (case-insensitive) or creates it. Used by quick product add. */
export function findOrCreateBrand(db: DbLike, name: string): Brand {
  return findBrandByName(db, name) ?? createBrand(db, { name });
}

export function updateBrand(db: DbLike, id: number, input: BrandUpdateInput): Brand {
  const current = requireBrand(db, id);
  const v = parseInput(brandUpdateSchema, input);
  if (v.name !== undefined && v.name.toLowerCase() !== current.name.toLowerCase()) {
    const other = findBrandByName(db, v.name);
    if (other && other.id !== id) throw nameTaken(v.name);
  }
  const patch = definedOnly({
    name: v.name,
    website: v.website,
    logoPath: v.logoPath,
    defaultEmptySpoolWeightG: v.defaultEmptySpoolWeightG,
    barcodePrefixes: v.barcodePrefixes,
    notes: v.notes,
  });
  if (Object.keys(patch).length === 0) return current;
  try {
    return db.update(brands).set(patch).where(eq(brands.id, id)).returning().get()!;
  } catch (e) {
    if (isUniqueViolation(e)) throw nameTaken(v.name ?? current.name);
    throw e;
  }
}

export function archiveBrand(db: DbLike, id: number, now = new Date()): Brand {
  const current = requireBrand(db, id);
  if (current.archivedAt) return current;
  return db.update(brands).set({ archivedAt: now }).where(eq(brands.id, id)).returning().get()!;
}

export function unarchiveBrand(db: DbLike, id: number): Brand {
  requireBrand(db, id);
  return db.update(brands).set({ archivedAt: null }).where(eq(brands.id, id)).returning().get()!;
}

/** True delete, only when no product references the brand (brand -> product is RESTRICT). */
export function deleteBrandIfUnused(db: DbLike, id: number): void {
  const brand = requireBrand(db, id);
  const n = db.select({ n: count() }).from(products).where(eq(products.brandId, id)).get()?.n ?? 0;
  if (n > 0) {
    throw new InventoryError(
      "restricted",
      `${brand.name} has ${n} product${n === 1 ? "" : "s"}. Archive the brand instead.`,
    );
  }
  db.delete(brands).where(eq(brands.id, id)).run();
}

/** Most barcode prefixes a brand keeps (same cap as the brand form). */
export const MAX_BRAND_PREFIXES = 20;

/**
 * Appends barcode prefixes (3 to 13 digits) a brand doesn't have yet, keeping the existing ones
 * and their order. Used by the catalog (Bambu Lab's GTIN blocks) and by prefix learning on the
 * learn sheet. A no-op returns the brand unchanged; prefixes beyond MAX_BRAND_PREFIXES are dropped.
 */
export function mergeBrandPrefixes(db: DbLike, id: number, prefixes: readonly string[]): Brand {
  const current = requireBrand(db, id);
  const existing = (current.barcodePrefixes ?? []).filter((p) => typeof p === "string");
  const next = [...existing];
  for (const raw of prefixes) {
    const p = typeof raw === "string" ? raw.trim() : "";
    if (!/^\d{3,13}$/.test(p)) throw new InventoryError("invalid", "Barcode prefixes are 3 to 13 digits.", "barcodePrefixes");
    if (!next.includes(p) && next.length < MAX_BRAND_PREFIXES) next.push(p);
  }
  if (next.length === existing.length) return current;
  return db.update(brands).set({ barcodePrefixes: next }).where(eq(brands.id, id)).returning().get()!;
}
