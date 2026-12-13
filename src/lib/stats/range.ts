/**
 * Stats time ranges and month buckets. Pure (no DB, no server-only imports).
 *
 * Months are calendar months in **local time of the process** (the server runs with TZ set to
 * The owner's zone, UTC by default; docs/how-it-works.md "Server time zone"), the same rule as
 * Home's "Spend this month". A month key is "YYYY-MM".
 */

export const STATS_RANGES = ["6m", "12m", "year", "all"] as const;
export type StatsRangeKey = (typeof STATS_RANGES)[number];
export const DEFAULT_STATS_RANGE: StatsRangeKey = "12m";

export const STATS_RANGE_LABELS: Record<StatsRangeKey, string> = {
  "6m": "Last 6 months",
  "12m": "Last 12 months",
  year: "This year",
  all: "All time",
};

/** "All time" never spans more than this many months (10 years), newest kept. */
export const MAX_RANGE_MONTHS = 120;

export interface StatsRange {
  key: StatsRangeKey;
  /** Local midnight on the 1st of the first month (inclusive). */
  start: Date;
  /** Local midnight on the 1st of the month after the last one (exclusive). */
  end: Date;
  /** Month keys, oldest first; always at least one (the current month). */
  months: string[];
}

export function parseStatsRange(value: unknown): StatsRangeKey {
  const v = Array.isArray(value) ? value[0] : value;
  return (STATS_RANGES as readonly string[]).includes(v as string) ? (v as StatsRangeKey) : DEFAULT_STATS_RANGE;
}

/** "YYYY-MM" of a time in local time. */
export function monthKey(at: Date | number): string {
  const d = typeof at === "number" ? new Date(at) : at;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** Local midnight on the 1st of the month `offset` months after the month of `at`. */
export function monthStart(at: Date, offset = 0): Date {
  return new Date(at.getFullYear(), at.getMonth() + offset, 1);
}

/** Month keys from the month of `start` through the month of `last`, oldest first. */
export function monthsBetween(start: Date, last: Date): string[] {
  const out: string[] = [];
  const endKey = monthKey(last);
  for (let i = 0; i <= MAX_RANGE_MONTHS * 2; i++) {
    const key = monthKey(monthStart(start, i));
    out.push(key);
    if (key === endKey) break;
  }
  return out;
}

/**
 * The months a range covers, ending with the month of `now`. "all" starts at the month of
 * `earliest` (the oldest dated purchase, priced spool or usage event), capped at MAX_RANGE_MONTHS.
 */
export function resolveStatsRange(key: StatsRangeKey, now: Date, earliest: number | null = null): StatsRange {
  let start: Date;
  switch (key) {
    case "6m":
      start = monthStart(now, -5);
      break;
    case "12m":
      start = monthStart(now, -11);
      break;
    case "year":
      start = new Date(now.getFullYear(), 0, 1);
      break;
    case "all": {
      const first = earliest !== null && earliest < now.getTime() ? monthStart(new Date(earliest)) : monthStart(now);
      const cap = monthStart(now, -(MAX_RANGE_MONTHS - 1));
      start = first < cap ? cap : first;
      break;
    }
  }
  return { key, start, end: monthStart(now, 1), months: monthsBetween(start, now) };
}

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2026-03" -> "Mar"; with `withYear`, "Mar 2026". */
export function monthLabel(key: string, withYear = false): string {
  const [y, m] = key.split("-").map(Number);
  const name = MONTH_SHORT[(m ?? 1) - 1] ?? key;
  return withYear ? `${name} ${y}` : name;
}
