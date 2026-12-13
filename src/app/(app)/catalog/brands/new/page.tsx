import type { Metadata } from "next";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { PageHeader } from "@/components/ui/page-header";
import { requireSession } from "@/lib/auth/session";
import { BrandForm } from "../../_components/brand-form";

export const metadata: Metadata = { title: "New brand" };

export default function NewBrandPage() {
  return (
    <>
      <PageHeader title="New brand" description="Only the name is required." />
      <Suspense fallback={<PageSkeleton />}>
        <NewBrand />
      </Suspense>
    </>
  );
}

async function NewBrand() {
  await requireSession();
  return (
    <BrandForm
      mode="create"
      initialValues={{ name: "", website: "", defaultEmptySpoolWeightG: "", notes: "" }}
      cancelHref="/catalog/brands"
    />
  );
}
