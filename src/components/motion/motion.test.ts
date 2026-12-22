import { describe, expect, it } from "vitest";
import { digitCells, digitWidth } from "./digits";
import { easeOut } from "./easing";

describe("easeOut", () => {
  it("starts at 0, ends at 1 and never leaves that range", () => {
    expect(easeOut(-1)).toBe(0);
    expect(easeOut(0)).toBe(0);
    expect(easeOut(1)).toBe(1);
    expect(easeOut(2)).toBe(1);
    for (let i = 0; i <= 100; i++) {
      const v = easeOut(i / 100);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it("is quick first and soft at the end, like the CSS curve", () => {
    // cubic-bezier(.2, .8, .2, 1): well past half way after a fifth of the time.
    expect(easeOut(0.2)).toBeGreaterThan(0.5);
    expect(easeOut(0.5)).toBeGreaterThan(0.9);
    expect(1 - easeOut(0.9)).toBeLessThan(0.01);
    let last = 0;
    for (let i = 1; i <= 50; i++) {
      const v = easeOut(i / 50);
      expect(v).toBeGreaterThanOrEqual(last);
      last = v;
    }
  });
});

describe("digitCells", () => {
  it("keys digits by their place from the right, so the ones stay the ones", () => {
    expect(digitCells("98").map((c) => c.key)).toEqual(["2", "1"]);
    expect(digitCells("104").map((c) => c.key)).toEqual(["3", "2", "1"]);
  });

  it("keeps everything that isn't a digit as it is", () => {
    expect(digitCells("$6,556").map((c) => c.digit ?? c.char)).toEqual(["$", 6, ",", 5, 5, 6]);
    expect(digitCells("—").map((c) => c.digit)).toEqual([null]);
  });

  it("never gives two cells the same key", () => {
    for (const text of ["1,234,567", "$24.99", "1 h 24 m", ""]) {
      const keys = digitCells(text).map((c) => c.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });
});

describe("digitWidth", () => {
  it("gives the narrow 1 its own width and takes the tracking off", () => {
    expect(digitWidth(1, true)).toBeLessThan(digitWidth(0, true));
    expect(digitWidth(4, true, -0.045)).toBeCloseTo(0.643, 3);
    for (let d = 0; d <= 9; d++) expect(digitWidth(d, false)).toBeGreaterThan(0.3);
  });
});
