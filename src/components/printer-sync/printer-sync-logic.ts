/**
 * Pure, client-safe helpers for the printer sync screens (Settings > Printers, the Printers screen,
 * the Home AMS strip): time formatting, the sync banners, slot texts and the spool ranking for
 * "This slot holds ...". No I/O; tested in printer-sync-logic.test.ts.
 */
import { askOwnerText, isOwnerActor, type Actor } from "@/lib/auth/actor";
import { foldText } from "@/lib/inventory/product-search";
import type { PictureRef } from "@/lib/pictures/types";

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

const clockFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit" });
const dayClockFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

/** "just now", "45 s ago", "12 min ago", "3 h ago", "2 days ago"; null -> "never". Future times read "in 4 min". */
export function formatAgo(at: number | null | undefined, now: number): string {
  if (at === null || at === undefined || !Number.isFinite(at)) return "never";
  const diff = now - at;
  const abs = Math.abs(diff);
  const future = diff < 0;
  const say = (n: number, unit: string) => (future ? `in ${n} ${unit}` : `${n} ${unit} ago`);
  if (abs < 5_000) return future ? "in a moment" : "just now";
  if (abs < 60_000) return say(Math.round(abs / 1000), "s");
  if (abs < 3_600_000) return say(Math.round(abs / 60_000), "min");
  if (abs < 48 * 3_600_000) return say(Math.round(abs / 3_600_000), "h");
  return say(Math.round(abs / 86_400_000), "days");
}

/** "3:04:05 PM" today, else "Dec 12, 3:04 PM"; null -> "—". */
export function formatClock(at: number | null | undefined, now: number): string {
  if (at === null || at === undefined || !Number.isFinite(at)) return "—";
  const d = new Date(at);
  const n = new Date(now);
  const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
  return sameDay ? clockFormat.format(d) : dayClockFormat.format(d);
}

/** "Dec 12, 2026"; null -> "—". */
export function formatDay(at: number | null | undefined): string {
  if (at === null || at === undefined || !Number.isFinite(at)) return "—";
  return dayFormat.format(new Date(at));
}

/** ISO string for <time dateTime>, or undefined. */
export function isoTime(at: number | null | undefined): string | undefined {
  if (at === null || at === undefined || !Number.isFinite(at)) return undefined;
  return new Date(at).toISOString();
}

/** 95 -> "1 h 35 min", 12 -> "12 min". */
export function formatMinutes(min: number | null | undefined): string | null {
  if (min === null || min === undefined || !Number.isFinite(min) || min < 0) return null;
  const m = Math.round(min);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h} h ${rest} min` : `${h} h`;
}

// ---------------------------------------------------------------------------
// Sync banners
// ---------------------------------------------------------------------------

export type BannerTone = "danger" | "warning" | "info";

/** Where every "Reconnect" link goes: Settings > Printers with the email-code form open. */
export const RECONNECT_HREF = "/settings/printers?reconnect=1#connect";

export interface SyncBanner {
  key: "reconnect" | "expiring" | "blocked" | "secrets_key";
  tone: BannerTone;
  title: string;
  body: string;
  /** Show a "Reconnect" link to the connect form. */
  reconnect: boolean;
}

/** The parts of PrinterSyncStatus the banners read (structural, so this stays client-safe). */
export interface BannerInput {
  phase: string;
  message: string | null;
  account: { expiringSoon: boolean; daysLeft: number; expiresAt: number; expired: boolean; rejected: boolean } | null;
  cloud: { cooldown: { kind: string; until: number; message: string } | null };
}

const RECONNECT_PHASES = new Set(["token_rejected", "token_expired", "token_unreadable"]);

/**
 * Who reads the banners. The Bambu account connection is owner-only, so a household member gets
 * "Ask <owner> to reconnect ..." instead of the reconnect instructions and link.
 */
export type BannerViewer = { kind: "owner" } | { kind: "member"; ownerName: string };

/** The banner viewer for a session actor (a missing actor is not the owner). */
export function bannerViewer(actor: Actor | null | undefined, ownerName: string): BannerViewer {
  return isOwnerActor(actor) ? { kind: "owner" } : { kind: "member", ownerName };
}

/**
 * Banners for the sync state, most urgent first: reconnect (token refused, expired or unreadable),
 * the 7-day expiry warning, the secrets key problem and a Bambu Cloud block. Plain phases (connecting,
 * waiting, no printers) are status text, not banners.
 */
export function syncBanners(s: BannerInput, now: number, viewer: BannerViewer = { kind: "owner" }): SyncBanner[] {
  const out: SyncBanner[] = [];
  const a = s.account;
  const owner = viewer.kind === "owner";
  if ((a && (a.rejected || a.expired)) || RECONNECT_PHASES.has(s.phase)) {
    const why =
      a?.expired || s.phase === "token_expired"
        ? "Bambu's sign-in for SPOOLROOM has expired, so printer sync has stopped."
        : s.phase === "token_unreadable"
          ? "SPOOLROOM can't read the saved Bambu sign-in (the server's secrets key changed)."
          : "Bambu stopped accepting SPOOLROOM's sign-in, so printer sync has stopped.";
    out.push({
      key: "reconnect",
      tone: "danger",
      title: owner ? "Reconnect your Bambu account" : "Printer sync needs a reconnect",
      body: owner
        ? `${why} Send yourself a new email code to reconnect.`
        : `${why} ${askOwnerText(viewer.ownerName, "reconnect the Bambu account")}`,
      reconnect: owner,
    });
  } else if (a?.expiringSoon) {
    const days = a.daysLeft;
    const before = formatDay(a.expiresAt);
    out.push({
      key: "expiring",
      tone: "warning",
      title: days <= 0 ? "Bambu sign-in expires today" : `Bambu sign-in expires in ${days} ${days === 1 ? "day" : "days"}`,
      body: owner
        ? `Bambu's sign-in lasts about 90 days and can't be renewed by itself. Reconnect with a new email code before ${before} to keep printer sync running.`
        : `Bambu's sign-in lasts about 90 days and can't be renewed by itself. ${askOwnerText(viewer.ownerName, `reconnect the Bambu account before ${before}`)}`,
      reconnect: owner,
    });
  }
  if (s.phase === "key_missing" || s.phase === "key_invalid") {
    out.push({ key: "secrets_key", tone: "danger", title: "Printer sync can't start on this server", body: s.message ?? "", reconnect: false });
  }
  const cd = s.cloud.cooldown;
  if (cd && cd.kind === "blocked" && cd.until > now) {
    out.push({
      key: "blocked",
      tone: "warning",
      title: "Bambu Cloud is blocking SPOOLROOM for now",
      body: `${cd.message} SPOOLROOM won't retry on its own until ${formatClock(cd.until, now)}.`,
      reconnect: false,
    });
  }
  return out;
}

/** Short label for a sync phase (status chip). */
export function phaseLabel(phase: string): string {
  switch (phase) {
    case "connected":
      return "Connected";
    case "connecting":
      return "Connecting";
    case "waiting":
      return "Reconnecting";
    case "off":
      return "Off on this server";
    case "not_connected":
      return "Not connected";
    case "no_printers":
      return "No printers";
    case "idle":
      return "Starting";
    case "key_missing":
    case "key_invalid":
      return "Needs setup";
    case "token_expired":
    case "token_rejected":
    case "token_unreadable":
      return "Reconnect needed";
    case "error":
      return "Error";
    default:
      return phase;
  }
}

/** Pill tone for a phase (src/components/ui/status-pill.tsx): orange-red only when someone has to act. */
export function phaseTone(phase: string): "neutral" | "outline" | "quiet" | "hot" {
  if (phase === "connected") return "neutral";
  if (phase === "connecting" || phase === "waiting" || phase === "idle") return "outline";
  if (phase === "off" || phase === "not_connected") return "quiet";
  return "hot";
}

// ---------------------------------------------------------------------------
// Slots
// ---------------------------------------------------------------------------

const HUMIDITY = ["Wet", "Damp", "Moderate", "Dry", "Dry"] as const;

/**
 * The air in an AMS: "Dry, 16%". The word comes from the printer's own level, never from the
 * percentage; with only one of them, that one. 5 is the driest: recorded reports have it at 4 to 16%.
 */
export function humidityText(level: number | null | undefined, pct: number | null | undefined): string | null {
  const percent = typeof pct === "number" && Number.isFinite(pct) && pct >= 0 ? `${Math.round(pct)}%` : null;
  const step = typeof level === "number" && Number.isFinite(level) && level >= 1 ? Math.min(5, Math.round(level)) : null;
  if (step === null) return percent && `${percent} humidity`;
  return percent ? `${HUMIDITY[step - 1]}, ${percent}` : HUMIDITY[step - 1];
}

/** "PLA Basic" from the AMS sub brand, else the filament type, else null. */
export function trayMaterial(t: { subBrands: string | null; type: string | null } | null | undefined): string | null {
  if (!t) return null;
  return t.subBrands?.trim() || t.type?.trim() || null;
}

/** What the AMS says about the amount left: "62% · 620 g" / "62%" / null. */
export function amsRemainText(t: { remainPct: number | null; remainG: number | null } | null | undefined): string | null {
  if (!t) return null;
  const parts: string[] = [];
  if (t.remainPct !== null && t.remainPct >= 0) parts.push(`${Math.round(t.remainPct)}%`);
  if (t.remainG !== null && t.remainG >= 0) parts.push(`${Math.round(t.remainG)} g`);
  return parts.length ? parts.join(" · ") : null;
}

/** Where a spool's remaining comes from, short, for slot tiles. */
export function remainingSourceText(source: "weigh_in" | "manual" | "ams" | "estimate"): string {
  return source === "weigh_in" ? "Weighed" : source === "manual" ? "Set by hand" : source === "ams" ? "AMS estimate" : "Estimate";
}

/** "+42 g" / "−18 g" (U+2212 minus). */
export function signedGrams(g: number): string {
  const r = Math.round(g);
  return r > 0 ? `+${r} g` : r < 0 ? `−${Math.abs(r)} g` : "0 g";
}

// ---------------------------------------------------------------------------
// "This slot holds ...": spool ranking (mirrors claims.ts listSlotSpoolCandidates)
// ---------------------------------------------------------------------------

export interface SpoolOption {
  id: number;
  code: string;
  seq: number;
  status: "sealed" | "open" | "loaded" | "ordered" | "empty" | "archived";
  colorName: string;
  swatchHex: string | readonly string[] | null;
  storeHex: string | null;
  productLabel: string;
  material: string;
  remainingG: number;
  initialNetG: number;
  locationId: number | null;
  locationLabel: string | null;
  /** Folded search text (code, product, color, hex, location). */
  searchText: string;
  /** For its picture, where the list shows one: how it is sold, and a photo of it. */
  format?: "spool" | "refill" | "bulk";
  photo?: PictureRef | null;
}

export interface RankedSpoolOption {
  option: SpoolOption;
  /** Material (and maybe color) agree with what the AMS reports. */
  matches: boolean;
  reason: string | null;
}

function rgbKey(hex: string | null | undefined): string | null {
  if (!hex) return null;
  const h = hex.trim().toUpperCase();
  const m = /^#?([0-9A-F]{6})([0-9A-F]{2})?$/.exec(h);
  return m ? `#${m[1]}` : null;
}

const STATUS_RANK: Record<string, number> = { open: 0, loaded: 1, sealed: 2 };

/**
 * Sealed, open and loaded spools for a slot: same material and color as the AMS reports first, then
 * same material, then the rest; within each, the slot's current spool, opened before sealed, oldest
 * code first. Spools in other slots are included (moving one over is allowed).
 */
export function rankSpoolOptions(
  options: readonly SpoolOption[],
  slot: { type: string | null; hex: string | null; locationId: number | null },
): RankedSpoolOption[] {
  const type = slot.type?.trim().toUpperCase() || null;
  const rgb = rgbKey(slot.hex);
  return options
    .filter((o) => o.status === "sealed" || o.status === "open" || o.status === "loaded")
    .map((o) => {
      const sameType = type !== null && o.material.trim().toUpperCase() === type;
      const sameColor = sameType && rgb !== null && rgbKey(o.storeHex) === rgb;
      const reason = sameColor ? `${o.material}, same color as the AMS reports` : sameType ? `${o.material}, as the AMS reports` : null;
      return { ranked: { option: o, matches: sameType, reason }, score: sameColor ? 0 : sameType ? 1 : 2 };
    })
    .sort(
      (a, b) =>
        a.score - b.score ||
        Number(b.ranked.option.locationId !== null && b.ranked.option.locationId === slot.locationId) -
          Number(a.ranked.option.locationId !== null && a.ranked.option.locationId === slot.locationId) ||
        (STATUS_RANK[a.ranked.option.status] ?? 9) - (STATUS_RANK[b.ranked.option.status] ?? 9) ||
        a.ranked.option.seq - b.ranked.option.seq,
    )
    .map((x) => x.ranked);
}

/** Options whose search text contains every typed word. */
export function filterSpoolOptions<T extends { option: SpoolOption }>(ranked: readonly T[], query: string): T[] {
  const tokens = foldText(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) return [...ranked];
  return ranked.filter((r) => tokens.every((t) => r.option.searchText.includes(t)));
}

// ---------------------------------------------------------------------------
// Live updates
// ---------------------------------------------------------------------------

/**
 * Trailing throttle for live refreshes: the first change fires at once, later ones within
 * `intervalMs` collapse into one call at the end of the window. Pure: the caller supplies the clock
 * and the timer.
 */
export class RefreshThrottle {
  private last = -Infinity;
  private timer: unknown = null;

  constructor(
    private readonly intervalMs: number,
    private readonly fire: () => void,
    private readonly clock: { now(): number; set(fn: () => void, ms: number): unknown; clear(t: unknown): void },
  ) {}

  /** A change arrived. */
  poke(): void {
    const now = this.clock.now();
    const wait = this.last + this.intervalMs - now;
    if (wait <= 0 && this.timer === null) {
      this.last = now;
      this.fire();
      return;
    }
    if (this.timer !== null) return;
    this.timer = this.clock.set(() => {
      this.timer = null;
      this.last = this.clock.now();
      this.fire();
    }, Math.max(0, wait));
  }

  /** Drops a pending call. */
  cancel(): void {
    if (this.timer !== null) this.clock.clear(this.timer);
    this.timer = null;
  }

  get pending(): boolean {
    return this.timer !== null;
  }
}
