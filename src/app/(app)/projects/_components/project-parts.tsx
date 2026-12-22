// Shared pieces of the project screens (server components, no client JS).
import type { BandColor } from "@/components/prints/filament-band-logic";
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
    <span className="row-sub" data-testid="project-summary">
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 ? " · " : null}
          <span className="whitespace-nowrap">{p}</span>
        </span>
      ))}
    </span>
  );
}

/** Everything the project took by color; what isn't tied to a spool has none. */
export function projectColors(t: Pick<ProjectTotals, "colors" | "unassignedG">): BandColor[] {
  return [
    ...t.colors.map((c) => ({ key: String(c.productId), name: c.colorName, hex: c.hex, grams: c.grams })),
    ...(t.unassignedG > 0 ? [{ key: "unassigned", name: "Not tied to a spool", hex: null, grams: t.unassignedG }] : []),
  ];
}
