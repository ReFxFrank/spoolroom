/**
 * Project totals (pure, client-safe; no DB). src/lib/projects/service.ts feeds one entry per print
 * in the project, built with print history's own rules (src/lib/prints): the print's outcome, its
 * slot lines' grams, the cost of the lines SPOOLROOM is sure about, and which product each line came
 * from. Rules (docs/how-it-works.md, "Projects"):
 *
 * - Success rate = finished / (finished + failed or cancelled). Running prints and prints whose end
 *   SPOOLROOM never saw are left out of it (as on Prints › By model); null until one has ended.
 * - Grams = the sum of every line's grams (booked, already counted or not booked alike).
 * - Cost is summed per currency with the fractions kept and rounded once at the end. A print with
 *   grams and at least one line without a price counts in "N prints without a price"; its priced
 *   lines still count, nothing is guessed for the rest.
 * - Time printed = the durations of the prints that ended (running ones are left out).
 * - Filament by color: grams per product (its color name and swatch); grams not tied to a spool are
 *   summed apart (`unassignedG`).
 */
import { mergeMoney, moneyList, type Money, type MoneySum, type PrintCostState } from "@/lib/prints/cost";
import type { PrintOutcome } from "@/lib/prints/models";

export interface ProjectPrintFigure {
  outcome: PrintOutcome;
  startedAt: number;
  /** Null while running or when the end was never seen. */
  durationMs: number | null;
  /** Sum of its slot lines' grams; null when none are known yet. */
  grams: number | null;
  /** Fractional cents per currency of its priced lines. */
  cost: MoneySum;
  costState: PrintCostState;
  /** Grams per line tied to a spool's product; lines without one go to `unassignedG`. */
  colors: readonly { productId: number; colorName: string; hex: string | readonly string[] | null; grams: number }[];
  unassignedG: number;
}

export interface ProjectColor {
  productId: number;
  colorName: string;
  hex: string | readonly string[] | null;
  grams: number;
}

export interface ProjectTotals {
  prints: number;
  finished: number;
  failed: number;
  printing: number;
  unknown: number;
  /** finished / (finished + failed); null when none of them ended yet. */
  successRate: number | null;
  gramsTotal: number;
  /** Prints with grams known. */
  printsWithGrams: number;
  /** Rounded once per currency, the app currency first. */
  cost: Money[];
  /** Prints with grams and at least one line without a price. */
  unpricedPrints: number;
  /** Sum of the ended prints' durations. */
  timeMs: number;
  /** Grams per color, most used first. */
  colors: ProjectColor[];
  /** Grams of lines not tied to a spool. */
  unassignedG: number;
  /** Start of the newest print; null without prints. */
  lastPrintAt: number | null;
}

const round1 = (g: number) => Math.round(g * 10) / 10;

export function projectTotals(prints: readonly ProjectPrintFigure[], appCurrency: string): ProjectTotals {
  const counts: Record<PrintOutcome, number> = { printing: 0, finished: 0, failed: 0, unknown: 0 };
  const cost: MoneySum = new Map();
  const colors = new Map<number, ProjectColor>();
  let grams = 0;
  let withGrams = 0;
  let unpriced = 0;
  let timeMs = 0;
  let unassigned = 0;
  let last: number | null = null;
  for (const p of prints) {
    counts[p.outcome]++;
    last = last === null ? p.startedAt : Math.max(last, p.startedAt);
    if (p.grams !== null && p.grams > 0) {
      grams += p.grams;
      withGrams++;
    }
    mergeMoney(cost, p.cost);
    if (p.costState === "none" || p.costState === "partial") unpriced++;
    if (p.outcome !== "printing" && p.durationMs !== null && Number.isFinite(p.durationMs) && p.durationMs > 0) timeMs += p.durationMs;
    for (const c of p.colors) {
      if (!(c.grams > 0)) continue;
      const e = colors.get(c.productId) ?? { productId: c.productId, colorName: c.colorName, hex: c.hex, grams: 0 };
      e.grams += c.grams;
      colors.set(c.productId, e);
    }
    if (p.unassignedG > 0) unassigned += p.unassignedG;
  }
  const ended = counts.finished + counts.failed;
  return {
    prints: prints.length,
    finished: counts.finished,
    failed: counts.failed,
    printing: counts.printing,
    unknown: counts.unknown,
    successRate: ended > 0 ? counts.finished / ended : null,
    gramsTotal: round1(grams),
    printsWithGrams: withGrams,
    cost: moneyList(cost, appCurrency),
    unpricedPrints: unpriced,
    timeMs,
    colors: [...colors.values()]
      .sort((a, b) => b.grams - a.grams || a.productId - b.productId)
      .map((c) => ({ ...c, grams: round1(c.grams) })),
    unassignedG: round1(unassigned),
    lastPrintAt: last,
  };
}

/** "92%" / "—": the success rate as text. */
export function successRateText(rate: number | null): string {
  return rate === null ? "—" : `${Math.round(rate * 100)}%`;
}

/** Trimmed name with inner whitespace collapsed (what is stored and compared). */
export function cleanProjectName(name: string): string {
  return name.replace(/\s+/g, " ").trim();
}

/** Comparison key for "a project with that name already exists" (NFKC, case-folded). */
export function projectNameKey(name: string): string {
  return cleanProjectName(name.normalize("NFKC")).toLocaleLowerCase("en-US");
}
