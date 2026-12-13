import { describe, expect, it } from "vitest";
import { readJsonCapped } from "../http";

function streamed(text: string, chunk = 10): Request {
  const bytes = new TextEncoder().encode(text);
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (let i = 0; i < bytes.length; i += chunk) c.enqueue(bytes.slice(i, i + chunk));
      c.close();
    },
  });
  return new Request("http://localhost/x", { method: "POST", body, duplex: "half" } as RequestInit);
}

describe("readJsonCapped", () => {
  it("parses a body under the cap", async () => {
    expect(await readJsonCapped(new Request("http://localhost/x", { method: "POST", body: '{"a":1}' }), 100)).toEqual({ a: 1 });
  });

  it("refuses a declared Content-Length over the cap without reading", async () => {
    const r = new Request("http://localhost/x", { method: "POST", body: "x".repeat(200), headers: { "content-length": "200" } });
    expect(await readJsonCapped(r, 100)).toBe("too_large");
  });

  it("refuses a streamed body that grows past the cap", async () => {
    expect(await readJsonCapped(streamed(JSON.stringify({ s: "y".repeat(500) })), 100)).toBe("too_large");
  });

  it("returns undefined for a body that isn't JSON", async () => {
    expect(await readJsonCapped(streamed("not json"), 100)).toBeUndefined();
  });
});
