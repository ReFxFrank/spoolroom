import { ExternalLink } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { groupStockText } from "@/components/staples/any-brand-card";
import { StapleGroupForm } from "@/components/staples/staple-group-form";
import { Swatch } from "@/components/swatch";
import { Card, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { Pill } from "@/components/ui/status-pill";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { formatDate } from "@/lib/format";
import { getStapleGroupItem } from "@/lib/inventory/staple-groups";
import { forecastBasisText } from "@/lib/forecast/logic";
import { stapleRuleText } from "@/lib/shopping/logic";

export const metadata: Metadata = { title: "Any-brand staple" };

export default function StapleGroupPage({ params, searchParams }: PageProps<"/staples/[id]">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <StapleGroupView params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function StapleGroupView({
  params,
  searchParams,
}: {
  params: PageProps<"/staples/[id]">["params"];
  searchParams: PageProps<"/staples/[id]">["searchParams"];
}) {
  await requireSession();
  const [{ id: raw }, sp] = await Promise.all([params, searchParams]);
  const id = /^\d{1,9}$/.test(raw) ? Number(raw) : 0;
  if (!id) notFound();
  await connection();
  const g = getStapleGroupItem(getDb(), id);
  if (!g) notFound();
  const created = sp.saved === "created";

  return (
    <div className="max-w-2xl">
      <PageHeader
        title={`${g.typeLabel} ${g.colorLabel}`}
        description={`Any brand. ${stapleRuleText(g)}.`}
        actions={g.low ? <Pill tone="amber">Low</Pill> : null}
      />
      {created ? (
        <p role="status" className="surface-raised mb-4 p-3 text-sm text-fg">
          Saved. Every {g.typeLabel} {g.colorLabel} counts now, whichever brand.
        </p>
      ) : null}
      <div className="flex flex-col gap-4">
        <Card aria-labelledby="group-rule">
          <CardTitle id="group-rule">Rule</CardTitle>
          <p className="muted mt-1 mb-3 text-sm tabular" data-testid="group-now">
            {g.low ? <span className="font-medium text-fg">Low now: </span> : "Now: "}
            {groupStockText(g)}
          </p>
          <p className="muted -mt-2 mb-3 text-sm tabular" data-testid="group-forecast">
            {forecastBasisText(g.forecast.rate, { acrossBrands: true })}
          </p>
          <StapleGroupForm
            mode={{ kind: "edit", groupId: g.groupId, removeNext: "home" }}
            minSealed={g.minSealed}
            minGrams={g.minGrams}
            minDays={g.minDays ?? null}
          />
        </Card>

        <Card aria-labelledby="group-products">
          <CardTitle id="group-products">Matching products</CardTitle>
          <p className="muted mt-1 text-sm">
            Every product of type {g.typeLabel} named &ldquo;{g.colorLabel}&rdquo; (archived ones don&apos;t count). The shopping list
            suggests the one you bought last.
          </p>
          {g.products.length === 0 ? (
            <p className="mt-3 text-sm text-fg">No product matches yet. Add one in the Catalog and it counts here.</p>
          ) : (
            <ul className="mt-2 flex flex-col divide-y divide-line" data-testid="group-products">
              {g.products.map((p, i) => (
                <li key={p.productId} className="flex items-center justify-between gap-3 py-2.5">
                  <Link href={`/catalog/${p.productId}`} className="-mx-2 flex min-h-11 min-w-0 flex-1 flex-col justify-center gap-1 rounded-md px-2 hover:bg-hover">
                    <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
                      {p.label}
                      {i === 0 ? <Pill tone="blue">Bought last</Pill> : null}
                    </span>
                    <Swatch name={p.colorName} hex={p.swatchHex} size="sm" layout="inline" />
                    <span className="text-xs text-fg-muted tabular">
                      {p.onHand} on hand{p.ordered > 0 ? ` · ${p.ordered} on order` : ""}
                      {p.lastBoughtAt !== null ? ` · last ${formatDate(p.lastBoughtAt)}` : " · never bought"}
                    </span>
                  </Link>
                  {p.storeUrl ? (
                    <a
                      href={p.storeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="link inline-flex min-h-11 shrink-0 items-center gap-1 text-sm"
                    >
                      Store
                      <ExternalLink className="size-3.5" aria-hidden="true" />
                      <span className="sr-only"> for {p.label} (opens in a new tab)</span>
                    </a>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
