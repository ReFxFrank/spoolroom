"use client";

import { Library, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { ProductRow } from "@/components/forms/product-picker";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Sheet } from "@/components/ui/sheet";
import { catalogSearchAction, materializeCatalogAction } from "@/lib/catalog/actions";
import type { CatalogPick } from "@/lib/catalog/types";
import type { ProductPickerItem } from "@/lib/inventory/product-search";
import { cn } from "@/lib/utils";
import { CatalogPickConfirm, CatalogPickRow } from "./catalog-picker";
import {
  defaultWeightText,
  filterTypeahead,
  mergeProductItems,
  parseNetWeight,
  pickerItemFromCatalog,
  searchDelay,
  typeaheadEntries,
  type ConfirmState,
  type TypeaheadEntry,
} from "./catalog-picker-logic";
import { CatalogPickerSheet, type CatalogPickedResult } from "./catalog-picker-sheet";

type ProductCatalogPickerProps = {
  items: readonly ProductPickerItem[];
  /** Hidden input name (submits the product id). */
  name: string;
  /** Preselected product id (uncontrolled). */
  defaultValue?: number | string | null;
  /** Controlled product id. */
  value?: number | string | null;
  /** Called with the chosen product (also one just added from the catalog), or null when cleared. */
  onSelect?: (item: ProductPickerItem | null) => void;
  placeholder?: string;
  /** Where "Add a new product" goes. Ignored when `onAddNew` is given. */
  addProductHref?: string;
  onAddNew?: () => void;
  /** Hide the selected-product summary under the field. */
  hideSummary?: boolean;
  /** Show a "Find in catalog" button under the field while nothing is selected. Default true. */
  showCatalogButton?: boolean;
  /** Brand the "Find in catalog" sheet opens on. */
  catalogBrandName?: string | null;
  id?: string;
  autoFocus?: boolean;
  className?: string;
};

/** Catalog search starts at this many characters (a 5-digit code or a hex always qualifies). */
const MIN_CATALOG_QUERY = 2;

/**
 * Product typeahead that also lists catalog colors: the owner's products first (filtered locally on
 * every keystroke), then matching catalog colors from a debounced server search, marked with their
 * source. Choosing a catalog color asks Spool or Refill and the weight, adds it as a product
 * (materialize) and selects it. "Find in catalog" opens the full cascade picker.
 *
 * A drop-in for ProductPicker: same `items`, `name`, `value`/`defaultValue` and `onSelect`.
 */
export function ProductCatalogPicker({
  items,
  name,
  defaultValue,
  value,
  onSelect,
  placeholder = "Search your products or the catalog",
  addProductHref = "/catalog/new",
  onAddNew,
  hideSummary,
  showCatalogButton = true,
  catalogBrandName,
  id,
  autoFocus,
  className,
}: ProductCatalogPickerProps) {
  const router = useRouter();
  const [extra, setExtra] = useState<ProductPickerItem[]>([]);
  const products = useMemo(() => mergeProductItems(items, extra), [items, extra]);
  const [innerKey, setInnerKey] = useState<string | null>(defaultValue == null ? null : String(defaultValue));
  const selectedKey = value !== undefined ? (value == null ? null : String(value)) : innerKey;
  const selected = useMemo(
    () => (selectedKey == null ? null : (products.find((it) => String(it.id) === selectedKey) ?? null)),
    [products, selectedKey],
  );

  // What is typed in the combobox (read from its input events; the combobox keeps its own copy).
  const [query, setQuery] = useState("");
  const [catalog, setCatalog] = useState<CatalogPick[]>([]);
  useEffect(() => {
    const q = query.trim();
    if (q.length < MIN_CATALOG_QUERY) return;
    let live = true;
    const timer = setTimeout(() => {
      catalogSearchAction(q, { limit: 12 }).then(
        (picks) => {
          if (live) setCatalog(picks);
        },
        () => {
          // Catalog results are a bonus here; the products still filter locally.
        },
      );
    }, searchDelay(q));
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);

  const entries = useMemo(() => typeaheadEntries(products, catalog), [products, catalog]);
  const filter = useCallback((list: readonly TypeaheadEntry[], q: string) => filterTypeahead(list, q), []);

  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [browseOpen, setBrowseOpen] = useState(false);

  function select(item: ProductPickerItem | null) {
    if (value === undefined) setInnerKey(item ? String(item.id) : null);
    onSelect?.(item);
  }

  /** Selects the owner's product `productId`, adding a local stand-in until the server list refreshes. */
  function selectMaterialized(productId: number, pick: CatalogPick, netWeightG: number | null) {
    const known = products.find((it) => it.id === productId);
    const item = known ?? (pick.kind === "catalog" ? pickerItemFromCatalog(productId, pick, netWeightG) : null);
    if (!item) {
      // A product the list doesn't have yet (e.g. just restored): refresh and select by id.
      if (value === undefined) setInnerKey(String(productId));
      router.refresh();
      return;
    }
    if (!known) setExtra((prev) => [...prev.filter((it) => it.id !== productId), item]);
    select(item);
    router.refresh();
  }

  async function addFromCatalog(c: ConfirmState) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const netWeightG = parseNetWeight(c.weight);
    try {
      const result = await materializeCatalogAction({ catalogItemId: c.pick.catalogItemId, format: c.format, netWeightG });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setConfirm(null);
      selectMaterialized(result.productId, c.pick, netWeightG);
    } catch {
      setError("Couldn't reach SPOOLROOM. Check the connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  function handlePicked(result: CatalogPickedResult) {
    setBrowseOpen(false);
    const netWeightG = result.selection.kind === "catalog" ? result.selection.netWeightG : null;
    selectMaterialized(result.productId, result.pick, netWeightG);
  }

  function handleInput(event: FormEvent<HTMLDivElement>) {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.getAttribute("role") === "combobox") setQuery(target.value);
  }

  const footer = (
    <div className="flex flex-col">
      <button type="button" className="btn btn-ghost w-full justify-start" onClick={() => setBrowseOpen(true)}>
        <Library className="size-4" aria-hidden="true" />
        Browse the catalog
      </button>
      {onAddNew ? (
        <button type="button" className="btn btn-ghost w-full justify-start" onClick={onAddNew}>
          <Plus className="size-4" aria-hidden="true" />
          Add a new product
        </button>
      ) : (
        <Link href={addProductHref} className="btn btn-ghost w-full justify-start">
          <Plus className="size-4" aria-hidden="true" />
          Add a new product
        </Link>
      )}
    </div>
  );

  return (
    <div className={cn("flex flex-col gap-2", className)} onInput={handleInput}>
      <Combobox<TypeaheadEntry>
        items={entries}
        value={selectedKey}
        onChange={(_key, entry) => {
          if (!entry) select(null);
          else if (entry.kind === "product") select(entry.item);
          else {
            setError(null);
            setConfirm({ pick: entry.pick, format: "spool", weight: defaultWeightText(entry.pick) });
          }
        }}
        getKey={(e) => e.key}
        getLabel={(e) => (e.kind === "product" ? e.item.label : `${e.pick.brandName} ${e.pick.line ?? e.pick.material} ${e.pick.colorName}`)}
        filter={filter}
        name={name}
        id={id}
        autoFocus={autoFocus}
        placeholder={placeholder}
        emptyText="Nothing matches yet. Keep typing to search the catalog, or add a new product."
        footer={footer}
        renderItem={(e) => (e.kind === "product" ? <ProductRow item={e.item} /> : <CatalogPickRow pick={e.pick} />)}
      />
      {!hideSummary && selected ? (
        <div className="surface-raised flex items-center justify-between gap-3 px-3 py-2.5" aria-live="polite">
          <ProductRow item={selected} size="md" />
        </div>
      ) : null}
      {showCatalogButton && !selected ? (
        <Button variant="secondary" className="self-start" onClick={() => setBrowseOpen(true)}>
          <Library className="size-4" aria-hidden="true" />
          Find in catalog
        </Button>
      ) : null}

      <Sheet
        open={confirm !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setConfirm(null);
        }}
        title="Add from the catalog"
      >
        {confirm ? (
          <CatalogPickConfirm
            pick={confirm.pick}
            format={confirm.format}
            weight={confirm.weight}
            busy={busy}
            error={error}
            onFormat={(format) => setConfirm((c) => (c ? { ...c, format } : c))}
            onWeight={(weight) => setConfirm((c) => (c ? { ...c, weight } : c))}
            onConfirm={() => void addFromCatalog(confirm)}
            confirmLabel="Use this color"
          />
        ) : null}
      </Sheet>

      <CatalogPickerSheet
        open={browseOpen}
        onOpenChange={setBrowseOpen}
        initialBrandName={catalogBrandName}
        initialQuery={query.trim()}
        onPicked={handlePicked}
        onManual={
          onAddNew
            ? () => {
                setBrowseOpen(false);
                onAddNew();
              }
            : (prefill) => {
                setBrowseOpen(false);
                router.push(manualHref(addProductHref, prefill));
              }
        }
      />
    </div>
  );
}

/** addProductHref plus the brand/line/material prefill as query params (keeps its returnTo). */
function manualHref(base: string, prefill: { brandName: string | null; line: string | null; material: string | null }): string {
  const url = new URL(base, "http://spoolroom.invalid");
  if (prefill.brandName) url.searchParams.set("brandName", prefill.brandName);
  if (prefill.line) url.searchParams.set("line", prefill.line);
  if (prefill.material) url.searchParams.set("material", prefill.material);
  return `${url.pathname}${url.search}`;
}
