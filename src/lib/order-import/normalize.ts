/**
 * Cleans Claude's structured order output into an OrderRead. Pure (no I/O).
 *
 * Values are tidied, never invented: blank strings become null, amounts become integer cents
 * (negative or absurd amounts are dropped), weights and quantities must be plausible, a date must
 * be a real YYYY-MM-DD, a currency a 3-letter code. A Bambu Lab color code is kept only as 5
 * digits, and is taken from the printed title ("Jade White (10100)") when the read missed it. A
 * missing unit price or line total is derived from the other and the quantity (arithmetic on
 * printed numbers, not a guess).
 */
import type { OrderHeaderRead, OrderLineRead, OrderRead } from "./types";
import { ORDER_MAX_LINES, ORDER_MAX_QUANTITY } from "./types";
import type { OrderLineOutput, OrderOutput } from "./prompt";

const MAX_CENTS = 100_000_000;

function clamp01(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, Math.round(v * 100) / 100)) : 0;
}

export function cleanText(v: unknown, max = 160): string | null {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  if (!t || /^(n\/?a|null|none|unknown|-+)$/i.test(t)) return null;
  return t.slice(0, max);
}

/** Decimal amount in major units -> integer cents; null for missing, negative or absurd values. */
export function toCents(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;
  const cents = Math.round(v * 100);
  return cents <= MAX_CENTS ? cents : null;
}

function grams(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 50 || v > 50_000) return null;
  return Math.round(v * 10) / 10;
}

function diameter(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 1 || v > 3.5) return null;
  return Math.round(v * 100) / 100;
}

function quantity(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 1 || v > ORDER_MAX_QUANTITY) return null;
  const n = Math.round(v);
  return Math.abs(n - v) < 0.01 ? n : null;
}

export function isoDate(v: unknown): string | null {
  const t = cleanText(v, 20);
  if (!t) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  if (y < 2000 || y > 2100) return null;
  return t;
}

function currency(v: unknown): string | null {
  const t = cleanText(v, 10);
  if (!t) return null;
  const u = t.toUpperCase();
  return /^[A-Z]{3}$/.test(u) ? u : null;
}

function orderNumber(v: unknown): string | null {
  const t = cleanText(v, 120);
  return t ? t.replace(/^#\s*/, "") || null : null;
}

export function isBambuBrand(brand: string | null | undefined): boolean {
  return /bambu/i.test(brand ?? "");
}

/**
 * The line's color code: exactly 5 digits on a Bambu Lab line (from the read, else a parenthesized
 * 5-digit code in the printed title); any other brand's code as printed.
 */
export function colorCode(raw: unknown, brand: string | null, title: string): string | null {
  const t = cleanText(raw, 40)?.replace(/^#/, "") ?? null;
  if (isBambuBrand(brand)) {
    if (t && /^\d{5}$/.test(t)) return t;
    const m = /\((\d{5})\)/.exec(title);
    return m ? m[1] : null;
  }
  return t;
}

function variant(v: unknown): "spool" | "refill" | null {
  return v === "spool" || v === "refill" ? v : null;
}

export function normalizeOrderLine(o: OrderLineOutput): OrderLineRead {
  const title = cleanText(o.title, 300) ?? "Untitled line";
  const brand = cleanText(o.brand);
  const qty = quantity(o.quantity);
  let unit = toCents(o.unitPrice);
  let total = toCents(o.lineTotal);
  if (unit === null && total !== null && qty !== null) unit = Math.round(total / qty);
  if (total === null && unit !== null && qty !== null) total = unit * qty;
  return {
    title,
    isFilament: o.isFilament === true,
    brand,
    line: cleanText(o.line),
    material: cleanText(o.material, 40),
    colorName: cleanText(o.colorName),
    colorCode: colorCode(o.colorCode, brand, title),
    variant: variant(o.variant),
    netWeightG: grams(o.netWeightG),
    diameterMm: diameter(o.diameterMm),
    quantity: qty,
    unitPriceCents: unit,
    lineTotalCents: total,
    confidence: clamp01(o.confidence),
  };
}

export function normalizeOrderOutput(o: OrderOutput): OrderRead {
  const header: OrderHeaderRead = {
    vendor: cleanText(o.vendor, 120),
    orderNumber: orderNumber(o.orderNumber),
    orderDate: isoDate(o.orderDate),
    currency: currency(o.currency),
    subtotalCents: toCents(o.subtotal),
    shippingCents: toCents(o.shipping),
    taxCents: toCents(o.tax),
    discountCents: typeof o.discount === "number" ? toCents(Math.abs(o.discount)) : null,
    totalCents: toCents(o.total),
    confidence: clamp01(o.confidence),
  };
  const lines = (Array.isArray(o.lines) ? o.lines : []).slice(0, ORDER_MAX_LINES).map(normalizeOrderLine);
  return { isOrder: o.isOrderConfirmation === true, header, lines };
}
