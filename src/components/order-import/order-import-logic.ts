/**
 * Pure state helpers for the order import review (no React, no DOM): turn a read into an editable
 * draft, keep every line's choice (a product, a catalog color, or skipped), check the totals and
 * build the save input. Unit tested in order-import-logic.test.ts.
 */
import type { CatalogFormat, CatalogPick } from "@/lib/catalog/types";
import { parseMoneyToCents } from "@/lib/format";
import type { LabelCandidate, LabelPhotoStatus } from "@/lib/label-photo/types";
import { checkOrderTotals, ORDER_MAX_QUANTITY, type OrderLineResult, type OrderReadResult, type TotalsCheck } from "@/lib/order-import/types";

/** Default net weight when neither the order nor the catalog says (the catalog's own default). */
const DEFAULT_NET_G = 1000;

/** What a line will be saved as. */
export type LineSelection =
  | { kind: "product"; productId: number; pick: CatalogPick }
  | { kind: "catalog"; catalogItemId: number; format: CatalogFormat; netWeightG: number | null; pick: CatalogPick };

export interface LineDraft {
  key: number;
  read: OrderLineResult;
  /** Left out of the import (non-filament lines start skipped). */
  skip: boolean;
  selection: LineSelection | null;
  /** True when the owner chose the selection themselves (by hand or from the list). */
  chosen: boolean;
  quantity: string;
  /** Price per spool as typed ("24.99"). */
  unitPrice: string;
}

export interface HeaderDraft {
  vendor: string;
  orderNumber: string;
  /** "YYYY-MM-DD" for the date input. */
  orderDate: string;
  currency: string;
  subtotal: string;
  shipping: string;
  tax: string;
  discount: string;
  total: string;
}

export interface OrderDraft {
  header: HeaderDraft;
  lines: LineDraft[];
  /** The owner ticked "Save anyway" under the duplicate warning. */
  confirmDuplicate: boolean;
}

/** Integer cents as "24.99" for an input; "" for null. */
export function centsText(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return "";
  return (cents / 100).toFixed(2);
}

/** A candidate as the line's selection: a product as is, a catalog color in the line's packaging. */
export function selectionFromCandidate(c: LabelCandidate | CatalogPick, line: Pick<OrderLineResult, "variant" | "netWeightG">): LineSelection {
  if (c.kind === "product") return { kind: "product", productId: c.productId, pick: c };
  return {
    kind: "catalog",
    catalogItemId: c.catalogItemId,
    format: line.variant ?? "spool",
    netWeightG: line.netWeightG ?? c.defaultNetWeightG ?? DEFAULT_NET_G,
    pick: c,
  };
}

export function draftFromResult(result: OrderReadResult, defaults: { currency: string; vendor?: string; today: string }): OrderDraft {
  const h = result.header;
  return {
    header: {
      vendor: h.vendor ?? defaults.vendor ?? "",
      orderNumber: h.orderNumber ?? "",
      orderDate: h.orderDate ?? defaults.today,
      currency: h.currency ?? defaults.currency,
      subtotal: centsText(h.subtotalCents),
      shipping: centsText(h.shippingCents),
      tax: centsText(h.taxCents),
      discount: centsText(h.discountCents),
      total: centsText(h.totalCents),
    },
    lines: result.lines.map((read, key) => {
      const top = read.match.candidates[0];
      const preselect = read.match.level !== "none" && top ? selectionFromCandidate(top, read) : null;
      return {
        key,
        read,
        skip: !read.isFilament,
        selection: preselect,
        chosen: false,
        quantity: read.quantity !== null ? String(read.quantity) : "1",
        unitPrice: centsText(read.unitPriceCents),
      };
    }),
    confirmDuplicate: false,
  };
}

/** Whole spools 1..ORDER_MAX_QUANTITY, else null. */
export function parseQuantity(text: string): number | null {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= 1 && n <= ORDER_MAX_QUANTITY ? n : null;
}

/** Money as typed: "" = null (unknown), invalid = undefined. */
export function parseMoney(text: string): number | null | undefined {
  if (!text.trim()) return null;
  const c = parseMoneyToCents(text);
  return c === null ? undefined : c;
}

/** The line's total from its quantity and price per spool, or null. */
export function lineTotalCents(line: Pick<LineDraft, "quantity" | "unitPrice">): number | null {
  const q = parseQuantity(line.quantity);
  const p = parseMoney(line.unitPrice);
  return q !== null && typeof p === "number" ? q * p : null;
}

/** Lines that are neither skipped nor matched (they block saving). */
export function unresolvedLines(draft: Pick<OrderDraft, "lines">): LineDraft[] {
  return draft.lines.filter((l) => !l.skip && !l.selection);
}

export function keptLines(draft: Pick<OrderDraft, "lines">): LineDraft[] {
  return draft.lines.filter((l) => !l.skip);
}

/** Spools the import would add. */
export function spoolCount(draft: Pick<OrderDraft, "lines">): number {
  return keptLines(draft).reduce((n, l) => n + (parseQuantity(l.quantity) ?? 0), 0);
}

/** The totals check for the kept lines, on what is typed now. */
export function draftTotals(draft: OrderDraft): TotalsCheck {
  const m = (t: string) => {
    const v = parseMoney(t);
    return typeof v === "number" ? v : null;
  };
  return checkOrderTotals({
    // Every line the order lists, skipped ones too: this checks the reading against the printed
    // total, and a build plate or an unmatched color is still part of what was paid.
    lineTotalsCents: draft.lines.map(lineTotalCents),
    shippingCents: m(draft.header.shipping),
    taxCents: m(draft.header.tax),
    discountCents: m(draft.header.discount),
    totalCents: m(draft.header.total),
  });
}

/** The save input the server expects (src/lib/order-import/save.ts). */
export interface OrderSavePayload {
  vendor: string;
  orderNumber: string;
  orderedAt: string;
  currency: string;
  subtotalCents: number | null;
  shippingCents: number | null;
  taxCents: number | null;
  discountCents: number | null;
  totalCents: number | null;
  confirmDuplicate: boolean;
  lines: (
    | { productId: number; quantity: number; unitPriceCents: number | null }
    | { catalog: { catalogItemId: number; format: CatalogFormat; netWeightG: number | null }; quantity: number; unitPriceCents: number | null }
  )[];
}

export type BuildResult = { ok: true; payload: OrderSavePayload } | { ok: false; errors: Record<string, string>; message: string };

/** Validates the draft on the device (the server checks again) and builds the payload. */
export function buildSavePayload(draft: OrderDraft): BuildResult {
  const errors: Record<string, string> = {};
  const h = draft.header;
  if (!h.vendor.trim()) errors.vendor = "Vendor is required.";
  if (h.currency.trim() && !/^[A-Za-z]{3}$/.test(h.currency.trim())) errors.currency = "Use a 3-letter currency code like USD.";
  const money: Record<"subtotal" | "shipping" | "tax" | "discount" | "total", number | null> = {
    subtotal: null,
    shipping: null,
    tax: null,
    discount: null,
    total: null,
  };
  for (const k of Object.keys(money) as (keyof typeof money)[]) {
    const v = parseMoney(h[k]);
    if (v === undefined) errors[k] = "Enter an amount like 24.99.";
    else money[k] = v;
  }
  const lines: OrderSavePayload["lines"] = [];
  draft.lines.forEach((l, i) => {
    if (l.skip) return;
    if (!l.selection) {
      errors[`line.${i}`] = "Pick the filament for this line, or skip it.";
      return;
    }
    const q = parseQuantity(l.quantity);
    if (q === null) errors[`line.${i}.quantity`] = `Enter a whole number from 1 to ${ORDER_MAX_QUANTITY}.`;
    const p = parseMoney(l.unitPrice);
    if (p === undefined) errors[`line.${i}.unitPrice`] = "Enter an amount like 24.99.";
    if (q === null || p === undefined) return;
    const s = l.selection;
    lines.push(
      s.kind === "product"
        ? { productId: s.productId, quantity: q, unitPriceCents: p }
        : { catalog: { catalogItemId: s.catalogItemId, format: s.format, netWeightG: s.netWeightG }, quantity: q, unitPriceCents: p },
    );
  });
  const count = Object.keys(errors).length;
  if (count) return { ok: false, errors, message: count === 1 ? Object.values(errors)[0] : `Check the ${count} highlighted fields.` };
  if (!lines.length) return { ok: false, errors: { lines: "Keep at least one line." }, message: "Keep at least one line. Every line is skipped." };
  return {
    ok: true,
    payload: {
      vendor: h.vendor.trim(),
      orderNumber: h.orderNumber.trim(),
      orderedAt: h.orderDate,
      currency: h.currency.trim().toUpperCase(),
      subtotalCents: money.subtotal,
      shippingCents: money.shipping,
      taxCents: money.tax,
      discountCents: money.discount,
      totalCents: money.total,
      confirmDuplicate: draft.confirmDuplicate,
      lines,
    },
  };
}

/** "Bambu Lab · PLA Basic · Jade White · 10100 · refill · 1 kg": what was read, for the line card. */
export function readSummary(l: Pick<OrderLineResult, "brand" | "line" | "material" | "colorName" | "colorCode" | "variant" | "netWeightG">): string {
  const weight = l.netWeightG ? (l.netWeightG >= 1000 && l.netWeightG % 1000 === 0 ? `${l.netWeightG / 1000} kg` : `${l.netWeightG} g`) : null;
  return [l.brand, l.line ?? l.material, l.colorName, l.colorCode, l.variant, weight].filter(Boolean).join(" · ");
}

export type LineState = "matched" | "check" | "unmatched" | "skipped";

export function lineState(l: Pick<LineDraft, "skip" | "selection" | "chosen" | "read">): LineState {
  if (l.skip) return "skipped";
  if (!l.selection) return "unmatched";
  if (l.chosen) return "matched";
  return l.read.match.level === "high" ? "matched" : "check";
}

export const LINE_STATE_LABEL: Readonly<Record<LineState, string>> = {
  matched: "Matched",
  check: "Check",
  unmatched: "Unmatched",
  skipped: "Skipped",
};

/** Why the Import controls are disabled, or null (the server decides on a read). */
export function orderImportBlock(
  status: Pick<LabelPhotoStatus, "configured" | "enabled" | "capCents" | "spentCents" | "resetsAt"> | null,
  reservationCents: number,
  resetText: (ms: number) => string,
): string | null {
  if (!status) return null;
  if (!status.configured) return "Order import isn't set up yet: the server has no Anthropic API key.";
  if (!status.enabled) return "Order imports and label reading are turned off in Settings.";
  if (status.spentCents + reservationCents > status.capCents) return `Monthly limit reached. Back on ${resetText(status.resetsAt)}.`;
  return null;
}
