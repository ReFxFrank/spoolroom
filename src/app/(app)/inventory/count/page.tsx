import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { getDb } from "@/db/client";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { requireSession } from "@/lib/auth/session";
import { listBrands } from "@/lib/inventory/brands";
import { locationOptions } from "@/lib/inventory/locations";
import { MATERIAL_SUGGESTIONS, foldText } from "@/lib/inventory/product-search";
import { listMaterials, productPickerItems } from "@/lib/inventory/products";
import { getStickyDefaults } from "@/lib/inventory/settings";
import { listSpools } from "@/lib/inventory/spools";
import { productPictures } from "@/lib/pictures/service";
import { ProductSpoolSkeleton } from "../_components/skeletons";
import { RECENT_CHIP_LIMIT } from "./count-logic";
import { CountScreen } from "./count-screen";

export const metadata: Metadata = { title: "Count spools" };

/**
 * Starting inventory mode: enter the spools that are already there, fast, one-handed.
 * One screen: recent-product chips, product search, quantity, fill level, optional location, Add.
 */
export default function CountPage(props: PageProps<"/inventory/count">) {
  return (
    <>
      <PageHeader
        title="Count spools"
        description="Add spools you already own. Pick the product, set how full it is, tap Add."
      />
      <Suspense fallback={<CountSkeleton />}>
        <CountData searchParams={props.searchParams} />
      </Suspense>
    </>
  );
}

async function CountData({ searchParams }: { searchParams: PageProps<"/inventory/count">["searchParams"] }) {
  await requireSession();
  const params = await searchParams;
  await connection();
  const db = getDb();

  const items = productPickerItems(db);
  const itemIds = new Set(items.map((i) => i.id));

  // Products of the most recently added spools, for one-tap chips.
  const recentProductIds: number[] = [];
  for (const s of listSpools(db, { sort: "recent" })) {
    if (!itemIds.has(s.productId) || recentProductIds.includes(s.productId)) continue;
    recentProductIds.push(s.productId);
    if (recentProductIds.length >= RECENT_CHIP_LIMIT) break;
  }

  const locations = locationOptions(db);
  const sticky = getStickyDefaults(db).locationId;
  const stickyLocationId = locations.some((l) => l.id === sticky && l.printerId === null) ? (sticky ?? null) : null;

  const materials = new Map<string, string>();
  for (const m of [...listMaterials(db), ...MATERIAL_SUGGESTIONS]) {
    if (!materials.has(foldText(m))) materials.set(foldText(m), m);
  }

  const rawProduct = Array.isArray(params.product) ? params.product[0] : params.product;
  const preselect = rawProduct && /^\d+$/.test(rawProduct) && itemIds.has(Number(rawProduct)) ? Number(rawProduct) : null;

  return (
    <CountScreen
      items={items}
      recentProductIds={recentProductIds}
      locations={locations.map((l) => ({ id: l.id, label: l.label, inPrinter: l.printerId !== null }))}
      stickyLocationId={stickyLocationId}
      brandNames={listBrands(db).map((b) => b.name)}
      materials={[...materials.values()]}
      initialProductId={preselect}
      pictures={Object.fromEntries(productPictures(db, items.map((i) => i.id)))}
    />
  );
}

function CountSkeleton() {
  return (
    <div role="status" aria-label="Loading" className="inventory-count-screen">
      <ProductSpoolSkeleton />
      <div className="flex flex-col gap-5">
        <div className="flex gap-2">
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="h-9 w-24 rounded-full" />
          ))}
        </div>
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-12 w-full" />
        ))}
      </div>
    </div>
  );
}
