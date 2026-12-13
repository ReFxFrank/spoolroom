/**
 * Filament cost math for print history (pure, client-safe; no DB, no server-only imports).
 *
 * The rule (docs/how-it-works.md, "Print history"), the same split Phase 6 stats uses for cost per kg:
 * - A spool's cost is its share of its purchase total (shipping and tax included): by spool price
 *   when every spool of the purchase is priced, else by net grams. A spool without a purchase costs
 *   its own price, in the app currency. Unknown either way = no price.
 * - Cost of grams from a spool = grams x (spool cost / its net filament grams when new).
 * - Money is integer cents per currency. Shares are kept fractional while summing and rounded once
 *   per currency at the end, so 3 x 0.4 cents makes 1 cent, not 0.
 */

export interface CostSplitSpool {
  id: number;
  pricePaidCents: number | null;
  initialNetG: number;
}

/**
 * Splits a purchase total over its spools: by spool price when every spool is priced (and the prices
 * add up to more than 0), else by net grams. Returns fractional cents per spool id. Empty when the
 * spools hold no grams to split by.
 */
export function splitPurchaseTotal(totalCents: number, list: readonly CostSplitSpool[]): Map<number, number> {
  const out = new Map<number, number>();
  if (!Number.isFinite(totalCents) || list.length === 0) return out;
  const priced = list.filter((s) => s.pricePaidCents !== null && Number.isFinite(s.pricePaidCents));
  const priceSum = priced.reduce((sum, s) => sum + s.pricePaidCents!, 0);
  const byPrice = priced.length === list.length && priceSum > 0;
  const weightSum = list.reduce((sum, s) => sum + (Number.isFinite(s.initialNetG) && s.initialNetG > 0 ? s.initialNetG : 0), 0);
  if (!byPrice && weightSum <= 0) return out;
  for (const s of list) {
    const share = byPrice ? s.pricePaidCents! / priceSum : Math.max(0, s.initialNetG) / weightSum;
    out.set(s.id, totalCents * share);
  }
  return out;
}

/** What one spool cost and what a gram of it costs, in its currency. */
export interface SpoolCost {
  currency: string;
  /** The spool's cost (fractional cents). */
  cents: number;
  /** cents / net grams when new (fractional). */
  centsPerGram: number;
}

/** A spool's cost from its share (or own price) and net grams; null when either is unknown. */
export function spoolCost(cents: number | null | undefined, initialNetG: number, currency: string): SpoolCost | null {
  if (cents === null || cents === undefined || !Number.isFinite(cents) || cents < 0) return null;
  if (!Number.isFinite(initialNetG) || initialNetG <= 0) return null;
  return { currency, cents, centsPerGram: cents / initialNetG };
}

/** Fractional cents for these grams of the spool (null = no price). */
export function gramsCostCents(grams: number, cost: SpoolCost | null): number | null {
  if (!cost || !Number.isFinite(grams) || grams < 0) return null;
  return grams * cost.centsPerGram;
}

/** Integer cents in one currency. */
export interface Money {
  currency: string;
  cents: number;
}

/** Sums fractional amounts per currency. Keep it fractional until `moneyList`. */
export type MoneySum = Map<string, number>;

export function addMoney(sum: MoneySum, currency: string, cents: number): MoneySum {
  if (Number.isFinite(cents)) sum.set(currency, (sum.get(currency) ?? 0) + cents);
  return sum;
}

export function mergeMoney(into: MoneySum, from: MoneySum | readonly Money[]): MoneySum {
  const entries = from instanceof Map ? [...from.entries()] : from.map((m) => [m.currency, m.cents] as const);
  for (const [currency, cents] of entries) addMoney(into, currency, cents);
  return into;
}

/** Rounded once per currency; the app currency first, then the others alphabetically. */
export function moneyList(sum: MoneySum, appCurrency: string): Money[] {
  return [...sum.entries()]
    .map(([currency, cents]) => ({ currency, cents: Math.round(cents) }))
    .sort((a, b) => (a.currency === appCurrency ? -1 : b.currency === appCurrency ? 1 : a.currency.localeCompare(b.currency)));
}

/** Cost of a print's lines. `grams` is what the line used; `cost` null when it can't be priced. */
export interface CostLine {
  grams: number;
  cost: SpoolCost | null;
}

export type PrintCostState =
  /** Every line priced. */
  | "full"
  /** Some lines priced, some not. */
  | "partial"
  /** Grams known but nothing priced. */
  | "none"
  /** No grams yet (printing, waiting for Bambu Cloud, or nothing booked). */
  | "pending";

export interface PrintCost {
  state: PrintCostState;
  /** Fractional cents per currency (round with moneyList). */
  sum: MoneySum;
  /** Grams of lines that couldn't be priced. */
  unpricedG: number;
}

export function printCost(lines: readonly CostLine[]): PrintCost {
  const sum: MoneySum = new Map();
  let priced = 0;
  let unpricedG = 0;
  let any = 0;
  for (const l of lines) {
    if (!(l.grams > 0)) continue;
    any++;
    const c = gramsCostCents(l.grams, l.cost);
    if (c === null || !l.cost) {
      unpricedG += l.grams;
      continue;
    }
    priced++;
    addMoney(sum, l.cost.currency, c);
  }
  const state: PrintCostState = any === 0 ? "pending" : priced === any ? "full" : priced === 0 ? "none" : "partial";
  return { state, sum, unpricedG };
}
