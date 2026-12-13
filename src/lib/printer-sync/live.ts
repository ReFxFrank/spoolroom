/**
 * Live updates for the printer screens (server-only): a Server-Sent Events stream fed by the sync
 * change bus (status.ts subscribePrinterSync). The browser only learns "something changed" and
 * re-renders the page (router.refresh), so the stream carries no printer data, tokens or ids.
 *
 * - Changes are throttled (one event per `throttleMs`, trailing), since a printing printer sends a
 *   report every second or two.
 * - Scope "ui" (Printers screen, Home) skips raw report deltas and wakes on status, log and domain
 *   changes plus full frames; scope "log" (Settings > Printers sync log) also wakes on every report
 *   so the message counts move.
 * - A comment heartbeat every `heartbeatMs` keeps proxies from closing the idle connection, and the
 *   stream ends after `maxAgeMs`; EventSource reconnects by itself (after `retry` ms), which also
 *   re-checks the session.
 */
import "server-only";
import { subscribePrinterSync, type PrinterSyncChange } from "./status";

export type LiveScope = "ui" | "log";

export const LIVE_HEARTBEAT_MS = 20_000;
export const LIVE_MAX_AGE_MS = 4 * 60_000;
export const LIVE_THROTTLE_MS = 2_000;
export const LIVE_RETRY_MS = 3_000;

/** Which changes wake a page in this scope. */
export function shouldForward(change: PrinterSyncChange, scope: LiveScope): boolean {
  if (change.type === "report") return scope === "log" || change.kind === "full" || change.kind === "event";
  return true;
}

export interface LiveStreamOptions {
  scope: LiveScope;
  signal?: AbortSignal;
  heartbeatMs?: number;
  maxAgeMs?: number;
  throttleMs?: number;
  retryMs?: number;
  subscribe?: (listener: (change: PrinterSyncChange) => void) => () => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
  setRepeat?: (fn: () => void, ms: number) => unknown;
  clearRepeat?: (t: unknown) => void;
}

/** text/event-stream body: "retry", a "ready" event, then "change" events and ": ping" heartbeats. */
export function createLiveStream(opts: LiveStreamOptions): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const now = opts.now ?? Date.now;
  const setTimer = opts.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
  const setRepeat = opts.setRepeat ?? ((fn: () => void, ms: number) => setInterval(fn, ms));
  const clearRepeat = opts.clearRepeat ?? ((t: unknown) => clearInterval(t as ReturnType<typeof setInterval>));
  const throttleMs = opts.throttleMs ?? LIVE_THROTTLE_MS;

  let closed = false;
  let unsubscribe: (() => void) | null = null;
  let heartbeat: unknown = null;
  let maxAge: unknown = null;
  let pending: unknown = null;
  let lastSent = -Infinity;
  let seq = 0;
  let cleanup: () => void = () => {};

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const write = (text: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(text));
        } catch {
          cleanup();
        }
      };
      const send = () => {
        pending = null;
        lastSent = now();
        seq += 1;
        write(`event: change\nid: ${seq}\ndata: ${seq}\n\n`);
      };
      cleanup = () => {
        if (closed) return;
        closed = true;
        unsubscribe?.();
        if (heartbeat !== null) clearRepeat(heartbeat);
        if (maxAge !== null) clearTimer(maxAge);
        if (pending !== null) clearTimer(pending);
        try {
          controller.close();
        } catch {
          // already closed by the client
        }
      };

      write(`retry: ${opts.retryMs ?? LIVE_RETRY_MS}\n\nevent: ready\ndata: 0\n\n`);
      unsubscribe = (opts.subscribe ?? subscribePrinterSync)((change) => {
        if (closed || !shouldForward(change, opts.scope) || pending !== null) return;
        const wait = lastSent + throttleMs - now();
        if (wait <= 0) send();
        else pending = setTimer(send, wait);
      });
      heartbeat = setRepeat(() => write(": ping\n\n"), opts.heartbeatMs ?? LIVE_HEARTBEAT_MS);
      maxAge = setTimer(cleanup, opts.maxAgeMs ?? LIVE_MAX_AGE_MS);
      if (opts.signal) {
        if (opts.signal.aborted) cleanup();
        else opts.signal.addEventListener("abort", cleanup, { once: true });
      }
    },
    cancel() {
      cleanup();
    },
  });
}
