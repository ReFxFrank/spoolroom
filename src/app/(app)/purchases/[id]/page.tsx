import { PackageCheck, Pencil, Plus, ShoppingCart } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { SubmitButton } from "@/components/forms/submit-button";
import { buttonVariants } from "@/components/ui/button";
import { Figure } from "@/components/motion/rolling-number";
import { SpoolStand, Shelf } from "@/components/spools/stand";
import { KeyValueList, type KeyValueItem } from "@/components/ui/key-value";
import { PageHeader } from "@/components/ui/page-header";
import { Section } from "@/components/ui/section";
import { Pill, StatusPill } from "@/components/ui/status-pill";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/format";
import { foldText } from "@/lib/inventory/product-search";
import { getPurchaseDetail } from "@/lib/inventory/purchases";
import type { SpoolListItem } from "@/lib/inventory/queries";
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
          <span className="font-semibold">{money(totals.totalCents)}</span>
        ) : null,
    },
  ];
  if (totals.storedTotalCents !== null && totals.spoolsTotalCents !== null && totals.spoolsTotalCents !== totals.storedTotalCents) {
    totalItems.push({ label: "Spool prices add up to", value: money(totals.spoolsTotalCents) });
  }

  const coming = spools.filter((s) => s.status === "ordered");
  const here = spools.filter((s) => s.status !== "ordered");
  const shelf = (list: SpoolListItem[]) => (
    <Shelf className="orders-shelf">
      {list.map((s) => (
        <li key={s.id}>
          <Link href={`/inventory/${s.code}`} className="stand-cell">
            <SpoolStand
              spool={s}
              picture={pictures.get(s.productId)}
              turn="row"
              facts={
                <>
                  <span className="stand-grams">
                    {money(s.pricePaidCents)} <span className="stand-code">{s.code}</span>
                  </span>
                  <span>{s.productLabel}</span>
                  <StatusPill status={s.status} />
                </>
              }
            />
          </Link>
          <ActionForm action={detachSpoolAction} hidden={{ purchaseId: purchase.id, spoolId: s.id }} className="orders-stand-action">
            <SubmitButton variant="ghost" size="sm" pendingLabel="…" aria-label={`Remove ${s.code} from this order`}>
              Remove
            </SubmitButton>
          </ActionForm>
        </li>
      ))}
    </Shelf>
  );

  return (
    <div className="flex flex-col gap-9">
      <PageHeader
        title={purchase.vendor}
        className="mb-0 lg:mb-0"
        description={
          <>
            {[
              purchase.orderNumber,
              purchase.orderedAt ? `Ordered ${formatDate(purchase.orderedAt)}` : null,
              purchase.receivedAt ? `Received ${formatDate(purchase.receivedAt)}` : null,
            ]
              .filter(Boolean)
              .join(" · ")}{" "}
            {orderedCount > 0 ? <Pill tone="outline">Awaiting delivery</Pill> : null}
          </>
        }
        actions={
          <>
            {spools.length > 0 ? (
              <Link
                href={`/reorder?purchase=${purchase.id}`}
                className={buttonVariants({ variant: orderedCount > 0 ? "secondary" : "primary", size: "sm" })}
                data-testid="reorder-link"
              >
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

      {totals.totalCents !== null ? (
        <p className="orders-figure">
          <Figure value={money(totals.totalCents)} />
          {totals.totalSource ? <span className="caption">{TOTAL_SOURCE_NOTE[totals.totalSource]}</span> : null}
        </p>
      ) : null}

      {coming.length > 0 ? (
        <Section title={orderedCount === 1 ? "1 spool on the way" : `${orderedCount} spools on the way`}>
          {shelf(coming)}
          <p className="caption mt-3 mb-3 max-w-prose">
            When the box arrives, receive the order: its spools become sealed, and today becomes the received date unless one is set.
          </p>
          <ActionForm action={receivePurchaseAction} hidden={{ id: purchase.id }}>
            <SubmitButton pendingLabel="Receiving…" className="w-full sm:w-auto sm:self-start">
              <PackageCheck className="size-[1.125rem]" aria-hidden="true" />
              Receive order
            </SubmitButton>
          </ActionForm>
        </Section>
      ) : null}

      <Section title={here.length > 0 || coming.length === 0 ? "Spools" : "Add to this order"} count={here.length > 0 ? here.length : undefined}>
        {spools.length === 0 ? (
          <p className="muted mb-3 text-sm">No spools on this order yet. Add new ones, or attach spools you already entered.</p>
        ) : here.length > 0 ? (
          shelf(here)
        ) : null}
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <Link href={`/inventory/new?purchase=${purchase.id}`} className={buttonVariants({ variant: "secondary" })}>
            <Plus className="size-4" aria-hidden="true" />
            Add spools to this order
          </Link>
          <AttachSpoolsSheet purchaseId={purchase.id} candidates={candidates} currency={purchase.currency} />
        </div>
      </Section>

      <div className="grid gap-9 lg:grid-cols-2 lg:items-start lg:gap-12">
        <Section title="Totals" action={<span className="muted text-sm">{purchase.currency}</span>}>
          <KeyValueList items={totalItems} />
        </Section>
        <Section title="Order">
          <KeyValueList
            items={[
              { label: "Vendor", value: purchase.vendor },
              { label: "Order number", value: purchase.orderNumber, mono: true },
              { label: "Ordered", value: purchase.orderedAt ? formatDate(purchase.orderedAt) : null },
              { label: "Received", value: purchase.receivedAt ? formatDate(purchase.receivedAt) : null },
              {
                label: "Notes",
                value: purchase.notes ? <span className="whitespace-pre-line">{purchase.notes}</span> : null,
                wide: Boolean(purchase.notes),
              },
            ]}
          />
        </Section>
      </div>
    </div>
  );
}
