/**
 * The build plate / hotend catalog in the database (server-only). The seed (catalog-data.ts) is
 * applied at server start and before the picker reads it: upsert on `ref` (ids stay stable), rows
 * no longer in the seed get `stale_at` (kept, hidden), rows that come back are revived. Running it
 * again changes nothing. The table is a rebuildable seed: never in the JSON backup.
 */
import "server-only";
import { and, asc, eq, inArray, isNotNull, isNull, notInArray } from "drizzle-orm";
import { accessoryCatalogItems, itemPictures, type AccessoryCatalogItemRow } from "@/db/schema/pictures";
import type { AccessoryKind } from "@/db/schema/accessories";
import type { DbLike } from "@/lib/inventory/db";
import { ACCESSORY_CATALOG_SEED, type AccessoryCatalogSeed } from "./catalog-data";
import type { AccessoryCatalogPick } from "./catalog-shared";

export interface SeedResult {
  inserted: number;
  updated: number;
  unchanged: number;
  staled: number;
}

function same(row: AccessoryCatalogItemRow, s: AccessoryCatalogSeed, sort: number): boolean {
  return (
    row.kind === s.kind &&
    row.brand === s.brand &&
    row.line === s.line &&
    row.variant === s.variant &&
    row.plateSurface === s.plateSurface &&
    row.plateType === s.plateType &&
    row.nozzleDiameterMm === s.nozzleDiameterMm &&
    row.nozzleMaterial === s.nozzleMaterial &&
    row.highFlow === (s.highFlow ? 1 : 0) &&
    JSON.stringify(row.fitsModels) === JSON.stringify(s.fitsModels) &&
    row.sizeLabel === s.sizeLabel &&
    row.sourceUrl === s.sourceUrl &&
    row.variantRef === s.variantRef &&
    row.sort === sort &&
    row.staleAt === null
  );
}

export function seedAccessoryCatalog(db: DbLike, seed: readonly AccessoryCatalogSeed[] = ACCESSORY_CATALOG_SEED, now = Date.now()): SeedResult {
  const result: SeedResult = { inserted: 0, updated: 0, unchanged: 0, staled: 0 };
  db.transaction((tx) => {
    const existing = new Map(tx.select().from(accessoryCatalogItems).all().map((r) => [r.ref, r]));
    seed.forEach((s, sort) => {
      const values = {
        kind: s.kind,
        brand: s.brand,
        line: s.line,
        variant: s.variant,
        plateSurface: s.plateSurface,
        plateType: s.plateType,
        nozzleDiameterMm: s.nozzleDiameterMm,
        nozzleMaterial: s.nozzleMaterial,
        highFlow: s.highFlow ? 1 : 0,
        fitsModels: s.fitsModels,
        sizeLabel: s.sizeLabel,
        sourceUrl: s.sourceUrl,
        variantRef: s.variantRef,
        sort,
        staleAt: null,
        updatedAt: now,
      };
      const row = existing.get(s.ref);
      if (!row) {
        tx.insert(accessoryCatalogItems).values({ ref: s.ref, ...values }).run();
        result.inserted++;
      } else if (same(row, s, sort)) {
        result.unchanged++;
      } else {
        tx.update(accessoryCatalogItems).set(values).where(eq(accessoryCatalogItems.id, row.id)).run();
        result.updated++;
      }
    });
    const refs = seed.map((s) => s.ref);
    const gone = tx
      .update(accessoryCatalogItems)
      .set({ staleAt: now, updatedAt: now })
      .where(and(isNull(accessoryCatalogItems.staleAt), refs.length ? notInArray(accessoryCatalogItems.ref, refs) : undefined))
      .run();
    result.staled = gone.changes;
  });
  return result;
}

function toPick(r: AccessoryCatalogItemRow, pictureKey: string | null): AccessoryCatalogPick {
  return {
    ref: r.ref,
    kind: r.kind,
    brand: r.brand,
    line: r.line,
    variant: r.variant,
    plateSurface: r.plateSurface,
    plateType: r.plateType,
    nozzleDiameterMm: r.nozzleDiameterMm,
    nozzleMaterial: r.nozzleMaterial,
    highFlow: r.highFlow === 1,
    fitsModels: r.fitsModels,
    sizeLabel: r.sizeLabel,
    sourceUrl: r.sourceUrl,
    pictureKey,
  };
}

function catalogPictureKeys(db: DbLike, refs: string[]): Map<string, string> {
  if (refs.length === 0) return new Map();
  const rows = db
    .select({ ref: itemPictures.catalogRef, key: itemPictures.fileKey })
    .from(itemPictures)
    .where(and(inArray(itemPictures.catalogRef, refs), eq(itemPictures.status, "ready"), isNotNull(itemPictures.fileKey)))
    .all();
  return new Map(rows.map((r) => [r.ref!, r.key!]));
}

/** Live catalog rows (optionally of one kind), in seed order, with their cached pictures. */
export function listAccessoryCatalog(db: DbLike, kind?: AccessoryKind): AccessoryCatalogPick[] {
  const rows = db
    .select()
    .from(accessoryCatalogItems)
    .where(and(isNull(accessoryCatalogItems.staleAt), kind ? eq(accessoryCatalogItems.kind, kind) : undefined))
    .orderBy(asc(accessoryCatalogItems.sort), asc(accessoryCatalogItems.id))
    .all();
  const keys = catalogPictureKeys(db, rows.map((r) => r.ref));
  return rows.map((r) => toPick(r, keys.get(r.ref) ?? null));
}

/** One row by ref (stale rows too: an accessory keeps showing where it came from). */
export function getAccessoryCatalogItem(db: DbLike, ref: string): AccessoryCatalogPick | null {
  const r = db.select().from(accessoryCatalogItems).where(eq(accessoryCatalogItems.ref, ref)).get();
  if (!r) return null;
  return toPick(r, catalogPictureKeys(db, [r.ref]).get(r.ref) ?? null);
}

/** Rows by ref, for lists of accessories. */
export function accessoryCatalogItemsByRef(db: DbLike, refs: readonly string[]): Map<string, AccessoryCatalogPick> {
  const unique = [...new Set(refs)];
  if (unique.length === 0) return new Map();
  const rows = db.select().from(accessoryCatalogItems).where(inArray(accessoryCatalogItems.ref, unique)).all();
  const keys = catalogPictureKeys(db, unique);
  return new Map(rows.map((r) => [r.ref, toPick(r, keys.get(r.ref) ?? null)]));
}

const globalSeed = globalThis as unknown as { __spoolroomAccessoryCatalogSeeded?: boolean };

/** Seeds once per process (server start, and lazily before the first picker read). Never throws. */
export function ensureAccessoryCatalog(db: DbLike): void {
  if (globalSeed.__spoolroomAccessoryCatalogSeeded) return;
  try {
    seedAccessoryCatalog(db);
    globalSeed.__spoolroomAccessoryCatalogSeeded = true;
  } catch (e) {
    console.error(`[accessories] catalog seed failed: ${e instanceof Error ? e.message : "unknown error"}`);
  }
}
