// Display helpers for the print history screens (pure). Times are the server's local time (TZ is
// the household's zone, like the rest of SPOOLROOM's dates).
import { formatGrams, formatKg, formatMoney } from "@/lib/format";
import type { Money } from "@/lib/prints/cost";

const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" });
const oldDayFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const dateTimeFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

/** "9:05 AM". */
export function clockText(at: number): string {
  return timeFormat.format(new Date(at));
}

/** "Dec 12, 2026, 9:05 AM". */
export function dateTimeText(at: number): string {
  return dateTimeFormat.format(new Date(at));
}

/** Local calendar day key "2026-12-12". */
export function dayKey(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** "Today", "Yesterday", "Thu, Dec 10", or "Dec 10, 2025" in another year. */
export function dayLabel(at: number, now: number): string {
  const key = dayKey(at);
  if (key === dayKey(now)) return "Today";
  const y = new Date(now);
  y.setDate(y.getDate() - 1);
  if (key === dayKey(y.getTime())) return "Yesterday";
  const day = new Date(at);
  return (day.getFullYear() === new Date(now).getFullYear() ? dayFormat : oldDayFormat).format(day);
}

/** Items grouped by local start day, keeping their order. */
export function groupByDay<T extends { startedAt: number }>(items: readonly T[]): { key: string; at: number; items: T[] }[] {
  const out: { key: string; at: number; items: T[] }[] = [];
  for (const item of items) {
    const key = dayKey(item.startedAt);
    const last = out[out.length - 1];
    if (last && last.key === key) last.items.push(item);
    else out.push({ key, at: item.startedAt, items: [item] });
  }
  return out;
}

/** "$3.60" or "$3.60 + €0.20"; "" when empty. */
export function moneyText(list: readonly Money[]): string {
  return list.map((m) => formatMoney(m.cents, m.currency)).join(" + ");
}

/** Grams under 10 kg as "812 g", above as "12.3 kg". */
export function gramsText(g: number): string {
  return g >= 10_000 ? formatKg(g) : formatGrams(g);
}

/** Fractional cents of one line, shown rounded. */
export function lineMoneyText(cents: number, currency: string): string {
  return formatMoney(Math.round(cents), currency);
}
