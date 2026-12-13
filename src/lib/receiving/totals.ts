/**
 * Receiving-session totals preview. Pure (client-safe): the review screen shows the same numbers
 * the saved purchase will compute, using the purchase rule from docs/how-it-works.md: the entered total,
 * else subtotal + shipping + tax - discount, else the spool prices standing in for the subtotal.
 * A receiving session never stores a subtotal, so the spool prices are the subtotal here. Never
 * negative.
 */

export interface ReceivingTotalsItem {
  /** Physical spools on this line (ordered spools flipped + new ones). */
  quantity: number;
  /** Per spool, integer cents; null/undefined when not priced. */
  pricePaidCents?: number | null;
}

export interface ReceivingFees {
  shippingCents?: number | null;
  taxCents?: number | null;
  discountCents?: number | null;
  /** The order total as typed from the receipt; wins over the computed total when set. */
  totalCents?: number | null;
}

export interface ReceivingTotalsPreview {
  spoolCount: number;
  pricedSpoolCount: number;
  unpricedSpoolCount: number;
  /** Sum of price x quantity over priced lines; null when no line is priced. */
  subtotalCents: number | null;
  shippingCents: number;
  taxCents: number;
  discountCents: number;
  /** subtotal + shipping + tax - discount (null without a subtotal), never negative. */
  computedTotalCents: number | null;
  /** What the purchase will show: the entered total, else the computed one. */
  totalCents: number | null;
  totalSource: "entered" | "spools" | null;
  /** Entered total minus computed total, when both are known and differ (a hint, never an error). */
  differenceCents: number | null;
}

function cents(v: number | null | undefined): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
}

function quantityOf(v: number): number {
  return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

export function previewReceivingTotals(
  items: readonly ReceivingTotalsItem[],
  fees: ReceivingFees = {},
): ReceivingTotalsPreview {
  let spoolCount = 0;
  let pricedSpoolCount = 0;
  let subtotal: number | null = null;
  for (const item of items) {
    const q = quantityOf(item.quantity);
    spoolCount += q;
    if (item.pricePaidCents !== null && item.pricePaidCents !== undefined && Number.isFinite(item.pricePaidCents)) {
      pricedSpoolCount += q;
      subtotal = (subtotal ?? 0) + cents(item.pricePaidCents) * q;
    }
  }
  const shippingCents = cents(fees.shippingCents);
  const taxCents = cents(fees.taxCents);
  const discountCents = cents(fees.discountCents);
  const computedTotalCents =
    subtotal === null ? null : Math.max(0, subtotal + shippingCents + taxCents - discountCents);
  const entered =
    fees.totalCents !== null && fees.totalCents !== undefined && Number.isFinite(fees.totalCents)
      ? cents(fees.totalCents)
      : null;
  const totalCents = entered ?? computedTotalCents;
  return {
    spoolCount,
    pricedSpoolCount,
    unpricedSpoolCount: spoolCount - pricedSpoolCount,
    subtotalCents: subtotal,
    shippingCents,
    taxCents,
    discountCents,
    computedTotalCents,
    totalCents,
    totalSource: entered !== null ? "entered" : computedTotalCents !== null ? "spools" : null,
    differenceCents:
      entered !== null && computedTotalCents !== null && entered !== computedTotalCents
        ? entered - computedTotalCents
        : null,
  };
}
