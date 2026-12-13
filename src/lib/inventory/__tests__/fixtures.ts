// Shared test data builders (not a test file).
import type { Db } from "@/db/client";
import { createBrand } from "../brands";
import { createProduct } from "../products";

export function bambuBrand(db: Db) {
  return createBrand(db, { name: "Bambu Lab", barcodePrefixes: ["6975337"], defaultEmptySpoolWeightG: 250 });
}

export function bambuJadeWhite(db: Db, brandId = bambuBrand(db).id) {
  return createProduct(db, {
    brandId,
    line: "PLA Basic",
    material: "PLA",
    colorName: "Jade White",
    storeHex: "#FFFFFF",
    bambuColorCode: "10100",
    bambuFilamentId: "GFA00",
    netWeightG: 1000,
    emptySpoolWeightG: 250,
    defaultPriceCents: 1999,
  });
}

/** The brief's quick custom product: brand, material, color name, net weight. Nothing Bambu. */
export function polymakerTeal(db: Db, opts: { brandEmptyWeight?: number | null } = {}) {
  const brand = createBrand(db, {
    name: "Polymaker",
    defaultEmptySpoolWeightG: opts.brandEmptyWeight === undefined ? 140 : opts.brandEmptyWeight,
  });
  const product = createProduct(db, { brandId: brand.id, material: "PLA", colorName: "Teal", netWeightG: 1000 });
  return { brand, product };
}
