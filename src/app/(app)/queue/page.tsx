import { ListOrdered } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { PrintEnglish } from "@/components/print-english";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { Swatch } from "@/components/swatch";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Pill } from "@/components/ui/status-pill";
import { getDb } from "@/db/client";
import { attributionName, attributionNames, type AttributionNames } from "@/lib/auth/household";
import { requireSession } from "@/lib/auth/session";
import { formatDate, formatGrams } from "@/lib/format";
import { getOwnerDisplayName } from "@/lib/inventory/settings";
import { leftText, needTypeLabel, toBuyText, type QueueNeed, type QueueTotals } from "@/lib/print-queue/logic";
import { loadQueueScreen, type QueueItemView } from "@/lib/print-queue/service";
import { FIT_MARGIN_MIN_G, FIT_MARGIN_RATE } from "@/lib/prints/fit";
import { listFitModels } from "@/lib/prints/fit-service";
import { spoolProductTitle } from "@/lib/prints/service";
import { AddMissingButton, AddModelForm, ClearPrintedButton, DoneItemControls, QueueItemControls, QueueItemEdit } from "./queue-controls";

export const metadata: Metadata = { title: "Print queue" };

const marginPct = `${Math.round(FIT_MARGIN_RATE * 100)} %`;

export default function QueuePage() {
  return (
    <div className="max-w-3xl">
      <PageHeader title="Print queue" description="Models you plan to print next. SPOOLROOM adds up the filament they used the last time they printed to the end." />
      <Suspense fallback={<PageSkeleton />}>
        <QueueContent />
      </Suspense>
    </div>
  );
}

async function QueueContent() {
  await requireSession();
  await connection();
  const db = getDb();
  const screen = loadQueueScreen(db);
  const names = attributionNames(db, getOwnerDisplayName(db));
  const models = listFitModels(db).map((m) => ({ key: m.key, label: m.englishName ? `${m.name} · ${m.englishName}` : m.name }));
  return (
    <div className="flex flex-col gap-4 lg:gap-5">
      <Card aria-labelledby="queue-title">
        <CardHeader className="mb-1">
          <CardTitle id="queue-title">Up next</CardTitle>
          {screen.open.length ? <span className="muted text-sm tabular">{screen.open.length} {screen.open.length === 1 ? "model" : "models"}</span> : null}
        </CardHeader>
        {screen.open.length === 0 ? (
          <EmptyState
            icon={ListOrdered}
            title="Nothing queued"
            description="Add models you printed before, here or with Add to queue on Prints by model, Will it fit? or a print's page."
            actions={
              <Link href="/prints/models" className="link inline-flex min-h-11 items-center text-sm">
                Prints by model
              </Link>
            }
          />
        ) : (
          <ol className="flex flex-col divide-y divide-line" data-testid="queue-items">
            {screen.open.map((item, i) => (
              <OpenItem key={item.id} item={item} index={i} isLast={i === screen.open.length - 1} names={names} />
            ))}
          </ol>
        )}
        {screen.open.length ? (
          <p className="muted mt-3 text-xs leading-relaxed">
            A print of a queued model that finishes on a synced printer counts by itself. Tap Printed for prints SPOOLROOM doesn&rsquo;t see.
          </p>
        ) : null}
      </Card>

      {screen.open.length ? <TotalsCard totals={screen.totals} /> : null}

      <Card aria-labelledby="queue-add-title">
        <CardTitle id="queue-add-title">Add a model</CardTitle>
        {models.length === 0 ? (
          <p className="muted mt-1 text-sm">Models show up here once a synced printer has printed them.</p>
        ) : (
          <AddModelForm models={models} />
        )}
      </Card>

      {screen.done.length ? (
        <Card aria-labelledby="queue-done-title" data-testid="queue-done">
          <CardHeader className="mb-1">
            <CardTitle id="queue-done-title">Printed</CardTitle>
            <ClearPrintedButton count={screen.done.length} />
          </CardHeader>
          <ul className="flex flex-col divide-y divide-line">
            {screen.done.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5" data-testid="queue-done-item">
                <div className="min-w-0">
                  <p className="font-medium break-words text-fg">
                    {item.name}
                    <PrintEnglish english={item.englishName} className="font-normal" />
                  </p>
                  <CountedText item={item} />
                </div>
                <DoneItemControls id={item.id} name={item.name} />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}

function OpenItem({ item, index, isLast, names }: { item: QueueItemView; index: number; isLast: boolean; names: AttributionNames }) {
  return (
    <li className="flex flex-col gap-2 py-3 first:pt-1 last:pb-0" data-testid="queue-item">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-sunken text-xs font-medium text-fg-2 tabular" aria-hidden="true">
            {index + 1}
          </span>
          <div className="min-w-0">
            <h3 className="font-medium break-words text-fg" data-testid="queue-item-name">
              {item.name}
              <PrintEnglish english={item.englishName} className="font-normal" />
            </h3>
            {item.note ? <p className="text-sm text-fg-2">{item.note}</p> : null}
          </div>
        </div>
        <Pill tone="blue">
          <span data-testid="queue-item-left">{leftText(item.left)}</span>
        </Pill>
      </div>
      <ItemFilament item={item} />
      <CountedText item={item} />
      {names.show ? <p className="muted text-xs">Added by {attributionName(names, item.createdByMemberId)}</p> : null}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <QueueItemControls id={item.id} name={item.name} isFirst={index === 0} isLast={isLast} />
        <div className="flex flex-wrap items-center gap-x-4">
          <Link href={`/prints/fit?model=${encodeURIComponent(item.key)}`} className="link inline-flex min-h-11 items-center text-sm lg:min-h-0">
            Will it fit?<span className="sr-only"> {item.name}</span>
          </Link>
          <QueueItemEdit id={item.id} name={item.name} left={item.left} note={item.note} autoCount={item.autoCount} />
        </div>
      </div>
    </li>
  );
}

function ItemFilament({ item }: { item: QueueItemView }) {
  if (item.ref === "ok") {
    return (
      <div className="flex flex-col gap-1 text-sm">
        <p className="text-fg-2 tabular" data-testid="queue-item-grams">
          {formatGrams(item.gramsPerPrint ?? 0)} per print
          {item.referenceJobId !== null ? (
            <>
              {" · "}
              <Link href={`/prints/${item.referenceJobId}`} className="link">
                last finished print
              </Link>
            </>
          ) : null}
        </p>
        <ul className="flex flex-wrap gap-x-3 gap-y-1" aria-label={`Filament for ${item.name}`}>
          {item.filaments.map((f) => (
            <li key={f.key} className="flex min-w-0 items-center gap-1.5">
              <Swatch name={f.swatchName} hex={f.swatchHex} size="xs" layout="inline" wrap />
              <span className="muted text-xs tabular">{formatGrams(f.grams)}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  }
  const text =
    item.ref === "waiting"
      ? "Grams not known yet: the last finished print is still waiting for its grams from Bambu Cloud."
      : item.ref === "not_finished"
        ? "Grams not known: not printed to the end yet."
        : "Grams not known: no print of this model in the history any more.";
  return (
    <p className="muted text-sm" data-testid="queue-item-unknown">
      {text}
    </p>
  );
}

function CountedText({ item }: { item: QueueItemView }) {
  const parts: string[] = [];
  if (item.printedByHand > 0) parts.push(`${item.printedByHand} marked printed`);
  if (item.counted.length) {
    const last = item.counted[item.counted.length - 1];
    parts.push(
      `${item.counted.length} counted from ${item.counted.length === 1 ? "a finished print" : "finished prints"} (last on ${last.printerName}, ${formatDate(last.endedAt)})`,
    );
  }
  if (parts.length === 0) return null;
  return (
    <p className="muted text-xs" data-testid="queue-item-counted">
      {parts.join(" · ")}
    </p>
  );
}

function TotalsCard({ totals }: { totals: QueueTotals }) {
  const nothing = totals.needs.length === 0 && totals.checkByHand.length === 0;
  return (
    <Card aria-labelledby="queue-totals-title" data-testid="queue-totals">
      <CardHeader className="mb-1">
        <CardTitle id="queue-totals-title">Filament for the queue</CardTitle>
        {totals.needs.length ? <span className="muted text-sm tabular">{formatGrams(totals.neededG)}</span> : null}
      </CardHeader>
      {totals.needs.length ? (
        <p className="muted mb-2 text-xs leading-relaxed">
          Times to print × the grams of each model&rsquo;s last finished print, +{marginPct} margin (at least {FIT_MARGIN_MIN_G} g) on each filament.
          Stock counts sealed, open and loaded spools; grams left are SPOOLROOM&rsquo;s estimate.
        </p>
      ) : null}
      {nothing && totals.gramsUnknown.length ? <p className="muted text-sm">No grams known for the queued models yet.</p> : null}
      {totals.needs.length ? (
        <ul className="flex flex-col divide-y divide-line">
          {totals.needs.map((n) => (
            <NeedRow key={n.key} n={n} />
          ))}
        </ul>
      ) : null}
      {totals.shortCount > 0 ? (
        <div className="mt-4">
          <AddMissingButton />
        </div>
      ) : totals.needs.length ? (
        <p className="mt-3 text-sm text-fg" data-testid="queue-all-covered">
          Your stock covers the whole queue.
        </p>
      ) : null}
      {totals.checkByHand.length ? (
        <div className="mt-4" data-testid="queue-check-by-hand">
          <h3 className="text-sm font-medium text-fg">Check by hand</h3>
          <p className="muted text-xs">Not tied to a spool in the last finished print, so the color isn&rsquo;t known.</p>
          <ul className="mt-1 flex flex-col gap-1.5">
            {totals.checkByHand.map((c, i) => (
              <li key={`${c.itemId}-${i}`} className="flex flex-wrap items-center gap-x-2 text-sm">
                <Swatch name={c.swatchName} hex={c.swatchHex} size="xs" layout="inline" wrap />
                <span className="tabular text-fg-2">
                  {formatGrams(c.grams)} for {c.name} ({c.slotLabels.join(", ")})
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {totals.gramsUnknown.length ? (
        <div className="mt-4" data-testid="queue-grams-unknown">
          <h3 className="text-sm font-medium text-fg">Grams not known</h3>
          <p className="muted text-sm">{totals.gramsUnknown.map((g) => g.name).join(", ")}: no finished print with grams yet, so {totals.gramsUnknown.length === 1 ? "it isn’t" : "they aren’t"} in the totals.</p>
        </div>
      ) : null}
    </Card>
  );
}

function NeedRow({ n }: { n: QueueNeed }) {
  const title = spoolProductTitle(n.filament);
  const type = needTypeLabel(n.filament, title);
  const buy = toBuyText(n);
  return (
    <li className="flex flex-col gap-1.5 py-3 first:pt-1 last:pb-0" data-testid="queue-need">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <Swatch name={n.swatchName} hex={n.swatchHex} size="md" wrap />
        <Pill tone={n.shortG > 0 ? "amber" : "green"}>
          <span data-testid="queue-need-verdict">{n.shortG > 0 ? `Short by ${formatGrams(n.shortG)}` : "Enough"}</span>
        </Pill>
      </div>
      <p className="text-sm text-fg-2">
        {title}
        {type ? ` · ${type}` : ""}
      </p>
      <p className="text-sm text-fg tabular" data-testid="queue-need-grams">
        Needs {formatGrams(n.neededG)} <span className="muted">({formatGrams(n.grams)} + margin)</span>
      </p>
      <p className="muted text-xs">for {n.shares.map((s) => `${s.name} × ${s.times}`).join(", ")}</p>
      <p className="text-sm text-fg tabular" data-testid="queue-need-stock">
        In stock {formatGrams(n.stockG)} in {n.spools} {n.spools === 1 ? "spool" : "spools"}
        {n.loadedG > 0 ? <span className="muted"> · {formatGrams(n.loadedG)} loaded in printers</span> : <span className="muted"> · none loaded</span>}
      </p>
      {n.otherG > 0 ? (
        <p className="muted text-xs" data-testid="queue-need-other">
          + {formatGrams(n.otherG)} of the same type and color ({n.otherBrands.join(", ")})
        </p>
      ) : null}
      {buy ? (
        <p className="text-sm text-fg" data-testid="queue-need-buy">
          {buy}
        </p>
      ) : null}
    </li>
  );
}
