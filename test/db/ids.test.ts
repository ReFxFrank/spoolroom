import { describe, expect, it } from "vitest";
import { formatSpoolCode, normalizeSpoolCode, parseSpoolCode } from "@/db/ids";

describe("spool codes", () => {
  it("formats with at least four digits", () => {
    expect(formatSpoolCode(1)).toBe("S-0001");
    expect(formatSpoolCode(42)).toBe("S-0042");
    expect(formatSpoolCode(9999)).toBe("S-9999");
    expect(formatSpoolCode(12345)).toBe("S-12345");
  });

  it("rejects invalid seq values", () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => formatSpoolCode(bad)).toThrow(RangeError);
    }
  });

  it("parses human spellings", () => {
    expect(parseSpoolCode("S-0042")).toBe(42);
    expect(parseSpoolCode(" s-42 ")).toBe(42);
    expect(parseSpoolCode("S0042")).toBe(42);
    expect(parseSpoolCode("S-12345")).toBe(12345);
  });

  it("rejects non-codes", () => {
    for (const bad of ["", "S-", "S-0000", "6975337012345", "X-0042", "S-42a", "https://x/s/S-0042"]) {
      expect(parseSpoolCode(bad)).toBeNull();
    }
  });

  it("normalizes to the stored form", () => {
    expect(normalizeSpoolCode("s42")).toBe("S-0042");
    expect(normalizeSpoolCode("nope")).toBeNull();
  });
});
