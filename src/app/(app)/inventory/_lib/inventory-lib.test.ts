import { describe, expect, it } from "vitest";
import { centsToInput, currencyUnit } from "./currency";
import {
  clearFiltersHref,
  clearRefineHref,
  countRefineFilters,
  hasAnyFilter,
  hrefWith,
  isGrouped,
  isShelfView,
  remainingSortParam,
  statusParam,
  toggleLowHref,
  toggleStatusHref,
  toggleValueHref,
} from "./filter-links";
import { groupByProduct, materialSuffix, productTitle, swatchHex, type GroupableSpool } from "./group";
import { codeFromSegment, safeDecode } from "./spool-code";
import { formatDelta, parseGramsInput, weighInPreview } from "./weigh-preview";

describe("filter links", () => {
  it("keeps known filters, applies the patch and drops unknown params", () => {
    const params = { q: "jade", status: "open", sort: "code", junk: "x" };
    expect(hrefWith(params, { brand: "3" })).toBe("/inventory?q=jade&status=open&brand=3&sort=code");
    expect(hrefWith(params, { q: null, status: "" })).toBe("/inventory?sort=code");
    expect(hrefWith({}, {})).toBe("/inventory");
  });

  it("uses the first value of repeated params and encodes values", () => {
    expect(hrefWith({ q: ["a b", "c"] }, {})).toBe("/inventory?q=a+b");
  });

  it("toggles single-value chips, case-insensitively for material", () => {
    expect(toggleValueHref({}, "material", "PLA")).toBe("/inventory?material=PLA");
    expect(toggleValueHref({ material: "pla" }, "material", "PLA")).toBe("/inventory");
    expect(toggleValueHref({ material: "PETG" }, "material", "PLA")).toBe("/inventory?material=PLA");
  });

  it("builds status params in flow order and collapses every status to 'all'", () => {
    expect(statusParam(null)).toBeNull();
    expect(statusParam([])).toBeNull();
    expect(statusParam(["loaded", "open"])).toBe("open,loaded");
    expect(statusParam(["ordered", "sealed", "open", "loaded", "empty", "archived"])).toBe("all");
  });

  it("toggles status chips from the default view, adding and removing statuses", () => {
    expect(toggleStatusHref({}, "sealed")).toBe("/inventory?status=sealed");
    expect(toggleStatusHref({ status: "sealed" }, "open")).toBe("/inventory?status=sealed%2Copen");
    expect(toggleStatusHref({ status: "sealed,open" }, "sealed")).toBe("/inventory?status=open");
    // Removing the last one returns to the default view.
    expect(toggleStatusHref({ status: "open" }, "open")).toBe("/inventory");
    expect(toggleStatusHref({ status: "all" }, "archived")).toBe(
      "/inventory?status=ordered%2Csealed%2Copen%2Cloaded%2Cempty",
    );
  });

  it("low is a view of its own: it replaces the statuses and they replace it", () => {
    expect(toggleLowHref({ status: "sealed", brand: "3" })).toBe("/inventory?low=1&brand=3");
    expect(toggleLowHref({ low: "1", sort: "code" })).toBe("/inventory?sort=code");
    expect(toggleStatusHref({ low: "1" }, "sealed")).toBe("/inventory?status=sealed");
    expect(hasAnyFilter({ low: true })).toBe(true);
  });

  it("clears every filter, or only those of the filter sheet", () => {
    const params = { q: "x", status: "open", low: "1", brand: "3", product: "4", sort: "code", group: "product", view: "shelf" };
    expect(clearFiltersHref(params)).toBe("/inventory?sort=code&group=product&view=shelf");
    expect(clearRefineHref(params)).toBe("/inventory?q=x&status=open&low=1&sort=code&group=product&view=shelf");
    expect(isShelfView(params)).toBe(true);
    expect(isShelfView({ view: "table" })).toBe(false);
  });

  it("cycles the remaining sort low to high, then high to low", () => {
    expect(remainingSortParam(undefined)).toBe("remaining_asc");
    expect(remainingSortParam("code")).toBe("remaining_asc");
    expect(remainingSortParam("remaining_asc")).toBe("remaining_desc");
    expect(remainingSortParam("remaining_desc")).toBe("remaining_asc");
  });

  it("counts refine filters and detects any filter", () => {
    expect(countRefineFilters({})).toBe(0);
    expect(countRefineFilters({ brandId: 1, material: "PLA", colorFamily: "green", sort: "code", q: "x" })).toBe(3);
    expect(hasAnyFilter({ sort: "code" })).toBe(false);
    expect(hasAnyFilter({ q: "jade" })).toBe(true);
    expect(hasAnyFilter({ status: ["archived"] })).toBe(true);
    expect(isGrouped({ group: "product" })).toBe(true);
    expect(isGrouped({ group: "nope" })).toBe(false);
  });
});

function spool(over: Partial<GroupableSpool> & { id: number; productId: number }): GroupableSpool {
  return {
    productLabel: "Brand PLA Red",
    brandName: "Brand",
    line: null,
    material: "PLA",
    colorName: "Red",
    storeHex: "#FF0000",
    colorHexes: ["#FF0000"],
    status: "sealed",
    remainingG: 1000,
    initialNetG: 1000,
    ...over,
  };
}

describe("group by product", () => {
  it("orders groups brand, then filament type, then color, whatever the list order", () => {
    const groups = groupByProduct([
      spool({ id: 1, productId: 1, brandName: "Bambu", material: "PETG", line: "PETG Matte", colorName: "Black" }),
      spool({ id: 2, productId: 2, brandName: "Bambu", material: "PLA", line: "PLA Matte", colorName: "Ivory White" }),
      spool({ id: 3, productId: 3, brandName: "Bambu", material: "PLA", line: "PLA Basic", colorName: "Jade White" }),
      spool({ id: 4, productId: 4, brandName: "Bambu", material: "PLA Matte", line: null, colorName: "Charcoal" }),
      spool({ id: 5, productId: 5, brandName: "Anycubic", material: "PLA", line: null, colorName: "Red" }),
      spool({ id: 6, productId: 2, brandName: "Bambu", material: "PLA", line: "PLA Matte", colorName: "Ivory White" }),
    ]);
    // Anycubic first; then Bambu PETG Matte; Bambu PLA (Basic); Bambu PLA Matte (both spellings) by color.
    expect(groups.map((g) => g.productId)).toEqual([5, 1, 3, 4, 2]);
    expect(groups.find((g) => g.productId === 2)!.spools.map((s) => s.id)).toEqual([2, 6]);
  });

  it("groups in list order and totals grams and statuses", () => {
    const groups = groupByProduct([
      spool({ id: 1, productId: 7, remainingG: 812.3 }),
      spool({ id: 2, productId: 9 }),
      spool({ id: 3, productId: 7, status: "open", remainingG: 100.1 }),
    ]);
    expect(groups.map((g) => g.productId)).toEqual([7, 9]);
    expect(groups[0].spools.map((s) => s.id)).toEqual([1, 3]);
    expect(groups[0].remainingG).toBe(912.4);
    expect(groups[0].statusCounts).toEqual({ sealed: 1, open: 1 });
  });

  it("titles third-party products without a line by brand and material", () => {
    expect(productTitle({ brandName: "Inland", line: null, material: "PETG" })).toBe("Inland PETG");
    expect(productTitle({ brandName: "Bambu Lab", line: "PLA Basic", material: "PLA" })).toBe("Bambu Lab PLA Basic");
    expect(materialSuffix({ line: "PLA Basic", material: "PLA" })).toBeNull();
    expect(materialSuffix({ line: "Silk", material: "PLA" })).toBe("PLA");
    expect(materialSuffix({ line: null, material: "PLA" })).toBeNull();
  });

  it("paints multi-color products with every hex and falls back to null", () => {
    expect(swatchHex({ storeHex: "#111111", colorHexes: ["#111111"] })).toBe("#111111");
    expect(swatchHex({ storeHex: "#111111", colorHexes: ["#111111", "#222222"] })).toEqual(["#111111", "#222222"]);
    expect(swatchHex({ storeHex: null, colorHexes: [] })).toBeNull();
  });
});

describe("weigh-in preview", () => {
  it("parses typed grams leniently and rejects junk", () => {
    expect(parseGramsInput("1,234.5")).toBe(1234.5);
    expect(parseGramsInput(" 812 g")).toBe(812);
    expect(parseGramsInput(".5")).toBe(0.5);
    expect(parseGramsInput("")).toBeNull();
    expect(parseGramsInput("-3")).toBeNull();
    expect(parseGramsInput("abc")).toBeNull();
    expect(parseGramsInput("1.2.3")).toBeNull();
    expect(parseGramsInput("1000000")).toBeNull();
    expect(parseGramsInput("812,5")).toBeNull();
  });

  it("matches the server math: gross minus empty, rounded, never negative", () => {
    const p = weighInPreview({ grossText: "1062.4", emptyText: "250", initialNetG: 1000, previousRemainingG: 900 });
    expect(p).toMatchObject({ remainingG: 812.4, deltaG: -87.6, warnings: [] });
    const low = weighInPreview({ grossText: "200", emptyText: "250", initialNetG: 1000, previousRemainingG: 50 });
    expect(low?.remainingG).toBe(0);
    expect(low?.warnings.length).toBe(1);
  });

  it("warns when the spool gained weight or reads more than new", () => {
    const p = weighInPreview({ grossText: "1400", emptyText: "250", initialNetG: 1000, previousRemainingG: 500 });
    expect(p?.warnings.length).toBe(2);
  });

  it("returns null until both weights are usable", () => {
    expect(weighInPreview({ grossText: "", emptyText: "250", initialNetG: 1000, previousRemainingG: 1 })).toBeNull();
    expect(weighInPreview({ grossText: "900", emptyText: "", initialNetG: 1000, previousRemainingG: 1 })).toBeNull();
    expect(weighInPreview({ grossText: "0", emptyText: "250", initialNetG: 1000, previousRemainingG: 1 })).toBeNull();
  });

  it("formats deltas with a sign and a true minus", () => {
    const g = (n: number) => `${n} g`;
    expect(formatDelta(12, g)).toBe("+12 g");
    expect(formatDelta(-188, g)).toBe("−188 g");
    expect(formatDelta(0, g)).toBe("0 g");
    expect(formatDelta(null, g)).toBe("");
  });
});

describe("spool code from a route segment", () => {
  it("normalizes any accepted spelling and rejects junk", () => {
    expect(codeFromSegment("S-0042")).toBe("S-0042");
    expect(codeFromSegment("s42")).toBe("S-0042");
    expect(codeFromSegment("S%2D42")).toBe("S-0042");
    expect(codeFromSegment("%E0%A4%A")).toBeNull();
    expect(codeFromSegment("new")).toBeNull();
    expect(safeDecode("%")).toBeNull();
  });
});

describe("currency helpers", () => {
  it("finds the symbol and formats cents for inputs", () => {
    expect(currencyUnit("USD")).toBe("$");
    expect(currencyUnit("EUR")).toBe("€");
    expect(currencyUnit("not-a-code")).toBe("not-a-code");
    expect(centsToInput(2499)).toBe("24.99");
    expect(centsToInput(500)).toBe("5.00");
    expect(centsToInput(null)).toBe("");
  });
});
