"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { RefreshThrottle } from "./printer-sync-logic";

type LiveMode = "connecting" | "live" | "polling" | "paused";

const POLL_MS = 5_000;
const MIN_REFRESH_MS = 2_500;
/** After the stream gives up (server closed it for good, or a proxy refused it), try it again this often. */
const STREAM_RETRY_MS = 60_000;

/**
 * Keeps a printer screen current: listens to /api/printer-sync/events (Server-Sent Events) and
 * re-renders the page with router.refresh() when the printer picture changes (throttled). When the
 * stream isn't available it falls back to a refresh every 5 s while the page is visible. Nothing runs
 * while the tab is hidden; coming back refreshes once. Every stream (re)open after the first also
 * refreshes once, since changes in the gap (the server ends each stream after a few minutes) were
 * not delivered.
 *
 * Shows a small status line ("Live", "Updating every 5 s") so the live test can be judged.
 */
export function LiveRefresh({ scope = "ui", className }: { scope?: "ui" | "log"; className?: string }) {
  const router = useRouter();
  const [mode, setMode] = useState<LiveMode>("connecting");

  useEffect(() => {
    let source: EventSource | null = null;
    let poll: ReturnType<typeof setInterval> | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let missed = false;
    let disposed = false;
    /** The first "ready" follows the page's own render; later ones follow a gap. */
    let readyOnce = false;

    const throttle = new RefreshThrottle(MIN_REFRESH_MS, () => router.refresh(), {
      now: () => Date.now(),
      set: (fn, ms) => setTimeout(fn, ms),
      clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    });

    const visible = () => document.visibilityState === "visible";
    const changed = () => {
      if (!visible()) {
        missed = true;
        return;
      }
      throttle.poke();
    };

    const stopPolling = () => {
      if (poll !== null) clearInterval(poll);
      poll = null;
    };
    const startPolling = () => {
      if (poll !== null || disposed) return;
      setMode("polling");
      poll = setInterval(() => {
        if (visible()) throttle.poke();
      }, POLL_MS);
    };
    const closeStream = () => {
      source?.close();
      source = null;
    };
    const openStream = () => {
      if (disposed || source || !visible()) return;
      if (typeof EventSource === "undefined") {
        startPolling();
        return;
      }
      const es = new EventSource(`/api/printer-sync/events?scope=${scope}`);
      source = es;
      es.addEventListener("ready", () => {
        stopPolling();
        setMode("live");
        if (readyOnce) throttle.poke();
        readyOnce = true;
      });
      es.addEventListener("change", changed);
      es.onerror = () => {
        if (es.readyState === EventSource.CLOSED) {
          // Refused (signed out, proxy error): poll instead and try the stream again later.
          if (source === es) source = null;
          startPolling();
          if (retry === null) {
            retry = setTimeout(() => {
              retry = null;
              openStream();
            }, STREAM_RETRY_MS);
          }
        } else {
          // Reconnecting by itself (the server ends each stream after a few minutes): poll meanwhile.
          startPolling();
        }
      };
    };

    const onVisibility = () => {
      if (visible()) {
        if (missed) {
          missed = false;
          throttle.poke();
        }
        openStream();
        if (!source) startPolling();
      } else {
        // Hidden tab: no stream, no polling. Whatever happens meanwhile is fetched on return.
        missed = true;
        closeStream();
        stopPolling();
        throttle.cancel();
        setMode("paused");
      }
    };

    openStream();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", onVisibility);
      closeStream();
      stopPolling();
      throttle.cancel();
      if (retry !== null) clearTimeout(retry);
    };
  }, [router, scope]);

  const label = mode === "live" ? "Live" : mode === "polling" ? "Updating every 5 s" : mode === "paused" ? "Paused" : "Connecting…";
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs text-fg-muted", className)} data-live-mode={mode}>
      <span
        aria-hidden="true"
        className={cn("size-2 rounded-full", mode === "live" ? "bg-success" : mode === "polling" ? "bg-warning" : "bg-fg-muted")}
      />
      {label}
    </span>
  );
}
