// Everything above the spools on /inventory: title and count, search, chips, order. Server
// components: each control is a link or a GET form, so a filtered list lives in the URL.
import { ArrowDown, ArrowUp, ClipboardList, LayoutGrid, Plus, Search, TableProperties, X } from "lucide-react";
import Form from "next/form";
import Link from "next/link";
import type { ReactNode } from "react";
import { RollingNumber } from "@/components/motion/rolling-number";
import { buttonVariants } from "@/components/ui/button";
import { FilterChips, type FilterChip } from "@/components/ui/filter-chips";
import { PageHeader } from "@/components/ui/page-header";
import { STATUS_LABEL } from "@/components/ui/status-pill";
import { SPOOL_STATUSES, type SpoolStatus } from "@/db/schema/inventory";
import { COLOR_FAMILIES, COLOR_FAMILY_LABEL } from "@/lib/inventory/color-family";
import type { SpoolListItem } from "@/lib/inventory/queries";
import type { SpoolFilters, SpoolSort } from "@/lib/inventory/schemas";
import {
  FILTER_KEYS,
  INVENTORY_PATH,
  clearFiltersHref,
  hrefWith,
  isGrouped,
  remainingSortParam,
  toggleLowHref,
  toggleStatusHref,
  type FilterKey,
  type SearchParamsRecord,
} from "../_lib/filter-links";
import { productTitle, swatchHex } from "../_lib/group";
import { type FilterField } from "./filter-button";
import { FamilyDot, SegmentLinks } from "./spool-views";

const SORT_OPTIONS: readonly { value: SpoolSort; label: string }[] = [
  { value: "color", label: "Color" },
  { value: "remaining_asc", label: "Fewest grams" },
  { value: "remaining_desc", label: "Most grams" },
  { value: "code", label: "Spool number" },
];

function firstParam(params: SearchParamsRecord, key: string): string | undefined {
  const v = params[key];
  return (Array.isArray(v) ? v[0] : v) ?? undefined;
}

// ---------------------------------------------------------------------------
// Title, count, search
// ---------------------------------------------------------------------------

export function InventoryHeader({ children }: { children?: ReactNode }) {
  return <PageHeader title="Inventory" className="inventory-head mb-4 gap-x-4 lg:mb-3 lg:flex-nowrap" actions={children} />;
}

/** "31 spools, 24.6 kg", or "6 of 31" while something narrows the list. */
export function InventoryCount({ shown, total, weight, filtered }: { shown: number; total: number; weight: string; filtered: boolean }) {
  const noun = (n: number) => (n === 1 ? "spool" : "spools");
  const said = filtered ? `${shown} of ${total} ${noun(total)}, ${weight} left` : `${shown} ${noun(shown)}, ${weight} left`;
  return (
    <p className="inventory-count" aria-live="polite">
      <span className="figure">
        <RollingNumber value={String(shown)} label={said} wide />
      </span>
      <span className="inventory-count-text" aria-hidden="true">
        <span className="inventory-count-noun">{filtered ? `of ${total}` : noun(shown)}</span>
        <span>{weight}</span>
      </span>
    </p>
  );
}

export function AddLinks() {
  return (
    <div className="inventory-add">
      <Link href="/inventory/count" className={buttonVariants({ variant: "ghost" })}>
        <ClipboardList className="size-[1.125rem]" aria-hidden="true" />
        Count
      </Link>
      <Link href="/inventory/new" className={buttonVariants()}>
        <Plus className="size-[1.125rem]" aria-hidden="true" />
        Add spools
      </Link>
    </div>
  );
}

/** The search pill. Sending it keeps every other filter (hidden inputs) and replaces q. */
export function InventorySearch({ params, q, children }: { params: SearchParamsRecord; q: string | undefined; children?: ReactNode }) {
  return (
    <div className="inventory-search">
      <Form action={INVENTORY_PATH} scroll={false} role="search">
        <label htmlFor="inventory-search" className="sr-only">
          Search spools
        </label>
        <Search className="inventory-search-icon" strokeWidth={1.75} aria-hidden="true" />
        <input
          // Remount when the URL's q changes ("Clear search"), so the field shows the real search.
          key={q ?? ""}
          id="inventory-search"
          name="q"
          type="search"
          defaultValue={q ?? ""}
          placeholder="Color, brand, place or code"
          autoComplete="off"
          enterKeyHint="search"
          className="input input-search"
        />
        {FILTER_KEYS.filter((k) => k !== "q").map((k) => {
          const v = firstParam(params, k);
          return v ? <input key={k} type="hidden" name={k} value={v} /> : null;
        })}
      </Form>
      {children}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Chips
// ---------------------------------------------------------------------------

const VIEWS: readonly (SpoolStatus | "low")[] = ["loaded", "open", "sealed", "low", "ordered", "empty", "archived"];

/** All (everything but archived), then a toggle per status, and Low between those on the shelf and the rest. */
export function ViewChips({ params, filters, counts, low }: { params: SearchParamsRecord; filters: SpoolFilters; counts: Record<SpoolStatus, number>; low: number }) {
  const active = SPOOL_STATUSES.filter((s) => s !== "archived").reduce((n, s) => n + counts[s], 0);
  const chips: FilterChip[] = [
    { key: "all", label: "All", href: hrefWith(params, { status: null, low: null }), selected: !filters.status && !filters.low, count: active },
    ...VIEWS.map((v): FilterChip =>
      v === "low"
        ? {
            key: v,
            label: (
              <>
                Low{" "}
                <span className="inventory-low-count" data-hot={low > 0 || undefined}>
                  {low}
                </span>
              </>
            ),
            href: toggleLowHref(params),
            selected: filters.low === true,
          }
        : { key: v, label: STATUS_LABEL[v], href: toggleStatusHref(params, v), selected: filters.status?.includes(v) ?? false, count: counts[v] },
    ),
  ];
  return <FilterChips label="Status" chips={chips} className="inventory-chips" />;
}

/** What the search and the filter sheet have set, each with a way out of it. */
export function ActiveFilters({ params, filters, fields, all, found }: { params: SearchParamsRecord; found: boolean; filters: SpoolFilters; fields: readonly FilterField[]; all: readonly SpoolListItem[] }) {
  const on: { key: FilterKey; label: string; icon?: ReactNode }[] = [];
  // With nothing found, the way out of the search is the button under the empty spool.
  if (filters.q && found) on.push({ key: "q", label: `“${filters.q}”` });
  for (const f of fields) {
    if (!f.value || f.key === "sort" || f.key === "group") continue;
    const label = f.options.find((o) => o.value === f.value)?.label.replace(/ \(\d+\)$/, "") ?? f.value;
    const sample = f.key === "color" ? all.find((s) => s.colorFamily === f.value) : undefined;
    on.push({ key: f.key, label, icon: sample ? <FamilyDot hex={swatchHex(sample)} /> : undefined });
  }
  if (filters.productId) {
    const p = all.find((s) => s.productId === filters.productId);
    on.push({ key: "product", label: p ? `${productTitle(p)} ${p.colorName}` : "One product" });
  }
  if (on.length === 0) return null;
  return (
    <div className="inventory-active" role="group" aria-label="Filters that are on">
      {on.map((f) => (
        <Link key={f.key} href={hrefWith(params, { [f.key]: null })} scroll={false} className="chip">
          {f.icon}
          <span className="sr-only">Remove filter </span>
          <span className="min-w-0 truncate">{f.label}</span>
          <X className="size-4 shrink-0" aria-hidden="true" />
        </Link>
      ))}
      {on.length > 1 ? (
        <Link href={clearFiltersHref(params)} scroll={false} className={buttonVariants({ variant: "ghost", size: "sm" })}>
          Clear all
        </Link>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Order and view
// ---------------------------------------------------------------------------

export function OrderLinks({ params, sort }: { params: SearchParamsRecord; sort: SpoolSort }) {
  const byGrams = sort === "remaining_asc" || sort === "remaining_desc";
  const Way = sort === "remaining_desc" ? ArrowDown : ArrowUp;
  return (
    <SegmentLinks
      label="Order"
      className="inventory-order"
      options={[
        { key: "color", label: "Color", href: hrefWith(params, { sort: "color" }), current: sort === "color" },
        {
          key: "grams",
          label: (
            <>
              Grams
              {byGrams ? (
                <>
                  <Way className="size-3.5" strokeWidth={2.25} aria-hidden="true" />
                  <span className="sr-only">{sort === "remaining_desc" ? ", most first" : ", least first"}</span>
                </>
              ) : null}
            </>
          ),
          href: hrefWith(params, { sort: remainingSortParam(sort) }),
          current: byGrams,
        },
        { key: "recent", label: "Newest", href: hrefWith(params, { sort: null }), current: sort === "recent" },
      ]}
    />
  );
}

export function ViewSwitch({ params, shelf }: { params: SearchParamsRecord; shelf: boolean }) {
  return (
    <SegmentLinks
      label="View"
      className="inventory-view"
      options={[
        { key: "table", label: <IconLabel icon={<TableProperties className="size-[1.125rem]" aria-hidden="true" />}>Table</IconLabel>, href: hrefWith(params, { view: null }), current: !shelf },
        { key: "shelf", label: <IconLabel icon={<LayoutGrid className="size-[1.125rem]" aria-hidden="true" />}>Shelf</IconLabel>, href: hrefWith(params, { view: "shelf" }), current: shelf },
      ]}
    />
  );
}

function IconLabel({ icon, children }: { icon: ReactNode; children: string }) {
  return (
    <span title={children} className="inline-flex">
      {icon}
      <span className="sr-only">{children}</span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// What the filter sheet offers
// ---------------------------------------------------------------------------

type Option = { value: string; label: string };

/** Options with how many spools each has, by name. The one that is on stays, also when it has none here. */
function facet(items: readonly SpoolListItem[], of: (s: SpoolListItem) => Option | null, chosen: Option | null): Option[] {
  const found = new Map<string, Option & { count: number }>();
  for (const s of items) {
    const o = of(s);
    if (!o) continue;
    const key = o.value.toLowerCase();
    const known = found.get(key);
    if (known) known.count += 1;
    else found.set(key, { ...o, count: 1 });
  }
  if (chosen && !found.has(chosen.value.toLowerCase())) found.set(chosen.value.toLowerCase(), { ...chosen, count: 0 });
  return [...found.values()].sort((a, b) => a.label.localeCompare(b.label, "en", { numeric: true })).map((o) => ({ value: o.value, label: `${o.label} (${o.count})` }));
}

/**
 * The fields of the filter sheet, built from the spools in the current status view, so every choice
 * leads somewhere. `all` names a chosen value that has no spool in this view.
 */
export function filterFields({
  params,
  filters,
  base,
  all,
  sort,
  printers,
}: {
  params: SearchParamsRecord;
  filters: SpoolFilters;
  base: readonly SpoolListItem[];
  all: readonly SpoolListItem[];
  sort: SpoolSort;
  printers: ReadonlyMap<number, string>;
}): FilterField[] {
  const brand = (s: SpoolListItem): Option => ({ value: String(s.brandId), label: s.brandName });
  const material = (s: SpoolListItem): Option => ({ value: s.material, label: s.material });
  const place = (s: SpoolListItem): Option | null => (s.locationId === null ? null : { value: String(s.locationId), label: s.locationLabel ?? "" });
  const printer = (s: SpoolListItem): Option | null => (s.printerId === null ? null : { value: String(s.printerId), label: printers.get(s.printerId) ?? "Printer" });
  const named = (id: number | undefined, of: (s: SpoolListItem) => Option | null, otherwise: string): Option | null => {
    if (id === undefined) return null;
    const value = String(id);
    for (const s of all) {
      const o = of(s);
      if (o?.value === value) return o;
    }
    return { value, label: otherwise };
  };
  const materials = facet(base, material, filters.material ? { value: filters.material, label: filters.material } : null);
  const inFamily = (f: string) => base.filter((s) => s.colorFamily === f).length;
  return [
    { key: "brand", label: "Brand", none: "Every brand", value: filters.brandId ? String(filters.brandId) : "", options: facet(base, brand, named(filters.brandId, brand, "Selected brand")) },
    {
      key: "material",
      label: "Material",
      none: "Every material",
      // As the list spells it: the URL may say "pla".
      value: materials.find((o) => o.value.toLowerCase() === filters.material?.toLowerCase())?.value ?? "",
      options: materials,
    },
    {
      key: "color",
      label: "Color",
      none: "Every color",
      value: filters.colorFamily ?? "",
      options: COLOR_FAMILIES.filter((f) => inFamily(f) > 0 || filters.colorFamily === f).map((f) => ({ value: f, label: `${COLOR_FAMILY_LABEL[f]} (${inFamily(f)})` })),
    },
    {
      key: "printer",
      label: "Printer",
      none: "Any or none",
      value: filters.printerId ? String(filters.printerId) : "",
      options: facet(base, printer, named(filters.printerId, printer, "Selected printer")),
    },
    { key: "location", label: "Place", none: "Every place", value: filters.locationId ? String(filters.locationId) : "", options: facet(base, place, named(filters.locationId, place, "Selected place")) },
    { key: "sort", label: "Order", none: "Newest", value: sort === "recent" ? "" : sort, options: SORT_OPTIONS },
    { key: "group", label: "Group", none: "Not grouped", value: isGrouped(params) ? "product" : "", options: [{ value: "product", label: "By product" }] },
  ];
}

