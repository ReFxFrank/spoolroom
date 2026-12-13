/**
 * Any-brand staples (staple groups): "any PLA Matte Charcoal, whichever brand: keep 2 sealed /
 * remind me under 500 g" (the owner, 2026-12-12). Server-only, synchronous, take `db` first and throw
 * InventoryError like the other inventory services. Open to household members (no owner gate).
 *
 * Matching: a product belongs to a group when it isn't archived and both its filament type
 * (`filamentType(material, line)`: PLA Matte apart from PLA, PLA Basic = PLA) and its color name
 * match the group's keys, folded (case, accents and extra spaces ignored). Colors are matched by
 * name, never by hex (brands' hexes for the same color differ).
 *
 * Stock is summed over those products with the product staple rules (shopping/logic.ts): sealed,
 * in use (open + loaded), grams on hand (sealed + open + loaded remaining), ordered spools apart.
 * The suggested product (what to buy, its store link and swatch) is the matching product bought
 * most recently (latest spool by ordered, else received, else added date), else the newest product.
 * The auto quantity uses that product's net weight, never an assumed 1000 g.
 *
 * Runs-out forecast (src/lib/forecast): the group's pace is the counted use of every matching
 * product together over the last 60 days; days left = grams on hand across brands / that pace.
 *
 * Independent of product rules: a product with its own staple rule that is also in a group counts
 * for both, each its own subject (`product:<id>`, `group:<id>`), alert and shopping item.
 */
import "server-only";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { brands, products, spools, stapleGroups, type SpoolStatus, type StapleGroup } from "@/db/schema/inventory";
import { daysLeftAt, type Forecast } from "@/lib/forecast/logic";
import { loadUseSamples, rateOf } from "@/lib/forecast/service";
import {
  daysLow,
  gramsLow,
  MAX_STAPLE_RULE_DAYS,
  MAX_STAPLE_RULE_GRAMS,
  sealedLow,
  STAPLE_DAYS_MESSAGE,
  STAPLE_NO_LIMIT_MESSAGE,
  stapleLow,
  type StapleStock,
} from "@/lib/shopping/logic";
import { safeExternalHref } from "@/lib/safe-url";
import type { DbLike } from "./db";
import { InventoryError, isUniqueViolation } from "./errors";
import { colorNameKey, filamentType, filamentTypeKey, stapleGroupLabel } from "./filament-type";
import { pickerSwatchHex, productLabel } from "./product-search";

/** One product that fits a group. */
export interface StapleGroupProduct {
  productId: number;
  /** "Bambu Lab PLA Matte Charcoal". */
  label: string;
  brandName: string;
  colorName: string;
  /** Swatch fill (solid; the hex and name are shown next to it). */
  swatchHex: string | readonly string[] | null;
  /** Safe http(s) store link, or null. */
  storeUrl: string | null;
  netWeightG: number;
  /** Latest spool date (ordered, else received, else added), epoch ms; null = never bought. */
  lastBoughtAt: number | null;
  /** Spools of this product on hand (sealed + open + loaded) and on order. */
  onHand: number;
  ordered: number;
}

/** A group rule with its stock across brands (the same fields as a product staple). */
export interface StapleGroupItem extends StapleStock {
  groupId: number;
  typeKey: string;
  colorKey: string;
  typeLabel: string;
  colorLabel: string;
  /** "PLA Matte Charcoal · any brand". */
  label: string;
  notes: string | null;
  low: boolean;
  sealedLow: boolean;
  gramsLow: boolean;
  daysLow: boolean;
  /** The recent pace across brands and how long what is on hand lasts (null days = not enough history). */
  forecast: Forecast;
  /** The product to buy: bought most recently; null when nothing matches. */
  suggested: StapleGroupProduct | null;
  /** Every matching product, the suggested one first, then most recently bought. */
  products: StapleGroupProduct[];
}

/** A type + color that products use, for the "new any-brand staple" picker. */
export interface StapleGroupChoice {
  typeKey: string;
  colorKey: string;
  typeLabel: string;
  colorLabel: string;
  productCount: number;
  /** Brands that make it, sorted. */
  brands: string[];
  /** The group already set for it, if any. */
  groupId: number | null;
}

export interface StapleGroupKeys {
  typeKey: string;
  colorKey: string;
  typeLabel: string;
  colorLabel: string;
}

function tidy(s: string): string {
  return s.trim().replace(/\s+/g, " ");
}

/** A product's type + color keys and labels (pure). Null when either would be empty. */
export function groupKeysOf(p: { material: string; line: string | null; colorName: string }): StapleGroupKeys | null {
  const typeLabel = filamentType(p.material, p.line);
  const colorLabel = tidy(p.colorName);
  const typeKey = filamentTypeKey(typeLabel);
  const colorKey = colorNameKey(colorLabel);
  if (!typeKey || !colorKey) return null;
  return { typeKey, colorKey, typeLabel, colorLabel };
}

const pairKey = (typeKey: string, colorKey: string) => `${typeKey}\u0000${colorKey}`;

interface LiveProduct {
  id: number;
  material: string;
  line: string | null;
  colorName: string;
  storeHex: string | null;
  colorHexes: string[];
  storeUrl: string | null;
  netWeightG: number;
  createdAt: Date;
  brandName: string;
}

/** Every non-archived product with its brand (one query). */
function liveProducts(db: DbLike): LiveProduct[] {
  return db
    .select({
      id: products.id,
      material: products.material,
      line: products.line,
      colorName: products.colorName,
      storeHex: products.storeHex,
      colorHexes: products.colorHexes,
      storeUrl: products.storeUrl,
      netWeightG: products.netWeightG,
      createdAt: products.createdAt,
      brandName: brands.name,
    })
    .from(products)
    .innerJoin(brands, eq(products.brandId, brands.id))
    .where(isNull(products.archivedAt))
    .all();
}

/** Builds the stock of the given groups (4 queries whatever the number of groups). */
function buildItems(db: DbLike, groups: readonly StapleGroup[], now: number): StapleGroupItem[] {
  if (groups.length === 0) return [];
  const wanted = new Map(groups.map((g) => [pairKey(g.typeKey, g.colorKey), g.id]));
  const members = new Map<number, LiveProduct[]>(groups.map((g) => [g.id, []]));
  for (const p of liveProducts(db)) {
    const keys = groupKeysOf(p);
    if (!keys) continue;
    const groupId = wanted.get(pairKey(keys.typeKey, keys.colorKey));
    if (groupId !== undefined) members.get(groupId)!.push(p);
  }
  const ids = [...members.values()].flat().map((p) => p.id);
  // The counted uses of every matching product (one query), for the group's pace.
  const samples = loadUseSamples(db, ids);
  const stats = new Map<number, { counts: Partial<Record<SpoolStatus, number>>; grams: Partial<Record<SpoolStatus, number>> }>();
  const lastBought = new Map<number, number>();
  if (ids.length > 0) {
    for (const r of db
      .select({ productId: spools.productId, status: spools.status, n: sql<number>`count(*)`, grams: sql<number>`coalesce(sum(${spools.remainingG}), 0)` })
      .from(spools)
      .where(inArray(spools.productId, ids))
      .groupBy(spools.productId, spools.status)
      .all()) {
      const entry = stats.get(r.productId) ?? { counts: {}, grams: {} };
      entry.counts[r.status] = Number(r.n);
      entry.grams[r.status] = Number(r.grams);
      stats.set(r.productId, entry);
    }
    for (const r of db
      .select({
        productId: spools.productId,
        at: sql<number | null>`max(coalesce(${spools.orderedAt}, ${spools.receivedAt}, ${spools.createdAt}))`,
      })
      .from(spools)
      .where(inArray(spools.productId, ids))
      .groupBy(spools.productId)
      .all()) {
      if (r.at !== null) lastBought.set(r.productId, Number(r.at));
    }
  }

  return groups.map((g) => {
    let sealed = 0;
    let inUse = 0;
    let remaining = 0;
    let ordered = 0;
    let orderedG = 0;
    const list: StapleGroupProduct[] = members.get(g.id)!.map((p) => {
      const s = stats.get(p.id) ?? { counts: {}, grams: {} };
      const n = (status: SpoolStatus) => s.counts[status] ?? 0;
      const grams = (status: SpoolStatus) => s.grams[status] ?? 0;
      sealed += n("sealed");
      inUse += n("open") + n("loaded");
      remaining += grams("sealed") + grams("open") + grams("loaded");
      ordered += n("ordered");
      orderedG += grams("ordered");
      return {
        productId: p.id,
        label: productLabel({ brandName: p.brandName, line: p.line, material: p.material, colorName: p.colorName }),
        brandName: p.brandName,
        colorName: p.colorName,
        swatchHex: pickerSwatchHex(p),
        storeUrl: safeExternalHref(p.storeUrl),
        netWeightG: p.netWeightG,
        lastBoughtAt: lastBought.get(p.id) ?? null,
        onHand: n("sealed") + n("open") + n("loaded"),
        ordered: n("ordered"),
      };
    });
    const created = new Map(members.get(g.id)!.map((p) => [p.id, p.createdAt.getTime()]));
    // Bought most recently first; never-bought ones after, newest product first; then by label.
    list.sort((a, b) => {
      if (a.lastBoughtAt !== null || b.lastBoughtAt !== null) {
        if (a.lastBoughtAt === null) return 1;
        if (b.lastBoughtAt === null) return -1;
        if (a.lastBoughtAt !== b.lastBoughtAt) return b.lastBoughtAt - a.lastBoughtAt;
      }
      return created.get(b.productId)! - created.get(a.productId)! || b.productId - a.productId;
    });
    const suggested = list[0] ?? null;
    const rate = rateOf(samples, members.get(g.id)!.map((p) => p.id), now);
    const stock: StapleStock = {
      sealed,
      inUse,
      minSealed: g.minSealed,
      remainingG: Math.round(remaining * 10) / 10,
      minGrams: g.minGrams ?? null,
      ordered,
      orderedG: Math.round(orderedG * 10) / 10,
      netWeightG: suggested?.netWeightG ?? 0,
      minDays: g.minDays ?? null,
      dailyG: rate.known ? rate.dailyG : null,
    };
    return {
      ...stock,
      groupId: g.id,
      typeKey: g.typeKey,
      colorKey: g.colorKey,
      typeLabel: g.typeLabel,
      colorLabel: g.colorLabel,
      label: stapleGroupLabel(g.typeLabel, g.colorLabel),
      notes: g.notes,
      low: stapleLow(stock),
      sealedLow: sealedLow(stock),
      gramsLow: gramsLow(stock),
      daysLow: daysLow(stock),
      forecast: { rate, daysLeft: daysLeftAt(stock.remainingG, rate) },
      suggested,
      products: list,
    };
  });
}

function sortItems(items: StapleGroupItem[]): StapleGroupItem[] {
  return items.sort(
    (a, b) => Number(b.low) - Number(a.low) || (a.low ? a.sealed - b.sealed : 0) || a.label.localeCompare(b.label),
  );
}

/** Every any-brand staple with its stock, low ones first (fewest sealed first), then by label. */
export function listStapleGroups(db: DbLike, now: number = Date.now()): StapleGroupItem[] {
  return sortItems(buildItems(db, db.select().from(stapleGroups).all(), now));
}

/** The any-brand staples below their rule (alerts and the shopping list). */
export function listLowStapleGroups(db: DbLike, now: number = Date.now()): StapleGroupItem[] {
  return listStapleGroups(db, now).filter((g) => g.low);
}

export function getStapleGroupItem(db: DbLike, id: number, now: number = Date.now()): StapleGroupItem | null {
  const row = db.select().from(stapleGroups).where(eq(stapleGroups.id, id)).get();
  return row ? buildItems(db, [row], now)[0]! : null;
}

/** The product's type + color and the any-brand staple set for it (null when none yet). */
export function stapleGroupForProduct(
  db: DbLike,
  productId: number,
  now: number = Date.now(),
): { keys: StapleGroupKeys; item: StapleGroupItem | null } | null {
  const p = db
    .select({ material: products.material, line: products.line, colorName: products.colorName })
    .from(products)
    .where(eq(products.id, productId))
    .get();
  if (!p) return null;
  const keys = groupKeysOf(p);
  if (!keys) return null;
  const row = db
    .select()
    .from(stapleGroups)
    .where(and(eq(stapleGroups.typeKey, keys.typeKey), eq(stapleGroups.colorKey, keys.colorKey)))
    .get();
  return { keys, item: row ? buildItems(db, [row], now)[0]! : null };
}

/** Types + colors in use (non-archived products), for "Keep any brand of ...": by type, then color. */
export function stapleGroupChoices(db: DbLike): StapleGroupChoice[] {
  const existing = new Map(db.select().from(stapleGroups).all().map((g) => [pairKey(g.typeKey, g.colorKey), g.id]));
  const out = new Map<string, StapleGroupChoice & { brandSet: Set<string> }>();
  for (const p of liveProducts(db)) {
    const keys = groupKeysOf(p);
    if (!keys) continue;
    const k = pairKey(keys.typeKey, keys.colorKey);
    const entry = out.get(k) ?? { ...keys, productCount: 0, brands: [], brandSet: new Set<string>(), groupId: existing.get(k) ?? null };
    entry.productCount += 1;
    entry.brandSet.add(p.brandName);
    out.set(k, entry);
  }
  return [...out.values()]
    .map(({ brandSet, ...c }) => ({ ...c, brands: [...brandSet].sort((a, b) => a.localeCompare(b)) }))
    .sort((a, b) => a.typeLabel.localeCompare(b.typeLabel) || a.colorLabel.localeCompare(b.colorLabel));
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

export interface StapleGroupLimits {
  minSealed: number;
  minGrams: number | null;
  /** Fewer than this many days left at the recent pace; null/absent = off. */
  minDays?: number | null;
}

function checkLimits(limits: StapleGroupLimits): StapleGroupLimits {
  const { minSealed } = limits;
  if (!Number.isInteger(minSealed) || minSealed < 0 || minSealed > 100) {
    throw new InventoryError("invalid", "Minimum sealed spools is a whole number from 0 to 100.", "minSealed");
  }
  let minGrams = limits.minGrams;
  if (minGrams !== null) {
    if (!Number.isFinite(minGrams) || minGrams < 1 || minGrams > MAX_STAPLE_RULE_GRAMS) {
      throw new InventoryError("invalid", "Grams is a number from 1 to 100,000.", "minGrams");
    }
    minGrams = Math.round(minGrams * 10) / 10;
  }
  const minDays = limits.minDays ?? null;
  if (minDays !== null && (!Number.isInteger(minDays) || minDays < 1 || minDays > MAX_STAPLE_RULE_DAYS)) {
    throw new InventoryError("invalid", STAPLE_DAYS_MESSAGE, "minDays");
  }
  if (minSealed === 0 && minGrams === null && minDays === null) {
    throw new InventoryError("invalid", STAPLE_NO_LIMIT_MESSAGE, "minSealed", {
      minSealed: STAPLE_NO_LIMIT_MESSAGE,
      minGrams: STAPLE_NO_LIMIT_MESSAGE,
      minDays: STAPLE_NO_LIMIT_MESSAGE,
    });
  }
  return { minSealed, minGrams, minDays };
}

/**
 * Creates the any-brand staple for a product's type + color (`productId`), or for a type + color
 * chosen from the ones in use (`typeKey` + `colorKey`). One rule per type + color: an existing one
 * is refused ("conflict"), so callers edit it instead.
 */
export function createStapleGroup(
  db: DbLike,
  from: { productId: number } | { typeKey: string; colorKey: string },
  limits: StapleGroupLimits,
): StapleGroup {
  const v = checkLimits(limits);
  let keys: StapleGroupKeys | null = null;
  if ("productId" in from) {
    const p = db
      .select({ material: products.material, line: products.line, colorName: products.colorName })
      .from(products)
      .where(eq(products.id, from.productId))
      .get();
    if (!p) throw new InventoryError("not_found", "That product doesn't exist any more.");
    keys = groupKeysOf(p);
  } else {
    const choice = stapleGroupChoices(db).find((c) => c.typeKey === from.typeKey && c.colorKey === from.colorKey);
    keys = choice ? { typeKey: choice.typeKey, colorKey: choice.colorKey, typeLabel: choice.typeLabel, colorLabel: choice.colorLabel } : null;
  }
  if (!keys) throw new InventoryError("invalid", "Pick a filament type and color you have in the catalog.", "choice");
  try {
    return db
      .insert(stapleGroups)
      .values({ ...keys, minSealed: v.minSealed, minGrams: v.minGrams, minDays: v.minDays })
      .returning()
      .get();
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new InventoryError("conflict", `There already is a rule for any brand of ${keys.typeLabel} ${keys.colorLabel}. Change that one.`);
    }
    throw error;
  }
}

export function updateStapleGroup(db: DbLike, id: number, limits: StapleGroupLimits): StapleGroup {
  const v = checkLimits(limits);
  const row = db
    .update(stapleGroups)
    .set({ minSealed: v.minSealed, minGrams: v.minGrams, minDays: v.minDays, updatedAt: new Date() })
    .where(eq(stapleGroups.id, id))
    .returning()
    .get();
  if (!row) throw new InventoryError("not_found", "That rule doesn't exist any more.");
  return row;
}

/** Removes the rule (its open shopping item closes and its alert clears at the next evaluation). */
export function deleteStapleGroup(db: DbLike, id: number): void {
  const changes = db.delete(stapleGroups).where(eq(stapleGroups.id, id)).run().changes;
  if (changes === 0) throw new InventoryError("not_found", "That rule doesn't exist any more.");
}
