import type { CSSProperties, ReactNode } from "react";
import { barBackground, cleanHexes } from "@/components/swatch";
import { Table, TBody, TCell, TH, THead, TRow } from "@/components/ui/data-table";
import { formatGrams } from "@/lib/format";
import { monthLabel } from "@/lib/stats/range";
import type { ColorUseByMonth } from "@/lib/stats/service";
import { cn } from "@/lib/utils";
import { columnPercent, gridlines, labelStep, tone } from "./chart-logic";

/*
 * Plain HTML/CSS charts for the Stats page (no chart library, no client JS).
 *
 * - Grams by color wear their filament; everything else is ink: materials and brands aren't colors.
 * - The visual part is aria-hidden; the chart itself is a role="img" with a one-line summary, and
 *   "Show as table" opens every number as a real table (screen readers, exact values).
 * - Hover: each piece carries a native tooltip (title).
 */

/** Grams per month, each column wound from the filament that was used, the most used at the bottom. */
export function WindingColumns({ use, months }: { use: ColorUseByMonth; months: readonly string[] }) {
  const lines = gridlines(Math.max(...use.totals.map((t) => t.grams)));
  const top = lines.at(-1) ?? 1;
  const at = (g: number) => `${(g / top) * 100}%`;
  const wait = Math.min(1, 12 / months.length);
  return (
    <div className="stats-plot" aria-hidden="true">
      <div className="stats-field">
        {[0, ...lines].map((g) => (
          <span key={g} className="stats-gridline" style={{ bottom: at(g) }} />
        ))}
        <div className="stats-columns">
          {months.map((month, i) => {
            const pieces = [
              ...use.colors.map((c) => ({ key: String(c.productId), name: `${c.label}, ${cleanHexes(c.hex).join(" / ") || "no hex"}`, hexes: cleanHexes(c.hex), grams: c.months[i].grams })),
              ...(use.other ? [{ key: "other", name: "Other colors", hexes: null, grams: use.other.months[i].grams }] : []),
            ]
              .filter((p) => p.grams > 0)
              .sort((a, b) => Number(a.hexes === null) - Number(b.hexes === null) || b.grams - a.grams);
            return (
              <div key={month} className="stats-column stats-grow" style={{ "--i": i * wait } as CSSProperties}>
                {pieces.map((p) => {
                  const look = p.hexes ? tone(p.hexes) : null;
                  return (
                    <div
                      key={p.key}
                      className="stats-wind"
                      style={{ height: at(p.grams) }}
                      title={`${monthLabel(month, true)}: ${p.name}, ${formatGrams(p.grams)}`}
                      data-light={look === "light" || undefined}
                      data-dark={look === "dark" || undefined}
                      data-unknown={p.hexes?.length === 0 || undefined}
                      data-other={p.hexes === null || undefined}
                    >
                      <span style={p.hexes?.length ? { background: barBackground(p.hexes) } : undefined} />
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
      <div className="stats-scale">
        {[0, ...lines].map((g) => (
          <span key={g}>
            <span style={{ bottom: at(g) }}>{g === top ? formatGrams(g) : g.toLocaleString("en-US")}</span>
            {/* Takes the label's width: the label itself is out of the flow. */}
            <span className="invisible static">{g === top ? formatGrams(g) : g.toLocaleString("en-US")}</span>
          </span>
        ))}
      </div>
      <MonthAxis months={months} now />
    </div>
  );
}

export interface MonthPoint {
  month: string;
  value: number;
  /** Formatted value for tooltips and the table. */
  text: string;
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
      {showAxis && maxText ? <p className="caption text-right">{maxText}</p> : null}
      <div className={cn("relative border-b border-line", heightClass, showAxis && maxText && "border-t")}>
        <div className="stats-columns">
          {points.map((p) => (
            <div key={p.month} className="flex h-full w-[min(64%,3.5rem)] items-end" title={`${monthLabel(p.month, true)}: ${p.text}`}>
              <div className="stats-bar" style={{ height: `${columnPercent(p.value, max)}%` }} />
            </div>
          ))}
        </div>
      </div>
      {showAxis ? <MonthAxis months={points.map((p) => p.month)} /> : null}
    </div>
  );
}

/** `now`: the last month is the current one and stands out. */
export function MonthAxis({ months, now = false }: { months: readonly string[]; now?: boolean }) {
  const step = labelStep(months.length);
  const last = months.length - 1;
  // Counted from the current month back, so it always has its label.
  const shown = months.map((_, i) => (last - i) % step === 0);
  const first = shown.indexOf(true);
  return (
    <div aria-hidden="true" className="stats-months">
      {months.map((m, i) => (
        <span key={m} data-now={(now && i === last) || undefined}>
          {shown[i] ? (
            <>
              <span>{monthLabel(m)}</span>
              {i === first || m.slice(0, 4) !== months[i - step]?.slice(0, 4) ? <span className="text-xs font-normal text-fg-muted">{m.slice(0, 4)}</span> : null}
            </>
          ) : null}
        </span>
      ))}
    </div>
  );
}

/** A chart region: role="img" with a summary, then the visual, then "Show as table". */
export function ChartFigure({ summary, children, table, testId }: { summary: string; children: ReactNode; table: ReactNode; testId?: string }) {
  return (
    <div data-testid={testId}>
      <div role="img" aria-label={summary}>
        {children}
      </div>
      <details className="mt-2 text-sm">
        <summary className="link inline-flex min-h-11 cursor-pointer items-center lg:min-h-8">Show as table</summary>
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
  head: { key?: string; label: ReactNode; numeric?: boolean }[];
  rows: { key: string; cells: ReactNode[] }[];
  testId?: string;
}) {
  return (
    <Table data-testid={testId}>
      <caption className="sr-only">{caption}</caption>
      <THead>
        <TRow>
          {head.map((h, i) => (
            <TH key={h.key ?? i} numeric={h.numeric}>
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
                <TH key={i} scope="row" className="static bg-transparent text-sm font-normal whitespace-nowrap text-fg">
                  {c}
                </TH>
              ) : (
                <TCell key={i} numeric={head[i]?.numeric} className="whitespace-nowrap">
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

/** A thin bar under a row (cost per kg, color use), in ink or in the filament's own color. Decorative: the row says the value. */
export function RowBar({ value, max, hexes = [] }: { value: number; max: number; hexes?: readonly string[] }) {
  const width = max > 0 && value > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0;
  return (
    <span className="stats-line" data-tint={hexes.length > 0 || undefined} aria-hidden="true">
      <span style={{ width: `${width}%`, ...(hexes.length > 0 ? { background: barBackground(hexes) } : {}) }} />
    </span>
  );
}

/** Quiet empty state in a chart's place. */
export function ChartEmpty({ children }: { children: ReactNode }) {
  return <p className="caption max-w-prose py-2 text-pretty">{children}</p>;
}
