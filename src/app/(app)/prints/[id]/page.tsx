import type { Metadata } from "next";
import { PrintEnglish } from "@/components/print-english";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { PrintProjectCard } from "@/components/projects/print-project-card";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { Swatch } from "@/components/swatch";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { KeyValueList, type KeyValueItem } from "@/components/ui/key-value";
import { Pill } from "@/components/ui/status-pill";
import { AddToQueueButton } from "@/components/print-queue/add-to-queue-button";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { syncClock } from "@/lib/printer-sync/view";
import { formatGrams, formatPercent } from "@/lib/format";
import { formatDuration, modelKey } from "@/lib/prints/models";
import { getPrintDetail, spoolProductTitle, type PrintDetail, type PrintLine } from "@/lib/prints/service";
import { lineSwatch, OutcomePill } from "../_components/print-parts";
import { dateTimeText, gramsText, lineMoneyText, moneyText } from "../_lib/format";

export const metadata: Metadata = { title: "Print" };

export default function PrintPage({ params }: PageProps<"/prints/[id]">) {
  return (
    <div className="max-w-3xl">
      <Suspense fallback={<PageSkeleton />}>
        <Print params={params} />
      </Suspense>
    </div>
  );
}

async function Print({ params }: { params: PageProps<"/prints/[id]">["params"] }) {
  await requireSession();
  const { id: raw } = await params;
  await connection();
  const id = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
  const print = Number.isFinite(id) ? getPrintDetail(getDb(), id) : null;
  if (!print) notFound();
  const now = syncClock();
  const running = print.outcome === "printing";
  const fitKey = modelKey(print.rawName);

  const details: KeyValueItem[] = [
    { label: "Printer", value: print.printerName },
    { label: "Started", value: dateTimeText(print.startedAt) },
    {
      label: running ? "Printing for" : "Took",
      value: running ? formatDuration(now - print.startedAt) : print.endedAt !== null ? formatDuration(print.durationMs) : "Not known",
    },
    ...(print.endedAt !== null ? [{ label: "Ended", value: dateTimeText(print.endedAt) }] : []),
    ...(print.outcome === "failed" && print.lastPercent !== null ? [{ label: "Stopped at", value: formatPercent(print.lastPercent) }] : []),
    ...(print.cloudWeightG !== null ? [{ label: "Slicer estimate, whole print", value: formatGrams(print.cloudWeightG) }] : []),
  ];

  return (
    <>
      <header className="mb-5 lg:mb-6">
        <p className="mb-1.5">
          <OutcomePill outcome={print.outcome} percent={print.lastPercent} />
        </p>
        <h1 className="page-title break-words">
          {print.name}
          <PrintEnglish english={print.englishName} className="font-normal" />
        </h1>
        <p className="muted mt-1 text-[0.9375rem] lg:text-sm">
          {print.printerName} · {dateTimeText(print.startedAt)}
        </p>
        {fitKey ? (
          <div className="mt-3 flex flex-wrap gap-2">
            <Link href={`/prints/fit?model=${encodeURIComponent(fitKey)}`} className={buttonVariants({ variant: "secondary", size: "sm" })} data-testid="print-fit">
              Will it fit?
            </Link>
            <AddToQueueButton modelKey={fitKey} name={print.name} />
          </div>
        ) : null}
      </header>

      <div className="flex flex-col gap-4">
        <StatusNotice print={print} />

        <Card aria-labelledby="print-used-title" data-testid="print-used">
          <CardHeader>
            <CardTitle id="print-used-title">{print.hasUsage ? "Filament used" : "Printing from"}</CardTitle>
            {print.gramsTotal !== null ? (
              <span className="text-sm text-fg tabular" data-testid="print-total">
                {gramsText(print.gramsTotal)}
                {print.cost.length ? ` · ${moneyText(print.cost)}` : ""}
              </span>
            ) : null}
          </CardHeader>
          {print.lines.length === 0 ? (
            <p className="text-sm text-fg-2">SPOOLROOM doesn&rsquo;t know which slots this print used.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-line">
              {print.lines.map((l) => (
                <LineRow key={l.key} line={l} />
              ))}
            </ul>
          )}
          {print.hasUsage ? <CostFootnote print={print} /> : null}
        </Card>

        <PrintProjectCard printId={print.id} />

        <Card aria-labelledby="print-details-title">
          <CardHeader>
            <CardTitle id="print-details-title">Details</CardTitle>
          </CardHeader>
          <KeyValueList items={details} columns={2} />
        </Card>

        <p className="muted text-xs leading-relaxed">
          Grams are the slicer&rsquo;s estimate per slot from Bambu Cloud (scaled by progress when a print failed or was cancelled). Cost is
          each spool&rsquo;s share of its purchase total (shipping and tax included) per gram of filament.
        </p>
      </div>
    </>
  );
}

function StatusNotice({ print }: { print: PrintDetail }) {
  let text: string | null = null;
  let review = false;
  if (print.status === "running") text = "Printing now. Its grams are booked to the spools when it ends.";
  else if (print.status === "awaiting_task") text = "This print ended. SPOOLROOM is getting its grams from Bambu Cloud.";
  else if (print.status === "needs_review") {
    text = print.reviewReason ?? "This print needs a look.";
    review = true;
  } else if (print.status === "dismissed") text = "Dismissed: SPOOLROOM books nothing more for this print.";
  if (!text) return null;
  return (
    <div role="status" className="surface flex flex-col gap-2 p-4 text-sm text-fg" data-testid="print-notice">
      <p className="leading-relaxed">{text}</p>
      {review ? (
        <Link href="/printers#printers-questions" className="link self-start">
          Review it on Printers
        </Link>
      ) : null}
    </div>
  );
}

function statusPill(line: PrintLine) {
  switch (line.status) {
    case "booked":
      return <Pill tone="green">Booked</Pill>;
    case "skipped":
      return <Pill tone="zinc">Already counted</Pill>;
    case "unbooked":
      return <Pill tone="amber">Not booked</Pill>;
    default:
      return null;
  }
}

function LineRow({ line }: { line: PrintLine }) {
  const s = lineSwatch(line);
  const cost =
    line.costCents !== null && line.currency
      ? lineMoneyText(line.costCents, line.currency)
      : line.uncosted === "no_price"
        ? "No price"
        : line.uncosted === "no_spool"
          ? "No spool, no cost"
          : null;
  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0" data-testid="print-line">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <Swatch name={s.name} hex={s.hex} size="md" />
        <span className="flex flex-col items-end gap-1 text-sm tabular">
          {line.grams !== null ? (
            <span className="font-medium text-fg" data-testid="print-line-grams">
              {formatGrams(line.grams)}
            </span>
          ) : null}
          {cost ? (
            <span className={line.costCents !== null ? "text-fg" : "muted"} data-testid="print-line-cost">
              {cost}
            </span>
          ) : null}
        </span>
      </div>
      <p className="muted flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span>{line.slotLabel}</span>
        {line.spool ? (
          <>
            <span aria-hidden="true">·</span>
            <Link href={`/inventory/${line.spool.code}`} className="link mono">
              {line.spool.code}
            </Link>
            <span aria-hidden="true">·</span>
            <span>{spoolProductTitle(line.spool)}</span>
          </>
        ) : null}
        {statusPill(line)}
      </p>
      {line.factor !== null && line.factor < 1 && line.grams !== null ? (
        <p className="muted text-xs">{formatPercent(line.factor * 100)} of the slicer estimate for this slot.</p>
      ) : null}
      {line.reason ? (
        <p className="text-xs leading-relaxed text-fg-2" data-testid="print-line-reason">
          {line.reason}
        </p>
      ) : null}
    </li>
  );
}

function CostFootnote({ print }: { print: PrintDetail }) {
  if (print.costState === "full" || print.costState === "pending") return null;
  return (
    <p className="muted mt-3 text-xs" data-testid="print-unpriced">
      {formatGrams(print.unpricedG)} of this print {print.costState === "none" ? "has" : "also has"} no price: the spool has no purchase price, or
      the grams weren&rsquo;t booked to a spool. Add a price on the spool or its purchase to cost it.
    </p>
  );
}
