import { ClipboardList, PackageOpen, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { connection } from "next/server";
import { Suspense, type ReactNode } from "react";
import { filamentDrawing, spoolSwatchHex } from "@/components/pictures/specs";
import { StudioView } from "@/components/studio/studio-view";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { getDb } from "@/db/client";
import { SPOOL_STATUSES, type RemainingSource } from "@/db/schema/inventory";
import { requireSession } from "@/lib/auth/session";
import { isPhoneUserAgent } from "@/lib/device";
import { openTooLong, openTooLongText } from "@/lib/drying/logic";
import { dryingCardContext, dryingClock, recentDryingMethods, type DryingCardContext } from "@/lib/drying/service";
import { formatDate, formatGrams, formatKg } from "@/lib/format";
import { locationOptions } from "@/lib/inventory/locations";
import { emptyCounts, type SpoolListItem } from "@/lib/inventory/queries";
import { isLowSpool, parseSpoolFilters } from "@/lib/inventory/schemas";
import { listSpools } from "@/lib/inventory/spools";
import { productPictures } from "@/lib/pictures/service";
import { pictureUrl } from "@/lib/pictures/types";
import {
  ActiveFilters,
  AddLinks,
  InventoryCount,
  InventoryHeader,
  InventorySearch,
  OrderLinks,
  ViewChips,
  ViewSwitch,
  filterFields,
} from "./_components/inventory-filters";
import { FilterButton } from "./_components/filter-button";
import type { MoveLocation } from "./_components/location-choices";
import { SelectToggle, SelectionScope, type SelectableSpool } from "./_components/selection";
import { SpoolListSkeleton } from "./_components/skeletons";
import { SpoolDesk, type PanelFacts } from "./_components/spool-desk";
import { GroupedRacks, SpoolRack, SpoolTable, materialText, placeText, type ProductPictureMap } from "./_components/spool-views";
import { clearFiltersHref, countRefineFilters, hasAnyFilter, hrefWith, isGrouped, isShelfView, type SearchParamsRecord } from "./_lib/filter-links";
import { groupByProduct } from "./_lib/group";

export const metadata: Metadata = { title: "Inventory" };

const DEFAULT_STATUSES = SPOOL_STATUSES.filter((s) => s !== "archived");

const SOURCE_LABEL: Readonly<Record<RemainingSource, string>> = {
  weigh_in: "Weighed",
  ams: "AMS estimate",
  manual: "Set by hand",
  estimate: "Estimate",
};

export default function InventoryPage({ searchParams }: PageProps<"/inventory">) {
  return (
    <Suspense
      fallback={
        <div className="wide">
          <InventoryHeader />
          <SpoolListSkeleton />
        </div>
      }
    >
      <InventoryList searchParams={searchParams} />
    </Suspense>
  );
}

async function InventoryList({ searchParams }: { searchParams: Promise<SearchParamsRecord> }) {
  await requireSession();
  const params = await searchParams;
  await connection();
  const db = getDb();

  const filters = parseSpoolFilters(params);
  const sort = filters.sort ?? "recent";
  // Every spool once (counts, filter choices, first-run check), then the filtered list.
  const all = listSpools(db, { status: [...SPOOL_STATUSES] });

  if (all.length === 0) {
    return (
      <>
        <InventoryHeader />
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
              <Link href="/scan" className={buttonVariants()}>
                Scan a box
              </Link>
              <Link href="/inventory/new" className="link inline-flex min-h-11 items-center text-sm lg:min-h-6">
                Add spools one by one
              </Link>
            </>
          }
        />
      </>
    );
  }

  const counts = emptyCounts();
  for (const s of all) counts[s.status] += 1;
  const low = all.filter(isLowSpool).length;
  const viewStatuses = new Set(filters.status ?? DEFAULT_STATUSES);
  const base = all.filter((s) => viewStatuses.has(s.status) && (!filters.low || isLowSpool(s)));
  const spools = listSpools(db, { ...filters, sort });
  // One query for every product's picture (own or official); the rest show their spool.
  const pictures = productPictures(db, spools.map((s) => s.productId));
  const gramsLeft = spools.reduce((sum, s) => sum + s.remainingG, 0);
  const grouped = isGrouped(params);
  const filtered = hasAnyFilter(filters);
  // One layout per device: phones get the rack, everything else the table unless the shelf is asked for.
  const phone = isPhoneUserAgent((await headers()).get("user-agent"));
  const rack = phone || grouped || isShelfView(params);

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
  // Drying: running sessions and thresholds for the spools' notes (two queries), dryers for the sheet.
  const drying = dryingCardContext(db, dryingClock());
  const dryingMethods = recentDryingMethods(db);
  const occupants = new Map<number, string[]>();
  for (const s of all) {
    if (s.locationId === null || s.status === "archived") continue;
    const list = occupants.get(s.locationId) ?? [];
    list.push(s.code);
    occupants.set(s.locationId, list);
  }
  const places = locationOptions(db);
  const moveLocations: MoveLocation[] = places.map((l) => ({
    id: l.id,
    label: l.label,
    printerId: l.printerId,
    occupants: occupants.get(l.id) ?? [],
  }));
  // A slot's label starts with its printer: "P1S · AMS 1 · Slot 2".
  const printers = new Map(places.flatMap((l) => (l.printerId === null ? [] : [[l.printerId, l.label.split(" · ")[0]] as const])));

  const fields = filterFields({ params, filters, base, all, sort, printers });
  const total = filters.status?.includes("archived") ? all.length : all.length - counts.archived;

  const top = (
    <>
      <InventoryHeader>
        <InventoryCount shown={spools.length} total={total} weight={gramsLeft < 1000 ? formatGrams(gramsLeft) : formatKg(gramsLeft)} filtered={filtered} />
        {phone ? null : (
          <>
            <InventorySearch params={params} q={filters.q}>
              <FilterButton params={params} fields={fields} active={countRefineFilters(filters)} />
            </InventorySearch>
            <AddLinks />
          </>
        )}
      </InventoryHeader>
      {phone ? (
        <InventorySearch params={params} q={filters.q}>
          <FilterButton params={params} fields={fields} active={countRefineFilters(filters)} />
        </InventorySearch>
      ) : null}
      <div className="inventory-tools">
        <ViewChips params={params} filters={filters} counts={counts} low={low} />
        <div className="inventory-ways" data-rack={rack || undefined}>
          <OrderLinks params={params} sort={sort} />
          {rack && spools.length > 0 ? <SelectToggle /> : null}
          {phone ? (
            <Link href="/inventory/new" aria-label="Add spools" className={buttonVariants({ variant: "ghost", size: "icon" })}>
              <Plus className="size-5" aria-hidden="true" />
            </Link>
          ) : null}
          {phone || grouped ? null : <ViewSwitch params={params} shelf={rack} />}
        </div>
      </div>
      <ActiveFilters params={params} filters={filters} fields={fields} all={all} found={spools.length > 0} />
    </>
  );

  const list: ReactNode =
    spools.length === 0 ? (
      <NothingFound params={params} q={filters.q} />
    ) : grouped ? (
      <GroupedRacks spools={spools} pictures={pictures} drying={drying} />
    ) : rack ? (
      <SpoolRack spools={spools} pictures={pictures} drying={drying} />
    ) : (
      <SpoolTable spools={spools} params={params} sort={sort} pictures={pictures} drying={drying} />
    );

  return (
    <SelectionScope spools={selectable} orderedIds={orderedIds} filtered={filtered} locations={moveLocations} dryingMethods={dryingMethods}>
      <SpoolDesk facts={rack ? [] : spools.map((s) => panelFacts(s, pictures, drying))}>
        {top}
        {list}
        {phone ? <AddLinks /> : null}
      </SpoolDesk>
    </SelectionScope>
  );
}

function panelFacts(s: SpoolListItem, pictures: ProductPictureMap, drying: DryingCardContext): PanelFacts {
  const { fill = 1, finish, format, onSpool } = filamentDrawing(s);
  const running = drying.running.has(s.id);
  const flag = openTooLong(s, drying.openDays, drying.now, running);
  const picture = pictures.get(s.productId);
  return {
    id: s.id,
    product: `${materialText(s)}, ${s.brandName}`,
    fill,
    finish,
    bare: (format === "refill" && !onSpool) || undefined,
    remainingG: s.remainingG,
    initialNetG: s.initialNetG,
    low: isLowSpool(s),
    place: s.placeLabel && placeText(s.placeLabel),
    drying: running,
    tooLong: flag ? openTooLongText(flag) : null,
    source: [SOURCE_LABEL[s.remainingSource], s.remainingUpdatedAt ? formatDate(s.remainingUpdatedAt) : null].filter(Boolean).join(", "),
    photo: picture?.source === "own" ? pictureUrl(picture.key, "view") : null,
  };
}

/** An empty spool on the ground, and the way back. */
function NothingFound({ params, q }: { params: SearchParamsRecord; q: string | undefined }) {
  return (
    <div className="inventory-nothing rise">
      <StudioView scene={{ kind: "spool", hexes: [], fill: 0, yaw: 0.72 }} className="inventory-nothing-spool" />
      <h2 className="headline">{q ? `No spool matches “${q}”` : "No spool here"}</h2>
      <Link href={q ? hrefWith(params, { q: null }) : clearFiltersHref(params)} scroll={false} className={buttonVariants()}>
        {q ? "Clear search" : "Show all spools"}
      </Link>
    </div>
  );
}
