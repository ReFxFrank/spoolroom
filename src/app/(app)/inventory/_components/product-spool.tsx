"use client";

import { spoolScene } from "@/components/pictures/specs";
import { StudioView } from "@/components/studio/studio-view";
import { SwatchHex } from "@/components/swatch";
import { formatGrams } from "@/lib/format";
import { pickerSwatchHex, type ProductPickerItem } from "@/lib/inventory/product-search";

/**
 * The product a form is about, as a spool: it takes on the color of the next one, and winds to
 * `fill` when that changes. Without a product it is an empty spool.
 */
export function ProductSpool({ item, fill = 1 }: { item: ProductPickerItem | null; fill?: number }) {
  return (
    <div className="inventory-product">
      <StudioView
        scene={
          item
            ? spoolScene({ ...item, format: "spool", remainingG: item.netWeightG * fill, initialNetG: item.netWeightG }, { yaw: 0.72 })
            : { kind: "spool", hexes: [], fill: 0, yaw: 0.72 }
        }
        className="inventory-product-spool"
      />
      <div className="min-w-0" aria-live="polite">
        {item ? (
          <div key={item.id} className="inventory-product-name">
            <p className="inventory-panel-title">{item.colorName}</p>
            <SwatchHex name={item.colorName} hex={pickerSwatchHex(item)} />
            <p className="caption">
              {item.line?.trim() || item.material}, {item.brandName}
            </p>
            <p className="caption">{formatGrams(item.netWeightG)} when full</p>
          </div>
        ) : (
          <p className="inventory-product-none">No product yet</p>
        )}
      </div>
    </div>
  );
}
