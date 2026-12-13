/**
 * Label photo model constants, the price table and cost estimates. Pure (no I/O).
 *
 * Prices are US dollars per million tokens. Output tokens include thinking. A model that is not in
 * the table (a server-side refusal fallback answered) is priced conservatively at
 * UNKNOWN_MODEL_PRICE, so an estimate never comes out lower than the real bill would be.
 */

/** The one model label photos use. Exact string, no date suffix. */
export const LABEL_PHOTO_MODEL = "claude-opus-5-5";
/** The cheap model that translates print names (src/lib/translate). Exact string, no date suffix. */
export const TRANSLATE_MODEL = "claude-haiku-5-5";
/** max_tokens per read (thinking counts toward it). A read that hits it is a failed read. */
export const LABEL_PHOTO_MAX_TOKENS = 4096;
/**
 * Conservative input size of one read: the system prompt, the user text and a 1568 px image
 * (about 3,300 tokens at w*h/750), with generous slack. Used only for the pre-call reservation.
 */
export const LABEL_PHOTO_INPUT_TOKEN_ESTIMATE = 8000;

export interface ModelPrice {
  /** US dollars per million input tokens. */
  inputPerMTok: number;
  /** US dollars per million output tokens (thinking included). */
  outputPerMTok: number;
}

export const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  "claude-opus-5-5": { inputPerMTok: 4, outputPerMTok: 20 },
  // Prompts up to 100K tokens; translations are far below that.
  "claude-haiku-5-5": { inputPerMTok: 0.1, outputPerMTok: 0.5 },
};

/** Price for any model not in MODEL_PRICES (e.g. a refusal fallback model). */
export const UNKNOWN_MODEL_PRICE: ModelPrice = { inputPerMTok: 5, outputPerMTok: 25 };

/** Cache writes cost 1.25x input, cache reads 0.1x input. */
const CACHE_WRITE_FACTOR = 1.25;
const CACHE_READ_FACTOR = 0.1;

/** Price of a model: exact id, or a dated snapshot of a listed id ("claude-opus-5-5-20261101"). */
export function priceFor(model: string | null | undefined): ModelPrice {
  if (!model) return UNKNOWN_MODEL_PRICE;
  const exact = MODEL_PRICES[model];
  if (exact) return exact;
  for (const [id, price] of Object.entries(MODEL_PRICES)) {
    if (model.startsWith(id) && /^-\d{8}$/.test(model.slice(id.length))) return price;
  }
  return UNKNOWN_MODEL_PRICE;
}

/** Token counts of one sampling run (the fields the API's usage objects share). */
export interface TokenUsageLike {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

/** A response's usage, with the optional per-iteration breakdown (fallback runs carry their model). */
export interface UsageLike extends TokenUsageLike {
  iterations?: ReadonlyArray<TokenUsageLike & { type?: string; model?: string | null }> | null;
}

function n(v: number | null | undefined): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

/** US cents for one usage block at one model's price. */
export function usageCostCents(usage: TokenUsageLike, model: string | null | undefined): number {
  const p = priceFor(model);
  const input =
    n(usage.input_tokens) +
    n(usage.cache_creation_input_tokens) * CACHE_WRITE_FACTOR +
    n(usage.cache_read_input_tokens) * CACHE_READ_FACTOR;
  const dollars = (input * p.inputPerMTok + n(usage.output_tokens) * p.outputPerMTok) / 1_000_000;
  return dollars * 100;
}

/** Input tokens of a usage block, cache writes and reads included. */
export function totalInputTokens(usage: TokenUsageLike): number {
  return n(usage.input_tokens) + n(usage.cache_creation_input_tokens) + n(usage.cache_read_input_tokens);
}

export interface CallCost {
  inputTokens: number;
  outputTokens: number;
  estCostCents: number;
}

/**
 * Estimated cost of one response. The top-level usage is priced at the answering model; when the
 * response carries per-iteration usage (a refusal fallback ran), each sampling iteration is priced
 * at its own model, and the higher of the two estimates is kept (never under-count).
 */
export function estimateCallCost(usage: UsageLike | null | undefined, responseModel: string | null | undefined): CallCost {
  if (!usage) return { inputTokens: 0, outputTokens: 0, estCostCents: 0 };
  const top = { cost: usageCostCents(usage, responseModel), input: totalInputTokens(usage), output: n(usage.output_tokens) };
  const its = (usage.iterations ?? []).filter((i) => i && (i.type === "message" || i.type === "fallback_message"));
  if (!its.length) return { inputTokens: top.input, outputTokens: top.output, estCostCents: top.cost };
  let cost = 0;
  let input = 0;
  let output = 0;
  for (const it of its) {
    cost += usageCostCents(it, it.model ?? responseModel);
    input += totalInputTokens(it);
    output += n(it.output_tokens);
  }
  return {
    inputTokens: Math.max(top.input, input),
    outputTokens: Math.max(top.output, output),
    estCostCents: Math.max(top.cost, cost),
  };
}

/**
 * Worst case of one read, reserved against the cap before the call: the requested model using all
 * of max_tokens, plus a refusal fallback model doing the same at the conservative price.
 */
export function worstCaseReservationCents(
  model: string = LABEL_PHOTO_MODEL,
  maxTokens: number = LABEL_PHOTO_MAX_TOKENS,
  inputTokens: number = LABEL_PHOTO_INPUT_TOKEN_ESTIMATE,
): number {
  const primary = usageCostCents({ input_tokens: inputTokens, output_tokens: maxTokens }, model);
  const fallback = usageCostCents({ input_tokens: inputTokens, output_tokens: maxTokens }, null);
  return primary + fallback;
}
