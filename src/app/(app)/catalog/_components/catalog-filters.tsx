"use client";

import { Search, SlidersHorizontal } from "lucide-react";
import Form from "next/form";
import { useState } from "react";
import { Select } from "@/components/forms/field";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";

type CatalogFiltersProps = {
  q?: string;
  brandId?: number;
  material?: string;
  archived: boolean;
  brands: readonly { id: number; name: string; archived: boolean }[];
};

/**
 * Search for the catalog list, with brand and "show archived" in a sheet. GET forms (next/form), so
 * filters live in the URL. The material filter is the chip row under it (kept as a hidden field).
 */
export function CatalogFilters({ q, brandId, material, archived, brands }: CatalogFiltersProps) {
  const [open, setOpen] = useState(false);
  const on = (brandId ? 1 : 0) + (archived ? 1 : 0);

  return (
    <div className="catalog-search">
      <Form action="/catalog" replace scroll={false} role="search">
        {material ? <input type="hidden" name="material" value={material} /> : null}
        {brandId ? <input type="hidden" name="brand" value={brandId} /> : null}
        {archived ? <input type="hidden" name="archived" value="1" /> : null}
        <label htmlFor="catalog-search" className="sr-only">
          Search products
        </label>
        <Search className="catalog-search-icon" strokeWidth={1.75} aria-hidden="true" />
        <input
          key={q ?? ""}
          id="catalog-search"
          name="q"
          type="search"
          defaultValue={q}
          placeholder="Brand, line, material, color"
          autoComplete="off"
          enterKeyHint="search"
          className="input input-search"
        />
      </Form>
      <button type="button" className="catalog-filter-button" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <SlidersHorizontal className="size-5" strokeWidth={1.75} aria-hidden="true" />
        <span className="sr-only">Filters</span>
        {on > 0 ? <span>{on}</span> : null}
      </button>
      <Sheet open={open} onOpenChange={setOpen} title="Filters">
        {open ? (
          <Form action="/catalog" replace scroll={false} className="flex flex-col gap-4 pb-2" onSubmit={() => setOpen(false)}>
            {material ? <input type="hidden" name="material" value={material} /> : null}
            {q ? <input type="hidden" name="q" value={q} /> : null}
            <label htmlFor="catalog-brand" className="label">
              Brand
            </label>
            <div className="-mt-2">
              <Select id="catalog-brand" name="brand" defaultValue={brandId ? String(brandId) : ""}>
                <option value="">All brands</option>
                {brands
                  .filter((b) => !b.archived || b.id === brandId || archived)
                  .map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.archived ? `${b.name} (archived)` : b.name}
                    </option>
                  ))}
              </Select>
            </div>
            <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium text-fg">
              <input type="checkbox" name="archived" value="1" defaultChecked={archived} className="size-5 accent-[var(--ink)]" />
              Show archived
            </label>
            <Button type="submit" variant="primary" size="block">
              Show products
            </Button>
          </Form>
        ) : null}
      </Sheet>
    </div>
  );
}
