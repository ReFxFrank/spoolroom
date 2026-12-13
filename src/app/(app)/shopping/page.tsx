import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { buttonVariants } from "@/components/ui/button";
import { Suspense } from "react";
import { getDb } from "@/db/client";
import { PageHeader } from "@/components/ui/page-header";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { actorMemberId } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { productPickerItems } from "@/lib/inventory/products";
import { loadShoppingScreen } from "@/lib/shopping/screen";
import { AlertsList } from "./alerts-list";
import { ShoppingView } from "./shopping-view";

export const metadata: Metadata = { title: "Shopping list" };

export default function ShoppingPage() {
  return (
    <>
      <PageHeader
        title="Shopping list"
        description="Staples and spare hotends or plates land here by themselves when they run low. Add anything else by hand."
        actions={
          <Link href="/staples/new" className={buttonVariants({ variant: "secondary", size: "sm" })} data-testid="shopping-any-brand">
            Keep any brand stocked
          </Link>
        }
      />
      <Suspense fallback={<PageSkeleton />}>
        <ShoppingData />
      </Suspense>
    </>
  );
}

async function ShoppingData() {
  const session = await requireSession();
  await connection();
  const db = getDb();
  const { items, alerts } = loadShoppingScreen(db, actorMemberId(session.actor));
  return (
    <div className="flex max-w-3xl flex-col gap-4 lg:gap-5">
      <AlertsList alerts={alerts} />
      <ShoppingView items={items} products={productPickerItems(db)} />
    </div>
  );
}
