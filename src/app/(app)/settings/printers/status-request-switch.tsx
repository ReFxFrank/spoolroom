"use client";

import { useId, useOptimistic, useState, useTransition } from "react";
import { FormMessage } from "@/components/forms/form-message";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { setStatusRequestsAction } from "./actions";
import type { PrinterSyncActionResult } from "./connect-types";

/**
 * "Ask printers for a full status" (default off). Off: SPOOLROOM only listens. On: one full-status
 * request per printer after a (re)connect and on "Refresh from printer", rate-limited per printer.
 */
export function StatusRequestSwitch({ enabled, paused = null }: { enabled: boolean; paused?: { untilText: string; reason: string } | null }) {
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();
  const [optimistic, setOptimistic] = useOptimistic(enabled);
  const [error, setError] = useState<PrinterSyncActionResult | null>(null);
  const labelId = useId();
  const descId = useId();

  function toggle() {
    const next = !optimistic;
    setError(null);
    startTransition(async () => {
      setOptimistic(next);
      const r = await setStatusRequestsAction({ enabled: next });
      if (r.ok) toast(r.message ?? "Saved", { tone: "success" });
      else setError(r);
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p id={labelId} className="text-sm font-medium text-fg">
            Ask printers for a full status
          </p>
          <p id={descId} className="muted mt-1 text-sm leading-relaxed">
            Off: SPOOLROOM only listens to what your printers report. On: after SPOOLROOM connects, and when you tap
            &ldquo;Refresh from printer&rdquo;, it asks each printer once for its full status (the AMS picture), at most every
            5 minutes per printer, every 10 minutes on the P1S. Nothing else is ever sent to your printers.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={optimistic}
          aria-labelledby={labelId}
          aria-describedby={descId}
          disabled={pending}
          onClick={toggle}
          data-testid="status-request-switch"
          className={cn(
            "relative inline-flex h-11 w-[3.75rem] shrink-0 items-center rounded-full border p-1 transition-colors duration-150 ease-out disabled:opacity-60 lg:h-8 lg:w-14",
            optimistic ? "border-transparent bg-hotend" : "border-line-strong bg-sunken",
          )}
        >
          <span className="sr-only">{optimistic ? "On" : "Off"}</span>
          <span
            aria-hidden="true"
            className={cn(
              "block size-8 rounded-full bg-surface shadow-sm transition-transform duration-150 ease-out lg:size-6",
              optimistic ? "translate-x-[1.125rem] lg:translate-x-[1.375rem]" : "translate-x-0",
            )}
          />
        </button>
      </div>
      {enabled && paused ? (
        <p className="text-sm leading-relaxed text-warning" data-testid="status-request-paused">
          Paused until {paused.untilText}. {paused.reason}
        </p>
      ) : null}
      {error ? <FormMessage state={error} /> : null}
    </div>
  );
}
