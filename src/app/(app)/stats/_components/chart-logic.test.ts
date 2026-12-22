import { describe, expect, it } from "vitest";
import { columnPercent, gridlines, labelStep, tone } from "./chart-logic";

describe("gridlines", () => {
  it("are two or three round steps that reach over the tallest column", () => {
    expect(gridlines(1480)).toEqual([500, 1000, 1500]);
    expect(gridlines(4131)).toEqual([1500, 3000, 4500]);
    expect(gridlines(870)).toEqual([500, 1000]);
    expect(gridlines(300)).toEqual([100, 200, 300]);
    expect(gridlines(12)).toEqual([5, 10, 15]);
    expect(gridlines(0)).toEqual([]);
    for (const max of [0.4, 3, 7, 61, 99, 101, 640, 2501, 9999, 31_000]) {
      const lines = gridlines(max);
      expect(lines.at(-1)).toBeGreaterThanOrEqual(max);
      expect(lines.length).toBeLessThanOrEqual(3);
      expect(lines.length).toBeGreaterThanOrEqual(2);
    }
  });
});

describe("columns", () => {
  it("keep small values visible and label at most every month", () => {
    expect(columnPercent(0, 100)).toBe(0);
    expect(columnPercent(1, 1000)).toBe(2);
    expect(columnPercent(50, 100)).toBe(50);
    expect([labelStep(6), labelStep(12), labelStep(120)]).toEqual([1, 2, 20]);
  });
});

describe("tone", () => {
  it("names what needs an edge on a light or a dark page", () => {
    expect(tone(["#FFFFFF"])).toBe("light");
    expect(tone(["#000000"])).toBe("dark");
    expect(tone(["#DE4343"])).toBeNull();
    expect(tone([])).toBeNull();
  });
});
