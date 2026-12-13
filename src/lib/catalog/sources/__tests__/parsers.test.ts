import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseSource } from "../index";
import { bambuMaterialFromLine } from "../bambustudio";
import { ofdSizeFormat } from "../ofd";
import { spoolmanColorKey } from "../spoolmandb";
import { dedupeSizes, normalizeHex, pickDefaultNetWeight } from "../normalize";

const FIX = path.resolve(import.meta.dirname, "../__fixtures__");
const load = (name: string): unknown => JSON.parse(readFileSync(path.join(FIX, name), "utf8"));

describe("normalizeHex", () => {
  it("uppercases, adds #, drops an FF alpha and keeps any other alpha", () => {
    expect(normalizeHex("#1a2b3cFF")).toBe("#1A2B3C");
    expect(normalizeHex("c08040")).toBe("#C08040");
    expect(normalizeHex("#7EB4E180")).toBe("#7EB4E180");
    expect(normalizeHex("#00000000")).toBe("#00000000");
  });
  it("rejects anything it can't read", () => {
    for (const bad of ["#FFF", "red", "", "#GGGGGG", null, 0xffffff, "#1234567"]) expect(normalizeHex(bad)).toBeNull();
  });
});

describe("BambuStudio parser", () => {
  const { records, warnings } = parseSource("bambustudio", load("bambustudio.sample.json"));
  const byCode = new Map(records.map((r) => [r.sourceRef, r]));

  it("makes one record per valid 5-digit code and skips bad rows with warnings", () => {
    expect([...byCode.keys()]).toEqual(["99001", "99002", "99003", "99004", "99005", "99006"]);
    expect(warnings.join("\n")).toMatch(/5-digit color code: 1/);
    expect(warnings.join("\n")).toMatch(/duplicate color codes: 1/);
    expect(warnings.join("\n")).toMatch(/English color name: 1/);
    expect(warnings.join("\n")).toMatch(/unreadable hex values: 1/);
  });

  it("maps the facts: brand, line, material, English name, code, filament id, store hex", () => {
    expect(byCode.get("99001")).toMatchObject({
      source: "bambustudio",
      brandName: "Bambu Lab",
      line: "PLA Basic",
      material: "PLA",
      colorName: "Test Lagoon",
      hexes: ["#1A2B3C"],
      makerCode: "99001",
      bambuFilamentId: "GFA00",
      colorType: "solid",
      defaultNetWeightG: 1000,
      diameterMm: null,
    });
    expect(byCode.get("99001")!.sourceUrl).toContain("raw.githubusercontent.com/bambulab/BambuStudio");
  });

  it("keeps gradient stops and non-FF alpha, maps color types", () => {
    expect(byCode.get("99002")).toMatchObject({ hexes: ["#FF0000", "#0000FF"], colorType: "gradient" });
    expect(byCode.get("99003")).toMatchObject({ hexes: ["#7EB4E180"], material: "PETG" });
    expect(byCode.get("99005")).toMatchObject({ hexes: ["#112233"], colorType: "multi", diameterMm: 2.85, material: "TPU" });
  });

  it("leaves the net weight of support lines unset and folds nylon lines into PA", () => {
    expect(byCode.get("99004")).toMatchObject({ material: "Support", defaultNetWeightG: null });
    expect(byCode.get("99006")!.material).toBe("PA");
  });

  it("never takes the AMS hex or the line from the code", () => {
    for (const r of records) expect(r).not.toHaveProperty("amsHex");
    expect(bambuMaterialFromLine("PETG-CF")).toBe("PETG");
    expect(bambuMaterialFromLine("PET-CF")).toBe("PET");
    expect(bambuMaterialFromLine("Support for PA/PET")).toBe("Support");
    expect(bambuMaterialFromLine("PC FR")).toBe("PC");
  });

  it("throws on a wrong top-level shape instead of returning nothing", () => {
    expect(() => parseSource("bambustudio", [])).toThrow(/data array/);
    expect(() => parseSource("bambustudio", { data: [{ nope: 1 }] })).toThrow(/no usable rows/);
  });
});

describe("Open Filament Database parser", () => {
  const { records, warnings } = parseSource("ofd", load("ofd.sample.json"));
  const byRef = new Map(records.map((r) => [r.sourceRef, r]));
  const V = (n: number) => `00000000-0000-4000-8000-0000000000v${n}`;

  it("keys records on the variant uuid and lists moved_from as former refs", () => {
    const ochre = byRef.get(V(1))!;
    expect(ochre).toMatchObject({
      source: "ofd",
      brandName: "Testbrand",
      line: "Matte PLA",
      material: "PLA",
      colorName: "Test Ochre",
      hexes: ["#C08040"],
      makerCode: "TB-001",
      diameterMm: 1.75,
      density: 1.24,
      nozzleTempMinC: 190,
      nozzleTempMaxC: 220,
      bedTempMinC: 50,
      bedTempMaxC: 60,
      emptySpoolWeightG: 200,
      defaultNetWeightG: 1000,
      formerRefs: ["00000000-0000-4000-8000-00000000old1"],
    });
    expect(ochre.sourceUrl).toBe(
      "https://api.openfilamentdatabase.org/api/v1/brands/testbrand/materials/PLA/filaments/matte_pla/variants/test_ochre.json",
    );
    expect(ochre.sizes).toEqual([
      { gtin: "2001234567893", format: "spool", netWeightG: 1000, emptySpoolWeightG: 200 },
      { gtin: null, format: "spool", netWeightG: 250, emptySpoolWeightG: 90 },
    ]);
  });

  it("splits other diameters into their own record", () => {
    const thick = byRef.get(`${V(1)}|d2.85`)!;
    expect(thick).toMatchObject({ diameterMm: 2.85, makerCode: "TB-001-285", formerRefs: ["00000000-0000-4000-8000-00000000old1|d2.85"] });
    expect(thick.sizes.map((s) => s.gtin)).toEqual(["2001234567909"]);
  });

  it("normalizes GTINs (legacy ean, 12-digit UPC), drops bad check digits, nulls and flags a spool/refill clash", () => {
    const slate = byRef.get(V(2))!;
    expect(slate.hexes).toEqual(["#111111", "#EEEEEE"]);
    expect(slate.colorType).toBe("gradient");
    expect(slate.makerCode).toBeNull(); // sizes disagree
    expect(slate.sizes).toEqual([
      // Listed as a spool AND as a refill: a genuine conflict (never pinned, asked on every scan).
      { gtin: "2001234567916", format: null, formatConflict: true, netWeightG: 1000, emptySpoolWeightG: null },
      // The source doesn't say: unknown only, no conflict flag (the owner's first choice is saved).
      { gtin: "0200123456795", format: null, netWeightG: 500, emptySpoolWeightG: null },
      { gtin: null, format: null, netWeightG: 750, emptySpoolWeightG: null },
    ]);
    expect(warnings.join("\n")).toMatch(/bad check digit or length: 1 \(e\.g\. 2001234567894/);
  });

  it("strips only a duplicated leading material word from the line", () => {
    expect(byRef.get(V(3))).toMatchObject({ line: "PETG Pro", material: "PETG", sizes: [], defaultNetWeightG: null, diameterMm: null });
  });

  it("keeps Bambu rows with the slicer filament id, and keeps both variants of a shared GTIN", () => {
    expect(byRef.get(V(4))).toMatchObject({ brandName: "Bambu Lab", makerCode: "99001", bambuFilamentId: "GFA00" });
    const shared = records.filter((r) => r.sizes.some((s) => s.gtin === "2001234567893"));
    expect(shared.map((r) => r.brandName).sort()).toEqual(["Testbrand", "Testbrand Rebadge"]);
    expect(byRef.get(V(6))!.bambuFilamentId).toBeNull();
  });

  it("skips orphan variants with a warning", () => {
    expect(byRef.has(V(7))).toBe(false);
    expect(warnings.join("\n")).toMatch(/filament or brand is missing: 1/);
  });

  it("reads the size format only when it is clear", () => {
    expect(ofdSizeFormat("refill", true)).toBe("refill");
    expect(ofdSizeFormat("refill", undefined)).toBe("refill");
    expect(ofdSizeFormat("cardboard", undefined)).toBe("spool");
    expect(ofdSizeFormat(undefined, false)).toBe("spool");
    expect(ofdSizeFormat(undefined, undefined)).toBeNull();
    expect(ofdSizeFormat("refill", false)).toBeNull();
  });

  it("throws on a wrong top-level shape", () => {
    expect(() => parseSource("ofd", { brands: [] })).toThrow(/expected brands/);
  });
});

describe("SpoolmanDB parser", () => {
  const { records, warnings } = parseSource("spoolmandb", load("spoolmandb.sample.json"));
  const byRef = new Map(records.map((r) => [r.sourceRef, r]));

  it("collapses SKU rows into one record per color and diameter, keyed on stable names", () => {
    const sky = byRef.get("testbrand|pla|test-sky")!;
    expect(sky).toMatchObject({
      source: "spoolmandb",
      brandName: "Testbrand",
      line: null,
      material: "PLA",
      colorName: "Test Sky",
      hexes: ["#87CEEB"],
      makerCode: null,
      diameterMm: 1.75,
      density: 1.24,
      nozzleTempMinC: 200,
      nozzleTempMaxC: 220,
      bedTempMinC: 60,
      bedTempMaxC: 60,
      emptySpoolWeightG: 180,
      defaultNetWeightG: 1000,
    });
    expect(sky.sizes).toEqual([
      { gtin: null, format: "spool", netWeightG: 1000, emptySpoolWeightG: 180 },
      { gtin: null, format: "spool", netWeightG: 250, emptySpoolWeightG: 60 },
    ]);
    expect(byRef.get("testbrand|pla|test-sky|d2.85")!.diameterMm).toBe(2.85);
    expect(spoolmanColorKey("PolyLite™ Co", "PLA", "Crème Brûlée", 1.75)).toBe("polylite-co|pla|creme-brulee");
  });

  it("uses the material code as the line when it is more than the family, and marks multi-color", () => {
    expect(byRef.get("spoolonly-test-co|pla-plus|test-rainbow")).toMatchObject({
      line: "PLA+",
      material: "PLA",
      hexes: ["#FF0000", "#00FF00", "#0000FF"],
      colorType: "gradient",
      sizes: [{ gtin: null, format: "spool", netWeightG: 1000, emptySpoolWeightG: 150 }],
    });
  });

  it("skips rows without a manufacturer, name or material", () => {
    expect(warnings.join("\n")).toMatch(/without a manufacturer, name or material: 1/);
    expect(records.every((r) => r.sizes.every((s) => s.gtin === null))).toBe(true);
  });
});

describe("size helpers", () => {
  it("dedupes repeated GTINs and keeps a format only when every listing agrees", () => {
    expect(
      dedupeSizes([
        { gtin: "2001234567893", format: "spool", netWeightG: 1000, emptySpoolWeightG: null },
        { gtin: "2001234567893", format: "spool", netWeightG: null, emptySpoolWeightG: 250 },
        { gtin: "2001234567909", format: null, netWeightG: 1000, emptySpoolWeightG: null },
        { gtin: "2001234567909", format: "refill", netWeightG: 1000, emptySpoolWeightG: null },
        { gtin: null, format: "spool", netWeightG: 1000, emptySpoolWeightG: 250 },
      ]),
    ).toEqual([
      { gtin: "2001234567893", format: "spool", netWeightG: 1000, emptySpoolWeightG: 250 },
      { gtin: "2001234567909", format: null, netWeightG: 1000, emptySpoolWeightG: null },
    ]);
  });

  it("assumes 1 kg when sold that way, else the most common weight", () => {
    const s = (w: number) => ({ gtin: null, format: null, netWeightG: w, emptySpoolWeightG: null });
    expect(pickDefaultNetWeight([s(250), s(1000)])).toBe(1000);
    expect(pickDefaultNetWeight([s(250), s(500), s(500)])).toBe(500);
    expect(pickDefaultNetWeight([])).toBeNull();
  });
});
