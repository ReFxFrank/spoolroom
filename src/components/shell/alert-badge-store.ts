// The in-app alert badge's shared store (browser only; plain module so screens can import
// requestBadgeRefresh without a "use client" boundary). Components: ./alert-badge.tsx.
//
// The count comes from GET /api/alerts/badge: on load, on every navigation (BadgeRefresher), when
// the app comes back to the foreground, once a minute, and when a screen calls requestBadgeRefresh().
// One shared store, so the tab bar and the sidebar make one request. The installed app's icon badge
// follows it where the browser supports navigator.setAppBadge.

export type BadgeState = { alerts: number; toBuy: number };

let state: BadgeState = { alerts: 0, toBuy: 0 };
const listeners = new Set<() => void>();
let inflight: Promise<void> | null = null;
let queued = false;
let started = false;

function emit(next: BadgeState) {
  if (next.alerts === state.alerts && next.toBuy === state.toBuy) return;
  state = next;
  for (const l of listeners) l();
  const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  try {
    if (next.alerts > 0) void nav.setAppBadge?.(next.alerts).catch(() => {});
    else void nav.clearAppBadge?.().catch(() => {});
  } catch {
    // not supported
  }
}

async function load(): Promise<void> {
  try {
    const res = await fetch("/api/alerts/badge", { cache: "no-store", credentials: "same-origin" });
    if (!res.ok) return;
    const body = (await res.json()) as Partial<BadgeState>;
    emit({ alerts: Math.max(0, Number(body.alerts) || 0), toBuy: Math.max(0, Number(body.toBuy) || 0) });
  } catch {
    // offline: keep the last count
  }
}

/** Fetches the count again (coalesced: at most one request in flight plus one queued). */
export function requestBadgeRefresh(): void {
  if (typeof window === "undefined") return;
  if (inflight) {
    queued = true;
    return;
  }
  inflight = load().finally(() => {
    inflight = null;
    if (queued) {
      queued = false;
      requestBadgeRefresh();
    }
  });
}

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  window.addEventListener("focus", requestBadgeRefresh);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") requestBadgeRefresh();
  });
  window.setInterval(() => {
    if (document.visibilityState === "visible") requestBadgeRefresh();
  }, 60_000);
  requestBadgeRefresh();
}

export function subscribeBadge(listener: () => void): () => void {
  listeners.add(listener);
  start();
  return () => listeners.delete(listener);
}

export const getBadgeSnapshot = (): BadgeState => state;
const SERVER: BadgeState = { alerts: 0, toBuy: 0 };
export const getServerBadgeSnapshot = (): BadgeState => SERVER;
