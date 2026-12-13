import { describe, expect, it } from "vitest";
import {
  estimateCallCost,
  LABEL_PHOTO_INPUT_TOKEN_ESTIMATE,
  LABEL_PHOTO_MAX_TOKENS,
  priceFor,
  UNKNOWN_MODEL_PRICE,
  usageCostCents,
  worstCaseReservationCents,
} from "../cost";

describe("price table", () => {
  it("claude-opus-5-5 is $4 in / $20 out; dated snapshots share it; anything else is priced conservatively", () => {
    expect(priceFor("claude-opus-5-5")).toEqual({ inputPerMTok: 4, outputPerMTok: 20 });
    expect(priceFor("claude-opus-5-5-20261101")).toEqual({ inputPerMTok: 4, outputPerMTok: 20 });
    expect(priceFor("claude-opus-4-8")).toEqual(UNKNOWN_MODEL_PRICE);
    expect(priceFor("claude-opus-5-5x")).toEqual(UNKNOWN_MODEL_PRICE);
    expect(priceFor(null)).toEqual({ inputPerMTok: 5, outputPerMTok: 25 });
  });
});

describe("cost math", () => {
  it("1M input + 1M output on opus 5.5 = $24 = 2400 cents", () => {
    expect(usageCostCents({ input_tokens: 1_000_000, output_tokens: 1_000_000 }, "claude-opus-5-5")).toBeCloseTo(2400, 8);
  });

  it("cache writes cost 1.25x and reads 0.1x input", () => {
    const c = usageCostCents({ input_tokens: 0, cache_creation_input_tokens: 1_000_000, cache_read_input_tokens: 1_000_000 }, "claude-opus-5-5");
    expect(c).toBeCloseTo(500 + 40, 8);
    expect(estimateCallCost({ input_tokens: 10, cache_creation_input_tokens: 20, cache_read_input_tokens: 30, output_tokens: 5 }, "claude-opus-5-5").inputTokens).toBe(60);
  });

  it("output includes thinking: output_tokens is the billed total", () => {
    expect(estimateCallCost({ input_tokens: 0, output_tokens: 4096 }, "claude-opus-5-5").estCostCents).toBeCloseTo(8.192, 8);
  });

  it("no usage costs nothing; junk numbers are ignored", () => {
    expect(estimateCallCost(null, "claude-opus-5-5")).toEqual({ inputTokens: 0, outputTokens: 0, estCostCents: 0 });
    expect(estimateCallCost({ input_tokens: -5, output_tokens: Number.NaN }, "claude-opus-5-5").estCostCents).toBe(0);
  });

  it("fallback iterations are priced per model and the higher estimate wins", () => {
    const usage = {
      input_tokens: 3000,
      output_tokens: 500,
      iterations: [
        { type: "message", model: "claude-opus-5-5", input_tokens: 3000, output_tokens: 200 },
        { type: "fallback_message", model: "claude-opus-4-8", input_tokens: 3000, output_tokens: 300 },
      ],
    };
    const c = estimateCallCost(usage, "claude-opus-4-8");
    // iterations: (3000*4 + 200*20)/1e4 + (3000*5 + 300*25)/1e4 = 1.6 + 2.25 = 3.85 cents
    // top level at the answering (unknown) model: (3000*5 + 500*25)/1e4 = 2.75 cents
    expect(c.estCostCents).toBeCloseTo(3.85, 8);
    expect(c.inputTokens).toBe(6000);
    expect(c.outputTokens).toBe(500);
  });
});

describe("worst-case reservation", () => {
  it("covers max_tokens at the model price plus a fallback at the conservative price", () => {
    const expected =
      ((LABEL_PHOTO_INPUT_TOKEN_ESTIMATE * 4 + LABEL_PHOTO_MAX_TOKENS * 20) / 1e6) * 100 +
      ((LABEL_PHOTO_INPUT_TOKEN_ESTIMATE * 5 + LABEL_PHOTO_MAX_TOKENS * 25) / 1e6) * 100;
    expect(worstCaseReservationCents()).toBeCloseTo(expected, 8);
    expect(worstCaseReservationCents()).toBeGreaterThan(20);
    expect(worstCaseReservationCents()).toBeLessThan(30);
  });
});
