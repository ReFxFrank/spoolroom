import type { Metadata } from "next";
import { FileInput } from "lucide-react";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { getDb } from "@/db/client";
import { buttonVariants } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { requireSession } from "@/lib/auth/session";
import { formatDateInput } from "@/lib/format";
import { listBrands } from "@/lib/inventory/brands";
import { locationOptions } from "@/lib/inventory/locations";
import { MATERIAL_SUGGESTIONS, foldText } from "@/lib/inventory/product-search";
import { listMaterials } from "@/lib/inventory/products";
import { getSettings } from "@/lib/inventory/settings";
import { vendorSuggestions } from "../purchases/_lib/data";
import { scanAppOrigin } from "./data";
import { ReceiveScreen } from "./receive-screen";

export const metadata: Metadata = { title: "Receive a delivery" };

/**
 * Receiving session: unpack a box of several spools. Scan box after box into a running list,
 * check prices, then save everything under one purchase with shipping and tax.
 */
export default function ReceivePage() {
  return (
    <div className="flex flex-col gap-9">
      <PageHeader
        title="Receive a delivery"
        description="Scan each spool box, check the prices, then save them all at once."
        actions={
          <Link href="/purchases/import" className={buttonVariants({ variant: "secondary", size: "sm" })} data-testid="import-order-link">
            <FileInput className="size-4" aria-hidden="true" />
            Import an order
          </Link>
        }
      />
      <Suspense fallback={<ReceiveSkeleton />}>
        <ReceiveData />
      </Suspense>
    </div>
  );
}

async function ReceiveData() {
  await requireSession();
  await connection();
  const db = getDb();
  const settings = getSettings(db);

  // Received spools go on a shelf or in a dry box; printer slots are refused by the save.
  const shelves = locationOptions(db)
    .filter((l) => l.printerId === null)
    .map((l) => ({ id: l.id, label: l.label }));
  const sticky = settings.sticky_defaults.locationId;
  const stickyLocationId = shelves.some((l) => l.id === sticky) ? (sticky ?? null) : null;

  const materials = new Map<string, string>();
  for (const m of [...listMaterials(db), ...MATERIAL_SUGGESTIONS]) {
    if (!materials.has(foldText(m))) materials.set(foldText(m), m);
  }

  return (
    <ReceiveScreen
      shelves={shelves}
      defaultVendor={settings.sticky_defaults.vendor ?? settings.default_vendor.trim()}
      defaultLocationId={stickyLocationId}
      vendors={vendorSuggestions(db)}
      currency={settings.currency}
      today={formatDateInput(new Date())}
      appOrigin={scanAppOrigin()}
      brandNames={listBrands(db).map((b) => b.name)}
      materials={[...materials.values()]}
    />
  );
}

function ReceiveSkeleton() {
  return (
    <div role="status" aria-label="Loading" className="receive">
      <div className="flex flex-col gap-4">
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-56 w-full rounded-[1.75rem]" />
        <Skeleton className="h-12 w-full" />
      </div>
      <div className="flex flex-col gap-4">
        <Skeleton className="h-5 w-24" />
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </div>
    </div>
  );
}
