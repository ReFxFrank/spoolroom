/**
 * Sale alerts: the change rules, the schedule and the wording (pure, client-safe: no DB, no network).
 *
 * Change rules (SPOOLROOM's own thresholds, docs/how-it-works.md "Sale alerts"):
 * - The first reading of a link is the baseline: nothing is sent. So is a reading in another
 *   currency than the last one (prices in two currencies are never compared).
 * - A price drop counts when it is at least 5 % of the previous reading or at least 1.00 in that
 *   currency, whichever is smaller. It is announced when the store doesn't say it is out of stock;
 *   a drop while out of stock is kept quietly and mentioned when it comes back.
 * - Out of stock → in stock is announced (with the sale price when there is one).
 * - "On sale" lasts while the price stays at or below the drop: any rise ends it.
 *
 * Schedule: one check per product a day; errors back off 1 h, 6 h, then daily; a 429 / 403 leaves
 * the whole store alone for a day; a page with no readable price is looked at again weekly;
 * "Check now" once per product per 10 minutes.
 */

export const DAY_MS = 24 * 3600_000;
/** A watched product is read once a day. */
export const CHECK_EVERY_MS = DAY_MS;
/** After failed checks in a row: 1 h, 6 h, then once a day. */
export const RETRY_DELAYS_MS = [3600_000, 6 * 3600_000] as const;
/** A store that answered 429 or 403 is left alone this long (every product on it). */
export const BLOCKED_FOR_MS = DAY_MS;
/** A page with no price SPOOLROOM can read is looked at again after this long. */
export const UNREADABLE_RECHECK_MS = 7 * DAY_MS;
/** "Check now": once per product per 10 minutes. */
export const MANUAL_LIMIT_MS = 10 * 60_000;
/** A drop counts from 5 % of the previous price ... */
export const DROP_MIN_FRACTION = 0.05;
/** ... or from 1.00 in its currency, whichever is smaller. */
export const DROP_MIN_CENTS = 100;
/** "On sale" is shown only while the reading is this fresh. */
export const SALE_FRESH_MS = 3 * DAY_MS;
/** Price history kept per product (one row per change). */
export const HISTORY_CAP = 30;
/** App setting: who turned sale pushes off for themselves ({ owner: boolean, members: number[] }). */
export const SALE_PUSH_OFF_KEY = "sale_push_off";

export interface WatchPrice {
  priceCents: number | null;
  currency: string | null;
  available: boolean | null;
  saleFromCents: number | null;
  saleAt: number | null;
  lowestCents: number | null;
  lowestAt: number | null;
}

export interface NewReading {
  priceCents: number;
  currency: string;
  available: boolean | null;
}

/** baseline = first reading; drop / back / drop_back are announced; quiet = recorded only. */
export type SaleChange = "baseline" | "drop" | "back" | "drop_back" | "quiet";

export interface AppliedReading {
  next: WatchPrice;
  change: SaleChange;
  /** The price to show as "was" (the previous reading for a drop, the pre-sale price when back on sale). */
  wasCents: number | null;
  /** True when price, currency or stock changed (a history row). */
  changed: boolean;
}

/** True when going from `prev` to `next` cents is a drop worth a push (see the file comment). */
export function isNotableDrop(prev: number, next: number): boolean {
  const d = prev - next;
  return d > 0 && (d >= DROP_MIN_CENTS || d >= prev * DROP_MIN_FRACTION);
}

/** Applies one reading to the stored state (pure). */
export function applyReading(prev: WatchPrice, r: NewReading, now: number): AppliedReading {
  if (prev.priceCents === null || prev.currency !== r.currency) {
    return {
      next: { priceCents: r.priceCents, currency: r.currency, available: r.available, saleFromCents: null, saleAt: null, lowestCents: r.priceCents, lowestAt: now },
      change: "baseline",
      wasCents: null,
      changed: true,
    };
  }
  const old = prev.priceCents;
  const drop = isNotableDrop(old, r.priceCents);
  const back = prev.available === false && r.available === true;
  let saleFromCents = prev.saleFromCents;
  let saleAt = prev.saleAt;
  if (r.priceCents > old) {
    saleFromCents = null;
    saleAt = null;
  } else if (drop) {
    saleFromCents = prev.saleFromCents ?? old;
    saleAt = now;
  }
  if (saleFromCents !== null && r.priceCents >= saleFromCents) {
    saleFromCents = null;
    saleAt = null;
  }
  const lower = prev.lowestCents === null || r.priceCents < prev.lowestCents;
  const next: WatchPrice = {
    priceCents: r.priceCents,
    currency: r.currency,
    available: r.available,
    saleFromCents,
    saleAt,
    lowestCents: lower ? r.priceCents : prev.lowestCents,
    lowestAt: lower ? now : prev.lowestAt,
  };
  const changed = r.priceCents !== old || r.available !== prev.available;
  let change: SaleChange = "quiet";
  let wasCents: number | null = null;
  if (drop && r.available !== false) {
    change = back ? "drop_back" : "drop";
    wasCents = back && saleFromCents !== null ? saleFromCents : old;
  } else if (back) {
    change = saleFromCents !== null ? "drop_back" : "back";
    wasCents = saleFromCents;
  }
  return { next, change, wasCents, changed };
}

/**
 * True while the latest reading is a drop that still holds: read in the last 3 days, not out of
 * stock, and the link still readable (a later network error keeps it; "can't watch" ends it).
 */
export function isOnSale(w: { status: string; priceCents: number | null; saleFromCents: number | null; available: boolean | null; readAt: number | null }, now: number): boolean {
  return (
    w.status !== "unreadable" &&
    w.status !== "pending" &&
    w.priceCents !== null &&
    w.saleFromCents !== null &&
    w.priceCents < w.saleFromCents &&
    w.available !== false &&
    w.readAt !== null &&
    now - w.readAt <= SALE_FRESH_MS
  );
}

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------

export type CheckOutcome = "ok" | "unreadable" | "error" | "blocked";

/** When to check again after an outcome (`attempts` = failed checks in a row, this one included). */
export function nextCheckAfter(outcome: CheckOutcome, attempts: number, now: number): number {
  switch (outcome) {
    case "ok":
      return now + CHECK_EVERY_MS;
    case "unreadable":
      return now + UNREADABLE_RECHECK_MS;
    case "blocked":
      return now + BLOCKED_FOR_MS;
    case "error":
      return now + (RETRY_DELAYS_MS[attempts - 1] ?? CHECK_EVERY_MS);
  }
}

/** Minutes until "Check now" is allowed again (0 = now). */
export function manualWaitMinutes(manualAt: number | null, now: number): number {
  if (manualAt === null) return 0;
  const left = manualAt + MANUAL_LIMIT_MS - now;
  return left > 0 ? Math.ceil(left / 60_000) : 0;
}

/** True when an HTTP status means "stop asking for a day". */
export function isBlockingStatus(status: number | undefined): boolean {
  return status === 429 || status === 403;
}

// ---------------------------------------------------------------------------
// Wording
// ---------------------------------------------------------------------------

/** "19.99" (cents in the store's currency, no symbol). */
export function amountText(cents: number): string {
  return (cents / 100).toFixed(2);
}

/** "3 min ago", "5 h ago", "2 days ago", "just now". */
export function agoText(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

/** "in 5 min", "in 6 h", "in 2 days". */
export function inText(at: number, now: number): string {
  const s = Math.max(0, Math.round((at - now) / 1000));
  if (s < 60) return "in a minute";
  const m = Math.round(s / 60);
  if (m < 60) return `in ${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `in ${h} h`;
  return `in ${Math.round(h / 24)} days`;
}

export interface SaleNoticeInput {
  productId: number;
  /** "Bambu Lab PLA Matte Charcoal". */
  label: string;
  change: Exclude<SaleChange, "baseline" | "quiet">;
  priceCents: number;
  currency: string;
  wasCents: number | null;
  lowestCents: number | null;
  /** What was paid for the newest priced spool of this product. */
  lastPaid: { cents: number; currency: string } | null;
  /** "us.store.bambulab.com". */
  host: string;
}

export interface SaleNotice {
  productId: number;
  title: string;
  body: string;
  href: string;
  tag: string;
}

/** The push / Discord text: "Price drop: Bambu Lab PLA Matte Charcoal" / "19.99 USD (was 24.99), you last paid 21.99". */
export function buildSaleNotice(n: SaleNoticeInput): SaleNotice {
  const title =
    n.change === "drop" ? `Price drop: ${n.label}` : n.change === "back" ? `Back in stock: ${n.label}` : `Back in stock and cheaper: ${n.label}`;
  let line = `${amountText(n.priceCents)} ${n.currency}`;
  if (n.wasCents !== null && n.wasCents > n.priceCents) line += ` (was ${amountText(n.wasCents)})`;
  if (n.lastPaid) line += `, you last paid ${amountText(n.lastPaid.cents)}${n.lastPaid.currency !== n.currency ? ` ${n.lastPaid.currency}` : ""}`;
  const extras: string[] = [];
  if (n.lowestCents !== null && n.lowestCents < n.priceCents) extras.push(`lowest seen ${amountText(n.lowestCents)}`);
  extras.push(n.host.replace(/^www\./, ""));
  return { productId: n.productId, title, body: `${line}\n${extras.join(" · ")}`, href: `/catalog/${n.productId}`, tag: `sale:${n.productId}` };
}
