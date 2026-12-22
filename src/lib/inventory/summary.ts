// Home screen numbers.
import "server-only";
import { and, eq, gte, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { brands, products, purchases, reorderRules, spools, type SpoolStatus } from "@/db/schema/inventory";
import type { DbLike } from "./db";
import { filamentType, filamentTypeKey } from "./filament-type";
import { productLabel } from "./product-search";
import { listStapleGroups, type StapleGroupItem } from "./staple-groups";
import { computeTotalCents } from "./purchases";
import { emptyCounts, IN_STOCK_STATUSES, selectSpoolItems, type SpoolListItem } from "./queries";
import { daysLow, gramsLow, sealedLow, stapleLow, type StapleStock } from "@/lib/shopping/logic";
import { daysLeftAt, usageRate, type Forecast } from "@/lib/forecast/logic";
import { loadUseSamples } from "@/lib/forecast/service";

export interface MaterialGrams {
  material: string;
  grams: number;
  spools: number;
}

export interface LowStockItem extends StapleStock {
  productId: number;
  label: string;
  brandName: string;
  line: string | null;
  material: string;
  colorName: string;
  storeHex: string | null;
  colorHexes: string[];
  storeUrl: string | null;
  sealed: number;
  /** Keep at least this many sealed; 0 = no sealed-count limit (a grams-only rule). */
  minSealed: number;
  /** Open + loaded spools of the product (still printing, but no spare). */
  inUse: number;
  /** Grams left on the product's sealed, open and loaded spools. */
  remainingG: number;
  /** Remind me under this many grams; null = no grams limit. */
  minGrams: number | null;
  /** Which limit tripped (any of them). */
  sealedLow: boolean;
  gramsLow: boolean;
  /** Fewer days left at the recent pace than the rule's minDays (only when the forecast is known). */
  daysLow: boolean;
  /** The recent pace and how long what is on hand lasts (runs-out forecast; null days = not enough history). */
  forecast: Forecast;
}

export interface HomeSummary {
  counts: Record<SpoolStatus, number>;
  /** Every spool that isn't archived. */
  totalSpools: number;
  /** Grams on hand (sealed, open, loaded) per material, largest first. */
  gramsByMaterial: MaterialGrams[];
  /** Staples below their rule: sealed count under minSealed and/or on-hand grams under minGrams. */
  lowStock: LowStockItem[];
  /** Every staple with its stock, low ones first (Home's Staples card). */
  staples: StapleItem[];
  /** Every any-brand staple (type + color across brands) with its stock, low ones first. */
  stapleGroups: StapleGroupItem[];
  /** Last 10 spools added (not archived). */
  recentSpools: SpoolListItem[];
  /** Purchases ordered this month (their totals) plus priced spools without a purchase added this month. */
  spendThisMonthCents: number;
}

/** Start of the month containing `now`, and of the next month, in server local time. */
export function monthBounds(now: Date): { start: Date; end: Date } {
  return {
    start: new Date(now.getFullYear(), now.getMonth(), 1),
    end: new Date(now.getFullYear(), now.getMonth() + 1, 1),
  };
}

export function homeSummary(db: DbLike, now: Date = new Date()): HomeSummary {
  const counts = emptyCounts();
  for (const r of db
    .select({ status: spools.status, n: sql<number>`count(*)` })
    .from(spools)
    .groupBy(spools.status)
    .all()) {
    counts[r.status] = Number(r.n);
  }
  const totalSpools = Object.entries(counts).reduce((sum, [s, n]) => (s === "archived" ? sum : sum + n), 0);

  // Grams by filament type (PLA Matte apart from PLA, filament-type.ts), case-insensitive (first spelling seen wins).
  const stockRows = db
    .select({ material: products.material, line: products.line, remainingG: spools.remainingG })
    .from(spools)
    .innerJoin(products, eq(spools.productId, products.id))
    .where(inArray(spools.status, IN_STOCK_STATUSES))
    .all();
  const byMaterial = new Map<string, MaterialGrams>();
  for (const r of stockRows) {
    const type = filamentType(r.material, r.line);
    const key = filamentTypeKey(type);
    const entry = byMaterial.get(key) ?? { material: type, grams: 0, spools: 0 };
    entry.grams += r.remainingG;
    entry.spools += 1;
    byMaterial.set(key, entry);
  }
  const gramsByMaterial = [...byMaterial.values()]
    .map((m) => ({ ...m, grams: Math.round(m.grams * 10) / 10 }))
    .sort((a, b) => b.grams - a.grams || a.material.localeCompare(b.material));

  const staples = listStaples(db, now.getTime());
  const lowStock = staples
    .filter((s) => s.low)
    .map(lowItem)
    .sort((a, b) => a.sealed - b.sealed || a.label.localeCompare(b.label));

  const recentSpools = selectSpoolItems(db, ne(spools.status, "archived"))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.seq - a.seq)
    .slice(0, 10);

  return { counts, totalSpools, gramsByMaterial, lowStock, staples, stapleGroups: listStapleGroups(db, now.getTime()), recentSpools, spendThisMonthCents: spendBetween(db, monthBounds(now)) };
}

/**
 * Low stock: staple rules (reorder_rules, staple = 1) whose product (not archived) has fewer sealed
 * spools than minSealed (when > 0), fewer grams on hand than minGrams (when set) or fewer days left
 * at the recent pace than minDays (when set and the forecast is known), fewest sealed first. On hand = sealed + open + loaded spools and their remaining grams (AMS-followed spools
 * included, as Home and Inventory show them); ordered spools are reported apart (ordered / orderedG)
 * and never count as on hand. Home's "Low stock" card, the alerts / shopping list and the TV use it.
 */
export function listLowStock(db: DbLike, now: number = Date.now()): LowStockItem[] {
  return listStaples(db, now)
    .filter((s) => s.low)
    .map(lowItem)
    .sort((a, b) => a.sealed - b.sealed || a.label.localeCompare(b.label));
}

function lowItem(s: StapleItem): LowStockItem {
  const item: Partial<StapleItem> = { ...s };
  delete item.low;
  return item as LowStockItem;
}

/** A staple with its stock and whether it is low (sealedLow / gramsLow say which limit tripped). */
export interface StapleItem extends LowStockItem {
  low: boolean;
}

/**
 * Every staple (not archived product) with its stock, the same figures as listLowStock: low ones
 * first (fewest sealed first), then the rest by label. Home's "Staples" card (the owner, 2026-12-13:
 * "track our staples and what we have").
 */
export function listStaples(db: DbLike, now: number = Date.now()): StapleItem[] {
  const rules = db
    .select({ rule: reorderRules, product: products, brandName: brands.name })
    .from(reorderRules)
    .innerJoin(products, eq(reorderRules.productId, products.id))
    .innerJoin(brands, eq(products.brandId, brands.id))
    .where(and(eq(reorderRules.staple, true), isNull(products.archivedAt)))
    .all();
  const staples: StapleItem[] = [];
  if (rules.length) {
    const statusRows = db
      .select({ productId: spools.productId, status: spools.status, n: sql<number>`count(*)`, grams: sql<number>`coalesce(sum(${spools.remainingG}), 0)` })
      .from(spools)
      .where(inArray(spools.productId, rules.map((r) => r.product.id)))
      .groupBy(spools.productId, spools.status)
      .all();
    // Runs-out forecast: every staple's counted uses in one query (src/lib/forecast).
    const samples = loadUseSamples(db, rules.map((r) => r.product.id));
    for (const { rule, product: p, brandName } of rules) {
      const rate = usageRate(samples.get(p.id) ?? [], now);
      const n = (status: SpoolStatus) =>
        Number(statusRows.find((r) => r.productId === p.id && r.status === status)?.n ?? 0);
      const grams = (status: SpoolStatus) =>
        Number(statusRows.find((r) => r.productId === p.id && r.status === status)?.grams ?? 0);
      const stock: StapleStock = {
        sealed: n("sealed"),
        inUse: n("open") + n("loaded"),
        minSealed: rule.minSealed,
        remainingG: Math.round((grams("sealed") + grams("open") + grams("loaded")) * 10) / 10,
        minGrams: rule.minGrams ?? null,
        ordered: n("ordered"),
        orderedG: Math.round(grams("ordered") * 10) / 10,
        netWeightG: p.netWeightG,
        minDays: rule.minDays ?? null,
        dailyG: rate.known ? rate.dailyG : null,
      };
      staples.push({
        low: stapleLow(stock),
        ...stock,
        productId: p.id,
        label: productLabel({ brandName, line: p.line, material: p.material, colorName: p.colorName }),
        brandName,
        line: p.line,
        material: p.material,
        colorName: p.colorName,
        storeHex: p.storeHex,
        colorHexes: p.colorHexes,
        storeUrl: p.storeUrl,
        sealedLow: sealedLow(stock),
        gramsLow: gramsLow(stock),
        daysLow: daysLow(stock),
        forecast: { rate, daysLeft: daysLeftAt(stock.remainingG, rate) },
      });
    }
    staples.sort(
      (a, b) => Number(b.low) - Number(a.low) || (a.low ? a.sealed - b.sealed : 0) || a.label.localeCompare(b.label),
    );
  }

  return staples;
}

/** Spend in [start, end): purchase totals by order date (else received/created), plus loose priced spools. */
export function spendBetween(db: DbLike, { start, end }: { start: Date; end: Date }): number {
  const purchaseDate = sql`coalesce(${purchases.orderedAt}, ${purchases.receivedAt}, ${purchases.createdAt})`;
  const inMonth = db
    .select()
    .from(purchases)
    .where(and(gte(purchaseDate, start.getTime()), lt(purchaseDate, end.getTime())))
    .all();
  let total = 0;
  if (inMonth.length) {
    const sums = new Map(
      db
        .select({ purchaseId: spools.purchaseId, sum: sql<number | null>`sum(${spools.pricePaidCents})` })
        .from(spools)
        .where(inArray(spools.purchaseId, inMonth.map((p) => p.id)))
        .groupBy(spools.purchaseId)
        .all()
        .map((r) => [r.purchaseId!, r.sum === null ? null : Number(r.sum)]),
    );
    for (const p of inMonth) total += computeTotalCents(p, sums.get(p.id) ?? null) ?? 0;
  }
  const spoolDate = sql`coalesce(${spools.orderedAt}, ${spools.receivedAt}, ${spools.createdAt})`;
  const loose = db
    .select({ sum: sql<number | null>`sum(${spools.pricePaidCents})` })
    .from(spools)
    .where(and(isNull(spools.purchaseId), gte(spoolDate, start.getTime()), lt(spoolDate, end.getTime())))
    .get();
  total += Number(loose?.sum ?? 0);
  return total;
}
