"use client";

import { useId, useOptimistic, useState, useTransition } from "react";
import { FormMessage } from "@/components/forms/form-message";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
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
      <div className="row settings-pad">
        <div className="min-w-0 flex-1">
          <p id={labelId} className="row-title">
            Ask printers for a full status
          </p>
          <p id={descId} className="row-sub">
            Off: SPOOLROOM only listens to what your printers report. On: after SPOOLROOM connects, and when you tap
            &ldquo;Refresh from printer&rdquo;, it asks each printer once for its full status (the AMS picture), at most every
            5 minutes per printer, every 10 minutes on the P1S. Nothing else is ever sent to your printers.
          </p>
        </div>
        <Switch
          checked={optimistic}
          disabled={pending}
          onChange={toggle}
          labelledBy={labelId}
          describedBy={descId}
          testId="status-request-switch"
        />
      </div>
      {enabled && paused ? (
        <p className="text-sm leading-relaxed text-hot" data-testid="status-request-paused">
          Paused until {paused.untilText}. {paused.reason}
        </p>
      ) : null}
      {error ? <FormMessage state={error} /> : null}
    </div>
  );
}
