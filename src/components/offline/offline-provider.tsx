"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  getServerState,
  getState,
  onReplayApplied,
  REPLAY_MESSAGE,
  replayNow,
  refreshSnapshot,
  resumeOfflineEngine,
  setOnline,
  subscribe,
  write,
  type OfflineState,
  type WriteOutcome,
} from "@/lib/offline/engine";
import type { OfflineOpName, OfflinePayload } from "@/lib/offline/ops";

/** How often to look for waiting changes while the app is open (backoff still applies). */
const POLL_MS = 15_000;

/**
 * Starts the offline write engine for this tab (src/lib/offline/engine.ts) and replays the queue
 * when the connection comes back, the app comes to the front, every 15 s while something waits,
 * and when the service worker's Background Sync fires. Mounted once in the shell; renders nothing.
 */
export function OfflineEngineHost() {
  const router = useRouter();

  useEffect(() => {
    void resumeOfflineEngine();
    const online = () => {
      setOnline(true);
      void refreshSnapshot().then(() => replayNow({ force: true }));
    };
    const offline = () => setOnline(false);
    const wake = () => {
      if (document.visibilityState !== "visible") return;
      setOnline(navigator.onLine !== false);
      if (getState().entries.length > 0) void replayNow();
    };
    const onMessage = (event: MessageEvent) => {
      if ((event.data as { type?: unknown } | null)?.type === REPLAY_MESSAGE) void replayNow({ force: true });
    };
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    navigator.serviceWorker?.addEventListener("message", onMessage);
    const timer = window.setInterval(() => {
      if (getState().entries.some((e) => e.state === "pending") && navigator.onLine !== false) void replayNow();
    }, POLL_MS);
    // Changes synced in the background: show the new figures on the page that is open.
    const off = onReplayApplied(() => router.refresh());
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
      navigator.serviceWorker?.removeEventListener("message", onMessage);
      window.clearInterval(timer);
      off();
    };
  }, [router]);

  return null;
}

/** The engine's state: queue, online, syncing, sign-in needed, last synced. */
export function useOfflineState(): OfflineState {
  return useSyncExternalStore(subscribe, getState, getServerState);
}

/**
 * The write function for everyday changes (weigh-in, move, status, ...). Online it returns the
 * server's answer; offline (or without an answer) the change is queued and `queued` is true.
 */
export function useOfflineWrite(): <O extends OfflineOpName>(op: O, payload: OfflinePayload<O>, label: string) => Promise<WriteOutcome> {
  return useCallback(<O extends OfflineOpName>(op: O, payload: OfflinePayload<O>, label: string) => write(op, payload, label), []);
}

/** The current time, refreshed every minute (for "last synced 10:02" and "today or not"). */
export function useMinuteClock(): number {
  // 0 until mounted: the shell is prerendered, and Date.now() can't run during a prerender.
  const [now, setNow] = useState(0);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 60_000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, []);
  return now;
}
