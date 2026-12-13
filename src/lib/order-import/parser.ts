/**
 * The Claude call that reads an order confirmation. Server-only. Same pattern as label photos
 * (src/lib/label-photo/parser.ts), whose client interface, error classification and cost estimate
 * it reuses: claude-opus-5-5 with structured output from orderOutputSchema (zodOutputFormat),
 * refusal fallbacks on (beta server-side-fallback-2026-07-01 + fallbacks: "default"), thinking
 * left at the model default (always on for this model, never set here), effort "medium" (many lines
 * plus arithmetic on prices: one step more care than a single label), max_tokens 16,000, a fixed
 * cacheable system prompt, and the document as text, image or PDF document blocks.
 *
 * As with label photos, the client returns one final message and the text is parsed here with the
 * same zodOutputFormat, so a truncated or malformed answer still has its usage logged; an error
 * after which Anthropic may have billed tokens without usage is logged at the call's worst case.
 */
import "server-only";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { BetaContentBlockParam, BetaMessage, MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { estimateCallCost, type CallCost } from "@/lib/label-photo/cost";
import { classifyApiError, LABEL_PHOTO_BETAS, type LabelClient } from "@/lib/label-photo/parser";
import type { LabelPhotoMimeType } from "@/lib/label-photo/types";
import { ORDER_IMPORT_MAX_TOKENS, ORDER_IMPORT_MODEL, orderReservationCents, type OrderInputSize } from "./cost";
import { ORDER_SYSTEM_PROMPT, ORDER_USER_TEXT, orderOutputSchema, type OrderOutput } from "./prompt";
import type { OrderImportErrorCode } from "./types";

/** One order document, validated. Never logged, never stored. */
export type OrderDocument =
  | { kind: "text"; text: string }
  | { kind: "images"; images: { mediaType: LabelPhotoMimeType; base64: string }[] }
  | { kind: "pdf"; base64: string; pages: number };

const outputFormat = zodOutputFormat(orderOutputSchema);

/** The document's size, for the reservation. */
export function documentSize(doc: OrderDocument): OrderInputSize {
  if (doc.kind === "text") return { kind: "text", chars: doc.text.length };
  if (doc.kind === "images") return { kind: "images", images: doc.images.length };
  return { kind: "pdf", pages: doc.pages };
}

function documentBlocks(doc: OrderDocument): BetaContentBlockParam[] {
  if (doc.kind === "text") {
    // The closing tag can't be forged from inside the pasted text.
    const body = doc.text.replace(/<\/?order_document>/gi, (t) => t.replace("order_document", "order-document"));
    return [
      { type: "text", text: `<order_document>\n${body}\n</order_document>` },
      { type: "text", text: ORDER_USER_TEXT },
    ];
  }
  if (doc.kind === "images") {
    const n = doc.images.length;
    return [
      ...doc.images.map(
        (img): BetaContentBlockParam => ({ type: "image", source: { type: "base64", media_type: img.mediaType, data: img.base64 } }),
      ),
      { type: "text", text: n > 1 ? `These ${n} screenshots are one order confirmation, top to bottom. ${ORDER_USER_TEXT}` : ORDER_USER_TEXT },
    ];
  }
  return [
    { type: "document", source: { type: "base64", media_type: "application/pdf", data: doc.base64 } },
    { type: "text", text: ORDER_USER_TEXT },
  ];
}

/** The exact request body for one order read. */
export function buildOrderRequest(doc: OrderDocument): MessageCreateParamsNonStreaming {
  return {
    model: ORDER_IMPORT_MODEL,
    max_tokens: ORDER_IMPORT_MAX_TOKENS,
    betas: [...LABEL_PHOTO_BETAS],
    fallbacks: "default",
    output_config: { effort: "medium", format: outputFormat },
    system: [{ type: "text", text: ORDER_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: documentBlocks(doc) }],
  };
}

export type OrderModelOutcome =
  | { kind: "ok"; output: OrderOutput; model: string; cost: CallCost }
  | { kind: "refusal" | "max_tokens" | "unreadable"; model: string; cost: CallCost; errorCode: string }
  | { kind: "error"; code: OrderImportErrorCode; errorCode: string; message: string; model: string; cost: CallCost };

/** Parses the structured answer; null for anything that isn't a valid order object. */
export function parseOrderAnswer(message: Pick<BetaMessage, "content">): OrderOutput | null {
  const block = message.content.find((b) => b.type === "text");
  if (!block || block.type !== "text" || !block.text.trim()) return null;
  try {
    return outputFormat.parse(block.text) ?? null;
  } catch {
    return null;
  }
}

/** Order wording for the API errors label photos classify (same codes, no "label" in the text). */
const ERROR_TEXT: Partial<Record<string, string>> = {
  bad_request: "Couldn't read this order: the request was rejected.",
  timeout: "Reading the order took too long. Try again.",
  too_large: "That document is too large. Try fewer screenshots or a shorter PDF.",
};

/**
 * Sends one order document to Claude and classifies the answer. Never throws for API failures
 * (kind "error"); stop_reason is checked before the content is read.
 */
export async function readOrderWithClaude(client: LabelClient, doc: OrderDocument): Promise<OrderModelOutcome> {
  let response: BetaMessage;
  try {
    response = await client.beta.messages.create(buildOrderRequest(doc));
  } catch (e) {
    const { possiblyBilled, code, errorCode, message } = classifyApiError(e);
    const text = ERROR_TEXT[errorCode] ?? message.replace(/this label/g, "this order").replace(/the label/g, "the order");
    const cost: CallCost = possiblyBilled
      ? { inputTokens: 0, outputTokens: 0, estCostCents: orderReservationCents(documentSize(doc)) }
      : { inputTokens: 0, outputTokens: 0, estCostCents: 0 };
    const mapped: OrderImportErrorCode = code === "bad_image" ? "bad_input" : code;
    return { kind: "error", code: mapped, errorCode, message: text, model: ORDER_IMPORT_MODEL, cost };
  }
  const model = typeof response.model === "string" && response.model.trim() ? response.model : ORDER_IMPORT_MODEL;
  const cost = estimateCallCost(response.usage, model);
  if (response.stop_reason === "refusal") return { kind: "refusal", model, cost, errorCode: "refusal" };
  if (response.stop_reason === "max_tokens") return { kind: "max_tokens", model, cost, errorCode: "max_tokens" };
  if (response.stop_reason !== "end_turn" && response.stop_reason !== "stop_sequence") {
    return { kind: "unreadable", model, cost, errorCode: `stop_${String(response.stop_reason ?? "none").slice(0, 40)}` };
  }
  const output = parseOrderAnswer(response);
  if (!output) return { kind: "unreadable", model, cost, errorCode: "unreadable" };
  return { kind: "ok", output, model, cost };
}
