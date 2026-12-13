// Product page: "Also keep any brand of PLA Matte Charcoal" (server component; the form is client).
import { ChevronRight, Layers } from "lucide-react";
import Link from "next/link";
import { Card } from "@/components/ui/card";
import { formatGrams } from "@/lib/format";
import type { StapleGroupItem, StapleGroupKeys } from "@/lib/inventory/staple-groups";
import { daysLeftText } from "@/lib/forecast/logic";
import { stapleRuleText } from "@/lib/shopping/logic";
import { StapleGroupForm } from "./staple-group-form";

/** "2 sealed · 1 in use · 1,820 g on hand · about 3 weeks left · 1 on order" across every matching product. */
export function groupStockText(g: StapleGroupItem): string {
  return [
    `${g.sealed} sealed`,
    g.inUse > 0 ? `${g.inUse} in use` : null,
    `${formatGrams(Math.floor(g.remainingG))} on hand`,
    g.forecast.daysLeft !== null ? daysLeftText(g.forecast.daysLeft) : null,
    g.ordered > 0 ? `${g.ordered} on order` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function AnyBrandCard({ productId, keys, item }: { productId: number; keys: StapleGroupKeys; item: StapleGroupItem | null }) {
  const name = `${keys.typeLabel} ${keys.colorLabel}`;
  if (!item) {
    return (
      <Card data-testid="any-brand-card">
        <details className="group">
          <summary className="-my-2 flex min-h-11 cursor-pointer list-none items-center gap-3 py-2 text-sm font-medium text-fg">
            <Layers className="size-5 shrink-0 text-fg-muted" aria-hidden="true" />
            <span className="min-w-0 flex-1">Also keep any brand of {name}</span>
            <ChevronRight className="size-4 shrink-0 text-fg-muted transition-transform group-open:rotate-90" aria-hidden="true" />
          </summary>
          <div className="mt-3 flex flex-col gap-3">
            <p className="muted text-sm leading-relaxed">
              Counts every {keys.typeLabel} spool named &ldquo;{keys.colorLabel}&rdquo;, whichever brand. Colors match by name, not by
              hex, because brands mix the same color a little differently. This product&apos;s own staple rule, if any, stays as it is.
            </p>
            <StapleGroupForm mode={{ kind: "product", productId }} />
          </div>
        </details>
      </Card>
    );
  }
  const brandCount = new Set(item.products.map((p) => p.brandName)).size;
  return (
    <Card data-testid="any-brand-card">
      <div className="flex items-start gap-3">
        <Layers className={item.low ? "mt-0.5 size-5 shrink-0 text-warning" : "mt-0.5 size-5 shrink-0 text-fg-muted"} aria-hidden="true" />
        <div className="min-w-0">
          <h2 className="section-title">Any brand of {name}</h2>
          <p className="mt-1 text-sm text-fg" data-testid="any-brand-rule">
            {stapleRuleText(item)}, counting {item.products.length} product{item.products.length === 1 ? "" : "s"} from {brandCount} brand
            {brandCount === 1 ? "" : "s"}.
          </p>
          <p className="muted mt-1 text-sm tabular" data-testid="any-brand-now">
            {item.low ? <span className="font-medium text-fg">Low now: </span> : "Now: "}
            {groupStockText(item)}
          </p>
          <Link href={`/staples/${item.groupId}`} className="link mt-1 inline-flex min-h-11 items-center gap-0.5 text-sm lg:min-h-0">
            Matching products
            <ChevronRight className="size-4" aria-hidden="true" />
          </Link>
        </div>
      </div>
      <div className="mt-3">
        <StapleGroupForm mode={{ kind: "edit", groupId: item.groupId }} minSealed={item.minSealed} minGrams={item.minGrams} minDays={item.minDays ?? null} />
      </div>
    </Card>
  );
}
