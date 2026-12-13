import { ChevronRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { SubmitButton } from "@/components/forms/submit-button";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { Card, CardTitle } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { PageHeader } from "@/components/ui/page-header";
import { Pill } from "@/components/ui/status-pill";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { listBrands } from "@/lib/inventory/brands";
import { archiveBrandAction, deleteBrandAction, unarchiveBrandAction } from "../../../actions";
import { BrandForm } from "../../../_components/brand-form";
import { parsePositiveId } from "../../../_components/catalog-helpers";
import { InlineActionForm } from "../../../_components/inline-action-form";

export const metadata: Metadata = { title: "Edit brand" };

export default function EditBrandPage(props: PageProps<"/catalog/brands/[id]/edit">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <EditBrand params={props.params} />
    </Suspense>
  );
}

function num(n: number | null): string {
  return n === null ? "" : String(Math.round(n * 1000) / 1000);
}

async function EditBrand({ params }: { params: PageProps<"/catalog/brands/[id]/edit">["params"] }) {
  await requireSession();
  const id = parsePositiveId((await params).id);
  if (!id) notFound();
  await connection();
  // listBrands carries the product and spool counts the delete rule needs.
  const brand = listBrands(getDb(), { includeArchived: true }).find((b) => b.id === id);
  if (!brand) notFound();
  const archived = brand.archivedAt !== null;

  return (
    <>
      <PageHeader
        title={brand.name}
        description={
          <span className="inline-flex flex-wrap items-center gap-2">
            Edit brand
            {archived ? <Pill tone="muted">Archived</Pill> : null}
          </span>
        }
      />
      <div className="grid gap-4 lg:grid-cols-3 lg:items-start">
        <div className="min-w-0 lg:col-span-2">
          <BrandForm
            mode="edit"
            brandId={brand.id}
            initialValues={{
              name: brand.name,
              website: brand.website ?? "",
              defaultEmptySpoolWeightG: num(brand.defaultEmptySpoolWeightG),
              notes: brand.notes ?? "",
            }}
            cancelHref="/catalog/brands"
          />
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <Card>
            <CardTitle>Products</CardTitle>
            <p className="muted mt-1 text-sm">
              {brand.productCount} product{brand.productCount === 1 ? "" : "s"}, {brand.spoolCount} spool
              {brand.spoolCount === 1 ? "" : "s"} on record.
            </p>
            <div className="mt-2 flex flex-col">
              {brand.productCount > 0 ? (
                <Link
                  href={`/catalog?brand=${brand.id}${archived ? "&archived=1" : ""}`}
                  className="link inline-flex min-h-11 items-center gap-0.5 text-sm lg:min-h-8"
                >
                  See its products
                  <ChevronRight className="size-4" aria-hidden="true" />
                </Link>
              ) : null}
              {!archived ? (
                <Link
                  href={`/catalog/new?brand=${brand.id}`}
                  className="link inline-flex min-h-11 items-center gap-0.5 text-sm lg:min-h-8"
                >
                  Add a product from this brand
                  <ChevronRight className="size-4" aria-hidden="true" />
                </Link>
              ) : null}
            </div>
          </Card>

          <Card>
            <CardTitle>Manage</CardTitle>
            <div className="mt-3 flex flex-col gap-3">
              {archived ? (
                <InlineActionForm action={unarchiveBrandAction} fields={{ id: brand.id }}>
                  <SubmitButton variant="secondary" size="block" pendingLabel="Restoring…">
                    Restore brand
                  </SubmitButton>
                </InlineActionForm>
              ) : (
                <InlineActionForm action={archiveBrandAction} fields={{ id: brand.id }}>
                  <SubmitButton variant="secondary" size="block" pendingLabel="Archiving…">
                    Archive brand
                  </SubmitButton>
                  <p className="field-hint">Hides it when adding products. Its products and spools stay as they are.</p>
                </InlineActionForm>
              )}
              {brand.productCount === 0 ? (
                <InlineActionForm action={deleteBrandAction} fields={{ id: brand.id }}>
                  <ConfirmButton submit size="block" confirmLabel="Tap again to delete" pendingLabel="Deleting…">
                    Delete brand
                  </ConfirmButton>
                  <p className="field-hint">No products use it, so it can be deleted for good.</p>
                </InlineActionForm>
              ) : (
                <p className="field-hint">Brands with products can&apos;t be deleted. Archive it instead.</p>
              )}
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}
