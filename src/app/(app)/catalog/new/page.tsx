import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { PageHeader } from "@/components/ui/page-header";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { listBrands } from "@/lib/inventory/brands";
import { listMaterials } from "@/lib/inventory/products";
import { firstParam, materialOptions, newProductFormValues, parsePositiveId, safeReturnTo } from "../_components/catalog-helpers";
import { ProductForm } from "../_components/product-form";

export const metadata: Metadata = { title: "New product" };

/**
 * Add a product. `?brand=<id>` preselects a brand. `?brandName=&line=&material=` prefill it from
 * the catalog picker's "Not listed? Enter it yourself" (an existing brand is matched by name).
 * A label photo's "Enter it yourself" also sends `colorName`, `storeHex`, `netWeightG`,
 * `diameterMm`, `format` and `bambuColorCode` (labelManualProductHref); newProductFormValues
 * validates each one and falls back to the default.
 * `?returnTo=/inventory/new` (or another inventory, purchases or catalog path) sends the owner back
 * there with `?product=<newId>`.
 */
export default function NewProductPage(props: PageProps<"/catalog/new">) {
  return (
    <>
      <PageHeader
        title="New product"
        description="Brand, material, color name and net weight are all it needs. Works for any brand."
      />
      <Suspense fallback={<PageSkeleton />}>
        <NewProductForm searchParams={props.searchParams} />
      </Suspense>
    </>
  );
}

async function NewProductForm({ searchParams }: { searchParams: PageProps<"/catalog/new">["searchParams"] }) {
  await requireSession();
  const sp = await searchParams;
  await connection();
  const db = getDb();
  const brands = listBrands(db, { includeArchived: true });
  const brandId = parsePositiveId(sp.brand);
  const brandName = firstParam(sp.brandName);
  const preselected =
    brands.find((b) => b.id === brandId && b.archivedAt === null) ??
    (brandName
      ? brands.find((b) => b.archivedAt === null && b.name.trim().toLowerCase() === brandName.toLowerCase())
      : undefined);
  const returnTo = safeReturnTo(firstParam(sp.returnTo));

  return (
    <ProductForm
      mode="create"
      initialValues={newProductFormValues({
        brandId: preselected?.id ?? null,
        brandName,
        line: firstParam(sp.line),
        material: firstParam(sp.material),
        colorName: firstParam(sp.colorName),
        storeHex: firstParam(sp.storeHex),
        netWeightG: firstParam(sp.netWeightG),
        diameterMm: firstParam(sp.diameterMm),
        format: firstParam(sp.format),
        bambuColorCode: firstParam(sp.bambuColorCode),
      })}
      brands={brands.map((b) => ({
        id: b.id,
        name: b.name,
        defaultEmptySpoolWeightG: b.defaultEmptySpoolWeightG,
        archived: b.archivedAt !== null,
      }))}
      materials={materialOptions(listMaterials(db))}
      returnTo={returnTo}
      cancelHref={returnTo ?? "/catalog"}
    />
  );
}
