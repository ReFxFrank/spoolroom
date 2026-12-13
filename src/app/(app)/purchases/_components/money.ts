// Plain helpers shared by the purchase pages (server) and the purchase form (client).
import { parseMoneyToCents } from "@/lib/format";

/** Cents -> "24.99" for a money input; null -> "". */
export function centsToInput(cents: number | null | undefined): string {
  return typeof cents === "number" && Number.isFinite(cents) ? (cents / 100).toFixed(2) : "";
}

export type MoneyInputs = {
  subtotalCents: string;
  shippingCents: string;
  taxCents: string;
  discountCents: string;
};

/**
 * The total the form hints while typing, from the typed amounts. Same rule as computeTotalCents
 * in the purchases service when no total is entered: subtotal + shipping + tax - discount, with
 * the spool prices standing in for a missing subtotal; never negative; null when nothing is known.
 * Unparseable amounts count as 0 here (the server reports them on submit).
 */
export function computeFormTotalCents(values: MoneyInputs, spoolsTotalCents: number | null): number | null {
  const c = (v: string) => parseMoneyToCents(v) ?? 0;
  const extras = c(values.shippingCents) + c(values.taxCents) - c(values.discountCents);
  const subtotal = parseMoneyToCents(values.subtotalCents);
  if (subtotal !== null) return Math.max(0, subtotal + extras);
  if (spoolsTotalCents !== null) return Math.max(0, spoolsTotalCents + extras);
  return null;
}
