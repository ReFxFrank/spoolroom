/**
 * Runs-out forecast (pure, client-safe): how fast filament is actually used and how long what is on
 * hand lasts at that pace (the owner, 2026-12-13: "show 'about 3 weeks left' and remind me to reorder
 * before I run out, not after"). Rules in docs/how-it-works.md "Runs-out forecast".
 *
 * - Use is counted exactly like Stats (src/lib/stats/usage-walk.ts): drops are use, rises are
 *   corrections taken back from the latest use, "initial" never counts.
 * - Window: the last 60 days (SPOOLROOM's own default).
 * - Not enough history (never a guess): no use in the window, under 50 g used in it, or fewer than
 *   14 days since the first counted use in the window (use before the window counts as a full
 *   window of history).
 * - Rate = grams used in the window / days it covers. The days start at the window start when the
 *   filament was already in use before it, else at its first counted use (a product bought three
 *   weeks ago is not diluted over 60 days).
 * - Days left = grams on hand / rate.
 */

export const DAY_MS = 86_400_000;
/** How far back the pace looks. */
export const FORECAST_WINDOW_DAYS = 60;
/** At least this many days between the first counted use in the window and now. */
export const MIN_HISTORY_DAYS = 14;
/** At least this many grams used in the window. */
export const MIN_USED_G = 50;
/** Past this many days the wording stops counting ("more than 6 months left"). */
export const LONG_DAYS = 183;
/** Upper bound of the "less than N days left" reminder. */
export const MAX_RULE_DAYS = 365;

/** One counted use (after corrections). */
export interface UseSample {
  at: number;
  grams: number;
}

export type UsageRate =
  | {
      known: true;
      /** Grams a day at the recent pace. */
      dailyG: number;
      /** Grams used in the window. */
      usedG: number;
      /** Days the rate is spread over (at most the window). */
      spanDays: number;
    }
  | {
      known: false;
      usedG: number;
      /** Why not: nothing used in the window, too little, or too recently started. */
      reason: "no_use" | "too_little" | "too_short";
    };

export interface Forecast {
  rate: UsageRate;
  /** Days what is on hand lasts at that pace; null = not enough history. */
  daysLeft: number | null;
}

/** The pace from counted uses (any order; uses before the window only move where the days start). */
export function usageRate(samples: readonly UseSample[], now: number, windowDays: number = FORECAST_WINDOW_DAYS): UsageRate {
  const windowStart = now - windowDays * DAY_MS;
  let usedG = 0;
  let firstInWindow = Infinity;
  let usedBefore = false;
  for (const s of samples) {
    if (!(s.grams > 0) || s.at > now) continue;
    if (s.at < windowStart) {
      usedBefore = true;
      continue;
    }
    usedG += s.grams;
    if (s.at < firstInWindow) firstInWindow = s.at;
  }
  usedG = Math.round(usedG * 10) / 10;
  if (firstInWindow === Infinity) return { known: false, usedG: 0, reason: "no_use" };
  // Use before the window means the history already covers the whole window.
  const from = usedBefore ? windowStart : firstInWindow;
  if (now - from < MIN_HISTORY_DAYS * DAY_MS) return { known: false, usedG, reason: "too_short" };
  if (usedG < MIN_USED_G) return { known: false, usedG, reason: "too_little" };
  const spanDays = (now - from) / DAY_MS;
  return { known: true, dailyG: usedG / spanDays, usedG, spanDays };
}

/** Days `remainingG` lasts at `rate`; null when the rate is unknown. */
export function daysLeftAt(remainingG: number, rate: UsageRate): number | null {
  if (!rate.known || !(rate.dailyG > 0)) return null;
  return Math.max(0, remainingG) / rate.dailyG;
}

export function forecastFrom(samples: readonly UseSample[], remainingG: number, now: number): Forecast {
  const rate = usageRate(samples, now);
  return { rate, daysLeft: daysLeftAt(remainingG, rate) };
}

/**
 * "about 5 days left", "about 3 weeks left", "about 2 months left", "more than 6 months left".
 * Days are rounded down (a reminder should never read later than it is); weeks from 14 days and
 * months from 60 days are rounded to the nearest. Null = "not enough history yet".
 */
export function daysLeftText(days: number | null): string {
  if (days === null) return "not enough history yet";
  if (days <= 0) return "none left";
  if (days < 1) return "less than a day left";
  if (days < 2) return "about 1 day left";
  if (days < 14) return `about ${Math.floor(days)} days left`;
  if (days < 60) return `about ${Math.round(days / 7)} weeks left`;
  if (days < LONG_DAYS) return `about ${Math.max(2, Math.round(days / 30.44))} months left`;
  return "more than 6 months left";
}

/** The rule's days in words: "14 days", "1 day". */
export function ruleDaysText(days: number): string {
  return `${days} day${days === 1 ? "" : "s"}`;
}

function grams(n: number): string {
  return `${Math.round(Math.max(0, n)).toLocaleString("en-US")} g`;
}

/**
 * "Based on 320 g used in the last 60 days." (the days the rate covers, at most the window);
 * `acrossBrands` (an any-brand staple): "Based on 320 g used across brands in the last 60 days."
 */
export function forecastBasisText(rate: UsageRate, opts: { acrossBrands?: boolean } = {}): string {
  if (!rate.known) {
    return `Not enough history yet: it needs ${MIN_HISTORY_DAYS} days and ${MIN_USED_G} g of use in the last ${FORECAST_WINDOW_DAYS} days.`;
  }
  const days = Math.min(FORECAST_WINDOW_DAYS, Math.max(1, Math.round(rate.spanDays)));
  return `Based on ${grams(rate.usedG)} used${opts.acrossBrands ? " across brands" : ""} in the last ${days} days.`;
}

/** Sentence case for a line that starts with the wording above. */
export function capitalize(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}
