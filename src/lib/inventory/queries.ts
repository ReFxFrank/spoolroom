// Shared read queries: location paths and the denormalized spool row every screen lists.
import "server-only";
import { and, eq, inArray, ne, type SQL } from "drizzle-orm";
import {
  brands,
  locations,
  products,
  spools,
  type LocationType,
  type RemainingSource,
  type SpoolStatus,
  SPOOL_STATUSES,
} from "@/db/schema/inventory";
import { colorFamilyOf, type ColorFamily } from "./color-family";
import type { DbLike } from "./db";
import { productLabel } from "./product-search";
import { percentRemaining } from "./weights";

export const LOCATION_SEPARATOR = " › ";

export interface LocationPathInfo {
  id: number;
  name: string;
  /** Full path, e.g. "Garage › Dry box 2". AMS slot names already include the printer. */
  label: string;
  type: LocationType;
  parentId: number | null;
  printerId: number | null;
  amsUnitId: number | null;
  trayIndex: number | null;
  sortOrder: number;
  archivedAt: Date | null;
}

/** Every location (archived included) keyed by id, with its full path label. */
export function locationPathMap(db: DbLike): Map<number, LocationPathInfo> {
  const rows = db.select().from(locations).all();
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out = new Map<number, LocationPathInfo>();
  for (const row of rows) {
    const names: string[] = [row.name];
    const seen = new Set<number>([row.id]);
    let parentId = row.parentId;
    while (parentId !== null && !seen.has(parentId)) {
      const parent = byId.get(parentId);
      if (!parent) break;
      names.unshift(parent.name);
      seen.add(parent.id);
      parentId = parent.parentId;
    }
    out.set(row.id, {
      id: row.id,
      name: row.name,
      label: names.join(LOCATION_SEPARATOR),
      type: row.type,
      parentId: row.parentId,
      printerId: row.printerId,
      amsUnitId: row.amsUnitId,
      trayIndex: row.trayIndex,
      sortOrder: row.sortOrder,
      archivedAt: row.archivedAt,
    });
  }
  return out;
}

/** Ids of a location and all its descendants. */
export function locationSubtreeIds(db: DbLike, rootId: number): number[] {
  const rows = db.select({ id: locations.id, parentId: locations.parentId }).from(locations).all();
  const children = new Map<number, number[]>();
  for (const r of rows) {
    if (r.parentId === null) continue;
    const list = children.get(r.parentId) ?? [];
    list.push(r.id);
    children.set(r.parentId, list);
  }
  const out: number[] = [];
  const stack = [rootId];
  const seen = new Set<number>();
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    stack.push(...(children.get(id) ?? []));
  }
  return out;
}

/** One spool with its product, brand and location flattened, as every list screen shows it. */
export interface SpoolListItem {
  id: number;
  seq: number;
  code: string;
  status: SpoolStatus;
  productId: number;
  brandId: number;
  brandName: string;
  line: string | null;
  material: string;
  modifiers: string[];
  colorName: string;
  storeHex: string | null;
  colorHexes: string[];
  bambuColorCode: string | null;
  format: "spool" | "refill" | "bulk";
  /** "Bambu Lab PLA Basic Jade White". */
  productLabel: string;
  colorFamily: ColorFamily;
  initialNetG: number;
  remainingG: number;
  percentRemaining: number;
  remainingSource: RemainingSource;
  remainingUpdatedAt: Date | null;
  pricePaidCents: number | null;
  purchaseId: number | null;
  locationId: number | null;
  locationLabel: string | null;
  locationType: LocationType | null;
  /** Printer of the spool's location, when it sits in an AMS slot / printer holder. */
  printerId: number | null;
  orderedAt: Date | null;
  receivedAt: Date | null;
  openedAt: Date | null;
  emptiedAt: Date | null;
  archivedAt: Date | null;
  driedAt: Date | null;
  batchNumber: string | null;
  notes: string | null;
  /** Household member who added it (null = the owner). */
  createdByMemberId: number | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Spool rows matching `where` (a condition on spools/products/brands), unsorted. */
export function selectSpoolItems(
  db: DbLike,
  where?: SQL,
  paths: Map<number, LocationPathInfo> = locationPathMap(db),
): SpoolListItem[] {
  const rows = db
    .select({ spool: spools, product: products, brandName: brands.name })
    .from(spools)
    .innerJoin(products, eq(spools.productId, products.id))
    .innerJoin(brands, eq(products.brandId, brands.id))
    .where(where)
    .all();
  return rows.map(({ spool: s, product: p, brandName }) => {
    const loc = s.locationId !== null ? paths.get(s.locationId) : undefined;
    return {
      id: s.id,
      seq: s.seq,
      code: s.code,
      status: s.status,
      productId: p.id,
      brandId: p.brandId,
      brandName,
      line: p.line,
      material: p.material,
      modifiers: p.modifiers,
      colorName: p.colorName,
      storeHex: p.storeHex,
      colorHexes: p.colorHexes,
      bambuColorCode: p.bambuColorCode,
      format: p.format,
      productLabel: productLabel({ brandName, line: p.line, material: p.material, colorName: p.colorName }),
      colorFamily: colorFamilyOf(p.storeHex, p.colorHexes),
      initialNetG: s.initialNetG,
      remainingG: s.remainingG,
      percentRemaining: percentRemaining(s.remainingG, s.initialNetG),
      remainingSource: s.remainingSource,
      remainingUpdatedAt: s.remainingUpdatedAt,
      pricePaidCents: s.pricePaidCents,
      purchaseId: s.purchaseId,
      locationId: s.locationId,
      locationLabel: loc?.label ?? null,
      locationType: loc?.type ?? null,
      printerId: loc?.printerId ?? null,
      orderedAt: s.orderedAt,
      receivedAt: s.receivedAt,
      openedAt: s.openedAt,
      emptiedAt: s.emptiedAt,
      archivedAt: s.archivedAt,
      driedAt: s.driedAt,
      batchNumber: s.batchNumber,
      notes: s.notes,
      createdByMemberId: s.createdByMemberId,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
    };
  });
}

export const IN_STOCK_STATUSES = ["sealed", "open", "loaded"] as const satisfies readonly SpoolStatus[];

export interface StockSummary {
  counts: Record<SpoolStatus, number>;
  /** sealed + open + loaded. */
  inStock: number;
  /** Remaining grams across sealed, open and loaded spools. */
  gramsOnHand: number;
}

export function emptyCounts(): Record<SpoolStatus, number> {
  return Object.fromEntries(SPOOL_STATUSES.map((s) => [s, 0])) as Record<SpoolStatus, number>;
}

/** Stock per product id (only products that have spools appear). */
export function stockByProduct(db: DbLike, productIds?: number[]): Map<number, StockSummary> {
  const rows = db
    .select({ productId: spools.productId, status: spools.status, remainingG: spools.remainingG })
    .from(spools)
    .where(productIds ? inArray(spools.productId, productIds) : undefined)
    .all();
  const out = new Map<number, StockSummary>();
  for (const r of rows) {
    let s = out.get(r.productId);
    if (!s) {
      s = { counts: emptyCounts(), inStock: 0, gramsOnHand: 0 };
      out.set(r.productId, s);
    }
    s.counts[r.status] += 1;
    if ((IN_STOCK_STATUSES as readonly string[]).includes(r.status)) {
      s.inStock += 1;
      s.gramsOnHand += r.remainingG;
    }
  }
  for (const s of out.values()) s.gramsOnHand = Math.round(s.gramsOnHand * 10) / 10;
  return out;
}

/** Non-archived spools at a location (condition helper). */
export function activeSpoolsAt(locationId: number): SQL {
  return and(eq(spools.locationId, locationId), ne(spools.status, "archived"))!;
}
