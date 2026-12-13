import { describe, expect, it } from "vitest";
import { APIConnectionError, AuthenticationError, OverloadedError, RateLimitError } from "@anthropic-ai/sdk";
import { buildLabelRequest, classifyApiError, LABEL_PHOTO_BETAS, parseLabelAnswer, readLabelWithClaude } from "../parser";
import { LABEL_SYSTEM_PROMPT, LABEL_USER_TEXT } from "../prompt";
import { LABEL_PHOTO_MAX_TOKENS, LABEL_PHOTO_MODEL } from "../cost";
import { bambuOutput, fakeClient, message, TEST_IMAGE } from "./helpers";

const headers = new Headers();

describe("request shape", () => {
  it("uses the exact model, effort low, fallbacks default with the beta, and a base64 image", async () => {
    const client = fakeClient(message(bambuOutput()));
    await readLabelWithClaude(client, TEST_IMAGE);
    expect(client.calls).toHaveLength(1);
    const req = client.calls[0] as unknown as Record<string, unknown>;
    expect(req.model).toBe("claude-opus-5-5");
    expect(LABEL_PHOTO_MODEL).toBe("claude-opus-5-5");
    expect(req.max_tokens).toBe(4096);
    expect(LABEL_PHOTO_MAX_TOKENS).toBe(4096);
    expect(req.betas).toEqual(["server-side-fallback-2026-07-01"]);
    expect(LABEL_PHOTO_BETAS).toEqual(["server-side-fallback-2026-07-01"]);
    expect(req.fallbacks).toBe("default");
    // Thinking is always on for this model: never sent (no disabled, no budget_tokens).
    expect("thinking" in req).toBe(false);
    expect(JSON.stringify(req)).not.toMatch(/budget_tokens|"disabled"/);
    expect("temperature" in req).toBe(false);
    const oc = req.output_config as { effort: string; format: { type: string; schema: Record<string, unknown> } };
    expect(oc.effort).toBe("low");
    expect(oc.format.type).toBe("json_schema");
    expect(oc.format.schema).toMatchObject({ type: "object", additionalProperties: false });
    expect(Object.keys((oc.format.schema as { properties: object }).properties).sort()).toEqual(
      ["barcode", "brand", "colorName", "diameterMm", "format", "hexOnLabel", "line", "makerCode", "material", "netWeightG"],
    );
    expect(req.system).toEqual([{ type: "text", text: LABEL_SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }]);
    expect(req.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/jpeg", data: TEST_IMAGE.base64 } },
          { type: "text", text: LABEL_USER_TEXT },
        ],
      },
    ]);
  });

  it("keeps the system prompt stable (no per-call values) and strict about pixels", () => {
    const a = JSON.stringify(buildLabelRequest(TEST_IMAGE).system);
    const b = JSON.stringify(buildLabelRequest({ mediaType: "image/png", base64: "AAAA" }).system);
    expect(a).toBe(b);
    expect(LABEL_SYSTEM_PROMPT).toMatch(/Never infer a color hex code from the photo's pixels/);
    expect(LABEL_SYSTEM_PROMPT).toMatch(/null/);
  });
});

describe("answers", () => {
  it("ok: parses the structured output and prices the usage", async () => {
    const out = await readLabelWithClaude(fakeClient(message(bambuOutput())), TEST_IMAGE);
    expect(out.kind).toBe("ok");
    if (out.kind !== "ok") return;
    expect(out.output.brand.value).toBe("Bambu Lab");
    expect(out.model).toBe("claude-opus-5-5");
    // 2500 in * $4/M + 400 out * $20/M = $0.01 + $0.008 = 1.8 cents
    expect(out.cost).toEqual({ inputTokens: 2500, outputTokens: 400, estCostCents: expect.closeTo(1.8, 10) });
  });

  it("refusal: checked before content, even when text is present", async () => {
    const out = await readLabelWithClaude(fakeClient(message(bambuOutput(), { stop_reason: "refusal" })), TEST_IMAGE);
    expect(out).toMatchObject({ kind: "refusal", errorCode: "refusal" });
    expect(out.cost.estCostCents).toBeGreaterThan(0);
  });

  it("max_tokens is a failed read (partial JSON never parsed)", async () => {
    const out = await readLabelWithClaude(
      fakeClient(message(null, { stop_reason: "max_tokens", text: '{"brand":{"value":"Bam', usage: { output_tokens: 4096 } })),
      TEST_IMAGE,
    );
    expect(out).toMatchObject({ kind: "max_tokens", cost: { outputTokens: 4096 } });
  });

  it("parsed output null (no text, bad JSON, wrong shape) is unreadable, with cost kept", async () => {
    for (const m of [
      message(null),
      message(null, { text: "not json" }),
      message(null, { text: JSON.stringify({ brand: "Bambu" }) }),
      message(null, { text: "   " }),
    ]) {
      const out = await readLabelWithClaude(fakeClient(m), TEST_IMAGE);
      expect(out).toMatchObject({ kind: "unreadable", errorCode: "unreadable" });
      expect(out.cost.inputTokens).toBe(2500);
    }
    expect(parseLabelAnswer(message(null))).toBeNull();
  });

  it("an unexpected stop reason is unreadable", async () => {
    const out = await readLabelWithClaude(fakeClient(message(bambuOutput(), { stop_reason: "pause_turn" })), TEST_IMAGE);
    expect(out).toMatchObject({ kind: "unreadable", errorCode: "stop_pause_turn" });
  });

  it("a fallback model's answer is priced at the conservative rate", async () => {
    const out = await readLabelWithClaude(fakeClient(message(bambuOutput(), { model: "claude-opus-4-8" })), TEST_IMAGE);
    expect(out.model).toBe("claude-opus-4-8");
    // 2500 * $5/M + 400 * $25/M = 1.25 + 1.0 cents
    expect(out.cost.estCostCents).toBeCloseTo(2.25, 10);
  });
});

describe("SDK errors (typed classes, never message matching)", () => {
  it("authentication error: API key missing or invalid", async () => {
    const out = await readLabelWithClaude(
      fakeClient(new AuthenticationError(401, { type: "error" }, "x", headers)),
      TEST_IMAGE,
    );
    expect(out).toMatchObject({ kind: "error", code: "not_configured", errorCode: "authentication" });
    if (out.kind === "error") expect(out.message).toMatch(/API key missing or invalid/);
    expect(out.cost.estCostCents).toBe(0);
  });

  it("rate limit", async () => {
    const out = await readLabelWithClaude(fakeClient(new RateLimitError(429, { type: "error" }, "x", headers)), TEST_IMAGE);
    expect(out).toMatchObject({ kind: "error", code: "rate_limited", errorCode: "rate_limit" });
  });

  it("overloaded, connection and unknown errors are api_error", () => {
    expect(classifyApiError(new OverloadedError(529, { type: "error" }, "x", headers))).toMatchObject({ code: "api_error", errorCode: "overloaded" });
    expect(classifyApiError(new APIConnectionError({ message: "down" }))).toMatchObject({ code: "api_error", errorCode: "connection" });
    expect(classifyApiError(new Error("boom"))).toMatchObject({ code: "api_error", errorCode: "sdk" });
  });

  it("marks errors after which Anthropic may have run the read as possibly billed", () => {
    expect(classifyApiError(new OverloadedError(529, { type: "error" }, "x", headers)).possiblyBilled).toBe(false);
    expect(classifyApiError(new RateLimitError(429, { type: "error" }, "x", headers)).possiblyBilled).toBe(false);
    expect(classifyApiError(new AuthenticationError(401, { type: "error" }, "x", headers)).possiblyBilled).toBe(false);
    expect(classifyApiError(new APIConnectionError({ message: "down" })).possiblyBilled).toBe(true);
  });
});
