"use client";

import Link from "next/link";
import { SpoolStand, Shelf } from "@/components/spools/stand";
import { Button, buttonVariants } from "@/components/ui/button";
import { formatMoney } from "@/lib/format";
import { cn } from "@/lib/utils";
import { labelsHref, plural, type ReceiveSummary } from "./receive-logic";

type ReceiveSummaryViewProps = {
  summary: ReceiveSummary;
  onAnother: () => void;
};

/** After Save: what was received, what was learned, links to the spools and their labels. */
export function ReceiveSummaryView({ summary, onAnother }: ReceiveSummaryViewProps) {
  const total = summary.received + summary.created;
  const learned = summary.barcodes.filter((b) => b.outcome === "learned" || b.outcome === "confirmed");
  const problems = summary.barcodes.filter((b) => b.outcome === "conflict" || b.outcome === "skipped");
  const ids = summary.spools.map((s) => s.id);

  const parts = [
    summary.received > 0 ? `${summary.received} received from the order` : null,
    summary.created > 0 ? `${summary.created} new` : null,
  ].filter(Boolean);

  return (
    <section aria-labelledby="receive-done-title" className="flex flex-col gap-9">
      <div>
        <h2 id="receive-done-title" className="receive-done" tabIndex={-1}>
          Saved {plural(total, "spool")}
        </h2>
        <p className="mt-2 text-fg-2">
          {parts.join(", ")}
          {parts.length ? ". " : ""}
          {summary.vendor}
          {summary.orderNumber ? `, order ${summary.orderNumber}` : ""}
          {summary.totalCents !== null ? ` · ${formatMoney(summary.totalCents, summary.currency)}` : ""}
        </p>
      </div>

      <section aria-labelledby="receive-done-spools">
        <h3 id="receive-done-spools" className="sr-only">
          Spools
        </h3>
        <Shelf>
          {summary.spools.map((s) => (
            <li key={s.id}>
              <Link href={`/inventory/${encodeURIComponent(s.code)}`} className="stand-cell">
                <SpoolStand
                  spool={s}
                  picture={s.picture}
                  turn="row"
                  facts={
                    <>
                      <span className="font-semibold text-fg">{s.code}</span>
                      <span>{s.label}</span>
                      {s.fromOrder ? <span>From order</span> : null}
                    </>
                  }
                />
              </Link>
            </li>
          ))}
        </Shelf>
      </section>

      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <Link href={labelsHref(ids)} className={cn(buttonVariants({ variant: "primary" }), "min-h-[3.25rem] text-base")}>
          Print labels for these
        </Link>
        <Link href={`/purchases/${summary.purchaseId}`} className={cn(buttonVariants({ variant: "secondary" }), "min-h-[3.25rem]")}>
          {summary.purchaseReused ? "View the order" : "View the purchase"}
        </Link>
        <Button variant="ghost" className="min-h-[3.25rem]" onClick={onAnother}>
          Receive another delivery
        </Button>
      </div>

      {learned.length > 0 || problems.length > 0 ? (
        <section aria-labelledby="receive-done-codes" className="max-w-2xl">
          <h3 id="receive-done-codes" className="section-title mb-2">
            Barcodes
          </h3>
          <ul className="rows rows-closed text-sm">
            {problems.map((b, i) => (
              <li key={`p${i}`} className="py-3 text-fg">
                <span className="mono font-semibold">{b.display}</span>{" "}
                {b.outcome === "conflict"
                  ? `wasn't saved for ${b.productLabel}: ${b.message ?? "it's saved for another product."} The spools were still added; fix the code in Settings.`
                  : `was skipped${b.message ? `: ${b.message}` : "."}`}
              </li>
            ))}
            {learned.map((b, i) => (
              <li key={`l${i}`} className="py-3 text-fg-2">
                {b.outcome === "learned" ? "Learned" : "Confirmed"} <span className="mono font-semibold text-fg">{b.display}</span> for {b.productLabel}. The
                next box scans instantly.
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </section>
  );
}
