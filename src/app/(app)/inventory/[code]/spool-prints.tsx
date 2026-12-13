// Spool page: the prints that used this spool (print history), newest first, each linking to its page.
import { PrintEnglish } from "@/components/print-english";
import Link from "next/link";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDate, formatGrams, formatMoney } from "@/lib/format";
import { PRINT_OUTCOME_LABEL } from "@/lib/prints/models";
import type { SpoolPrintItem } from "@/lib/prints/service";

const STATUS_NOTE: Record<SpoolPrintItem["status"], string | null> = {
  booked: null,
  skipped: "already counted by a newer weigh-in or AMS value",
  unbooked: "not booked to this spool",
};

export function SpoolPrints({ items, total }: { items: SpoolPrintItem[]; total: number }) {
  if (total === 0) return null;
  return (
    <Card aria-labelledby="spool-prints-title" data-testid="spool-prints">
      <CardHeader>
        <CardTitle id="spool-prints-title">Prints</CardTitle>
        <span className="muted text-sm tabular">{total === 1 ? "1 print" : `${total} prints`}</span>
      </CardHeader>
      <ul className="flex flex-col divide-y divide-line">
        {items.map((p) => {
          const note = STATUS_NOTE[p.status];
          return (
            <li key={`${p.jobId}-${p.slotLabel}`} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2.5 first:pt-0 last:pb-0" data-testid="spool-print">
              <span className="flex min-w-0 flex-col">
                <span className="text-sm break-words">
                  <Link href={`/prints/${p.jobId}`} className="link">
                    {p.name}
                  </Link>
                  <PrintEnglish english={p.englishName} />
                </span>
                <span className="muted text-xs">
                  {formatDate(p.startedAt)} · {p.printerName}
                  {p.outcome !== "finished" ? ` · ${PRINT_OUTCOME_LABEL[p.outcome]}` : ""}
                  {note ? ` · ${note}` : ""}
                </span>
              </span>
              <span className="text-sm text-fg tabular">
                {formatGrams(p.grams)}
                <span className="muted"> · {p.costCents !== null && p.currency ? formatMoney(Math.round(p.costCents), p.currency) : "no price"}</span>
              </span>
            </li>
          );
        })}
      </ul>
      {total > items.length ? <p className="muted mt-3 text-xs">The newest {items.length} of {total} prints.</p> : null}
    </Card>
  );
}
