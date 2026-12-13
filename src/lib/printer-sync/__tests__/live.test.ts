// The printer sync SSE stream (live.ts): what wakes a page, throttling, heartbeats, the maximum age
// and cleanup (no listener left behind). No network, no worker: a fake change bus and fake timers.
import { describe, expect, it } from "vitest";
import { createLiveStream, shouldForward } from "../live";
import type { PrinterSyncChange } from "../status";

describe("shouldForward", () => {
  it("wakes the UI on status, log and full frames but not on every delta; the sync log wakes on all", () => {
    const delta: PrinterSyncChange = { type: "report", serial: "X", kind: "delta", at: 1 };
    const full: PrinterSyncChange = { type: "report", serial: "X", kind: "full", at: 1 };
    expect(shouldForward(delta, "ui")).toBe(false);
    expect(shouldForward(delta, "log")).toBe(true);
    expect(shouldForward(full, "ui")).toBe(true);
    expect(shouldForward({ type: "status", phase: "connected" }, "ui")).toBe(true);
    expect(shouldForward({ type: "log", serial: null, kind: "domain", at: 1 }, "ui")).toBe(true);
  });
});

function harness(scope: "ui" | "log" = "ui") {
  let now = 0;
  const listeners = new Set<(c: PrinterSyncChange) => void>();
  const timers: { fn: () => void; at: number; every: number | null; cleared: boolean }[] = [];
  const abort = new AbortController();
  const stream = createLiveStream({
    scope,
    signal: abort.signal,
    heartbeatMs: 20_000,
    maxAgeMs: 240_000,
    throttleMs: 2_000,
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    now: () => now,
    setTimer: (fn, ms) => {
      const t = { fn, at: now + ms, every: null, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimer: (t) => {
      (t as { cleared: boolean }).cleared = true;
    },
    setRepeat: (fn, ms) => {
      const t = { fn, at: now + ms, every: ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearRepeat: (t) => {
      (t as { cleared: boolean }).cleared = true;
    },
  });
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let done = false;
  // One read stays pending across pumps, so a chunk is never lost to an abandoned read.
  let pendingRead: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
  const pump = async () => {
    // Drain whatever was enqueued synchronously.
    for (;;) {
      if (done) return;
      pendingRead ??= reader.read();
      const r = await Promise.race([pendingRead, new Promise<null>((res) => setTimeout(() => res(null), 0))]);
      if (r === null) return;
      pendingRead = null;
      if (r.done) {
        done = true;
        return;
      }
      text += decoder.decode(r.value);
    }
  };
  const advance = async (ms: number) => {
    const until = now + ms;
    for (;;) {
      const next = timers.filter((t) => !t.cleared && t.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      now = next.at;
      if (next.every) next.at += next.every;
      else next.cleared = true;
      next.fn();
    }
    now = until;
    await pump();
  };
  const emit = (c: PrinterSyncChange) => listeners.forEach((l) => l(c));
  return { emit, advance, pump, abort, listeners, text: () => text, done: () => done };
}

const changes = (s: string) => s.split("event: change").length - 1;

describe("createLiveStream", () => {
  it("starts with retry + ready, forwards a change at once and throttles a burst into one trailing event", async () => {
    const h = harness();
    await h.pump();
    expect(h.text()).toMatch(/^retry: \d+\n\nevent: ready\n/);
    h.emit({ type: "log", serial: "X", kind: "tray_change", at: 1 });
    await h.pump();
    expect(changes(h.text())).toBe(1);
    for (let i = 0; i < 10; i++) h.emit({ type: "log", serial: "X", kind: "domain", at: 2 });
    await h.pump();
    expect(changes(h.text())).toBe(1);
    await h.advance(2_000);
    expect(changes(h.text())).toBe(2);
    // Deltas don't wake the UI scope.
    await h.advance(10_000);
    h.emit({ type: "report", serial: "X", kind: "delta", at: 3 });
    await h.pump();
    expect(changes(h.text())).toBe(2);
    // No payload beyond a sequence number.
    expect(h.text()).not.toMatch(/tray_change|domain|X/);
  });

  it("sends heartbeats and ends after the maximum age, unsubscribing", async () => {
    const h = harness("log");
    await h.pump();
    expect(h.listeners.size).toBe(1);
    await h.advance(60_000);
    expect(h.text().split(": ping").length - 1).toBe(3);
    await h.advance(200_000);
    expect(h.done()).toBe(true);
    expect(h.listeners.size).toBe(0);
  });

  it("cleans up when the client goes away", async () => {
    const h = harness();
    await h.pump();
    h.abort.abort();
    await h.pump();
    expect(h.done()).toBe(true);
    expect(h.listeners.size).toBe(0);
    h.emit({ type: "status", phase: "connected" });
    await h.advance(30_000);
    expect(changes(h.text())).toBe(0);
  });
});
