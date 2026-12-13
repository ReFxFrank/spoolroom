// Search, status chips and the "Filters" panel for /inventory. Server component: every control is
// a link or a GET form, so filtering works before hydration and lives in the URL.
import { Layers, Search, SlidersHorizontal, X } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { FilterChips, type FilterChip } from "@/components/ui/filter-chips";
import { STATUS_LABEL } from "@/components/ui/status-pill";
import { SPOOL_STATUSES, type SpoolStatus } from "@/db/schema/inventory";
import { COLOR_FAMILIES, COLOR_FAMILY_LABEL, type ColorFamily } from "@/lib/inventory/color-family";
import type { SpoolListItem } from "@/lib/inventory/queries";
import type { SpoolFilters, SpoolSort } from "@/lib/inventory/schemas";
import { cn } from "@/lib/utils";
import {
  FILTER_KEYS,
  clearFiltersHref,
  countRefineFilters,
  hrefWith,
  isGrouped,
  toggleStatusHref,
  toggleValueHref,
  type SearchParamsRecord,
} from "../_lib/filter-links";
import { swatchHex } from "../_lib/group";
import { FamilyDot } from "./spool-views";

const SORT_OPTIONS: readonly { value: SpoolSort; label: string }[] = [
  { value: "recent", label: "Recently added" },
  { value: "remaining_asc", label: "Remaining: low to high" },
  { value: "remaining_desc", label: "Remaining: high to low" },
  { value: "code", label: "Spool number" },
  { value: "color", label: "Color" },
];

function firstParam(params: SearchParamsRecord, key: string): string | undefined {
  const v = params[key];
  return (Array.isArray(v) ? v[0] : v) ?? undefined;
}

/** Search box. Submitting keeps every other filter (hidden inputs) and replaces q. */
export function InventorySearch({ params, q }: { params: SearchParamsRecord; q: string | undefined }) {
  return (
    <form action="/inventory" method="get" role="search" className="relative">
      <label htmlFor="inventory-search" className="sr-only">
        Search spools
      </label>
      <Search
        className="pointer-events-none absolute top-1/2 left-3 size-[1.125rem] -translate-y-1/2 text-fg-muted"
        aria-hidden="true"
      />
      <input
        // Remount when the URL's q changes (e.g. "Clear filters"), so the field shows the real search.
        key={q ?? ""}
        id="inventory-search"
        name="q"
        type="search"
        defaultValue={q ?? ""}
        placeholder="Code, brand, material, color, batch…"
        autoComplete="off"
        enterKeyHint="search"
        className="input pl-10"
      />
      {FILTER_KEYS.filter((k) => k !== "q").map((k) => {
        const v = firstParam(params, k);
        return v ? <input key={k} type="hidden" name={k} value={v} /> : null;
      })}
    </form>
  );
}

/** Status chips: "Active" (the default, everything but archived) plus one toggle per status. */
export function StatusChips({
  params,
  filters,
  counts,
}: {
  params: SearchParamsRecord;
  filters: SpoolFilters;
  counts: Record<SpoolStatus, number>;
}) {
  const selected = filters.status ?? null;
  const activeCount = SPOOL_STATUSES.filter((s) => s !== "archived").reduce((n, s) => n + counts[s], 0);
  const chips: FilterChip[] = [
    { key: "active", label: "Active", href: hrefWith(params, { status: null }), selected: selected === null, count: activeCount },
    ...SPOOL_STATUSES.map((s) => ({
      key: s,
      label: STATUS_LABEL[s],
      href: toggleStatusHref(params, s),
      selected: selected?.includes(s) ?? false,
      count: counts[s],
    })),
  ];
  return <FilterChips label="Status" chips={chips} />;
}

interface Facet {
  key: string;
  label: ReactNode;
  count: number;
  icon?: ReactNode;
}

function facetChips(params: SearchParamsRecord, key: "brand" | "material" | "color" | "location", facets: Facet[], selectedKey: string | undefined): FilterChip[] {
  return facets.map((f) => ({
    key: f.key,
    label: f.label,
    count: f.count,
    icon: f.icon,
    href: toggleValueHref(params, key, f.key),
    selected: selectedKey !== undefined && selectedKey.toLowerCase() === f.key.toLowerCase(),
  }));
}

function countBy<T>(items: readonly T[], keyOf: (t: T) => string | null, labelOf: (t: T) => string): Map<string, { label: string; count: number; sample: T }> {
  const out = new Map<string, { label: string; count: number; sample: T }>();
  for (const it of items) {
    const k = keyOf(it);
    if (k === null) continue;
    const cur = out.get(k);
    if (cur) cur.count += 1;
    else out.set(k, { label: labelOf(it), count: 1, sample: it });
  }
  return out;
}

/**
 * The refine panel: brand, material, color family and location chips built from the spools in
 * the current status view (so every chip leads somewhere), plus sort. Open when a refine filter
 * is set; collapsed otherwise so the list starts high on a phone.
 */
export function RefinePanel({
  params,
  filters,
  base,
  all,
  sort,
}: {
  params: SearchParamsRecord;
  filters: SpoolFilters;
  /** Spools in the current status view, before search and refine filters. */
  base: readonly SpoolListItem[];
  /** Every spool (for labels of a selected value that has no spool in this view). */
  all: readonly SpoolListItem[];
  sort: SpoolSort;
}) {
  const refineCount = countRefineFilters(filters);

  // Brand
  const brandMap = countBy(base, (s) => String(s.brandId), (s) => s.brandName);
  const brandFacets: Facet[] = [...brandMap.entries()]
    .map(([key, v]) => ({ key, label: v.label, count: v.count }))
    .sort((a, b) => String(a.label).localeCompare(String(b.label)));
  if (filters.brandId && !brandMap.has(String(filters.brandId))) {
    const name = all.find((s) => s.brandId === filters.brandId)?.brandName ?? "Selected brand";
    brandFacets.unshift({ key: String(filters.brandId), label: name, count: 0 });
  }

  // Material (case-insensitive, matching the server filter)
  const materialMap = countBy(base, (s) => s.material.toLowerCase(), (s) => s.material);
  const materialFacets: Facet[] = [...materialMap.values()]
    .map((v) => ({ key: v.label, label: v.label, count: v.count }))
    .sort((a, b) => a.key.localeCompare(b.key));
  if (filters.material && !materialMap.has(filters.material.toLowerCase())) {
    materialFacets.unshift({ key: filters.material, label: filters.material, count: 0 });
  }

  // Color family, in spectrum order, each with a dot painted from a real spool of that family
  const colorMap = countBy(base, (s) => s.colorFamily, (s) => COLOR_FAMILY_LABEL[s.colorFamily]);
  const colorFacets: Facet[] = COLOR_FAMILIES.filter((f) => colorMap.has(f) || filters.colorFamily === f).map((f: ColorFamily) => {
    const v = colorMap.get(f);
    return {
      key: f,
      label: COLOR_FAMILY_LABEL[f],
      count: v?.count ?? 0,
      icon: <FamilyDot hex={v ? swatchHex(v.sample) : null} />,
    };
  });

  // Location (spools sitting directly in it; the filter itself includes child locations)
  const locationMap = countBy(base, (s) => (s.locationId === null ? null : String(s.locationId)), (s) => s.locationLabel ?? "");
  const locationFacets: Facet[] = [...locationMap.entries()]
    .map(([key, v]) => ({ key, label: v.label, count: v.count }))
    .sort((a, b) => String(a.label).localeCompare(String(b.label)));
  if (filters.locationId && !locationMap.has(String(filters.locationId))) {
    const label = all.find((s) => s.locationId === filters.locationId)?.locationLabel ?? "Selected location";
    locationFacets.unshift({ key: String(filters.locationId), label, count: 0 });
  }

  const sortChips: FilterChip[] = SORT_OPTIONS.map((o) => ({
    key: o.value,
    label: o.label,
    href: hrefWith(params, { sort: o.value === "recent" ? null : o.value }),
    selected: sort === o.value,
  }));

  return (
    <details className="surface group" open={refineCount > 0 || undefined}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-[inherit] px-3 text-sm font-medium text-fg [&::-webkit-details-marker]:hidden lg:min-h-10">
        <SlidersHorizontal className="size-4 text-fg-muted" aria-hidden="true" />
        Filters and sort
        {refineCount > 0 ? (
          <span className="pill" data-tone="zinc">
            {refineCount} on
          </span>
        ) : null}
        <span className="ml-auto text-xs font-normal text-fg-muted">
          {SORT_OPTIONS.find((o) => o.value === sort)?.label}
        </span>
      </summary>
      <div className="flex flex-col gap-3 border-t border-line px-3 pt-3 pb-3">
        <FacetRow title="Brand" show={brandFacets.length > 0}>
          <FilterChips label="Brand" chips={facetChips(params, "brand", brandFacets, filters.brandId ? String(filters.brandId) : undefined)} />
        </FacetRow>
        <FacetRow title="Material" show={materialFacets.length > 0}>
          <FilterChips label="Material" chips={facetChips(params, "material", materialFacets, filters.material)} />
        </FacetRow>
        <FacetRow title="Color" show={colorFacets.length > 0}>
          <FilterChips label="Color" chips={facetChips(params, "color", colorFacets, filters.colorFamily)} />
        </FacetRow>
        <FacetRow title="Location" show={locationFacets.length > 0}>
          <FilterChips label="Location" chips={facetChips(params, "location", locationFacets, filters.locationId ? String(filters.locationId) : undefined)} />
        </FacetRow>
        <FacetRow title="Sort" show>
          <FilterChips label="Sort" chips={sortChips} />
        </FacetRow>
      </div>
    </details>
  );
}

function FacetRow({ title, show, children }: { title: string; show: boolean; children: ReactNode }) {
  if (!show) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="text-xs font-medium text-fg-muted">{title}</p>
      {children}
    </div>
  );
}

/** Result count, "Group by product" toggle, "Clear filters" and (phones) the selection toggle. */
export function ResultBar({
  params,
  shown,
  gramsLeft,
  filtered,
  selectToggle,
}: {
  params: SearchParamsRecord;
  shown: number;
  gramsLeft: string;
  filtered: boolean;
  /** The phone "Select" button (a client component), placed before the other controls. */
  selectToggle?: ReactNode;
}) {
  const grouped = isGrouped(params);
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <p className="text-sm text-fg-2" aria-live="polite">
        <span className="font-medium text-fg tabular">{shown}</span> {shown === 1 ? "spool" : "spools"}
        <span className="text-fg-muted"> · {gramsLeft} left</span>
      </p>
      <div className="flex flex-wrap items-center gap-1">
        {selectToggle}
        {filtered ? (
          <Link
            href={clearFiltersHref(params)}
            scroll={false}
            className="btn btn-ghost min-h-11 px-3 text-sm lg:min-h-8"
          >
            <X className="size-4" aria-hidden="true" />
            Clear filters
          </Link>
        ) : null}
        <Link
          href={hrefWith(params, { group: grouped ? null : "product" })}
          scroll={false}
          aria-current={grouped ? "true" : undefined}
          className={cn("chip", grouped && "font-medium")}
          data-selected={grouped || undefined}
        >
          <Layers className="size-3.5" aria-hidden="true" />
          Group by product
        </Link>
      </div>
    </div>
  );
}
