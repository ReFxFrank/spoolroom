"use client";

import { Plus } from "lucide-react";
import Link from "next/link";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Swatch } from "@/components/swatch";
import { Combobox } from "@/components/ui/combobox";
import { formatGrams } from "@/lib/format";
import { matchProducts, pickerSwatchHex, type ProductPickerItem } from "@/lib/inventory/product-search";
import { cn } from "@/lib/utils";

// pickerSwatchHex lives in the pure product-search module: a plain function exported from this
// "use client" file would become a client reference and throw when a Server Component calls it.

function productTitle(item: ProductPickerItem): string {
  return [item.brandName, item.line].filter(Boolean).join(" ");
}

type ProductPickerProps = {
  items: readonly ProductPickerItem[];
  /** Hidden input name (submits the product id). */
  name: string;
  /** Preselected product id (uncontrolled). */
  defaultValue?: number | string | null;
  /** Controlled product id. */
  value?: number | string | null;
  /** Called with the chosen product, or null when the selection is cleared. */
  onSelect?: (item: ProductPickerItem | null) => void;
  placeholder?: string;
  /** Where "Add a new product" goes. Ignored when `onAddNew` or `footer` is given. */
  addProductHref?: string;
  /** Renders "Add a new product" as a button (e.g. to open a Sheet) instead of a link. */
  onAddNew?: () => void;
  /** Replaces the default footer; pass null to hide it. */
  footer?: ReactNode;
  /** Hide the selected-product summary under the field. */
  hideSummary?: boolean;
  id?: string;
  autoFocus?: boolean;
  className?: string;
};

/**
 * Product typeahead: filters instantly on the client with matchProducts
 * ("pla basic jade", a Bambu 5-digit code, brand names…). Each row shows the
 * swatch with color name and hex, brand + line, material and net weight.
 * Third-party products without a hex show the neutral "No hex" swatch.
 *
 *   <Field label="Product" error={fieldError(state, "productId")}>
 *     <ProductPicker name="productId" items={pickerItems} defaultValue={searchParams.product} />
 *   </Field>
 */
export function ProductPicker({
  items,
  name,
  defaultValue,
  value,
  onSelect,
  placeholder = "Search brand, line, color or code",
  addProductHref = "/catalog/new",
  onAddNew,
  footer,
  hideSummary,
  id,
  autoFocus,
  className,
}: ProductPickerProps) {
  const [innerKey, setInnerKey] = useState<string | null>(defaultValue == null ? null : String(defaultValue));
  const selectedKey = value !== undefined ? (value == null ? null : String(value)) : innerKey;
  const selected = useMemo(
    () => (selectedKey == null ? null : (items.find((it) => String(it.id) === selectedKey) ?? null)),
    [items, selectedKey],
  );

  const filter = useCallback((list: readonly ProductPickerItem[], query: string) => matchProducts(list, query), []);

  const footerNode =
    footer !== undefined ? (
      footer
    ) : onAddNew ? (
      <button type="button" className="btn btn-ghost w-full justify-start" onClick={onAddNew}>
        <Plus className="size-4" aria-hidden="true" />
        Add a new product
      </button>
    ) : (
      <Link href={addProductHref} className="btn btn-ghost w-full justify-start">
        <Plus className="size-4" aria-hidden="true" />
        Add a new product
      </Link>
    );

  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <Combobox<ProductPickerItem>
        items={items}
        value={selectedKey}
        onChange={(key, item) => {
          if (value === undefined) setInnerKey(key);
          onSelect?.(item);
        }}
        getKey={(it) => String(it.id)}
        getLabel={(it) => it.label}
        filter={filter}
        name={name}
        id={id}
        autoFocus={autoFocus}
        placeholder={placeholder}
        emptyText="No product matches. Check the spelling or add it as a new product."
        footer={footerNode}
        renderItem={(it) => <ProductRow item={it} />}
      />
      {!hideSummary && selected ? (
        <div className="surface-raised flex items-center justify-between gap-3 px-3 py-2.5" aria-live="polite">
          <ProductRow item={selected} size="md" />
        </div>
      ) : null}
    </div>
  );
}

/** One product: title line, then swatch with color name + hex, net weight on the right. */
export function ProductRow({ item, size = "xs" }: { item: ProductPickerItem; size?: "xs" | "md" }) {
  return (
    <div className="flex w-full min-w-0 items-center justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <span className="truncate text-sm font-medium text-fg">
          {productTitle(item)}
          {item.material && !productTitle(item).toLowerCase().includes(item.material.toLowerCase()) ? (
            <span className="font-normal text-fg-muted"> · {item.material}</span>
          ) : null}
        </span>
        <Swatch
          name={item.colorName}
          hex={pickerSwatchHex(item)}
          size={size === "md" ? "sm" : "xs"}
          layout="inline"
        />
      </div>
      <span className="shrink-0 text-sm text-fg-muted tabular">{formatGrams(item.netWeightG)}</span>
    </div>
  );
}
