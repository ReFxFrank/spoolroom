/**
 * Display and input formatting shared by server and client components. Pure: no server-only
 * imports, no DB. Locale is fixed to en-US (the owner's region); weights are grams, money is integer
 * cents, dates are local time of whichever side renders them (the server runs with TZ set to
 * The owner's zone, see docs/how-it-works.md).
 */

const EMPTY = "—";

const gramsWhole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const gramsSmall = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const kgFormat = new Intl.NumberFormat("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

function isNum(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

/** 812 -> "812 g", 1000 -> "1,000 g", 4.46 -> "4.5 g" (one decimal under 10 g), null -> "—". */
export function formatGrams(g: number | null | undefined): string {
  if (!isNum(g)) return EMPTY;
  const text = Math.abs(g) < 10 ? gramsSmall.format(g) : gramsWhole.format(g);
  // Intl renders -0.04 as "-0"; show a plain zero.
  return `${text === "-0" ? "0" : text} g`;
}

/** 12345 -> "12.3 kg". */
export function formatKg(g: number): string {
  if (!isNum(g)) return EMPTY;
  const text = kgFormat.format(g / 1000);
  return `${text === "-0.0" ? "0.0" : text} kg`;
}

const moneyFormats = new Map<string, Intl.NumberFormat>();
function moneyFormat(currency: string): Intl.NumberFormat | null {
  const key = currency.toUpperCase();
  let f = moneyFormats.get(key);
  if (!f) {
    try {
      f = new Intl.NumberFormat("en-US", { style: "currency", currency: key });
    } catch {
      return null;
    }
    moneyFormats.set(key, f);
  }
  return f;
}

/** 2499 -> "$24.99" (USD default), null -> "—". Unknown currency codes fall back to "24.99 XYZ". */
export function formatMoney(cents: number | null | undefined, currency = "USD"): string {
  if (!isNum(cents)) return EMPTY;
  const f = moneyFormat(currency);
  return f ? f.format(cents / 100) : `${(cents / 100).toFixed(2)} ${currency.toUpperCase()}`;
}

/**
 * Removes thousands separators when they group digits properly ("1,234.5" -> "1234.5"). Any other
 * comma ("24,99", "812,5", "1,2,3") is most likely a decimal comma, so the text is refused (null)
 * rather than read as a number 100 or 10 times too big. Text without commas is returned as is.
 */
export function stripThousandsSeparators(text: string): string | null {
  if (!text.includes(",")) return text;
  return /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d*)?$/.test(text) ? text.replace(/,/g, "") : null;
}

const DECIMAL_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

/**
 * A typed weight to grams: "812", "812.5", "1,062", "1062 g", " 812 G ". Blank, junk or a misplaced
 * comma ("812,5") -> null. Negative numbers parse (callers range-check them). Shared by the zod
 * gram fields and the weigh-in preview so both read the same text the same way.
 */
export function parseGramsText(input: string | null | undefined): number | null {
  if (typeof input !== "string") return null;
  const unitless = input.trim().replace(/\s*g$/i, "");
  if (unitless === "") return null;
  const cleaned = stripThousandsSeparators(unitless);
  if (cleaned === null || !DECIMAL_PATTERN.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

const MONEY_PATTERN = /^(\d{1,9})?(?:\.(\d{1,2}))?$/;

/**
 * User-typed money to integer cents: "24.99", "$24.99", "24", "1,024.5", ".99".
 * Blank -> null. Invalid ("abc", "-3", "1.999", a decimal comma like "24,99") -> null as well; the
 * zod money field keeps the raw string in that case so the form shows "Enter an amount like 24.99"
 * instead of silently clearing or saving 100 times the price.
 */
export function parseMoneyToCents(input: string | null | undefined): number | null {
  if (typeof input !== "string") return null;
  const cleaned = stripThousandsSeparators(input.trim().replace(/^\$/, "").replace(/\s+/g, ""));
  if (cleaned === null) return null;
  if (cleaned === "") return null;
  const m = MONEY_PATTERN.exec(cleaned);
  if (!m || (m[1] === undefined && m[2] === undefined)) return null;
  const whole = m[1] ? Number.parseInt(m[1], 10) : 0;
  const frac = m[2] ? Number.parseInt(m[2].padEnd(2, "0"), 10) : 0;
  return whole * 100 + frac;
}

function toDate(d: Date | number | null | undefined): Date | null {
  if (d === null || d === undefined) return null;
  const date = d instanceof Date ? d : new Date(d);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "Dec 12, 2026"; null -> "—". */
export function formatDate(d: Date | number | null | undefined): string {
  const date = toDate(d);
  return date ? dateFormat.format(date) : EMPTY;
}

const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const weekdayFormat = new Intl.DateTimeFormat("en-US", { weekday: "short" });

/** "6:40 PM"; null -> "—". */
export function formatTime(d: Date | number | null | undefined): string {
  const date = toDate(d);
  return date ? timeFormat.format(date) : EMPTY;
}

/** Whole days from one local date to another, whatever the hours: tonight 23:00 to 1:00 is 1. */
function daysBetween(from: Date, to: Date): number {
  const day = (x: Date) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate());
  return Math.round((day(to) - day(from)) / 86_400_000);
}

/**
 * When something is ready, as short as it can be said: "6:40 PM" today, "tomorrow 1:20 AM",
 * "Sat 1:20 AM" within the week, else "Dec 29, 2026". null -> "—".
 */
export function formatReady(d: Date | number | null | undefined, now: Date | number = Date.now()): string {
  const date = toDate(d);
  const today = toDate(now);
  if (!date || !today) return EMPTY;
  const days = daysBetween(today, date);
  if (days === 0) return timeFormat.format(date);
  if (days === 1) return `tomorrow ${timeFormat.format(date)}`;
  if (days > 1 && days < 7) return `${weekdayFormat.format(date)} ${timeFormat.format(date)}`;
  return dateFormat.format(date);
}

/** "2026-12-12" (local date) for <input type="date">; null -> "". */
export function formatDateInput(d: Date | number | null | undefined): string {
  const date = toDate(d);
  if (!date) return "";
  const y = String(date.getFullYear()).padStart(4, "0");
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** "2026-12-12" -> local midnight Date. Blank or invalid (incl. "2026-02-30") -> null. */
export function parseDateInput(s: string | null | undefined): Date | null {
  if (typeof s !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(y, mo - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  return date;
}

/** 73.4 -> "73%". */
export function formatPercent(n: number): string {
  if (!isNum(n)) return EMPTY;
  return `${Math.round(n)}%`;
}
