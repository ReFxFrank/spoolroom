/**
 * Barcode format names for the scanner (client-safe, no runtime imports).
 *
 * The decoder speaks zxing-wasm v3 names ("EAN13", "UPCA", "QRCode", "Code128", "DataMatrix").
 * Native BarcodeDetector speaks spec names ("ean_13", "qr_code"). The database stores our own
 * BARCODE_SYMBOLOGIES ("ean13", "upca", "qr", "code128", "datamatrix", "other"). This file maps
 * between them. It matches toBarcodeSymbology() in src/lib/scan/gtin.ts (UPC-E counts as upca).
 */
import type { BarcodeSymbology } from "@/db/schema/inventory";

/** zxing-wasm v3 reader format names we ask for or may get back. */
export type ZxingFormatName =
  | "EANUPC"
  | "EAN13"
  | "EAN8"
  | "UPCA"
  | "UPCE"
  | "QRCode"
  | "MicroQRCode"
  | "RMQRCode"
  | "Code128"
  | "DataMatrix"
  | (string & {});

/** Format reported for a typed code or a keyboard-wedge burst (the device doesn't say). */
export const UNKNOWN_FORMAT = "Unknown";

/**
 * What the camera looks for: the brief's EAN-13, UPC-A, QR, Code 128 and Data Matrix. "EANUPC"
 * covers EAN-13, EAN-8, UPC-A and UPC-E in one pass (third-party boxes use all of them).
 */
export const DEFAULT_SCAN_FORMATS: readonly ZxingFormatName[] = ["EANUPC", "QRCode", "Code128", "DataMatrix"];

/** One decoded code, from whichever source. */
export interface ScanHit {
  /** Decoded text exactly as read (digits for retail codes, the URL for a spool label). */
  text: string;
  /** zxing-wasm v3 format name ("EAN13", "QRCode", ...) or UNKNOWN_FORMAT for typed/wedge input. */
  format: string;
  /** Our barcodes.symbology value. */
  symbology: BarcodeSymbology;
}

export type ScanSource = "camera" | "manual" | "wedge";

/** zxing v3 (or older HRI label, or spec) name -> our symbology enum. Unknown -> "other". */
export function formatToSymbology(format: string | null | undefined): BarcodeSymbology {
  switch (canonicalZxingFormat(format)) {
    case "EAN13":
      return "ean13";
    case "UPCA":
    case "UPCE":
      return "upca";
    case "QRCode":
    case "MicroQRCode":
    case "RMQRCode":
      return "qr";
    case "Code128":
      return "code128";
    case "DataMatrix":
      return "datamatrix";
    default:
      return "other";
  }
}

const CANONICAL: Record<string, ZxingFormatName> = {
  ean13: "EAN13",
  ean8: "EAN8",
  upca: "UPCA",
  upce: "UPCE",
  eanupc: "EANUPC",
  qrcode: "QRCode",
  qr: "QRCode",
  microqrcode: "MicroQRCode",
  rmqrcode: "RMQRCode",
  code128: "Code128",
  datamatrix: "DataMatrix",
  itf: "ITF",
  code39: "Code39",
  code93: "Code93",
  codabar: "Codabar",
  pdf417: "PDF417",
  aztec: "Aztec",
};

/**
 * Canonical zxing v3 name for any spelling: "EAN-13" (v2 / HRI label), "ean_13" (native
 * BarcodeDetector), "EAN13" (v3), "qr_code" -> "QRCode". Unknown names come back unchanged;
 * empty or "unknown" -> null.
 */
export function canonicalZxingFormat(format: string | null | undefined): ZxingFormatName | null {
  if (!format) return null;
  const key = format.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!key || key === "unknown") return null;
  return CANONICAL[key] ?? format;
}

/** Native BarcodeDetector format names for the zxing names we request (EANUPC expands to all four). */
export function toNativeFormats(formats: readonly string[]): string[] {
  const out = new Set<string>();
  for (const f of formats) {
    switch (canonicalZxingFormat(f)) {
      case "EANUPC":
        ["ean_13", "ean_8", "upc_a", "upc_e"].forEach((n) => out.add(n));
        break;
      case "EAN13":
        out.add("ean_13");
        break;
      case "EAN8":
        out.add("ean_8");
        break;
      case "UPCA":
        out.add("upc_a");
        break;
      case "UPCE":
        out.add("upc_e");
        break;
      case "QRCode":
        out.add("qr_code");
        break;
      case "Code128":
        out.add("code_128");
        break;
      case "DataMatrix":
        out.add("data_matrix");
        break;
    }
  }
  return [...out];
}

/** True when the list asks for any 2D symbology (then some frames scan the whole view, not just the band). */
export function includesMatrixFormat(formats: readonly string[]): boolean {
  return formats.some((f) => {
    const c = canonicalZxingFormat(f);
    return c === "QRCode" || c === "MicroQRCode" || c === "RMQRCode" || c === "DataMatrix" || c === "PDF417" || c === "Aztec";
  });
}

/** True when the list asks for any 1D symbology (then most frames scan the center band). */
export function includesLinearFormat(formats: readonly string[]): boolean {
  return formats.some((f) => {
    const c = canonicalZxingFormat(f);
    return c !== null && !["QRCode", "MicroQRCode", "RMQRCode", "DataMatrix", "PDF417", "Aztec"].includes(c);
  });
}

/** Builds a ScanHit from any decoder's (text, format) pair. */
export function toScanHit(text: string, format: string | null | undefined): ScanHit {
  const canonical = canonicalZxingFormat(format);
  return { text, format: canonical ?? UNKNOWN_FORMAT, symbology: formatToSymbology(canonical) };
}

/** A typed or keyboard-wedge code: format unknown, symbology "other" (the resolver normalizes the digits). */
export function untypedHit(text: string): ScanHit {
  return { text, format: UNKNOWN_FORMAT, symbology: "other" };
}
