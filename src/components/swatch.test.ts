import { describe, expect, it } from "vitest";
import { normalizeHex, swatchBackground } from "./swatch";

describe("normalizeHex", () => {
  it("normalizes 3, 6 and 8 digit hex with or without #", () => {
    expect(normalizeHex("#abc")).toBe("#AABBCC");
    expect(normalizeHex("00ae42")).toBe("#00AE42");
    expect(normalizeHex(" #00AE42 ")).toBe("#00AE42");
  });

  it("drops the alpha channel of AMS RRGGBBAA values (swatches are always solid)", () => {
    expect(normalizeHex("FFFFFF80")).toBe("#FFFFFF");
  });

  it("rejects invalid values", () => {
    expect(normalizeHex("")).toBeNull();
    expect(normalizeHex("#12345")).toBeNull();
    expect(normalizeHex("red")).toBeNull();
  });
});

describe("swatchBackground", () => {
  it("returns the plain color for a single hex", () => {
    expect(swatchBackground(["#112233"])).toBe("#112233");
  });

  it("splits multi-color filaments into equal hard-edged sectors", () => {
    expect(swatchBackground(["#FF0000", "#0000FF"])).toBe(
      "conic-gradient(from -90deg, #FF0000 0deg 180deg, #0000FF 180deg 360deg)",
    );
  });
});
