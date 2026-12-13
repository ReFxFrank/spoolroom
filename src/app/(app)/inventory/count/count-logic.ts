/**
 * Pure helpers for starting inventory mode (client-safe, unit tested in count-logic.test.ts).
 */
import type { SpoolStatus } from "@/db/schema/inventory";
import type { FillLevel } from "@/lib/inventory/weights";

/** Undo is offered for this long after an Add (the server enforces the same window). */
export const COUNT_UNDO_WINDOW_MS = 10 * 60 * 1000;

/** How many recently used products show as one-tap chips. */
export const RECENT_CHIP_LIMIT = 6;

/** One Add in this counting session (one or more identical spools). */
export interface CountEntry {
  /** Stable list key: the first spool id. */
  key: string;
  spoolIds: number[];
  codes: string[];
  productId: number;
  /** "PLA Basic Jade White": line (or material) + color, as shown in the toast. */
  shortLabel: string;
  brandName: string;
  colorName: string;
  storeHex: string | null;
  colorHexes: string[];
  fill: FillLevel;
  status: SpoolStatus;
  locationLabel: string | null;
  /** Epoch ms when the server created the spools (or when the phone queued them). */
  createdAt: number;
  /**
   * Saved offline (Phase 7 write queue) and not synced yet: the queue key, and how many spools.
   * The codes and ids are unknown until the server creates them.
   */
  queuedKey?: string;
  queuedQuantity?: number;
}

/**
 * Status for a counted spool: in an AMS slot or printer holder it is loaded; otherwise a full
 * spool is taken as still sealed and anything less as open.
 */
export function countStatus(fill: FillLevel, inPrinterSlot: boolean): "sealed" | "open" | "loaded" {
  if (inPrinterSlot) return "loaded";
  return fill === "full" ? "sealed" : "open";
}

/** "PLA Basic Jade White" (line, else material, then color). */
export function shortProductLabel(p: { line: string | null; material: string; colorName: string }): string {
  const middle = p.line && p.line.trim() ? p.line.trim() : p.material;
  return `${middle} ${p.colorName}`.trim();
}

/** "S-0007" or "S-0007–S-0009" (codes are contiguous within one Add). */
export function codeRange(codes: readonly string[]): string {
  if (codes.length === 0) return "";
  if (codes.length === 1) return codes[0];
  return `${codes[0]}–${codes[codes.length - 1]}`;
}

/** "Added S-0007 · PLA Basic Jade White" or "Added 3 spools S-0007–S-0009 · PLA Basic Jade White". */
export function addedMessage(entry: Pick<CountEntry, "codes" | "shortLabel">): string {
  const n = entry.codes.length;
  const what = n === 1 ? entry.codes[0] : `${n} spools ${codeRange(entry.codes)}`;
  return `Added ${what} · ${entry.shortLabel}`;
}

/** Recently used product ids: this session's adds first (newest first), then older ones, no repeats. */
export function mergeRecentProductIds(
  sessionNewestFirst: readonly number[],
  serverRecent: readonly number[],
  limit = RECENT_CHIP_LIMIT,
): number[] {
  const out: number[] = [];
  for (const id of [...sessionNewestFirst, ...serverRecent]) {
    if (!out.includes(id)) out.push(id);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * How far the page's clock may lag the server's createdAt stamp and still show Undo. The page
 * refreshes "now" only every few seconds and phone clocks drift, so a just-added entry can look
 * like it was made in the future. The server enforces the real window either way.
 */
export const UNDO_CLOCK_SKEW_MS = 60 * 1000;

/** True while the newest entry can still be undone. */
export function canUndo(entry: Pick<CountEntry, "createdAt"> | null | undefined, now: number): boolean {
  if (!entry) return false;
  const age = now - entry.createdAt;
  return age > -UNDO_CLOCK_SKEW_MS && age < COUNT_UNDO_WINDOW_MS;
}

/** Total spools across the session's entries. */
export function sessionSpoolCount(entries: readonly Pick<CountEntry, "spoolIds" | "queuedQuantity">[]): number {
  return entries.reduce((n, e) => n + (e.queuedQuantity ?? e.spoolIds.length), 0);
}

/** A stored session list older than this starts fresh. */
export const SESSION_MAX_AGE_MS = 12 * 60 * 60 * 1000;

/**
 * Session list persisted in sessionStorage so an accidental reload keeps it. Invalid data -> [];
 * entries older than SESSION_MAX_AGE_MS are dropped.
 */
export function parseStoredEntries(raw: string | null, now: number): CountEntry[] {
  if (!raw) return [];
  try {
    const data: unknown = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    return data.filter(
      (e): e is CountEntry =>
        typeof e === "object" &&
        e !== null &&
        typeof (e as CountEntry).key === "string" &&
        Array.isArray((e as CountEntry).spoolIds) &&
        Array.isArray((e as CountEntry).codes) &&
        typeof (e as CountEntry).productId === "number" &&
        typeof (e as CountEntry).shortLabel === "string" &&
        typeof (e as CountEntry).createdAt === "number" &&
        now - (e as CountEntry).createdAt < SESSION_MAX_AGE_MS,
    );
  } catch {
    return [];
  }
}
