/**
 * Print history helpers (pure, client-safe): the outcome of a print, model-name grouping and the
 * per-model stats. No DB; src/lib/prints/service.ts feeds them.
 *
 * Model grouping (docs/how-it-works.md, "Print history"): the print name is what the printer reports as
 * `subtask_name` (the 3MF / project name Bambu Studio sends). The key is that name Unicode-NFKC
 * normalized (full-width letters and digits fold to plain ones, common when typing in CJK input
 * methods), trimmed, inner whitespace collapsed and lower-cased. Nothing else is stripped: the names
 * seen from the owner's printers ("Rear Dry Pod AMS 2 PRO ", with a trailing space) show no plate
 * suffix such as "_plate_1", so none is removed. Prints with no name group as "Untitled print".
 */
import { addMoney, mergeMoney, moneyList, type Money, type MoneySum, type PrintCostState } from "./cost";

export const PRINT_OUTCOMES = ["printing", "finished", "failed", "unknown"] as const;
export type PrintOutcome = (typeof PRINT_OUTCOMES)[number];

export const PRINT_OUTCOME_LABEL: Readonly<Record<PrintOutcome, string>> = {
  printing: "Printing",
  finished: "Finished",
  // Bambu reports a cancelled print as FAILED (MQTT gcode_state) and as status 3 in the cloud task
  // ("failed or cancelled"), so the two can't be told apart.
  failed: "Failed or cancelled",
  unknown: "End not seen",
};

export const UNTITLED_PRINT = "Untitled print";

/** How a print ended, from its job row. */
export function printOutcome(job: { status: string; result: string | null; cloudStatus: number | null }): PrintOutcome {
  if (job.status === "running") return "printing";
  if (job.result === "FAILED" || job.cloudStatus === 3) return "failed";
  if (job.result === "FINISH") return "finished";
  return "unknown";
}

/** The name to show: trimmed, or "Untitled print". */
export function printDisplayName(name: string | null | undefined): string {
  const t = (name ?? "").replace(/\s+/g, " ").trim();
  return t || UNTITLED_PRINT;
}

/** Grouping key for a print name (see the file comment). */
export function modelKey(name: string | null | undefined): string {
  const t = (name ?? "").normalize("NFKC").replace(/\s+/g, " ").trim();
  return t ? t.toLocaleLowerCase("en-US") : "";
}

/** Search text match: every word of the query appears in the name (NFKC, case-folded; CJK substrings work). */
export function nameMatches(name: string | null | undefined, query: string | null | undefined): boolean {
  const q = modelKey(query);
  if (!q) return true;
  const n = modelKey(name);
  return q.split(" ").every((w) => n.includes(w));
}

/** Duration in ms, or null when it hasn't ended (or the clock went backwards). */
export function printDurationMs(startedAt: number, endedAt: number | null): number | null {
  if (endedAt === null || !Number.isFinite(endedAt) || endedAt < startedAt) return null;
  return endedAt - startedAt;
}

/** "2 h 05 min", "45 min", "under a minute". */
export function formatDuration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms) || ms < 0) return "—";
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "under a minute";
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m} min`;
  return `${h} h ${String(m).padStart(2, "0")} min`;
}

// ---------------------------------------------------------------------------
// Per-model stats
// ---------------------------------------------------------------------------

/** One print as the grouping needs it. */
export interface ModelPrintInput {
  name: string | null;
  startedAt: number;
  outcome: PrintOutcome;
  /** Grams the print used (sum of its slot lines); null = none known yet. */
  grams: number | null;
  /** Fractional cents per currency for the priced lines. */
  cost: MoneySum;
  costState: PrintCostState;
  /** Grams per color (product) in this print. */
  colors: readonly { productId: number; colorName: string; hex: string | readonly string[] | null; grams: number }[];
}

export interface ModelColor {
  productId: number;
  colorName: string;
  hex: string | readonly string[] | null;
  grams: number;
}

export interface ModelCost extends Money {
  /** Average over the prints that have a cost in this currency. */
  avgCents: number;
  prints: number;
}

export interface PrintModelStats {
  key: string;
  /** Name of the newest print of the model, as printed. */
  name: string;
  prints: number;
  finished: number;
  failed: number;
  unknown: number;
  printing: number;
  /** finished / (finished + failed or cancelled); null when none of them ended yet. */
  successRate: number | null;
  gramsTotal: number;
  /** Over the prints with grams; null when none has any. */
  gramsAvg: number | null;
  printsWithGrams: number;
  cost: ModelCost[];
  /** Prints with grams but at least one line without a price (none or partial). */
  unpricedPrints: number;
  lastPrintedAt: number;
  /** Most-used colors by grams, top 3. */
  colors: ModelColor[];
}

export const MODEL_SORTS = ["count", "grams", "cost"] as const;
export type ModelSort = (typeof MODEL_SORTS)[number];
export const MODEL_SORT_LABEL: Readonly<Record<ModelSort, string>> = { count: "Most printed", grams: "Most filament", cost: "Highest cost" };

export function parseModelSort(v: unknown): ModelSort {
  return typeof v === "string" && (MODEL_SORTS as readonly string[]).includes(v) ? (v as ModelSort) : "count";
}

const round1 = (g: number) => Math.round(g * 10) / 10;
export const MODEL_TOP_COLORS = 3;

export function groupPrintModels(prints: readonly ModelPrintInput[], appCurrency: string, sort: ModelSort = "count"): PrintModelStats[] {
  interface Acc {
    key: string;
    name: string;
    nameAt: number;
    prints: number;
    counts: Record<PrintOutcome, number>;
    grams: number;
    printsWithGrams: number;
    cost: MoneySum;
    costPrints: Map<string, number>;
    unpriced: number;
    last: number;
    colors: Map<number, ModelColor>;
  }
  const map = new Map<string, Acc>();
  for (const p of prints) {
    const key = modelKey(p.name);
    let a = map.get(key);
    if (!a) {
      a = {
        key,
        name: printDisplayName(p.name),
        nameAt: p.startedAt,
        prints: 0,
        counts: { printing: 0, finished: 0, failed: 0, unknown: 0 },
        grams: 0,
        printsWithGrams: 0,
        cost: new Map(),
        costPrints: new Map(),
        unpriced: 0,
        last: p.startedAt,
        colors: new Map(),
      };
      map.set(key, a);
    }
    a.prints++;
    a.counts[p.outcome]++;
    if (p.startedAt > a.nameAt) {
      a.name = printDisplayName(p.name);
      a.nameAt = p.startedAt;
    }
    a.last = Math.max(a.last, p.startedAt);
    if (p.grams !== null && p.grams > 0) {
      a.grams += p.grams;
      a.printsWithGrams++;
    }
    mergeMoney(a.cost, p.cost);
    for (const currency of p.cost.keys()) a.costPrints.set(currency, (a.costPrints.get(currency) ?? 0) + 1);
    if (p.costState === "none" || p.costState === "partial") a.unpriced++;
    for (const c of p.colors) {
      if (!(c.grams > 0)) continue;
      const e = a.colors.get(c.productId) ?? { productId: c.productId, colorName: c.colorName, hex: c.hex, grams: 0 };
      e.grams += c.grams;
      a.colors.set(c.productId, e);
    }
  }
  const out: PrintModelStats[] = [...map.values()].map((a) => {
    const ended = a.counts.finished + a.counts.failed;
    const cost = moneyList(a.cost, appCurrency).map((m) => {
      const n = a.costPrints.get(m.currency) ?? 0;
      return { ...m, prints: n, avgCents: n > 0 ? Math.round((a.cost.get(m.currency) ?? 0) / n) : 0 };
    });
    return {
      key: a.key,
      name: a.name,
      prints: a.prints,
      finished: a.counts.finished,
      failed: a.counts.failed,
      unknown: a.counts.unknown,
      printing: a.counts.printing,
      successRate: ended > 0 ? a.counts.finished / ended : null,
      gramsTotal: round1(a.grams),
      gramsAvg: a.printsWithGrams > 0 ? round1(a.grams / a.printsWithGrams) : null,
      printsWithGrams: a.printsWithGrams,
      cost,
      unpricedPrints: a.unpriced,
      lastPrintedAt: a.last,
      colors: [...a.colors.values()]
        .sort((x, y) => y.grams - x.grams || x.productId - y.productId)
        .slice(0, MODEL_TOP_COLORS)
        .map((c) => ({ ...c, grams: round1(c.grams) })),
    };
  });
  const appCents = (m: PrintModelStats) => m.cost.find((c) => c.currency === appCurrency)?.cents ?? 0;
  const otherCents = (m: PrintModelStats) => m.cost.reduce((s, c) => (c.currency === appCurrency ? s : s + c.cents), 0);
  return out.sort((x, y) => {
    const d =
      sort === "grams"
        ? y.gramsTotal - x.gramsTotal
        : sort === "cost"
          ? appCents(y) - appCents(x) || otherCents(y) - otherCents(x)
          : y.prints - x.prints;
    return d || y.prints - x.prints || y.lastPrintedAt - x.lastPrintedAt || x.name.localeCompare(y.name);
  });
}

/** Convenience for tests and callers: one currency amount into a MoneySum. */
export function moneyOf(entries: readonly [string, number][]): MoneySum {
  const sum: MoneySum = new Map();
  for (const [c, v] of entries) addMoney(sum, c, v);
  return sum;
}
