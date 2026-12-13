// The production LabelClient adapter: it streams each read (so the SDK timeout bounds only the wait
// for the response to start) and hands the parser the final message. A fake SDK stands in for
// Anthropic: no test ever calls the API.
import { describe, expect, it } from "vitest";
import type { BetaMessageStreamParams } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { APIUserAbortError } from "@anthropic-ai/sdk";
import { getLabelClient, LABEL_READ_DEADLINE_MS, streamingLabelClient } from "../client";
import { buildLabelRequest, classifyApiError } from "../parser";
import { bambuOutput, message, TEST_IMAGE } from "./helpers";

function fakeSdk(answer = message(bambuOutput())) {
  const seen: BetaMessageStreamParams[] = [];
  const options: unknown[] = [];
  const sdk = {
    beta: {
      messages: {
        stream(params: BetaMessageStreamParams, opts?: unknown) {
          seen.push(params);
          options.push(opts);
          return { finalMessage: async () => answer };
        },
      },
    },
  };
  return { sdk: sdk as unknown as Parameters<typeof streamingLabelClient>[0], seen, options };
}

describe("streamingLabelClient", () => {
  it("streams the exact request and returns the final message", async () => {
    const { sdk, seen } = fakeSdk();
    const request = buildLabelRequest(TEST_IMAGE);
    const out = await streamingLabelClient(sdk).beta.messages.create(request);
    expect(out.stop_reason).toBe("end_turn");
    expect(seen).toHaveLength(1);
    const sent = seen[0];
    expect(sent).toMatchObject({
      model: "claude-opus-5-5",
      max_tokens: 4096,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: { type: "json_schema" } },
    });
    expect(sent).not.toHaveProperty("thinking");
    expect(sent).not.toHaveProperty("stream");
    expect(sent.messages).toEqual(request.messages);
    expect(sent.system).toEqual(request.system);
  });

  it("passes the output format as a plain JSON schema, so the stream helper never throws on a cut-off answer", async () => {
    const { sdk, seen } = fakeSdk();
    const request = buildLabelRequest(TEST_IMAGE);
    expect(request.output_config?.format).toHaveProperty("parse");
    await streamingLabelClient(sdk).beta.messages.create(request);
    const format = seen[0].output_config?.format;
    expect(format).not.toHaveProperty("parse");
    expect(format?.schema).toEqual(request.output_config?.format?.schema);
  });

  it("bounds the whole streamed read with a hard deadline, so a stalled stream can't hold the lock forever", async () => {
    const { sdk, options } = fakeSdk();
    await streamingLabelClient(sdk).beta.messages.create(buildLabelRequest(TEST_IMAGE));
    const signal = (options[0] as { signal?: unknown } | undefined)?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect((signal as AbortSignal).aborted).toBe(false);
    expect(LABEL_READ_DEADLINE_MS).toBeGreaterThan(3 * 60_000);
    // An aborted read (the deadline) is logged as possibly billed, never as free.
    expect(classifyApiError(new APIUserAbortError())).toMatchObject({ errorCode: "stream_error", possiblyBilled: true });
  });

  it("propagates SDK errors for the parser to classify", async () => {
    const sdk = {
      beta: { messages: { stream: () => ({ finalMessage: async () => Promise.reject(new Error("boom")) }) } },
    } as unknown as Parameters<typeof streamingLabelClient>[0];
    await expect(streamingLabelClient(sdk).beta.messages.create(buildLabelRequest(TEST_IMAGE))).rejects.toThrow("boom");
  });
});

describe("getLabelClient", () => {
  it("is null without a key or the fake", () => {
    expect(getLabelClient({ NODE_ENV: "test" })).toBeNull();
  });
});
