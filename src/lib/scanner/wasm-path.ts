/**
 * Where the self-hosted zxing reader binary is served from. scripts/copy-wasm.mjs writes
 * public/wasm/zxing_reader-<version>.wasm using the same convention (wasmFileName there);
 * src/lib/scanner/wasm-path.test.ts keeps the two in step.
 */
export function wasmFileName(version: string): string {
  return `zxing_reader-${version}.wasm`;
}

export function wasmPublicPath(version: string): string {
  return `/wasm/${wasmFileName(version)}`;
}

/**
 * Emscripten locateFile override: the .wasm comes from our own origin, anything else (there is
 * nothing else for the reader build today) keeps the default prefix.
 */
export function makeLocateFile(version: string): (path: string, prefix: string) => string {
  const wasm = wasmPublicPath(version);
  return (path, prefix) => (path.endsWith(".wasm") ? wasm : prefix + path);
}
