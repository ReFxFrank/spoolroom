import { ShoppingCart } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/shell/page-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { getDb } from "@/db/client";
import { requireSession } from "@/lib/auth/session";
import { productPictures } from "@/lib/pictures/service";
import { loadReorderScreen, type ReorderSource } from "@/lib/reorder/service";
import { stockSpools } from "@/lib/shopping/stock";
import { ReorderView } from "./reorder-view";

export const metadata: Metadata = { title: "Reorder" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function one(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

/**
 * /reorder?purchase=<id>      the products of a past purchase
 * /reorder?shopping=1         the filament items still to buy on the shopping list
 * /reorder?product=<id>,<id>  a few products (Home's low staples, a spool's "Reorder")
 */
function sourceFrom(sp: Record<string, string | string[] | undefined>): ReorderSource | null {
  const purchase = one(sp.purchase);
  if (purchase !== undefined) return /^\d{1,9}$/.test(purchase) ? { kind: "purchase", purchaseId: Number(purchase) } : null;
  if (one(sp.shopping) !== undefined) return { kind: "shopping" };
  const product = one(sp.product);
  if (product !== undefined) {
    const ids = product.split(",").filter((s) => /^\d{1,9}$/.test(s)).map(Number).slice(0, 100);
    return ids.length ? { kind: "products", productIds: ids } : null;
  }
  return null;
}

export default function ReorderPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ReorderData searchParams={searchParams} />
    </Suspense>
  );
}

async function ReorderData({ searchParams }: { searchParams: SearchParams }) {
  await requireSession();
  const sp = await searchParams;
  await connection();
  const source = sourceFrom(sp);
  const db = getDb();
  const screen = source ? loadReorderScreen(db, source) : null;
  if (!screen) {
    return (
      <>
        <PageHeader title="Reorder" />
        <EmptyState
          icon={ShoppingCart}
          title="Nothing to reorder here"
          description="Open a past purchase, the shopping list or a staple and choose Reorder."
          actions={
            <Link href="/purchases" className={buttonVariants({ variant: "primary" })}>
              Go to Purchases
            </Link>
          }
        />
      </>
    );
  }
  const ids = screen.lines.map((l) => l.productId);
  return (
    // Also without lines: recording an order ticks them off the list, and its result is shown here.
    <ReorderView key={JSON.stringify(source)} screen={screen} stock={Object.fromEntries(stockSpools(db, ids))} pictures={Object.fromEntries(productPictures(db, ids))} />
  );
}
