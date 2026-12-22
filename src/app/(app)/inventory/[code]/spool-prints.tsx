// Spool page: the prints that used this spool (print history), newest first, each linking to its page.
import { PrintEnglish } from "@/components/print-english";
import { Row } from "@/components/ui/rows";
import { Section } from "@/components/ui/section";
import { formatDate, formatGrams, formatMoney } from "@/lib/format";
import { PRINT_OUTCOME_LABEL } from "@/lib/prints/models";
import type { SpoolPrintItem } from "@/lib/prints/service";
import { ShowAll } from "./show-all";

const STATUS_NOTE: Record<SpoolPrintItem["status"], string | null> = {
  booked: null,
  skipped: "already counted by a newer weigh-in or AMS value",
  unbooked: "not booked to this spool",
};

export function SpoolPrints({ items, total }: { items: SpoolPrintItem[]; total: number }) {
  if (total === 0) return null;
  return (
    <Section title="Prints" count={total} data-testid="spool-prints">
      <ShowAll
        rows={items.map((p) => {
          const note = STATUS_NOTE[p.status];
          return (
            <Row
              key={`${p.jobId}-${p.slotLabel}`}
              data-testid="spool-print"
              href={`/prints/${p.jobId}`}
              title={
                <>
                  {p.name}
                  <PrintEnglish english={p.englishName} />
                </>
              }
              sub={
                <>
                  {formatDate(p.startedAt)} · {p.printerName}
                  {p.outcome !== "finished" ? ` · ${PRINT_OUTCOME_LABEL[p.outcome]}` : ""}
                  {note ? ` · ${note}` : ""}
                </>
              }
              value={formatGrams(p.grams)}
              valueSub={p.costCents !== null && p.currency ? formatMoney(Math.round(p.costCents), p.currency) : "no price"}
            />
          );
        })}
      />
      {total > items.length ? <p className="caption mt-3">The newest {items.length} of {total} prints.</p> : null}
    </Section>
  );
}
