/** "Will it fit?" answered in one line and why, over all printers (pure, client-safe). */
import { formatGrams } from "@/lib/format";
import { needVerdictText, type FitNeedResult, type FitPrinterResult } from "@/lib/prints/fit";

export interface FitAnswer {
  title: string;
  reason: string;
}

const list = (names: readonly string[]) => (names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

const missing = (r: FitNeedResult) => r.verdict === "short" || r.verdict === "not_loaded";

function why(r: FitNeedResult, printer: string): string {
  const name = r.need.swatchName;
  if (r.verdict === "short") return `${name} is ${needVerdictText(r).toLowerCase()} in ${printer}`;
  if (r.verdict === "not_loaded") return `${name} isn’t loaded in ${printer}`;
  if (r.verdict === "unknown_remaining") return `Nobody knows how much is left on ${r.spool?.code ?? name} in ${printer}`;
  return `That print took ${formatGrams(r.need.grams)} from ${r.need.slotLabels.join(", ")} without a spool, so its color isn’t known`;
}

function because(results: readonly FitNeedResult[], printer: string): string {
  const [first, ...others] = results;
  const more = others.length > 0 ? `, and ${others.length === 1 ? "one more filament" : `${others.length} more filaments`} to look at` : "";
  return `${why(first, printer)}${more}.`;
}

/** null = there is no printer to ask. */
export function fitAnswer(results: readonly FitPrinterResult[]): FitAnswer | null {
  if (results.length === 0) return null;
  const fits = results.filter((r) => r.verdict === "fits");
  if (fits.length > 0) {
    const one = fits[0].needs.length === 1;
    return { title: `Fits in ${list(fits.map((r) => r.printer.name))}`, reason: one ? "Its filament is loaded, with enough left." : "Every filament it needs is loaded, with enough left." };
  }
  const unsure = results.find((r) => r.verdict === "unsure");
  if (unsure) return { title: "Check by hand", reason: because(unsure.needs.filter((n) => n.verdict !== "fits"), unsure.printer.name) };
  const closest = results
    .filter((r) => r.verdict === "no")
    .map((r) => ({ name: r.printer.name, gaps: r.needs.filter(missing) }))
    .sort((a, b) => a.gaps.length - b.gaps.length || Number(b.gaps[0].verdict === "short") - Number(a.gaps[0].verdict === "short"))[0];
  if (closest) return { title: "Doesn’t fit as loaded", reason: because(closest.gaps, closest.name) };
  return { title: "No slots set up", reason: "SPOOLROOM can only look into printers whose slots it knows." };
}
