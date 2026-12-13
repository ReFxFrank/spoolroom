import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageHeader } from "@/components/ui/page-header";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { formatDate, formatDateInput } from "@/lib/format";
import { productPickerItems } from "@/lib/inventory/products";
import { listPurchases } from "@/lib/inventory/purchases";
import { getSpoolDetail } from "@/lib/inventory/spools";
import { FormSkeleton } from "../../_components/skeletons";
import { codeFromSegment, safeDecode } from "../../_lib/spool-code";
import { centsToInput, currencyUnit } from "../../_lib/currency";
import { EditSpoolForm } from "./edit-spool-form";

export async function generateMetadata({ params }: PageProps<"/inventory/[code]/edit">): Promise<Metadata> {
  const { code } = await params;
  const normalized = codeFromSegment(code);
  return { title: normalized ? `Edit ${normalized}` : "Edit spool" };
}

export default function EditSpoolPage({ params }: PageProps<"/inventory/[code]/edit">) {
  return (
    <Suspense
      fallback={
        <>
          <PageHeader title="Edit spool" />
          <FormSkeleton fields={8} />
        </>
      }
    >
      <EditSpool params={params} />
    </Suspense>
  );
}

async function EditSpool({ params }: { params: Promise<{ code: string }> }) {
  await requireSession();
  const { code: rawCode } = await params;
  await connection();
  const db = getDb();

  const code = codeFromSegment(rawCode);
  const detail = code ? getSpoolDetail(db, code) : null;
  if (!detail) notFound();
  if (safeDecode(rawCode) !== detail.spool.code) redirect(`/inventory/${detail.spool.code}/edit`);

  const { spool } = detail;
  const items = productPickerItems(db);
  const purchases = listPurchases(db).map((p) => ({
    id: p.id,
    label: [p.vendor, p.orderNumber ? `#${p.orderNumber}` : null, formatDate(p.orderedAt ?? p.receivedAt ?? p.createdAt)]
      .filter(Boolean)
      .join(" · "),
  }));

  return (
    <>
      <PageHeader title={`Edit ${spool.code}`} description={detail.item.productLabel} />
      <EditSpoolForm
        spool={{
          id: spool.id,
          code: spool.code,
          productId: spool.productId,
          pricePaid: centsToInput(spool.pricePaidCents),
          purchaseId: spool.purchaseId === null ? "" : String(spool.purchaseId),
          batchNumber: spool.batchNumber ?? "",
          notes: spool.notes ?? "",
          orderedAt: formatDateInput(spool.orderedAt),
          receivedAt: formatDateInput(spool.receivedAt),
          openedAt: formatDateInput(spool.openedAt),
          emptiedAt: formatDateInput(spool.emptiedAt),
          driedAt: formatDateInput(spool.driedAt),
          showEmptied: spool.emptiedAt !== null || spool.status === "empty" || spool.status === "archived",
        }}
        productArchived={!items.some((it) => it.id === spool.productId)}
        items={items}
        purchases={purchases}
        currencyUnit={currencyUnit(detail.currency)}
        today={formatDateInput(new Date())}
      />
    </>
  );
}
