import { History } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { PrintEnglish } from "@/components/print-english";
import { AddToQueueButton } from "@/components/print-queue/add-to-queue-button";
import { FilamentBand, FilamentColors } from "@/components/prints/filament-band";
import { bandParts, type BandColor } from "@/components/prints/filament-band-logic";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterChips } from "@/components/ui/filter-chips";
import { PageHeader } from "@/components/ui/page-header";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { formatDate, formatMoney, formatPercent } from "@/lib/format";
import { MODEL_SORT_LABEL, MODEL_SORTS, parseModelSort, UNTITLED_PRINT, type ModelSort } from "@/lib/prints/models";
import { listPrintModels, printerNames, type PrintModelView } from "@/lib/prints/service";
import { PrintsTabs } from "../_components/print-parts";
import { gramsText } from "../_lib/format";

export const metadata: Metadata = { title: "Prints by model" };

function first(v: string | string[] | undefined): string | undefined {
  return (Array.isArray(v) ? v[0] : v) ?? undefined;
}

export default function PrintModelsPage({ searchParams }: PageProps<"/prints/models">) {
  return (
    <>
      <PageHeader title="Prints by model" className="mb-4" />
      <Suspense fallback={<PageSkeleton />}>
        <ModelsContent searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function ModelsContent({ searchParams }: { searchParams: PageProps<"/prints/models">["searchParams"] }) {
  await requireSession();
  const sp = await searchParams;
  const sort = parseModelSort(first(sp.sort));
  const rawPrinter = first(sp.printer)?.trim() ?? "";
  const printer = /^[0-9A-Z]{6,32}$/.test(rawPrinter) ? rawPrinter : null;
  await connection();
  const db = getDb();
  const { models, prints } = listPrintModels(db, sort, { printer });
  const printerName = printer ? (printerNames(db).get(printer) ?? printer) : null;
  const href = (s: ModelSort, forPrinter: string | null = printer) => {
    const p = new URLSearchParams();
    if (s !== "count") p.set("sort", s);
    if (forPrinter) p.set("printer", forPrinter);
    const q = p.toString();
    return q ? `/prints/models?${q}` : "/prints/models";
  };
  const longest = models.reduce((most, m) => Math.max(most, m.gramsTotal), 0);
  return (
    <>
      <div className="prints-tools mt-0">
        <PrintsTabs current="models" query={printer ? `?printer=${encodeURIComponent(printer)}` : ""} />
        {models.length > 0 ? (
          <FilterChips label="Sort" className="prints-chips" chips={MODEL_SORTS.map((s) => ({ key: s, label: MODEL_SORT_LABEL[s], href: href(s), selected: s === sort }))} />
        ) : null}
      </div>
      {models.length === 0 ? (
        <EmptyState icon={History} title="No prints yet" description="Models appear here as your printers finish prints." />
      ) : (
        <>
          <p className="caption mb-3" data-testid="models-summary">
            {models.length} {models.length === 1 ? "model" : "models"} from {prints} {prints === 1 ? "print" : "prints"}
            {printerName ? ` on ${printerName} · ` : ""}
            {printerName ? (
              <Link href={href(sort, null)} className="link">
                All printers
              </Link>
            ) : null}
          </p>
          <ul className="rows rows-closed prints-list">
            {models.map((m) => (
              <ModelRow key={m.key} model={m} printer={printer} longestG={longest} />
            ))}
          </ul>
          <p className="caption mt-5 max-w-2xl">
            Prints are grouped by the name the printer reports, ignoring capital letters and extra spaces. Success rate counts finished
            against failed or cancelled prints. Averages are over the prints with grams or a price.
          </p>
        </>
      )}
    </>
  );
}

function ModelRow({ model: m, printer, longestG }: { model: PrintModelView; printer: string | null; longestG: number }) {
  const p = new URLSearchParams();
  if (m.name !== UNTITLED_PRINT) p.set("q", m.name);
  if (printer) p.set("printer", printer);
  const listHref = `/prints${p.toString() ? `?${p}` : ""}`;
  const named = m.name !== UNTITLED_PRINT;
  const colors: BandColor[] = m.colors.map((c) => ({ key: String(c.productId), name: c.colorName, hex: c.hex, grams: c.grams }));
  const parts = bandParts(colors, m.gramsTotal);
  const rest = parts.find((part) => part.rest);
  const perfect = m.successRate === 1;
  return (
    <li className="prints-model" data-testid="model-card">
      <div className="prints-model-text">
        <h2 className="row-title">
          {m.name}
          <PrintEnglish english={m.englishName} />
        </h2>
        <p className="row-sub">Last printed {formatDate(m.lastPrintedAt)}</p>
        {m.successRate !== null ? (
          <p className={perfect ? "sr-only" : "row-sub"}>
            {formatPercent(m.successRate * 100)} success{m.failed > 0 ? `, ${m.failed} failed or cancelled` : ""}
          </p>
        ) : null}
      </div>
      <p className="prints-model-count" data-testid="model-count">
        <span className="figure">{m.prints}</span> {m.prints === 1 ? "print" : "prints"}
      </p>
      <span className="prints-row-band">
        <FilamentBand parts={parts} of={longestG} />
      </span>
      {colors.length > 0 ? (
        <div className="prints-row-colors">
          <FilamentColors colors={colors} label="Most used colors" />
          {rest ? <p className="caption mt-1.5">Other filament {gramsText(rest.grams)}</p> : null}
        </div>
      ) : null}
      <div className="prints-model-facts">
        <p>
          <span className="prints-strong">
            <span className="sr-only">Filament: </span>
            <span data-testid="model-grams">{m.gramsTotal > 0 ? gramsText(m.gramsTotal) : "—"}</span>
          </span>
          {m.gramsAvg !== null ? <span className="row-sub">{gramsText(m.gramsAvg)} per print</span> : null}
        </p>
        <p>
          <span className="prints-strong">
            <span className="sr-only">Filament cost: </span>
            <span data-testid="model-cost">{m.cost.length > 0 ? m.cost.map((c) => formatMoney(c.cents, c.currency)).join(" + ") : m.printsWithGrams > 0 ? "No price" : "—"}</span>
          </span>
          {m.cost.length > 0 ? <span className="row-sub">{m.cost.map((c) => formatMoney(c.avgCents, c.currency)).join(" + ")} per print</span> : null}
          {m.unpricedPrints > 0 ? (
            <span className="row-sub">
              {m.unpricedPrints} {m.unpricedPrints === 1 ? "print" : "prints"} without a price
            </span>
          ) : null}
        </p>
      </div>
      <div className="prints-model-links">
        <Link href={listHref} className="link prints-quiet-link relative">
          <span>
            See these prints<span className="sr-only">: {m.name}</span>
          </span>
        </Link>
        {named ? (
          <Link href={`/prints/fit?model=${encodeURIComponent(m.key)}`} className="link prints-quiet-link relative" data-testid="model-fit">
            <span>
              Will it fit?<span className="sr-only"> {m.name}</span>
            </span>
          </Link>
        ) : null}
        {named ? <AddToQueueButton modelKey={m.key} name={m.name} look="link" /> : null}
      </div>
    </li>
  );
}
