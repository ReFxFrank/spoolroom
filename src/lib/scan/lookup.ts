// Shared lookups for the scan services: barcode rows by any spelling of a code, product labels
// and picker rows.
import "server-only";
import { desc, eq, inArray } from "drizzle-orm";
import {
  barcodes,
  brands,
  products,
  type Barcode,
  type BarcodeSource,
  type Brand,
  type Product,
} from "@/db/schema/inventory";
import type { DbLike } from "@/lib/inventory/db";
import { buildProductSearchText, productLabel, type ProductPickerItem } from "@/lib/inventory/product-search";
import { equivalentCodes, type NormalizedRetailCode } from "./gtin";

/** User-made mappings beat seeded ones; a verified seed beats an unverified one. */
const SOURCE_RANK: Record<BarcodeSource, number> = { manual: 0, learned: 0, seeded: 1, "seeded-unverified": 2 };

/**
 * Every barcodes row for a code, in any symbology and any equivalent spelling (a UPC-A stored as
 * 12 digits by an older row, an EAN-8 padded to 13), best first: user-made before seeded before
 * seeded-unverified, then the canonical spelling, then the newest row.
 */
export function findBarcodeRows(db: DbLike, n: NormalizedRetailCode): Barcode[] {
  const codes = equivalentCodes(n);
  const rows = db.select().from(barcodes).where(inArray(barcodes.code, codes)).orderBy(desc(barcodes.id)).all();
  return rows.sort(
    (a, b) =>
      SOURCE_RANK[a.source] - SOURCE_RANK[b.source] ||
      Number(b.code === n.code) - Number(a.code === n.code) ||
      b.id - a.id,
  );
}

export function productWithBrand(db: DbLike, productId: number): { product: Product; brand: Brand } | null {
  const row = db
    .select({ product: products, brand: brands })
    .from(products)
    .innerJoin(brands, eq(products.brandId, brands.id))
    .where(eq(products.id, productId))
    .get();
  return row ?? null;
}

export function labelOf(product: Product, brandName: string): string {
  return productLabel({ brandName, line: product.line, material: product.material, colorName: product.colorName });
}

/** Same shape productPickerItems (src/lib/inventory/products.ts) sends to the product picker. */
export function toPickerItem(p: Product, brandName: string): ProductPickerItem {
  return {
    id: p.id,
    label: labelOf(p, brandName),
    brandName,
    line: p.line,
    material: p.material,
    colorName: p.colorName,
    storeHex: p.storeHex,
    colorHexes: p.colorHexes,
    bambuColorCode: p.bambuColorCode,
    netWeightG: p.netWeightG,
    searchText: buildProductSearchText({
      brandName,
      line: p.line,
      material: p.material,
      modifiers: p.modifiers,
      colorName: p.colorName,
      bambuColorCode: p.bambuColorCode,
      bambuFilamentId: p.bambuFilamentId,
      storeHex: p.storeHex,
      netWeightG: p.netWeightG,
      format: p.format,
    }),
  };
}
