/**
 * URL helpers for the /inventory filters. Pure (client-safe, unit tested).
 *
 * Every filter lives in the search params so a filtered list is shareable and the back button
 * walks through filter changes: q, status (comma list or "all"), low, brand, material, color,
 * location, printer, product, sort, group and view. The server reads them with parseSpoolFilters.
 */
import { SPOOL_STATUSES, type SpoolStatus } from "@/db/schema/inventory";
import { parseSpoolFilters, type SpoolFilters, type SpoolSort } from "@/lib/inventory/schemas";

export const INVENTORY_PATH = "/inventory";

export type SearchParamsRecord = Record<string, string | string[] | undefined>;

/** Keys this screen writes. Anything else in the URL is dropped when a link is built. */
export const FILTER_KEYS = ["q", "status", "low", "brand", "material", "color", "location", "printer", "product", "sort", "group", "view"] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

function first(params: SearchParamsRecord, key: string): string | undefined {
  const v = params[key];
  const s = Array.isArray(v) ? v[0] : v;
  const t = s?.trim();
  return t ? t : undefined;
}

/** Copies the known filter params (first value of each), applies `patch` (null/"" removes). */
export function hrefWith(
  params: SearchParamsRecord,
  patch: Partial<Record<FilterKey, string | null | undefined>>,
  pathname = INVENTORY_PATH,
): string {
  const next = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = key in patch ? patch[key] : first(params, key);
    if (value !== undefined && value !== null && value !== "") next.set(key, value);
  }
  const qs = next.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

/** Link for a single-value filter chip: selecting the active value clears it. */
export function toggleValueHref(params: SearchParamsRecord, key: FilterKey, value: string): string {
  const current = first(params, key);
  return hrefWith(params, { [key]: current !== undefined && current.toLowerCase() === value.toLowerCase() ? null : value });
}

/** Status param value for a set of statuses (SPOOL_STATUSES order), null for the default view. */
export function statusParam(statuses: readonly SpoolStatus[] | null): string | null {
  if (!statuses || statuses.length === 0) return null;
  const set = new Set(statuses);
  if (SPOOL_STATUSES.every((s) => set.has(s))) return "all";
  return SPOOL_STATUSES.filter((s) => set.has(s)).join(",");
}

/**
 * Status chips are multi-select. From the default view (everything but archived) a tap shows
 * just that status; later taps add or remove statuses; removing the last one goes back to the
 * default view. "Low" is a view of its own, so a status replaces it.
 */
export function toggleStatusHref(params: SearchParamsRecord, status: SpoolStatus): string {
  const current = parseSpoolFilters(params).status ?? null;
  let next: SpoolStatus[];
  if (!current) next = [status];
  else if (current.includes(status)) next = current.filter((s) => s !== status);
  else next = [...current, status];
  return hrefWith(params, { status: statusParam(next), low: null });
}

/** "Low" looks at open and loaded spools whatever statuses were picked; again, and it is off. */
export function toggleLowHref(params: SearchParamsRecord): string {
  return hrefWith(params, { status: null, low: parseSpoolFilters(params).low ? null : "1" });
}

/** Sort param for the Remaining column header: low to high first, then high to low. */
export function remainingSortParam(current: SpoolSort | undefined): SpoolSort {
  return current === "remaining_asc" ? "remaining_desc" : "remaining_asc";
}

const NO_REFINE = { brand: null, material: null, color: null, location: null, printer: null, product: null } as const;

/** Number of filters set besides status, search and sort (shown on the filter button). */
export function countRefineFilters(filters: SpoolFilters): number {
  return [filters.brandId, filters.material, filters.colorFamily, filters.locationId, filters.printerId, filters.productId].filter(
    (v) => v !== undefined,
  ).length;
}

/** True when anything narrows the list (status other than the default, search or a filter). */
export function hasAnyFilter(filters: SpoolFilters): boolean {
  return Boolean(filters.q) || filters.status !== undefined || filters.low === true || countRefineFilters(filters) > 0;
}

/** Drops search, status and refine filters; keeps order, grouping and view. */
export function clearFiltersHref(params: SearchParamsRecord): string {
  return hrefWith(params, {
    q: null,
    status: null,
    low: null,
    ...NO_REFINE,
  });
}

/** Drops what the filter sheet sets; keeps search, status, order and view. */
export function clearRefineHref(params: SearchParamsRecord): string {
  return hrefWith(params, NO_REFINE);
}

/** True when the "Group by product" toggle is on. */
export function isGrouped(params: SearchParamsRecord): boolean {
  return first(params, "group") === "product";
}

/** True when the desktop list stands on boards instead of in a table. */
export function isShelfView(params: SearchParamsRecord): boolean {
  return first(params, "view") === "shelf";
}
