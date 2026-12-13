import { ChevronRight, FileInput, Plus, Receipt, ShoppingCart } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { RowLink, Table, TBody, TCell, TH, THead, TRow } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { Pill } from "@/components/ui/status-pill";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/format";
import { listPurchases } from "@/lib/inventory/purchases";
import { listSpools } from "@/lib/inventory/spools";
import { ContentSkeleton } from "../locations/_components/content-skeleton";

export const metadata: Metadata = { title: "Purchases" };

export default function PurchasesPage() {
  return (
    <>
      <PageHeader
        title="Purchases"
        actions={
          <>
            <Link href="/purchases/import" className={buttonVariants({ variant: "secondary", size: "sm" })} data-testid="import-order-link">
              <FileInput className="size-4" aria-hidden="true" />
              Import an order
            </Link>
            <Link href="/purchases/new" className={buttonVariants({ variant: "primary", size: "sm" })}>
              <Plus className="size-4" aria-hidden="true" />
              Add purchase
            </Link>
          </>
        }
      />
      <Suspense fallback={<ContentSkeleton />}>
        <PurchaseList />
      </Suspense>
    </>
  );
}

function spoolCountLabel(n: number): string {
  return n === 1 ? "1 spool" : `${n} spools`;
}

async function PurchaseList() {
  await requireSession();
  await connection();
  const db = getDb();
  const purchases = listPurchases(db);

  if (purchases.length === 0) {
    return (
      <Card>
        <EmptyState
          icon={Receipt}
          title="No purchases yet"
          description="Record an order to track what it cost and receive its spools in one tap when the box arrives."
          actions={
            <Link href="/purchases/new" className={buttonVariants({ variant: "primary" })}>
              Add a purchase
            </Link>
          }
        />
      </Card>
    );
  }

  const awaiting = new Map<number, number>();
  for (const s of listSpools(db, { status: ["ordered"] })) {
    if (s.purchaseId !== null) awaiting.set(s.purchaseId, (awaiting.get(s.purchaseId) ?? 0) + 1);
  }

  return (
    <>
      {/* Phones: cards. */}
      <ul className="flex flex-col gap-2 lg:hidden">
        {purchases.map((p) => {
          const ordered = awaiting.get(p.id) ?? 0;
          return (
            <li key={p.id} className="surface flex items-center gap-1 pr-2 transition-colors duration-150 ease-out hover:bg-hover">
              <Link
                href={`/purchases/${p.id}`}
                className="flex min-w-0 flex-1 items-center gap-3 p-4 active:bg-press"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="truncate text-base font-medium text-fg">{p.vendor}</span>
                    {ordered > 0 ? <Pill tone="violet">Awaiting delivery</Pill> : null}
                  </div>
                  <p className="muted mt-0.5 text-sm">
                    {p.orderNumber ? <span className="mono">{p.orderNumber} · </span> : null}
                    {formatDate(p.orderedAt ?? p.receivedAt ?? p.createdAt)} · {spoolCountLabel(p.spoolCount)}
                  </p>
                </div>
                <span className="tabular shrink-0 text-base font-medium text-fg">
                  {formatMoney(p.computedTotalCents, p.currency)}
                </span>
                <ChevronRight className="size-[1.125rem] shrink-0 text-fg-muted" aria-hidden="true" />
              </Link>
              {p.spoolCount > 0 ? (
                <Link
                  href={`/reorder?purchase=${p.id}`}
                  className={buttonVariants({ variant: "secondary", size: "icon", className: "shrink-0" })}
                  aria-label={`Reorder ${p.vendor}${p.orderNumber ? ` ${p.orderNumber}` : ""}`}
                  data-testid="reorder-row"
                >
                  <ShoppingCart className="size-4" aria-hidden="true" />
                </Link>
              ) : null}
            </li>
          );
        })}
      </ul>

      {/* Desktop: dense table. */}
      <div className="hidden lg:block">
        <Table aria-label="Purchases">
          <THead>
            <TRow>
              <TH>Vendor</TH>
              <TH>Order number</TH>
              <TH>Ordered</TH>
              <TH>Received</TH>
              <TH numeric>Spools</TH>
              <TH numeric>Total</TH>
              <TH>Status</TH>
              <TH><span className="sr-only">Reorder</span></TH>
            </TRow>
          </THead>
          <TBody>
            {purchases.map((p) => {
              const ordered = awaiting.get(p.id) ?? 0;
              return (
                <TRow key={p.id} interactive>
                  <TCell>
                    <RowLink href={`/purchases/${p.id}`} className="font-medium text-fg">
                      {p.vendor}
                    </RowLink>
                  </TCell>
                  <TCell>{p.orderNumber ? <span className="mono">{p.orderNumber}</span> : <span className="muted">—</span>}</TCell>
                  <TCell className="tabular">{formatDate(p.orderedAt)}</TCell>
                  <TCell className="tabular">{formatDate(p.receivedAt)}</TCell>
                  <TCell numeric>{p.spoolCount}</TCell>
                  <TCell numeric>{formatMoney(p.computedTotalCents, p.currency)}</TCell>
                  <TCell>
                    {ordered > 0 ? (
                      <Pill tone="violet">Awaiting delivery</Pill>
                    ) : p.receivedAt ? (
                      <span className="muted text-sm">Received</span>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </TCell>
                  <TCell>
                    {p.spoolCount > 0 ? (
                      <Link href={`/reorder?purchase=${p.id}`} className="text-sm underline underline-offset-2" aria-label={`Reorder ${p.vendor}${p.orderNumber ? ` ${p.orderNumber}` : ""}`}>
                        Reorder
                      </Link>
                    ) : null}
                  </TCell>
                </TRow>
              );
            })}
          </TBody>
        </Table>
      </div>
    </>
  );
}
