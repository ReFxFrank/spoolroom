/**
 * Words for the offline status bar and the waiting list (Phase 7). Pure (client-safe, unit tested).
 */
import type { OfflineState } from "./engine";

/** "10:02" today, "Dec 11, 10:02" otherwise (the phone's own time zone). */
export function whenText(ms: number, now: number): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const sameDay = new Date(now).toDateString() === d.toDateString();
  return sameDay ? time : `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${time}`;
}

function changes(n: number): string {
  return n === 1 ? "1 change" : `${n} changes`;
}

/** Only passing by ("Syncing…", "Synced"): shown over the page, so it never pushes it down. */
export function isPassing(text: string): boolean {
  return text === "Syncing…" || text === "Synced";
}

/** The status line, or null when there is nothing to say (online, nothing waiting). */
export function syncStatusText(
  s: Pick<OfflineState, "ready" | "online" | "entries" | "syncing" | "needsSignIn" | "snapshotAt" | "syncedAt">,
  now: number,
): string | null {
  if (!s.ready) return null;
  const failed = s.entries.filter((e) => e.state === "failed").length;
  const waiting = s.entries.length - failed;
  const parts: string[] = [];
  if (!s.online) {
    parts.push(s.snapshotAt ? `Offline · last synced ${whenText(s.snapshotAt, now)}` : "Offline");
    if (waiting > 0) parts.push(`${changes(waiting)} waiting to sync`);
    if (failed > 0) parts.push(`${changes(failed)} couldn't sync`);
    return parts.join(" · ");
  }
  if (s.needsSignIn && s.entries.length > 0) return `Sign in again to sync ${changes(s.entries.length)}`;
  if (s.syncing && waiting > 0) return "Syncing…";
  if (waiting > 0) parts.push(`${changes(waiting)} waiting to sync`);
  if (failed > 0) parts.push(`${changes(failed)} couldn't sync`);
  if (parts.length > 0) return parts.join(" · ");
  if (s.syncedAt !== null) return "Synced";
  return null;
}
