"use client";

import { Search } from "lucide-react";
import Form from "next/form";
import { useRef } from "react";
import { Select } from "@/components/forms/field";

type CatalogFiltersProps = {
  q?: string;
  brandId?: number;
  material?: string;
  archived: boolean;
  brands: readonly { id: number; name: string; archived: boolean }[];
};

/**
 * Search + brand + "show archived" for the catalog list. A GET form (next/form), so filters live
 * in the URL and work without JavaScript; the brand select and the archived switch apply as soon
 * as they change. The material filter is the chip row under it (kept here as a hidden field).
 */
export function CatalogFilters({ q, brandId, material, archived, brands }: CatalogFiltersProps) {
  const formRef = useRef<HTMLFormElement>(null);
  const submit = () => formRef.current?.requestSubmit();

  return (
    <Form
      ref={formRef}
      action="/catalog"
      replace
      scroll={false}
      role="search"
      className="flex flex-col gap-3 lg:flex-row lg:items-center"
    >
      {material ? <input type="hidden" name="material" value={material} /> : null}
      <div className="relative min-w-0 flex-1">
        <label htmlFor="catalog-search" className="sr-only">
          Search products
        </label>
        <Search
          className="pointer-events-none absolute top-1/2 left-3 size-[1.125rem] -translate-y-1/2 text-fg-muted"
          aria-hidden="true"
        />
        <input
          id="catalog-search"
          name="q"
          type="search"
          defaultValue={q}
          placeholder="Brand, line, material, color…"
          autoComplete="off"
          enterKeyHint="search"
          className="input pl-10"
        />
      </div>
      <div className="flex items-center gap-3">
        <label htmlFor="catalog-brand" className="sr-only">
          Brand
        </label>
        <div className="min-w-0 flex-1 lg:w-56 lg:flex-none">
          <Select
            id="catalog-brand"
            name="brand"
            defaultValue={brandId ? String(brandId) : ""}
            onChange={submit}
          >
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
        <label className="flex min-h-11 shrink-0 cursor-pointer items-center gap-2 text-sm font-medium text-fg-2 lg:min-h-9">
          <input
            type="checkbox"
            name="archived"
            value="1"
            defaultChecked={archived}
            onChange={submit}
            className="size-5 accent-[var(--hotend)]"
          />
          Show archived
        </label>
        <button type="submit" className="btn btn-secondary sr-only focus:not-sr-only">
          Search
        </button>
      </div>
    </Form>
  );
}
