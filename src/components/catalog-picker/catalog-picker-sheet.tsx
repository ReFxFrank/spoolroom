"use client";

import { CircleAlert } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Sheet } from "@/components/ui/sheet";
import { materializeCatalogAction } from "@/lib/catalog/actions";
import type { CatalogPick, CatalogSelection } from "@/lib/catalog/types";
import { CatalogPicker } from "./catalog-picker";

export interface CatalogPickedResult {
  productId: number;
  pick: CatalogPick;
  selection: CatalogSelection;
}

type CatalogPickerSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title?: ReactNode;
  description?: ReactNode;
  initialBrandName?: string | null;
  initialQuery?: string;
  /**
   * Called with the owner's product for the chosen color. A catalog color is turned into a product
   * first (materialize; the same color, format and weight always gives the same product).
   */
  onPicked: (result: CatalogPickedResult) => void;
  onManual?: (prefill: { brandName: string | null; line: string | null; material: string | null }) => void;
  formatPrompt?: boolean;
  /** Focus the search box on open (opens the phone keyboard; off by default so brands stay visible). */
  autoFocusSearch?: boolean;
};

/**
 * The cascade picker in a bottom Sheet, plus the materialize step. The picker starts fresh each
 * time the sheet opens.
 *
 *   <CatalogPickerSheet open={open} onOpenChange={setOpen} onPicked={({ productId }) => select(productId)} />
 */
export function CatalogPickerSheet({
  open,
  onOpenChange,
  title = "Find in catalog",
  description = "Search, or pick the brand, line and color.",
  initialBrandName,
  initialQuery,
  onPicked,
  onManual,
  formatPrompt,
  autoFocusSearch = false,
}: CatalogPickerSheetProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSelect(selection: CatalogSelection, pick: CatalogPick) {
    if (busy) return;
    setError(null);
    if (selection.kind === "product") {
      onPicked({ productId: selection.productId, pick, selection });
      return;
    }
    setBusy(true);
    try {
      const result = await materializeCatalogAction({
        catalogItemId: selection.catalogItemId,
        format: selection.format,
        netWeightG: selection.netWeightG,
      });
      if (result.ok) onPicked({ productId: result.productId, pick, selection });
      else setError(result.message);
    } catch {
      setError("Couldn't reach SPOOLROOM. Check the connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) setError(null);
        onOpenChange(next);
      }}
      title={title}
      description={description}
    >
      {open ? (
        <div className="flex flex-col gap-3">
          {error ? (
            <p role="alert" className="notice-error">
              <CircleAlert className="size-4 shrink-0 text-danger" aria-hidden="true" />
              <span>{error}</span>
            </p>
          ) : null}
          <CatalogPicker
            initialBrandName={initialBrandName}
            initialQuery={initialQuery}
            autoFocusSearch={autoFocusSearch}
            busy={busy}
            formatPrompt={formatPrompt}
            onSelect={handleSelect}
            onManual={onManual}
          />
        </div>
      ) : null}
    </Sheet>
  );
}
