import { History } from "lucide-react";
import { PrintEnglish } from "@/components/print-english";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { Swatch } from "@/components/swatch";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterChips } from "@/components/ui/filter-chips";
import { PageHeader } from "@/components/ui/page-header";
import { AddToQueueButton } from "@/components/print-queue/add-to-queue-button";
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
      <PageHeader title="Prints by model" description="Every model you printed: how often, how well, and what its filament cost." />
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
  return (
    <>
      <PrintsTabs current="models" query={printer ? `?printer=${encodeURIComponent(printer)}` : ""} />
      {models.length === 0 ? (
        <Card>
          <EmptyState icon={History} title="No prints yet" description="Models appear here as your printers finish prints." />
        </Card>
      ) : (
        <>
          <FilterChips
            label="Sort"
            className="mb-3"
            chips={MODEL_SORTS.map((s) => ({ key: s, label: MODEL_SORT_LABEL[s], href: href(s), selected: s === sort }))}
          />
          <p className="muted mb-3 text-sm" data-testid="models-summary">
            {models.length} {models.length === 1 ? "model" : "models"} from {prints} {prints === 1 ? "print" : "prints"}
            {printerName ? ` on ${printerName} · ` : ""}
            {printerName ? (
              <Link href={href(sort, null)} className="link">
                All printers
              </Link>
            ) : null}
          </p>
          <ul className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {models.map((m) => (
              <ModelCard key={m.key} model={m} printer={printer} />
            ))}
          </ul>
          <p className="muted mt-4 text-xs leading-relaxed">
            Prints are grouped by the name the printer reports, ignoring capital letters and extra spaces. Success rate counts finished
            against failed or cancelled prints. Averages are over the prints with grams or a price.
          </p>
        </>
      )}
    </>
  );
}

function ModelCard({ model: m, printer }: { model: PrintModelView; printer: string | null }) {
  const p = new URLSearchParams();
  if (m.name !== UNTITLED_PRINT) p.set("q", m.name);
  if (printer) p.set("printer", printer);
  const listHref = `/prints${p.toString() ? `?${p}` : ""}`;
  const titleId = `model-${encodeURIComponent(m.key || "untitled").replace(/%/g, "")}`;
  return (
    <li className="surface flex flex-col gap-3 p-4" data-testid="model-card">
      <div className="flex items-start justify-between gap-3">
        <h2 id={titleId} className="min-w-0 text-base font-medium break-words text-fg">
          {m.name}
          <PrintEnglish english={m.englishName} className="font-normal" />
        </h2>
        <span className="shrink-0 text-sm text-fg-2 tabular" data-testid="model-count">
          {m.prints} {m.prints === 1 ? "print" : "prints"}
        </span>
      </div>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        <Stat label="Success" value={m.successRate === null ? "—" : formatPercent(m.successRate * 100)} hint={m.failed ? `${m.failed} failed or cancelled` : undefined} />
        <Stat label="Last printed" value={formatDate(m.lastPrintedAt)} />
        <Stat label="Filament" value={m.gramsTotal > 0 ? gramsText(m.gramsTotal) : "—"} hint={m.gramsAvg !== null ? `${gramsText(m.gramsAvg)} per print` : undefined} testId="model-grams" />
        <Stat
          label="Filament cost"
          value={m.cost.length ? m.cost.map((c) => formatMoney(c.cents, c.currency)).join(" + ") : m.printsWithGrams > 0 ? "No price" : "—"}
          hint={
            [
              m.cost.length ? `${m.cost.map((c) => formatMoney(c.avgCents, c.currency)).join(" + ")} per print` : "",
              m.unpricedPrints ? `${m.unpricedPrints} ${m.unpricedPrints === 1 ? "print" : "prints"} without a price` : "",
            ]
              .filter(Boolean)
              .join(" · ") || undefined
          }
          testId="model-cost"
        />
      </dl>
      {m.colors.length ? (
        <ul aria-label="Most used colors" className="flex flex-wrap gap-x-3 gap-y-1.5">
          {m.colors.map((c) => (
            <li key={c.productId} className="min-w-0 max-w-full">
              <Swatch name={c.colorName} hex={c.hex} size="xs" layout="inline" wrap />
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
        <Link href={listHref} className="link inline-flex min-h-11 items-center text-sm lg:min-h-0">
          See these prints<span className="sr-only">: {m.name}</span>
        </Link>
        {m.name !== UNTITLED_PRINT ? (
          <Link href={`/prints/fit?model=${encodeURIComponent(m.key)}`} className="link inline-flex min-h-11 items-center text-sm lg:min-h-0" data-testid="model-fit">
            Will it fit?<span className="sr-only"> {m.name}</span>
          </Link>
        ) : null}
        {m.name !== UNTITLED_PRINT ? <AddToQueueButton modelKey={m.key} name={m.name} look="link" /> : null}
      </div>
    </li>
  );
}

function Stat({ label, value, hint, testId }: { label: string; value: string; hint?: string; testId?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-fg-2">{label}</dt>
      <dd className="text-fg tabular" data-testid={testId}>
        {value}
      </dd>
      {hint ? <dd className="muted text-xs">{hint}</dd> : null}
    </div>
  );
}
