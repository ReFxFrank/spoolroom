"use client";

import { RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { refreshFromPrinterAction } from "@/app/(app)/settings/printers/actions";

const SWITCH_HREF = "/settings/printers#printers-status-requests";

/**
 * "Refresh from printer": asks one printer for its full status (the one allowlisted request). Off
 * while "Ask printers for a full status" is off in Settings > Printers; the server re-checks the switch,
 * the connection and the per-printer rate limit, and the toast says what happened.
 *
 * `quiet` is one word in a line of text (Printers screen). It can always be tapped there: while the
 * switch is off, the tap says so and leads to it (or says whom to ask).
 */
export function RefreshFromPrinterButton({
  serial,
  printerName,
  enabled,
  quiet = false,
  askOwner,
  className,
}: {
  serial: string;
  printerName: string;
  /** The Settings switch is on. */
  enabled: boolean;
  quiet?: boolean;
  /** For members, who can't switch it on: "Ask Alex to turn on …". */
  askOwner?: string | null;
  className?: string;
}) {
  const { toast } = useToast();
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function refresh() {
    if (!enabled) {
      toast(askOwner ?? "Refresh is off until you let SPOOLROOM ask printers for a full status.", {
        tone: "info",
        ...(askOwner ? {} : { action: { label: "Turn it on", onClick: () => router.push(SWITCH_HREF) } }),
      });
      return;
    }
    startTransition(async () => {
      const r = await refreshFromPrinterAction({ serial });
      toast(r.message ?? (r.ok ? "Asked the printer" : "Couldn't ask the printer"), { tone: r.ok ? "success" : "info" });
    });
  }

  const label = `Refresh ${printerName} from the printer`;
  if (quiet) {
    return (
      <button type="button" className="more-link press" disabled={pending} aria-label={label} onClick={refresh}>
        {pending ? "Asking…" : "Refresh"}
      </button>
    );
  }
  return (
    <Button
      size="sm"
      variant="secondary"
      className={className}
      disabled={!enabled || pending}
      aria-label={label}
      title={enabled ? undefined : 'Turn on "Ask printers for a full status" in Settings > Printers first'}
      onClick={refresh}
    >
      <RefreshCw className={pending ? "size-4 animate-spin motion-reduce:animate-none" : "size-4"} aria-hidden="true" />
      {pending ? "Asking…" : "Refresh from printer"}
    </Button>
  );
}
