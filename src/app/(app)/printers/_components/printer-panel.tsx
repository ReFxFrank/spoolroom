import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { Figure } from "@/components/motion/rolling-number";
import { PrintEnglish } from "@/components/print-english";
import { formatAgo, formatClock } from "@/components/printer-sync/printer-sync-logic";
import { RefreshFromPrinterButton } from "@/components/printer-sync/refresh-from-printer-button";
import { PrintBar } from "@/components/spools/print-bar";
import type { PrinterInstalledView } from "@/lib/accessories/service";
import type { PrinterCardView } from "@/lib/printer-sync/view";
import { reopenPrinterSetupAction } from "../actions";
import { ActionButton } from "./action-button";
import { AmsUnits } from "./ams-units";
import { PrinterFacts } from "./printer-facts";
import { printerHead, type EndedPrint, type PrinterHead } from "./printer-head";

/** One printer: how far it is, its AMS with your spools in it, and what there is to know beside. */
export function PrinterPanel({
  printer: p,
  last,
  installed,
  statusRequestsEnabled,
  askOwner,
  now,
}: {
  printer: PrinterCardView;
  /** Its newest ended print. */
  last: EndedPrint | null;
  installed: PrinterInstalledView | null;
  statusRequestsEnabled: boolean;
  /** Members can't switch the status requests on: whom to ask. */
  askOwner: string | null;
  now: number;
}) {
  const headingId = `printer-${p.serial}`;
  const head = printerHead(p, last, now);
  return (
    <section aria-labelledby={headingId} data-testid={`printer-${p.serial}`} className="printers-one">
      <Head printer={p} head={head} headingId={headingId} />
      {head.stale && p.hasAmsData ? null : <Notice printer={p} statusRequestsEnabled={statusRequestsEnabled} now={now} />}
      {p.linkedPrinter ? null : <SetUp printer={p} />}
      <div className="printers-body">
        <div className="printers-units">
          <AmsUnits printerName={p.name} units={p.units} warnings={p.print?.runoutWarnings ?? []} />
        </div>
        <div className="printers-beside">
          <PrinterFacts units={p.units} installed={installed} />
          <footer className="printers-foot">
            <p className="caption">
              {[
                p.productName && !p.name.toLowerCase().includes(p.productName.toLowerCase()) ? p.productName : null,
                p.lastMessageAt && !head.stale ? `Last report ${formatAgo(p.lastMessageAt, now)}` : null,
                p.online === null ? "Online state unknown" : null,
              ]
                .filter(Boolean)
                .join(". ")}
            </p>
            <div className="printers-foot-links">
              {p.bound ? <RefreshFromPrinterButton quiet serial={p.serial} printerName={p.name} enabled={statusRequestsEnabled} askOwner={askOwner} /> : null}
              <Link href={`/prints?printer=${encodeURIComponent(p.serial)}`} className="more-link" data-testid="printer-prints-link">
                Prints<span className="sr-only"> on {p.name}</span>
                <ChevronRight className="row-chevron" aria-hidden="true" />
              </Link>
              {p.linkedPrinter ? (
                <Link href={`/locations/printers/${p.linkedPrinter.id}`} className="more-link">
                  Details<span className="sr-only"> of {p.name}</span>
                  <ChevronRight className="row-chevron" aria-hidden="true" />
                </Link>
              ) : null}
            </div>
          </footer>
        </div>
      </div>
    </section>
  );
}

function Head({ printer: p, head, headingId }: { printer: PrinterCardView; head: PrinterHead; headingId: string }) {
  const slots = p.units.flatMap((u) => u.slots);
  const feeding = slots.find((s) => s.active) ?? slots.find((s) => s.loaded);
  const warnings = p.print?.runoutWarnings ?? [];
  const title = head.title ? (
    <>
      {head.title}
      <PrintEnglish english={head.titleEnglish} />
    </>
  ) : null;
  return (
    <div data-testid="print-strip">
      <div className="printers-head">
        <div className="printers-head-text">
          <div className="printers-name">
            <h2 id={headingId} className="headline [overflow-wrap:anywhere]">
              {p.name}
            </h2>
            {head.word ? <span className="caption">{head.word}</span> : null}
          </div>
          {title && head.href ? (
            <Link href={head.href} className="printers-print">
              {title}
            </Link>
          ) : title ? (
            <p className="printers-print">{title}</p>
          ) : null}
          {head.when || head.left || head.note ? (
            <p className="caption printers-when">
              {head.when ? <strong>{head.when}</strong> : null}
              {head.when && head.left ? ", " : null}
              {head.left ? <span>{head.left}</span> : null}
              {head.note ? <span className="block">{head.note}</span> : null}
            </p>
          ) : null}
        </div>
        <p className="printers-big" data-stale={head.stale || undefined}>
          {head.big.unit ? (
            <Figure value={head.big.value} unit={head.big.unit} label={head.big.label} size="4.75rem" />
          ) : (
            <span className="figure" data-word="">
              {head.big.value}
            </span>
          )}
        </p>
      </div>
      {head.percent !== null ? (
        <PrintBar
          percent={head.percent}
          hex={feeding?.spool?.swatchHex ?? feeding?.reading?.hex}
          warnAt={warnings.length > 0 ? Math.min(...warnings.map((w) => w.atPercent)) : null}
          className="printers-bar"
        />
      ) : null}
    </div>
  );
}

/** Not set up in SPOOLROOM: its slots can't take spools yet. */
function SetUp({ printer: p }: { printer: PrinterCardView }) {
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
      <p className="caption flex-1 basis-60">
        {p.setupPromptId !== null
          ? "Answer the setup question above so SPOOLROOM can put your spools into this printer's slots."
          : "This printer isn't set up in SPOOLROOM yet, so its slots aren't linked to your spools."}
      </p>
      {p.setupPromptId === null ? (
        <ActionButton action={reopenPrinterSetupAction.bind(null, { serial: p.serial })} pendingLabel="Opening…">
          Set up this printer
        </ActionButton>
      ) : null}
    </div>
  );
}

/** How fresh the AMS picture is, when it isn't live and complete. */
function Notice({ printer: p, statusRequestsEnabled, now }: { printer: PrinterCardView; statusRequestsEnabled: boolean; now: number }) {
  let text: string | null = null;
  if (!p.hasAmsData) {
    text = statusRequestsEnabled
      ? "Waiting for the printer's first report. Tap Refresh to get the full AMS picture now (the printer has to be on and online)."
      : "Waiting for the printer's first report. Printers report changes as they happen; a full picture comes sooner with “Ask printers for a full status” on in Settings > Printers.";
  } else if (p.source === "saved") {
    text = `Showing the last report from ${formatClock(p.savedAt ?? p.lastMessageAt, now)}. Waiting for a fresh one from the printer.`;
  } else if (p.source === "live" && !p.hasFullFrame) {
    text = statusRequestsEnabled
      ? "Waiting for a full status report. Slots update as the printer reports changes; tap Refresh for the full picture now."
      : "Waiting for a full status report. Slots update as the printer reports changes.";
  }
  if (!text) return null;
  return (
    <p className="caption mt-3 text-pretty" role="status" data-testid="picture-notice">
      {text}
    </p>
  );
}
