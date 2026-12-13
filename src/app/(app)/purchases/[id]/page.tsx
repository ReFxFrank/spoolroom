import { PackageCheck, Pencil, Plus, ShoppingCart } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { SubmitButton } from "@/components/forms/submit-button";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { KeyValueList, type KeyValueItem } from "@/components/ui/key-value";
import { PageHeader } from "@/components/ui/page-header";
import { Pill, StatusPill } from "@/components/ui/status-pill";
import { ProductThumb } from "@/components/pictures/product-thumb";
import { Swatch } from "@/components/swatch";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/format";
import { foldText } from "@/lib/inventory/product-search";
import { getPurchaseDetail } from "@/lib/inventory/purchases";
import { listSpools } from "@/lib/inventory/spools";
import { productPictures } from "@/lib/pictures/service";
import { detachSpoolAction, receivePurchaseAction } from "../actions";
import { ActionForm } from "../../locations/_components/action-form";
import { ContentSkeleton } from "../../locations/_components/content-skeleton";
import { swatchHexOf } from "../../locations/_lib/views";
import { AttachSpoolsSheet, type AttachCandidate } from "../_components/attach-spools-sheet";

export const metadata: Metadata = { title: "Purchase" };

export default function PurchasePage({ params }: PageProps<"/purchases/[id]">) {
  return (
    <Suspense fallback={<ContentSkeleton />}>
      <PurchaseDetailView params={params} />
    </Suspense>
  );
}

const TOTAL_SOURCE_NOTE = {
  entered: "As entered",
  subtotal: "Subtotal + shipping + tax − discount",
  spools: "Spool prices + shipping + tax − discount",
} as const;

async function PurchaseDetailView({ params }: { params: PageProps<"/purchases/[id]">["params"] }) {
  await requireSession();
  const { id: rawId } = await params;
  if (!/^\d{1,9}$/.test(rawId)) notFound();
  await connection();
  const db = getDb();
  const detail = getPurchaseDetail(db, Number(rawId));
  if (!detail) notFound();
  const { purchase, spools, totals, orderedCount } = detail;
  const money = (cents: number | null) => formatMoney(cents, purchase.currency);
  // One query for every line's picture.
  const pictures = productPictures(
    db,
    spools.map((s) => s.productId),
  );

  const candidates: AttachCandidate[] = listSpools(db, { sort: "code" })
    .filter((s) => s.purchaseId === null)
    .map((s) => ({
      id: s.id,
      code: s.code,
      status: s.status,
      colorName: s.colorName,
      swatchHex: swatchHexOf(s),
      productLabel: s.productLabel,
      pricePaidCents: s.pricePaidCents,
      searchText: foldText([s.code, s.code.replace("-", ""), s.productLabel, s.bambuColorCode ?? "", s.storeHex ?? ""].join(" ")),
    }));

  const totalItems: KeyValueItem[] = [
    {
      label: "Subtotal",
      value:
        totals.subtotalCents !== null
          ? money(totals.subtotalCents)
          : totals.spoolsTotalCents !== null
            ? `${money(totals.spoolsTotalCents)} (spool prices)`
            : null,
    },
    { label: "Shipping", value: totals.shippingCents ? money(totals.shippingCents) : null },
    { label: "Tax", value: totals.taxCents ? money(totals.taxCents) : null },
    { label: "Discount", value: totals.discountCents ? `−${money(totals.discountCents)}` : null },
    {
      label: "Total",
      value:
        totals.totalCents !== null ? (
          <span>
            <span className="text-base font-semibold">{money(totals.totalCents)}</span>
            {totals.totalSource ? <span className="muted block text-xs">{TOTAL_SOURCE_NOTE[totals.totalSource]}</span> : null}
          </span>
        ) : null,
    },
  ];
  if (totals.storedTotalCents !== null && totals.spoolsTotalCents !== null && totals.spoolsTotalCents !== totals.storedTotalCents) {
    totalItems.push({ label: "Spool prices add up to", value: money(totals.spoolsTotalCents) });
  }

  return (
    <>
      <PageHeader
        title={purchase.vendor}
        description={
          <>
            {purchase.orderNumber ? <span className="mono mr-2">{purchase.orderNumber}</span> : null}
            {orderedCount > 0 ? <Pill tone="violet">Awaiting delivery</Pill> : null}
          </>
        }
        actions={
          <>
          {spools.length > 0 ? (
            <Link href={`/reorder?purchase=${purchase.id}`} className={buttonVariants({ variant: "primary", size: "sm" })} data-testid="reorder-link">
              <ShoppingCart className="size-4" aria-hidden="true" />
              Reorder
            </Link>
          ) : null}
          <Link href={`/purchases/${purchase.id}/edit`} className={buttonVariants({ variant: "secondary", size: "sm" })}>
            <Pencil className="size-4" aria-hidden="true" />
            Edit
          </Link>
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:items-start">
        <div className="flex flex-col gap-4">
          {orderedCount > 0 ? (
            <Card aria-labelledby="receive-title">
              <CardTitle id="receive-title">
                {orderedCount === 1 ? "1 spool on the way" : `${orderedCount} spools on the way`}
              </CardTitle>
              <p className="muted mt-1 mb-3 text-sm">
                When the box arrives, receive the order: its spools become sealed, and today becomes the received date unless one is set.
              </p>
              <ActionForm action={receivePurchaseAction} hidden={{ id: purchase.id }}>
                <SubmitButton size="block" pendingLabel="Receiving…" className="sm:w-auto">
                  <PackageCheck className="size-[1.125rem]" aria-hidden="true" />
                  Receive order
                </SubmitButton>
              </ActionForm>
            </Card>
          ) : null}

          <Card aria-labelledby="totals-title">
            <CardHeader>
              <CardTitle id="totals-title">Totals</CardTitle>
              <span className="muted text-xs">{purchase.currency}</span>
            </CardHeader>
            <KeyValueList items={totalItems} />
          </Card>

          <Card aria-labelledby="order-title">
            <CardHeader>
              <CardTitle id="order-title">Order</CardTitle>
            </CardHeader>
            <KeyValueList
              items={[
                { label: "Vendor", value: purchase.vendor },
                { label: "Order number", value: purchase.orderNumber, mono: true },
                { label: "Ordered", value: purchase.orderedAt ? formatDate(purchase.orderedAt) : null },
                { label: "Received", value: purchase.receivedAt ? formatDate(purchase.receivedAt) : null },
                { label: "Notes", value: purchase.notes ? <span className="whitespace-pre-line">{purchase.notes}</span> : null },
              ]}
            />
          </Card>
        </div>

        <Card aria-labelledby="spools-title">
          <CardHeader className="flex-wrap">
            <CardTitle id="spools-title">
              Spools <span className="muted tabular font-normal">({spools.length})</span>
            </CardTitle>
          </CardHeader>
          <div className="mb-4 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
            <Link href={`/inventory/new?purchase=${purchase.id}`} className={buttonVariants({ variant: "primary" })}>
              <Plus className="size-4" aria-hidden="true" />
              Add spools to this order
            </Link>
            <AttachSpoolsSheet purchaseId={purchase.id} candidates={candidates} currency={purchase.currency} />
          </div>
          {spools.length === 0 ? (
            <p className="muted text-sm">
              No spools on this order yet. Add new ones, or attach spools you already entered.
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {spools.map((s) => (
                <li key={s.id} className="flex items-center gap-2 py-2">
                  <Link
                    href={`/inventory/${s.code}`}
                    className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-md px-1 py-1.5 transition-colors duration-150 ease-out hover:bg-hover active:bg-press"
                  >
                    <ProductThumb product={s} picture={pictures.get(s.productId)} />
                    <Swatch name={s.colorName} hex={swatchHexOf(s)} size="md" className="w-32 shrink-0 sm:w-44" />
                    <span className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="truncate text-sm text-fg">{s.productLabel}</span>
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
                        <span className="mono">{s.code}</span>
                        <StatusPill status={s.status} />
                      </span>
                    </span>
                    <span className="tabular shrink-0 text-sm text-fg">{money(s.pricePaidCents)}</span>
                  </Link>
                  <ActionForm action={detachSpoolAction} hidden={{ purchaseId: purchase.id, spoolId: s.id }} className="shrink-0">
                    <SubmitButton variant="ghost" size="sm" pendingLabel="…" aria-label={`Remove ${s.code} from this order`}>
                      Remove
                    </SubmitButton>
                  </ActionForm>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
