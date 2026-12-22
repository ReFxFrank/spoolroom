import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageHeader } from "@/components/ui/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { getDb } from "@/db/client";
import { actorMemberId } from "@/lib/auth/actor";
import { requireSession } from "@/lib/auth/session";
import { productPickerItems } from "@/lib/inventory/products";
import { loadShoppingScreen } from "@/lib/shopping/screen";
import { AlertsList } from "./alerts-list";
import { ShoppingView } from "./shopping-view";

export const metadata: Metadata = { title: "Shopping list" };

export default function ShoppingPage() {
  return (
    <Suspense fallback={<ShoppingSkeleton />}>
      <ShoppingData />
    </Suspense>
  );
}

async function ShoppingData() {
  const session = await requireSession();
  await connection();
  const db = getDb();
  const { items, alerts } = loadShoppingScreen(db, actorMemberId(session.actor));
  return (
    <ShoppingView items={items} products={productPickerItems(db)}>
      <AlertsList alerts={alerts} />
    </ShoppingView>
  );
}

/** The list's shape: the figure, then rows with a tick and a spool. */
function ShoppingSkeleton() {
  return (
    <>
      <PageHeader title="Shopping list" />
      <div role="status" aria-label="Loading">
        <Skeleton className="h-[4.75rem] w-40 rounded-[1.25rem]" />
        <div className="rows mt-7">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="flex items-start gap-3 py-4">
              <Skeleton className="mt-1 size-7 rounded-full" />
              <Skeleton className="size-24 rounded-full" />
              <div className="flex flex-1 flex-col gap-2.5 pt-1">
                <Skeleton className="h-4 w-3/5 rounded-full" />
                <Skeleton className="h-3 w-2/5 rounded-full" />
                <Skeleton className="h-3 w-4/5 rounded-full" />
              </div>
            </div>
          ))}
        </div>
        <span className="sr-only">Loading…</span>
      </div>
    </>
  );
}
