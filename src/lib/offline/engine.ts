/**
 * The offline write engine (Phase 7): one per browser tab, started by OfflineProvider in the shell.
 * Browser-only. No "use client": plain functions must stay plain (see test/app/client-boundary.test.ts).
 *
 * - write(): every everyday write goes through here, online or not. The change is stored in
 *   IndexedDB first, then sent to POST /api/offline/write in order with anything queued before it.
 *   Online, the form gets the server's answer as before (a refusal shows in the form and the entry
 *   is dropped, since the person sees it right there). Offline, or when the answer doesn't come
 *   back, it stays queued and the form says "Saved on this phone".
 * - replayNow(): sends what is waiting (queue.ts rules). Triggered on `online`, on focus /
 *   visibility, every 15 s while something waits (backoff applies), after a write, and by the
 *   service worker's Background Sync where the browser has it (not iOS Safari). One run at a time
 *   per tab, and per browser through the Web Locks API where available; the idempotency key makes
 *   any overlap harmless.
 * - The snapshot (spool index, locations, who is signed in) is fetched on every online start and
 *   after synced changes. A different person than last time clears the cached pages first.
 */
import { deleteMeta, deleteOfflineDatabase, getMeta, idbQueueStore, indexedDbAvailable, offlineDatabaseExists, setMeta } from "./idb";
import { QUEUED_MESSAGE, type OfflineOpName, type OfflinePayload, type OfflineWriteResult } from "./ops";
import {
  discard,
  enqueue,
  markForRetry,
  memoryStore,
  replay,
  sortEntries,
  type QueueEntry,
  type QueueStore,
  type SendOutcome,
} from "./queue";
import type { OfflineSnapshot, OfflineSnapshotSpool } from "./snapshot-types";

export const WRITE_URL = "/api/offline/write";
export const SNAPSHOT_URL = "/api/offline/snapshot";
export const SYNC_TAG = "spoolroom-offline-writes";
export const REPLAY_MESSAGE = "spoolroom:replay";
const SNAPSHOT_KEY = "snapshot";
const SEND_TIMEOUT_MS = 15_000;
const SYNCED_FLASH_MS = 4_000;

export interface OfflineState {
  /** IndexedDB loaded. */
  ready: boolean;
  online: boolean;
  /** Pending and refused changes, oldest first. */
  entries: QueueEntry[];
  syncing: boolean;
  /** The session expired: sign in to sync (nothing is lost meanwhile). */
  needsSignIn: boolean;
  /** When the snapshot was last fetched ("last synced"). */
  snapshotAt: number | null;
  userKey: string | null;
  displayName: string | null;
  /** Set for a few seconds after a replay synced something. */
  syncedAt: number | null;
}

const SERVER_STATE: OfflineState = {
  ready: false,
  online: true,
  entries: [],
  syncing: false,
  needsSignIn: false,
  snapshotAt: null,
  userKey: null,
  displayName: null,
  syncedAt: null,
};

let state: OfflineState = SERVER_STATE;
let snapshot: OfflineSnapshot | null = null;
let store: QueueStore = memoryStore();
let started: Promise<void> | null = null;
const listeners = new Set<() => void>();
const appliedListeners = new Set<(count: number) => void>();

function set(patch: Partial<OfflineState>): void {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const getState = (): OfflineState => state;
export const getServerState = (): OfflineState => SERVER_STATE;

/** Called after a replay applied changes the page didn't make itself (so it can refresh). */
export function onReplayApplied(listener: (count: number) => void): () => void {
  appliedListeners.add(listener);
  return () => appliedListeners.delete(listener);
}

async function reloadEntries(): Promise<void> {
  try {
    set({ entries: sortEntries(await store.all()) });
  } catch {
    // IndexedDB hiccup: keep what is shown.
  }
}

function isOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

/** Loads the queue and the stored snapshot, once per tab. Safe to call repeatedly. */
export function startOfflineEngine(): Promise<void> {
  if (started) return started;
  started = (async () => {
    if (indexedDbAvailable()) {
      try {
        await idbQueueStore.all();
        store = idbQueueStore;
      } catch {
        store = memoryStore();
      }
    }
    try {
      const saved = indexedDbAvailable() && store === idbQueueStore ? await getMeta<OfflineSnapshot>(SNAPSHOT_KEY) : undefined;
      if (saved && saved.version === 1) snapshot = saved;
    } catch {
      snapshot = null;
    }
    set({
      ready: true,
      online: isOnline(),
      entries: sortEntries(await store.all().catch(() => [])),
      snapshotAt: snapshot?.at ?? null,
      userKey: snapshot?.userKey ?? null,
      displayName: snapshot?.displayName ?? null,
    });
  })();
  return started;
}

/** Page caches written by the service worker for offline reading (src/app/sw.ts). */
export async function clearPageCaches(): Promise<void> {
  if (typeof caches === "undefined") return;
  const names = await caches.keys();
  await Promise.all(names.filter((n) => n.includes("-pages")).map((n) => caches.delete(n)));
}

/** Fetches the snapshot. A 401 means the session ended: changes wait for a sign-in. */
export async function refreshSnapshot(): Promise<void> {
  try {
    const res = await fetch(SNAPSHOT_URL, { credentials: "same-origin", cache: "no-store", headers: { accept: "application/json" } });
    if (res.status === 401) {
      set({ needsSignIn: true });
      return;
    }
    if (!res.ok) return;
    const next = (await res.json()) as OfflineSnapshot;
    if (next?.version !== 1 || typeof next.userKey !== "string") return;
    // Someone else's cached pages must never show for this person.
    if (snapshot && snapshot.userKey !== next.userKey) await clearPageCaches().catch(() => undefined);
    snapshot = next;
    if (store === idbQueueStore) await setMeta(SNAPSHOT_KEY, next).catch(() => undefined);
    set({ needsSignIn: false, snapshotAt: next.at, userKey: next.userKey, displayName: next.displayName });
  } catch {
    // Offline: keep the stored one.
  }
}

/** The stored spool index entry for a code (S-0042), or null. */
export function findSnapshotSpool(code: string): OfflineSnapshotSpool | null {
  return snapshot?.spools.find((s) => s.code === code) ?? null;
}

export function snapshotLocations(): OfflineSnapshot["locations"] {
  return snapshot?.locations ?? [];
}

/** Codes of the non-archived spools in each location, as of the snapshot (for "slot taken"). */
export function snapshotOccupants(exceptSpoolId?: number): Map<number, string[]> {
  const out = new Map<number, string[]>();
  for (const s of snapshot?.spools ?? []) {
    if (s.locationId === null || s.status === "archived" || s.id === exceptSpoolId) continue;
    out.set(s.locationId, [...(out.get(s.locationId) ?? []), s.code]);
  }
  return out;
}

async function send(entry: QueueEntry): Promise<SendOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);
  try {
    const res = await fetch(WRITE_URL, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ key: entry.key, op: entry.op, payload: entry.payload, actor: entry.actor, at: entry.createdAt }),
      signal: controller.signal,
    });
    if (res.status === 401) return { kind: "unauthorized" };
    if (res.status === 400 || res.status === 403 || res.status === 413 || res.status === 415) {
      const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
      const message = typeof body?.error === "string" ? body.error : "SPOOLROOM couldn't read this change.";
      return { kind: "result", result: { status: "rejected", code: "invalid", message } };
    }
    if (!res.ok) return { kind: "retry", error: `SPOOLROOM answered ${res.status}. It tries again soon.` };
    const body = (await res.json()) as OfflineWriteResult;
    if (body?.status !== "applied" && body?.status !== "rejected") return { kind: "retry", error: "Unexpected answer. It tries again soon." };
    return { kind: "result", result: body };
  } catch {
    return { kind: "retry", error: isOnline() ? "Couldn't reach SPOOLROOM. It tries again soon." : "Offline. It syncs when you're back online." };
  } finally {
    clearTimeout(timer);
  }
}

type RunResults = Map<string, OfflineWriteResult>;
let chain: Promise<unknown> = Promise.resolve();

async function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined" ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  if (!locks?.request) return fn();
  return locks.request("spoolroom-offline-replay", fn) as Promise<T>;
}

async function runReplay(opts: { force?: boolean }): Promise<{ results: RunResults; applied: number }> {
  const results: RunResults = new Map();
  if (!isOnline()) return { results, applied: 0 };
  set({ syncing: true });
  try {
    const summary = await withLock(() =>
      replay(store, send, {
        now: Date.now(),
        userKey: snapshot?.userKey ?? null,
        force: opts.force,
        onApplied: (entry, result) => results.set(entry.key, result),
        onRejected: (entry, result) => results.set(entry.key, result),
      }),
    );
    if (summary.stopped === "signin") set({ needsSignIn: true });
    else if (summary.applied > 0) set({ needsSignIn: false });
    if (summary.applied > 0) set({ syncedAt: Date.now() });
    return { results, applied: summary.applied };
  } finally {
    await reloadEntries();
    set({ syncing: false });
  }
}

/** Sends what is waiting (one run at a time; calls queue up behind the running one). */
export function replayNow(opts: { force?: boolean } = {}): Promise<{ results: RunResults; applied: number }> {
  const run = chain.then(() => runReplay(opts));
  chain = run.catch(() => undefined);
  void run.then(({ applied }) => {
    if (applied > 0) {
      for (const l of appliedListeners) l(applied);
      void refreshSnapshot();
      setTimeout(() => {
        if (state.syncedAt !== null && Date.now() - state.syncedAt >= SYNCED_FLASH_MS) set({ syncedAt: null });
      }, SYNCED_FLASH_MS + 50);
    }
  });
  return run;
}

function registerBackgroundSync(): void {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
  void navigator.serviceWorker.ready
    .then((reg) => (reg as ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } }).sync?.register(SYNC_TAG))
    .catch(() => undefined);
}

export type WriteOutcome =
  | { ok: true; queued: false; message: string; warnings?: string[]; data?: Record<string, unknown> }
  | { ok: true; queued: true; key: string; message: string }
  | { ok: false; message: string; fieldErrors?: Record<string, string> };

function newKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * Saves one everyday change: queued first, then sent in order. See the module comment.
 * `label` names it on the "waiting to sync" list ("Weigh-in S-0042").
 */
export async function write<O extends OfflineOpName>(op: O, payload: OfflinePayload<O>, label: string): Promise<WriteOutcome> {
  await startOfflineEngine();
  if (!snapshot && isOnline()) await refreshSnapshot();
  if (!snapshot) {
    return {
      ok: false,
      message: state.needsSignIn
        ? "Your session ended. Sign in again, then try once more."
        : "Couldn't save on this phone yet: open SPOOLROOM once while online so it knows who you are.",
    };
  }
  let entry: QueueEntry;
  try {
    entry = await enqueue(store, {
      key: newKey(),
      op,
      payload,
      actor: snapshot.actor,
      userKey: snapshot.userKey,
      actorName: snapshot.displayName,
      label,
      createdAt: Date.now(),
    });
  } catch {
    return { ok: false, message: "That change couldn't be saved. Check the form and try again." };
  }
  await reloadEntries();
  if (!isOnline()) {
    registerBackgroundSync();
    return { ok: true, queued: true, key: entry.key, message: QUEUED_MESSAGE };
  }
  const { results } = await replayNow();
  const result = results.get(entry.key);
  if (result?.status === "applied") {
    return { ok: true, queued: false, message: result.message, warnings: result.warnings, data: result.data };
  }
  if (result?.status === "rejected") {
    // Refused right away: the form shows why, so nothing waits in the queue.
    await discard(store, entry.key).catch(() => undefined);
    await reloadEntries();
    return { ok: false, message: result.message, fieldErrors: result.fieldErrors };
  }
  registerBackgroundSync();
  return {
    ok: true,
    queued: true,
    key: entry.key,
    message: state.needsSignIn ? "Saved on this phone. Sign in again to sync it." : QUEUED_MESSAGE,
  };
}

/** Retry a refused or waiting change now. */
export async function retryEntry(key: string): Promise<void> {
  await markForRetry(store, key);
  await reloadEntries();
  await replayNow({ force: true });
}

/** Discard a change (the caller has asked the person to confirm). */
export async function discardEntry(key: string): Promise<void> {
  await discard(store, key);
  await reloadEntries();
}

/** True while a change with this key still waits (pending or refused). */
export function isQueued(key: string): boolean {
  return state.entries.some((e) => e.key === key);
}

/**
 * Sign-out on a shared device: deletes the queue, the snapshot and the cached pages. The caller
 * first tries to sync and asks the person before discarding changes that still wait.
 */
export async function clearOfflineData(): Promise<void> {
  snapshot = null;
  store = memoryStore();
  started = null;
  set({ ...SERVER_STATE, ready: true, online: isOnline() });
  await Promise.all([deleteOfflineDatabase(), clearPageCaches().catch(() => undefined)]);
}

/** The sign-in page: forget the cached pages and the snapshot, keep the queue (see SignedOutCleanup). */
export async function clearSignedOutReadData(): Promise<void> {
  snapshot = null;
  set({ snapshotAt: null, userKey: null, displayName: null });
  await clearPageCaches().catch(() => undefined);
  if (await offlineDatabaseExists()) await deleteMeta(SNAPSHOT_KEY).catch(() => undefined);
}

/** A signed-in screen mounted (app start, or back from the sign-in page): fresh snapshot, then sync. */
export async function resumeOfflineEngine(): Promise<void> {
  await startOfflineEngine();
  set({ online: isOnline() });
  if (!isOnline()) return;
  await refreshSnapshot();
  await replayNow({ force: true });
}

export function setOnline(online: boolean): void {
  set({ online });
}
