/**
 * The Claude call that reads a label photo. Server-only. The client is injected (the real
 * Anthropic SDK client, the e2e fake, or a unit-test fake), so no test ever calls the API.
 *
 * Request: claude-opus-5-5, effort "low" (a transcription task; thinking is always on for this
 * model and is never set here), max_tokens 4096, structured output from labelOutputSchema via the
 * SDK's zodOutputFormat, refusal fallbacks on (beta server-side-fallback-2026-07-01 +
 * fallbacks: "default"), a fixed cacheable system prompt, and the image as a base64 block.
 *
 * The parser asks its LabelClient for one final message (create()) and parses the text with the
 * same zodOutputFormat (format.parse) instead of beta.messages.parse(): parse() throws on a
 * truncated or malformed answer and the response (with its usage) is lost, while the spend log
 * must record the cost of every call that has usage. A parse failure is treated exactly like
 * parsed_output === null. The production client (client.ts) streams the request and returns
 * finalMessage(), so the SDK's 60 s timeout bounds only the wait for the response to start, never
 * a long generation (a non-streaming read that ran past 60 s would be aborted and retried,
 * possibly billed up to three times).
 *
 * Errors after which Anthropic may still have generated (and billed) tokens, with no usage to
 * show for it (timeouts, dropped connections, 5xx, an error mid-stream), are logged at one
 * worst-case read (worstCaseReservationCents): the cap must never under-count. Errors where the
 * API definitely refused the request (400, 401, 403, 404, 413, 429, 529) cost nothing.
 */
import "server-only";
import {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  AuthenticationError,
  BadRequestError,
  ContentTooLargeError,
  OverloadedError,
  PermissionDeniedError,
  RateLimitError,
} from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { BetaMessage, MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { estimateCallCost, LABEL_PHOTO_MAX_TOKENS, LABEL_PHOTO_MODEL, worstCaseReservationCents, type CallCost } from "./cost";
import { LABEL_SYSTEM_PROMPT, LABEL_USER_TEXT, labelOutputSchema, type LabelOutput } from "./prompt";
import type { LabelPhotoErrorCode, LabelPhotoMimeType } from "./types";

/** Refusal fallbacks: the beta header and the scalar "default" mode it enables. */
export const LABEL_PHOTO_BETAS = ["server-side-fallback-2026-07-01"] as const;

/**
 * What the parser needs: one final message for a request. The production client streams it
 * (client.ts streamingLabelClient); tests and the e2e fake answer directly.
 */
export interface LabelClient {
  beta: {
    messages: {
      create(params: MessageCreateParamsNonStreaming): PromiseLike<BetaMessage>;
    };
  };
}

export interface LabelImage {
  mediaType: LabelPhotoMimeType;
  /** Base64 of the image bytes (never logged, never stored). */
  base64: string;
}

const outputFormat = zodOutputFormat(labelOutputSchema);

/** The exact request body for one label read. */
export function buildLabelRequest(image: LabelImage): MessageCreateParamsNonStreaming {
  return {
    model: LABEL_PHOTO_MODEL,
    max_tokens: LABEL_PHOTO_MAX_TOKENS,
    betas: [...LABEL_PHOTO_BETAS],
    fallbacks: "default",
    output_config: { effort: "low", format: outputFormat },
    system: [{ type: "text", text: LABEL_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: image.mediaType, data: image.base64 } },
          { type: "text", text: LABEL_USER_TEXT },
        ],
      },
    ],
  };
}

const NO_COST: CallCost = { inputTokens: 0, outputTokens: 0, estCostCents: 0 };

/** An error with no usage after which tokens may still have been billed: one worst-case read. */
function possiblyBilledCost(): CallCost {
  return { inputTokens: 0, outputTokens: 0, estCostCents: worstCaseReservationCents() };
}

export type ModelReadOutcome =
  | { kind: "ok"; output: LabelOutput; model: string; cost: CallCost }
  | { kind: "refusal" | "max_tokens" | "unreadable"; model: string; cost: CallCost; errorCode: string | null }
  | { kind: "error"; code: LabelPhotoErrorCode; errorCode: string; message: string; model: string; cost: CallCost };

/** Parses the structured answer; null for anything that isn't a valid label object. */
export function parseLabelAnswer(message: Pick<BetaMessage, "content">): LabelOutput | null {
  const block = message.content.find((b) => b.type === "text");
  if (!block || block.type !== "text" || !block.text.trim()) return null;
  try {
    return outputFormat.parse(block.text) ?? null;
  } catch {
    return null;
  }
}

export interface ClassifiedApiError {
  code: LabelPhotoErrorCode;
  errorCode: string;
  message: string;
  /** Anthropic may have generated (and billed) tokens before this error; there is no usage. */
  possiblyBilled: boolean;
}

/** Maps an SDK error to a user-facing code and a short log code. Typed classes only, never messages. */
export function classifyApiError(e: unknown): ClassifiedApiError {
  const c = classify(e);
  return { ...c, possiblyBilled: POSSIBLY_BILLED.has(c.errorCode) || c.errorCode.startsWith("http_5") };
}

/** Log codes after which a request may have run on Anthropic's side (see the file comment). */
const POSSIBLY_BILLED = new Set(["timeout", "connection", "stream_error", "sdk"]);

function classify(e: unknown): Omit<ClassifiedApiError, "possiblyBilled"> {
  if (e instanceof AuthenticationError) {
    return { code: "not_configured", errorCode: "authentication", message: "API key missing or invalid. Check ANTHROPIC_API_KEY on the server." };
  }
  if (e instanceof PermissionDeniedError) {
    return { code: "api_error", errorCode: "permission", message: "The API key isn't allowed to use this model." };
  }
  if (e instanceof RateLimitError) {
    return { code: "rate_limited", errorCode: "rate_limit", message: "Anthropic's rate limit was hit. Try again in a minute." };
  }
  if (e instanceof OverloadedError) {
    return { code: "api_error", errorCode: "overloaded", message: "Anthropic is busy right now. Try again in a minute." };
  }
  if (e instanceof ContentTooLargeError) {
    return { code: "too_large", errorCode: "too_large", message: "That photo is too large. Try again with a smaller one." };
  }
  if (e instanceof BadRequestError) {
    return { code: "api_error", errorCode: "bad_request", message: "Couldn't read this label: the request was rejected." };
  }
  if (e instanceof APIConnectionTimeoutError) {
    return { code: "api_error", errorCode: "timeout", message: "Reading the label took too long. Try again." };
  }
  if (e instanceof APIConnectionError) {
    return { code: "api_error", errorCode: "connection", message: "Couldn't reach Anthropic. Try again in a moment." };
  }
  if (e instanceof APIError) {
    // No status: an error event in the middle of a streamed answer.
    const status = typeof e.status === "number" ? e.status : 0;
    return { code: "api_error", errorCode: status ? `http_${status}` : "stream_error", message: "Couldn't read this label right now. Try again." };
  }
  return { code: "api_error", errorCode: "sdk", message: "Couldn't read this label right now. Try again." };
}

/**
 * Sends one label photo to Claude and classifies the answer. Never throws for API failures (they
 * come back as kind "error"); stop_reason is checked before the content is read.
 */
export async function readLabelWithClaude(client: LabelClient, image: LabelImage): Promise<ModelReadOutcome> {
  let response: BetaMessage;
  try {
    response = await client.beta.messages.create(buildLabelRequest(image));
  } catch (e) {
    const { possiblyBilled, ...error } = classifyApiError(e);
    return { kind: "error", ...error, model: LABEL_PHOTO_MODEL, cost: possiblyBilled ? possiblyBilledCost() : NO_COST };
  }
  const model = typeof response.model === "string" && response.model.trim() ? response.model : LABEL_PHOTO_MODEL;
  const cost = estimateCallCost(response.usage, model);
  if (response.stop_reason === "refusal") return { kind: "refusal", model, cost, errorCode: "refusal" };
  if (response.stop_reason === "max_tokens") return { kind: "max_tokens", model, cost, errorCode: "max_tokens" };
  if (response.stop_reason !== "end_turn" && response.stop_reason !== "stop_sequence") {
    return { kind: "unreadable", model, cost, errorCode: `stop_${String(response.stop_reason ?? "none").slice(0, 40)}` };
  }
  const output = parseLabelAnswer(response);
  if (!output) return { kind: "unreadable", model, cost, errorCode: "unreadable" };
  return { kind: "ok", output, model, cost };
}
