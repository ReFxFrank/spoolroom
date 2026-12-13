import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLabelClient, isLabelPhotoConfigured } from "../client";
import { createFakeLabelClient, labelParseFakeDir, resetFakeWarningForTests } from "../fake";
import { readLabelWithClaude } from "../parser";
import { bambuOutput, jpegBytes, testbrandOutput } from "./helpers";

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "spoolroom-label-fake-"));
  resetFakeWarningForTests();
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("test mode gate", () => {
  it("is honored outside production", () => {
    expect(labelParseFakeDir({ SPOOLROOM_LABEL_PARSE_FAKE: dir, NODE_ENV: "test" })).toBe(dir);
    expect(labelParseFakeDir({ SPOOLROOM_LABEL_PARSE_FAKE: dir, NODE_ENV: "development" })).toBe(dir);
    expect(labelParseFakeDir({ NODE_ENV: "test" })).toBeNull();
    expect(labelParseFakeDir({ SPOOLROOM_LABEL_PARSE_FAKE: "  ", NODE_ENV: "test" })).toBeNull();
  });

  it("is ignored in production (warned once) unless SPOOLROOM_E2E=1 and APP_URL is http loopback", () => {
    const warn = vi.fn();
    const prod = { SPOOLROOM_LABEL_PARSE_FAKE: dir, NODE_ENV: "production" };
    expect(labelParseFakeDir(prod, warn)).toBeNull();
    expect(labelParseFakeDir({ ...prod, SPOOLROOM_E2E: "1", APP_URL: "https://spoolroom.my.test" }, warn)).toBeNull();
    expect(labelParseFakeDir({ ...prod, SPOOLROOM_E2E: "1", APP_URL: "https://localhost:3123" }, warn)).toBeNull();
    expect(labelParseFakeDir({ ...prod, SPOOLROOM_E2E: "0", APP_URL: "http://localhost:3123" }, warn)).toBeNull();
    expect(labelParseFakeDir({ ...prod, APP_URL: "http://localhost:3123" }, warn)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/ignored in production/);
    expect(labelParseFakeDir({ ...prod, SPOOLROOM_E2E: "1", APP_URL: "http://localhost:3123" }, warn)).toBe(dir);
    expect(labelParseFakeDir({ ...prod, SPOOLROOM_E2E: "1", APP_URL: "http://127.0.0.1:3123" }, warn)).toBe(dir);
  });

  it("production without a key is not configured even if the fake variable is set", () => {
    const env = { SPOOLROOM_LABEL_PARSE_FAKE: dir, NODE_ENV: "production", APP_URL: "https://spoolroom.my.test" };
    expect(isLabelPhotoConfigured(env)).toBe(false);
    expect(getLabelClient(env)).toBeNull();
    expect(isLabelPhotoConfigured({ ...env, ANTHROPIC_API_KEY: "sk-test-not-real" })).toBe(true);
    expect(getLabelClient({ NODE_ENV: "test" })).toBeNull();
  });
});

describe("fake client", () => {
  const image = Buffer.from(jpegBytes(80));
  const sha = createHash("sha256").update(image).digest("hex");
  const img = { mediaType: "image/jpeg" as const, base64: image.toString("base64") };

  it("answers from <sha256>.json, else default.json, through the real parser", async () => {
    fs.writeFileSync(path.join(dir, "default.json"), JSON.stringify(bambuOutput()));
    const client = createFakeLabelClient(dir);
    const first = await readLabelWithClaude(client, img);
    expect(first).toMatchObject({ kind: "ok", output: { brand: { value: "Bambu Lab" } } });
    fs.writeFileSync(path.join(dir, `${sha}.json`), JSON.stringify({ output: testbrandOutput(), usage: { input_tokens: 1000, output_tokens: 100 } }));
    const second = await readLabelWithClaude(client, img);
    expect(second).toMatchObject({ kind: "ok", output: { brand: { value: "Testbrand" } }, cost: { inputTokens: 1000, outputTokens: 100 } });
  });

  it("simulates refusals, truncation, errors and a missing answer", async () => {
    const client = createFakeLabelClient(dir);
    expect(await readLabelWithClaude(client, img)).toMatchObject({ kind: "unreadable" });
    fs.writeFileSync(path.join(dir, "default.json"), JSON.stringify({ stopReason: "refusal" }));
    expect(await readLabelWithClaude(client, img)).toMatchObject({ kind: "refusal" });
    fs.writeFileSync(path.join(dir, "default.json"), JSON.stringify({ output: bambuOutput(), stopReason: "max_tokens" }));
    expect(await readLabelWithClaude(client, img)).toMatchObject({ kind: "max_tokens" });
    fs.writeFileSync(path.join(dir, "default.json"), JSON.stringify({ error: "authentication" }));
    expect(await readLabelWithClaude(client, img)).toMatchObject({ kind: "error", code: "not_configured" });
    fs.writeFileSync(path.join(dir, "default.json"), JSON.stringify({ error: "rate_limit" }));
    expect(await readLabelWithClaude(client, img)).toMatchObject({ kind: "error", code: "rate_limited" });
  });
});
