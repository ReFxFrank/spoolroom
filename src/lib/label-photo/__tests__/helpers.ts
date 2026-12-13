// Shared label photo test data (not a test file). No test ever calls the real API: every client
// here is a fake that records the request and answers with a canned BetaMessage-shaped object.
import type { BetaMessage, MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/beta/messages/messages";
import type { LabelClient } from "../parser";
import type { LabelOutput } from "../prompt";

type Part<T> = { value: T | null; confidence: number };
const f = <T>(value: T | null, confidence = 0.95): Part<T> => ({ value, confidence: value === null ? 0 : confidence });

/** A plausible Bambu label read (fictional color, made-up code). */
export function bambuOutput(over: Partial<LabelOutput> = {}): LabelOutput {
  return {
    brand: f("Bambu Lab"),
    line: f("PLA Basic"),
    material: f("PLA"),
    colorName: f("Test Teal"),
    makerCode: f("99101"),
    hexOnLabel: f<string>(null),
    netWeightG: f(1000),
    diameterMm: f(1.75),
    format: f<"spool" | "refill">("spool", 0.8),
    barcode: f<string>(null),
    ...over,
  };
}

/** A third-party label read (fictional brand and color). */
export function testbrandOutput(over: Partial<LabelOutput> = {}): LabelOutput {
  return bambuOutput({
    brand: f("Testbrand"),
    line: f("Testline PLA"),
    material: f("PLA"),
    colorName: f("Lime Testcolor"),
    makerCode: f<string>(null),
    netWeightG: f(750),
    format: f<"spool" | "refill">(null),
    ...over,
  });
}

export interface MessageOver {
  stop_reason?: string | null;
  text?: string | null;
  model?: string;
  usage?: Record<string, unknown>;
}

/** A BetaMessage-shaped response. text null = no content blocks. */
export function message(output: LabelOutput | null, over: MessageOver = {}): BetaMessage {
  const text = over.text !== undefined ? over.text : output ? JSON.stringify(output) : null;
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: over.model ?? "claude-opus-5-5",
    content: text === null ? [] : [{ type: "text", text, citations: null }],
    stop_reason: over.stop_reason === undefined ? "end_turn" : over.stop_reason,
    stop_sequence: null,
    usage: { input_tokens: 2500, output_tokens: 400, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...over.usage },
  } as unknown as BetaMessage;
}

export interface FakeClient extends LabelClient {
  calls: MessageCreateParamsNonStreaming[];
}

/** A client that returns (or throws) `answer` for every call and records the requests. */
export function fakeClient(answer: BetaMessage | Error | (() => Promise<BetaMessage>)): FakeClient {
  const calls: MessageCreateParamsNonStreaming[] = [];
  return {
    calls,
    beta: {
      messages: {
        async create(params) {
          calls.push(params);
          if (answer instanceof Error) throw answer;
          if (typeof answer === "function") return answer();
          return answer;
        },
      },
    },
  };
}

/** A minimal valid JPEG header followed by filler bytes. */
export function jpegBytes(size = 64): Uint8Array {
  const b = new Uint8Array(size);
  b.set([0xff, 0xd8, 0xff, 0xe0]);
  return b;
}

export const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function pngBytes(size = 64): Uint8Array {
  const b = new Uint8Array(size);
  b.set(PNG_MAGIC);
  return b;
}

export function webpBytes(size = 64): Uint8Array {
  const b = new Uint8Array(size);
  b.set([..."RIFF"].map((c) => c.charCodeAt(0)), 0);
  b.set([..."WEBP"].map((c) => c.charCodeAt(0)), 8);
  return b;
}

export const TEST_IMAGE = { mediaType: "image/jpeg" as const, base64: Buffer.from(jpegBytes()).toString("base64") };
