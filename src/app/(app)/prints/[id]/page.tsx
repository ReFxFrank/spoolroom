import { inArray } from "drizzle-orm";
import { Ruler } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { Figure } from "@/components/motion/rolling-number";
import { spoolScene } from "@/components/pictures/specs";
import { PrintEnglish } from "@/components/print-english";
import { AddToQueueButton } from "@/components/print-queue/add-to-queue-button";
import { FilamentBand } from "@/components/prints/filament-band";
import { bandParts } from "@/components/prints/filament-band-logic";
import { firstLayer, lineColors, lineSwatch, outcomeText, printScene, splitUnit } from "@/components/prints/print-look";
import { PrintProjectCard } from "@/components/projects/print-project-card";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { StudioView } from "@/components/studio/studio-view";
import { cleanHexes, SwatchHex } from "@/components/swatch";
import { buttonVariants } from "@/components/ui/button";
import { KeyValueList, type KeyValueItem } from "@/components/ui/key-value";
import { Section } from "@/components/ui/section";
import { TileLink, Tiles } from "@/components/ui/tile";
import { getDb } from "@/db/client";
import { spools } from "@/db/schema/inventory";
import { requireSession } from "@/lib/auth/session";
import { formatGrams, formatPercent } from "@/lib/format";
import { selectSpoolItems, type SpoolListItem } from "@/lib/inventory/queries";
import { syncClock } from "@/lib/printer-sync/view";
import { formatDuration, modelKey } from "@/lib/prints/models";
import { getPrintDetail, spoolProductTitle, type PrintDetail, type PrintLine } from "@/lib/prints/service";
import { dateTimeText, gramsText, lineMoneyText, moneyText } from "../_lib/format";

export const metadata: Metadata = { title: "Print" };

const OPEN_MS = 1700;

export default function PrintPage({ params }: PageProps<"/prints/[id]">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Print params={params} />
    </Suspense>
  );
}

async function Print({ params }: { params: PageProps<"/prints/[id]">["params"] }) {
  await requireSession();
  const { id: raw } = await params;
  await connection();
  const db = getDb();
  const id = /^\d{1,9}$/.test(raw) ? Number(raw) : NaN;
  const print = Number.isFinite(id) ? getPrintDetail(db, id) : null;
  if (!print) notFound();
  const now = syncClock();
  const running = print.outcome === "printing";
  const fitKey = modelKey(print.rawName);
  // Each spool as it is now, for its picture.
  const spoolIds = print.lines.flatMap((l) => (l.spool ? [l.spool.id] : []));
  const spoolNow = new Map((spoolIds.length > 0 ? selectSpoolItems(db, inArray(spools.id, spoolIds)) : []).map((s) => [s.id, s]));
  const scene = printScene(print, (spoolId) => spoolNow.get(spoolId));
  const took = running ? `${formatDuration(now - print.startedAt)} so far` : print.endedAt !== null ? formatDuration(print.durationMs) : null;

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
    <div className="prints-one">
      <div className="prints-one-main">
        <StudioView key={print.id} scene={scene} opening={firstLayer(scene)} openingMs={OPEN_MS} className="prints-scene" />
        <header>
          <h1 className="page-title [overflow-wrap:anywhere]">
            {print.name}
            <PrintEnglish english={print.englishName} />
          </h1>
          <p className="mt-1.5 text-[0.9375rem] leading-[1.375rem] text-fg-2">
            {print.printerName} · {dateTimeText(print.startedAt)}
          </p>
          <p className={print.outcome === "finished" ? "sr-only" : "row-sub prints-outcome"} data-outcome={print.outcome}>
            {outcomeText(print.outcome, print.lastPercent)}
          </p>
        </header>

        <Took print={print} took={took} />

        {fitKey ? (
          <Tiles>
            <TileLink icon={Ruler} href={`/prints/fit?model=${encodeURIComponent(fitKey)}`} data-testid="print-fit">
              Will it fit?
            </TileLink>
            <AddToQueueButton modelKey={fitKey} name={print.name} look="tile" />
          </Tiles>
        ) : null}
      </div>

      <div className="prints-one-more">
        <StatusNotice print={print} />

        <Section title={print.hasUsage ? "Filament used" : "Printing from"} data-testid="print-used">
          {print.lines.length === 0 ? (
            <p className="text-[0.9375rem] text-fg-2">SPOOLROOM doesn&rsquo;t know which slots this print used.</p>
          ) : (
            <>
              {print.hasUsage && print.lines.length > 1 ? <FilamentBand parts={bandParts(lineColors(print.lines))} size={14} className="mb-4" /> : null}
              <ul className="rows">
                {print.lines.map((l) => (
                  <LineRow key={l.key} line={l} now={l.spool ? spoolNow.get(l.spool.id) : undefined} />
                ))}
              </ul>
            </>
          )}
          {print.hasUsage ? <CostFootnote print={print} /> : null}
        </Section>

        <PrintProjectCard printId={print.id} />

        <Section title="Details">
          <KeyValueList items={details} />
          <p className="caption mt-4">
            Grams are the slicer&rsquo;s estimate per slot from Bambu Cloud (scaled by progress when a print failed or was cancelled). Cost is
            each spool&rsquo;s share of its purchase total (shipping and tax included) per gram of filament.
          </p>
        </Section>
      </div>
    </div>
  );
}

/** The huge figure: what it took, or how far it is while it prints. */
function Took({ print, took }: { print: PrintDetail; took: string | null }) {
  if (print.gramsTotal !== null) {
    const cost = print.cost.length > 0 ? moneyText(print.cost) : null;
    return (
      <div className="prints-took">
        <p className="prints-took-total" data-testid="print-total">
          <Figure {...splitUnit(gramsText(print.gramsTotal))} />
          {cost ? (
            <>
              <span className="sr-only"> · </span>
              <span className="prints-lead-first">{cost}</span>
            </>
          ) : null}
        </p>
        <p>{took}</p>
      </div>
    );
  }
  if (print.outcome === "printing" && print.lastPercent !== null) {
    const percent = String(Math.round(print.lastPercent));
    return (
      <div className="prints-took">
        <Figure value={percent} unit="%" label={`${percent} percent done`} />
        <p>{took}</p>
      </div>
    );
  }
  return took ? <p className="headline">{took}</p> : null;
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
    <div role="status" className="prints-notice" data-testid="print-notice">
      <p>{text}</p>
      {review ? (
        <Link href="/printers#printers-questions" className={buttonVariants({ variant: "primary" })}>
          Review it on Printers
        </Link>
      ) : null}
    </div>
  );
}

const BOOKING: Readonly<Record<NonNullable<PrintLine["status"]>, string>> = { booked: "Booked", skipped: "Already counted", unbooked: "Not booked" };

function LineRow({ line, now }: { line: PrintLine; now: SpoolListItem | undefined }) {
  const s = lineSwatch(line);
  const cost =
    line.costCents !== null && line.currency
      ? lineMoneyText(line.costCents, line.currency)
      : line.uncosted === "no_price"
        ? "No price"
        : line.uncosted === "no_spool"
          ? "No spool, no cost"
          : null;
  const hexes = cleanHexes(s.hex);
  return (
    <li className="prints-line" data-testid="print-line">
      <StudioView scene={now ? spoolScene(now, { zoom: 3.6 }) : { kind: "spool", hexes, fill: hexes.length > 0 ? 1 : 0, zoom: 3.6 }} className="prints-line-spool" />
      <div className="min-w-0">
        <p className="row-title">{s.name}</p>
        <SwatchHex name={s.name} hex={s.hex} />
        <p className="row-sub">
          {line.spool ? (
            <>
              {spoolProductTitle(line.spool)} ·{" "}
              <Link href={`/inventory/${line.spool.code}`} className="link whitespace-nowrap">
                {line.spool.code}
              </Link>{" "}
              ·{" "}
            </>
          ) : null}
          {line.slotLabel}
        </p>
      </div>
      <div className="prints-line-value">
        {line.grams !== null ? (
          <p className="prints-row-grams" data-testid="print-line-grams">
            {formatGrams(line.grams)}
          </p>
        ) : null}
        {cost ? (
          <p className="row-sub" data-testid="print-line-cost">
            {cost}
          </p>
        ) : null}
      </div>
      {line.status ? (
        <div className="prints-line-note" data-hot={line.status === "unbooked" || undefined}>
          <span className="font-semibold">{BOOKING[line.status]}</span>
          {line.factor !== null && line.factor < 1 && line.grams !== null ? <>, {formatPercent(line.factor * 100)} of the slicer estimate for this slot</> : null}
          {line.reason ? (
            <>
              : <span data-testid="print-line-reason">{line.reason}</span>
            </>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function CostFootnote({ print }: { print: PrintDetail }) {
  if (print.costState === "full" || print.costState === "pending") return null;
  return (
    <p className="caption mt-3" data-testid="print-unpriced">
      {formatGrams(print.unpricedG)} of this print {print.costState === "none" ? "has" : "also has"} no price: the spool has no purchase price, or
      the grams weren&rsquo;t booked to a spool. Add a price on the spool or its purchase to cost it.
    </p>
  );
}
