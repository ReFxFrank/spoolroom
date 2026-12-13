import type { ReactNode } from "react";
import { Table, TBody, TCell, TH, THead, TRow } from "@/components/ui/data-table";
import { monthLabel } from "@/lib/stats/range";
import { cn } from "@/lib/utils";

/*
 * Plain HTML/CSS charts for the Stats page (no chart library, no client JS).
 *
 * - One neutral data color (--fg-muted, like Home's "On hand by material" bars): materials and
 *   brands are not colors, and filament color only ever shows in swatches.
 * - Bars are anchored to a baseline with 4px rounded data ends and a 2px gap between columns.
 * - The visual part is aria-hidden; the chart itself is a role="img" with a one-line summary, and
 *   "Show as table" opens every number as a real table (screen readers, exact values).
 * - Hover: each column carries a native tooltip (title) and darkens on hover.
 */

export interface MonthPoint {
  month: string;
  value: number;
  /** Formatted value for tooltips and the table. */
  text: string;
}

/** Every n-th month gets a label so they never collide on a phone (~6 labels max). */
export function labelStep(n: number): number {
  if (n <= 7) return 1;
  if (n <= 13) return 2;
  return Math.ceil(n / 6);
}

/** Column heights in percent of `max` (a value above 0 is at least a 2% sliver so it stays visible). */
export function columnPercent(value: number, max: number): number {
  if (!(max > 0) || !(value > 0)) return 0;
  return Math.max(2, Math.round((value / max) * 1000) / 10);
}

export function MonthColumns({
  points,
  max = points.reduce((m, p) => Math.max(m, p.value), 0),
  heightClass = "h-36",
  showAxis = true,
  maxText,
}: {
  points: MonthPoint[];
  max?: number;
  heightClass?: string;
  showAxis?: boolean;
  /** Label for the top gridline (the scale's max). */
  maxText?: string;
}) {
  return (
    <div aria-hidden="true">
      <div className={cn("relative", heightClass)}>
        {showAxis && maxText ? (
          <div className="pointer-events-none absolute inset-x-0 top-0 border-t border-dashed border-line">
            <span className="muted absolute top-0.5 right-0 bg-surface pl-1 text-[0.6875rem] leading-none tabular">{maxText}</span>
          </div>
        ) : null}
        <div
          className="absolute inset-0 grid items-end gap-[2px] border-b border-line-strong"
          style={{ gridTemplateColumns: `repeat(${points.length}, minmax(0, 1fr))` }}
        >
          {points.map((p) => (
            <div key={p.month} className="group flex h-full items-end" title={`${monthLabel(p.month, true)}: ${p.text}`}>
              <div
                className="w-full rounded-t-[4px] bg-fg-muted transition-colors duration-150 group-hover:bg-fg"
                style={{ height: `${columnPercent(p.value, max)}%` }}
              />
            </div>
          ))}
        </div>
      </div>
      {showAxis ? <MonthAxis months={points.map((p) => p.month)} /> : null}
    </div>
  );
}

export function MonthAxis({ months }: { months: string[] }) {
  const step = labelStep(months.length);
  return (
    <div
      aria-hidden="true"
      className="mt-1 grid gap-[2px] text-[0.6875rem] leading-tight text-fg-muted"
      style={{ gridTemplateColumns: `repeat(${months.length}, minmax(0, 1fr))` }}
    >
      {months.map((m, i) => {
        const show = i % step === 0;
        const withYear = show && (i === 0 || m.endsWith("-01"));
        return (
          <span key={m} className="overflow-visible text-center whitespace-nowrap">
            {show ? monthLabel(m) : ""}
            {withYear ? <span className="block">{m.slice(0, 4)}</span> : null}
          </span>
        );
      })}
    </div>
  );
}

/** A chart region: role="img" with a summary, then the visual, then "Show as table". */
export function ChartFigure({
  summary,
  children,
  table,
  testId,
}: {
  summary: string;
  children: ReactNode;
  table: ReactNode;
  testId?: string;
}) {
  return (
    <div data-testid={testId}>
      <div role="img" aria-label={summary}>
        {children}
      </div>
      <details className="mt-3 text-sm">
        <summary className="link inline-flex min-h-11 cursor-pointer items-center lg:min-h-0">Show as table</summary>
        <div className="mt-2">{table}</div>
      </details>
    </div>
  );
}

export function SimpleTable({
  caption,
  head,
  rows,
  testId,
}: {
  caption: string;
  head: { label: string; numeric?: boolean }[];
  rows: { key: string; cells: ReactNode[] }[];
  testId?: string;
}) {
  return (
    <Table data-testid={testId}>
      <caption className="sr-only">{caption}</caption>
      <THead>
        <TRow>
          {head.map((h) => (
            <TH key={h.label} numeric={h.numeric}>
              {h.label}
            </TH>
          ))}
        </TRow>
      </THead>
      <TBody>
        {rows.map((r) => (
          <TRow key={r.key}>
            {r.cells.map((c, i) =>
              i === 0 ? (
                <TH key={i} scope="row" className="static bg-transparent text-sm font-normal whitespace-normal text-fg">
                  {c}
                </TH>
              ) : (
                <TCell key={i} numeric={head[i]?.numeric}>
                  {c}
                </TCell>
              ),
            )}
          </TRow>
        ))}
      </TBody>
    </Table>
  );
}

/** A horizontal bar under a labelled row (brand cost, color use). Decorative: the row text has the value. */
export function RowBar({ value, max }: { value: number; max: number }) {
  return (
    <span className="block h-1.5 overflow-hidden rounded-full bg-sunken" aria-hidden="true">
      <span
        className="block h-full rounded-full bg-fg-muted"
        style={{ width: `${max > 0 && value > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0}%` }}
      />
    </span>
  );
}

/** Quiet empty state inside a chart card. */
export function ChartEmpty({ children }: { children: ReactNode }) {
  return <p className="muted py-6 text-center text-sm text-pretty">{children}</p>;
}
