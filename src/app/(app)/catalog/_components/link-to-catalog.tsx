"use client";

import { Link2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CatalogPicker } from "@/components/catalog-picker/catalog-picker";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { linkProductAction } from "@/lib/catalog/actions";
import type { CatalogPick, CatalogSelection } from "@/lib/catalog/types";

/**
 * "Link to catalog" on a hand-made product: pick the matching catalog color and the product gets
 * the facts it is missing (hex, color code, temperatures). The owner's own values stay.
 */
export function LinkToCatalog({ productId, brandName, query }: { productId: number; brandName: string; query?: string }) {
  const router = useRouter();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSelect(selection: CatalogSelection, pick: CatalogPick) {
    if (busy) return;
    if (selection.kind === "product") {
      setError(
        selection.productId === productId
          ? "That is this product. Pick the catalog color instead."
          : `${pick.colorName} is already one of your products, so it can't be linked again. Pick a catalog color.`,
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.set("productId", String(productId));
      fd.set("catalogItemId", String(selection.catalogItemId));
      const result = await linkProductAction({ ok: false }, fd);
      if (result.ok) {
        setOpen(false);
        toast(result.message ?? "Linked to the catalog");
        router.refresh();
      } else {
        setError(result.message ?? "Couldn't link it. Try again.");
      }
    } catch {
      setError("Couldn't reach SPOOLROOM. Check the connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button size="block" onClick={() => setOpen(true)}>
        <Link2 className="size-4" aria-hidden="true" />
        Link to catalog
      </Button>
      <Sheet
        open={open}
        onOpenChange={(next) => {
          if (!next) setError(null);
          setOpen(next);
        }}
        title="Link to catalog"
        description="Pick the catalog color this product is. Only missing details are filled in."
      >
        {open ? (
          <div className="flex flex-col gap-3">
            {error ? (
              <p role="alert" className="notice-error">
                {error}
              </p>
            ) : null}
            {/* This product is left out, so the catalog color it matches (same code) shows instead. */}
            <CatalogPicker
              initialBrandName={brandName}
              initialQuery={query}
              formatPrompt={false}
              busy={busy}
              excludeProductId={productId}
              onSelect={handleSelect}
            />
          </div>
        ) : null}
      </Sheet>
    </>
  );
}
