import { ChevronRight, ListOrdered } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { GlideList } from "@/components/motion/glide-list";
import { spoolScene } from "@/components/pictures/specs";
import { PrintEnglish } from "@/components/print-english";
import { FilamentColors } from "@/components/prints/filament-band";
import { NeedGauge } from "@/components/prints/need-gauge";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { StudioView } from "@/components/studio/studio-view";
import { cleanHexes, Swatch, SwatchHex } from "@/components/swatch";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Section } from "@/components/ui/section";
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
import { AddMissingButton, AddModelForm, ClearPrintedButton, DoneItemControls, QueueItemActions } from "./queue-controls";

export const metadata: Metadata = { title: "Print queue" };

const marginPct = `${Math.round(FIT_MARGIN_RATE * 100)} %`;
/** So many printed models stay in sight; more are folded away. */
const DONE_IN_SIGHT = 3;

export default function QueuePage() {
  return (
    <div className="max-w-3xl">
      <PageHeader title="Print queue" className="mb-3" />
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
    <div className="prints-queue">
      {screen.open.length === 0 ? (
        <EmptyState
          icon={ListOrdered}
          title="Nothing queued"
          description="Add models you printed before, here or with Add to queue on Prints by model, Will it fit? or a print's page."
          actions={
            <Link href="/prints/models" className={buttonVariants()}>
              Prints by model
            </Link>
          }
        />
      ) : (
        <Section title="Up next" count={screen.open.length}>
          <GlideList as="ol" className="rows rows-closed" data-testid="queue-items">
            {screen.open.map((item, i) => (
              <OpenItem key={item.id} item={item} index={i} isLast={i === screen.open.length - 1} names={names} />
            ))}
          </GlideList>
          <p className="caption mt-3">A print of a queued model that finishes on a synced printer counts by itself. Tap Printed for prints SPOOLROOM doesn&rsquo;t see.</p>
        </Section>
      )}

      {screen.open.length ? <Totals totals={screen.totals} /> : null}

      <Section title="Add a model">
        {models.length === 0 ? <p className="caption">Models show up here once a synced printer has printed them.</p> : <AddModelForm models={models} main={screen.totals.shortCount === 0} />}
      </Section>

      {screen.done.length ? <DoneItems items={screen.done} /> : null}
    </div>
  );
}

function OpenItem({ item, index, isLast, names }: { item: QueueItemView; index: number; isLast: boolean; names: AttributionNames }) {
  const fitHref = `/prints/fit?model=${encodeURIComponent(item.key)}`;
  return (
    <li data-testid="queue-item">
      <div className="prints-queue-item">
        <span className="prints-queue-number" aria-hidden="true">
          {index + 1}
        </span>
        <div className="min-w-0">
          <h3 className="row-title" data-testid="queue-item-name">
            {item.name}
            <PrintEnglish english={item.englishName} />
          </h3>
          {item.note ? <p className="row-sub">{item.note}</p> : null}
          <p className="prints-verdict mt-1" data-testid="queue-item-left">
            {leftText(item.left)}
          </p>
        </div>
        <QueueItemActions id={item.id} name={item.name} fitHref={fitHref} isFirst={index === 0} isLast={isLast} left={item.left} note={item.note} autoCount={item.autoCount} />
        <div className="prints-queue-more">
          <ItemFilament item={item} />
          <CountedText item={item} />
          <p className="caption flex flex-wrap items-center gap-x-3">
            {names.show ? <span>Added by {attributionName(names, item.createdByMemberId)}</span> : null}
            <Link href={fitHref} className="link hidden lg:inline">
              Will it fit?<span className="sr-only"> {item.name}</span>
            </Link>
          </p>
        </div>
      </div>
    </li>
  );
}

function ItemFilament({ item }: { item: QueueItemView }) {
  if (item.ref === "ok") {
    return (
      <>
        <FilamentColors
          label={`Filament for ${item.name}`}
          grams={item.filaments.length > 1}
          max={6}
          colors={item.filaments.map((f) => ({ key: f.key, name: f.swatchName, hex: f.swatchHex, grams: f.grams }))}
        />
        <p className="caption" data-testid="queue-item-grams">
          {formatGrams(item.gramsPerPrint ?? 0)} per print
          {item.referenceJobId !== null ? (
            <>
              , from the{" "}
              <Link href={`/prints/${item.referenceJobId}`} className="link">
                last finished print
              </Link>
            </>
          ) : null}
        </p>
      </>
    );
  }
  const text =
    item.ref === "waiting"
      ? "Grams not known yet: the last finished print is still waiting for its grams from Bambu Cloud."
      : item.ref === "not_finished"
        ? "Grams not known: not printed to the end yet."
        : "Grams not known: no print of this model in the history any more.";
  return (
    <p className="caption" data-testid="queue-item-unknown">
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
    <p className="caption" data-testid="queue-item-counted">
      {parts.join(" · ")}
    </p>
  );
}

function DoneItems({ items }: { items: readonly QueueItemView[] }) {
  return (
    <section aria-labelledby="queue-done-title" data-testid="queue-done">
      <details className="prints-fold" open={items.length <= DONE_IN_SIGHT}>
        <summary>
          <h2 id="queue-done-title" className="section-title">
            Printed
          </h2>
          <span className="section-count">{items.length}</span>
          <ChevronRight className="row-chevron" aria-hidden="true" />
        </summary>
        <ul className="rows rows-closed">
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2" data-testid="queue-done-item">
              <div className="min-w-[min(9rem,100%)] flex-1">
                <p className="row-title">
                  {item.name}
                  <PrintEnglish english={item.englishName} />
                </p>
                <CountedText item={item} />
              </div>
              <DoneItemControls id={item.id} name={item.name} />
            </li>
          ))}
        </ul>
        <ClearPrintedButton count={items.length} />
      </details>
    </section>
  );
}

function Totals({ totals }: { totals: QueueTotals }) {
  const nothing = totals.needs.length === 0 && totals.checkByHand.length === 0;
  return (
    <Section title="Filament for the queue" data-testid="queue-totals" action={totals.needs.length ? <span className="prints-verdict">{formatGrams(totals.neededG)}</span> : null}>
      {nothing && totals.gramsUnknown.length ? <p className="caption">No grams known for the queued models yet.</p> : null}
      {totals.needs.length ? (
        <ul className="rows">
          {totals.needs.map((n) => (
            <NeedRow key={n.key} n={n} />
          ))}
        </ul>
      ) : null}
      {totals.shortCount > 0 ? (
        <div className="mt-2">
          <AddMissingButton />
        </div>
      ) : totals.needs.length ? (
        <p className="prints-verdict border-t border-line pt-3" data-testid="queue-all-covered">
          Your stock covers the whole queue.
        </p>
      ) : null}
      {totals.checkByHand.length ? (
        <div className="mt-6" data-testid="queue-check-by-hand">
          <h3 className="row-title">Check by hand</h3>
          <p className="caption">Not tied to a spool in the last finished print, so the color isn&rsquo;t known.</p>
          <ul className="mt-2 flex flex-col gap-2">
            {totals.checkByHand.map((c, i) => (
              <li key={`${c.itemId}-${i}`} className="flex flex-wrap items-center gap-x-2">
                <Swatch name={c.swatchName} hex={c.swatchHex} size="xs" layout="inline" wrap />
                <span className="caption">
                  {formatGrams(c.grams)} for {c.name} ({c.slotLabels.join(", ")})
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {totals.gramsUnknown.length ? (
        <div className="mt-6" data-testid="queue-grams-unknown">
          <h3 className="row-title">Grams not known</h3>
          <p className="caption">
            {totals.gramsUnknown.map((g) => g.name).join(", ")}: no finished print with grams yet, so {totals.gramsUnknown.length === 1 ? "it isn’t" : "they aren’t"} in the totals.
          </p>
        </div>
      ) : null}
      {totals.needs.length ? (
        <p className="caption mt-4">
          Times to print × the grams of each model&rsquo;s last finished print, +{marginPct} margin (at least {FIT_MARGIN_MIN_G} g) on each filament. Stock counts sealed, open and
          loaded spools; grams left are SPOOLROOM&rsquo;s estimate.
        </p>
      ) : null}
    </Section>
  );
}

function NeedRow({ n }: { n: QueueNeed }) {
  const title = spoolProductTitle(n.filament);
  const type = needTypeLabel(n.filament, title);
  const buy = toBuyText(n);
  const short = n.shortG > 0;
  const hexes = cleanHexes(n.swatchHex);
  return (
    <li className="prints-need" data-testid="queue-need">
      <StudioView
        scene={spoolScene(
          { storeHex: hexes[0] ?? null, colorHexes: hexes, format: "spool", line: n.filament.line, material: n.filament.material, remainingG: n.stockG, initialNetG: n.netWeightG },
          { zoom: 3.6 },
        )}
        className="prints-need-spool"
      />
      <div className="min-w-0">
        <div className="prints-need-head">
          <p className="row-title">{n.swatchName}</p>
          <p className="prints-verdict" data-hot={short || undefined} data-testid="queue-need-verdict">
            {short ? `Short by ${formatGrams(n.shortG)}` : "Enough"}
          </p>
        </div>
        <div className="prints-need-head">
          <SwatchHex name={n.swatchName} hex={n.swatchHex} />
          {buy ? (
            <p className="prints-need-text prints-strongly" data-testid="queue-need-buy">
              {buy}
            </p>
          ) : null}
        </div>
        <NeedGauge haveG={n.stockG + n.otherG} needG={n.neededG} hex={n.swatchHex} />
        <p className="prints-need-text prints-strongly" data-testid="queue-need-grams">
          Needs {formatGrams(n.neededG)} <span className="font-normal text-fg-2">({formatGrams(n.grams)} + margin)</span>
        </p>
        <p className="prints-need-text" data-testid="queue-need-stock">
          In stock {formatGrams(n.stockG)} in {n.spools} {n.spools === 1 ? "spool" : "spools"}
          {n.loadedG > 0 ? ` · ${formatGrams(n.loadedG)} loaded in printers` : " · none loaded"}
        </p>
        {n.otherG > 0 ? (
          <p className="prints-need-text" data-testid="queue-need-other">
            + {formatGrams(n.otherG)} of the same type and color ({n.otherBrands.join(", ")})
          </p>
        ) : null}
        <p className="prints-need-text">
          {title}
          {type ? ` · ${type}` : ""}, for {n.shares.map((x) => `${x.name} × ${x.times}`).join(", ")}
        </p>
      </div>
    </li>
  );
}
