/**
 * Stats aggregations (Phase 6): spend per month, grams used per month by material, cost per kg by
 * brand, most-used colors and a summary row. Server-only, synchronous, read-only; every function
 * takes the db and a resolved range (src/lib/stats/range.ts) and returns plain numbers.
 *
 * Counting rules (also in docs/how-it-works.md, "Phase 6: stats"):
 * - Spend: a purchase counts its total (stored total, else subtotal + shipping + tax - discount,
 *   else the sum of its spool prices plus extras; `computeTotalCents`) in the month of its order
 *   date, else received date, else created date, in the purchase's currency. A priced spool without
 *   a purchase counts its price in the month of its order / received / created date, in the app
 *   currency. Exactly Home's "Spend this month" rule, split by month and currency.
 * - Grams used: built from usage_events per spool in time order. A negative delta (print booking,
 *   weigh-in, AMS reading, remaining set by hand, "Mark empty") is use in the month it happened. A
 *   positive delta is a correction, never use: it takes grams back from that spool's most recent
 *   earlier use (last in, first out, possibly in an earlier month) and is otherwise dropped.
 *   "initial" events set the starting weight and are never use. Weights only, so nothing is counted
 *   twice: a print booking and a later weigh-in each record only their own change.
 * - Cost per kg by brand: what the spools of a brand cost divided by their net weight when new.
 *   A spool's cost is its share of its purchase total (by spool price when every spool of the
 *   purchase is priced, else by net grams), or its own price without a purchase. Spools whose cost
 *   is unknown count neither money nor kg. Dated like spend.
 * - Third-party and Bambu filament are counted the same way: nothing here reads Bambu fields.
 */
import "server-only";
import { and, asc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { brands, products, purchases, spools, usageEvents } from "@/db/schema/inventory";
import { printerSyncPrintJobs } from "@/db/schema/printer-sync";
import type { DbLike } from "@/lib/inventory/db";
import { foldText, pickerSwatchHex, productLabel } from "@/lib/inventory/product-search";
import { computeTotalCents } from "@/lib/inventory/purchases";
import { IN_STOCK_STATUSES } from "@/lib/inventory/queries";
import { filamentType } from "@/lib/inventory/filament-type";
import { getSettings } from "@/lib/inventory/settings";
import { addMoney, moneyList, splitPurchaseTotal, type Money, type MoneySum } from "@/lib/prints/cost";
import { printsSummary, type PrintsSummary } from "@/lib/prints/service";
import { monthKey, monthStart, resolveStatsRange, type StatsRange, type StatsRangeKey } from "./range";
import { walkUsage, type UseAt } from "./usage-walk";

/** Materials beyond this many (by grams used in the range) fold into "Other". */
export const MAX_MATERIALS = 6;
/** Most-used colors list length. */
export const TOP_COLORS = 8;
export const OTHER_MATERIAL = "Other";

const round1 = (g: number) => Math.round(g * 10) / 10;
const inRange = (at: number, range: Pick<StatsRange, "start" | "end">) => at >= range.start.getTime() && at < range.end.getTime();

// ---------------------------------------------------------------------------
// Money: purchases and priced spools
// ---------------------------------------------------------------------------

interface SpendEntry {
  at: number;
  cents: number;
  currency: string;
  /** Where it came from: a purchase, or a priced spool without one. */
  purchaseId: number | null;
  spoolId: number | null;
}

interface SpoolCost {
  at: number;
  brandId: number;
  brandName: string;
  currency: string;
  cents: number;
  grams: number;
}

function dateOf(row: { orderedAt: Date | null; receivedAt: Date | null; createdAt: Date }): number {
  return (row.orderedAt ?? row.receivedAt ?? row.createdAt).getTime();
}

/** Every spend entry and every spool cost share, undated-range (callers filter). */
function loadMoney(db: DbLike): { spend: SpendEntry[]; costs: SpoolCost[] } {
  const appCurrency = getSettings(db).currency;
  const rows = db
    .select({
      id: spools.id,
      purchaseId: spools.purchaseId,
      pricePaidCents: spools.pricePaidCents,
      initialNetG: spools.initialNetG,
      orderedAt: spools.orderedAt,
      receivedAt: spools.receivedAt,
      createdAt: spools.createdAt,
      brandId: brands.id,
      brandName: brands.name,
    })
    .from(spools)
    .innerJoin(products, eq(spools.productId, products.id))
    .innerJoin(brands, eq(products.brandId, brands.id))
    .all();
  const byPurchase = new Map<number, typeof rows>();
  const spend: SpendEntry[] = [];
  const costs: SpoolCost[] = [];
  for (const s of rows) {
    if (s.purchaseId !== null) {
      const list = byPurchase.get(s.purchaseId) ?? [];
      list.push(s);
      byPurchase.set(s.purchaseId, list);
    } else if (s.pricePaidCents !== null) {
      const at = dateOf(s);
      spend.push({ at, cents: s.pricePaidCents, currency: appCurrency, purchaseId: null, spoolId: s.id });
      costs.push({ at, brandId: s.brandId, brandName: s.brandName, currency: appCurrency, cents: s.pricePaidCents, grams: s.initialNetG });
    }
  }
  for (const p of db.select().from(purchases).all()) {
    const list = byPurchase.get(p.id) ?? [];
    const priced = list.filter((s) => s.pricePaidCents !== null);
    const priceSum = priced.reduce((sum, s) => sum + s.pricePaidCents!, 0);
    const total = computeTotalCents(p, priced.length ? priceSum : null);
    if (total === null) continue;
    const at = dateOf(p);
    spend.push({ at, cents: total, currency: p.currency, purchaseId: p.id, spoolId: null });
    if (list.length === 0) continue;
    // The same split print history uses for the cost of grams (src/lib/prints/cost.ts).
    const shares = splitPurchaseTotal(total, list);
    for (const s of list) {
      const cents = shares.get(s.id);
      if (cents === undefined) continue;
      costs.push({ at, brandId: s.brandId, brandName: s.brandName, currency: p.currency, cents, grams: s.initialNetG });
    }
  }
  return { spend, costs };
}

function currencyOrder(appCurrency: string) {
  return (a: string, b: string) => (a === appCurrency ? -1 : b === appCurrency ? 1 : a.localeCompare(b));
}

export interface SpendSeries {
  currency: string;
  months: { month: string; cents: number }[];
  totalCents: number;
}

/** Spend per month in the range, one series per currency (app currency first); [] when nothing was spent. */
export function spendByMonth(db: DbLike, range: StatsRange, money = loadMoney(db)): SpendSeries[] {
  const byCurrency = new Map<string, Map<string, number>>();
  for (const e of money.spend) {
    if (!inRange(e.at, range)) continue;
    const months = byCurrency.get(e.currency) ?? new Map<string, number>();
    const key = monthKey(e.at);
    months.set(key, (months.get(key) ?? 0) + e.cents);
    byCurrency.set(e.currency, months);
  }
  return [...byCurrency.keys()].sort(currencyOrder(getSettings(db).currency)).map((currency) => {
    const months = byCurrency.get(currency)!;
    const list = range.months.map((month) => ({ month, cents: Math.round(months.get(month) ?? 0) }));
    return { currency, months: list, totalCents: list.reduce((sum, m) => sum + m.cents, 0) };
  });
}

/**
 * Spend in [start, end) per currency, rounded once, the app currency first ([] when nothing was
 * spent): Stats' spend rule over any window (the weekly summary). `skipPurchaseIds` leaves purchases
 * out and `skipSpoolIds` loose priced spools (sample data).
 */
export function spendInWindow(
  db: DbLike,
  window: { start: Date; end: Date },
  opts: { skipPurchaseIds?: ReadonlySet<number>; skipSpoolIds?: ReadonlySet<number> } = {},
): Money[] {
  const appCurrency = getSettings(db).currency;
  const sum: MoneySum = new Map();
  for (const e of loadMoney(db).spend) {
    if (!inRange(e.at, window)) continue;
    if (e.purchaseId !== null && opts.skipPurchaseIds?.has(e.purchaseId)) continue;
    if (e.spoolId !== null && opts.skipSpoolIds?.has(e.spoolId)) continue;
    addMoney(sum, e.currency, e.cents);
  }
  return moneyList(sum, appCurrency).filter((m) => m.cents !== 0);
}

export interface BrandCost {
  brandId: number;
  brandName: string;
  currency: string;
  /** Spent on the brand's spools in the range (their cost shares), integer cents. */
  cents: number;
  /** Net grams of those spools when new. */
  grams: number;
  spools: number;
  /** cents / kg, rounded to whole cents. */
  centsPerKg: number;
}

/** Cost per kg by brand (and currency) for spools bought in the range, most expensive per kg first. */
export function costPerKgByBrand(db: DbLike, range: StatsRange, money = loadMoney(db)): BrandCost[] {
  const map = new Map<string, Omit<BrandCost, "centsPerKg">>();
  for (const c of money.costs) {
    if (!inRange(c.at, range)) continue;
    const key = `${c.brandId}|${c.currency}`;
    const entry = map.get(key) ?? { brandId: c.brandId, brandName: c.brandName, currency: c.currency, cents: 0, grams: 0, spools: 0 };
    entry.cents += c.cents;
    entry.grams += c.grams;
    entry.spools += 1;
    map.set(key, entry);
  }
  return [...map.values()]
    .filter((b) => b.grams > 0)
    .map((b) => ({ ...b, cents: Math.round(b.cents), grams: round1(b.grams), centsPerKg: Math.round((b.cents / b.grams) * 1000) }))
    .sort((a, b) => b.centsPerKg - a.centsPerKg || a.brandName.localeCompare(b.brandName));
}

// ---------------------------------------------------------------------------
// Grams used
// ---------------------------------------------------------------------------

/** One spool's use in one month, after corrections (grams > 0). */
export interface UseEntry {
  spoolId: number;
  productId: number;
  month: string;
  grams: number;
}

/**
 * Grams used per spool and month over the whole history (see the counting rules at the top). The
 * range filter is applied by callers on `month`, after corrections, so a correction in a later
 * month still lowers the month the grams were first booked in.
 */
export function usageEntries(db: DbLike): UseEntry[] {
  return usesAt(db).map((u) => ({ spoolId: u.spoolId, productId: u.productId, month: monthKey(u.at), grams: u.grams }));
}

/** Every counted use with its exact moment (the same walk as usageEntries; the weekly summary filters by time). */
export function usesAt(db: DbLike): UseAt[] {
  const events = db
    .select({
      spoolId: usageEvents.spoolId,
      productId: spools.productId,
      kind: usageEvents.kind,
      occurredAt: usageEvents.occurredAt,
      gramsDelta: usageEvents.gramsDelta,
      remainingG: usageEvents.remainingG,
    })
    .from(usageEvents)
    .innerJoin(spools, eq(usageEvents.spoolId, spools.id))
    .orderBy(asc(usageEvents.spoolId), asc(usageEvents.occurredAt), asc(usageEvents.id))
    .all();
  // The shared walk (src/lib/stats/usage-walk.ts), also used by the runs-out forecast.
  return walkUsage(events);
}

export interface MaterialUse {
  /** Display name (first spelling seen), or "Other". */
  material: string;
  months: { month: string; grams: number }[];
  totalG: number;
}

export interface MaterialUseByMonth {
  materials: MaterialUse[];
  /** Grams used per month over every material. */
  totals: { month: string; grams: number }[];
  totalG: number;
}

/** Grams used per month by material in the range; materials largest first, the smallest beyond MAX_MATERIALS as "Other". */
export function gramsByMaterialMonth(db: DbLike, range: StatsRange, uses = usageEntries(db)): MaterialUseByMonth {
  const monthSet = new Set(range.months);
  const productMaterial = materialsOf(db, [...new Set(uses.map((u) => u.productId))]);
  const byMaterial = new Map<string, { material: string; months: Map<string, number>; total: number }>();
  for (const u of uses) {
    if (!monthSet.has(u.month)) continue;
    const raw = productMaterial.get(u.productId) ?? "?";
    const key = foldText(raw);
    const entry = byMaterial.get(key) ?? { material: raw, months: new Map<string, number>(), total: 0 };
    entry.months.set(u.month, (entry.months.get(u.month) ?? 0) + u.grams);
    entry.total += u.grams;
    byMaterial.set(key, entry);
  }
  const sorted = [...byMaterial.values()].sort((a, b) => b.total - a.total || a.material.localeCompare(b.material));
  const kept = sorted.length > MAX_MATERIALS ? sorted.slice(0, MAX_MATERIALS - 1) : sorted;
  const rest = sorted.slice(kept.length);
  if (rest.length) {
    const other = { material: OTHER_MATERIAL, months: new Map<string, number>(), total: 0 };
    for (const r of rest) {
      for (const [m, g] of r.months) other.months.set(m, (other.months.get(m) ?? 0) + g);
      other.total += r.total;
    }
    kept.push(other);
  }
  const materials = kept.map((m) => ({
    material: m.material,
    months: range.months.map((month) => ({ month, grams: round1(m.months.get(month) ?? 0) })),
    totalG: round1(m.total),
  }));
  const totals = range.months.map((month) => ({
    month,
    grams: round1(kept.reduce((sum, m) => sum + (m.months.get(month) ?? 0), 0)),
  }));
  return { materials, totals, totalG: round1(kept.reduce((sum, m) => sum + m.total, 0)) };
}

function materialsOf(db: DbLike, productIds: number[]): Map<number, string> {
  if (productIds.length === 0) return new Map();
  return new Map(
    db
      .select({ id: products.id, material: products.material, line: products.line })
      .from(products)
      .where(inArray(products.id, productIds))
      .all()
      // Filament type: PLA Matte apart from PLA (filament-type.ts).
      .map((p) => [p.id, filamentType(p.material, p.line)]),
  );
}

export interface ColorUse {
  productId: number;
  /** "Bambu Lab PLA Basic Jade White". */
  label: string;
  brandName: string;
  material: string;
  colorName: string;
  /** Swatch hex(es): the color list when multi-color, else store hex, else first color hex; null = unknown. */
  hex: string | readonly string[] | null;
  /** Grams used in the range. */
  grams: number;
}

export interface TopColors {
  colors: ColorUse[];
  /** How many products (colors) had any use in the range, including those past the top list. */
  productCount: number;
}

/** Most-used colors (products) by grams in the range, top TOP_COLORS. */
export function mostUsedColors(db: DbLike, range: StatsRange, uses = usageEntries(db)): TopColors {
  const monthSet = new Set(range.months);
  const grams = new Map<number, number>();
  for (const u of uses) if (monthSet.has(u.month)) grams.set(u.productId, (grams.get(u.productId) ?? 0) + u.grams);
  const ranked = [...grams.entries()].filter(([, g]) => round1(g) > 0).sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const top = ranked.slice(0, TOP_COLORS);
  if (top.length === 0) return { colors: [], productCount: 0 };
  const info = new Map(
    db
      .select({ p: products, brandName: brands.name })
      .from(products)
      .innerJoin(brands, eq(products.brandId, brands.id))
      .where(inArray(products.id, top.map(([id]) => id)))
      .all()
      .map((r) => [r.p.id, r]),
  );
  const colors = top.flatMap(([id, g]) => {
    const r = info.get(id);
    if (!r) return [];
    return [
      {
        productId: id,
        label: productLabel({ brandName: r.brandName, line: r.p.line, material: r.p.material, colorName: r.p.colorName }),
        brandName: r.brandName,
        material: r.p.material,
        colorName: r.p.colorName,
        hex: pickerSwatchHex(r.p),
        grams: round1(g),
      },
    ];
  });
  return { colors, productCount: ranked.length };
}

export interface ColorMonths extends Omit<ColorUse, "grams" | "material"> {
  months: { month: string; grams: number }[];
  totalG: number;
}

export interface ColorUseByMonth {
  /** The most used first, at most TOP_COLORS: the same ones as mostUsedColors. */
  colors: ColorMonths[];
  /** Everything else together; null when there is nothing else. */
  other: { months: { month: string; grams: number }[]; totalG: number } | null;
  totals: { month: string; grams: number }[];
  totalG: number;
}

/**
 * Grams used per month by color in the range. By product: the same name and hex from two brands
 * stay two entries.
 */
export function gramsByColorMonth(db: DbLike, range: StatsRange, uses = usageEntries(db), top = mostUsedColors(db, range, uses)): ColorUseByMonth {
  const index = new Map(range.months.map((m, i) => [m, i]));
  const rows = new Map<number | "other", number[]>();
  const kept = new Set(top.colors.map((c) => c.productId));
  const sums = range.months.map(() => 0);
  for (const u of uses) {
    const i = index.get(u.month);
    if (i === undefined) continue;
    const key = kept.has(u.productId) ? u.productId : "other";
    const row = rows.get(key) ?? range.months.map(() => 0);
    row[i] += u.grams;
    sums[i] += u.grams;
    rows.set(key, row);
  }
  const series = (row: readonly number[]) => ({
    months: range.months.map((month, i) => ({ month, grams: round1(row[i]) })),
    totalG: round1(row.reduce((a, b) => a + b, 0)),
  });
  const rest = rows.get("other");
  const other = rest ? series(rest) : null;
  const all = series(sums);
  return {
    colors: top.colors.map((c) => ({
      productId: c.productId,
      label: c.label,
      brandName: c.brandName,
      colorName: c.colorName,
      hex: c.hex,
      ...series(rows.get(c.productId)!),
    })),
    other: other && other.totalG > 0 ? other : null,
    totals: all.months,
    totalG: all.totalG,
  };
}

// ---------------------------------------------------------------------------
// Summary row
// ---------------------------------------------------------------------------

export interface StatsSummary {
  /** Sealed, open and loaded spools. */
  spoolsOnHand: number;
  /** Grams left on them. */
  gramsOnHand: number;
  /** App currency. */
  currency: string;
  /** Spend this calendar month / year in the app currency (other currencies are not mixed in). */
  spentThisMonthCents: number;
  spentThisYearCents: number;
  /** Other currencies with spend this year (not mixed in; shown as a note). */
  otherCurrencies: string[];
  /** Grams used this calendar month (after corrections). */
  printedThisMonthG: number;
}

export function statsSummary(db: DbLike, now: Date, money = loadMoney(db), uses = usageEntries(db)): StatsSummary {
  const stock = db
    .select({ n: sql<number>`count(*)`, g: sql<number>`coalesce(sum(${spools.remainingG}), 0)` })
    .from(spools)
    .where(inArray(spools.status, IN_STOCK_STATUSES))
    .get();
  const currency = getSettings(db).currency;
  const month = { start: monthStart(now), end: monthStart(now, 1) };
  const year = { start: new Date(now.getFullYear(), 0, 1), end: new Date(now.getFullYear() + 1, 0, 1) };
  let spentThisMonthCents = 0;
  let spentThisYearCents = 0;
  const other = new Set<string>();
  for (const e of money.spend) {
    if (!inRange(e.at, year)) continue;
    if (e.currency !== currency) {
      other.add(e.currency);
      continue;
    }
    spentThisYearCents += e.cents;
    if (inRange(e.at, month)) spentThisMonthCents += e.cents;
  }
  const thisMonth = monthKey(now);
  return {
    spoolsOnHand: Number(stock?.n ?? 0),
    gramsOnHand: round1(Number(stock?.g ?? 0)),
    currency,
    spentThisMonthCents: Math.round(spentThisMonthCents),
    spentThisYearCents: Math.round(spentThisYearCents),
    otherCurrencies: [...other].sort(),
    printedThisMonthG: round1(uses.filter((u) => u.month === thisMonth).reduce((sum, u) => sum + u.grams, 0)),
  };
}

// ---------------------------------------------------------------------------
// Everything for the Stats page
// ---------------------------------------------------------------------------

export interface StatsData {
  range: StatsRange;
  summary: StatsSummary;
  spend: SpendSeries[];
  materials: MaterialUseByMonth;
  brands: BrandCost[];
  colors: TopColors;
  /** The same colors month by month. */
  colorMonths: ColorUseByMonth;
  /** Prints started this calendar month (print history). */
  printsThisMonth: number;
  /** Prints started in the range (print history): count, grams and filament cost. */
  prints: PrintsSummary;
  /** Nothing to show anywhere: no spools on hand, no dated spend and no use ever. */
  empty: boolean;
}

/** How many prints started in [start, end). */
export function printsStartedIn(db: DbLike, window: { start: Date; end: Date }): number {
  const row = db
    .select({ n: sql<number>`count(*)` })
    .from(printerSyncPrintJobs)
    .where(and(gte(printerSyncPrintJobs.startedAt, window.start.getTime()), lt(printerSyncPrintJobs.startedAt, window.end.getTime())))
    .get();
  return Number(row?.n ?? 0);
}

/** Oldest dated purchase, priced spool or non-initial usage event (epoch ms), for "All time". */
export function earliestActivity(db: DbLike, money = loadMoney(db)): number | null {
  let min: number | null = null;
  for (const e of money.spend) if (min === null || e.at < min) min = e.at;
  const firstUse = db
    .select({ at: sql<number | null>`min(${usageEvents.occurredAt})` })
    .from(usageEvents)
    .where(sql`${usageEvents.kind} <> 'initial'`)
    .get();
  const at = firstUse?.at === null || firstUse?.at === undefined ? null : Number(firstUse.at);
  if (at !== null && (min === null || at < min)) min = at;
  return min;
}

export function buildStats(db: DbLike, rangeKey: StatsRangeKey, now: Date = new Date()): StatsData {
  const money = loadMoney(db);
  const uses = usageEntries(db);
  const earliest = earliestActivity(db, money);
  const range = resolveStatsRange(rangeKey, now, earliest);
  const summary = statsSummary(db, now, money, uses);
  const colors = mostUsedColors(db, range, uses);
  return {
    range,
    summary,
    spend: spendByMonth(db, range, money),
    materials: gramsByMaterialMonth(db, range, uses),
    brands: costPerKgByBrand(db, range, money),
    colors,
    colorMonths: gramsByColorMonth(db, range, uses, colors),
    printsThisMonth: printsStartedIn(db, { start: monthStart(now), end: monthStart(now, 1) }),
    prints: printsSummary(db, range, summary.currency),
    empty: earliest === null && summary.spoolsOnHand === 0,
  };
}
