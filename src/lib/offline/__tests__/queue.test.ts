// The offline write queue's client logic (Phase 7): order, FIFO per subject, backoff, 401, discard.
import { describe, expect, it } from "vitest";
import type { OfflineWriteResult } from "../ops";
import {
  BACKOFF_MAX_MS,
  backoffMs,
  discard,
  enqueue,
  markForRetry,
  memoryStore,
  QueueValidationError,
  replay,
  type EnqueueInput,
  type QueueEntry,
  type SendOutcome,
} from "../queue";
import { syncStatusText } from "../status-text";

const NOW = 1_800_000_000_000;
let n = 0;
function input(op: EnqueueInput["op"], payload: unknown, over: Partial<EnqueueInput> = {}): EnqueueInput {
  n++;
  return {
    key: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    op,
    payload,
    actor: { kind: "owner" },
    userKey: "owner",
    actorName: "Robin",
    label: `${op} #${n}`,
    createdAt: NOW + n,
    ...over,
  };
}
const status = (spoolId: number, to: "open" | "empty" = "empty") => input("spool.status", { spoolId, to });
const dried = (spoolId: number) => input("spool.dried", { spoolId });

const applied: OfflineWriteResult = { status: "applied", message: "ok" };
const refused: OfflineWriteResult = { status: "rejected", code: "refused", message: "No." };

/** A sender that answers from a script per key and records the order it was called in. */
function scripted(answers: Record<string, SendOutcome> = {}) {
  const sent: string[] = [];
  const send = async (e: QueueEntry): Promise<SendOutcome> => {
    sent.push(e.label);
    return answers[e.label] ?? { kind: "result", result: applied };
  };
  return { sent, send };
}

describe("enqueue", () => {
  it("validates with the server's schemas and refuses anything that can't be queued", async () => {
    const store = memoryStore();
    await expect(enqueue(store, input("settings.update" as never, {}))).rejects.toBeInstanceOf(QueueValidationError);
    await expect(enqueue(store, input("spool.dried", { spoolId: -1 }))).rejects.toBeInstanceOf(QueueValidationError);
    expect(await store.all()).toEqual([]);
    const e = await enqueue(store, input("spools.move", { spoolIds: [1, 2], locationId: null }));
    expect(e).toMatchObject({ state: "pending", attempts: 0, subjects: ["spool:1", "spool:2"], seq: 1 });
  });

  it("numbers entries in the order they were made", async () => {
    const store = memoryStore();
    const a = await enqueue(store, dried(1));
    const b = await enqueue(store, dried(2));
    expect([a.seq, b.seq]).toEqual([1, 2]);
  });
});

describe("replay", () => {
  it("sends everything oldest first and removes what was applied", async () => {
    const store = memoryStore();
    for (const i of [dried(1), status(2), dried(3)]) await enqueue(store, i);
    const { sent, send } = scripted();
    const r = await replay(store, send, { now: NOW, userKey: "owner" });
    expect(r).toEqual({ applied: 3, rejected: 0, stopped: null, remaining: 0 });
    expect(sent).toEqual(["spool.dried #" + (n - 2), "spool.status #" + (n - 1), "spool.dried #" + n]);
    expect(await store.all()).toEqual([]);
  });

  it("a refused change holds back later changes to the same spool only, and keeps its reason", async () => {
    const store = memoryStore();
    const a = await enqueue(store, status(1));
    const b = await enqueue(store, dried(1));
    const c = await enqueue(store, dried(2));
    const { sent, send } = scripted({ [a.label]: { kind: "result", result: refused } });
    const r = await replay(store, send, { now: NOW, userKey: "owner" });
    expect(sent).toEqual([a.label, c.label]);
    expect(r).toMatchObject({ applied: 1, rejected: 1, remaining: 2 });
    const left = await store.all();
    expect(left.find((e) => e.key === a.key)).toMatchObject({ state: "failed", lastError: "No.", rejectCode: "refused" });
    expect(left.find((e) => e.key === b.key)).toMatchObject({ state: "pending" });
    // Discarding the refused one lets the next change to that spool go.
    await discard(store, a.key);
    const again = scripted();
    await replay(store, again.send, { now: NOW, userKey: "owner" });
    expect(again.sent).toEqual([b.label]);
    expect(await store.all()).toEqual([]);
  });

  it("a network failure stops the run and backs off; nothing is lost", async () => {
    const store = memoryStore();
    const a = await enqueue(store, dried(1));
    const b = await enqueue(store, dried(2));
    const { sent, send } = scripted({ [a.label]: { kind: "retry", error: "Offline" } });
    const r = await replay(store, send, { now: NOW, userKey: "owner" });
    expect(r).toMatchObject({ applied: 0, stopped: "offline", remaining: 2 });
    expect(sent).toEqual([a.label]);
    const stored = (await store.all()).find((e) => e.key === a.key)!;
    expect(stored).toMatchObject({ state: "pending", attempts: 1, nextAttemptAt: NOW + backoffMs(1), lastError: "Offline" });
    // Before the backoff ends only other subjects go; then everything does.
    const early = scripted();
    await replay(store, early.send, { now: NOW + 1000, userKey: "owner" });
    expect(early.sent).toEqual([b.label]);
    const later = scripted();
    await replay(store, later.send, { now: NOW + backoffMs(1), userKey: "owner" });
    expect(later.sent).toEqual([a.label]);
  });

  it("a forced run (Retry, back online) ignores the backoff", async () => {
    const store = memoryStore();
    const a = await enqueue(store, dried(1));
    await store.put({ ...(await store.all())[0], attempts: 5, nextAttemptAt: NOW + 60_000 });
    const { sent, send } = scripted();
    await replay(store, send, { now: NOW, userKey: "owner", force: true });
    expect(sent).toEqual([a.label]);
  });

  it("backs off 5 s, 10 s, 20 s ... up to 5 min", () => {
    expect([0, 1, 2, 3, 4].map(backoffMs)).toEqual([0, 5_000, 10_000, 20_000, 40_000]);
    expect(backoffMs(20)).toBe(BACKOFF_MAX_MS);
    expect(backoffMs(1000)).toBe(BACKOFF_MAX_MS);
  });

  it("a 401 stops the run and keeps every change, untouched, for after sign-in", async () => {
    const store = memoryStore();
    const a = await enqueue(store, dried(1));
    await enqueue(store, dried(2));
    const before = await store.all();
    const { sent, send } = scripted({ [a.label]: { kind: "unauthorized" } });
    const r = await replay(store, send, { now: NOW, userKey: "owner" });
    expect(r).toMatchObject({ stopped: "signin", applied: 0, remaining: 2 });
    expect(sent).toEqual([a.label]);
    expect(await store.all()).toEqual(before);
    // Signed in again: everything syncs.
    const after = scripted();
    expect(await replay(store, after.send, { now: NOW, userKey: "owner" })).toMatchObject({ applied: 2, remaining: 0 });
  });

  it("sends only the signed-in person's changes; another person's wait for them", async () => {
    const store = memoryStore();
    const mine = await enqueue(store, dried(1));
    const alex = await enqueue(store, dried(2));
    await store.put({ ...(await store.all()).find((e) => e.key === alex.key)!, userKey: "member:7", actor: { kind: "member", memberId: 7 } });
    const { sent, send } = scripted();
    await replay(store, send, { now: NOW, userKey: "owner" });
    expect(sent).toEqual([mine.label]);
    expect((await store.all()).map((e) => e.key)).toEqual([alex.key]);
    // Nobody known (no snapshot yet): nothing is sent.
    const none = scripted();
    await replay(store, none.send, { now: NOW, userKey: null });
    expect(none.sent).toEqual([]);
  });

  it("a bulk move waits behind a refused change to any of its spools", async () => {
    const store = memoryStore();
    const a = await enqueue(store, status(2));
    const b = await enqueue(store, input("spools.move", { spoolIds: [1, 2], locationId: 4 }));
    const c = await enqueue(store, dried(3));
    const { sent, send } = scripted({ [a.label]: { kind: "result", result: refused } });
    await replay(store, send, { now: NOW, userKey: "owner" });
    expect(sent).toEqual([a.label, c.label]);
    expect((await store.all()).map((e) => e.key).sort()).toEqual([a.key, b.key].sort());
  });

  it("Retry puts a refused change back in line", async () => {
    const store = memoryStore();
    const a = await enqueue(store, dried(1));
    await replay(store, scripted({ [a.label]: { kind: "result", result: refused } }).send, { now: NOW, userKey: "owner" });
    await markForRetry(store, a.key);
    expect((await store.all())[0]).toMatchObject({ state: "pending", nextAttemptAt: 0, lastError: null, rejectCode: null });
    const { sent, send } = scripted();
    await replay(store, send, { now: NOW, userKey: "owner" });
    expect(sent).toEqual([a.label]);
    expect(await store.all()).toEqual([]);
  });

  it("the same change sent twice (two tabs, a lost answer) is harmless: the server answers duplicate", async () => {
    const store = memoryStore();
    const a = await enqueue(store, dried(1));
    const dup: SendOutcome = { kind: "result", result: { status: "applied", message: "ok", duplicate: true } };
    const r = await replay(store, scripted({ [a.label]: dup }).send, { now: NOW, userKey: "owner" });
    expect(r).toMatchObject({ applied: 1, remaining: 0 });
  });
});

describe("status line", () => {
  const entry = (state: "pending" | "failed") => ({ state }) as QueueEntry;
  const base = { ready: true, online: true, entries: [] as QueueEntry[], syncing: false, needsSignIn: false, snapshotAt: null, syncedAt: null };

  it("says nothing when all is synced, and what waits otherwise", () => {
    expect(syncStatusText(base, NOW)).toBeNull();
    expect(syncStatusText({ ...base, entries: [entry("pending"), entry("pending"), entry("pending")] }, NOW)).toBe("3 changes waiting to sync");
    expect(syncStatusText({ ...base, entries: [entry("pending"), entry("failed")] }, NOW)).toBe("1 change waiting to sync · 1 change couldn't sync");
    expect(syncStatusText({ ...base, entries: [entry("pending")], syncing: true }, NOW)).toBe("Syncing…");
    expect(syncStatusText({ ...base, syncedAt: NOW }, NOW)).toBe("Synced");
    expect(syncStatusText({ ...base, entries: [entry("pending")], needsSignIn: true }, NOW)).toBe("Sign in again to sync 1 change");
  });

  it("offline: when it last synced, and what waits", () => {
    const text = syncStatusText({ ...base, online: false, snapshotAt: NOW - 60_000, entries: [entry("pending"), entry("pending")] }, NOW);
    expect(text).toMatch(/^Offline · last synced .+ · 2 changes waiting to sync$/);
    expect(syncStatusText({ ...base, online: false }, NOW)).toBe("Offline");
  });
});
