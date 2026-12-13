#!/usr/bin/env node
/**
 * Self-hosts the zxing-wasm reader binary so scanning never fetches from a CDN.
 *
 *   node scripts/copy-wasm.mjs        (also runs from `pnpm dev` / `pnpm build`)
 *
 * Copies node_modules/zxing-wasm/dist/reader/zxing_reader.wasm to
 *   public/wasm/zxing_reader-<ZXING_WASM_VERSION>.wasm
 * after checking its SHA-256 against the package's own ZXING_WASM_SHA256, and removes older
 * versioned copies. The client (src/lib/scanner/engine.ts) builds the same file name from the
 * same ZXING_WASM_VERSION export, so the two can't drift; a vitest checks it. The versioned name
 * also means the Serwist precache entry changes exactly when the binary does.
 *
 * Idempotent and fast: if the destination already has the right hash, nothing is written.
 * Prints one line. public/wasm/ is gitignored.
 */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Public URL path for a given zxing-wasm version. Mirrors wasmPublicPath() in src/lib/scanner/wasm-path.ts. */
export function wasmFileName(version) {
  return `zxing_reader-${version}.wasm`;
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/**
 * @param {{ root?: string, quiet?: boolean }} [options]
 * @returns {Promise<{ dest: string, publicPath: string, version: string, sha256: string, copied: boolean }>}
 */
export async function copyWasm({ root = ROOT, quiet = false } = {}) {
  const require = createRequire(path.join(ROOT, "package.json"));
  const src = require.resolve("zxing-wasm/reader/zxing_reader.wasm");
  const reader = await import(pathToFileURL(require.resolve("zxing-wasm/reader")).href);
  const version = reader.ZXING_WASM_VERSION;
  const expected = reader.ZXING_WASM_SHA256;
  if (typeof version !== "string" || !/^[0-9A-Za-z.+-]+$/.test(version)) {
    throw new Error(`copy-wasm: unexpected ZXING_WASM_VERSION ${JSON.stringify(version)}`);
  }

  const bytes = readFileSync(src);
  const actual = sha256(bytes);
  if (typeof expected === "string" && expected && actual !== expected) {
    throw new Error(`copy-wasm: ${src} sha256 ${actual} does not match ZXING_WASM_SHA256 ${expected}`);
  }

  const outDir = path.join(root, "public", "wasm");
  const name = wasmFileName(version);
  const dest = path.join(outDir, name);
  mkdirSync(outDir, { recursive: true });

  let copied = false;
  if (!existsSync(dest) || sha256(readFileSync(dest)) !== actual) {
    copyFileSync(src, dest);
    copied = true;
  }
  // Drop copies of older versions so the precache never ships two binaries.
  for (const f of readdirSync(outDir)) {
    if (f !== name && /^zxing_reader-.*\.wasm$/.test(f)) rmSync(path.join(outDir, f));
  }

  const publicPath = `/wasm/${name}`;
  if (!quiet) {
    const kib = Math.round(bytes.length / 1024);
    console.log(`copy-wasm: ${publicPath} (${kib} KiB, sha256 ok, ${copied ? "copied" : "up to date"})`);
  }
  return { dest, publicPath, version, sha256: actual, copied };
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  copyWasm().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
