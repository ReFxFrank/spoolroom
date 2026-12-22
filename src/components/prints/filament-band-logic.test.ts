import { describe, expect, it } from "vitest";
import { bandEdge, bandLength, bandParts, mergeColors } from "./filament-band-logic";

const white = { key: "a", name: "Jade White", hex: "#FFFFFF", grams: 40 };
const teal = { key: "b", name: "Teal", hex: "#119988", grams: 100 };

describe("the colors of a band", () => {
  it("counts the same filament from two slots once", () => {
    expect(mergeColors([white, teal, { ...white, key: "c", grams: 10.5 }])).toEqual([{ ...white, grams: 50.5 }, teal]);
  });

  it("keeps two filaments of the same name but another hex apart", () => {
    expect(mergeColors([white, { ...white, key: "c", hex: "#FAFAFA" }])).toHaveLength(2);
  });

  it("knows no grams before a print ends", () => {
    const colors = mergeColors([{ ...white, grams: null }]);
    expect(colors[0].grams).toBeNull();
    expect(bandParts(colors)).toEqual([]);
  });

  it("starts with the most grams and says when a color isn't known", () => {
    const parts = bandParts([white, teal, { key: "c", name: "PLA, no spool", hex: null, grams: 5 }]);
    expect(parts.map((p) => p.key)).toEqual(["b", "a", "c"]);
    expect(parts[2].hexes).toEqual([]);
    expect(parts[2].rest).toBeUndefined();
  });

  it("adds what the named colors leave out", () => {
    expect(bandParts([teal], 160).at(-1)).toMatchObject({ key: "rest", grams: 60, rest: true });
    expect(bandParts([teal], 100.4)).toHaveLength(1);
  });
});

describe("the look of a band", () => {
  it("is as long as its grams next to the others", () => {
    expect(bandLength(50, 200)).toBe(25);
    expect(bandLength(1, 5000)).toBe(2);
    expect(bandLength(50, undefined)).toBe(100);
    expect(bandLength(50, 0)).toBe(100);
  });

  it("has an edge where its color is close to the page", () => {
    expect(bandEdge(["#FFFFFF"])).toBe("light");
    expect(bandEdge(["#000000"])).toBe("dark");
    expect(bandEdge(["#DE4343"])).toBeNull();
    expect(bandEdge([])).toBeNull();
  });
});
