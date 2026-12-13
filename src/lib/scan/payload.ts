/**
 * What a scanned payload is, before any database lookup. Pure (client-safe): the scanner can
 * jump straight to a spool for its own labels and never auto-opens a foreign URL.
 *
 * Fullwidth ASCII ("４００６…", "Ｓ－００４２", from an IME) is folded to ASCII first; other scripts stay
 * as typed (see foldFullwidthAscii).
 *
 * Order:
 * 1. Too long (> MAX_SCAN_LENGTH) or blank -> "invalid".
 * 2. A SPOOLROOM spool label: a URL on the app's own host whose path is /s/<code> (http or
 *    https, any case, trailing slash, query and fragment ignored), or the bare code "S-0042"
 *    (lenient "s42" / "S0042" only for typed, QR and Data Matrix input; see strictSpoolCodes).
 * 3. Any other http(s) URL -> "url" (shown, never opened automatically). So is a schemeless web
 *    address from a QR code, Data Matrix or typed input ("www.vendor.com/product", "esun3d.com/x").
 * 4. A retail code (GTIN, or a learnable raw code such as a Code 128 or a short QR token) -> "retail".
 * 5. Anything else (sentences, vCards, Wi-Fi QR codes) -> "text".
 */
import { normalizeSpoolCode } from "@/db/ids";
import {
  foldFullwidthAscii,
  normalizeRetailCode,
  normalizeScanFormat,
  type NormalizedRetailCode,
  type ScanFormat,
} from "./gtin";

export const MAX_SCAN_LENGTH = 512;

export type ScanClassification =
  | { type: "spool_label"; code: string }
  | ({ type: "retail" } & NormalizedRetailCode)
  | { type: "url"; url: string }
  | { type: "text"; text: string }
  | { type: "invalid"; reason: "empty" | "too_long" };

export interface ClassifyOptions {
  /** The app's origin (APP_URL), e.g. "https://spoolroom.my.test". Labels on other hosts are foreign URLs. */
  appOrigin: string;
  /**
   * Bare spool codes only count in the strict "S-0042" spelling, as for linear barcodes. Set for
   * keyboard-wedge input: a USB scanner most likely read a vendor's barcode, so "S12345" is a
   * product code there. Typed input stays lenient ("s42" opens S-0042).
   */
  strictSpoolCodes?: boolean;
}

/** Linear symbologies: whatever they carry is a product code, never prose. */
const LINEAR_FORMATS: readonly ScanFormat[] = ["ean13", "upca", "upce", "ean8", "code128", "itf", "code39", "other"];

/** Longest free-form (QR / typed) token still treated as a learnable code rather than text. */
const MAX_TOKEN_LENGTH = 128;

/** "S-0042" strictly (dash, 4+ digits): the only bare spool code a linear barcode can carry. */
const STRICT_SPOOL_CODE = /^S-\d{4,9}$/i;

/**
 * A web address written without its scheme: dot-separated DNS labels ending in an alphabetic TLD,
 * an optional port, then an optional path / query / fragment ("www.vendor.com/product",
 * "esun3d.com/x", "shop.example.co.uk:8080/p?id=1").
 */
const SCHEMELESS_URL = /^((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63})\.?(?::\d{1,5})?([/?#]\S*)?$/i;

/**
 * True for a schemeless web address: one with a path, query or fragment, or one starting "www.".
 * A bare "name.tld" with neither stays a token ("A1.PLA" could be a vendor code). Only applied to
 * QR, Data Matrix and typed input; a linear barcode's payload is always a product code.
 */
export function isSchemelessWebAddress(text: string): boolean {
  const m = SCHEMELESS_URL.exec(text);
  if (!m) return false;
  return m[2] !== undefined || /^www\./i.test(m[1]);
}

function parseUrl(s: string): URL | null {
  try {
    return new URL(s);
  } catch {
    return null;
  }
}

/** Host match: same hostname; same port when the app has an explicit one (localhost:3000). */
function isOwnHost(url: URL, app: URL | null): boolean {
  if (!app) return false;
  if (url.hostname.toLowerCase() !== app.hostname.toLowerCase()) return false;
  return app.port ? url.port === app.port : url.port === "";
}

/** Spool code from a /s/<code> path ("/s/S-0042", "/S/S-0042/", "/s/s-42"), else null. */
export function spoolCodeFromPath(pathname: string): string | null {
  const m = /^\/s\/([^/]+)\/?$/i.exec(pathname);
  if (!m) return null;
  let segment: string;
  try {
    segment = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  return normalizeSpoolCode(segment);
}

/** The canonical label URL for a spool ("https://spoolroom.my.test/s/S-0042"). */
export function spoolLabelUrl(appOrigin: string, code: string): string {
  const normalized = normalizeSpoolCode(code);
  if (!normalized) throw new RangeError(`Not a spool code: ${code}`);
  return `${appOrigin.replace(/\/+$/, "")}/s/${normalized}`;
}

/**
 * Classifies one scanned or typed payload. `format` is the decoder's format name in any spelling
 * (BarcodeDetector, ZXing) or omitted for typed / keyboard-wedge input.
 */
export function classifyScan(raw: string, format: string | null | undefined, opts: ClassifyOptions): ScanClassification {
  if (raw.length > MAX_SCAN_LENGTH) return { type: "invalid", reason: "too_long" };
  const text = foldFullwidthAscii(raw).replace(/^[\r\n]+|[\r\n]+$/g, "").trim();
  if (!text) return { type: "invalid", reason: "empty" };
  const fmt = normalizeScanFormat(format);
  const app = parseUrl(opts.appOrigin);

  // URLs (QR alphanumeric mode upper-cases them: "HTTPS://SPOOLROOM.MY.TEST/S/S-0042").
  if (/^https?:\/\//i.test(text)) {
    const url = parseUrl(text);
    if (url && isOwnHost(url, app)) {
      const code = spoolCodeFromPath(url.pathname);
      if (code) return { type: "spool_label", code };
    }
    return { type: "url", url: text };
  }
  // A label URL without its scheme ("spoolroom.my.test/s/S-0042").
  if (app && !/\s/.test(text) && /^[^/]+\/s\//i.test(text)) {
    const url = parseUrl(`https://${text}`);
    if (url && isOwnHost(url, app)) {
      const code = spoolCodeFromPath(url.pathname);
      if (code) return { type: "spool_label", code };
    }
  }

  // A bare spool code. Linear barcodes (and keyboard-wedge input) only count when spelled
  // "S-0042", so a vendor's Code 128 SKU like "S12345" stays a product code.
  const isLinear = fmt !== null && LINEAR_FORMATS.includes(fmt);
  if (!(isLinear || opts.strictSpoolCodes) || STRICT_SPOOL_CODE.test(text)) {
    const code = normalizeSpoolCode(text);
    if (code) return { type: "spool_label", code };
  }

  // A schemeless web address from a QR code, Data Matrix or typed input is a URL, never a code to
  // learn. Our own schemeless label URLs were matched above.
  if (!isLinear && isSchemelessWebAddress(text)) return { type: "url", url: text };

  const retail = normalizeRetailCode(text, format);
  if (retail.kind === "gtin" || retail.invalidCheckDigit || isLinear) return { type: "retail", ...retail };

  // QR, Data Matrix and typed input: a short token is a learnable code; prose and other URI
  // schemes (mailto:, WIFI:, BEGIN:VCARD) are text.
  const looksLikeScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[a-z0-9]+:\d/i.test(text);
  if (text.length <= MAX_TOKEN_LENGTH && /^[\x21-\x7E]+$/.test(text) && !looksLikeScheme) {
    return { type: "retail", ...retail };
  }
  return { type: "text", text };
}
