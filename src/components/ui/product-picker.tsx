/** Re-export: the canonical file is src/components/forms/product-picker.tsx (kept so either import path works). */
export { ProductPicker, ProductRow } from "@/components/forms/product-picker";
/**
 * Catalog-aware drop-in for ProductPicker (same items / name / value / onSelect): the owner's products
 * first, then matching catalog colors as the owner types, plus "Find in catalog" (the cascade picker).
 * Choosing a catalog color asks Spool or Refill, adds it as a product and selects it.
 */
export { ProductCatalogPicker } from "@/components/catalog-picker/product-catalog-picker";
// Pure helper, safe in Server Components (never import it from the "use client" picker file).
export { pickerSwatchHex } from "@/lib/inventory/product-search";
