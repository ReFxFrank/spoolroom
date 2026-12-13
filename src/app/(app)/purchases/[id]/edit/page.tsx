import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { Card, CardTitle } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { PageHeader } from "@/components/ui/page-header";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { formatDateInput } from "@/lib/format";
import { getPurchaseDetail } from "@/lib/inventory/purchases";
import { deletePurchaseAction, updatePurchaseAction } from "../../actions";
import { ActionForm } from "../../../locations/_components/action-form";
import { ContentSkeleton } from "../../../locations/_components/content-skeleton";
import { centsToInput } from "../../_components/money";
import { PurchaseForm } from "../../_components/purchase-form";
import { vendorSuggestions } from "../../_lib/data";

export const metadata: Metadata = { title: "Edit purchase" };

export default function EditPurchasePage({ params }: PageProps<"/purchases/[id]/edit">) {
  return (
    <div className="max-w-2xl">
      <Suspense fallback={<ContentSkeleton rows={3} />}>
        <EditPurchase params={params} />
      </Suspense>
    </div>
  );
}

async function EditPurchase({ params }: { params: PageProps<"/purchases/[id]/edit">["params"] }) {
  await requireSession();
  const { id: rawId } = await params;
  if (!/^\d{1,9}$/.test(rawId)) notFound();
  await connection();
  const db = getDb();
  const detail = getPurchaseDetail(db, Number(rawId));
  if (!detail) notFound();
  const { purchase, spools, totals } = detail;

  return (
    <>
      <PageHeader title="Edit purchase" description={purchase.vendor} />
      <div className="flex flex-col gap-4">
        <Card>
          <PurchaseForm
            action={updatePurchaseAction}
            defaults={{
              id: purchase.id,
              vendor: purchase.vendor,
              orderNumber: purchase.orderNumber ?? "",
              orderedAt: formatDateInput(purchase.orderedAt),
              receivedAt: formatDateInput(purchase.receivedAt),
              subtotalCents: centsToInput(purchase.subtotalCents),
              shippingCents: purchase.shippingCents ? centsToInput(purchase.shippingCents) : "",
              taxCents: purchase.taxCents ? centsToInput(purchase.taxCents) : "",
              discountCents: purchase.discountCents ? centsToInput(purchase.discountCents) : "",
              totalCents: centsToInput(purchase.totalCents),
              currency: purchase.currency,
              notes: purchase.notes ?? "",
            }}
            spoolsTotalCents={totals.spoolsTotalCents}
            vendorSuggestions={vendorSuggestions(db)}
            submitLabel="Save changes"
            cancelHref={`/purchases/${purchase.id}`}
          />
        </Card>

        <Card aria-labelledby="delete-title">
          <CardTitle id="delete-title">Delete purchase</CardTitle>
          {spools.length > 0 ? (
            <p className="muted mt-1 text-sm">
              This order has {spools.length === 1 ? "1 spool" : `${spools.length} spools`}, so it stays for your spending
              history. Remove its spools from the order first if it was entered by mistake.
            </p>
          ) : (
            <>
              <p className="muted mt-1 mb-3 text-sm">This order has no spools. Deleting it can&rsquo;t be undone.</p>
              <ActionForm action={deletePurchaseAction} hidden={{ id: purchase.id }}>
                <ConfirmButton submit confirmLabel="Tap again to delete" pendingLabel="Deleting…">
                  Delete purchase
                </ConfirmButton>
              </ActionForm>
            </>
          )}
        </Card>
      </div>
    </>
  );
}
