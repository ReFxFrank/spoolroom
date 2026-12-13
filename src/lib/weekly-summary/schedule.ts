/**
 * Weekly summary: when it is sent (pure, client-safe; no DB, no server-only imports).
 *
 * - Local time is the server's (TZ; UTC by default, SPOOLROOM_TZ in .env), the same
 *   clock as Home's "Spend this month" and Stats' months. Default: Sunday at 18:00.
 * - A "slot" is one scheduled moment: the latest day-of-week + hour at or before now. Its key is the
 *   slot's local date ("2026-12-13"), so a week is sent at most once.
 * - Missed slots (server down) are sent only within MISSED_WINDOW_MS after the slot; later they are
 *   marked handled without a send. Never a burst: only the latest slot is ever looked at.
 * - Never two summaries within MIN_GAP_MS (the owner moving the day after this week's went out).
 * - The first look on a database is a quiet baseline: the latest slot counts as handled.
 */

export interface WeeklySchedule {
  /** 0 = Sunday ... 6 = Saturday (Date.getDay()). */
  day: number;
  /** 0-23, local time. */
  hour: number;
}

export const DEFAULT_WEEKLY_SCHEDULE: WeeklySchedule = { day: 0, hour: 18 };

/** A missed slot is still sent this long after it (server restarted late on Sunday evening). */
export const MISSED_WINDOW_MS = 12 * 3600_000;
/** Never two summaries closer than this (a schedule change right after a send). */
export const MIN_GAP_MS = 4 * 86_400_000;
/** The summary looks back this far from the moment it is sent. */
export const WEEK_MS = 7 * 86_400_000;

export const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** What has been sent so far (app setting weekly_summary_state). */
export interface WeeklyState {
  /** Key of the latest slot handled (sent, missed or the baseline). */
  lastKey: string;
  /** When a summary actually went out last (null = never). */
  lastSentAt: number | null;
}

export function isValidSchedule(s: unknown): s is WeeklySchedule {
  const v = s as Partial<WeeklySchedule> | null | undefined;
  return Number.isInteger(v?.day) && v!.day! >= 0 && v!.day! <= 6 && Number.isInteger(v?.hour) && v!.hour! >= 0 && v!.hour! <= 23;
}

/** The latest scheduled moment at or before `now`, in local time. */
export function latestSlot(schedule: WeeklySchedule, now: number): Date {
  const d = new Date(now);
  const back = (d.getDay() - schedule.day + 7) % 7;
  let slot = new Date(d.getFullYear(), d.getMonth(), d.getDate() - back, schedule.hour, 0, 0, 0);
  if (slot.getTime() > now) slot = new Date(d.getFullYear(), d.getMonth(), d.getDate() - back - 7, schedule.hour, 0, 0, 0);
  return slot;
}

/** The next scheduled moment after `now` (Settings shows it). */
export function nextSlot(schedule: WeeklySchedule, now: number): Date {
  const last = latestSlot(schedule, now);
  return new Date(last.getFullYear(), last.getMonth(), last.getDate() + 7, schedule.hour, 0, 0, 0);
}

/** "2026-12-13": a slot's local date. */
export function slotKey(slot: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${slot.getFullYear()}-${pad(slot.getMonth() + 1)}-${pad(slot.getDate())}`;
}

/** "6 pm", "midnight", "noon", "9 am". */
export function hourText(hour: number): string {
  if (hour === 0) return "midnight";
  if (hour === 12) return "noon";
  return hour < 12 ? `${hour} am` : `${hour - 12} pm`;
}

/** "Sundays at 6 pm". */
export function scheduleText(s: WeeklySchedule): string {
  return `${WEEKDAY_NAMES[s.day]}s at ${hourText(s.hour)}`;
}

export type WeeklyDecision =
  /** First look on this database: remember the latest slot, send nothing. */
  | { action: "baseline"; key: string }
  /** The latest slot was handled already. */
  | { action: "wait" }
  /** Send now, after claiming `key`. */
  | { action: "send"; key: string; slotAt: number }
  /** The latest slot is too old (server was down) or too close to the last send: mark it, send nothing. */
  | { action: "skip"; key: string; reason: "missed" | "too_soon" };

/** What to do at `now` (pure; the service claims the key before sending). */
export function decideWeekly(state: WeeklyState | null, schedule: WeeklySchedule, now: number): WeeklyDecision {
  const slot = latestSlot(schedule, now);
  const key = slotKey(slot);
  if (!state) return { action: "baseline", key };
  if (state.lastKey === key) return { action: "wait" };
  if (now - slot.getTime() > MISSED_WINDOW_MS) return { action: "skip", key, reason: "missed" };
  if (state.lastSentAt !== null && now - state.lastSentAt < MIN_GAP_MS) return { action: "skip", key, reason: "too_soon" };
  return { action: "send", key, slotAt: slot.getTime() };
}
