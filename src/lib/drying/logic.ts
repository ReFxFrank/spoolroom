/**
 * Drying log: pure, client-safe rules and wording (no DB, no server-only imports).
 *
 * - Progress text for a running session ("Drying · 2 h 10 m of 8 h").
 * - The "open too long" rule: an open or loaded spool that hasn't been dried for longer than its
 *   threshold is flagged. The clock starts at the later of when it was opened and when it was last
 *   dried; with neither known, when SPOOLROOM first saw it (created_at). Spools stored in a "dry
 *   box" location and spools drying right now are never flagged. Sealed, ordered, empty and
 *   archived spools are never flagged.
 * - Thresholds: one SPOOLROOM default for every type (30 days, our own number, not a maker's) plus
 *   optional per-type overrides the owner sets in Settings › Drying.
 */
import type { DryingOpenDays, LocationType, SpoolStatus } from "@/db/schema/inventory";
import { filamentType, filamentTypeKey } from "@/lib/inventory/filament-type";

export const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60_000;

/** SPOOLROOM's own default (not a manufacturer figure): 30 days open without drying. */
export const DRYING_DEFAULT_OPEN_DAYS = 30;

/** Statuses that can go in a dryer (a loaded spool dries in an AMS 2 Pro / AMS HT). */
export const DRYABLE_STATUSES = ["sealed", "open", "loaded"] as const satisfies readonly SpoolStatus[];
/** Statuses the "open too long" rule looks at. */
export const OPEN_STATUSES = ["open", "loaded"] as const satisfies readonly SpoolStatus[];

export function isDryable(status: SpoolStatus): boolean {
  return (DRYABLE_STATUSES as readonly string[]).includes(status);
}

function ms(d: Date | number | null | undefined): number | null {
  if (d === null || d === undefined) return null;
  const n = typeof d === "number" ? d : d.getTime();
  return Number.isFinite(n) ? n : null;
}

// ---------------------------------------------------------------------------
// Durations
// ---------------------------------------------------------------------------

/** 130 min -> "2 h 10 m", 45 min -> "45 m", 8 h -> "8 h", 50 h -> "2 d 2 h". Never negative. */
export function formatDuration(durationMs: number): string {
  const totalMin = Math.max(0, Math.floor(durationMs / MINUTE_MS));
  const days = Math.floor(totalMin / (24 * 60));
  const hours = Math.floor((totalMin % (24 * 60)) / 60);
  const minutes = totalMin % 60;
  if (days >= 2) return hours ? `${days} d ${hours} h` : `${days} d`;
  const h = days * 24 + hours;
  if (h === 0) return `${minutes} m`;
  return minutes ? `${h} h ${minutes} m` : `${h} h`;
}

/** Planned minutes as "8 h" / "4 h 30 m". */
export function formatPlanned(plannedMinutes: number): string {
  return formatDuration(plannedMinutes * MINUTE_MS);
}

export interface RunningLike {
  startedAt: number;
  plannedMinutes: number | null;
}

/** True once the planned time has passed. */
export function isPastPlanned(s: RunningLike, now: number): boolean {
  return s.plannedMinutes !== null && now - s.startedAt >= s.plannedMinutes * MINUTE_MS;
}

/** "Drying · 2 h 10 m of 8 h", "Drying · 45 m", "Drying · 8 h 5 m of 8 h · time's up". */
export function dryingProgressText(s: RunningLike, now: number): string {
  const elapsed = formatDuration(now - s.startedAt);
  if (s.plannedMinutes === null) return `Drying · ${elapsed}`;
  const base = `Drying · ${elapsed} of ${formatPlanned(s.plannedMinutes)}`;
  return isPastPlanned(s, now) ? `${base} · time's up` : base;
}

// ---------------------------------------------------------------------------
// Form values
// ---------------------------------------------------------------------------

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

/** "8", "4.5", "4,5", "8 h" -> minutes; "" -> null. 1 minute to 7 days. */
export function parsePlannedHours(raw: string): Parsed<number | null> {
  const t = raw.trim().replace(/\s*(h|hrs?|hours?)$/i, "").replace(",", ".");
  if (t === "") return { ok: true, value: null };
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return { ok: false, message: "Enter the hours as a number, like 8 or 4.5." };
  const minutes = Math.round(Number(t) * 60);
  if (minutes < 1 || minutes > 7 * 24 * 60) return { ok: false, message: "Planned time must be between 1 minute and 7 days (168 h)." };
  return { ok: true, value: minutes };
}

/** "65", "65 °C", "65C" -> 65; "" -> null. 20 to 150 °C, whole degrees. */
export function parseTemperatureC(raw: string): Parsed<number | null> {
  const t = raw.trim().replace(/\s*°?\s*c$/i, "");
  if (t === "") return { ok: true, value: null };
  if (!/^\d{1,3}$/.test(t)) return { ok: false, message: "Enter the temperature in whole °C, like 65." };
  const n = Number(t);
  if (n < 20 || n > 150) return { ok: false, message: "The temperature must be between 20 and 150 °C." };
  return { ok: true, value: n };
}

// ---------------------------------------------------------------------------
// Open too long
// ---------------------------------------------------------------------------

export interface OpenClockSpool {
  status: SpoolStatus;
  openedAt: Date | number | null;
  driedAt: Date | number | null;
  createdAt: Date | number;
  locationType: LocationType | null;
  material: string;
  line: string | null;
}

/** Threshold in days for a filament type: the owner's per-type value, else the default. */
export function thresholdDays(settings: DryingOpenDays, type: string): number {
  const key = filamentTypeKey(type);
  for (const [name, days] of Object.entries(settings.byType)) {
    if (filamentTypeKey(name) === key) return days;
  }
  return settings.defaultDays;
}

/** When the "not dried" clock started: the later of opened and last dried; else when it was added. */
export function openClockStart(s: Pick<OpenClockSpool, "openedAt" | "driedAt" | "createdAt">): { at: number; from: "opened" | "dried" | "added" } {
  const opened = ms(s.openedAt);
  const dried = ms(s.driedAt);
  if (dried !== null && (opened === null || dried >= opened)) return { at: dried, from: "dried" };
  if (opened !== null) return { at: opened, from: "opened" };
  return { at: ms(s.createdAt) ?? 0, from: "added" };
}

export interface OpenTooLong {
  /** Whole days since the clock started. */
  days: number;
  thresholdDays: number;
  since: number;
  from: "opened" | "dried" | "added";
  type: string;
}

/**
 * Null unless the spool is open or loaded, not in a dry box, not drying now, and its clock has run
 * at least its threshold.
 */
export function openTooLong(s: OpenClockSpool, settings: DryingOpenDays, now: number, dryingNow = false): OpenTooLong | null {
  if (!(OPEN_STATUSES as readonly string[]).includes(s.status)) return null;
  if (dryingNow || s.locationType === "dry_box") return null;
  const type = filamentType(s.material, s.line);
  const limit = thresholdDays(settings, type);
  const start = openClockStart(s);
  const elapsed = now - start.at;
  if (elapsed < limit * DAY_MS) return null;
  return { days: Math.floor(elapsed / DAY_MS), thresholdDays: limit, since: start.at, from: start.from, type };
}

/** "Open 45 days, not dried" / "Dried 45 days ago" / "Added 45 days ago, not dried". */
export function openTooLongText(o: Pick<OpenTooLong, "days" | "from">): string {
  const days = `${o.days} day${o.days === 1 ? "" : "s"}`;
  switch (o.from) {
    case "dried":
      return `Dried ${days} ago`;
    case "opened":
      return `Open ${days}, not dried`;
    case "added":
      return `Added ${days} ago, not dried`;
  }
}

/** A UUID for a new session, made on the phone so a session started offline can be finished offline. */
export function newSessionKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
