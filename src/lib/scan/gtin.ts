/**
 * Retail barcode numbers (GTIN-8 / 12 / 13 / 14) and scanner format names. Pure (client-safe):
 * the scanner, the confirm sheet and the server resolver all normalize codes the same way.
 *
 * Canonical stored code (what goes in barcodes.code), so one box matches on every device:
 * - UPC-A (12 digits) and an EAN-13 with a leading 0 are the same GTIN. Both are stored as the
 *   13-digit form ("0" + UPC-A). A phone that reads a UPC-A box as EAN-13 and a desktop scanner
 *   that reads it as UPC-A store and find the same row.
 * - UPC-E (zero-suppressed UPC) expands to its UPC-A, then to 13 digits.
 * - EAN-8 stays 8 digits. It is not padded into the EAN-13 space, because GS1 allocates GTIN-8s
 *   separately and a padded EAN-8 is not a scannable EAN-13.
 * - GTIN-14 with indicator digit 0 is a GTIN-13 with a leading 0 and collapses to it. Any other
 *   indicator (case / pack level) stays 14 digits.
 * - A GTIN-length number with a wrong check digit is not treated as a GTIN. It comes back as
 *   kind "other" with invalidCheckDigit, so it can still be learned as a raw code while the UI
 *   warns that it was probably misread or mistyped.
 *
 * Nothing here is brand-specific: Bambu, Polymaker, Inland and a no-name UPC all go through the
 * same rules.
 */
import type { BarcodeSymbology } from "@/db/schema/inventory";

// ---------------------------------------------------------------------------
// Check digits
// ---------------------------------------------------------------------------

/**
 * GS1 modulo-10 check digit for the digits before it (7, 11, 12 or 13 digits for GTIN-8/12/13/14).
 * Weights run 3, 1, 3, 1 ... from the rightmost data digit leftwards, per the GS1 General
 * Specifications (section 7.9, "Check digit calculation").
 */
export function gtinCheckDigit(digitsWithoutCheck: string): number {
  if (!/^\d+$/.test(digitsWithoutCheck)) throw new RangeError("Check digits are computed over digits only.");
  let sum = 0;
  for (let i = 0; i < digitsWithoutCheck.length; i++) {
    const digit = digitsWithoutCheck.charCodeAt(digitsWithoutCheck.length - 1 - i) - 48;
    sum += digit * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

export const GTIN_LENGTHS = [8, 12, 13, 14] as const;

/** True for an 8, 12, 13 or 14 digit string whose last digit is the right GS1 check digit. */
export function isValidGtin(digits: string): boolean {
  if (!/^\d+$/.test(digits) || !(GTIN_LENGTHS as readonly number[]).includes(digits.length)) return false;
  return gtinCheckDigit(digits.slice(0, -1)) === Number(digits[digits.length - 1]);
}

// ---------------------------------------------------------------------------
// UPC-E
// ---------------------------------------------------------------------------

/**
 * Expands a UPC-E code to its 12-digit UPC-A. Accepts the 8-digit form (number system + 6 data
 * digits + check), the 7-digit form without the check digit, or the bare 6 data digits (number
 * system 0). Returns null when the input isn't UPC-E shaped or its check digit is wrong.
 *
 * Standard zero-suppression rules, keyed on the last data digit (GS1 General Specifications,
 * UPC-E; same table as the UPC-E article on Wikipedia):
 *   0, 1, 2  ->  ns  d1 d2 d6 0 0   0 0 d3 d4 d5
 *   3        ->  ns  d1 d2 d3 0 0   0 0 0 d4 d5
 *   4        ->  ns  d1 d2 d3 d4 0  0 0 0 0 d5
 *   5 - 9    ->  ns  d1 d2 d3 d4 d5 0 0 0 0 d6
 * The UPC-E check digit is the check digit of the expanded UPC-A.
 */
export function expandUpcE(raw: string): string | null {
  const s = raw.replace(/[\s-]/g, "");
  if (!/^\d+$/.test(s)) return null;
  let ns: string;
  let data: string;
  let check: string | null = null;
  if (s.length === 8) [ns, data, check] = [s[0], s.slice(1, 7), s[7]];
  else if (s.length === 7) [ns, data] = [s[0], s.slice(1, 7)];
  else if (s.length === 6) [ns, data] = ["0", s];
  else return null;
  if (ns !== "0" && ns !== "1") return null;
  const [d1, d2, d3, d4, d5, d6] = data;
  let body: string;
  switch (d6) {
    case "0":
    case "1":
    case "2":
      body = `${d1}${d2}${d6}0000${d3}${d4}${d5}`;
      break;
    case "3":
      body = `${d1}${d2}${d3}00000${d4}${d5}`;
      break;
    case "4":
      body = `${d1}${d2}${d3}${d4}00000${d5}`;
      break;
    default:
      body = `${d1}${d2}${d3}${d4}${d5}0000${d6}`;
  }
  const withoutCheck = `${ns}${body}`;
  const computed = String(gtinCheckDigit(withoutCheck));
  if (check !== null && check !== computed) return null;
  return withoutCheck + computed;
}

// ---------------------------------------------------------------------------
// Scanner format names
// ---------------------------------------------------------------------------

/** Formats the app tells apart. Everything else a decoder reports is "other". */
export type ScanFormat =
  | "ean13"
  | "upca"
  | "upce"
  | "ean8"
  | "qr"
  | "code128"
  | "datamatrix"
  | "itf"
  | "code39"
  | "other";

const FORMAT_ALIASES: Record<string, ScanFormat> = {
  ean13: "ean13",
  upca: "upca",
  upce: "upce",
  ean8: "ean8",
  qr: "qr",
  qrcode: "qr",
  microqrcode: "qr",
  rmqrcode: "qr",
  code128: "code128",
  gs1128: "code128",
  datamatrix: "datamatrix",
  itf: "itf",
  itf14: "itf",
  code39: "code39",
};

/**
 * Normalizes a decoder's format name: BarcodeDetector ("ean_13", "upc_a", "qr_code"), ZXing's
 * BarcodeFormat ("EAN_13", "QR_CODE"), zxing-cpp / zxing-wasm ("EAN-13", "QRCode", "Code128")
 * and our own enum values ("ean13", "qr"). Unknown or missing -> null (manual entry, keyboard
 * wedge scanners, or a format the app doesn't distinguish).
 */
export function normalizeScanFormat(format: string | null | undefined): ScanFormat | null {
  if (!format) return null;
  const key = format.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!key || key === "unknown") return null;
  return FORMAT_ALIASES[key] ?? "other";
}

/** Maps a decoder format to the barcodes.symbology enum (ean13, upca, qr, code128, datamatrix, other). */
export function toBarcodeSymbology(format: string | null | undefined): BarcodeSymbology {
  switch (normalizeScanFormat(format)) {
    case "ean13":
      return "ean13";
    case "upca":
    case "upce":
      return "upca";
    case "qr":
      return "qr";
    case "code128":
      return "code128";
    case "datamatrix":
      return "datamatrix";
    default:
      return "other";
  }
}

/** Formats that only ever carry a GTIN, so a bad check digit means a misread, not a different code. */
const GTIN_FORMATS: readonly ScanFormat[] = ["ean13", "upca", "upce", "ean8"];

// ---------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------

export type RetailSymbology = "ean13" | "upca" | "ean8" | "gtin14";

export interface GtinCode {
  kind: "gtin";
  /** The 13-digit GTIN, or null for an EAN-8 and for a GTIN-14 with indicator 1-9. */
  gtin13: string | null;
  /** Always the 14-digit form (left-padded with zeros), for comparisons and GS1 lookups. */
  gtin14: string;
  /** What is printed under the bars: 12 digits for UPC-A, 13 for EAN-13, 8 for EAN-8, 14 for GTIN-14. */
  display: string;
  /** The number's type, from its digits (a 13-digit number with a leading 0 is a UPC-A). */
  symbology: RetailSymbology;
  /** Canonical stored code (barcodes.code): the GTIN-13, else the EAN-8, else the GTIN-14. */
  code: string;
  /** barcodes.symbology for the stored row; fixed by the code, so the (symbology, code) index dedups. */
  storedSymbology: BarcodeSymbology;
}

export interface OtherCode {
  kind: "other";
  /** The payload as scanned (trimmed). For a bad-check-digit GTIN, its digits. */
  code: string;
  /** barcodes.symbology, from the decoder's format ("other" when unknown). */
  symbology: BarcodeSymbology;
  storedSymbology: BarcodeSymbology;
  /** The input looked like a GTIN but its check digit is wrong (probably a misread or typo). */
  invalidCheckDigit?: true;
}

export type NormalizedRetailCode = GtinCode | OtherCode;

/** Builds the GTIN result from a valid 8/12/13/14 digit number. */
function gtinFromDigits(digits: string): GtinCode {
  if (digits.length === 8) {
    return {
      kind: "gtin",
      gtin13: null,
      gtin14: digits.padStart(14, "0"),
      display: digits,
      symbology: "ean8",
      code: digits,
      storedSymbology: "other",
    };
  }
  if (digits.length === 14 && digits[0] !== "0") {
    return {
      kind: "gtin",
      gtin13: null,
      gtin14: digits,
      display: digits,
      symbology: "gtin14",
      code: digits,
      storedSymbology: "other",
    };
  }
  const gtin13 = digits.padStart(13, "0").slice(-13);
  const isUpc = gtin13[0] === "0";
  return {
    kind: "gtin",
    gtin13,
    gtin14: `0${gtin13}`,
    display: isUpc ? gtin13.slice(1) : gtin13,
    symbology: isUpc ? "upca" : "ean13",
    code: gtin13,
    storedSymbology: isUpc ? "upca" : "ean13",
  };
}

/**
 * Folds fullwidth ASCII to ASCII: digits U+FF10-FF19, letters U+FF21-FF3A / U+FF41-FF5A and the
 * fullwidth hyphen U+FF0D. A Japanese or Chinese IME types "４００６３８１３３３９３１" or "Ｓ－００４２",
 * which mean the same code as their ASCII spelling. Nothing else is folded: Arabic-Indic and other
 * script digits, and fullwidth punctuation ("／", "：", "．"), stay as typed, so they never read as a
 * GTIN, a spool code or a URL. Length-preserving (each is one UTF-16 unit both ways).
 */
export function foldFullwidthAscii(s: string): string {
  return s.replace(/[－０-９Ａ-Ｚａ-ｚ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
}

/** Strips a leading AIM symbology identifier ("]E0", "]C1", "]d2", "]Q3") some wedge scanners send. */
function stripAimIdentifier(s: string): string {
  return /^\][A-Za-z][0-9A-Za-z]./.test(s) ? s.slice(3) : s;
}

/** GS1 element string starting with AI (01): "(01)09506000134352...", "0109506000134352..." (FNC1 = \x1d). */
function gs1Gtin(s: string): string | null {
  const m = /^(?:\(01\)|01)(\d{14})(?:$|[\x1d(]|\d)/.exec(s.replace(/^\x1d/, ""));
  if (!m) return null;
  return isValidGtin(m[1]) ? m[1] : null;
}

/**
 * Normalizes a scanned or typed retail code. `symbology` is the decoder's format name in any
 * spelling normalizeScanFormat accepts (or omitted for typed / wedge input).
 *
 * - Spaces and dashes are ignored when the rest is a GTIN-length number ("0 12345 67890 5").
 * - Formats that only carry GTINs (EAN-13, UPC-A, UPC-E, EAN-8), ITF with 14 digits and input
 *   with no format are read as GTINs; a bad check digit gives kind "other" + invalidCheckDigit.
 * - Code 128, QR and Data Matrix are free-form: a payload that is exactly a valid GTIN, or a GS1
 *   element string starting with AI (01), is read as that GTIN; anything else (including a
 *   number with a bad check digit) is a raw code, not flagged.
 *
 * Throws RangeError for blank input (callers validate first).
 */
export function normalizeRetailCode(raw: string, symbology?: string | null): NormalizedRetailCode {
  const trimmed = stripAimIdentifier(foldFullwidthAscii(raw).replace(/[\r\n]+$/g, "").trim()).trim();
  if (!trimmed) throw new RangeError("A barcode can't be blank.");
  const format = normalizeScanFormat(symbology);
  const digits = trimmed.replace(/[\s-]/g, "");
  const allDigits = /^\d+$/.test(digits);
  const other = (code: string, flag = false): OtherCode => {
    // A misread GTIN is not stored under ean13/upca: it isn't one.
    const stored: BarcodeSymbology = flag ? "other" : toBarcodeSymbology(symbology);
    return { kind: "other", code, symbology: stored, storedSymbology: stored, ...(flag ? { invalidCheckDigit: true as const } : {}) };
  };

  if (format === "upce") {
    const upca = allDigits ? expandUpcE(digits) : null;
    if (upca) return gtinFromDigits(upca);
    return allDigits ? other(digits, true) : other(trimmed);
  }

  const gtinLength = allDigits && (GTIN_LENGTHS as readonly number[]).includes(digits.length);

  if (format !== null && GTIN_FORMATS.includes(format)) {
    // An 8-digit "UPC-A" is a UPC-E payload, never an EAN-8: expand it before the EAN-8 check
    // (about 1 in 10 UPC-Es also passes the EAN-8 check digit and would otherwise be stored wrong).
    if (format === "upca" && allDigits && digits.length === 8) {
      const upca = expandUpcE(digits);
      if (upca) return gtinFromDigits(upca);
    }
    if (gtinLength && isValidGtin(digits)) return gtinFromDigits(digits);
    // Some decoders report a UPC-E as UPC-A/EAN-13 with the 8-digit payload.
    if (allDigits && digits.length === 8 && format !== "ean8") {
      const upca = expandUpcE(digits);
      if (upca) return gtinFromDigits(upca);
    }
    return allDigits ? other(digits, true) : other(trimmed);
  }

  if (format === "itf") {
    if (allDigits && digits.length === 14) return isValidGtin(digits) ? gtinFromDigits(digits) : other(digits, true);
    return other(trimmed);
  }

  if (format === null) {
    // Typed or keyboard-wedge input: a GTIN-length number is meant as a GTIN.
    if (gtinLength) return isValidGtin(digits) ? gtinFromDigits(digits) : other(digits, true);
    const gs1 = gs1Gtin(trimmed);
    if (gs1) return gtinFromDigits(gs1);
    return other(trimmed);
  }

  // Free-form symbologies (Code 128, QR, Data Matrix, Code 39, other).
  if (gtinLength && isValidGtin(digits)) return gtinFromDigits(digits);
  const gs1 = gs1Gtin(trimmed);
  if (gs1) return gtinFromDigits(gs1);
  return other(trimmed);
}

/**
 * Every spelling of a code an older or differently-sourced barcodes row might use, canonical
 * first. For a GTIN-13 with a leading 0 that includes the 12-digit UPC-A and the 14-digit form;
 * for an EAN-8 its 13 and 14-digit padded forms, and for a GTIN-13 starting "00000" the EAN-8 it
 * pads (GS1: a GTIN-8 and its zero-padded forms are one number). Lookups match any of these, in
 * any symbology.
 */
export function equivalentCodes(n: NormalizedRetailCode): string[] {
  if (n.kind === "other") return [n.code];
  const out = [n.code];
  if (n.gtin13) {
    if (n.gtin13[0] === "0") out.push(n.gtin13.slice(1));
    out.push(n.gtin14);
    if (n.gtin13.startsWith("00000")) out.push(n.gtin13.slice(5));
  } else if (n.symbology === "ean8") {
    out.push(n.code.padStart(13, "0"), n.gtin14);
  }
  return [...new Set(out)];
}

/** The human form of a stored code: a 13-digit code with a leading 0 shows as its 12-digit UPC-A. */
export function displayBarcode(code: string): string {
  return /^0\d{12}$/.test(code) && isValidGtin(code) ? code.slice(1) : code;
}
