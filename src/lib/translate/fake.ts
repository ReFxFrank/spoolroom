/**
 * Test mode: SPOOLROOM_TRANSLATE_FAKE=<dir> replaces the Anthropic client for name translation
 * with a fake that answers from canned files, so tests and e2e never call the API.
 *
 * The fake reads <dir>/<sha256 of the name text (UTF-8), hex>.json, else <dir>/default.json. A file
 * is either the bare answer ({ "english": "Kitchen Phone Stand" }) or the same envelope as the
 * label photo fake (output, stopReason, usage, model, error); without `alreadyEnglish` it means
 * false. With no file at all a Latin name is English already and any other name gets
 * "Fake translation of <name>". It goes through the real pipeline (limits, cap, log, parse, cache).
 *
 * Gate: the same as SPOOLROOM_LABEL_PARSE_FAKE: honored outside production; in production only with
 * SPOOLROOM_E2E=1 and a plain-http loopback APP_URL.
 */
import "server-only";
import { createHash } from "node:crypto";
import { fakeError, isLoopbackHttp, loadAnswer } from "@/lib/label-photo/fake";
import type { LabelClient } from "@/lib/label-photo/parser";
import type { BetaMessage, MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import { TRANSLATE_MODEL } from "./cost";
import { hasOtherScript } from "./detect";

type Env = Record<string, string | undefined>;

let warned = false;

export function translateFakeDir(env: Env = process.env, warn: (m: string) => void = (m) => console.warn(m)): string | null {
  const dir = env.SPOOLROOM_TRANSLATE_FAKE?.trim();
  if (!dir) return null;
  if (env.NODE_ENV !== "production") return dir;
  if (env.SPOOLROOM_E2E === "1" && isLoopbackHttp(env.APP_URL)) return dir;
  if (!warned) {
    warned = true;
    warn("[translate] SPOOLROOM_TRANSLATE_FAKE is ignored in production (only the e2e server may use it).");
  }
  return null;
}

function nameOf(params: MessageCreateParamsNonStreaming): string {
  for (const m of params.messages) if (typeof m.content === "string") return m.content;
  return "";
}

export function createFakeTranslateClient(dir: string): LabelClient {
  return {
    beta: {
      messages: {
        async create(params) {
          const name = nameOf(params);
          const sha = createHash("sha256").update(name, "utf8").digest("hex");
          const answer = await loadAnswer(dir, sha);
          if (answer?.error) throw fakeError(answer.error);
          const stop = answer?.stopReason ?? "end_turn";
          const canned = answer?.output;
          const output =
            canned === undefined
              ? hasOtherScript(name)
                ? { alreadyEnglish: false, english: `Fake translation of ${name}` }
                : { alreadyEnglish: true, english: name }
              : canned && typeof canned === "object"
                ? { alreadyEnglish: false, ...canned }
                : canned;
          const message = {
            id: "msg_fake",
            type: "message",
            role: "assistant",
            model: answer?.model ?? TRANSLATE_MODEL,
            content: stop === "refusal" ? [] : [{ type: "text", text: JSON.stringify(output), citations: null }],
            stop_reason: stop,
            stop_sequence: null,
            usage: {
              input_tokens: answer?.usage?.input_tokens ?? 300,
              output_tokens: answer?.usage?.output_tokens ?? 30,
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
