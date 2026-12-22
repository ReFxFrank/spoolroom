/**
 * One print in a list: name, printer and time, what it used and cost, and its band of filament.
 * Server component; used on Prints (with check boxes while prints are picked for a project) and on
 * a project's page.
 */
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { gramsText, moneyText } from "@/app/(app)/prints/_lib/format";
import { PrintEnglish } from "@/components/print-english";
import { PrintBar } from "@/components/spools/print-bar";
import { formatDuration } from "@/lib/prints/models";
import type { PrintListItem } from "@/lib/prints/service";
import { FilamentBand, FilamentColors } from "./filament-band";
import { bandParts } from "./filament-band-logic";
import { lineColors, noPriceFor, outcomeText } from "./print-look";

function costText(p: PrintListItem): string {
  if (p.outcome === "printing") return "printing";
  switch (p.costState) {
    case "full":
      return moneyText(p.cost);
    case "partial":
      return `${moneyText(p.cost)} + ${noPriceFor(p.unpricedG)}`;
    case "none":
      return "No price";
    default:
      return p.status === "awaiting_task" ? "Waiting for the grams" : "Not booked";
  }
}

export function PrintRow({
  print: p,
  at,
  now,
  longestG,
  selectForm = null,
  ids = "print",
}: {
  print: PrintListItem;
  /** When it started, as this list says it. */
  at: string;
  now: number;
  /** Grams of the biggest print in the list: the longest band. */
  longestG: number;
  /** The form its check box belongs to, while prints are picked. */
  selectForm?: string | null;
  /** What its test ids start with. */
  ids?: "print" | "project-print";
}) {
  const running = p.outcome === "printing";
  const colors = lineColors(p.lines);
  const body = (
    <>
      <span className="prints-row-text">
        <span className="row-title">
          <span data-testid={`${ids}-name`}>{p.name}</span>
          <PrintEnglish english={p.englishName} />
        </span>
        <span className="row-sub">
          {p.printerName} · {at} · <span className="whitespace-nowrap">{running ? `${formatDuration(now - p.startedAt)} so far` : formatDuration(p.durationMs)}</span>
        </span>
        <span className={p.outcome === "finished" ? "sr-only" : "row-sub prints-outcome"} data-outcome={p.outcome}>
          {outcomeText(p.outcome, p.lastPercent)}
        </span>
      </span>
      <span className="prints-row-value">
        <span className={p.gramsTotal === null && running ? "row-sub" : "prints-row-grams"} data-testid={`${ids}-grams`}>
          {p.gramsTotal !== null ? gramsText(p.gramsTotal) : running ? "Grams after it ends" : "—"}
        </span>
        <span className={running ? "sr-only" : "row-sub"} data-testid={`${ids}-cost`}>
          {costText(p)}
        </span>
      </span>
      <span className="prints-row-band">
        {running ? <PrintBar percent={p.lastPercent} hex={colors.length === 1 ? colors[0].hex : null} label={`${p.name}: progress`} /> : <FilamentBand parts={bandParts(colors)} of={longestG} />}
      </span>
      <FilamentColors colors={colors} testId="print-chip" className="prints-row-colors" />
    </>
  );
  if (selectForm) {
    // The whole row is the check box's label.
    return (
      <li data-testid={`${ids}-row`}>
        <label className="prints-row prints-row-pick">
          <input type="checkbox" name="printIds" value={p.id} form={selectForm} className="prints-check" aria-label={`Select ${p.name}`} />
          {body}
        </label>
      </li>
    );
  }
  return (
    <li data-testid={ids === "print" ? "print-row" : ids}>
      <Link href={`/prints/${p.id}`} className="prints-row">
        {body}
        <ChevronRight className="row-chevron" aria-hidden="true" />
      </Link>
    </li>
  );
}

/** Grams of the biggest print in a list. */
export const longestOf = (prints: readonly PrintListItem[]) => prints.reduce((most, p) => Math.max(most, p.gramsTotal ?? 0), 0);
