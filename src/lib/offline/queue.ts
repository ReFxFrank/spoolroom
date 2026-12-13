/**
 * The offline write queue's logic (Phase 7). Pure and storage-agnostic: the browser engine
 * (engine.ts) runs it over IndexedDB, the unit tests over an in-memory store.
 *
 * - Every change is stored before it is sent, with its idempotency key, op + payload (checked with
 *   the same zod schemas the server uses), the person who made it, when, and a short label.
 * - Replay goes oldest first. Changes about the same subject (a spool, a job, a list item) apply in
 *   the order they were made: a refused one holds the later ones back until it is retried or
 *   discarded, and a change waiting for its backoff holds back the later ones on its subject too.
 *   Different subjects don't wait for each other.
 * - A network failure (or a 5xx, or a timeout: the answer may have been lost, and the key makes
 *   the replay safe) stops the run and backs off: 5 s, 10 s, 20 s ... up to 5 min.
 * - A 401 (the session expired while offline) stops the run and keeps everything: the app asks to
 *   sign in, then replays.
 * - Nothing is ever dropped by the queue itself: only an applied change (or the person's Discard)
 *   removes an entry. A refused change stays, with the server's reason, for Retry or Discard.
 * - Changes made by someone other than the person signed in now wait for them (the server would
 *   refuse them anyway).
 */
import {
  parseOfflineOp,
  subjectsOf,
  type OfflineActor,
  type OfflineOpName,
  type OfflineRejectCode,
  type OfflineWriteResult,
} from "./ops";

export interface QueueEntry {
  key: string;
  op: OfflineOpName;
  payload: unknown;
  actor: OfflineActor;
  /** userKeyOf(actor): "owner" or "member:<id>". */
  userKey: string;
  /** Who made it, for "waiting for Alex to sign in". */
  actorName: string;
  /** "Weigh-in S-0042: 812 g on the scale". */
  label: string;
  subjects: string[];
  /** When the change was made (epoch ms, the phone's clock). */
  createdAt: number;
  /** Monotonic order (two changes can share a millisecond). */
  seq: number;
  attempts: number;
  /** Not before this (backoff after a network failure). */
  nextAttemptAt: number;
  state: "pending" | "failed";
  lastError: string | null;
  rejectCode: OfflineRejectCode | null;
}

export interface QueueStore {
  all(): Promise<QueueEntry[]>;
  put(entry: QueueEntry): Promise<void>;
  delete(key: string): Promise<void>;
}

/** What sending one change produced. */
export type SendOutcome =
  | { kind: "result"; result: OfflineWriteResult }
  | { kind: "unauthorized" }
  /** No connection, a timeout or a server error: try again later (the key makes it safe). */
  | { kind: "retry"; error: string };

export type Sender = (entry: QueueEntry) => Promise<SendOutcome>;

export const BACKOFF_BASE_MS = 5_000;
export const BACKOFF_MAX_MS = 5 * 60_000;

/** Delay before the next try after `attempts` failed tries (1 -> 5 s, 2 -> 10 s, ... max 5 min). */
export function backoffMs(attempts: number): number {
  if (attempts <= 0) return 0;
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(attempts - 1, 16));
}

export function sortEntries(entries: readonly QueueEntry[]): QueueEntry[] {
  return [...entries].sort((a, b) => a.seq - b.seq || a.createdAt - b.createdAt);
}

export interface EnqueueInput {
  key: string;
  op: OfflineOpName;
  payload: unknown;
  actor: OfflineActor;
  userKey: string;
  actorName: string;
  label: string;
  createdAt: number;
}

export class QueueValidationError extends Error {}

/** Stores a change (validated with the server's schema). Throws QueueValidationError for a bad one. */
export async function enqueue(store: QueueStore, input: EnqueueInput): Promise<QueueEntry> {
  const parsed = parseOfflineOp(input.op, input.payload);
  if (!parsed) throw new QueueValidationError(`Not a change that can be saved offline: ${input.op}`);
  const existing = await store.all();
  const seq = existing.reduce((max, e) => Math.max(max, e.seq), 0) + 1;
  const entry: QueueEntry = {
    key: input.key,
    op: parsed.op,
    payload: parsed.payload,
    actor: input.actor,
    userKey: input.userKey,
    actorName: input.actorName,
    label: input.label.slice(0, 200),
    subjects: subjectsOf(parsed),
    createdAt: input.createdAt,
    seq,
    attempts: 0,
    nextAttemptAt: 0,
    state: "pending",
    lastError: null,
    rejectCode: null,
  };
  await store.put(entry);
  return entry;
}

export interface ReplayOptions {
  now: number;
  /** Only this person's changes are sent; the rest wait for them. */
  userKey: string | null;
  /** Ignore backoff (a Retry tap, the connection just came back). */
  force?: boolean;
  onApplied?: (entry: QueueEntry, result: Extract<OfflineWriteResult, { status: "applied" }>) => void;
  onRejected?: (entry: QueueEntry, result: Extract<OfflineWriteResult, { status: "rejected" }>) => void;
}

export interface ReplaySummary {
  applied: number;
  rejected: number;
  /** Why the run stopped early, if it did. */
  stopped: null | "signin" | "offline";
  /** Entries still in the queue (pending or failed). */
  remaining: number;
}

/** Sends every change that may go now, in order. See the module comment for the rules. */
export async function replay(store: QueueStore, send: Sender, opts: ReplayOptions): Promise<ReplaySummary> {
  const entries = sortEntries(await store.all());
  const blocked = new Set<string>();
  const summary: ReplaySummary = { applied: 0, rejected: 0, stopped: null, remaining: entries.length };
  const block = (e: QueueEntry) => e.subjects.forEach((s) => blocked.add(s));

  for (const entry of entries) {
    if (entry.state === "failed" || entry.userKey !== opts.userKey || opts.userKey === null) {
      block(entry);
      continue;
    }
    if (entry.subjects.some((s) => blocked.has(s))) continue;
    if (!opts.force && entry.nextAttemptAt > opts.now) {
      block(entry);
      continue;
    }
    const outcome = await send(entry);
    if (outcome.kind === "unauthorized") {
      summary.stopped = "signin";
      break;
    }
    if (outcome.kind === "retry") {
      const attempts = entry.attempts + 1;
      await store.put({ ...entry, attempts, nextAttemptAt: opts.now + backoffMs(attempts), lastError: outcome.error });
      summary.stopped = "offline";
      break;
    }
    const result = outcome.result;
    if (result.status === "applied") {
      await store.delete(entry.key);
      summary.applied++;
      summary.remaining--;
      opts.onApplied?.(entry, result);
    } else {
      await store.put({ ...entry, state: "failed", attempts: entry.attempts + 1, lastError: result.message, rejectCode: result.code });
      block(entry);
      summary.rejected++;
      opts.onRejected?.(entry, result);
    }
  }
  return summary;
}

/** Retry: a refused or backed-off change goes back to pending, to be sent on the next run. */
export async function markForRetry(store: QueueStore, key: string): Promise<void> {
  const entry = (await store.all()).find((e) => e.key === key);
  if (!entry) return;
  await store.put({ ...entry, state: "pending", nextAttemptAt: 0, lastError: entry.state === "failed" ? null : entry.lastError, rejectCode: null });
}

/** Discard (after the person confirmed): the change is removed and never sent. */
export async function discard(store: QueueStore, key: string): Promise<void> {
  await store.delete(key);
}

/** An in-memory store (tests, and browsers where IndexedDB is unavailable). */
export function memoryStore(initial: QueueEntry[] = []): QueueStore & { entries: Map<string, QueueEntry> } {
  const entries = new Map(initial.map((e) => [e.key, e]));
  return {
    entries,
    async all() {
      return [...entries.values()].map((e) => ({ ...e }));
    },
    async put(entry) {
      entries.set(entry.key, { ...entry });
    },
    async delete(key) {
      entries.delete(key);
    },
  };
}
