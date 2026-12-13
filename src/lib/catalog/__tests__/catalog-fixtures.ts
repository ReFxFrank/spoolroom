// Shared catalog test data (not a test file). Brands and colors are fictional ("Testbrand",
// "E2E Filaments", "Test Teal"); "Bambu Lab" appears only where the Bambu-specific rules need the
// brand name, always with made-up colors, codes and barcodes.
import { gtinCheckDigit } from "@/lib/scan/gtin";
import type { CatalogRecord, CatalogSizeRecord } from "../types";

/** A valid GTIN-13 from 12 digits (appends the GS1 check digit). */
export function gtin13(first12: string): string {
  if (!/^\d{12}$/.test(first12)) throw new Error("need 12 digits");
  return `${first12}${gtinCheckDigit(first12)}`;
}

export function size(over: Partial<CatalogSizeRecord> = {}): CatalogSizeRecord {
  return { gtin: null, format: "spool", netWeightG: 1000, emptySpoolWeightG: null, ...over };
}

export function rec(
  over: Partial<CatalogRecord> & Pick<CatalogRecord, "source" | "sourceRef" | "brandName" | "colorName">,
): CatalogRecord {
  return {
    line: null,
    material: "PLA",
    hexes: [],
    makerCode: null,
    bambuFilamentId: null,
    colorType: null,
    diameterMm: 1.75,
    density: null,
    nozzleTempMinC: null,
    nozzleTempMaxC: null,
    bedTempMinC: null,
    bedTempMaxC: null,
    emptySpoolWeightG: null,
    sizes: [],
    defaultNetWeightG: 1000,
    sourceUrl: null,
    ...over,
  };
}

/** Fictional Bambu-shaped rows (made-up colors and codes under the real brand name). */
export const BAMBU_TEST_TEAL = rec({
  source: "bambustudio",
  sourceRef: "99101",
  brandName: "Bambu Lab",
  line: "PLA Basic",
  material: "PLA",
  colorName: "Test Teal",
  hexes: ["#12A4B6"],
  makerCode: "99101",
  bambuFilamentId: "GFA00",
  colorType: "solid",
  emptySpoolWeightG: 250,
  sizes: [
    size({ gtin: gtin13("697533703901"), format: "spool", source: "ofd" }),
    size({ gtin: gtin13("697533703902"), format: "refill", source: "ofd" }),
  ],
  sourceUrl: "https://example.test/bambu/99101",
});

export const BAMBU_TEST_GLASS = rec({
  source: "bambustudio",
  sourceRef: "99102",
  brandName: "Bambu Lab",
  line: "PETG Translucent",
  material: "PETG",
  colorName: "Test Glass",
  hexes: ["#a1b2c3", "#d4e5f6"],
  makerCode: "99102",
  bambuFilamentId: "GFG01",
  colorType: "gradient",
  sizes: [size({ gtin: gtin13("697533703903"), format: null, source: "ofd" })],
});

/**
 * One GTIN listed on both the spool and the refill size of a color (the genuine conflict OFD has
 * for 17 real Bambu GTINs): the store flags it formatConflict, so it is never pinned. Not in
 * ALL_TEST_RECORDS; load it explicitly.
 */
export const BAMBU_TEST_TWIN = rec({
  source: "bambustudio",
  sourceRef: "99103",
  brandName: "Bambu Lab",
  line: "PLA Basic",
  material: "PLA",
  colorName: "Test Twin",
  hexes: ["#5B4E9D"],
  makerCode: "99103",
  bambuFilamentId: "GFA00",
  colorType: "solid",
  emptySpoolWeightG: 250,
  sizes: [
    size({ gtin: gtin13("697533703904"), format: "spool", source: "ofd" }),
    size({ gtin: gtin13("697533703904"), format: "refill", source: "ofd" }),
  ],
});

export const TESTBRAND_LIME = rec({
  source: "ofd",
  sourceRef: "0b7e3c1a-0000-4000-8000-000000000001",
  brandName: "Testbrand",
  line: "Testline PLA",
  material: "PLA",
  colorName: "Lime Testcolor",
  hexes: ["#7FD13B"],
  makerCode: "12345",
  density: 1.24,
  nozzleTempMinC: 190,
  nozzleTempMaxC: 220,
  bedTempMinC: 50,
  bedTempMaxC: 60,
  emptySpoolWeightG: 140,
  sizes: [size({ gtin: gtin13("400000000001"), format: "spool", netWeightG: 750, emptySpoolWeightG: 140 })],
  defaultNetWeightG: 750,
  sourceUrl: "https://example.test/ofd/lime",
});

export const E2E_LIME_REBADGE = rec({
  source: "ofd",
  sourceRef: "0b7e3c1a-0000-4000-8000-000000000002",
  brandName: "E2E Filaments",
  line: "Rebadge PLA",
  material: "PLA",
  colorName: "Lime Testcolor",
  hexes: ["#7FD13B"],
  // Same GTIN as TESTBRAND_LIME: rebadged product, both kept.
  sizes: [size({ gtin: gtin13("400000000001"), format: "spool", netWeightG: 750 })],
  defaultNetWeightG: 750,
});

export const SPOOLMAN_PURPLE = rec({
  source: "spoolmandb",
  sourceRef: "e2efilaments_petg_testpurple",
  brandName: "E2E Filaments",
  line: null,
  material: "PETG",
  colorName: "Test Purple",
  hexes: ["#6A3D9A"],
  emptySpoolWeightG: 180,
  density: 1.27,
});

export const ALL_TEST_RECORDS: CatalogRecord[] = [BAMBU_TEST_TEAL, BAMBU_TEST_GLASS, TESTBRAND_LIME, E2E_LIME_REBADGE, SPOOLMAN_PURPLE];

export const ALL_VERSIONS = {
  bambustudio: { version: "test-1", etag: '"b1"', lastModified: null },
  ofd: { version: "test-1", etag: '"o1"', lastModified: null },
  spoolmandb: { version: "test-1", etag: '"s1"', lastModified: null },
};
