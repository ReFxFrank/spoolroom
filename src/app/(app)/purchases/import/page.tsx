import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { OrderImportScreen } from "@/components/order-import/order-import-screen";
import { PageHeader } from "@/components/ui/page-header";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { formatDateInput } from "@/lib/format";
import { getSettings } from "@/lib/inventory/settings";
import { ContentSkeleton } from "../../locations/_components/content-skeleton";

export const metadata: Metadata = { title: "Import an order" };

/**
 * Import an order (Phase 6): paste the confirmation email, or choose screenshots or a PDF. Every
 * line is matched and shown for review; confirming adds one purchase and its spools as "ordered",
 * which scanning the boxes on arrival flips to in stock.
 */
export default function ImportOrderPage() {
  return (
    <>
      <PageHeader
        title="Import an order"
        description="Paste the order confirmation, or choose screenshots or a PDF. Check every line, then add the spools as ordered."
      />
      <Suspense fallback={<ContentSkeleton rows={3} />}>
        <ImportOrder />
      </Suspense>
    </>
  );
}

async function ImportOrder() {
  await requireSession();
  await connection();
  const settings = getSettings(getDb());
  return <OrderImportScreen currency={settings.currency} today={formatDateInput(new Date())} />;
}
