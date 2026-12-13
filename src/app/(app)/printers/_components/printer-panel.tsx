import { ChevronRight, Hourglass, TriangleAlert } from "lucide-react";
import { PrintEnglish } from "@/components/print-english";
import Link from "next/link";
import { Card } from "@/components/ui/card";
import { Pill } from "@/components/ui/status-pill";
import { formatAgo, formatClock, formatMinutes } from "@/components/printer-sync/printer-sync-logic";
import { RefreshFromPrinterButton } from "@/components/printer-sync/refresh-from-printer-button";
import type { PrinterCardView } from "@/lib/printer-sync/view";
import { reopenPrinterSetupAction } from "../actions";
import { ActionButton } from "./action-button";
import { AmsUnits } from "./ams-units";

const STATE_LABEL: Record<string, string> = {
  PREPARE: "Preparing",
  RUNNING: "Printing",
  PAUSE: "Paused",
  FINISH: "Last print finished",
  FAILED: "Last print failed or was cancelled",
  IDLE: "Idle",
  SLICING: "Slicing",
};

/** One printer on the Printers screen: header, print progress, the waiting state and its AMS units. */
export function PrinterPanel({ printer: p, statusRequestsEnabled, now }: { printer: PrinterCardView; statusRequestsEnabled: boolean; now: number }) {
  const headingId = `printer-${p.serial}`;
  return (
    <Card aria-labelledby={headingId} data-testid={`printer-${p.serial}`}>
      <header className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id={headingId} className="section-title">
            {p.name}
          </h2>
          <p className="muted mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            {p.productName ? <span>{p.productName}</span> : null}
            <Pill tone={p.online === true ? "green" : p.online === false ? "zinc" : "muted"}>
              <span className="pill-dot" aria-hidden="true" />
              {p.online === true ? "Online" : p.online === false ? "Offline" : "Online state unknown"}
            </Pill>
            {p.lastMessageAt ? <span>Last report {formatAgo(p.lastMessageAt, now)}</span> : null}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {p.bound ? (
            <span className="flex flex-col items-start gap-1">
              <RefreshFromPrinterButton serial={p.serial} printerName={p.name} enabled={statusRequestsEnabled} />
              {!statusRequestsEnabled ? (
                <Link href="/settings/printers#printers-status-requests" className="link text-xs" data-testid="refresh-off-hint">
                  Off: turn on &ldquo;Ask printers for a full status&rdquo;
                </Link>
              ) : null}
            </span>
          ) : null}
          <Link
            href={`/prints?printer=${encodeURIComponent(p.serial)}`}
            className="link inline-flex min-h-11 items-center gap-0.5 text-sm lg:min-h-0"
            data-testid="printer-prints-link"
          >
            Prints<span className="sr-only"> on {p.name}</span>
            <ChevronRight className="size-4" aria-hidden="true" />
          </Link>
          {p.linkedPrinter ? (
            <Link href={`/locations/printers/${p.linkedPrinter.id}`} className="link inline-flex min-h-11 items-center gap-0.5 text-sm lg:min-h-0">
              Printer details
              <ChevronRight className="size-4" aria-hidden="true" />
            </Link>
          ) : null}
        </div>
      </header>

      {p.print ? <PrintStrip print={p.print} /> : null}
      <PictureNotice printer={p} statusRequestsEnabled={statusRequestsEnabled} now={now} />

      {!p.linkedPrinter ? (
        <div className="mb-4 flex flex-col gap-2 rounded-[var(--radius-control)] border border-line bg-sunken px-3 py-3 text-sm text-fg-2">
          {p.setupPromptId !== null ? (
            <p>Answer the setup question above so SPOOLROOM can put your spools into this printer&rsquo;s slots.</p>
          ) : (
            <>
              <p>This printer isn&rsquo;t set up in SPOOLROOM yet, so its slots aren&rsquo;t linked to your spools.</p>
              <ActionButton action={reopenPrinterSetupAction.bind(null, { serial: p.serial })} pendingLabel="Opening…" className="self-start">
                Set up this printer
              </ActionButton>
            </>
          )}
        </div>
      ) : null}

      {p.units.length > 0 ? (
        <AmsUnits printerName={p.name} units={p.units} setUp={p.linkedPrinter !== null} />
      ) : null}
    </Card>
  );
}

function PrintStrip({ print }: { print: NonNullable<PrinterCardView["print"]> }) {
  const label = print.gcodeState ? (STATE_LABEL[print.gcodeState] ?? print.gcodeState) : print.active ? "Printing" : "Idle";
  const running = print.active && print.gcodeState !== "FINISH" && print.gcodeState !== "FAILED";
  const left = running ? formatMinutes(print.remainingMin) : null;
  return (
    <div className="mb-4 flex flex-col gap-1.5" data-testid="print-strip">
      <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
        <span className="font-medium text-fg">{label}</span>
        {print.name ? (
          <span className="min-w-0 text-fg-2 break-words">
            &ldquo;{print.name}&rdquo;
            <PrintEnglish english={print.nameEnglish} />
          </span>
        ) : null}
        {running && print.percent !== null ? <span className="text-fg-2 tabular">{print.percent}%</span> : null}
        {running && print.layer !== null && print.totalLayers ? (
          <span className="text-fg-muted tabular">
            layer {print.layer} of {print.totalLayers}
          </span>
        ) : null}
        {left ? <span className="text-fg-muted">{left} left</span> : null}
      </p>
      {running && print.percent !== null ? (
        <span
          className="block h-1.5 overflow-hidden rounded-full bg-sunken"
          role="progressbar"
          aria-label="Print progress"
          aria-valuenow={print.percent}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <span className="block h-full rounded-full bg-hotend" style={{ width: `${Math.max(1, Math.min(100, print.percent))}%` }} />
        </span>
      ) : null}
      {running && print.runout.length > 0 ? (
        <ul className="flex flex-col gap-0.5 text-sm text-fg-2" data-testid="runout-warning" aria-label="Run-out warning">
          {print.runout.map((line) => (
            <li key={line} className="flex items-start gap-1.5">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
              <span>{line} (SPOOLROOM&apos;s estimate)</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** "Waiting for printer report" and friends: how fresh the AMS picture is. */
function PictureNotice({ printer: p, statusRequestsEnabled, now }: { printer: PrinterCardView; statusRequestsEnabled: boolean; now: number }) {
  let text: string | null = null;
  if (!p.hasAmsData) {
    text = statusRequestsEnabled
      ? "Waiting for the printer's first report. Tap “Refresh from printer” to get the full AMS picture now (the printer has to be on and online)."
      : "Waiting for the printer's first report. Printers report changes as they happen; a full picture comes sooner with “Ask printers for a full status” on in Settings > Printers.";
  } else if (p.source === "saved") {
    text = `Showing the last report from ${formatClock(p.savedAt ?? p.lastMessageAt, now)}. Waiting for a fresh one from the printer.`;
  } else if (p.source === "live" && !p.hasFullFrame) {
    text = statusRequestsEnabled
      ? "Waiting for a full status report. Slots update as the printer reports changes; tap “Refresh from printer” for the full picture now."
      : "Waiting for a full status report. Slots update as the printer reports changes.";
  }
  if (!text) return null;
  return (
    <p className="mb-4 flex gap-2 text-sm text-fg-2" role="status" data-testid="picture-notice">
      <Hourglass className="mt-0.5 size-4 shrink-0 text-fg-muted" aria-hidden="true" />
      <span>{text}</span>
    </p>
  );
}
