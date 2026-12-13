// Phase 6 order import contract. Pure types, constants and checks, safe on the client and the server.
//
// Flow: the owner pastes an order confirmation email, or picks screenshots (downscaled on the device)
// or a PDF, and the client posts it as multipart to POST /api/order-import
// (src/app/api/order-import/route.ts). The server reads it with Claude (or the e2e fake), cleans
// the answer up, matches every line against the owner's products and the catalog, checks for a
// duplicate order number and returns an OrderReadResult. Nothing is saved: the review screen shows
// every line editable and the owner confirms. Confirming creates one purchase and the line's quantity
// of spools in status "ordered" (saveOrderImportAction), which the Phase 2 scan / Receive flows
// flip to sealed when the boxes arrive. The text, photos and PDF are never stored or logged.

import type { PictureRef } from "@/lib/pictures/types";
import type { LabelCandidate } from "@/lib/label-photo/types";
import type { CatalogFormat } from "@/lib/catalog/types";

/** Pasted text: at most this many characters (after HTML is stripped). */
export const ORDER_TEXT_MAX_CHARS = 60_000;
/** Pasted text shorter than this can't be an order confirmation. */
export const ORDER_TEXT_MIN_CHARS = 20;
/** Screenshots per import. */
export const ORDER_IMAGE_MAX_COUNT = 5;
/** Largest screenshot the server accepts, in bytes (the same limit as a label photo). */
export const ORDER_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
/** Largest PDF the server accepts, in bytes. */
export const ORDER_PDF_MAX_BYTES = 8 * 1024 * 1024;
/** Most PDF pages read (an order confirmation is 1 to 3 pages). */
export const ORDER_PDF_MAX_PAGES = 10;
/** Order lines kept from one read. */
export const ORDER_MAX_LINES = 60;
/** Candidates shown per line. */
export const ORDER_LINE_MAX_CANDIDATES = 5;
/** Spools per line (the same cap as the add form and Receive). */
export const ORDER_MAX_QUANTITY = 100;

export type OrderSourceKind = "text" | "images" | "pdf";

/** One line of the order as read (cleaned, never invented: unknown = null). */
export interface OrderLineRead {
  /** The line's title as printed (always set). */
  title: string;
  /** False for anything that isn't filament (a hotend, a build plate, a gift card): skipped by default. */
  isFilament: boolean;
  brand: string | null;
  /** Product line, e.g. "PLA Basic", "PolyTerra PLA". */
  line: string | null;
  material: string | null;
  colorName: string | null;
  /** Maker's color code when printed (Bambu: 5 digits, e.g. "10100"). */
  colorCode: string | null;
  variant: CatalogFormat | null;
  /** Net grams per spool (1 kg -> 1000). */
  netWeightG: number | null;
  diameterMm: number | null;
  /** Spools on the line (packs multiplied out). Null when the order doesn't say. */
  quantity: number | null;
  /** Price per spool in integer cents. */
  unitPriceCents: number | null;
  /** The line total in integer cents. */
  lineTotalCents: number | null;
  /** 0..1, how sure the read is about this line. */
  confidence: number;
}

/** Order-level fields as read. */
export interface OrderHeaderRead {
  vendor: string | null;
  orderNumber: string | null;
  /** "YYYY-MM-DD" or null. */
  orderDate: string | null;
  /** ISO 4217, uppercase, or null. */
  currency: string | null;
  subtotalCents: number | null;
  shippingCents: number | null;
  taxCents: number | null;
  /** Positive amount taken off. */
  discountCents: number | null;
  totalCents: number | null;
  confidence: number;
}

export interface OrderRead {
  isOrder: boolean;
  header: OrderHeaderRead;
  lines: OrderLineRead[];
}

/** How sure the line's match is: "high" is preselected, "check" is preselected and flagged, "none" stays unmatched. */
export type OrderMatchLevel = "high" | "check" | "none";

export interface OrderLineMatch {
  level: OrderMatchLevel;
  /** Best first; empty for non-filament lines and when nothing matched. */
  candidates: LabelCandidate[];
  /** Why the match needs a look ("Your product is a spool; this line is a refill"), else null. */
  note: string | null;
}

export interface OrderLineResult extends OrderLineRead {
  match: OrderLineMatch;
}

/** An existing purchase with the same order number. */
export interface OrderDuplicate {
  purchaseId: number;
  vendor: string;
  orderNumber: string;
  spoolCount: number;
  /** Same vendor too (case-insensitive): saving adds the spools to that purchase. */
  sameVendor: boolean;
}

/** What a successful read returns. Nothing has been saved. */
export interface OrderReadResult {
  header: OrderHeaderRead;
  lines: OrderLineResult[];
  duplicate: OrderDuplicate | null;
  /** Pictures of the matched products (one batched query), by product id; the drawing shows for the rest. */
  pictures?: Record<number, PictureRef>;
  /** The model that answered (a refusal fallback model may differ). */
  model: string;
  /** Estimated cost of this read in US cents (fractional). */
  estCostCents: number;
}

export type OrderImportErrorCode =
  | "not_configured"
  | "disabled"
  | "over_cap"
  | "too_large"
  | "bad_input"
  | "refused"
  | "unreadable"
  | "not_an_order"
  | "cut_off"
  | "rate_limited"
  | "hourly_limit"
  | "api_error";

export const ORDER_IMPORT_ERROR_CODES: readonly OrderImportErrorCode[] = [
  "not_configured",
  "disabled",
  "over_cap",
  "too_large",
  "bad_input",
  "refused",
  "unreadable",
  "not_an_order",
  "cut_off",
  "rate_limited",
  "hourly_limit",
  "api_error",
];

export type ParseOrderResponse =
  | { ok: true; result: OrderReadResult }
  | { ok: false; code: OrderImportErrorCode; message: string };

// ---------------------------------------------------------------------------
// Totals check (review screen and tests)
// ---------------------------------------------------------------------------

export interface TotalsCheckInput {
  /** Line totals of the lines being imported (skipped lines left out). */
  lineTotalsCents: readonly (number | null)[];
  shippingCents: number | null;
  taxCents: number | null;
  discountCents: number | null;
  totalCents: number | null;
}

export interface TotalsCheck {
  /** Sum of the line totals + shipping + tax - discount. */
  computedCents: number;
  totalCents: number | null;
  /** computed - total; null when there is no total to compare with. */
  differenceCents: number | null;
  /** True when it adds up within the tolerance (or there is no total). */
  ok: boolean;
}

/**
 * Do the lines plus shipping and tax (minus discount) add up to the order total? Rounding on a
 * printed order can leave a cent per line, so the tolerance is max(2, number of lines) cents. A
 * mismatch is a warning (a line was skipped or misread), never a reason to refuse saving.
 */
export function checkOrderTotals(input: TotalsCheckInput): TotalsCheck {
  const lines = input.lineTotalsCents.reduce<number>((s, c) => s + (c ?? 0), 0);
  const computed = lines + (input.shippingCents ?? 0) + (input.taxCents ?? 0) - (input.discountCents ?? 0);
  if (input.totalCents === null || input.totalCents === undefined) {
    return { computedCents: computed, totalCents: null, differenceCents: null, ok: true };
  }
  const diff = computed - input.totalCents;
  const tolerance = Math.max(2, input.lineTotalsCents.length);
  return { computedCents: computed, totalCents: input.totalCents, differenceCents: diff, ok: Math.abs(diff) <= tolerance };
}
