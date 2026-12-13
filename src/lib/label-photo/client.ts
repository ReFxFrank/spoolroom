/**
 * The Anthropic client for label photos. Server-only: the key comes from ANTHROPIC_API_KEY and
 * never leaves the server (never logged, never sent to the browser). Test mode swaps in the fake.
 */
import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import type { MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { createFakeLabelClient, labelParseFakeDir } from "./fake";
import type { LabelClient } from "./parser";

type Env = Record<string, string | undefined>;

/** The slice of the SDK client the streaming adapter calls. */
type StreamingSdk = { beta: { messages: Pick<Anthropic["beta"]["messages"], "stream"> } };

let cached: { key: string; client: LabelClient } | null = null;

/**
 * Hard end-to-end deadline of one streamed read. The SDK's 60 s timeout stops once the response
 * starts, so without this a stalled stream would hold labelPhotoLock (and block every later read)
 * until the process restarts. 5 min covers three 60 s connection attempts plus a long answer. An
 * abort surfaces as an APIError without a status, which the parser logs as a possibly billed
 * "stream_error" at the worst-case cost.
 */
export const LABEL_READ_DEADLINE_MS = 5 * 60_000;

/**
 * The parser's LabelClient on top of the real SDK: each read is streamed and the final message
 * returned. Streaming matters for the cap: the SDK's timeout (60 s) then bounds only the wait for
 * the response to start, so a long read finishes with its real usage and stop_reason instead of
 * being aborted at 60 s and silently retried (each retry possibly billed). The output format is
 * passed as a plain JSON schema (without the zod parse function), so the stream helper never
 * throws on a truncated answer; the parser validates the text itself.
 */
export function streamingLabelClient(sdk: StreamingSdk): LabelClient {
  return {
    beta: {
      messages: {
        create(params: MessageCreateParamsNonStreaming) {
          const { output_config, ...rest } = params;
          const format = output_config?.format;
          return sdk.beta.messages
            .stream(
              {
                ...rest,
                ...(output_config
                  ? { output_config: { ...output_config, format: format ? { type: format.type, schema: format.schema } : format } }
                  : {}),
              },
              { signal: AbortSignal.timeout(LABEL_READ_DEADLINE_MS) },
            )
            .finalMessage();
        },
      },
    },
  };
}

/** True when label reading can run: a key is set, or the (allowed) e2e fake is active. */
export function isLabelPhotoConfigured(env: Env = process.env): boolean {
  return labelParseFakeDir(env) !== null || Boolean(env.ANTHROPIC_API_KEY?.trim());
}

/** The client to read labels with, or null when no key is configured. */
export function getLabelClient(env: Env = process.env): LabelClient | null {
  const fakeDir = labelParseFakeDir(env);
  if (fakeDir) return createFakeLabelClient(fakeDir);
  return getAnthropicReadClient(env);
}

/**
 * The real streaming client (one per key, shared by label photos and order imports), or null when
 * no key is configured. Never the fake: callers check their own fake first.
 */
export function getAnthropicReadClient(env: Env = process.env): LabelClient | null {
  const key = env.ANTHROPIC_API_KEY?.trim();
  if (!key) return null;
  if (!cached || cached.key !== key) {
    cached = { key, client: streamingLabelClient(new Anthropic({ apiKey: key, maxRetries: 2, timeout: 60_000 })) };
  }
  return cached.client;
}
