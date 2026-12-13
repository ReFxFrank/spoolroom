"use client";

import { Library } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CatalogPickerSheet } from "@/components/catalog-picker/catalog-picker-sheet";
import { manualProductHref } from "@/components/catalog-picker/catalog-picker-logic";
import { Button } from "@/components/ui/button";

/**
 * "From catalog" on /catalog: opens the cascade picker. A catalog color becomes one of the owner's
 * products (or opens the one the owner already has); "Not listed?" goes to the new product form prefilled
 * with the brand, line and material the owner got to.
 */
export function AddFromCatalog({ size = "sm", variant = "secondary" }: { size?: "sm" | "default"; variant?: "secondary" | "primary" }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size={size} variant={variant} onClick={() => setOpen(true)}>
        <Library className="size-4" aria-hidden="true" />
        From catalog
      </Button>
      <CatalogPickerSheet
        open={open}
        onOpenChange={setOpen}
        title="Add from catalog"
        description="Search, or pick the brand, line and color. You can edit everything afterwards."
        onPicked={({ productId, pick }) => {
          setOpen(false);
          router.push(pick.kind === "catalog" ? `/catalog/${productId}?saved=fromCatalog` : `/catalog/${productId}`);
        }}
        onManual={(prefill) => {
          setOpen(false);
          router.push(manualProductHref(prefill));
        }}
      />
    </>
  );
}
