import path from "node:path";
import { describe, expect, it } from "vitest";
import { CATALOG_SOURCES, BAMBU_GTIN_PREFIXES, type CatalogRecord } from "@/lib/catalog/types";
import { isValidGtin } from "@/lib/scan/gtin";
import { fetchSource, mergeCatalog } from "../index";
import { E2E_CATALOG } from "../../../../../e2e/fixtures/catalog/codes";

// Keeps e2e/fixtures/catalog/* and codes.ts in step: what the e2e specs expect is what the
// importers produce from those files.

const DIR = path.resolve(import.meta.dirname, "../../../../../e2e/fixtures/catalog");

async function loadAll(): Promise<CatalogRecord[]> {
  const bySource: Partial<Record<(typeof CATALOG_SOURCES)[number], CatalogRecord[]>> = {};
  for (const s of CATALOG_SOURCES) {
    const res = await fetchSource(s, null, { fixtureDir: DIR });
    expect(res.warnings).toEqual([]);
    bySource[s] = res.records;
  }
  const merged = mergeCatalog(bySource);
  expect(merged.warnings).toEqual([]);
  return merged.records;
}

describe("e2e catalog fixtures", () => {
  it("parse and merge into the catalog codes.ts describes", async () => {
    const records = await loadAll();
    const withGtin = (g: string) =>
      records.flatMap((r) => r.sizes.filter((s) => s.gtin === g).map((s) => ({ r, s })));

    for (const g of (Object.values(E2E_CATALOG) as unknown[]).filter((v): v is string => typeof v === "string" && /^\d{13}$/.test(v))) {
      expect(isValidGtin(g)).toBe(true);
    }

    const brand = records.filter((r) => r.brandName === E2E_CATALOG.brand && r.source === "ofd");
    expect(new Set(brand.map((r) => r.line))).toEqual(new Set(Object.values(E2E_CATALOG.lines)));
    expect(brand).toHaveLength(7);

    expect(withGtin(E2E_CATALOG.gtinKnownSpool)).toEqual([
      expect.objectContaining({ r: expect.objectContaining({ colorName: "E2E Test Coral", hexes: ["#F28482"] }), s: expect.objectContaining({ format: "spool", netWeightG: 1000 }) }),
    ]);
    expect(withGtin(E2E_CATALOG.gtinKnownRefill)[0].s.format).toBe("refill");
    expect(withGtin(E2E_CATALOG.gtinNullFormat)[0].s.format).toBeNull();
    expect(withGtin(E2E_CATALOG.gtinNullFormat)[0].s.formatConflict).toBeUndefined();
    expect(withGtin(E2E_CATALOG.gtinFormatConflict)).toEqual([
      expect.objectContaining({ r: expect.objectContaining({ colorName: "E2E Test Plum", line: E2E_CATALOG.lines.silk }), s: expect.objectContaining({ format: null, formatConflict: true }) }),
    ]);
    expect(withGtin(E2E_CATALOG.gtinTwoVariants).map((x) => x.r.brandName).sort()).toEqual(["E2E Filaments", "E2E Rebadge Co"]);
    expect(withGtin(E2E_CATALOG.gtinPetgSpool)[0].r).toMatchObject({ line: "E2E Tough PETG", material: "PETG", emptySpoolWeightG: 210 });

    const joined = withGtin(E2E_CATALOG.gtinBambuJoined);
    expect(joined).toHaveLength(1);
    expect(joined[0].r).toMatchObject({ source: "bambustudio", sourceRef: "99001", colorName: "E2E Test Lagoon", line: "PLA Basic", brandName: "Bambu Lab" });
    expect(joined[0].s).toMatchObject({ format: "spool", source: "ofd" });

    expect(withGtin(E2E_CATALOG.gtinBambuPrefixUnknown)).toEqual([]);
    expect(BAMBU_GTIN_PREFIXES.some((p) => E2E_CATALOG.gtinBambuPrefixUnknown.startsWith(p))).toBe(true);
    expect(withGtin(E2E_CATALOG.gtinUnknown)).toEqual([]);

    for (const b of E2E_CATALOG.bambu) {
      expect(records.find((r) => r.source === "bambustudio" && r.makerCode === b.code)).toMatchObject({ colorName: b.name, line: "PLA Basic" });
      expect(records.find((r) => r.makerCode === b.code)!.hexes[0]).toBe(b.hex);
    }
    for (const s of E2E_CATALOG.spoolmanOnly) {
      expect(records.find((r) => r.source === "spoolmandb" && r.colorName === s.name)).toMatchObject({ brandName: s.brand, material: s.material, hexes: [s.hex] });
    }
    // SpoolmanDB's copy of an OFD color is dropped; its empty spool weight doesn't override OFD's.
    expect(records.filter((r) => r.colorName.includes("Coral"))).toHaveLength(1);
    expect(records.find((r) => r.colorName === "E2E Test Coral")!.emptySpoolWeightG).toBe(190);
  });

  it("re-importing gives the same refs (idempotent input for the importer)", async () => {
    const a = (await loadAll()).map((r) => `${r.source}|${r.sourceRef}`);
    const b = (await loadAll()).map((r) => `${r.source}|${r.sourceRef}`);
    expect(b).toEqual(a);
    expect(new Set(a).size).toBe(a.length);
  });
});
