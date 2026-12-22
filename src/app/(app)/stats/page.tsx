import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { Figure } from "@/components/motion/rolling-number";
import { StudioView } from "@/components/studio/studio-view";
import { cleanHexes, SwatchDisc, SwatchHex } from "@/components/swatch";
import { LinkPending } from "@/components/ui/link-pending";
import { PageHeader } from "@/components/ui/page-header";
import { Rows } from "@/components/ui/rows";
import { MoreLink, Section } from "@/components/ui/section";
import { Skeleton } from "@/components/ui/skeleton";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { formatGrams, formatKg, formatMoney } from "@/lib/format";
import type { PrintsSummary } from "@/lib/prints/service";
import { monthLabel, parseStatsRange, STATS_RANGES, type StatsRangeKey } from "@/lib/stats/range";
import { buildStats, type BrandCost, type ColorMonths, type MaterialUseByMonth, type SpendSeries, type StatsData, type TopColors } from "@/lib/stats/service";
import { ChartEmpty, ChartFigure, MonthAxis, MonthColumns, RowBar, SimpleTable, WindingColumns } from "./_components/charts";

export const metadata: Metadata = { title: "Stats" };

export default function StatsPage({ searchParams }: PageProps<"/stats">) {
  return (
    <>
      <PageHeader title="Stats" />
      <Suspense fallback={<StatsSkeleton />}>
        <StatsContent searchParams={searchParams} />
      </Suspense>
    </>
  );
}

function StatsSkeleton() {
  return (
    <div role="status" aria-label="Loading">
      <Skeleton className="h-12 rounded-full lg:-mt-16 lg:ml-auto lg:h-10 lg:w-[26rem]" />
      <Skeleton className="mt-7 h-[5.75rem] w-60 rounded-[1.25rem]" />
      <Skeleton className="mt-12 h-56 rounded-[1.25rem] lg:w-2/3" />
      <span className="sr-only">Loading…</span>
    </div>
  );
}

async function StatsContent({ searchParams }: { searchParams: PageProps<"/stats">["searchParams"] }) {
  await requireSession();
  const rangeKey = parseStatsRange((await searchParams).range);
  await connection();
  const stats = buildStats(getDb(), rangeKey);
  if (stats.empty) {
    return (
      <div className="shopping-empty">
        <StudioView scene={{ kind: "spool", hexes: [], fill: 0, zoom: 3.4 }} className="h-44 w-full" />
        <h2 className="headline">Not enough data yet</h2>
        <p>Spend per month, grams used by material and cost per kg appear as you add spools and weigh-ins.</p>
      </div>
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

const plural = (n: number, one: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : `${one}s`}`;

function StatsView({ stats }: { stats: StatsData }) {
  return (
    <div className="stats">
      <div className="flex flex-col gap-6">
        <RangeLinks current={stats.range.key} />
        <Hero stats={stats} />
      </div>
      <ColorsByMonth stats={stats} />
      <div className="stats-pair">
        <Spend spend={stats.spend} stats={stats} />
        <Materials materials={stats.materials} stats={stats} />
        <Brands brands={stats.brands} currency={stats.summary.currency} />
        <Colors colors={stats.colors} />
      </div>
      <Summary stats={stats} />
      <Prints prints={stats.prints} />
    </div>
  );
}

/* -------------------------------------------------------------------- top */

/** What shows of "Last 6 months"; the rest is only read out. */
const RANGE_WORDS: Record<StatsRangeKey, [before: string, shown: string, after: string]> = {
  "6m": ["Last ", "6 months", ""],
  "12m": ["Last ", "12 months", ""],
  year: ["", "This year", ""],
  all: ["", "All", " time"],
};

function RangeLinks({ current }: { current: StatsRangeKey }) {
  return (
    <div role="group" aria-label="Time range" className="stats-range lg:-mt-16 lg:self-end">
      {STATS_RANGES.map((key) => {
        const [before, shown, after] = RANGE_WORDS[key];
        return (
          <Link key={key} href={key === "12m" ? "/stats" : `/stats?range=${key}`} scroll={false} aria-current={key === current ? "true" : undefined}>
            <span>
              {before ? <span className="sr-only">{before}</span> : null}
              {shown}
              {after ? <span className="sr-only">{after}</span> : null}
              <LinkPending />
            </span>
          </Link>
        );
      })}
    </div>
  );
}

function Hero({ stats }: { stats: StatsData }) {
  const [value, unit] = grams(stats.materials.totalG).split(" ");
  const { start } = stats.range;
  const thisYear = stats.range.months.at(-1)?.startsWith(String(start.getFullYear()));
  const since = start.toLocaleDateString("en-US", { month: "long", day: "numeric", ...(thisYear ? {} : { year: "numeric" }) });
  return (
    <div className="stats-hero">
      <Figure value={value} unit={unit} size="min(5.75rem, 22vw)" />
      <p className="stats-hero-side">
        {stats.prints.prints > 0 ? <strong>{plural(stats.prints.prints, "print")}</strong> : null}
        {stats.spend.map((s) => (
          <span key={s.currency} className="block">
            {formatMoney(s.totalCents, s.currency)} spent
          </span>
        ))}
      </p>
      <p className="stats-since">used since {since}</p>
    </div>
  );
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function ColorsByMonth({ stats }: { stats: StatsData }) {
  const use = stats.colorMonths;
  const months = stats.range.months;
  const now = months.length - 1;
  const s = stats.summary;
  const thisMonth = use.colors.filter((c) => c.months[now].grams > 0).sort((a, b) => b.months[now].grams - a.months[now].grams);
  const rest = use.other?.months[now].grams ?? 0;
  const facts = [stats.printsThisMonth > 0 ? plural(stats.printsThisMonth, "print") : null, s.spentThisMonthCents > 0 ? `${formatMoney(s.spentThisMonthCents, s.currency)} spent` : null].filter(Boolean);
  if (use.totalG === 0) {
    return (
      <Section title="Used per month">
        <ChartEmpty>No filament used in this range. Prints from your printers, weigh-ins and AMS readings show up here.</ChartEmpty>
      </Section>
    );
  }
  return (
    <div className="stats-top">
      <Section title="Used per month" data-testid="stats-color-months">
        <ChartFigure
          summary={`Grams used per month by color, ${rangeText(stats)}: ${[...use.colors.map((c) => `${c.label} ${grams(c.totalG)}`), ...(use.other ? [`other colors ${grams(use.other.totalG)}`] : [])].join(", ")}.`}
          table={
            <SimpleTable
              testId="stats-color-months-table"
              caption="Grams used per month by color"
              head={[
                { label: "Month" },
                ...use.colors.map((c) => ({
                  key: String(c.productId),
                  numeric: true,
                  label: (
                    <span className="flex flex-col items-end">
                      <span>{c.colorName}</span>
                      <span className="font-normal">{c.brandName}</span>
                      <SwatchHex name={c.colorName} hex={c.hex} />
                    </span>
                  ),
                })),
                ...(use.other ? [{ key: "other", label: "Other", numeric: true }] : []),
                { key: "total", label: "Total", numeric: true },
              ]}
              rows={months.map((month, i) => ({
                key: month,
                cells: [
                  monthLabel(month, true),
                  ...use.colors.map((c) => grams(c.months[i].grams)),
                  ...(use.other ? [grams(use.other.months[i].grams)] : []),
                  grams(use.totals[i].grams),
                ],
              }))}
            />
          }
        >
          <WindingColumns use={use} months={months} />
        </ChartFigure>
      </Section>
      <section aria-labelledby="stats-now" data-testid="stats-now">
        <div className="stats-now">
          <h2 id="stats-now" className="headline">
            {MONTHS[Number(months[now].slice(5)) - 1]} so far
          </h2>
          <span className="headline whitespace-nowrap">{grams(use.totals[now].grams)}</span>
        </div>
        {facts.length > 0 ? <p className="caption mt-1">{facts.join(", ")}</p> : null}
        <Rows closed className="mt-3">
          {thisMonth.map((c) => (
            <ColorRow key={c.productId} color={c} value={grams(c.months[now].grams)} />
          ))}
          {rest > 0 ? (
            <li className="row-main">
              <span className="stats-other-disc stats-disc" aria-hidden="true" />
              <span className="row-text">
                <span className="row-title">Other colors</span>
              </span>
              <span className="row-value">{grams(rest)}</span>
            </li>
          ) : null}
        </Rows>
        {thisMonth.length === 0 && rest === 0 ? <p className="caption mt-3">Nothing used yet this month.</p> : null}
      </section>
    </div>
  );
}

function ColorRow({ color: c, value }: { color: Omit<ColorMonths, "months" | "totalG">; value: string }) {
  return (
    <li>
      <Link href={`/catalog/${c.productId}`} className="row-main">
        <SwatchDisc name={c.colorName} hex={c.hex} className="stats-disc" />
        <span className="row-text">
          <span className="row-title">{c.colorName}</span>
          <span className="row-sub">
            {cleanHexes(c.hex).join(" / ") || "No hex"} · {c.brandName}
          </span>
        </span>
        <span className="row-value whitespace-nowrap">{value}</span>
      </Link>
    </li>
  );
}

/* ------------------------------------------------------------------ spend */

function Spend({ spend, stats }: { spend: SpendSeries[]; stats: StatsData }) {
  return (
    <Section
      title="Spend per month"
      data-testid="stats-spend"
      action={
        spend.length === 1 ? (
          <span className="caption" data-testid="stats-spend-total">
            {formatMoney(spend[0].totalCents, spend[0].currency)} total
          </span>
        ) : null
      }
    >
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
    </Section>
  );
}

function SpendChart({ series, stats, labelled }: { series: SpendSeries; stats: StatsData; labelled: boolean }) {
  const money = (c: number) => formatMoney(c, series.currency);
  const max = series.months.reduce((m, p) => Math.max(m, p.cents), 0);
  const top = series.months.reduce((best, p) => (p.cents > best.cents ? p : best), series.months[0]);
  return (
    <div>
      {labelled ? (
        <p className="row-title mb-1">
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
        <MonthColumns points={series.months.map((m) => ({ month: m.month, value: m.cents, text: money(m.cents) }))} max={max} maxText={money(max)} />
      </ChartFigure>
    </div>
  );
}

/* --------------------------------------------------------------- materials */

function Materials({ materials, stats }: { materials: MaterialUseByMonth; stats: StatsData }) {
  const max = materials.materials.reduce((m, mat) => Math.max(m, ...mat.months.map((p) => p.grams)), 0);
  const months = stats.range.months;
  return (
    <Section
      title="Used per month by material"
      data-testid="stats-materials"
      action={
        materials.totalG > 0 ? (
          <span className="caption shrink-0" data-testid="stats-materials-total">
            {grams(materials.totalG)} total
          </span>
        ) : null
      }
    >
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
                cells: [monthLabel(month, true), ...materials.materials.map((m) => grams(m.months[i].grams)), grams(materials.totals[i].grams)],
              }))}
            />
          }
        >
          {/* Small multiples on one shared scale: one row per material, no colors to decode. */}
          <div className="flex flex-col gap-4 pt-1">
            {materials.materials.map((m) => (
              <div key={m.material}>
                <div className="mb-1.5 flex items-baseline justify-between gap-3">
                  <span className="row-title">{m.material}</span>
                  <span className="caption">{grams(m.totalG)}</span>
                </div>
                <MonthColumns
                  points={m.months.map((p) => ({ month: p.month, value: p.grams, text: `${m.material} ${grams(p.grams)}` }))}
                  max={max}
                  heightClass="h-9"
                  showAxis={false}
                />
              </div>
            ))}
            <div className="-mt-3">
              <MonthAxis months={months} />
            </div>
            <p className="caption muted">Rows share one scale; the tallest bar is {grams(max)}.</p>
          </div>
        </ChartFigure>
      )}
    </Section>
  );
}

/* ------------------------------------------------------------------ brands */

function Brands({ brands, currency }: { brands: BrandCost[]; currency: string }) {
  const max = brands.reduce((m, b) => (b.currency === currency ? Math.max(m, b.centsPerKg) : m), 0);
  return (
    <Section title="Cost per kg by brand" data-testid="stats-brands">
      {brands.length === 0 ? (
        <ChartEmpty>No priced spools bought in this range. Add prices or purchase totals to compare brands.</ChartEmpty>
      ) : (
        <>
          <Rows closed>
            {brands.map((b) => (
              <li key={`${b.brandId}-${b.currency}`} className="stats-row" data-testid="stats-brand-row">
                <span className="stats-row-head">
                  <span className="row-title min-w-0">{b.brandName}</span>
                  <span className="row-value whitespace-nowrap" data-testid="stats-brand-cost">
                    {formatMoney(b.centsPerKg, b.currency)}/kg
                  </span>
                </span>
                <span className="row-sub">
                  {formatKg(b.grams)} bought · {b.spools} {b.spools === 1 ? "spool" : "spools"} · {formatMoney(b.cents, b.currency)}
                </span>
                <RowBar value={b.currency === currency ? b.centsPerKg : 0} max={max} />
              </li>
            ))}
          </Rows>
          <p className="caption muted mt-3">Purchase totals (shipping and tax included) split over their spools; net filament weight.</p>
        </>
      )}
    </Section>
  );
}

/* ------------------------------------------------------------------ colors */

function Colors({ colors }: { colors: TopColors }) {
  const max = colors.colors.reduce((m, c) => Math.max(m, c.grams), 0);
  const more = colors.productCount - colors.colors.length;
  return (
    <Section title="Most-used colors" data-testid="stats-colors">
      {colors.colors.length === 0 ? (
        <ChartEmpty>No colors used in this range yet.</ChartEmpty>
      ) : (
        <>
          <ol className="rows rows-closed">
            {colors.colors.map((c) => (
              <li key={c.productId} data-testid="stats-color-row">
                <Link href={`/catalog/${c.productId}`} className="row-main">
                  <SwatchDisc name={c.colorName} hex={c.hex} className="stats-disc" />
                  <span className="row-text">
                    <span className="stats-row-head items-baseline">
                      <span className="row-title min-w-0">{c.colorName}</span>
                      <span className="row-value whitespace-nowrap" data-testid="stats-color-grams">
                        {grams(c.grams)}
                      </span>
                    </span>
                    <span className="row-sub">
                      {cleanHexes(c.hex).join(" / ") || "No hex"} · {c.label.endsWith(c.colorName) ? c.label.slice(0, -c.colorName.length).trim() : c.label}
                    </span>
                    <RowBar value={c.grams} max={max} hexes={cleanHexes(c.hex)} />
                  </span>
                </Link>
              </li>
            ))}
          </ol>
          {more > 0 ? (
            <p className="caption muted mt-3">
              {more} more {more === 1 ? "color" : "colors"} used in this range.
            </p>
          ) : null}
        </>
      )}
    </Section>
  );
}

/* ----------------------------------------------------------------- summary */

function Summary({ stats }: { stats: StatsData }) {
  const s = stats.summary;
  return (
    <ul aria-label="Summary" className="stats-figures">
      <Fact testId="stat-spools" label="Spools on hand" value={String(s.spoolsOnHand)} hint="sealed, open and loaded" />
      <Fact testId="stat-kg" label="Filament on hand" value={formatKg(s.gramsOnHand)} hint="left on those spools" />
      <Fact
        testId="stat-spent"
        label="Spent this month"
        value={formatMoney(s.spentThisMonthCents, s.currency)}
        hint={`${formatMoney(s.spentThisYearCents, s.currency)} this year${s.otherCurrencies.length ? `, plus ${s.otherCurrencies.join(", ")}` : ""}`}
      />
      <Fact testId="stat-printed" label="Used this month" value={grams(s.printedThisMonthG)} hint="prints, weigh-ins and AMS" />
    </ul>
  );
}

function Fact({ label, value, hint, testId }: { label: string; value: string; hint: string; testId: string }) {
  return (
    <li data-testid={testId}>
      <span className="font-semibold text-fg">{label}</span>
      <span className="stats-value" data-testid={`${testId}-value`}>
        {value}
      </span>
      <span>{hint}</span>
    </li>
  );
}

/* ------------------------------------------------------------------ prints */

function printsCostText(p: PrintsSummary): string {
  return p.cost.length ? p.cost.map((c) => formatMoney(c.cents, c.currency)).join(" + ") : "No price";
}

function Prints({ prints: p }: { prints: PrintsSummary }) {
  return (
    <Section title="Prints" data-testid="stats-prints" action={<MoreLink href="/prints">Print history</MoreLink>}>
      {p.prints === 0 ? (
        <ChartEmpty>No prints from your printers in this range.</ChartEmpty>
      ) : (
        <>
          <dl className="stats-figures stats-figures-3">
            <div>
              <dt>Prints</dt>
              <dd className="stats-value" data-testid="stats-prints-count">
                {p.prints}
              </dd>
            </div>
            <div>
              <dt>Filament</dt>
              <dd className="stats-value" data-testid="stats-prints-grams">
                {grams(p.grams)}
              </dd>
            </div>
            <div>
              <dt>Filament cost</dt>
              <dd className="stats-value" data-testid="stats-prints-cost">
                {printsCostText(p)}
              </dd>
            </div>
          </dl>
          <p className="caption muted mt-3">
            {p.finished} finished{p.failed ? `, ${p.failed} failed or cancelled` : ""}
            {p.unpricedPrints ? ` · ${p.unpricedPrints} ${p.unpricedPrints === 1 ? "print" : "prints"} without a price` : ""}
          </p>
        </>
      )}
    </Section>
  );
}
