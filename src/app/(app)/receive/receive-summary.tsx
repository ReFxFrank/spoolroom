"use client";

import { AlertTriangle, CheckCircle2, Printer, ScanLine } from "lucide-react";
import Link from "next/link";
import { ProductThumb } from "@/components/pictures/product-thumb";
import { Swatch } from "@/components/swatch";
import { Button, buttonVariants } from "@/components/ui/button";
import { formatMoney } from "@/lib/format";
import { pickerSwatchHex } from "@/lib/inventory/product-search";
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
    <section aria-labelledby="receive-done-title" className="flex max-w-2xl flex-col gap-5">
      <div className="surface flex flex-col gap-4 p-4 lg:p-5">
        <div className="flex items-start gap-3">
          <CheckCircle2 className="mt-0.5 size-6 shrink-0 text-success" aria-hidden="true" />
          <div className="min-w-0">
            <h2 id="receive-done-title" className="text-lg font-semibold text-fg" tabIndex={-1}>
              Saved {plural(total, "spool")}
            </h2>
            <p className="muted mt-1 text-sm">
              {parts.join(", ")}
              {parts.length ? ". " : ""}
              {summary.vendor}
              {summary.orderNumber ? `, order ${summary.orderNumber}` : ""}
              {summary.totalCents !== null ? ` · ${formatMoney(summary.totalCents, summary.currency)}` : ""}
            </p>
          </div>
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <Link href={labelsHref(ids)} className={cn(buttonVariants({ variant: "primary" }), "min-h-12")}>
            <Printer className="size-4" aria-hidden="true" />
            Print labels for these
          </Link>
          <Link href={`/purchases/${summary.purchaseId}`} className={buttonVariants({ variant: "secondary" })}>
            {summary.purchaseReused ? "View the order" : "View the purchase"}
          </Link>
          <Button variant="ghost" onClick={onAnother}>
            <ScanLine className="size-4" aria-hidden="true" />
            Receive another delivery
          </Button>
        </div>
      </div>

      {learned.length > 0 || problems.length > 0 ? (
        <section aria-labelledby="receive-done-codes" className="flex flex-col gap-2">
          <h3 id="receive-done-codes" className="section-title">
            Barcodes
          </h3>
          <ul className="surface divide-y divide-line overflow-hidden">
            {learned.map((b, i) => (
              <li key={`l${i}`} className="flex items-start gap-3 px-4 py-3 text-sm">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
                <span className="min-w-0">
                  {b.outcome === "learned" ? "Learned" : "Confirmed"} <span className="mono text-xs">{b.display}</span> for{" "}
                  {b.productLabel}. The next box scans instantly.
                </span>
              </li>
            ))}
            {problems.map((b, i) => (
              <li key={`p${i}`} className="flex items-start gap-3 px-4 py-3 text-sm">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
                <span className="min-w-0">
                  <span className="mono text-xs">{b.display}</span>{" "}
                  {b.outcome === "conflict"
                    ? `wasn't saved for ${b.productLabel}: ${b.message ?? "it's saved for another product."} The spools were still added; fix the code in Settings.`
                    : `was skipped${b.message ? `: ${b.message}` : "."}`}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="receive-done-spools" className="flex flex-col gap-2">
        <h3 id="receive-done-spools" className="section-title">
          Spools
        </h3>
        <ul className="surface divide-y divide-line overflow-hidden">
          {summary.spools.map((s) => (
            <li key={s.id}>
              <Link
                href={`/inventory/${encodeURIComponent(s.code)}`}
                className="flex min-h-14 items-center gap-3 px-4 py-2.5 hover:bg-hover"
              >
                <ProductThumb product={s} picture={s.picture} size="xs" />
                <span className="mono w-14 shrink-0 text-xs text-fg-2">{s.code}</span>
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="truncate text-sm text-fg">{s.label}</span>
                  <Swatch name={s.colorName} hex={pickerSwatchHex(s)} size="xs" layout="inline" />
                </span>
                {s.fromOrder ? <span className="shrink-0 text-xs text-fg-muted">From order</span> : null}
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </section>
  );
}
