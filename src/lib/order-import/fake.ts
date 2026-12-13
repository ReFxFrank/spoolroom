/**
 * Test mode: SPOOLROOM_ORDER_PARSE_FAKE=<dir> replaces the Anthropic client for order imports
 * with a fake that answers from canned files, so e2e runs never call the API (and need no key).
 * The same mechanism and the same production guard as label photos (src/lib/label-photo/fake.ts).
 *
 * The fake reads <dir>/<sha256 of the document, hex>.json, else <dir>/default.json. The hash is
 * over the pasted text (UTF-8, after HTML stripping and tidying), the PDF bytes, or the
 * screenshots' bytes one after the other. A file is either the bare order object
 * (orderOutputSchema) or an envelope:
 *
 *   { "output": { ...order object... },
 *     "stopReason": "end_turn" | "refusal" | "max_tokens",   // default end_turn
 *     "usage": { "input_tokens": 6000, "output_tokens": 1500 },
 *     "model": "claude-opus-5-5",
 *     "error": "rate_limit" | "authentication" | "overloaded" }
 *
 * It goes through the real pipeline (cap, log, parse, normalize, match, duplicate check).
 *
 * Gate: honored when NODE_ENV is not "production"; in production only when SPOOLROOM_E2E=1 AND
 * APP_URL is a plain-http loopback address (the e2e standalone server).
 */
import "server-only";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { AuthenticationError, OverloadedError, RateLimitError } from "@anthropic-ai/sdk";
import type { BetaMessage, MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { isLoopbackHttp } from "@/lib/label-photo/fake";
import type { LabelClient } from "@/lib/label-photo/parser";
import { ORDER_IMPORT_MODEL } from "./cost";

type Env = Record<string, string | undefined>;

let warned = false;

/** The fake answer folder when test mode is set and allowed, else null. */
export function orderParseFakeDir(env: Env = process.env, warn: (m: string) => void = (m) => console.warn(m)): string | null {
  const dir = env.SPOOLROOM_ORDER_PARSE_FAKE?.trim();
  if (!dir) return null;
  if (env.NODE_ENV !== "production") return dir;
  if (env.SPOOLROOM_E2E === "1" && isLoopbackHttp(env.APP_URL)) return dir;
  if (!warned) {
    warned = true;
    warn("[order-import] SPOOLROOM_ORDER_PARSE_FAKE is ignored in production (only the e2e server may use it).");
  }
  return null;
}

/** Test hook: forget that the production warning was logged. */
export function resetOrderFakeWarningForTests(): void {
  warned = false;
}

interface FakeEnvelope {
  output?: unknown;
  stopReason?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
  model?: string;
  error?: string;
}

/** sha256 (hex) of the document in a request, as the file name of its canned answer. */
export function documentHash(params: MessageCreateParamsNonStreaming): string {
  const hash = createHash("sha256");
  for (const m of params.messages) {
    if (!m.content || typeof m.content === "string") continue;
    for (const block of m.content) {
      if (block.type === "image" && block.source.type === "base64") hash.update(Buffer.from(block.source.data, "base64"));
      else if (block.type === "document" && block.source.type === "base64") hash.update(Buffer.from(block.source.data, "base64"));
      else if (block.type === "text") {
        const m2 = /^<order_document>\n([\s\S]*)\n<\/order_document>$/.exec(block.text);
        if (m2) hash.update(Buffer.from(m2[1], "utf8"));
      }
    }
  }
  return hash.digest("hex");
}

async function loadAnswer(dir: string, sha: string): Promise<FakeEnvelope | null> {
  for (const name of [`${sha}.json`, "default.json"]) {
    try {
      // turbopackIgnore: the folder is only known at runtime (see src/lib/catalog/sources/index.ts).
      const body = await readFile(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ dir, name), "utf8");
      const data = JSON.parse(body) as unknown;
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

function fakeError(kind: string): Error {
  const headers = new Headers();
  if (kind === "authentication") {
    return new AuthenticationError(401, { type: "error", error: { type: "authentication_error", message: "fake" } }, "fake", headers);
  }
  if (kind === "overloaded") {
    return new OverloadedError(529, { type: "error", error: { type: "overloaded_error", message: "fake" } }, "fake", headers);
  }
  return new RateLimitError(429, { type: "error", error: { type: "rate_limit_error", message: "fake" } }, "fake", headers);
}

/** A client that answers order reads from the canned files in `dir`. */
export function createFakeOrderClient(dir: string): LabelClient {
  return {
    beta: {
      messages: {
        async create(params) {
          const answer = await loadAnswer(dir, documentHash(params));
          if (answer?.error) throw fakeError(answer.error);
          const stop = answer?.stopReason ?? "end_turn";
          const text = answer && answer.output !== undefined && stop !== "refusal" ? JSON.stringify(answer.output) : "";
          const message = {
            id: "msg_fake_order",
            type: "message",
            role: "assistant",
            model: answer?.model ?? ORDER_IMPORT_MODEL,
            content: text ? [{ type: "text", text, citations: null }] : [],
            stop_reason: stop,
            stop_sequence: null,
            usage: {
              input_tokens: answer?.usage?.input_tokens ?? 6000,
              output_tokens: answer?.usage?.output_tokens ?? 1500,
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
