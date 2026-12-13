import { ChartColumn } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { getDb } from "@/db/client";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { Swatch } from "@/components/swatch";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { FilterChips } from "@/components/ui/filter-chips";
import { PageHeader } from "@/components/ui/page-header";
import { requireSession } from "@/lib/auth/session";
import { formatGrams, formatKg, formatMoney } from "@/lib/format";
import { monthLabel, parseStatsRange, STATS_RANGE_LABELS, STATS_RANGES, type StatsRangeKey } from "@/lib/stats/range";
import type { PrintsSummary } from "@/lib/prints/service";
import { buildStats, type BrandCost, type MaterialUseByMonth, type SpendSeries, type StatsData, type TopColors } from "@/lib/stats/service";
import { ChartEmpty, ChartFigure, MonthAxis, MonthColumns, RowBar, SimpleTable } from "./_components/charts";

export const metadata: Metadata = { title: "Stats" };

export default function StatsPage({ searchParams }: PageProps<"/stats">) {
  return (
    <>
      <PageHeader title="Stats" description="Spend, filament used, cost per kg and favorite colors." />
      <Suspense fallback={<PageSkeleton />}>
        <StatsContent searchParams={searchParams} />
      </Suspense>
    </>
  );
}

async function StatsContent({ searchParams }: { searchParams: PageProps<"/stats">["searchParams"] }) {
  await requireSession();
  const rangeKey = parseStatsRange((await searchParams).range);
  await connection();
  const stats = buildStats(getDb(), rangeKey);
  if (stats.empty) {
    return (
      <Card>
        <EmptyState
          icon={ChartColumn}
          title="Not enough data yet"
          description="Spend per month, grams used by material and cost per kg appear as you add spools and weigh-ins."
        />
      </Card>
    );
  }
  return <StatsView stats={stats} />;
}

/** Grams under 10 kg as "812 g", above as "12.3 kg" (like Home). */
function grams(g: number): string {
  return g >= 10_000 ? formatKg(g) : formatGrams(g);
}

function rangeText(stats: StatsData): string {
  const m = stats.range.months;
  return m.length === 1 ? monthLabel(m[0], true) : `${monthLabel(m[0], true)} to ${monthLabel(m[m.length - 1], true)}`;
}

function StatsView({ stats }: { stats: StatsData }) {
  const s = stats.summary;
  return (
    <>
      <FilterChips
        label="Time range"
        className="mb-4"
        chips={STATS_RANGES.map((key: StatsRangeKey) => ({
          key,
          label: STATS_RANGE_LABELS[key],
          href: key === "12m" ? "/stats" : `/stats?range=${key}`,
          selected: key === stats.range.key,
        }))}
      />

      <ul aria-label="Summary" className="mb-4 grid grid-cols-2 gap-3 lg:mb-5 lg:grid-cols-4">
        <Tile testId="stat-spools" label="Spools on hand" value={String(s.spoolsOnHand)} hint="sealed, open and loaded" />
        <Tile testId="stat-kg" label="Filament on hand" value={formatKg(s.gramsOnHand)} hint="left on those spools" />
        <Tile
          testId="stat-spent"
          label="Spent this month"
          value={formatMoney(s.spentThisMonthCents, s.currency)}
          hint={`${formatMoney(s.spentThisYearCents, s.currency)} this year${s.otherCurrencies.length ? `, plus ${s.otherCurrencies.join(", ")}` : ""}`}
        />
        <Tile testId="stat-printed" label="Used this month" value={grams(s.printedThisMonthG)} hint="prints, weigh-ins and AMS" />
      </ul>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <SpendCard spend={stats.spend} stats={stats} />
        <MaterialsCard materials={stats.materials} stats={stats} />
        <BrandsCard brands={stats.brands} currency={s.currency} />
        <ColorsCard colors={stats.colors} />
        <PrintsCard stats={stats} />
      </div>
    </>
  );
}

function Tile({ label, value, hint, testId }: { label: string; value: string; hint: string; testId: string }) {
  return (
    <li className="surface flex h-full flex-col gap-1 p-4" data-testid={testId}>
      <span className="text-sm font-medium text-fg-2">{label}</span>
      <span className="text-2xl leading-8 font-semibold tracking-[-0.02em] text-fg tabular" data-testid={`${testId}-value`}>
        {value}
      </span>
      <span className="muted text-xs">{hint}</span>
    </li>
  );
}

/* ------------------------------------------------------------------- spend */

function SpendCard({ spend, stats }: { spend: SpendSeries[]; stats: StatsData }) {
  return (
    <Card aria-labelledby="stats-spend" data-testid="stats-spend">
      <CardHeader>
        <CardTitle id="stats-spend">Spend per month</CardTitle>
        {spend.length === 1 ? (
          <span className="muted text-sm tabular" data-testid="stats-spend-total">
            {formatMoney(spend[0].totalCents, spend[0].currency)} total
          </span>
        ) : null}
      </CardHeader>
      {spend.length === 0 ? (
        <ChartEmpty>
          No purchases or priced spools in this range.{" "}
          <Link href="/purchases" className="link">
            Purchases
          </Link>
        </ChartEmpty>
      ) : (
        <div className="flex flex-col gap-6">
          {spend.map((series) => (
            <SpendChart key={series.currency} series={series} stats={stats} labelled={spend.length > 1} />
          ))}
        </div>
      )}
    </Card>
  );
}

function SpendChart({ series, stats, labelled }: { series: SpendSeries; stats: StatsData; labelled: boolean }) {
  const money = (c: number) => formatMoney(c, series.currency);
  const max = series.months.reduce((m, p) => Math.max(m, p.cents), 0);
  const top = series.months.reduce((best, p) => (p.cents > best.cents ? p : best), series.months[0]);
  return (
    <div>
      {labelled ? (
        <p className="mb-2 text-sm font-medium text-fg-2">
          {series.currency} · {money(series.totalCents)} total
        </p>
      ) : null}
      <ChartFigure
        testId={`stats-spend-${series.currency}`}
        summary={`Spend per month in ${series.currency}, ${rangeText(stats)}: ${money(series.totalCents)} in total, most in ${monthLabel(top.month, true)} (${money(top.cents)}).`}
        table={
          <SimpleTable
            testId={`stats-spend-table-${series.currency}`}
            caption={`Spend per month in ${series.currency}`}
            head={[{ label: "Month" }, { label: "Spend", numeric: true }]}
            rows={series.months.map((m) => ({ key: m.month, cells: [monthLabel(m.month, true), money(m.cents)] }))}
          />
        }
      >
        <MonthColumns
          points={series.months.map((m) => ({ month: m.month, value: m.cents, text: money(m.cents) }))}
          max={max}
          maxText={money(max)}
        />
      </ChartFigure>
    </div>
  );
}

/* --------------------------------------------------------------- materials */

function MaterialsCard({ materials, stats }: { materials: MaterialUseByMonth; stats: StatsData }) {
  const max = materials.materials.reduce((m, mat) => Math.max(m, ...mat.months.map((p) => p.grams)), 0);
  const months = stats.range.months;
  return (
    <Card aria-labelledby="stats-materials" data-testid="stats-materials">
      <CardHeader>
        <CardTitle id="stats-materials">Used per month by material</CardTitle>
        {materials.totalG > 0 ? (
          <span className="muted text-sm tabular" data-testid="stats-materials-total">
            {grams(materials.totalG)} total
          </span>
        ) : null}
      </CardHeader>
      {materials.totalG === 0 ? (
        <ChartEmpty>No filament used in this range. Prints from your printers, weigh-ins and AMS readings show up here.</ChartEmpty>
      ) : (
        <ChartFigure
          testId="stats-materials-chart"
          summary={`Grams used per month by material, ${rangeText(stats)}: ${materials.materials.map((m) => `${m.material} ${grams(m.totalG)}`).join(", ")}.`}
          table={
            <SimpleTable
              testId="stats-materials-table"
              caption="Grams used per month by material"
              head={[{ label: "Month" }, ...materials.materials.map((m) => ({ label: m.material, numeric: true })), { label: "Total", numeric: true }]}
              rows={months.map((month, i) => ({
                key: month,
                cells: [
                  monthLabel(month, true),
                  ...materials.materials.map((m) => grams(m.months[i].grams)),
                  grams(materials.totals[i].grams),
                ],
              }))}
            />
          }
        >
          {/* Small multiples on one shared scale: one row per material, no colors to decode. */}
          <div className="flex flex-col gap-3">
            {materials.materials.map((m) => (
              <div key={m.material}>
                <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
                  <span className="font-medium text-fg">{m.material}</span>
                  <span className="text-fg-2 tabular">{grams(m.totalG)}</span>
                </div>
                <MonthColumns
                  points={m.months.map((p) => ({ month: p.month, value: p.grams, text: `${m.material} ${grams(p.grams)}` }))}
                  max={max}
                  heightClass="h-10"
                  showAxis={false}
                />
              </div>
            ))}
            <MonthAxis months={months} />
            <p className="muted text-xs">Rows share one scale; the tallest bar is {grams(max)}.</p>
          </div>
        </ChartFigure>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------------ brands */

function BrandsCard({ brands, currency }: { brands: BrandCost[]; currency: string }) {
  const max = brands.reduce((m, b) => (b.currency === currency ? Math.max(m, b.centsPerKg) : m), 0);
  return (
    <Card aria-labelledby="stats-brands" data-testid="stats-brands">
      <CardHeader>
        <CardTitle id="stats-brands">Cost per kg by brand</CardTitle>
      </CardHeader>
      {brands.length === 0 ? (
        <ChartEmpty>No priced spools bought in this range. Add prices or purchase totals to compare brands.</ChartEmpty>
      ) : (
        <>
          <ul className="flex flex-col gap-3">
            {brands.map((b) => (
              <li key={`${b.brandId}-${b.currency}`} className="flex flex-col gap-1.5" data-testid="stats-brand-row">
                <span className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate font-medium text-fg">{b.brandName}</span>
                  <span className="shrink-0 text-fg tabular" data-testid="stats-brand-cost">
                    {formatMoney(b.centsPerKg, b.currency)}/kg
                  </span>
                </span>
                <RowBar value={b.currency === currency ? b.centsPerKg : 0} max={max} />
                <span className="muted text-xs tabular">
                  {formatKg(b.grams)} bought · {b.spools} {b.spools === 1 ? "spool" : "spools"} · {formatMoney(b.cents, b.currency)}
                </span>
              </li>
            ))}
          </ul>
          <p className="muted mt-3 text-xs">Purchase totals (shipping and tax included) split over their spools; net filament weight.</p>
        </>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------------ colors */

function ColorsCard({ colors }: { colors: TopColors }) {
  const max = colors.colors.reduce((m, c) => Math.max(m, c.grams), 0);
  const more = colors.productCount - colors.colors.length;
  return (
    <Card aria-labelledby="stats-colors" data-testid="stats-colors">
      <CardHeader>
        <CardTitle id="stats-colors">Most-used colors</CardTitle>
      </CardHeader>
      {colors.colors.length === 0 ? (
        <ChartEmpty>No colors used in this range yet.</ChartEmpty>
      ) : (
        <>
          <ol className="flex flex-col gap-3">
            {colors.colors.map((c) => (
              <li key={c.productId} className="flex flex-col gap-1.5" data-testid="stats-color-row">
                <span className="flex items-center justify-between gap-3 text-sm">
                  <Link href={`/catalog/${c.productId}`} className="min-w-0 rounded-md hover:bg-hover">
                    <Swatch name={c.colorName} hex={c.hex} size="sm" />
                  </Link>
                  <span className="shrink-0 text-fg tabular" data-testid="stats-color-grams">
                    {grams(c.grams)}
                  </span>
                </span>
                <RowBar value={c.grams} max={max} />
                <span className="muted truncate text-xs">{c.label}</span>
              </li>
            ))}
          </ol>
          {more > 0 ? (
            <p className="muted mt-3 text-xs">
              {more} more {more === 1 ? "color" : "colors"} used in this range.
            </p>
          ) : null}
        </>
      )}
    </Card>
  );
}

/* ------------------------------------------------------------------ prints */

function printsCostText(p: PrintsSummary): string {
  return p.cost.length ? p.cost.map((c) => formatMoney(c.cents, c.currency)).join(" + ") : "No price";
}

function PrintsCard({ stats }: { stats: StatsData }) {
  const p = stats.prints;
  return (
    <Card aria-labelledby="stats-prints" data-testid="stats-prints">
      <CardHeader>
        <CardTitle id="stats-prints">Prints</CardTitle>
        <Link href="/prints" className="link inline-flex min-h-11 items-center text-sm lg:min-h-0">
          Print history
        </Link>
      </CardHeader>
      {p.prints === 0 ? (
        <ChartEmpty>No prints from your printers in this range.</ChartEmpty>
      ) : (
        <>
          <dl className="grid grid-cols-3 gap-3">
            <div>
              <dt className="text-xs text-fg-2">Prints</dt>
              <dd className="text-lg font-semibold text-fg tabular" data-testid="stats-prints-count">
                {p.prints}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-fg-2">Filament</dt>
              <dd className="text-lg font-semibold text-fg tabular" data-testid="stats-prints-grams">
                {grams(p.grams)}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-fg-2">Filament cost</dt>
              <dd className="text-lg font-semibold text-fg tabular" data-testid="stats-prints-cost">
                {printsCostText(p)}
              </dd>
            </div>
          </dl>
          <p className="muted mt-3 text-xs">
            {p.finished} finished{p.failed ? `, ${p.failed} failed or cancelled` : ""}
            {p.unpricedPrints ? ` · ${p.unpricedPrints} ${p.unpricedPrints === 1 ? "print" : "prints"} without a price` : ""}
          </p>
        </>
      )}
    </Card>
  );
}
