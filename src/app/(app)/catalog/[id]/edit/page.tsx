import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { PageHeader } from "@/components/ui/page-header";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { listBrands } from "@/lib/inventory/brands";
import { getProductDetail, listMaterials } from "@/lib/inventory/products";
import {
  DATA_SOURCE_LABEL,
  materialOptions,
  parsePositiveId,
  productToFormValues,
} from "../../_components/catalog-helpers";
import { ProductForm } from "../../_components/product-form";

export const metadata: Metadata = { title: "Edit product" };

export default function EditProductPage(props: PageProps<"/catalog/[id]/edit">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <EditProduct params={props.params} />
    </Suspense>
  );
}

async function EditProduct({ params }: { params: PageProps<"/catalog/[id]/edit">["params"] }) {
  await requireSession();
  const id = parsePositiveId((await params).id);
  if (!id) notFound();
  await connection();
  const db = getDb();
  const detail = getProductDetail(db, id);
  if (!detail) notFound();
  const { product } = detail;
  const brands = listBrands(db, { includeArchived: true });

  return (
    <>
      <PageHeader
        title="Edit product"
        description={detail.label}
      />
      <ProductForm
        mode="edit"
        productId={product.id}
        initialValues={productToFormValues(product)}
        brands={brands.map((b) => ({
          id: b.id,
          name: b.name,
          defaultEmptySpoolWeightG: b.defaultEmptySpoolWeightG,
          archived: b.archivedAt !== null,
        }))}
        materials={materialOptions(listMaterials(db))}
        cancelHref={`/catalog/${product.id}`}
        importedFrom={product.dataSource !== "manual" ? DATA_SOURCE_LABEL[product.dataSource] : null}
      />
    </>
  );
}
