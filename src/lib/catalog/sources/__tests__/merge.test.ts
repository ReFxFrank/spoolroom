import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { CatalogRecord } from "@/lib/catalog/types";
import { mergeCatalog, parseSource } from "../index";

const FIX = path.resolve(import.meta.dirname, "../__fixtures__");
const load = (name: string): unknown => JSON.parse(readFileSync(path.join(FIX, name), "utf8"));

const bambu = parseSource("bambustudio", load("bambustudio.sample.json")).records;
const ofd = parseSource("ofd", load("ofd.sample.json")).records;
const sdb = parseSource("spoolmandb", load("spoolmandb.sample.json")).records;
const V = (n: number) => `00000000-0000-4000-8000-0000000000v${n}`;

function rec(over: Partial<CatalogRecord> & Pick<CatalogRecord, "source" | "sourceRef" | "brandName" | "colorName">): CatalogRecord {
  return {
    line: null,
    material: "PLA",
    hexes: [],
    makerCode: null,
    bambuFilamentId: null,
    colorType: null,
    diameterMm: null,
    density: null,
    nozzleTempMinC: null,
    nozzleTempMaxC: null,
    bedTempMinC: null,
    bedTempMaxC: null,
    emptySpoolWeightG: null,
    sizes: [],
    defaultNetWeightG: null,
    sourceUrl: null,
    ...over,
  };
}

describe("mergeCatalog", () => {
  const { records, warnings } = mergeCatalog({ bambustudio: bambu, ofd, spoolmandb: sdb });
  const find = (source: string, ref: string) => records.find((r) => r.source === source && r.sourceRef === ref);

  it("joins OFD Bambu variants onto BambuStudio rows by 5-digit code; Bambu keeps name and hex", () => {
    const lagoon = find("bambustudio", "99001")!;
    expect(lagoon).toMatchObject({ colorName: "Test Lagoon", hexes: ["#1A2B3C"], line: "PLA Basic", bambuFilamentId: "GFA00" });
    expect(lagoon.sizes).toEqual([
      { gtin: "2001234567923", format: "spool", netWeightG: 1000, emptySpoolWeightG: 250, source: "ofd" },
      { gtin: "2001234567930", format: "refill", netWeightG: 1000, emptySpoolWeightG: null, source: "ofd" },
    ]);
    // Facts Bambu's table lacks come from OFD, with provenance.
    expect(lagoon).toMatchObject({ density: 1.26, nozzleTempMinC: 190, nozzleTempMaxC: 230, bedTempMinC: 35, bedTempMaxC: 45, diameterMm: 1.75, emptySpoolWeightG: 250 });
    expect(lagoon.fieldSources).toMatchObject({ density: "ofd", temps: "ofd", diameterMm: "ofd", emptySpoolWeightG: "ofd" });
    // The joined OFD variant is not also listed on its own.
    expect(find("ofd", V(4))).toBeUndefined();
  });

  it("keeps OFD Bambu variants that don't join, with a warning", () => {
    expect(find("ofd", V(5))).toMatchObject({ brandName: "Bambu Lab", makerCode: "99999" });
    expect(warnings.join("\n")).toMatch(/no matching BambuStudio code.*: 1/);
  });

  it("fills null density and empty spool weight from SpoolmanDB but never names or hexes", () => {
    const mist = find("bambustudio", "99003")!;
    expect(mist).toMatchObject({ colorName: "Test Clear Mist", hexes: ["#7EB4E180"], density: 1.27, emptySpoolWeightG: 245 });
    expect(mist.fieldSources).toEqual({ density: "spoolmandb", emptySpoolWeightG: "spoolmandb" });
    const moss = find("ofd", V(3))!;
    expect(moss).toMatchObject({ hexes: ["#445522"], density: 1.27, emptySpoolWeightG: 210 });
    expect(moss.fieldSources).toEqual({ emptySpoolWeightG: "spoolmandb" });
    // OFD's own value wins over SpoolmanDB's.
    expect(find("ofd", V(1))).toMatchObject({ density: 1.24, emptySpoolWeightG: 200, hexes: ["#C08040"] });
  });

  it("adds SpoolmanDB colors OFD lacks and drops the ones it has (brand matched case-insensitively)", () => {
    const sdbRefs = records.filter((r) => r.source === "spoolmandb").map((r) => r.sourceRef).sort();
    expect(sdbRefs).toEqual(["spoolonly-test-co|pla-plus|test-rainbow", "testbrand|pla|test-sky", "testbrand|pla|test-sky|d2.85"]);
    // "TESTBRAND Matte Test Ochre" and "Testbrand Test Moss" duplicate OFD colors.
    expect(records.some((r) => r.source === "spoolmandb" && r.colorName.includes("Ochre"))).toBe(false);
  });

  it("adds no Bambu Lab colors from SpoolmanDB", () => {
    expect(records.some((r) => r.source === "spoolmandb" && r.brandName === "Bambu Lab")).toBe(false);
    expect(warnings.join("\n")).toMatch(/SpoolmanDB Bambu Lab colors not in BambuStudio's table \(not added\): 1/);
  });

  it("gives every record a source and a unique (source, sourceRef)", () => {
    const ids = records.map((r) => `${r.source}|${r.sourceRef}`);
    expect(new Set(ids).size).toBe(ids.length);
    expect(records.every((r) => r.source && r.sourceRef)).toBe(true);
  });

  it("is deterministic and doesn't mutate its input", () => {
    const before = JSON.stringify({ bambu, ofd, sdb });
    const again = mergeCatalog({ bambustudio: bambu, ofd, spoolmandb: sdb });
    expect(JSON.stringify(again.records)).toBe(JSON.stringify(records));
    expect(JSON.stringify({ bambu, ofd, sdb })).toBe(before);
  });

  it("keeps bad check digits out of every size", () => {
    expect(records.flatMap((r) => r.sizes).some((s) => s.gtin === "2001234567894")).toBe(false);
  });

  it("nulls the format of a GTIN that a Bambu color lists as both spool and refill", () => {
    const base = rec({ source: "bambustudio", sourceRef: "99100", brandName: "Bambu Lab", colorName: "Test Twin", makerCode: "99100", line: "PLA Basic" });
    const ofdTwin = rec({
      source: "ofd",
      sourceRef: "twin",
      brandName: "Bambu Lab",
      colorName: "Twin",
      makerCode: "99100",
      sizes: [
        { gtin: "2001234567893", format: null, netWeightG: 1000, emptySpoolWeightG: null },
        { gtin: "2001234567893", format: "refill", netWeightG: 1000, emptySpoolWeightG: null },
      ],
    });
    const out = mergeCatalog({ bambustudio: [base], ofd: [ofdTwin] }).records;
    expect(out).toHaveLength(1);
    expect(out[0].sizes).toEqual([{ gtin: "2001234567893", format: null, netWeightG: 1000, emptySpoolWeightG: null, source: "ofd" }]);
    // An unmarked size vs a marked one is only unknown, not a spool/refill conflict.
    expect(out[0].sizes[0].formatConflict).toBeUndefined();
  });

  it("flags a GTIN that two joined OFD variants list as a spool and as a refill, and keeps the flag through the join", () => {
    const base = rec({ source: "bambustudio", sourceRef: "99100", brandName: "Bambu Lab", colorName: "Test Twin", makerCode: "99100", line: "PLA Basic" });
    const spool = rec({
      source: "ofd",
      sourceRef: "twin-spool",
      brandName: "Bambu Lab",
      colorName: "Twin",
      makerCode: "99100",
      sizes: [{ gtin: "2001234567893", format: "spool", netWeightG: 1000, emptySpoolWeightG: 250 }],
    });
    const refill = rec({
      source: "ofd",
      sourceRef: "twin-refill",
      brandName: "Bambu Lab",
      colorName: "Twin",
      makerCode: "99100",
      sizes: [{ gtin: "2001234567893", format: "refill", netWeightG: 1000, emptySpoolWeightG: null }],
    });
    const out = mergeCatalog({ bambustudio: [base], ofd: [spool, refill] }).records;
    expect(out[0].sizes).toEqual([
      { gtin: "2001234567893", format: null, formatConflict: true, netWeightG: 1000, emptySpoolWeightG: 250, source: "ofd" },
    ]);

    // A record that already carries the flag (OFD deduped it) keeps it when the join dedupes again.
    const flagged = rec({
      source: "ofd",
      sourceRef: "twin-flagged",
      brandName: "Bambu Lab",
      colorName: "Twin",
      makerCode: "99100",
      sizes: [{ gtin: "2001234567893", format: null, formatConflict: true, netWeightG: 1000, emptySpoolWeightG: null }],
    });
    const again = mergeCatalog({ bambustudio: [base], ofd: [flagged, rec({ ...flagged, sourceRef: "twin-unmarked", sizes: [{ gtin: "2001234567893", format: null, netWeightG: 1000, emptySpoolWeightG: null }] })] }).records;
    expect(again[0].sizes[0]).toMatchObject({ format: null, formatConflict: true });
  });

  it("matches brand aliases and adopts OFD's brand spelling for new SpoolmanDB colors", () => {
    const o = rec({ source: "ofd", sourceRef: "u1", brandName: "eSUN 3D", line: "PLA+", colorName: "Test Fern" });
    const dup = rec({ source: "spoolmandb", sourceRef: "esun|pla-plus|test-fern", brandName: "eSun", line: "PLA+", colorName: "Test Fern", density: 1.23 });
    const fresh = rec({ source: "spoolmandb", sourceRef: "esun|pla-plus|test-dune", brandName: "eSun", line: "PLA+", colorName: "Test Dune" });
    const out = mergeCatalog({ ofd: [o], spoolmandb: [dup, fresh] }).records;
    expect(out.map((r) => [r.source, r.brandName, r.colorName])).toEqual([
      ["ofd", "eSUN 3D", "Test Fern"],
      ["spoolmandb", "eSUN 3D", "Test Dune"],
    ]);
    expect(out[0].density).toBe(1.23);
  });

  it("does not join an OFD size of another diameter onto a 1.75 mm Bambu line", () => {
    const base = rec({ source: "bambustudio", sourceRef: "99200", brandName: "Bambu Lab", colorName: "Test Thin", makerCode: "99200" });
    const thick = rec({ source: "ofd", sourceRef: "t|d2.85", brandName: "Bambu Lab", colorName: "Thick", makerCode: "99200", diameterMm: 2.85 });
    const out = mergeCatalog({ bambustudio: [base], ofd: [thick] }).records;
    expect(out.map((r) => r.sourceRef)).toEqual(["99200", "t|d2.85"]);
  });

  it("works with any subset of sources", () => {
    expect(mergeCatalog({}).records).toEqual([]);
    expect(mergeCatalog({ ofd }).records.filter((r) => r.brandName === "Bambu Lab")).toHaveLength(2);
    expect(mergeCatalog({ spoolmandb: sdb }).records.some((r) => r.brandName === "Bambu Lab")).toBe(true);
  });
});
