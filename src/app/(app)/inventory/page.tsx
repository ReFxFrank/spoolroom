import { ClipboardList, PackageOpen, Plus, SearchX } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { connection } from "next/server";
import { Suspense } from "react";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { getDb } from "@/db/client";
import { SPOOL_STATUSES } from "@/db/schema/inventory";
import { requireSession } from "@/lib/auth/session";
import { isPhoneUserAgent } from "@/lib/device";
import { formatKg } from "@/lib/format";
import { locationOptions } from "@/lib/inventory/locations";
import { emptyCounts } from "@/lib/inventory/queries";
import { parseSpoolFilters } from "@/lib/inventory/schemas";
import { listSpools } from "@/lib/inventory/spools";
import { InventorySearch, RefinePanel, ResultBar, StatusChips } from "./_components/inventory-filters";
import type { MoveLocation } from "./_components/location-choices";
import { SelectToggle, SelectionScope, type SelectableSpool } from "./_components/selection";
import { SpoolListSkeleton } from "./_components/skeletons";
import { GroupedSpoolList, SpoolCardList, SpoolTable } from "./_components/spool-views";
import { productPictures } from "@/lib/pictures/service";
import { spoolSwatchHex } from "@/components/spool-card";
import { dryingCardContext, recentDryingMethods, dryingClock } from "@/lib/drying/service";
import { clearFiltersHref, hasAnyFilter, isGrouped, type SearchParamsRecord } from "./_lib/filter-links";
import { groupByProduct } from "./_lib/group";

export const metadata: Metadata = { title: "Inventory" };

const DEFAULT_STATUSES = SPOOL_STATUSES.filter((s) => s !== "archived");

export default function InventoryPage({ searchParams }: PageProps<"/inventory">) {
  return (
    <Suspense
      fallback={
        <>
          <PageHeader title="Inventory" />
          <SpoolListSkeleton />
        </>
      }
    >
      <InventoryList searchParams={searchParams} />
    </Suspense>
  );
}

/** Header actions appear once there are spools; while empty, the empty state holds the next step. */
function InventoryHeader({ withActions }: { withActions: boolean }) {
  return (
    <PageHeader
      title="Inventory"
      actions={
        withActions ? (
          <>
            <Link href="/inventory/count" className={buttonVariants({ size: "sm" })}>
              <ClipboardList className="size-4" aria-hidden="true" />
              Count
            </Link>
            <Link href="/inventory/new" className={buttonVariants({ variant: "primary", size: "sm" })}>
              <Plus className="size-4" aria-hidden="true" />
              Add spools
            </Link>
          </>
        ) : null
      }
    />
  );
}

async function InventoryList({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  await requireSession();
  const params = await searchParams;
  await connection();
  const db = getDb();

  const filters = parseSpoolFilters(params);
  const sort = filters.sort ?? "recent";
  // Every spool once (status counts, facet labels, first-run check), then the filtered list.
  const all = listSpools(db, { status: [...SPOOL_STATUSES] });

  if (all.length === 0) {
    return (
      <>
        <InventoryHeader withActions={false} />
        <Card>
          <EmptyState
            icon={PackageOpen}
            title="No spools yet"
            description="Count the spools you already own in a couple of minutes, or add new ones as they arrive."
            actions={
              <>
                <Link href="/inventory/count" className={buttonVariants({ variant: "primary" })}>
                  <ClipboardList className="size-[1.125rem]" aria-hidden="true" />
                  Count what you have
                </Link>
                <Link href="/inventory/new" className="link inline-flex min-h-11 items-center text-sm lg:min-h-0">
                  Add spools one by one
                </Link>
              </>
            }
          />
        </Card>
      </>
    );
  }

  const counts = emptyCounts();
  for (const s of all) counts[s.status] += 1;
  const viewStatuses = new Set(filters.status ?? DEFAULT_STATUSES);
  const base = all.filter((s) => viewStatuses.has(s.status));
  const spools = listSpools(db, { ...filters, sort });
  // One query for every product's picture (own or official); the rest draw their spool.
  const pictures = productPictures(db, spools.map((s) => s.productId));
  const gramsLeft = spools.reduce((sum, s) => sum + s.remainingG, 0);
  const grouped = isGrouped(params);
  const filtered = hasAnyFilter(filters);
  // Phones never reach the desktop table's breakpoint: render the cards only (half the markup).
  const phone = isPhoneUserAgent((await headers()).get("user-agent"));

  // Selection: every spool in view (the list isn't paginated), in display order, and the move
  // targets with the (non-archived) spools already in each, like the single-spool Move sheet.
  const orderedIds = grouped ? groupByProduct(spools).flatMap((g) => g.spools.map((s) => s.id)) : spools.map((s) => s.id);
  const selectable: SelectableSpool[] = spools.map((s) => ({
    id: s.id,
    code: s.code,
    colorName: s.colorName,
    status: s.status,
    locationId: s.locationId,
    hex: spoolSwatchHex(s),
  }));
  // Drying: running sessions and thresholds for the card lines (two queries), dryers for the sheet.
  const drying = dryingCardContext(db, dryingClock());
  const dryingMethods = recentDryingMethods(db);
  const occupants = new Map<number, string[]>();
  for (const s of all) {
    if (s.locationId === null || s.status === "archived") continue;
    const list = occupants.get(s.locationId) ?? [];
    list.push(s.code);
    occupants.set(s.locationId, list);
  }
  const moveLocations: MoveLocation[] = locationOptions(db).map((l) => ({
    id: l.id,
    label: l.label,
    printerId: l.printerId,
    occupants: occupants.get(l.id) ?? [],
  }));

  return (
    <SelectionScope spools={selectable} orderedIds={orderedIds} filtered={filtered} locations={moveLocations} dryingMethods={dryingMethods}>
      <InventoryHeader withActions />
      <div className="flex flex-col gap-3">
        <InventorySearch params={params} q={filters.q} />
        <StatusChips params={params} filters={filters} counts={counts} />
        <RefinePanel params={params} filters={filters} base={base} all={all} sort={sort} />
        <ResultBar
          params={params}
          shown={spools.length}
          gramsLeft={formatKg(gramsLeft)}
          filtered={filtered}
          selectToggle={spools.length > 0 ? <SelectToggle /> : null}
        />

        {spools.length === 0 ? (
          <Card>
            <EmptyState
              icon={SearchX}
              title="No spools match"
              description={
                filters.q
                  ? `Nothing matches “${filters.q}” with these filters. Check the spelling or widen the filters.`
                  : "No spool fits these filters. Try a different status or clear the filters."
              }
              actions={
                <Link href={clearFiltersHref(params)} className={buttonVariants({ variant: "secondary" })}>
                  Clear filters
                </Link>
              }
            />
          </Card>
        ) : grouped ? (
          <GroupedSpoolList spools={spools} pictures={pictures} />
        ) : (
          // One layout per device: phones the cards, everything else the table (narrow windows hide columns).
          phone ? (
            <SpoolCardList spools={spools} pictures={pictures} drying={drying} />
          ) : (
            <SpoolTable spools={spools} params={params} sort={sort} pictures={pictures} drying={drying} />
          )
        )}
      </div>
    </SelectionScope>
  );
}
