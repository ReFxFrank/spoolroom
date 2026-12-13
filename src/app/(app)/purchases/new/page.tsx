import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { formatDateInput } from "@/lib/format";
import { getSettings } from "@/lib/inventory/settings";
import { createPurchaseAction } from "../actions";
import { ContentSkeleton } from "../../locations/_components/content-skeleton";
import { PurchaseForm } from "../_components/purchase-form";
import { vendorSuggestions } from "../_lib/data";

export const metadata: Metadata = { title: "Add purchase" };

export default function NewPurchasePage() {
  return (
    <div className="max-w-2xl">
      <PageHeader
        title="Add purchase"
        description="Record the order first, then add its spools. Every field but the vendor is optional."
      />
      <Suspense fallback={<ContentSkeleton rows={3} />}>
        <NewPurchase />
      </Suspense>
    </div>
  );
}

async function NewPurchase() {
  await requireSession();
  await connection();
  const db = getDb();
  const settings = getSettings(db);
  const vendor = settings.sticky_defaults.vendor ?? settings.default_vendor;
  return (
    <Card>
      <PurchaseForm
        action={createPurchaseAction}
        defaults={{
          vendor,
          orderNumber: "",
          orderedAt: formatDateInput(new Date()),
          receivedAt: "",
          subtotalCents: "",
          shippingCents: "",
          taxCents: "",
          discountCents: "",
          totalCents: "",
          currency: settings.currency,
          notes: "",
        }}
        vendorSuggestions={vendorSuggestions(db)}
        submitLabel="Save purchase"
        cancelHref="/purchases"
      />
    </Card>
  );
}
