import { describe, expect, it } from "vitest";
import type { CatalogBrandOption, CatalogPick } from "@/lib/catalog/types";
import { buildProductSearchText, type ProductPickerItem } from "@/lib/inventory/product-search";
import {
  availabilityNote,
  pickHexes,
  BRAND_PAGE_SIZE,
  breadcrumbs,
  brandCountText,
  brandMatches,
  catalogHasData,
  catalogSelection,
  defaultWeightText,
  diameterTag,
  filterBrands,
  filterPicks,
  filterTypeahead,
  initPickerState,
  initSearchState,
  lineLabel,
  manualPrefill,
  manualProductHref,
  mergeProductItems,
  pageOf,
  parseNetWeight,
  pickerItemFromCatalog,
  pickerReducer,
  productSelection,
  rgbHex,
  searchDelay,
  searchReducer,
  searchStatus,
  splitBrands,
  stepKey,
  typeaheadEntries,
  weightError,
  type CatalogColorPick,
  type PickerState,
  type ProductColorPick,
} from "./catalog-picker-logic";

// Fictional test data only ("Testbrand", "E2E Filaments", codes 99xxx).
function cat(over: Partial<CatalogColorPick> = {}): CatalogColorPick {
  return {
    kind: "catalog",
    catalogItemId: 1,
    source: "ofd",
    brandName: "Testbrand",
    line: "Silk Test",
    material: "PLA",
    colorName: "Test Teal",
    hex: "#12A4B5",
    makerCode: "99001",
    defaultNetWeightG: 1000,
    ...over,
  };
}

function prod(over: Partial<ProductColorPick> = {}): ProductColorPick {
  return {
    kind: "product",
    productId: 7,
    brandName: "Testbrand",
    line: "Silk Test",
    material: "PLA",
    colorName: "Test Coral",
    hex: "#FF7F50",
    makerCode: null,
    format: "spool",
    netWeightG: 1000,
    ...over,
  };
}

function item(over: Partial<ProductPickerItem> & { id: number }): ProductPickerItem {
  const base = {
    label: "Testbrand Silk Test Test Coral",
    brandName: "Testbrand",
    line: "Silk Test",
    material: "PLA",
    colorName: "Test Coral",
    storeHex: "#FF7F50",
    colorHexes: [],
    bambuColorCode: null,
    netWeightG: 1000,
    ...over,
  };
  return { ...base, searchText: over.searchText ?? buildProductSearchText(base) };
}

const brand = (name: string, over: Partial<CatalogBrandOption> = {}): CatalogBrandOption => ({
  name,
  brandId: null,
  catalogCount: 10,
  productCount: 0,
  ...over,
});

describe("step reducer", () => {
  it("starts on brands, or on the lines of an initial brand", () => {
    expect(initPickerState()).toEqual({ browse: { step: "brand" }, confirm: null });
    expect(initPickerState("  E2E Filaments ")).toEqual({ browse: { step: "line", brandName: "E2E Filaments" }, confirm: null });
    expect(initPickerState("   ").browse.step).toBe("brand");
  });

  it("walks brand -> line -> color and back", () => {
    let s: PickerState = initPickerState();
    s = pickerReducer(s, { type: "brand", brandName: "Testbrand" });
    expect(s.browse).toEqual({ step: "line", brandName: "Testbrand" });
    s = pickerReducer(s, { type: "line", line: null, material: "PETG" });
    expect(s.browse).toEqual({ step: "color", brandName: "Testbrand", line: null, material: "PETG" });
    s = pickerReducer(s, { type: "back" });
    expect(s.browse).toEqual({ step: "line", brandName: "Testbrand" });
    s = pickerReducer(s, { type: "back" });
    expect(s.browse).toEqual({ step: "brand" });
    expect(pickerReducer(s, { type: "back" })).toBe(s);
  });

  it("ignores a line before a brand is chosen", () => {
    const s = initPickerState();
    expect(pickerReducer(s, { type: "line", line: "X", material: "PLA" })).toBe(s);
  });

  it("confirms a catalog color as a spool of its default weight, then edits and backs out", () => {
    let s = pickerReducer(initPickerState("Testbrand"), { type: "line", line: "Silk Test", material: "PLA" });
    s = pickerReducer(s, { type: "confirm", pick: cat({ defaultNetWeightG: 750 }) });
    expect(s.confirm).toMatchObject({ format: "spool", weight: "750" });
    s = pickerReducer(s, { type: "format", format: "refill" });
    s = pickerReducer(s, { type: "weight", weight: "500" });
    expect(s.confirm).toMatchObject({ format: "refill", weight: "500" });
    const back = pickerReducer(s, { type: "back" });
    expect(back.confirm).toBeNull();
    expect(back.browse.step).toBe("color");
  });

  it("jumps with breadcrumbs and resets", () => {
    const color = pickerReducer(initPickerState("Testbrand"), { type: "line", line: "Silk Test", material: "PLA" });
    expect(pickerReducer(color, { type: "crumb", level: "line" }).browse).toEqual({ step: "line", brandName: "Testbrand" });
    expect(pickerReducer(color, { type: "crumb", level: "brand" }).browse).toEqual({ step: "brand" });
    expect(pickerReducer(color, { type: "reset", brandName: null })).toEqual(initPickerState());
  });

  it("keys steps so focus can follow them", () => {
    const a = initPickerState();
    const b = pickerReducer(a, { type: "brand", brandName: "Testbrand" });
    const c = pickerReducer(b, { type: "confirm", pick: cat({ catalogItemId: 9 }) });
    expect(new Set([stepKey(a), stepKey(b), stepKey(c)]).size).toBe(3);
    expect(stepKey(c)).toBe("confirm:9");
  });

  it("builds breadcrumbs and the manual prefill from the current step", () => {
    expect(breadcrumbs({ step: "brand" })).toEqual([{ level: "brand", label: "Brands", clickable: false }]);
    expect(breadcrumbs({ step: "color", brandName: "Testbrand", line: "Silk Test", material: "PLA" })).toEqual([
      { level: "brand", label: "Brands", clickable: true },
      { level: "line", label: "Testbrand", clickable: true },
      { level: "color", label: "Silk Test · PLA", clickable: false },
    ]);
    expect(manualPrefill({ step: "line", brandName: "Testbrand" })).toEqual({ brandName: "Testbrand", line: null, material: null });
    expect(manualPrefill({ step: "color", brandName: "Testbrand", line: null, material: "PETG" })).toEqual({
      brandName: "Testbrand",
      line: null,
      material: "PETG",
    });
  });
});

describe("selection", () => {
  it("hands back products by id and catalog colors with format and weight", () => {
    expect(productSelection(prod({ productId: 3 }))).toEqual({ kind: "product", productId: 3 });
    expect(catalogSelection(cat({ catalogItemId: 4, defaultNetWeightG: null }))).toEqual({
      kind: "catalog",
      catalogItemId: 4,
      format: "spool",
      netWeightG: null,
    });
    expect(catalogSelection(cat({ catalogItemId: 4 }), { format: "refill", weight: "1,000 g" })).toEqual({
      kind: "catalog",
      catalogItemId: 4,
      format: "refill",
      netWeightG: 1000,
    });
  });

  it("defaults the weight to 1000 g and validates typed weights", () => {
    expect(defaultWeightText({ defaultNetWeightG: null })).toBe("1000");
    expect(defaultWeightText({ defaultNetWeightG: 0 })).toBe("1000");
    expect(defaultWeightText({ defaultNetWeightG: 500 })).toBe("500");
    expect(parseNetWeight("750")).toBe(750);
    expect(parseNetWeight("0")).toBeNull();
    expect(parseNetWeight("200000")).toBeNull();
    expect(parseNetWeight("abc")).toBeNull();
    expect(weightError("")).toMatch(/net weight/);
    expect(weightError("-5")).toMatch(/between/);
    expect(weightError("1000")).toBeNull();
  });
});

describe("labels", () => {
  it("shows the line, adding the material only when the line doesn't say it", () => {
    expect(lineLabel("Silk Test PLA", "PLA")).toBe("Silk Test PLA");
    expect(lineLabel("Silk Test", "PLA")).toBe("Silk Test · PLA");
    expect(lineLabel(null, "PETG")).toBe("PETG");
    expect(lineLabel("  ", "PETG")).toBe("PETG");
    expect(lineLabel("PLA+", "PLA")).toBe("PLA+");
  });

  it("tags non-1.75 mm diameters only", () => {
    expect(diameterTag(cat({ diameterMm: 2.85 }))).toBe("2.85 mm");
    expect(diameterTag(cat({ diameterMm: 1.75 }))).toBeNull();
    expect(diameterTag(cat())).toBeNull();
    expect(diameterTag(prod())).toBeNull();
  });

  it("describes counts", () => {
    expect(brandCountText({ catalogCount: 1234, productCount: 3 })).toBe("3 yours · 1,234 in catalog");
    expect(brandCountText({ catalogCount: 0, productCount: 0 })).toBe("No colors yet");
  });
});

describe("filtering and paging", () => {
  const brands = [brand("Testbrand"), brand("E2E Filaments"), brand("Other Test Co"), brand("Bestbrand")];

  it("filters brands ignoring spaces and case, name starts first", () => {
    expect(filterBrands(brands, "").map((b) => b.name)).toEqual(brands.map((b) => b.name));
    expect(filterBrands(brands, "e2e fil").map((b) => b.name)).toEqual(["E2E Filaments"]);
    expect(filterBrands(brands, "test").map((b) => b.name)).toEqual(["Testbrand", "Other Test Co"]);
    expect(brandMatches(brands, "t")).toEqual([]);
    expect(brandMatches(brands, "brand").map((b) => b.name)).toEqual(["Testbrand", "Bestbrand"]);
  });

  it("puts Robin's brands first and notices an empty catalog", () => {
    const list = [brand("Testbrand", { brandId: 1, productCount: 4, catalogCount: 0 }), brand("E2E Filaments", { catalogCount: 0 })];
    expect(splitBrands(list).mine.map((b) => b.name)).toEqual(["Testbrand"]);
    expect(splitBrands(list).others.map((b) => b.name)).toEqual(["E2E Filaments"]);
    expect(catalogHasData(list)).toBe(false);
    expect(catalogHasData([brand("X", { catalogCount: 1 })])).toBe(true);
  });

  it("filters colors by name, code and hex (with or without #)", () => {
    const picks: CatalogPick[] = [cat(), cat({ catalogItemId: 2, colorName: "Test Sand", hex: "#C2B280", makerCode: "99002" }), prod()];
    expect(filterPicks(picks, "teal").map((p) => p.colorName)).toEqual(["Test Teal"]);
    expect(filterPicks(picks, "99002").map((p) => p.colorName)).toEqual(["Test Sand"]);
    expect(filterPicks(picks, "#c2b280").map((p) => p.colorName)).toEqual(["Test Sand"]);
    expect(filterPicks(picks, "silk coral").map((p) => p.colorName)).toEqual(["Test Coral"]);
    expect(filterPicks(picks, "  ")).toHaveLength(3);
  });

  it("pages long lists", () => {
    const list = Array.from({ length: BRAND_PAGE_SIZE + 5 }, (_, i) => i);
    expect(pageOf(list, BRAND_PAGE_SIZE)).toMatchObject({ remaining: 5 });
    expect(pageOf(list, BRAND_PAGE_SIZE).visible).toHaveLength(BRAND_PAGE_SIZE);
    expect(pageOf(list, 10_000)).toMatchObject({ remaining: 0 });
  });
});

describe("debounced search state", () => {
  it("searches codes and hexes at once and text after a pause", () => {
    expect(searchDelay("99001")).toBe(0);
    expect(searchDelay("#12A4B5")).toBe(0);
    expect(searchDelay("12a4b5")).toBe(0);
    expect(searchDelay("silk teal")).toBeGreaterThan(0);
    expect(searchDelay("")).toBe(0);
  });

  it("applies only the newest response and clears on an empty query", () => {
    let s = initSearchState();
    expect(searchStatus(s)).toBe("idle");
    s = searchReducer(s, { type: "input", query: "te" });
    s = searchReducer(s, { type: "start", seq: 1 });
    s = searchReducer(s, { type: "input", query: "teal" });
    s = searchReducer(s, { type: "start", seq: 2 });
    expect(searchStatus(s)).toBe("searching");
    // The older request answers last: ignored.
    s = searchReducer(s, { type: "done", seq: 2, query: "teal", results: [cat()] });
    const after = searchReducer(s, { type: "done", seq: 1, query: "te", results: [] });
    expect(after).toBe(s);
    expect(searchStatus(s)).toBe("ready");
    expect(s.results).toHaveLength(1);
    // Typing more keeps the old results visible while the new search runs.
    s = searchReducer(s, { type: "input", query: "teal x" });
    expect(searchStatus(s)).toBe("searching");
    expect(s.results).toHaveLength(1);
    s = searchReducer(s, { type: "input", query: "" });
    expect(s.results).toEqual([]);
    expect(searchStatus(s)).toBe("idle");
  });

  it("reports a failed newest request but not a stale one", () => {
    let s = searchReducer(initSearchState("teal"), { type: "start", seq: 1 });
    s = searchReducer(s, { type: "start", seq: 2 });
    expect(searchReducer(s, { type: "fail", seq: 1 })).toBe(s);
    s = searchReducer(s, { type: "fail", seq: 2 });
    expect(searchStatus(s)).toBe("failed");
  });

  it("drops a response that arrives after the query was cleared", () => {
    let s = searchReducer(initSearchState("teal"), { type: "start", seq: 1 });
    s = searchReducer(s, { type: "input", query: "" });
    expect(searchReducer(s, { type: "done", seq: 1, query: "teal", results: [cat()] }).results).toEqual([]);
  });
});

describe("product typeahead with catalog results", () => {
  const coral = item({ id: 7 });
  const sand = item({ id: 8, label: "E2E Filaments PETG Test Sand", brandName: "E2E Filaments", line: null, material: "PETG", colorName: "Test Sand", storeHex: "#C2B280" });

  it("lists products only for an empty query", () => {
    const entries = typeaheadEntries([coral, sand], [cat(), prod()]);
    expect(entries.map((e) => e.key)).toEqual(["7", "8", "catalog-1"]);
    expect(filterTypeahead(entries, "").map((e) => e.key)).toEqual(["7", "8"]);
  });

  it("puts matching products first, then matching catalog colors", () => {
    const entries = typeaheadEntries([coral, sand], [cat(), cat({ catalogItemId: 2, colorName: "Test Coral Glow", hex: "#FF7F51" })]);
    expect(filterTypeahead(entries, "coral").map((e) => e.key)).toEqual(["7", "catalog-2"]);
    expect(filterTypeahead(entries, "teal").map((e) => e.key)).toEqual(["catalog-1"]);
    expect(filterTypeahead(entries, "petg").map((e) => e.key)).toEqual(["8"]);
  });

  it("keeps the server's item over a local stand-in", () => {
    const local = { ...coral, label: "local" };
    expect(mergeProductItems([coral], [local, sand]).map((i) => [i.id, i.label])).toEqual([
      [7, coral.label],
      [8, sand.label],
    ]);
  });

  it("builds a searchable stand-in item for a materialized catalog color", () => {
    const it = pickerItemFromCatalog(42, cat({ hex: "#12a4b5cc", makerCode: "99001", defaultNetWeightG: null }), null);
    expect(it).toMatchObject({ id: 42, storeHex: "#12A4B5", colorHexes: ["#12A4B5"], bambuColorCode: "99001", netWeightG: 1000 });
    expect(it.label).toBe("Testbrand Silk Test Test Teal");
    expect(it.searchText).toContain("99001");
    expect(pickerItemFromCatalog(1, cat({ makerCode: "A-12", hex: null }), 750)).toMatchObject({
      bambuColorCode: null,
      storeHex: null,
      colorHexes: [],
      netWeightG: 750,
    });
  });

  it("normalizes hexes to #RRGGBB", () => {
    expect(rgbHex("#aabbccdd")).toBe("#AABBCC");
    expect(rgbHex("aabbcc")).toBe("#AABBCC");
    expect(rgbHex("#abc")).toBeNull();
    expect(rgbHex(null)).toBeNull();
  });
});

describe("manual fallback link", () => {
  it("prefills the new product form", () => {
    expect(manualProductHref({ brandName: null, line: null, material: null })).toBe("/catalog/new");
    expect(manualProductHref({ brandName: "E2E Filaments", line: "Silk Test", material: "PLA" }, "/inventory/new")).toBe(
      "/catalog/new?brandName=E2E+Filaments&line=Silk+Test&material=PLA&returnTo=%2Finventory%2Fnew",
    );
  });
});

describe("availabilityNote and pickHexes", () => {
  const base = { hasData: false, refreshing: false, lastError: null, autoDisabled: false };
  it("explains why the catalog is empty", () => {
    expect(availabilityNote(null)).toMatch(/still downloading/);
    expect(availabilityNote({ ...base, refreshing: true })).toMatch(/still downloading/);
    expect(availabilityNote({ ...base, lastError: "x" })).toMatch(/couldn't be downloaded/);
    expect(availabilityNote({ ...base, autoDisabled: true })).toMatch(/Update now/);
    expect(availabilityNote({ ...base, hasData: true })).toMatch(/no lines/);
  });
  it("shows every hex of a multi-color pick", () => {
    expect(pickHexes({ hex: "#112233", hexes: ["#112233", "#445566"] })).toEqual(["#112233", "#445566"]);
    expect(pickHexes({ hex: "#112233", hexes: [] })).toBe("#112233");
    expect(pickHexes({ hex: null })).toBeNull();
  });
});
