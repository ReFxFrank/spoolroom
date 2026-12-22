import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { StapleGroupForm } from "@/components/staples/staple-group-form";
import { PageHeader } from "@/components/ui/page-header";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { stapleGroupChoices } from "@/lib/inventory/staple-groups";

export const metadata: Metadata = { title: "Keep any brand stocked" };

export default function NewStapleGroupPage() {
  return (
    <div className="max-w-xl">
      <PageHeader
        title="Keep any brand stocked"
        description="A staple for a filament type and color, whichever brand."
      />
      <Suspense fallback={<PageSkeleton />}>
        <NewStapleGroup />
      </Suspense>
    </div>
  );
}

async function NewStapleGroup() {
  await requireSession();
  await connection();
  const choices = stapleGroupChoices(getDb()).filter((c) => c.groupId === null);
  if (choices.length === 0) {
    return (
      <p className="text-sm text-fg">
        Every filament type and color in your catalog already has an any-brand rule, or the catalog is empty. Add products in the{" "}
        <Link href="/catalog" className="link">
          Catalog
        </Link>{" "}
        first.
      </p>
    );
  }
  const options = choices.map((c) => ({
    value: `${c.typeKey}|${c.colorKey}`,
    label: `${c.typeLabel} ${c.colorLabel} (${c.brands.join(", ")})`,
  }));
  return (
    <>
      <p className="muted mb-5 text-sm leading-relaxed">
        Stock is counted over every product of that type with that color name, whichever brand. Colors match by name, not by hex,
        because brands mix the same color a little differently. When it runs low it goes on the shopping list with the one you
        bought last.
      </p>
      <StapleGroupForm mode={{ kind: "choice", options }} />
    </>
  );
}
