"use client";

import { RefreshCw } from "lucide-react";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { refreshFromPrinterAction } from "@/app/(app)/settings/printers/actions";

/**
 * "Refresh from printer": asks one printer for its full status (the one allowlisted request). Disabled
 * while "Ask printers for a full status" is off in Settings > Printers; the server re-checks the switch,
 * the connection and the per-printer rate limit, and the toast says what happened.
 */
export function RefreshFromPrinterButton({
  serial,
  printerName,
  enabled,
  className,
}: {
  serial: string;
  printerName: string;
  /** The Settings switch is on. */
  enabled: boolean;
  className?: string;
}) {
  const { toast } = useToast();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      variant="secondary"
      className={className}
      disabled={!enabled || pending}
      aria-label={`Refresh ${printerName} from the printer`}
      title={enabled ? undefined : 'Turn on "Ask printers for a full status" in Settings > Printers first'}
      onClick={() =>
        startTransition(async () => {
          const r = await refreshFromPrinterAction({ serial });
          toast(r.message ?? (r.ok ? "Asked the printer" : "Couldn't ask the printer"), { tone: r.ok ? "success" : "info" });
        })
      }
    >
      <RefreshCw className={pending ? "size-4 animate-spin motion-reduce:animate-none" : "size-4"} aria-hidden="true" />
      {pending ? "Asking…" : "Refresh from printer"}
    </Button>
  );
}
