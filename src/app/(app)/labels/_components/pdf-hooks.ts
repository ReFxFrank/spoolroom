"use client";

/**
 * Hooks for opening label PDFs (shared by /labels and Settings > Labels). Plain helpers live in
 * src/lib/labels/client.ts; this module only exports hooks and types.
 */
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";
import { isStandaloneIos, type PreparedPdf, type PrepareResult } from "@/lib/labels/client";

const noopSubscribe = () => () => {};

/**
 * True in the installed iOS home-screen app, where PDFs go through the share sheet. False during
 * server rendering and hydration, then the real value (no hydration mismatch).
 */
export function useStandaloneIos(): boolean {
  return useSyncExternalStore(noopSubscribe, () => isStandaloneIos(), () => false);
}

export interface PdfRequest {
  /** Same-origin URL the PDF comes from (labelsPdfUrl / alignmentTestUrl); the cache key. */
  url: string;
  /** Fetches it (prepareLabelsPdf / prepareAlignmentTest with the signal). */
  run: (signal: AbortSignal) => Promise<PrepareResult>;
}

export interface PreparedState {
  /** The PDF for the current URL, ready to share on the next tap. */
  prepared: PreparedPdf | null;
  preparing: boolean;
  error: string | null;
  retry: () => void;
}

type Settled = { url: string; prepared: PreparedPdf; error?: undefined } | { url: string; prepared?: undefined; error: string };

/**
 * iOS only: fetches the PDF ahead of the tap whenever its URL changes (after a short pause, so a
 * row of quick changes makes one request), because navigator.share needs the tap's activation and
 * a slow fetch inside the tap would use it up. Pass null to do nothing (desktop, or nothing to print).
 */
export function usePreparedPdf(request: PdfRequest | null): PreparedState {
  const url = request?.url ?? null;
  const [settled, setSettled] = useState<Settled | null>(null);
  const [attempt, setAttempt] = useState(0);
  const run = useEffectEvent((signal: AbortSignal) => request!.run(signal));

  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      run(controller.signal).then(
        (result) => {
          if (controller.signal.aborted) return;
          setSettled(result.ok ? { url, prepared: result.prepared } : { url, error: result.error });
        },
        (err: unknown) => {
          if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) return;
          setSettled({ url, error: "The labels couldn't be prepared. Try again." });
        },
      );
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [url, attempt]);

  const current = settled && settled.url === url ? settled : null;
  return {
    prepared: current?.prepared ?? null,
    preparing: url !== null && current === null,
    error: current?.error ?? null,
    retry: () => {
      setSettled(null);
      setAttempt((n) => n + 1);
    },
  };
}
