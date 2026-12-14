import { ChevronRight, ClipboardList, Droplets, ListOrdered, PackageOpen, Plus, ScanLine, Wrench } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { getDb } from "@/db/client";
import type { SpoolStatus } from "@/db/schema/inventory";
import { pickerSwatchHex } from "@/lib/inventory/product-search";
import { ScanLink } from "@/components/scan-flow/scan-link";
import { Swatch } from "@/components/swatch";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Pill } from "@/components/ui/status-pill";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { attributionName, attributionNames, type AttributionNames } from "@/lib/auth/household";
import { requireSession } from "@/lib/auth/session";
import { askOwnerText, isOwnerActor } from "@/lib/auth/actor";
import { canLoadSampleData, sampleDataStatus } from "@/lib/sample-data/service";
import { LoadSampleForm } from "@/components/sample-data/sample-data-forms";
import { SampleBanner } from "@/components/sample-data/sample-banner";
import { SpoolCardBody } from "@/components/spool-card";
import { productPictures } from "@/lib/pictures/service";
import type { PictureRef } from "@/lib/pictures/types";
import { formatGrams, formatKg, formatMoney } from "@/lib/format";
import { capitalize, daysLeftText, ruleDaysText } from "@/lib/forecast/logic";
import { getOwnerDisplayName, getSettings } from "@/lib/inventory/settings";
import { homeSummary, type HomeSummary, type StapleItem } from "@/lib/inventory/summary";
import type { StapleGroupItem } from "@/lib/inventory/staple-groups";
import { onSaleProductIds } from "@/lib/sale-watch/service";
import { HomeAmsStrip } from "@/components/printer-sync/home-ams-strip";
import { bannerViewer, syncBanners, type BannerViewer, type SyncBanner } from "@/components/printer-sync/printer-sync-logic";
import { getPrinterSyncStatus } from "@/lib/printer-sync/status";
import { getHomeStripView, type HomeStripView } from "@/lib/printer-sync/view";
import { formatHours } from "@/lib/accessories/hours-math";
import { openNozzleChecks } from "@/lib/accessories/nozzle";
import { reorderAlerts } from "@/lib/accessories/service";
import { dueSummary } from "@/lib/maintenance/service";
import { DryingFlag, type DryingFlagContext } from "@/components/drying/drying-flag";
import { DryingProgress } from "@/components/drying/drying-progress";
import { spoolSwatchHex } from "@/components/spool-card";
import { dryingCardContext, listRunningSessions, needsDrying, type DryingSessionView, dryingClock } from "@/lib/drying/service";
import { PrintEnglish } from "@/components/print-english";
import { leftText } from "@/lib/print-queue/logic";
import { loadUpNext, type UpNext } from "@/lib/print-queue/service";

export const metadata: Metadata = { title: "Home" };

export default function HomePage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <HomeData />
    </Suspense>
  );
}

async function HomeData() {
  const session = await requireSession();
  await connection();
  const db = getDb();
  const summary = homeSummary(db);
  const printers = homePrinters(db, bannerViewer(session.actor, getOwnerDisplayName(db)));
  const upkeep = homeUpkeep(db);
  const isOwner = isOwnerActor(session.actor);
  if (summary.totalSpools === 0) {
    return <FirstRun printers={printers} upkeep={upkeep} offerSample={isOwner && canLoadSampleData(db)} />;
  }
  const sample = sampleDataStatus(db).loaded ? { isOwner, askOwner: askOwnerText(getOwnerDisplayName(db), "remove it in Settings") } : null;
  const now = dryingClock();
  const dryingCtx = dryingCardContext(db, now);
  const drying: HomeDrying = { running: listRunningSessions(db), needs: needsDrying(db, now).length, now };
  return (
    <Dashboard
      sample={sample}
      upkeep={upkeep}
      drying={drying}
      upNext={loadUpNext(db)}
      dryingCtx={dryingCtx}
      summary={summary}
      currency={getSettings(db).currency}
      names={attributionNames(db, getOwnerDisplayName(db))}
      printers={printers}
      // One query for the recent spools' pictures (own or official); the rest draw their spool.
      pictures={productPictures(db, summary.recentSpools.map((s) => s.productId))}
      // Staples whose store price dropped at the last daily check (one query; src/lib/sale-watch).
      onSale={onSaleProductIds(db, now)}
    />
  );
}

/** The AMS strip when printer sync has printers (account connected or printers set up), else null. */
function homePrinters(db: ReturnType<typeof getDb>, viewer: BannerViewer): HomePrinters {
  const strip = getHomeStripView(db);
  if (strip.printers.length === 0) return null;
  const now = Date.now();
  return { strip, banners: syncBanners(getPrinterSyncStatus(db, { now }), now, viewer) };
}

type HomeUpkeep = {
  due: ReturnType<typeof dueSummary>;
  reorder: ReturnType<typeof reorderAlerts>;
  nozzleChecks: number;
} | null;

/** Maintenance due or overdue, hotends / plates to reorder, nozzle questions; null when all is quiet. */
function homeUpkeep(db: ReturnType<typeof getDb>): HomeUpkeep {
  const now = Date.now();
  const due = dueSummary(db, now);
  const reorder = reorderAlerts(db, now);
  const nozzleChecks = openNozzleChecks(db).length;
  if (due.items.length === 0 && reorder.length === 0 && nozzleChecks === 0) return null;
  return { due, reorder, nozzleChecks };
}

/* --------------------------------------------------------------- first run */

type ProductPictureMap = ReadonlyMap<number, PictureRef>;

function FirstRun({ printers, upkeep, offerSample }: { printers: HomePrinters; upkeep: HomeUpkeep; offerSample: boolean }) {
  return (
    <>
      {/* No header actions while empty: the card below holds the next steps. */}
      <PageHeader title="Home" />

      {/*
        First run: the next step leads the page. The stat tiles (in stock,
        open, loaded, spend) are left out until there are spools to count, so a
        new account never opens on a row of empty values.
      */}
      <div className="grid gap-4 md:grid-cols-3">
        <Card className="md:col-span-2" aria-labelledby="home-get-started">
          <EmptyState
            titleId="home-get-started"
            icon={PackageOpen}
            title="No spools yet — scan your first box"
            description="Point the camera at the barcode on a filament box, or count the spools you already own in one go."
            actions={
              <>
                {/* Opens the scanner overlay in place (a link to /scan until hydrated). */}
                <ScanLink className={buttonVariants({ variant: "primary" })}>
                  <ScanLine className="size-[1.125rem]" aria-hidden="true" />
                  Scan a box
                </ScanLink>
                <Link href="/inventory/count" className={buttonVariants({ variant: "secondary" })}>
                  <ClipboardList className="size-[1.125rem]" aria-hidden="true" />
                  Count spools you already own
                </Link>
                <Link href="/inventory/new" className="link inline-flex min-h-11 items-center text-sm lg:min-h-0">
                  Add one manually
                </Link>
              </>
            }
          />
          {offerSample ? (
            <div className="flex flex-col items-center gap-2 border-t border-line px-4 py-5 text-center" data-testid="sample-offer">
              <p className="muted max-w-sm text-sm leading-relaxed">
                Just looking around? Load a made-up household of spools, orders, printers and history to see every screen working. One tap removes it again.
              </p>
              <LoadSampleForm />
            </div>
          ) : null}
        </Card>

        <div className="flex flex-col gap-4">
          <UpkeepCard upkeep={upkeep} />
          <QuietCard title="Staples">
            A staple is a filament you always want on the shelf. Mark one on its Catalog page and this card shows what you have, with
            the low ones first.
          </QuietCard>
          <QuietCard title="On hand by material">Grams remaining per material appear once spools are added.</QuietCard>
          <PrintersCard printers={printers} />
        </div>
      </div>
    </>
  );
}

/* --------------------------------------------------------------- dashboard */

const TILES: { status: SpoolStatus; label: string; hint: string }[] = [
  { status: "sealed", label: "In stock", hint: "sealed" },
  { status: "open", label: "Open", hint: "on the shelf" },
  { status: "loaded", label: "Loaded", hint: "in a printer" },
];

function Dashboard({
  sample,
  upkeep,
  drying,
  upNext,
  dryingCtx,
  summary,
  currency,
  names,
  printers,
  pictures,
  onSale,
}: {
  upNext: UpNext | null;
  sample: { isOwner: boolean; askOwner: string } | null;
  upkeep: HomeUpkeep;
  drying: HomeDrying;
  dryingCtx: DryingFlagContext;
  summary: HomeSummary;
  currency: string;
  names: AttributionNames;
  printers: HomePrinters;
  pictures: ProductPictureMap;
  onSale: ReadonlySet<number>;
}) {
  return (
    <>
      <PageHeader
        title="Home"
        actions={
          <Link href="/inventory/new" className={buttonVariants({ size: "sm" })}>
            <Plus className="size-4" aria-hidden="true" />
            Add spools
          </Link>
        }
      />

      {sample ? <SampleBanner isOwner={sample.isOwner} askOwner={sample.askOwner} /> : null}

      <ul aria-label="Spool counts" className="mb-4 grid grid-cols-2 gap-3 lg:mb-5 lg:grid-cols-4">
        {TILES.map((tile) => (
          <li key={tile.status}>
            <StatTile
              href={`/inventory?status=${tile.status}`}
              label={tile.label}
              value={String(summary.counts[tile.status])}
              hint={tile.hint}
            />
          </li>
        ))}
        <li>
          <StatTile
            href="/purchases"
            label="Spend this month"
            value={formatMoney(summary.spendThisMonthCents, currency)}
            hint="purchases and priced spools"
          />
        </li>
      </ul>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-4 lg:col-span-2">
          <RecentSpools summary={summary} names={names} pictures={pictures} drying={dryingCtx} />
          <MaterialsCard summary={summary} />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <DryingCard drying={drying} />
          <UpkeepCard upkeep={upkeep} />
          <UpNextCard upNext={upNext} />
          <StaplesCard summary={summary} onSale={onSale} />
          <PrintersCard printers={printers} />
          <Card>
            <CardTitle>Counting spools you already own?</CardTitle>
            <p className="muted mt-1 text-sm leading-relaxed">
              Starting inventory mode adds them in a couple of taps each.
            </p>
            <Link href="/inventory/count" className="link mt-2 inline-flex min-h-11 items-center gap-0.5 text-sm lg:min-h-0">
              Count spools
              <ChevronRight className="size-4" aria-hidden="true" />
            </Link>
          </Card>
        </div>
      </div>
    </>
  );
}

function StatTile({ href, label, value, hint }: { href: string; label: string; value: string; hint: string }) {
  return (
    <Link
      href={href}
      // min-w-0 + anywhere-wrap: at 200% text a money value like "$60.00" wraps instead of widening the page.
      className="surface flex h-full min-w-0 flex-col gap-1 p-4 [overflow-wrap:anywhere] transition-colors duration-150 ease-out hover:bg-hover active:bg-press"
    >
      <span className="text-sm font-medium text-fg-2">{label}</span>
      <span className="text-2xl leading-8 font-semibold tracking-[-0.02em] text-fg tabular">{value}</span>
      <span className="muted text-xs">{hint}</span>
    </Link>
  );
}

function RecentSpools({
  summary,
  names,
  pictures,
  drying,
}: {
  summary: HomeSummary;
  names: AttributionNames;
  pictures: ProductPictureMap;
  drying: DryingFlagContext;
}) {
  return (
    <Card aria-labelledby="home-recent">
      <CardHeader>
        <CardTitle id="home-recent">Recently added</CardTitle>
        <Link href="/inventory" className="link inline-flex min-h-11 items-center gap-0.5 text-sm lg:min-h-0">
          All spools
          <ChevronRight className="size-4" aria-hidden="true" />
        </Link>
      </CardHeader>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {summary.recentSpools.map((s) => (
          <li key={s.id}>
            <Link
              href={`/inventory/${s.code}`}
              className="surface-raised flex h-full p-3 transition-colors duration-150 ease-out hover:bg-hover active:bg-press"
            >
              <SpoolCardBody
                spool={s}
                picture={pictures.get(s.productId)}
                className="w-full"
                flag={<DryingFlag spool={s} ctx={drying} />}
                meta={
                  names.show ? (
                    <span data-testid="recent-added-by">Added by {attributionName(names, s.createdByMemberId)}</span>
                  ) : null
                }
              />
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function MaterialsCard({ summary }: { summary: HomeSummary }) {
  const rows = summary.gramsByMaterial;
  const max = rows.reduce((m, r) => Math.max(m, r.grams), 0);
  const total = rows.reduce((sum, r) => sum + r.grams, 0);
  return (
    <Card aria-labelledby="home-materials">
      <CardHeader>
        <CardTitle id="home-materials">On hand by material</CardTitle>
        {rows.length > 0 ? <span className="muted text-sm tabular">{formatKg(total)} total</span> : null}
      </CardHeader>
      {rows.length === 0 ? (
        <p className="muted text-sm">No sealed, open or loaded spools right now.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((r) => (
            <li key={r.material}>
              <Link
                href={`/inventory?material=${encodeURIComponent(r.material)}`}
                className="-mx-2 flex flex-col gap-1.5 rounded-md px-2 py-1.5 transition-colors duration-150 ease-out hover:bg-hover"
              >
                <span className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="font-medium text-fg">{r.material}</span>
                  <span className="text-fg-2 tabular">
                    {r.grams >= 10_000 ? formatKg(r.grams) : formatGrams(r.grams)}
                    <span className="muted">
                      {" "}
                      · {r.spools} {r.spools === 1 ? "spool" : "spools"}
                    </span>
                  </span>
                </span>
                {/* Neutral bar: material isn't a color, and filament color only ever shows in swatches. */}
                <span className="block h-1.5 overflow-hidden rounded-full bg-sunken" aria-hidden="true">
                  <span
                    className="block h-full rounded-full bg-fg-muted"
                    style={{ width: `${max > 0 ? Math.max(2, Math.round((r.grams / max) * 100)) : 0}%` }}
                  />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Link href="/stats" className="link mt-2 inline-flex min-h-11 items-center gap-0.5 text-sm lg:min-h-0" data-testid="home-stats-link">
        Use and spend over time
        <ChevronRight className="size-4" aria-hidden="true" />
      </Link>
    </Card>
  );
}

/** How many stocked staples show before "Show N more" (low ones always show). */
const STAPLES_SHOWN = 6;

/** A product staple or an any-brand staple (type + color across brands), as one row on Home. */
type StapleEntry = { kind: "product"; key: string; item: StapleItem } | { kind: "group"; key: string; item: StapleGroupItem };

/** Product staples and any-brand staples mixed: low first (fewest sealed first), then by label. */
function stapleEntries(summary: HomeSummary): StapleEntry[] {
  const entries: StapleEntry[] = [
    ...summary.staples.map((item): StapleEntry => ({ kind: "product", key: `p${item.productId}`, item })),
    ...summary.stapleGroups.map((item): StapleEntry => ({ kind: "group", key: `g${item.groupId}`, item })),
  ];
  return entries.sort(
    (a, b) =>
      Number(b.item.low) - Number(a.item.low) ||
      (a.item.low ? a.item.sealed - b.item.sealed : 0) ||
      a.item.label.localeCompare(b.item.label),
  );
}

function StapleEntryRow({ entry, onSale }: { entry: StapleEntry; onSale: ReadonlySet<number> }) {
  return entry.kind === "product" ? (
    <StapleRow item={entry.item} onSale={onSale.has(entry.item.productId)} />
  ) : (
    <StapleGroupRow item={entry.item} onSale={entry.item.suggested !== null && onSale.has(entry.item.suggested.productId)} />
  );
}

/** Every staple with what's on hand, low ones first (the owner, 2026-12-13); any-brand rules mixed in. */
function StaplesCard({ summary, onSale }: { summary: HomeSummary; onSale: ReadonlySet<number> }) {
  const staples = stapleEntries(summary);
  if (staples.length === 0) {
    return (
      <QuietCard title="Staples">
        A staple is a filament you always want on the shelf. Mark one on its Catalog page (keep at least N sealed, or remind me
        under N grams), or{" "}
        <Link href="/staples/new" className="link">
          keep any brand of a type and color stocked
        </Link>
        , and this card tracks what you have.
      </QuietCard>
    );
  }
  const low = staples.filter((s) => s.item.low);
  const stocked = staples.filter((s) => !s.item.low);
  const shown = stocked.slice(0, Math.max(0, STAPLES_SHOWN - low.length));
  const rest = stocked.slice(shown.length);
  return (
    <Card aria-labelledby="home-staples" data-testid="home-staples">
      <CardHeader className="mb-1">
        <CardTitle id="home-staples">Staples</CardTitle>
        {low.length > 0 ? (
          <Link href="/shopping" className="link inline-flex min-h-11 items-center gap-0.5 text-sm lg:min-h-0">
            Shopping list
            <ChevronRight className="size-4" aria-hidden="true" />
          </Link>
        ) : null}
      </CardHeader>
      <p className="muted mb-2 text-sm tabular">
        {low.length > 0 ? `${low.length} low · ${stocked.length} stocked` : `All ${stocked.length} stocked`}
      </p>
      {low.length > 0 ? (
        <Link
          href={`/reorder?product=${[...new Set(low.map((e) => (e.kind === "product" ? e.item.productId : e.item.suggested?.productId)).filter((id): id is number => typeof id === "number"))].slice(0, 100).join(",")}`}
          className={buttonVariants({ variant: "secondary", size: "sm", className: "mb-2" })}
          data-testid="home-reorder"
        >
          Reorder
        </Link>
      ) : null}
      <ul className="flex flex-col divide-y divide-line">
        {[...low, ...shown].map((e) => (
          <StapleEntryRow key={e.key} entry={e} onSale={onSale} />
        ))}
      </ul>
      {rest.length > 0 ? (
        <details className="group">
          <summary className="link mt-1 inline-flex min-h-11 cursor-pointer list-none items-center gap-0.5 text-sm lg:min-h-0">
            <span className="group-open:hidden">Show {rest.length} more</span>
            <span className="hidden group-open:inline">Show fewer</span>
          </summary>
          <ul className="flex flex-col divide-y divide-line">
            {rest.map((e) => (
              <StapleEntryRow key={e.key} entry={e} onSale={onSale} />
            ))}
          </ul>
        </details>
      ) : null}
      <Link href="/staples/new" className="link mt-1 inline-flex min-h-11 items-center gap-0.5 text-sm lg:min-h-0" data-testid="home-staples-any-brand">
        Keep any brand of a type and color
        <ChevronRight className="size-4" aria-hidden="true" />
      </Link>
    </Card>
  );
}

function StapleLimits({ minSealed, minGrams, minDays }: { minSealed: number; minGrams: number | null; minDays?: number | null }) {
  const limits = [
    minSealed > 0 ? `keep ${minSealed}` : null,
    minGrams !== null ? `under ${formatGrams(minGrams)}` : null,
    minDays != null && minDays > 0 ? `under ${ruleDaysText(minDays)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return limits ? <span className="text-xs text-fg-muted">Rule: {limits}</span> : null;
}

/** "About 3 weeks left" at the recent pace; nothing when there is not enough history yet (never a guess). */
function StapleForecast({ item: p }: { item: StapleItem | StapleGroupItem }) {
  if (p.forecast.daysLeft === null) return null;
  return (
    <span className={p.daysLow ? "text-xs font-medium text-warning tabular" : "text-xs text-fg-2 tabular"} data-testid="staple-forecast">
      {capitalize(daysLeftText(p.forecast.daysLeft))}
    </span>
  );
}

function StapleStockFigures({ item: p, onSale }: { item: StapleItem | StapleGroupItem; onSale: boolean }) {
  return (
    <span className="flex shrink-0 flex-col items-end gap-0.5 text-right text-xs text-fg-muted tabular">
      {p.low ? <Pill tone="amber">Low</Pill> : null}
      {onSale ? (
        <span data-testid="staple-on-sale">
          <Pill tone="green">On sale</Pill>
        </span>
      ) : null}
      <span className={p.sealedLow ? "font-medium text-warning" : undefined}>
        {p.sealed} sealed{p.inUse > 0 ? ` · ${p.inUse} in use` : ""}
      </span>
      <span className={p.gramsLow ? "font-medium text-warning" : undefined}>{formatGrams(Math.floor(p.remainingG))}</span>
      {p.ordered > 0 ? <span>{p.ordered} on order</span> : null}
    </span>
  );
}

/** "PLA Matte Charcoal · any brand", with the swatch of the product bought last (name and hex shown). */
function StapleGroupRow({ item: g, onSale }: { item: StapleGroupItem; onSale: boolean }) {
  return (
    <li data-testid={`home-staple-group-${g.groupId}`}>
      <Link
        href={`/staples/${g.groupId}`}
        className="-mx-2 flex min-h-11 items-center justify-between gap-3 rounded-md px-2 py-2.5 transition-colors duration-150 ease-out hover:bg-hover"
      >
        <span className="flex min-w-0 flex-col gap-1">
          <span className="text-sm font-medium text-fg">
            {g.typeLabel} {g.colorLabel} <span className="font-normal text-fg-muted">· any brand</span>
          </span>
          <Swatch name={g.suggested?.colorName ?? g.colorLabel} hex={g.suggested?.swatchHex ?? null} size="sm" layout="inline" />
          <StapleLimits minSealed={g.minSealed} minGrams={g.minGrams} minDays={g.minDays} />
          <StapleForecast item={g} />
        </span>
        <StapleStockFigures item={g} onSale={onSale} />
      </Link>
    </li>
  );
}

function StapleRow({ item: p, onSale }: { item: StapleItem; onSale: boolean }) {
  return (
    <li data-testid={`home-staple-${p.productId}`}>
      <Link
        href={`/catalog/${p.productId}`}
        className="-mx-2 flex min-h-11 items-center justify-between gap-3 rounded-md px-2 py-2.5 transition-colors duration-150 ease-out hover:bg-hover"
      >
        <span className="flex min-w-0 flex-col gap-1">
          <span className="truncate text-sm font-medium text-fg">
            {p.brandName} {p.line?.trim() || p.material}
          </span>
          <Swatch name={p.colorName} hex={pickerSwatchHex(p)} size="sm" layout="inline" />
          <StapleLimits minSealed={p.minSealed} minGrams={p.minGrams} minDays={p.minDays} />
          <StapleForecast item={p} />
        </span>
        <StapleStockFigures item={p} onSale={onSale} />
      </Link>
    </li>
  );
}

/** Shown only when something needs doing: maintenance, a hotend / plate to reorder, a nozzle question. */
type HomeDrying = { running: DryingSessionView[]; needs: number; now: number };

/** Sessions in the dryer now (progress and spools), and how many open spools need drying. Hidden when both are quiet. */
function DryingCard({ drying }: { drying: HomeDrying }) {
  const { running, needs, now } = drying;
  if (running.length === 0 && needs === 0) return null;
  return (
    <Card aria-labelledby="home-drying" data-testid="home-drying">
      <CardHeader className="mb-2">
        <CardTitle id="home-drying" className="flex items-center gap-2">
          <Droplets className="size-4 text-fg-muted" aria-hidden="true" />
          {running.length > 0 ? "Drying now" : "Drying"}
        </CardTitle>
        <Link href="/drying" className="link inline-flex min-h-11 items-center gap-0.5 text-sm lg:min-h-0">
          Drying log
          <ChevronRight className="size-4" aria-hidden="true" />
        </Link>
      </CardHeader>
      {running.length > 0 ? (
        <ul className="flex flex-col divide-y divide-line">
          {running.map((session) => (
            <li key={session.id} className="flex flex-col gap-1.5 py-2 first:pt-0">
              <DryingProgress startedAt={session.startedAt} plannedMinutes={session.plannedMinutes} serverNow={now} className="text-sm font-medium text-fg" />
              <ul className="flex flex-col gap-1">
                {session.spools.map((sp) => (
                  <li key={sp.id} className="flex min-w-0 items-center gap-2">
                    <Link href={`/inventory/${sp.code}`} className="link mono shrink-0 text-xs">
                      {sp.code}
                    </Link>
                    <Swatch name={sp.colorName} hex={spoolSwatchHex(sp)} size="sm" layout="inline" wrap />
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      ) : null}
      {needs > 0 ? (
        <Link href="/drying" className="link mt-1 flex min-h-11 items-center text-sm lg:min-h-0" data-testid="home-needs-drying">
          {needs} open spool{needs === 1 ? " needs" : "s need"} drying
        </Link>
      ) : null}
    </Card>
  );
}

/** The print queue's first items; nothing when the queue is empty. */
function UpNextCard({ upNext }: { upNext: UpNext | null }) {
  if (!upNext) return null;
  return (
    <Card aria-labelledby="home-up-next" data-testid="home-up-next">
      <CardHeader className="mb-2">
        <CardTitle id="home-up-next" className="flex items-center gap-2">
          <ListOrdered className="size-4 text-fg-muted" aria-hidden="true" />
          Up next
        </CardTitle>
        <Link href="/queue" className="link inline-flex min-h-11 items-center gap-0.5 text-sm lg:min-h-0">
          Print queue
          <ChevronRight className="size-4" aria-hidden="true" />
        </Link>
      </CardHeader>
      <ol className="flex flex-col gap-1.5">
        {upNext.items.map((item) => (
          <li key={item.id} className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 break-words text-fg">
              {item.name}
              <PrintEnglish english={item.englishName} className="font-normal" />
            </span>
            <span className="muted shrink-0 text-xs tabular">{leftText(item.left)}</span>
          </li>
        ))}
      </ol>
      {upNext.open > upNext.items.length ? (
        <p className="muted mt-2 text-xs">and {upNext.open - upNext.items.length} more</p>
      ) : null}
    </Card>
  );
}

function UpkeepCard({ upkeep }: { upkeep: HomeUpkeep }) {
  if (!upkeep) return null;
  const { due, reorder, nozzleChecks } = upkeep;
  const shown = due.items.slice(0, 4);
  return (
    <Card aria-labelledby="home-upkeep" data-testid="home-upkeep">
      <CardHeader className="mb-2">
        <CardTitle id="home-upkeep" className="flex items-center gap-2">
          <Wrench className="size-4 text-warning" aria-hidden="true" />
          Printer upkeep
        </CardTitle>
      </CardHeader>
      {shown.length > 0 ? (
        <ul className="flex flex-col divide-y divide-line">
          {shown.map((t) => (
            <li key={t.id}>
              <Link
                href="/maintenance"
                className="-mx-2 flex min-h-11 items-center justify-between gap-3 rounded-md px-2 py-2 transition-colors duration-150 ease-out hover:bg-hover"
              >
                <span className="min-w-0 text-sm">
                  <span className="block text-fg">{t.title}</span>
                  <span className="block text-xs text-fg-muted tabular">
                    {t.targetName} · {formatHours(t.usedHours)} of {formatHours(t.intervalHours)}
                  </span>
                </span>
                <Pill tone={t.state === "overdue" ? "amber" : "blue"}>{t.state === "overdue" ? "Overdue" : "Due soon"}</Pill>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {due.items.length > shown.length ? (
        <p className="muted mt-1 text-xs">and {due.items.length - shown.length} more</p>
      ) : null}
      {reorder.length > 0 ? (
        <Link href="/accessories" className="link mt-2 flex min-h-11 items-center text-sm lg:min-h-0">
          Reorder: {reorder.map((g) => g.title).join(", ")}
        </Link>
      ) : null}
      {nozzleChecks > 0 ? (
        <Link href="/printers" className="link mt-1 flex min-h-11 items-center text-sm lg:min-h-0">
          A printer reports a different nozzle. Which hotend is on it?
        </Link>
      ) : null}
    </Card>
  );
}

type HomePrinters = { strip: HomeStripView; banners: SyncBanner[] } | null;

/** The AMS strip once printer sync has printers; until then a pointer to Settings > Printers. */
function PrintersCard({ printers }: { printers: HomePrinters }) {
  if (printers) return <HomeAmsStrip strip={printers.strip} banners={printers.banners} />;
  return (
    <QuietCard title="Printers" href="/settings/printers" linkLabel="Connect in Settings">
      Printer sync is off. Connect your Bambu account to see what&rsquo;s loaded in each AMS slot.
    </QuietCard>
  );
}

/** Compact, text-only card for sections that have nothing to show yet. */
function QuietCard({
  title,
  children,
  href,
  linkLabel,
}: {
  title: string;
  children: ReactNode;
  href?: string;
  linkLabel?: string;
}) {
  return (
    <Card>
      <CardTitle>{title}</CardTitle>
      <p className="muted mt-1 text-sm leading-relaxed">{children}</p>
      {href && linkLabel ? (
        <Link href={href} className="link mt-2 inline-flex min-h-11 items-center gap-0.5 text-sm lg:min-h-0">
          {linkLabel}
          <ChevronRight className="size-4" aria-hidden="true" />
        </Link>
      ) : null}
    </Card>
  );
}
