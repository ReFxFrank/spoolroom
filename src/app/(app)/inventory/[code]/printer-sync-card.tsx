import { AcceptAmsButton } from "@/components/printer-sync/accept-ams-button";
import { signedGrams } from "@/components/printer-sync/printer-sync-logic";
import { Row, Rows } from "@/components/ui/rows";
import { MoreLink, Section } from "@/components/ui/section";
import { formatGrams } from "@/lib/format";
import type { SpoolPrinterSyncView } from "@/lib/printer-sync/view";

/**
 * Spool detail: where the spool sits in a synced printer, whether it's linked to its RFID tag, and
 * the AMS cross-check (how far apart the two figures are, "Use AMS value"). Prints booked from it
 * are in the usage history.
 */
export function PrinterSyncCard({ view, spoolId, remainingG }: { view: SpoolPrinterSyncView; spoolId: number; remainingG: number }) {
  const d = view.drift;
  return (
    <Section title="Printer" action={<MoreLink href="/printers">Printers</MoreLink>} data-testid="spool-printer-sync">
      <Rows>
        {view.slot ? (
          <Row title={`In ${view.slot.printerName} · ${view.slot.label}`} sub={view.slot.active ? "Printing from it now" : undefined} />
        ) : null}
        {d ? (
          <Row
            title={`The AMS reports ${formatGrams(d.amsG)} (${d.amsPercent}%)`}
            sub={
              <>
                SPOOLROOM has {formatGrams(remainingG)}.{" "}
                {d.drifting ? `They differ by more than ${formatGrams(d.thresholdG)}.` : `Within ${formatGrams(d.thresholdG)} of each other.`}
                {!d.drifting && d.suppressed === "print_pending" ? " A print using this slot is still running or waiting for its grams." : null}
              </>
            }
            hot={d.drifting}
            value={d.drifting ? signedGrams(d.driftG) : "Agrees"}
          >
            <div className="flex flex-col items-start gap-3 pb-3">
              <p className="caption">
                {d.drifting
                  ? d.mode === "anchored"
                    ? "This spool was weighed or set by hand, so SPOOLROOM keeps that figure. Weigh it again, or use the AMS estimate and let remaining follow the AMS from then on."
                    : "SPOOLROOM follows the AMS with its next reading, or use the AMS estimate now. A weigh-in overrides it."
                  : d.mode === "follow"
                    ? "Remaining follows the AMS estimate when it moves by more than that, and prints are booked in between. A weigh-in overrides it."
                    : "Your weigh-in or figure wins over the AMS estimate."}
              </p>
              {d.drifting ? <AcceptAmsButton spoolId={spoolId} amsG={d.amsG} /> : null}
            </div>
          </Row>
        ) : null}
        {view.rfidLinked ? <Row title="Linked to its RFID tag" sub="An AMS recognizes it by itself." /> : null}
      </Rows>
    </Section>
  );
}
