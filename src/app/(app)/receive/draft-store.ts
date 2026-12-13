/**
 * The delivery being received, kept in sessionStorage (per tab) so an accidental reload, the iOS
 * camera permission prompt or a quick trip to another screen doesn't lose the scanned list.
 * Cleared after a successful save. Read through useSyncExternalStore; scan handlers read it
 * synchronously (readStoredDraft) so back-to-back reads always see the previous one's line.
 * When storage is blocked (some private modes) the draft lives in memory for the life of the page.
 *
 * Browser-only: import it from client components. No "use client" directive, because that would
 * turn the plain read/write helpers into client references.
 */
import { useSyncExternalStore } from "react";
import { parseStoredDraft, type ReceiveDraft } from "./receive-logic";

const KEY = "spoolroom.receive-draft.v1";
const listeners = new Set<() => void>();

let cachedRaw: string | null | undefined;
let cachedDraft: ReceiveDraft | null = null;
/** Set once storage has failed; from then on the draft is memory-only. */
let memoryOnly: { draft: ReceiveDraft | null } | null = null;

export function readStoredDraft(): ReceiveDraft | null {
  if (typeof window === "undefined") return null;
  if (memoryOnly) return memoryOnly.draft;
  let raw: string | null;
  try {
    raw = window.sessionStorage.getItem(KEY);
  } catch {
    raw = null;
  }
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cachedDraft = parseStoredDraft(raw);
  }
  return cachedDraft;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Replaces the stored draft; null clears it. */
export function writeStoredDraft(draft: ReceiveDraft | null): void {
  if (memoryOnly) {
    memoryOnly = { draft };
  } else {
    try {
      if (draft === null) {
        window.sessionStorage.removeItem(KEY);
        cachedRaw = null;
      } else {
        const raw = JSON.stringify(draft);
        window.sessionStorage.setItem(KEY, raw);
        cachedRaw = raw;
      }
      cachedDraft = draft;
    } catch {
      memoryOnly = { draft };
    }
  }
  for (const l of listeners) l();
}

export function useStoredDraft(): ReceiveDraft | null {
  return useSyncExternalStore(subscribe, readStoredDraft, () => null);
}
