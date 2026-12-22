/**
 * The Claude call that translates one print name. Server-only. The client is injected (the real
 * SDK client, the e2e fake or a unit-test fake), so no test ever calls the API.
 *
 * Request: claude-haiku-5-5, effort "low", max_tokens 1024, structured output from
 * translateOutputSchema (zodOutputFormat), no refusal fallbacks (Haiku 5.5 has none), and the
 * name as the whole user message. Same error classes, stop_reason handling and "possibly billed"
 * rule as the label parser (src/lib/label-photo/parser.ts): the cap must never under-count.
 */
import "server-only";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { BetaMessage, MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { estimateCallCost, type CallCost } from "@/lib/label-photo/cost";
import { classifyApiError, type LabelClient } from "@/lib/label-photo/parser";
import { TRANSLATE_MAX_TOKENS, TRANSLATE_MODEL, translateReservationCents } from "./cost";
import { cleanEnglishTitle, hasOtherScript } from "./detect";
import { TRANSLATE_SYSTEM_PROMPT, translateOutputSchema } from "./prompt";

const outputFormat = zodOutputFormat(translateOutputSchema);

export function buildTranslateRequest(name: string): MessageCreateParamsNonStreaming {
  return {
    model: TRANSLATE_MODEL,
    max_tokens: TRANSLATE_MAX_TOKENS,
    output_config: { effort: "low", format: outputFormat },
    system: TRANSLATE_SYSTEM_PROMPT,
    messages: [{ role: "user", content: name }],
  };
}

const NO_COST: CallCost = { inputTokens: 0, outputTokens: 0, estCostCents: 0 };

export type TranslateOutcome =
  /** `english` null = the name is English already. */
  | { kind: "ok"; english: string | null; model: string; cost: CallCost }
  | { kind: "refusal" | "max_tokens" | "unreadable"; model: string; cost: CallCost; errorCode: string }
  /** `global` = the problem is the key, the quota or the network, not this name. */
  | { kind: "error"; errorCode: string; global: boolean; authProblem: boolean; model: string; cost: CallCost };

/** The title, "same" for a name that is English already, or null when the answer can't be read. */
function parseAnswer(message: Pick<BetaMessage, "content">, name: string): { english: string } | "same" | null {
  const block = message.content.find((b) => b.type === "text");
  if (!block || block.type !== "text" || !block.text.trim()) return null;
  try {
    const answer = outputFormat.parse(block.text);
    // A name in another script is never English, whatever the answer says.
    if (answer?.alreadyEnglish && !hasOtherScript(name)) return "same";
    const english = cleanEnglishTitle(answer?.english);
    return english ? { english } : null;
  } catch {
    return null;
  }
}

/** Error log codes that say nothing about the name itself. */
const GLOBAL_CODES = new Set(["authentication", "permission", "rate_limit", "overloaded", "connection", "timeout", "stream_error", "sdk"]);

/** Sends one name to Claude and classifies the answer. Never throws for API failures. */
export async function translateWithClaude(client: LabelClient, name: string): Promise<TranslateOutcome> {
  let response: BetaMessage;
  try {
    response = await client.beta.messages.create(buildTranslateRequest(name));
  } catch (e) {
    const c = classifyApiError(e);
    return {
      kind: "error",
      errorCode: c.errorCode,
      global: GLOBAL_CODES.has(c.errorCode) || c.errorCode.startsWith("http_5"),
      authProblem: c.errorCode === "authentication" || c.errorCode === "permission",
      model: TRANSLATE_MODEL,
      cost: c.possiblyBilled ? { inputTokens: 0, outputTokens: 0, estCostCents: translateReservationCents() } : NO_COST,
    };
  }
  const model = typeof response.model === "string" && response.model.trim() ? response.model : TRANSLATE_MODEL;
  const cost = estimateCallCost(response.usage, model);
  if (response.stop_reason === "refusal") return { kind: "refusal", model, cost, errorCode: "refusal" };
  if (response.stop_reason === "max_tokens") return { kind: "max_tokens", model, cost, errorCode: "max_tokens" };
  if (response.stop_reason !== "end_turn" && response.stop_reason !== "stop_sequence") {
    return { kind: "unreadable", model, cost, errorCode: `stop_${String(response.stop_reason ?? "none").slice(0, 40)}` };
  }
  const answer = parseAnswer(response, name);
  if (!answer) return { kind: "unreadable", model, cost, errorCode: "unreadable" };
  return { kind: "ok", english: answer === "same" ? null : answer.english, model, cost };
}
