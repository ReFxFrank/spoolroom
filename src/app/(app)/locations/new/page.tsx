import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { listLocationTree } from "@/lib/inventory/locations";
import { createLocationAction } from "../actions";
import { ContentSkeleton } from "../_components/content-skeleton";
import { LocationForm } from "../_components/location-form";
import { parentOptions } from "../_lib/parents";

export const metadata: Metadata = { title: "Add location" };

export default function NewLocationPage({ searchParams }: PageProps<"/locations/new">) {
  return (
    <div className="max-w-xl">
      <PageHeader title="Add location" description="A shelf, dry box, spool holder or any other place you keep filament." />
      <Suspense fallback={<ContentSkeleton rows={3} />}>
        <NewLocation searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function NewLocation({ searchParams }: { searchParams: PageProps<"/locations/new">["searchParams"] }) {
  await requireSession();
  const sp = await searchParams;
  await connection();
  const options = parentOptions(listLocationTree(getDb()));
  const requested = typeof sp.parent === "string" ? Number(sp.parent) : NaN;
  const defaultParentId = options.some((o) => o.id === requested) ? requested : null;
  return (
    <Card>
      <LocationForm
        action={createLocationAction}
        parentOptions={options}
        defaultParentId={defaultParentId}
        submitLabel="Add location"
      />
    </Card>
  );
}
