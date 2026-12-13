/**
 * This counting session's list, kept in sessionStorage (per tab) so an accidental reload or a
 * quick trip to another screen doesn't lose it. Read through useSyncExternalStore. When storage
 * is blocked (some private modes) the list lives in memory for the life of the page.
 *
 * Browser-only: import it from client components (count-screen.tsx). No "use client" directive,
 * because that would turn the plain write/update helpers into client references.
 */
import { useSyncExternalStore } from "react";
import { parseStoredEntries, type CountEntry } from "./count-logic";

const KEY = "spoolroom.count-session.v1";
const EMPTY: CountEntry[] = [];
const listeners = new Set<() => void>();

let cachedRaw: string | null | undefined;
let cachedEntries: CountEntry[] = EMPTY;
/** Set once storage has failed; from then on the list is memory-only. */
let memoryOnly: CountEntry[] | null = null;

function read(): CountEntry[] {
  if (memoryOnly) return memoryOnly;
  let raw: string | null;
  try {
    raw = window.sessionStorage.getItem(KEY);
  } catch {
    raw = null;
  }
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedEntries = raw ? parseStoredEntries(raw, Date.now()) : EMPTY;
  }
  return cachedEntries;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Replaces the session list (newest first). */
export function writeSessionEntries(entries: CountEntry[]): void {
  if (memoryOnly) {
    memoryOnly = entries;
  } else {
    try {
      if (entries.length === 0) window.sessionStorage.removeItem(KEY);
      else window.sessionStorage.setItem(KEY, JSON.stringify(entries));
    } catch {
      memoryOnly = entries;
    }
  }
  for (const l of listeners) l();
}

export function useSessionEntries(): CountEntry[] {
  return useSyncExternalStore(subscribe, read, () => EMPTY);
}

/** Updates the list from its latest value (safe when two transitions finish close together). */
export function updateSessionEntries(update: (current: CountEntry[]) => CountEntry[]): void {
  writeSessionEntries(update(read()));
}
