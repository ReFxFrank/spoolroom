/**
 * Barcode decode engine (browser only; import from client components).
 *
 * zxing-wasm's reader build is the decoder on every device the owner uses (native BarcodeDetector is
 * missing on Windows Chrome and broken/flagged on iOS; see research brief). The .wasm is served
 * from our own origin (scripts/copy-wasm.mjs) and precached by the service worker, never fetched
 * from the CDN default. The JS glue is loaded with a dynamic import so the app shell doesn't carry
 * it until the scanner warms up.
 *
 * Native BarcodeDetector is used as an optional fast path only where getSupportedFormats()
 * includes ean_13 (Android Chrome, macOS Chrome).
 */
import {
  canonicalZxingFormat,
  DEFAULT_SCAN_FORMATS,
  toNativeFormats,
  toScanHit,
  type ScanHit,
} from "./formats";
import { makeLocateFile, wasmPublicPath } from "./wasm-path";
import type { ReaderOptions } from "zxing-wasm/reader";

type ReaderModule = typeof import("zxing-wasm/reader");

let readerPromise: Promise<ReaderModule> | null = null;
let readerVersion: string | null = null;

/**
 * Loads the zxing glue and instantiates the WASM module from /wasm/zxing_reader-<version>.wasm.
 * Memoized; a failure (offline before the first precache, say) is forgotten so the next call
 * retries. Call it at idle after sign-in and again on the Scan tap.
 */
export function prepareScanner(): Promise<ReaderModule> {
  if (!readerPromise) {
    readerPromise = (async () => {
      const reader = await import("zxing-wasm/reader");
      readerVersion = reader.ZXING_WASM_VERSION;
      try {
        await reader.prepareZXingModule({
          overrides: { locateFile: makeLocateFile(reader.ZXING_WASM_VERSION) },
          fireImmediately: true,
        });
      } catch (err) {
        // zxing caches the rejected promise per factory; drop it so a retry can succeed.
        reader.purgeZXingModule();
        throw err;
      }
      return reader;
    })();
    readerPromise.catch(() => {
      readerPromise = null;
    });
  }
  return readerPromise;
}

/** True once prepareScanner() has been called and has not failed (it may still be loading). */
export function isScannerPreparing(): boolean {
  return readerPromise !== null;
}

/** Public path of the wasm the engine loads, once known (debug overlay). */
export function loadedWasmPath(): string | null {
  return readerVersion ? wasmPublicPath(readerVersion) : null;
}

export interface DecodeOptions {
  /** zxing v3 format names. Defaults to EAN/UPC, QR, Code 128, Data Matrix. */
  formats?: readonly string[];
  /** Full effort (zxing default). The planner turns this off on alternate frames when slow. */
  tryHarder?: boolean;
  /** Also try 90/180/270 degrees. Follows tryHarder unless set. */
  tryRotate?: boolean;
}

/** Reader options per the research: one symbol, no inverted search, downscaling on. */
export function readerOptionsFor(opts: DecodeOptions): ReaderOptions {
  const tryHarder = opts.tryHarder ?? true;
  return {
    // Our names are zxing v3 names; the library validates them at runtime.
    formats: [...(opts.formats ?? DEFAULT_SCAN_FORMATS)] as ReaderOptions["formats"],
    tryHarder,
    tryRotate: opts.tryRotate ?? tryHarder,
    tryInvert: false,
    tryDownscale: true,
    maxNumberOfSymbols: 1,
    textMode: "Plain",
  };
}

/** Decodes one RGBA frame (already cropped to the region of interest) with zxing-wasm. */
export async function decodeFrame(image: ImageData, opts: DecodeOptions = {}): Promise<ScanHit[]> {
  const reader = await prepareScanner();
  const results = await reader.readBarcodes(image, readerOptionsFor(opts));
  const hits: ScanHit[] = [];
  for (const r of results) {
    if (!r.isValid || !r.text) continue;
    const at = r.position;
    hits.push(toScanHit(r.text, r.format, at && [at.topLeft, at.topRight, at.bottomRight, at.bottomLeft]));
  }
  return hits;
}

// ---------------------------------------------------------------------------
// Native BarcodeDetector fast path
// ---------------------------------------------------------------------------

interface NativeDetectedBarcode {
  rawValue: string;
  format: string;
  cornerPoints?: readonly { x: number; y: number }[];
}
interface NativeBarcodeDetector {
  detect(source: ImageBitmapSource): Promise<NativeDetectedBarcode[]>;
}
interface NativeBarcodeDetectorCtor {
  new (options?: { formats?: string[] }): NativeBarcodeDetector;
  getSupportedFormats(): Promise<string[]>;
}

let nativePromise: Promise<NativeBarcodeDetector | null> | null = null;
let nativeKey = "";

/**
 * A native detector for the requested formats, or null. Only offered when the platform's
 * detector supports ean_13: a constructor check alone is not enough (Chrome docs), and without
 * EAN-13 it can't do the main job.
 */
export function getNativeDetector(formats: readonly string[] = DEFAULT_SCAN_FORMATS): Promise<NativeBarcodeDetector | null> {
  const key = formats.join(",");
  if (nativePromise && nativeKey === key) return nativePromise;
  nativeKey = key;
  nativePromise = (async () => {
    const Ctor = (globalThis as { BarcodeDetector?: NativeBarcodeDetectorCtor }).BarcodeDetector;
    if (typeof Ctor !== "function" || typeof Ctor.getSupportedFormats !== "function") return null;
    try {
      const supported = await Ctor.getSupportedFormats();
      if (!supported.includes("ean_13")) return null;
      const wanted = toNativeFormats(formats).filter((f) => supported.includes(f));
      if (wanted.length === 0) return null;
      return new Ctor({ formats: wanted });
    } catch {
      return null;
    }
  })();
  return nativePromise;
}

/** Decodes with the native detector. Format names come back as zxing v3 names in the ScanHit. */
export async function decodeNative(detector: NativeBarcodeDetector, source: ImageBitmapSource): Promise<ScanHit[]> {
  const found = await detector.detect(source);
  return found.filter((b) => b.rawValue).map((b) => toScanHit(b.rawValue, canonicalZxingFormat(b.format) ?? b.format, b.cornerPoints));
}
