/**
 * Order import model constants and the worst-case reservation against the shared monthly cap.
 * Pure (no I/O). Prices and the cost estimate are label photos' (src/lib/label-photo/cost.ts): one
 * price table, one spend log, one cap.
 *
 * The reservation is sized from the input before the call, conservatively: the requested model
 * reading the whole input and writing all of max_tokens, plus a refusal fallback model doing the
 * same at the conservative unknown-model price (worstCaseReservationCents).
 */
import { LABEL_PHOTO_MODEL, worstCaseReservationCents } from "@/lib/label-photo/cost";
import type { OrderSourceKind } from "./types";

/** The one model order imports use (the same as label photos). */
export const ORDER_IMPORT_MODEL = LABEL_PHOTO_MODEL;
/** max_tokens per read (thinking included). Room for ~60 lines of structured output. */
export const ORDER_IMPORT_MAX_TOKENS = 16_000;
/** The system prompt, user text and structured-output scaffolding, with slack. */
const BASE_INPUT_TOKENS = 3_000;
/** One screenshot of up to 1568 px on the long edge (w*h/750 is at most ~3,300). */
const TOKENS_PER_IMAGE = 3_500;
/** One PDF page: its text plus its page image. */
const TOKENS_PER_PDF_PAGE = 5_000;

export interface OrderInputSize {
  kind: OrderSourceKind;
  /** Characters of pasted text (kind "text"). */
  chars?: number;
  /** Screenshots (kind "images"). */
  images?: number;
  /** PDF pages (kind "pdf"). */
  pages?: number;
}

/** Conservative input tokens for one read: text at 2 characters per token (real text is ~4). */
export function orderInputTokenEstimate(size: OrderInputSize): number {
  switch (size.kind) {
    case "text":
      return BASE_INPUT_TOKENS + Math.ceil(Math.max(0, size.chars ?? 0) / 2);
    case "images":
      return BASE_INPUT_TOKENS + Math.max(1, size.images ?? 1) * TOKENS_PER_IMAGE;
    case "pdf":
      return BASE_INPUT_TOKENS + Math.max(1, size.pages ?? 1) * TOKENS_PER_PDF_PAGE;
  }
}

/** The worst case of one order read, reserved against the cap before the call (US cents). */
export function orderReservationCents(size: OrderInputSize): number {
  return worstCaseReservationCents(ORDER_IMPORT_MODEL, ORDER_IMPORT_MAX_TOKENS, orderInputTokenEstimate(size));
}

/** The smallest order read (a short pasted email): what the Import button checks the cap against. */
export const MIN_ORDER_RESERVATION_CENTS = orderReservationCents({ kind: "text", chars: 4_000 });
