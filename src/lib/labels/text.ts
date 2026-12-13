/**
 * Text helpers for label PDFs (pure, client-safe).
 *
 * The labels use pdf-lib's standard-14 Helvetica, which encodes WinAnsi (Windows-1252) only. pdf-lib
 * throws "WinAnsi cannot encode ..." on anything else, which would fail the whole sheet over one
 * emoji in a color name. `toWinAnsi` keeps every Windows-1252 character (u-umlaut, e-acute, n-tilde,
 * o-slash, degree, euro, curly quotes, ellipsis) as-is, maps common others to the closest ASCII,
 * strips emoji and invisible characters, and replaces whatever is left with "?".
 *
 * Non-ASCII characters in this file are written as \u escapes on purpose (several are invisible).
 */

/** Windows-1252 characters outside Latin-1 (the 0x80-0x9F block), as Unicode code points. */
const WINANSI_EXTRA = new Set([
  0x152, 0x153, 0x160, 0x161, 0x178, 0x17d, 0x17e, 0x192, 0x2c6, 0x2dc, 0x2013, 0x2014, 0x2018, 0x2019, 0x201a, 0x201c,
  0x201d, 0x201e, 0x2020, 0x2021, 0x2022, 0x2026, 0x2030, 0x2039, 0x203a, 0x20ac, 0x2122,
]);

/** True when Helvetica (WinAnsi) can draw this code point. Control characters are not drawable. */
export function isWinAnsiCodePoint(cp: number): boolean {
  return (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) || WINANSI_EXTRA.has(cp);
}

/** Closest WinAnsi spelling for characters NFKD can't simplify, keyed by code point. */
const SUBSTITUTES = new Map<number, string>([
  [0x2010, "-"], // hyphen
  [0x2011, "-"], // non-breaking hyphen
  [0x2012, "-"], // figure dash
  [0x2015, "\u2014"], // horizontal bar -> em dash
  [0x2212, "-"], // minus sign
  [0x2044, "/"], // fraction slash (NFKD of vulgar fractions like 5/8)
  [0x2032, "'"], // prime
  [0x2033, '"'], // double prime
  [0x2248, "~"], // almost equal
  [0x223c, "~"], // tilde operator
  [0x2264, "<="],
  [0x2265, ">="],
  [0x2260, "!="],
  [0x2192, "->"],
  [0x2190, "<-"],
  [0x2194, "<->"],
  [0x21d2, "=>"],
  [0x2300, "\u00d8"], // diameter sign -> O-slash
  [0x2205, "\u00d8"], // empty set (often typed for diameter) -> O-slash
  [0x2116, "No."], // numero sign
  [0x2103, "\u00b0C"], // degree Celsius
  [0x2109, "\u00b0F"], // degree Fahrenheit
  [0x0141, "L"], // L-stroke
  [0x0142, "l"], // l-stroke
  [0x0110, "D"], // D-stroke
  [0x0111, "d"], // d-stroke
  [0x0131, "i"], // dotless i
  [0x0126, "H"], // H-stroke
  [0x0127, "h"], // h-stroke
  [0x0166, "T"], // T-stroke
  [0x0167, "t"], // t-stroke
  [0x013f, "L"], // L middle dot
  [0x0140, "l"], // l middle dot
  [0x0138, "k"], // kra
  [0x017f, "s"], // long s
  [0x0149, "'n"], // n preceded by apostrophe
]);

/**
 * Invisible or emoji characters that are dropped without a trace. Only checked for characters
 * Helvetica can't draw, so the copyright, registered and trademark signs (Extended_Pictographic,
 * but in WinAnsi) are kept.
 */
const DROP =
  /^(?:[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u20e3\u3164\ufe00-\ufe0f\ufeff\uffa0]|\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u{1f3fb}-\u{1f3ff}]|[\u{e0000}-\u{e007f}]|[\u{e0100}-\u{e01ef}])$/u;

/**
 * Makes a string safe for Helvetica (WinAnsi): keeps Windows-1252 characters, transliterates
 * accents outside it (o-double-acute -> o, l-stroke -> l), maps symbols like less-or-equal and the
 * minus sign to ASCII, strips emoji and control characters, folds whitespace to single spaces, and
 * replaces anything else with "?" (one "?" per run of unknown characters).
 */
export function toWinAnsi(input: string | null | undefined): string {
  if (!input) return "";
  const s = input.normalize("NFC").replace(/[\s\u00a0]+/gu, " ");
  let out = "";
  let lastWasReplacement = false;
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (isWinAnsiCodePoint(cp) && cp !== 0xad) {
      out += ch;
      lastWasReplacement = false;
      continue;
    }
    if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0) || DROP.test(ch)) continue; // control, invisible, emoji
    let sub = SUBSTITUTES.get(cp) ?? simplify(ch);
    // A vulgar fraction after a digit ("2" + five-eighths) becomes "2-5/8", not "25/8".
    if (sub && isVulgarFraction(cp) && /\d$/.test(out)) sub = `-${sub}`;
    if (sub !== null) {
      out += sub;
      if (sub) lastWasReplacement = false;
    } else if (!lastWasReplacement) {
      out += "?";
      lastWasReplacement = true;
    }
  }
  return out.replace(/ {2,}/g, " ").trim();
}

/** Unicode vulgar fractions outside WinAnsi (one-third, five-eighths, ...). */
function isVulgarFraction(cp: number): boolean {
  return (cp >= 0x2150 && cp <= 0x215e) || cp === 0x2189;
}

/** NFKD-decomposes and strips combining marks; null unless every remaining character is WinAnsi. */
function simplify(ch: string): string | null {
  const decomposed = ch.normalize("NFKD").replace(/\p{M}/gu, "");
  if (!decomposed) return ""; // a lone combining mark
  let out = "";
  for (const c of decomposed) {
    const cp = c.codePointAt(0)!;
    if (isWinAnsiCodePoint(cp)) out += c;
    else {
      const sub = SUBSTITUTES.get(cp);
      if (sub === undefined) return null;
      out += sub;
    }
  }
  return out;
}

/** Anything that can measure text, e.g. a pdf-lib PDFFont. */
export interface TextMeasurer {
  widthOfTextAtSize(text: string, size: number): number;
}

export const ELLIPSIS = "\u2026";

/**
 * Shortens `text` with a trailing ellipsis so it fits `maxWidth` at `size`. Returns the text
 * unchanged when it fits, and "" when not even the ellipsis fits. Pass WinAnsi-safe text (toWinAnsi).
 */
export function ellipsize(text: string, font: TextMeasurer, size: number, maxWidth: number): string {
  if (!text) return "";
  if (font.widthOfTextAtSize(text, size) <= maxWidth) return text;
  if (font.widthOfTextAtSize(ELLIPSIS, size) > maxWidth) return "";
  const chars = Array.from(text);
  // Longest prefix whose trimmed form plus the ellipsis still fits.
  let lo = 0;
  let hi = chars.length - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const candidate = chars.slice(0, mid).join("").trimEnd() + ELLIPSIS;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  const prefix = chars.slice(0, lo).join("").trimEnd();
  return prefix + ELLIPSIS;
}

/** The largest size from `maxSize` down to `minSize` (step 0.5) at which `text` fits, else `minSize`. */
export function fitFontSize(text: string, font: TextMeasurer, maxSize: number, minSize: number, maxWidth: number): number {
  for (let size = maxSize; size > minSize; size -= 0.5) {
    if (font.widthOfTextAtSize(text, size) <= maxWidth) return size;
  }
  return minSize;
}
