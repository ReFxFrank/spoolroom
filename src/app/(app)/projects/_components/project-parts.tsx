// Shared pieces of the project screens (server components, no client JS).
import { Swatch } from "@/components/swatch";
import { formatDuration } from "@/lib/prints/models";
import { successRateText, type ProjectTotals } from "@/lib/projects/totals";
import { gramsText, moneyText } from "../../prints/_lib/format";

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "3 prints without a price" (empty when every print with grams is priced). */
export function unpricedText(t: Pick<ProjectTotals, "unpricedPrints">): string {
  return t.unpricedPrints > 0 ? `${plural(t.unpricedPrints, "print", "prints")} without a price` : "";
}

/** The money part: "$4.05 + €0.20", "No price yet" or "—" without grams. */
export function projectCostText(t: Pick<ProjectTotals, "cost" | "printsWithGrams">): string {
  if (t.cost.length) return moneyText(t.cost);
  return t.printsWithGrams > 0 ? "No price yet" : "—";
}

/** One line for the list: "5 prints · 75% success · 187 g · $4.05". */
export function ProjectSummaryLine({ totals: t }: { totals: ProjectTotals }) {
  const parts = [
    plural(t.prints, "print", "prints"),
    ...(t.successRate !== null ? [`${successRateText(t.successRate)} success`] : []),
    ...(t.printsWithGrams > 0 ? [gramsText(t.gramsTotal)] : []),
    ...(t.cost.length ? [moneyText(t.cost)] : []),
    ...(t.timeMs > 0 ? [`${formatDuration(t.timeMs)} printed`] : []),
  ];
  return (
    <span className="flex flex-wrap gap-x-2 text-sm text-fg tabular" data-testid="project-summary">
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 ? (
            <span aria-hidden="true" className="mr-2 text-fg-muted">
              ·
            </span>
          ) : null}
          {p}
        </span>
      ))}
    </span>
  );
}

/** The most-used colors as compact chips (name and hex always shown). */
export function ProjectColorChips({ totals, max = 4 }: { totals: ProjectTotals; max?: number }) {
  if (totals.colors.length === 0) return null;
  const shown = totals.colors.slice(0, max);
  const more = totals.colors.length - shown.length;
  return (
    <ul aria-label="Filament colors" className="flex flex-wrap gap-x-3 gap-y-1.5">
      {shown.map((c) => (
        <li key={c.productId} className="min-w-0 max-w-full">
          <Swatch name={c.colorName} hex={c.hex} size="xs" layout="inline" wrap />
        </li>
      ))}
      {more > 0 ? <li className="muted text-sm">+ {more} more</li> : null}
    </ul>
  );
}
