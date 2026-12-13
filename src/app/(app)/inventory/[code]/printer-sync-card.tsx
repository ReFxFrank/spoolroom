import { ChevronRight, Nfc, Printer, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Pill } from "@/components/ui/status-pill";
import { AcceptAmsButton } from "@/components/printer-sync/accept-ams-button";
import { signedGrams } from "@/components/printer-sync/printer-sync-logic";
import { formatGrams } from "@/lib/format";
import type { SpoolPrinterSyncView } from "@/lib/printer-sync/view";

/**
 * Spool detail: where the spool sits in a synced printer, whether it's linked to its RFID tag, and
 * the AMS cross-check (drift badge, "Use AMS value"). Prints booked from it are in the usage history.
 */
export function PrinterSyncCard({ view, spoolId, remainingG }: { view: SpoolPrinterSyncView; spoolId: number; remainingG: number }) {
  const d = view.drift;
  return (
    <Card aria-labelledby="spool-printer-title" data-testid="spool-printer-sync">
      <CardHeader>
        <CardTitle id="spool-printer-title" className="flex items-center gap-2">
          <Printer className="size-4 text-fg-muted" aria-hidden="true" />
          Printer
        </CardTitle>
        <Link href="/printers" className="link inline-flex min-h-11 items-center gap-0.5 text-sm lg:min-h-0">
          Printers
          <ChevronRight className="size-4" aria-hidden="true" />
        </Link>
      </CardHeader>
      <div className="flex flex-col gap-3 text-sm">
        {view.slot ? (
          <p className="text-fg-2">
            In <span className="font-medium text-fg">{view.slot.printerName}</span> · {view.slot.label}
            {view.slot.active ? <span className="font-medium text-hotend-text"> · printing from it now</span> : null}
          </p>
        ) : null}
        {view.rfidLinked ? (
          <p className="flex items-start gap-2 text-fg-2">
            <Nfc className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden="true" />
            Linked to its Bambu RFID tag, so any AMS recognizes it by itself.
          </p>
        ) : null}
        {d ? (
          <div className="flex flex-col gap-2">
            <p className="flex flex-wrap items-center gap-2 text-fg-2 tabular">
              <span>
                The AMS reports {formatGrams(d.amsG)} ({d.amsPercent}%) · SPOOLROOM has {formatGrams(remainingG)}
              </span>
              {d.drifting ? (
                <Pill tone="amber">
                  <TriangleAlert className="size-3" aria-hidden="true" />
                  {signedGrams(d.driftG)}
                </Pill>
              ) : (
                <Pill tone="green">Agrees</Pill>
              )}
            </p>
            {d.drifting ? (
              <>
                <p className="muted text-xs leading-relaxed">
                  They differ by more than {formatGrams(d.thresholdG)}.{" "}
                  {d.mode === "anchored"
                    ? "This spool was weighed or set by hand, so SPOOLROOM keeps that figure. Weigh it again (Weigh in, above), or use the AMS estimate."
                    : "SPOOLROOM follows the AMS with its next reading, or use the AMS estimate now."}
                </p>
                <AcceptAmsButton spoolId={spoolId} amsG={d.amsG} className="self-start" />
              </>
            ) : (
              <p className="muted text-xs">
                Within {formatGrams(d.thresholdG)} of each other.
                {d.suppressed === "print_pending" ? " A print using this slot is still running or waiting for its grams." : null}
              </p>
            )}
            <p className="muted text-xs leading-relaxed">
              {d.mode === "follow"
                ? "Like Bambu Studio: remaining follows the AMS estimate when it moves by more than that, and prints are booked in between. A weigh-in overrides it."
                : "Your weigh-in or figure wins over the AMS estimate. Using the AMS value lets remaining follow the AMS again."}
            </p>
          </div>
        ) : null}
        <p className="muted text-xs">Prints booked from this spool show in the usage history as &ldquo;Print (estimate)&rdquo;.</p>
      </div>
    </Card>
  );
}
