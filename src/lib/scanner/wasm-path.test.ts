import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ZXING_WASM_SHA256, ZXING_WASM_VERSION } from "zxing-wasm/reader";
import { makeLocateFile, wasmFileName, wasmPublicPath } from "./wasm-path";

// The copy script is plain ESM (typed via JSDoc); vitest imports it directly.
import { copyWasm, wasmFileName as scriptFileName } from "../../../scripts/copy-wasm.mjs";

const tmp = mkdtempSync(path.join(os.tmpdir(), "spoolroom-wasm-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("self-hosted zxing wasm", () => {
  it("client and copy script agree on the versioned file name", () => {
    expect(wasmFileName(ZXING_WASM_VERSION)).toBe(scriptFileName(ZXING_WASM_VERSION));
    expect(wasmPublicPath(ZXING_WASM_VERSION)).toBe(`/wasm/zxing_reader-${ZXING_WASM_VERSION}.wasm`);
  });

  it("locateFile points the .wasm at our origin and leaves other files alone", () => {
    const locate = makeLocateFile("3.1.9");
    expect(locate("zxing_reader.wasm", "https://cdn.example/")).toBe("/wasm/zxing_reader-3.1.9.wasm");
    expect(locate("other.js", "/prefix/")).toBe("/prefix/other.js");
  });

  it("copies the hash-checked binary where the client will ask for it, idempotently, and prunes old versions", async () => {
    mkdirSync(path.join(tmp, "public", "wasm"), { recursive: true });
    writeFileSync(path.join(tmp, "public", "wasm", "zxing_reader-0.0.1.wasm"), "stale");

    const first = await copyWasm({ root: tmp, quiet: true });
    expect(first.publicPath).toBe(wasmPublicPath(ZXING_WASM_VERSION));
    expect(first.copied).toBe(true);
    expect(first.sha256).toBe(ZXING_WASM_SHA256);
    const bytes = readFileSync(path.join(tmp, "public", first.publicPath));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(ZXING_WASM_SHA256);
    expect(readdirSync(path.join(tmp, "public", "wasm"))).toEqual([wasmFileName(ZXING_WASM_VERSION)]);

    const second = await copyWasm({ root: tmp, quiet: true });
    expect(second.copied).toBe(false);
  });

  it("the service worker precaches public/wasm/*.wasm", () => {
    const config = readFileSync(path.resolve(import.meta.dirname, "../../../serwist.config.mjs"), "utf8");
    expect(config).toContain('"public/wasm/*.wasm"');
  });
});
