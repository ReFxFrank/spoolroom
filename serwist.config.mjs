import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

// Revision for /offline: the Next build ID, so each deploy refreshes the precached fallback.
const revision = (() => {
  try {
    return readFileSync(".next/BUILD_ID", "utf8").trim();
  } catch {
    return randomUUID();
  }
})();

/** @type {import("@serwist/cli").BuildOptions} */
const config = {
  swSrc: "src/app/sw.ts",
  swDest: "public/sw.js",
  globDirectory: ".",
  // public/wasm/*.wasm: the self-hosted zxing reader (scripts/copy-wasm.mjs, version in the file
  // name), so the scanner works offline and its first open doesn't wait on a ~0.9 MB download.
  globPatterns: [
    ".next/static/**/*.{js,css,woff2}",
    "public/icons/*.png",
    "public/apple-touch-icon.png",
    "public/wasm/*.wasm",
  ],
  modifyURLPrefix: { ".next/static/": "/_next/static/", "public/": "/" },
  // Both are content-addressed already (hashed chunks; the wasm file name carries its version),
  // so the precache fetches them as-is, without a __WB_REVISION__ query.
  dontCacheBustURLsMatching: /^\/(?:_next\/static|wasm)\//,
  additionalPrecacheEntries: [{ url: "/offline", revision }],
  maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
  esbuildOptions: { define: { "process.env.NODE_ENV": '"production"' } },
};

export default config;
