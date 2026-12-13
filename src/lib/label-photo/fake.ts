/**
 * Test mode: SPOOLROOM_LABEL_PARSE_FAKE=<dir> replaces the Anthropic client with a fake that
 * answers from canned files, so e2e runs never call the API (and need no key).
 *
 * The fake reads <dir>/<sha256 of the image bytes, hex>.json, else <dir>/default.json. A file is
 * either the bare label object (labelOutputSchema) or an envelope:
 *
 *   { "output": { ...label object... },          // what Claude "returned"
 *     "stopReason": "end_turn" | "refusal" | "max_tokens",   // default end_turn
 *     "usage": { "input_tokens": 2000, "output_tokens": 300 }, // default as shown
 *     "model": "claude-opus-5-5",                // default LABEL_PHOTO_MODEL
 *     "error": "rate_limit" | "authentication" | "overloaded" } // throw this SDK error instead
 *
 * It goes through the real pipeline (cap, log, parse, match), so spend and the cap work in e2e.
 *
 * Gate: honored when NODE_ENV is not "production"; in production only when SPOOLROOM_E2E=1 AND
 * APP_URL is a plain-http loopback address (the e2e standalone server). The live site's APP_URL
 * is https, so a stray variable there is ignored (and logged once as a warning).
 */
import "server-only";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { AuthenticationError, OverloadedError, RateLimitError } from "@anthropic-ai/sdk";
import type { BetaMessage, MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { LABEL_PHOTO_MODEL } from "./cost";
import type { LabelClient } from "./parser";

type Env = Record<string, string | undefined>;

let warned = false;

export function isLoopbackHttp(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
  } catch {
    return false;
  }
}

/** The fake answer folder when test mode is set and allowed, else null. */
export function labelParseFakeDir(env: Env = process.env, warn: (m: string) => void = (m) => console.warn(m)): string | null {
  const dir = env.SPOOLROOM_LABEL_PARSE_FAKE?.trim();
  if (!dir) return null;
  if (env.NODE_ENV !== "production") return dir;
  if (env.SPOOLROOM_E2E === "1" && isLoopbackHttp(env.APP_URL)) return dir;
  if (!warned) {
    warned = true;
    warn("[label-photo] SPOOLROOM_LABEL_PARSE_FAKE is ignored in production (only the e2e server may use it).");
  }
  return null;
}

/** Test hook: forget that the production warning was logged. */
export function resetFakeWarningForTests(): void {
  warned = false;
}

export interface FakeEnvelope {
  output?: unknown;
  stopReason?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
  model?: string;
  error?: string;
}

function imageBase64(params: MessageCreateParamsNonStreaming): string {
  for (const m of params.messages) {
    if (!m.content || typeof m.content === "string") continue;
    for (const block of m.content) {
      if (block.type === "image" && block.source.type === "base64") return block.source.data;
    }
  }
  return "";
}

async function readJson(file: string): Promise<unknown> {
  // turbopackIgnore: the folder is only known at runtime (see src/lib/catalog/sources/index.ts).
  const body = await readFile(/* turbopackIgnore: true */ file, "utf8");
  return JSON.parse(body) as unknown;
}

export async function loadAnswer(dir: string, sha: string): Promise<FakeEnvelope | null> {
  for (const name of [`${sha}.json`, "default.json"]) {
    try {
      const data = await readJson(path.join(/* turbopackIgnore: true */ dir, name));
      if (data && typeof data === "object" && !Array.isArray(data)) {
        const obj = data as Record<string, unknown>;
        return "output" in obj || "error" in obj || "stopReason" in obj ? (obj as FakeEnvelope) : { output: obj };
      }
    } catch {
      // missing or invalid: try the next file
    }
  }
  return null;
}

export function fakeError(kind: string): Error {
  const headers = new Headers();
  if (kind === "authentication") {
    return new AuthenticationError(401, { type: "error", error: { type: "authentication_error", message: "fake" } }, "fake", headers);
  }
  if (kind === "overloaded") {
    return new OverloadedError(529, { type: "error", error: { type: "overloaded_error", message: "fake" } }, "fake", headers);
  }
  return new RateLimitError(429, { type: "error", error: { type: "rate_limit_error", message: "fake" } }, "fake", headers);
}

/** A LabelClient that answers from the canned files in `dir`. */
export function createFakeLabelClient(dir: string): LabelClient {
  return {
    beta: {
      messages: {
        async create(params) {
          const sha = createHash("sha256").update(Buffer.from(imageBase64(params), "base64")).digest("hex");
          const answer = await loadAnswer(dir, sha);
          if (answer?.error) throw fakeError(answer.error);
          const stop = answer?.stopReason ?? "end_turn";
          const text = answer && answer.output !== undefined && stop !== "refusal" ? JSON.stringify(answer.output) : "";
          const message = {
            id: "msg_fake",
            type: "message",
            role: "assistant",
            model: answer?.model ?? LABEL_PHOTO_MODEL,
            content: text ? [{ type: "text", text, citations: null }] : [],
            stop_reason: stop,
            stop_sequence: null,
            usage: {
              input_tokens: answer?.usage?.input_tokens ?? 2000,
              output_tokens: answer?.usage?.output_tokens ?? 300,
              cache_creation_input_tokens: 0,
              cache_read_input_tokens: 0,
            },
          };
          return message as unknown as BetaMessage;
        },
      },
    },
  };
}
