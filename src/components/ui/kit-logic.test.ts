import { describe, expect, it } from "vitest";
import { COMBOBOX_MAX_RESULTS, filterByTokens, limitResults, moveActiveIndex, queryTokens } from "./combobox-logic";
import { hrefWithParam } from "./data-table-logic";
import { gaugeTone } from "./gauge-logic";
import { clampInt, parseQuantity } from "./stepper-logic";

describe("limitResults", () => {
  it("caps at 50 by default and reports the total", () => {
    const items = Array.from({ length: 120 }, (_, i) => i);
    const r = limitResults(items);
    expect(r.visible).toHaveLength(COMBOBOX_MAX_RESULTS);
    expect(r.visible[0]).toBe(0);
    expect(r.total).toBe(120);
    expect(r.truncated).toBe(true);
  });

  it("returns everything when under the cap", () => {
    const r = limitResults(["a", "b"], 5);
    expect(r).toEqual({ visible: ["a", "b"], total: 2, truncated: false });
  });
});

describe("moveActiveIndex", () => {
  it("starts at the first or last option", () => {
    expect(moveActiveIndex(-1, 1, 3)).toBe(0);
    expect(moveActiveIndex(-1, -1, 3)).toBe(2);
  });

  it("wraps at both ends", () => {
    expect(moveActiveIndex(2, 1, 3)).toBe(0);
    expect(moveActiveIndex(0, -1, 3)).toBe(2);
    expect(moveActiveIndex(1, 1, 3)).toBe(2);
  });

  it("returns -1 for an empty list and recovers from a stale index", () => {
    expect(moveActiveIndex(0, 1, 0)).toBe(-1);
    expect(moveActiveIndex(9, 1, 3)).toBe(0);
  });
});

describe("filterByTokens", () => {
  const brands = ["Bambu Lab", "Polymaker", "eSUN", "Elegoo", "Sunlu"];

  it("matches every token, case-insensitively, keeping order", () => {
    expect(filterByTokens(brands, "lab bam", (b) => b)).toEqual(["Bambu Lab"]);
    expect(filterByTokens(brands, "SUN", (b) => b)).toEqual(["eSUN", "Sunlu"]);
  });

  it("returns all items for a blank query", () => {
    expect(filterByTokens(brands, "   ", (b) => b)).toEqual(brands);
    expect(queryTokens("  a  B ")).toEqual(["a", "b"]);
  });
});

describe("stepper helpers", () => {
  it("parses whole numbers only", () => {
    expect(parseQuantity("12")).toBe(12);
    expect(parseQuantity(" 3 ")).toBe(3);
    expect(parseQuantity("")).toBeNull();
    expect(parseQuantity("1.5")).toBeNull();
    expect(parseQuantity("-2")).toBeNull();
    expect(parseQuantity("abc")).toBeNull();
  });

  it("clamps into range and rounds", () => {
    expect(clampInt(0, 1, 100)).toBe(1);
    expect(clampInt(250, 1, 100)).toBe(100);
    expect(clampInt(4.6, 1, 100)).toBe(5);
    expect(clampInt(Number.NaN, 1, 100)).toBe(1);
  });
});

describe("gaugeTone", () => {
  it("is neutral from 25 %, amber under 25 %, red under 10 %", () => {
    expect(gaugeTone(100)).toBe("ok");
    expect(gaugeTone(25)).toBe("ok");
    expect(gaugeTone(24)).toBe("low");
    expect(gaugeTone(10)).toBe("low");
    expect(gaugeTone(9)).toBe("critical");
    expect(gaugeTone(0)).toBe("critical");
  });
});

describe("hrefWithParam", () => {
  it("sets one param and keeps the others", () => {
    expect(hrefWithParam("/inventory", { q: "pla", sort: "code" }, "sort", "remaining_asc")).toBe(
      "/inventory?q=pla&sort=remaining_asc",
    );
  });

  it("keeps repeated params and accepts URLSearchParams", () => {
    expect(hrefWithParam("/inventory", { status: ["open", "loaded"] }, "sort", "code")).toBe(
      "/inventory?status=open&status=loaded&sort=code",
    );
    expect(hrefWithParam("/inventory", new URLSearchParams("q=jade"), "brand", "3")).toBe("/inventory?q=jade&brand=3");
  });

  it("removes the param for null or empty values and drops the ? when nothing is left", () => {
    expect(hrefWithParam("/inventory", { sort: "code" }, "sort", null)).toBe("/inventory");
    expect(hrefWithParam("/inventory", { sort: "code", q: undefined }, "sort", "")).toBe("/inventory");
  });
});
