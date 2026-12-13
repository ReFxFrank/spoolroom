/**
 * CSV writer for the spreadsheet exports (pure: no DB, no server-only imports).
 *
 * RFC 4180: comma separated, CRLF line endings, fields quoted when they contain a comma, quote,
 * CR or LF (quotes doubled). UTF-8 with a BOM so Excel detects the encoding (accents, CJK). Text
 * cells that start with = + - @ TAB or CR get a leading apostrophe so a spreadsheet never runs
 * them as a formula (CSV injection). Only text is guarded: numbers we generate (grams, a negative
 * grams change) are written as plain numbers.
 */

export const CSV_BOM = "\uFEFF";
const FORMULA_START = /^[=+\-@\t\r]/;

export type CsvValue = string | number | boolean | null | undefined;

/** One CSV field. Strings are formula-guarded and quoted as needed; numbers are written as-is. */
export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  if (typeof value === "boolean") return value ? "yes" : "no";
  let s = String(value);
  if (FORMULA_START.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Header + rows -> CSV text with BOM and CRLF (trailing CRLF included). */
export function toCsv(header: readonly string[], rows: readonly (readonly CsvValue[])[]): string {
  const lines = [header, ...rows].map((r) => r.map(csvCell).join(","));
  return `${CSV_BOM}${lines.join("\r\n")}\r\n`;
}

/** Cents -> "24.99" (null stays empty). The currency goes in its own column. */
export function csvMoney(cents: number | null | undefined): string | null {
  return cents === null || cents === undefined || !Number.isFinite(cents) ? null : (Math.round(cents) / 100).toFixed(2);
}

/** Grams rounded to one decimal, as a number (null stays empty). */
export function csvGrams(g: number | null | undefined): number | null {
  return g === null || g === undefined || !Number.isFinite(g) ? null : Math.round(g * 10) / 10;
}

const p2 = (n: number) => String(n).padStart(2, "0");

function asDate(at: Date | number | null | undefined): Date | null {
  if (at === null || at === undefined) return null;
  const d = at instanceof Date ? at : new Date(at);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "2026-12-13" in the server's local time (null stays empty). */
export function csvDate(at: Date | number | null | undefined): string | null {
  const d = asDate(at);
  return d ? `${String(d.getFullYear()).padStart(4, "0")}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}` : null;
}

/** "2026-12-13 14:05:09" in the server's local time (ISO 8601 with a space, which Excel reads). */
export function csvDateTime(at: Date | number | null | undefined): string | null {
  const d = asDate(at);
  return d ? `${csvDate(d)} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}` : null;
}
