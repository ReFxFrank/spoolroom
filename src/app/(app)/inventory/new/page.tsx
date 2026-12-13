import type { Metadata } from "next";
import { connection } from "next/server";
import { Suspense } from "react";
import { PageHeader } from "@/components/ui/page-header";
import { getDb } from "@/db/client";
import { SPOOL_STATUSES } from "@/db/schema/inventory";
import { normalizeSpoolCode } from "@/db/ids";
import { requireSession } from "@/lib/auth/session";
import { formatDate, formatDateInput } from "@/lib/format";
import { locationOptions } from "@/lib/inventory/locations";
import { lastPricePaidCents, listProducts, productPickerItems } from "@/lib/inventory/products";
import { listPurchases } from "@/lib/inventory/purchases";
import { getSettings } from "@/lib/inventory/settings";
import { buyAgainDefaults, listSpools } from "@/lib/inventory/spools";
import { FormSkeleton } from "../_components/skeletons";
import { currencyUnit } from "../_lib/currency";
import type { SearchParamsRecord } from "../_lib/filter-links";
import { AddSpoolsForm, type AddSpoolsInitial } from "./add-spools-form";

export const metadata: Metadata = { title: "Add spools" };

function firstParam(params: SearchParamsRecord, key: string): string | undefined {
  const v = params[key];
  const s = (Array.isArray(v) ? v[0] : v)?.trim();
  return s ? s : undefined;
}

export default function NewSpoolsPage({ searchParams }: PageProps<"/inventory/new">) {
  return (
    <Suspense
      fallback={
        <>
          <PageHeader title="Add spools" />
          <FormSkeleton />
        </>
      }
    >
      <NewSpools searchParams={searchParams} />
    </Suspense>
  );
}

async function NewSpools({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  await requireSession();
  const params = await searchParams;
  await connection();
  const db = getDb();

  const items = productPickerItems(db);
  const locations = locationOptions(db);
  const allPurchases = listPurchases(db);
  const settings = getSettings(db);
  const sticky = settings.sticky_defaults;

  // Price prefill per product: the last price paid, else the product's default price.
  const priceDefaults: Record<number, number> = {};
  for (const p of listProducts(db)) if (p.defaultPriceCents !== null) priceDefaults[p.id] = p.defaultPriceCents;
  const pricedProductIds = new Set(
    listSpools(db, { status: [...SPOOL_STATUSES] })
      .filter((s) => s.pricePaidCents !== null)
      .map((s) => s.productId),
  );
  for (const id of pricedProductIds) {
    const last = lastPricePaidCents(db, id);
    if (last !== null) priceDefaults[id] = last;
  }

  const againCode = firstParam(params, "again");
  const normalizedAgain = againCode ? normalizeSpoolCode(againCode) : null;
  const again = normalizedAgain ? buyAgainDefaults(db, normalizedAgain) : null;

  const productParam = firstParam(params, "product");
  const productFromUrl = productParam && /^\d{1,9}$/.test(productParam) ? Number(productParam) : null;
  const productId = again?.productId ?? productFromUrl;
  const knownProduct = productId !== null && items.some((it) => it.id === productId) ? productId : null;

  // "Add spools to this order" on /purchases/[id] links here with ?purchase=<id>.
  const purchaseParam = firstParam(params, "purchase");
  const fromPurchase =
    purchaseParam && /^\d{1,9}$/.test(purchaseParam)
      ? (allPurchases.find((p) => p.id === Number(purchaseParam)) ?? null)
      : null;

  const stickyLocation =
    sticky.locationId && locations.some((l) => l.id === sticky.locationId) ? sticky.locationId : null;
  const vendorDefault = again?.vendor ?? sticky.vendor ?? (settings.default_vendor || "");

  const initial: AddSpoolsInitial = {
    productId: knownProduct,
    // Spools added to an order that hasn't arrived yet are still on their way.
    status: again || (fromPurchase && fromPurchase.receivedAt === null) ? "ordered" : "sealed",
    priceCents: again?.pricePaidCents ?? (knownProduct !== null ? (priceDefaults[knownProduct] ?? null) : null),
    purchaseChoice: fromPurchase ? String(fromPurchase.id) : again?.vendor ? "new" : "",
    vendor: vendorDefault,
    locationId: again?.locationId ?? stickyLocation,
  };

  const vendors = [...new Set(allPurchases.map((p) => p.vendor))].sort((a, b) => a.localeCompare(b));
  // The 30 most recent orders, plus the one this page was opened from even when it is older.
  const recentPurchases = allPurchases.slice(0, 30);
  if (fromPurchase && !recentPurchases.includes(fromPurchase)) recentPurchases.push(fromPurchase);
  const purchases = recentPurchases.map((p) => ({
    id: p.id,
    label: [p.vendor, p.orderNumber ? `#${p.orderNumber}` : null, formatDate(p.orderedAt ?? p.receivedAt ?? p.createdAt)]
      .filter(Boolean)
      .join(" · "),
  }));

  return (
    <>
      <PageHeader
        title={again ? "Buy again" : "Add spools"}
        description={
          again && normalizedAgain
            ? `Same product as ${normalizedAgain}. Check the price and save.`
            : fromPurchase
              ? `Adding to the order from ${fromPurchase.vendor}${fromPurchase.orderNumber ? ` (#${fromPurchase.orderNumber})` : ""}.`
              : againCode
              ? `No spool ${againCode} was found, so nothing is prefilled.`
              : "Pick the product or find it in the catalog, then how many and where they go."
        }
      />
      <AddSpoolsForm
        items={items}
        locations={locations}
        purchases={purchases}
        vendors={vendors}
        priceDefaults={priceDefaults}
        initial={initial}
        today={formatDateInput(new Date())}
        returnPurchaseId={fromPurchase?.id ?? null}
        currencyUnit={currencyUnit(settings.currency)}
      />
    </>
  );
}
